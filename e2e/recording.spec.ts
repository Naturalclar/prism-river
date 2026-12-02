import { canvasPixelSum, closeMenu, expect, load, makeTone, menu, menuItem, savedProject, test, type Page } from "./helpers";

/** マイク録音（フェイクデバイス・権限拒否）。 */

/* フェイクマイク（--use-fake-device-for-media-stream）でトーンが入力される。
   録音開始 → 停止でトラックが1本増え、既存の読み込み経路（decode → push）に乗る。 */
test("マイク録音を停止するとトラックが1本増える", async ({ page }) => {
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");

  /* 実時間でしか録れないので、内容が入るぶんだけ待つ。 */
  await page.waitForTimeout(700);
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();

  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("track-head")).toContainText("録音 1");
  await expect(page.getByTestId("probe-trk")).toHaveText("1");
  await expect(page.getByTestId("log")).toContainText("録音 1 —");
  await expect(page.getByTestId("clip")).toHaveCount(1);

  /* 録音したトラックもそのまま書き出しに乗る。 */
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 15_000 });
  expect((await download).suggestedFilename()).toBe("prism-river-mix.wav");
});

/* #296: `audio: true` で開くと、ブラウザが通話向けのノイズ抑制・エコー除去・
   自動音量調整をかけ、伸ばした音が数秒で消えていた。開いたマイクの実際の
   設定（getSettings）で、3 つとも切れていることを見る。 */
test("マイクはノイズ抑制・エコー除去・自動音量調整を切って開く", async ({ page }) => {
  await page.evaluate(() => {
    const devices = navigator.mediaDevices;
    const getUserMedia = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (constraints) => {
      const stream = await getUserMedia(constraints);
      const s = stream.getAudioTracks()[0]?.getSettings() ?? {};
      document.documentElement.dataset.micSettings = JSON.stringify({
        echoCancellation: s.echoCancellation,
        noiseSuppression: s.noiseSuppression,
        autoGainControl: s.autoGainControl,
      });
      return stream;
    };
  });
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");
  const settings = await page.locator("html").getAttribute("data-mic-settings");
  expect(JSON.parse(settings ?? "{}")).toEqual({
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  });
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
});

/* #64: 曲の途中に重ねて録ったトラックが 0秒 に落ちていた回帰。録音を始めた
   位置に置かれること（クリップの left は offset × pxPerSec）を見る。 */
test("再生に重ねた録音は、録り始めた位置に置かれる", async ({ page }) => {
  await load(page, [makeTone("base.wav", 440, 8)]);
  await page.getByRole("button", { name: "再生", exact: true }).click();
  /* 1.2秒ぶん進めてから録り始める。 */
  await page.waitForTimeout(1200);

  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");
  await page.waitForTimeout(700);
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });

  const lefts = await page.evaluate(() =>
    [...document.querySelectorAll("[data-testid=clip]")].map(
      (e) => Number.parseFloat((e as HTMLElement).style.left) || 0,
    ),
  );
  /* 読み込んだ方は 0秒。録音ぶんは 0 より右（既定ズーム 70px/s なので約 84px）。
     CI の実行速度でぶれるので、0.5〜3秒に相当する幅で見る。 */
  expect(lefts[0]).toBe(0);
  expect(lefts[1]).toBeGreaterThan(35);
  expect(lefts[1]).toBeLessThan(210);
  await expect(page.getByTestId("log")).toContainText("位置 ");
});

/* #147: 停止中に ● を押しても録音だけが始まり、伴奏が鳴らなかった。録音と
   再生は一緒に始まり、一緒に止まる（Logic Pro の標準の動き）。 */
test("停止中に録音を始めると再生も始まり、録音を止めると再生も止まる", async ({ page }) => {
  /* 遅い実行環境でも、止める前に曲の終わり（＝頭へ戻る）へ届かない長さにする。 */
  await load(page, [makeTone("base.wav", 440, 30)]);
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");

  /* 再生ボタンは押していないのに、再生中になって時計が進む。 */
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  const clock = () => page.getByTestId("clock-pos").textContent();
  await expect.poll(clock, { timeout: 5000 }).not.toBe("00:00.00");
  /* 0秒 から録り始めた仮クリップは 0秒 に出る（左へはみ出さない）。 */
  expect(
    await page.getByTestId("rec-clip").evaluate((e) => Number.parseFloat((e as HTMLElement).style.left) || 0),
  ).toBe(0);
  await page.waitForTimeout(700);

  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  /* 再生も止まり、位置は頭へ戻らず止めた所に残る。 */
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  const stoppedAt = await clock();
  expect(stoppedAt).not.toBe("00:00.00");
  await page.waitForTimeout(300);
  expect(await clock()).toBe(stoppedAt);

  /* 聴いていた音と同じ位置＝0秒 に置かれる。 */
  const lefts = await page.evaluate(() =>
    [...document.querySelectorAll("[data-testid=clip]")].map(
      (e) => Number.parseFloat((e as HTMLElement).style.left) || 0,
    ),
  );
  expect(lefts).toEqual([0, 0]);
  /* 再生が鳴り出す前に録れた頭（予約ぶんの 60ms）は、トリムで切ってある。
     これが抜けると、位置は 0秒 のまま中身だけが 60ms 遅れる。 */
  await expect
    .poll(async () => (await savedProject(page))?.tracks[1]?.trimStart, { timeout: 10_000 })
    .toBeGreaterThan(0.055);
  /* 予約は 60ms 先。録音はその少し前から回っているので、僅かに長くなりうる。 */
  expect((await savedProject(page))?.tracks[1]?.trimStart).toBeLessThan(0.25);
  expect((await savedProject(page))?.tracks[1]?.offset).toBe(0);
});

/* マイクの許可を、テストが合図するまで保留する。 */
async function holdMicPermission(page: Page) {
  await page.evaluate(() => {
    const devices = navigator.mediaDevices;
    const getUserMedia = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (constraints) => {
      document.documentElement.dataset.heldMic = "yes";
      await new Promise<void>((resolve) =>
        window.addEventListener("grant-test-microphone", () => resolve(), { once: true }),
      );
      return getUserMedia(constraints);
    };
  });
}

/* 保留した許可を通す。合図は、許可待ちに入ってから送る。● を押してから
   getUserMedia が呼ばれるまでは非同期（オーディオ時計の再開待ち）なので、
   先に送ると誰も受け取らず、許可待ちのまま終わらない。 */
async function grantMicPermission(page: Page) {
  await expect(page.locator("html")).toHaveAttribute("data-held-mic", "yes");
  await page.evaluate(() => window.dispatchEvent(new Event("grant-test-microphone")));
}

/* #147: 許可待ちの間に再生を進めると、許可にかかった秒数ぶん録音がずれる。 */
test("マイクの許可待ちの間は再生を始めず、録り始めた時点で再生が始まる", async ({ page }) => {
  await load(page, [makeTone("base.wav", 440, 30)]);
  await holdMicPermission(page);
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("マイクを準備しています");
  await page.waitForTimeout(500);
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
  await expect(page.getByTestId("clock-pos")).toHaveText("00:00.00");

  await grantMicPermission(page);
  await expect(page.getByTestId("log")).toContainText("録音中");
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  /* すぐ止めると録音データが空になるので、内容が入るぶんだけ待つ。 */
  await page.waitForTimeout(700);
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
});

test("マイクの許可待ちの間に停止を押すと、録音も再生も始まらない", async ({ page }) => {
  await load(page, [makeTone("base.wav", 440, 30)]);
  await holdMicPermission(page);
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("マイクを準備しています");
  await page.getByRole("button", { name: "停止", exact: true }).click();

  await grantMicPermission(page);
  await expect(page.getByTestId("log")).toContainText("録音を取り消しました");
  await expect(page.getByRole("button", { name: "マイクから録音", exact: true })).toBeEnabled();
  await page.waitForTimeout(300);
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
  await expect(page.getByTestId("clock-pos")).toHaveText("00:00.00");
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await expect(page.getByTestId("rec-clip")).toHaveCount(0);
});

/* #147: 試聴は再生を止めて鳴る。その状態で録音を止めたとき、試聴の音だけが
   残らない。停止後のデコードを保留して、トラックが増える前の状態を見る
   （トラックが増えるとレンダー結果ごと捨てられ、試聴の項目が無効になる）。 */
test("録音を止めると、鳴っていたレンダーの試聴も止まる", async ({ page }) => {
  await load(page, [makeTone("base.wav", 440, 30)]);
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await download;
  await expect(await menuItem(page, "書き出し", "レンダーを試聴")).toBeEnabled({ timeout: 15_000 });

  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");
  await menu(page, "書き出し", "レンダーを試聴");
  await expect(await menuItem(page, "書き出し", "試聴を止める")).toBeVisible();
  await expect(page.getByRole("button", { name: "録音を停止", exact: true })).toBeVisible();
  await page.waitForTimeout(500);

  await page.evaluate(() => {
    const decode = AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData = async function (bytes) {
      AudioContext.prototype.decodeAudioData = decode;
      document.documentElement.dataset.heldTake = "yes";
      await new Promise<void>((resolve) => window.addEventListener("finish-take", () => resolve(), { once: true }));
      return decode.call(this, bytes);
    };
  });
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(await menuItem(page, "書き出し", "レンダーを試聴")).toBeEnabled();
  await expect(page.getByRole("menuitem", { name: "試聴を止める" })).toHaveCount(0);
  await closeMenu(page);

  /* 合図は、デコードが保留に入ってから送る。停止からデコードまでは非同期
     （停止イベント → Blob の読み出し）なので、先に送ると誰も受け取らず、
     デコードが保留のまま終わらない。 */
  await expect(page.locator("html")).toHaveAttribute("data-held-take", "yes");
  await page.evaluate(() => window.dispatchEvent(new Event("finish-take")));
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
});

/* #147: 鳴らすものが残っていない位置では、録音だけが始まる。 */
test("再生位置が末尾にあるときは、録音だけが始まる", async ({ page }) => {
  await load(page, [makeTone("base.wav", 440, 2)]);
  /* 全長（2秒＝140px）より右をクリックすると末尾に止まる。 */
  await page.getByTestId("ruler").click({ position: { x: 300, y: 8 } });
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");
  await expect(page.getByTestId("rec-clip")).toHaveCSS("left", "140px");
  await page.waitForTimeout(500);
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  await expect(page.getByTestId("clip").last()).toHaveCSS("left", "140px");
});

/* #147: 伴奏が先に終わっても、歌い終わるまで録り続けられる。 */
test("録音中に再生が曲の終わりまで来ても、録音は続く", async ({ page }) => {
  await load(page, [makeTone("base.wav", 440, 1)]);
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音は続いています", { timeout: 10_000 });
  await expect(page.getByRole("button", { name: "録音を停止", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();

  /* 再生が止まったあとの Space は、再生を始めずに録音を止める。 */
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "マイクから録音", exact: true })).toBeVisible();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
});

/** 時計（00:01.23）を秒で読む。 */
async function clockSec(page: Page): Promise<number> {
  const t = (await page.getByTestId("clock-pos").textContent()) ?? "00:00.00";
  const [m, s] = t.split(":");
  return Number(m) * 60 + Number(s);
}

/** プレイヘッドの位置（コンテンツ座標の px。transform に直書きしている値）。 */
const needleX = (page: Page) =>
  page.getByTestId("needle").evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).m41);

/* #232: 鳴らすものが無いと play() が何もしないので、録音は進んでも時計と
   プレイヘッドが 00:00.00 のまま止まっていた。録音だけのあいだは録音の時計で進む。 */
test("トラックが 0 本でも、録音中は時計とプレイヘッドが進む", async ({ page }) => {
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");
  /* 再生は始まらない（鳴らすものが無い）。 */
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
  await expect(page.getByTestId("needle")).toBeVisible();

  await page.waitForTimeout(2000);
  const sec = await clockSec(page);
  /* 約 2 秒。CI の実行速度でぶれるので幅を見る。 */
  expect(sec).toBeGreaterThan(1.5);
  expect(sec).toBeLessThan(4);
  /* プレイヘッドも同じ位置（既定ズーム 70px/秒）。仮クリップの右端に付いて行く。 */
  const x = await needleX(page);
  expect(x).toBeGreaterThan(1.5 * 70);
  await expect.poll(() => clockSec(page)).toBeGreaterThan(sec);

  /* 止めると、録り始めた位置（0 秒）へ戻る。テイクも 0 秒に置かれる。 */
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("clock-pos")).toHaveText("00:00.00");
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("clip")).toHaveCSS("left", "0px");
  expect(await needleX(page)).toBe(0);
  await page.waitForTimeout(300);
  await expect(page.getByTestId("clock-pos")).toHaveText("00:00.00");
});

/* #232: 末尾から録り始めたときも、録っている所（2 秒の先）を指して進む。 */
test("再生位置が末尾から録音すると、時計は末尾から進む", async ({ page }) => {
  await load(page, [makeTone("base.wav", 440, 2)]);
  await page.getByTestId("ruler").click({ position: { x: 300, y: 8 } });
  await expect(page.getByTestId("clock-pos")).toHaveText("00:02.00");
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");
  await expect.poll(() => clockSec(page), { timeout: 5000 }).toBeGreaterThan(2.5);
  /* プレイヘッドは仮クリップの頭（2 秒＝140px）より右。 */
  expect(await needleX(page)).toBeGreaterThan(140 + 0.4 * 70);
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("clock-pos")).toHaveText("00:02.00");
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  await expect(page.getByTestId("clip").last()).toHaveCSS("left", "140px");
});

/* #232: 伴奏が先に終わると、時計は頭へ戻って止まっていた（録音は続いているのに）。 */
test("録音中に再生が曲の終わりを越えても、時計は飛ばずに進み続ける", async ({ page }) => {
  await load(page, [makeTone("base.wav", 440, 2)]);
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音は続いています", { timeout: 10_000 });
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();

  /* 再生が止まった後も、2 秒の先を数え続ける（頭へ戻らない）。 */
  const ends = await clockSec(page);
  expect(ends).toBeGreaterThanOrEqual(2);
  await expect.poll(() => clockSec(page), { timeout: 5000 }).toBeGreaterThan(ends + 0.5);
  expect(await needleX(page)).toBeGreaterThan(2 * 70);

  /* 止めると、今までどおり頭（再生が終わった所の行き先）に戻る（#147）。 */
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("clock-pos")).toHaveText("00:00.00");
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
});

/* #147: 曲の途中で止めてから録り始めても、その位置から再生が始まり、
   クリップもその位置に置かれる。 */
test("途中で止めた位置から録音を始めると、その位置から再生してそこに置かれる", async ({ page }) => {
  await load(page, [makeTone("base.wav", 440, 8)]);
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await page.waitForTimeout(1200);
  await page.getByRole("button", { name: "一時停止", exact: true }).click();
  const pausedAt = await page.getByTestId("clock-pos").textContent();

  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  await expect
    .poll(async () => page.getByTestId("clock-pos").textContent(), { timeout: 5000 })
    .not.toBe(pausedAt);
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });

  const left = await page.evaluate(
    () =>
      Number.parseFloat(
        (document.querySelectorAll("[data-testid=clip]")[1] as HTMLElement).style.left,
      ) || 0,
  );
  /* 止めた位置（約1.2秒＝84px）。CI の実行速度でぶれるので 0.5〜3秒の幅で見る。 */
  expect(left).toBeGreaterThan(35);
  expect(left).toBeLessThan(210);
});

/* #147: 録音中の 再生/一時停止（Space）と 停止 も、録音ごと止める。 */
test("録音中に Space を押すと、録音と再生が両方止まる", async ({ page }) => {
  await load(page, [makeTone("base.wav", 440, 8)]);
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");
  await page.waitForTimeout(700);

  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "マイクから録音", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  await expect(page.getByTestId("clock-pos")).not.toHaveText("00:00.00");
});

test("録音中に停止を押すと、録音が止まって先頭に戻る", async ({ page }) => {
  await load(page, [makeTone("base.wav", 440, 8)]);
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");
  await page.waitForTimeout(700);

  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(page.getByRole("button", { name: "マイクから録音", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  await expect(page.getByTestId("clock-pos")).toHaveText("00:00.00");
});

/* #63: 停止するまで何がどこに録れているのか一切出なかった回帰。**停止する前に**
   タイムライン上へ仮クリップが伸びていることを見る。 */
test("録音中、停止する前からタイムラインに録れている範囲が出る", async ({ page }) => {
  // 仮クリップが伸び始めるまでは、ブラウザの疑似マイクを無音に保つ。
  await page.evaluate(() => {
    const devices = navigator.mediaDevices;
    const getUserMedia = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (constraints) => {
      const stream = await getUserMedia(constraints);
      const tracks = stream.getAudioTracks();
      for (const track of tracks) track.enabled = false;
      window.addEventListener("enable-test-microphone", () => {
        for (const track of tracks) track.enabled = true;
      }, { once: true });
      return stream;
    };
  });
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");
  await expect(page.getByTestId("rec-clip")).toBeVisible();

  const width = () => page.getByTestId("rec-clip").evaluate((el) => el.getBoundingClientRect().width);
  await expect.poll(width).toBeGreaterThan(10);
  const firstWidth = await width();
  await expect.poll(width).toBeGreaterThan(firstWidth);

  const pixels = (row: number) => canvasPixelSum(page, "[data-testid=rec-canvas]", row);
  await expect.poll(() => pixels(0.5)).toBeGreaterThan(0);
  expect(await pixels(0.3)).toBe(0);
  await page.evaluate(() => window.dispatchEvent(new Event("enable-test-microphone")));
  await expect.poll(() => pixels(0.3)).toBeGreaterThan(0);

  /* 停止したら本物のクリップに差し替わる。仮のものが残って二重にならない。 */
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("clip")).toHaveCount(1);
  await expect(page.getByTestId("rec-clip")).toHaveCount(0);
});

/* 仮クリップと本物が同じ位置に出ること（#63 と #64 の噛み合わせ）。ここがずれると
   「描いていた所と違う場所にクリップが落ちる」形で目に見える。 */
test("再生に重ねると、仮クリップは録り始めた位置から伸びる", async ({ page }) => {
  await load(page, [makeTone("base.wav", 440, 8)]);
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await page.waitForTimeout(1200);

  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("rec-clip")).toBeVisible();
  await page.waitForTimeout(500);
  const ghostLeft = await page
    .getByTestId("rec-clip")
    .evaluate((e) => Number.parseFloat((e as HTMLElement).style.left) || 0);
  expect(ghostLeft).toBeGreaterThan(35);

  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });

  const realLeft = await page.evaluate(
    () =>
      Number.parseFloat(
        (document.querySelectorAll("[data-testid=clip]")[1] as HTMLElement).style.left,
      ) || 0,
  );
  /* 同じ位置。丸めのぶんだけ許す。 */
  expect(Math.abs(realLeft - ghostLeft)).toBeLessThan(2);
});

test("マイクの権限が拒否されたら分かるメッセージが出る", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
  });
  await page.goto("/");
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("マイクの使用が許可されませんでした");
  /* 録音状態にはならず、ボタンは再試行できる姿のまま。 */
  await expect(page.getByRole("button", { name: "マイクから録音", exact: true })).toBeVisible();
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  /* 録音が始まっていないので、仮クリップ（#63）も出ない。 */
  await expect(page.getByTestId("rec-clip")).toHaveCount(0);
  /* afterEach の「ページ例外ゼロ」も検証対象: reject を握り損ねると
     unhandled rejection がここで出る。 */
});

test("許可待ちの連打をまとめ、拒否後の再試行で取得した入力を停止時に解放する", async ({ page }) => {
  const tracks = await page.evaluateHandle(() => {
    const devices = navigator.mediaDevices;
    const get = devices.getUserMedia.bind(devices);
    const opened: MediaStreamTrack[] = [];
    let requests = 0;
    devices.getUserMedia = async (constraints) => {
      const attempt = ++requests;
      document.documentElement.dataset.micRequests = String(attempt);
      await new Promise<void>((resolve) => window.addEventListener("answer-mic", () => resolve(), { once: true }));
      if (attempt === 1) throw new DOMException("denied", "NotAllowedError");
      const stream = await get(constraints);
      opened.push(...stream.getAudioTracks());
      return stream;
    };
    return opened;
  });
  const mic = page.getByRole("button", { name: "マイクから録音", exact: true });
  const answer = () => page.evaluate(() => window.dispatchEvent(new Event("answer-mic")));
  await mic.dblclick();
  await expect(page.locator("html")).toHaveAttribute("data-mic-requests", "1");
  await answer();
  await expect(page.getByTestId("log")).toContainText("許可されませんでした");
  await mic.dblclick();
  await expect(page.locator("html")).toHaveAttribute("data-mic-requests", "2");
  await answer();
  await expect(page.getByTestId("rec-clip")).toBeVisible();
  await expect.poll(() => page.getByTestId("rec-clip").evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThan(20);
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  expect(await tracks.evaluate(all => all.map(t => t.readyState))).toEqual(["ended"]);
});

test("録音開始に失敗しても取得済みのマイクを解放できる", async ({ page }) => {
  const tracks = await page.evaluateHandle(() => {
    const devices = navigator.mediaDevices;
    const get = devices.getUserMedia.bind(devices);
    const opened: MediaStreamTrack[] = [];
    devices.getUserMedia = async (constraints) => {
      const stream = await get(constraints);
      opened.push(...stream.getTracks());
      return stream;
    };
    const start = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function () {
      MediaRecorder.prototype.start = start;
      throw new Error("recorder start failed");
    };
    return opened;
  });
  const mic = page.getByRole("button", { name: "マイクから録音", exact: true });
  await mic.click();
  await expect(page.getByTestId("log")).toContainText("recorder start failed");
  expect(await tracks.evaluate(all => all.map(t => t.readyState))).toEqual(["ended"]);
  await expect(mic).toBeEnabled();
});

for (const failFirst of [false, true]) {
  test(`前のテイクのデコード${failFirst ? "失敗" : "完了"}後も次の録音の波形と位置が保たれる`, async ({ page }) => {
    await load(page, [makeTone("backing.wav", 440, 30)]);
    const ruler = page.getByTestId("ruler");
    const mic = page.getByRole("button", { name: "マイクから録音", exact: true });
    const stop = page.getByRole("button", { name: "録音を停止", exact: true });
    const ghost = page.getByTestId("rec-clip");
    const width = () => ghost.evaluate(el => el.getBoundingClientRect().width);
    const amplitude = () => canvasPixelSum(page, "[data-testid=rec-canvas]", 0.3);
    await page.evaluate(() => {
      const devices = navigator.mediaDevices;
      const get = devices.getUserMedia.bind(devices);
      let calls = 0;
      devices.getUserMedia = async constraints => {
        const stream = await get(constraints);
        if (++calls === 2) {
          for (const track of stream.getAudioTracks()) track.enabled = false;
        }
        return stream;
      };
    });
    await ruler.click({ position: { x: 70, y: 8 } });
    await mic.click();
    await expect.poll(amplitude).toBeGreaterThan(0);
    await page.evaluate((fail) => {
      const decode = AudioContext.prototype.decodeAudioData;
      AudioContext.prototype.decodeAudioData = async function (bytes) {
        AudioContext.prototype.decodeAudioData = decode;
        document.documentElement.dataset.heldTake = "yes";
        await new Promise<void>(resolve => window.addEventListener("finish-take", () => resolve(), { once: true }));
        if (fail) throw new Error("bad first take");
        return decode.call(this, bytes);
      };
    }, failFirst);
    await stop.click();
    await expect(page.locator("html")).toHaveAttribute("data-held-take", "yes");
    await ruler.click({ position: { x: 210, y: 8 } });
    await mic.click();
    await expect(ghost).toHaveCSS("left", "210px");
    await expect.poll(width).toBeGreaterThan(15);
    /* 録音中の再生を組み直すと、再生だけが予約ぶん遅れて、回っているテイクが
       聴いている音からずれる（#147）。前のテイクが現れても、ソースを張り直さない。 */
    await page.evaluate(() => {
      const start = AudioBufferSourceNode.prototype.start;
      document.documentElement.dataset.sourceStarts = "0";
      AudioBufferSourceNode.prototype.start = function (...args) {
        const el = document.documentElement;
        el.dataset.sourceStarts = String(Number(el.dataset.sourceStarts) + 1);
        return start.apply(this, args);
      };
    });
    await page.evaluate(() => window.dispatchEvent(new Event("finish-take")));
    if (failFirst) {
      await expect(page.getByTestId("log")).toContainText("デコードできませんでした");
    } else {
      await expect(page.getByTestId("clip").nth(1)).toHaveCSS("left", "70px");
    }
    await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-source-starts", "0");
    await expect(ghost).toBeVisible();
    expect(await amplitude()).toBe(0);
    const before = await width();
    await expect.poll(width).toBeGreaterThan(before);
    await stop.click();
    await expect(ghost).toHaveCount(0);
    /* 前の録音が失敗していれば、次の録音は新しいトラックになる。成功していれば、
       着地したトラックへの録り直しになる（#164）——どちらもクリップは2つ。 */
    await expect(page.getByTestId("clip")).toHaveCount(2);
    await expect(page.getByTestId("clip").last()).toHaveCSS("left", "210px");
    /* 名前はどちらも「録音 1」（失敗した録音は番号を使わない・#181）。
       録り直しになったほうだけ、テイクが2つある。 */
    await expect(page.getByTestId("track-head").last()).toContainText("録音 1");
    await expect(page.getByTestId("take-badge")).toHaveCount(failFirst ? 0 : 1);
  });
}

test("新規プロジェクトに前の録音のデコード結果を保存しない", async ({ page }) => {
  await load(page, [makeTone("old-project.wav", 330)]);
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect.poll(() => canvasPixelSum(page, "[data-testid=rec-canvas]", 0.3)).toBeGreaterThan(0);
  await page.evaluate(() => {
    const decode = AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData = async function (bytes) {
      AudioContext.prototype.decodeAudioData = decode;
      const buffer = await decode.call(this, bytes);
      document.documentElement.dataset.oldRecording = "held";
      await new Promise<void>(resolve => window.addEventListener("finish-old", () => resolve(), { once: true }));
      return buffer;
    };
  });
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-old-recording", "held");
  page.once("dialog", dialog => dialog.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(page.getByTestId("log")).toContainText("新規プロジェクトを始めました");
  await page.evaluate(() => window.dispatchEvent(new Event("finish-old")));
  await page.waitForTimeout(1600);
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await expect(page.getByTestId("rec-clip")).toHaveCount(0);
  await page.reload();
  await expect(await menuItem(page, "プロジェクト", "新規プロジェクト")).toBeDisabled();
  await expect(page.getByTestId("track-head")).toHaveCount(0);
});

/* #173: 録音中の編集で再生を組み直すと、再生だけが予約ぶん（約 60ms）止まり、
   回り続けている録音が聴いている音からずれる。編集は受け付けるが、音への反映は
   録音が終わるまで見送る。 */
test("録音中にクリップを動かしても再生を組み直さず、録音が終わってから反映する", async ({ page }) => {
  await load(page, [makeTone("backing.wav", 440, 30)]);
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("rec-clip")).toBeVisible();
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();

  /* ここから先に張られた音源を数える。 */
  await page.evaluate(() => {
    const start = AudioBufferSourceNode.prototype.start;
    document.documentElement.dataset.sourceStarts = "0";
    AudioBufferSourceNode.prototype.start = function (...args) {
      const el = document.documentElement;
      el.dataset.sourceStarts = String(Number(el.dataset.sourceStarts) + 1);
      return start.apply(this, args);
    };
  });

  /* 伴奏のクリップを 70px（1秒）右へ。2回動かす（回数ぶん積み上がる不具合だった）。 */
  const clip = page.getByTestId("clip").first();
  for (const dx of [70, 70]) {
    // 1回ずつ確定させたいので、順に待つ。
    // oxlint-disable-next-line no-await-in-loop
    const box = await clip.boundingBox();
    if (!box) throw new Error("clip not found");
    // oxlint-disable-next-line no-await-in-loop
    await page.mouse.move(box.x + 300, box.y + 60);
    // oxlint-disable-next-line no-await-in-loop
    await page.mouse.down();
    // oxlint-disable-next-line no-await-in-loop
    await page.mouse.move(box.x + 300 + dx, box.y + 60, { steps: 4 });
    // oxlint-disable-next-line no-await-in-loop
    await page.mouse.up();
  }
  /* 編集そのものは受け付けて、画面には出る。 */
  await expect(clip).toHaveCSS("left", "140px");
  /* 再生は張り直されていない（録音と再生の位置関係が動いていない）。 */
  await expect(page.locator("html")).toHaveAttribute("data-source-starts", "0");
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  /* 録ったクリップは録り始めた 0秒 に置かれる。動かした伴奏は 2秒 に保存される。 */
  await expect.poll(async () => (await savedProject(page))?.tracks.length).toBe(2);
  const saved = await savedProject(page);
  expect(saved?.tracks[0].offset).toBe(2);
  expect(saved?.tracks[1].offset).toBe(0);

  /* 次に再生したときは、動かした位置で鳴る（2本とも張られる）。 */
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-source-starts", "2");
});
