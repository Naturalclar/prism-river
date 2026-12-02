import { readFileSync, statSync } from "node:fs";
import type { Download } from "@playwright/test";
import {
  closeMenu,
  expect,
  failRenders,
  load,
  makeTone,
  menu,
  menuItem,
  openMenu,
  setRange,
  setTempo,
  stallRenders,
  test,
  wavWindowPeak,
  type Page,
} from "./helpers";

/** ミックスの書き出し（WAV / webm）と保存経路の失敗からの復帰。 */

test("ミックスを書き出すとオフラインレンダーの計測値が出る", async ({ page }) => {
  await load(page, [makeTone("mix1.wav", 440), makeTone("mix2.wav", 550)]);

  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");

  await expect(page.getByTestId("probe-off")).toContainText("ms", { timeout: 15_000 });
  await expect(page.getByTestId("log")).toContainText("書き出しました");
  expect((await download).suggestedFilename()).toBe("prism-river-mix.wav");

  /* レンダーは実時間より十分速いこと（v0 の実測は約323倍速）。 */
  const ms = Number.parseFloat((await page.getByTestId("probe-off").textContent()) ?? "0");
  expect(ms).toBeGreaterThan(0);
  expect(ms).toBeLessThan(2000);
  /* ドラム / 打ち込みが無ければ作り直しも待たない（#270）。待ちが入れば値に添えて出る。 */
  await expect(page.getByTestId("probe-off")).not.toContainText("待ち");
});

/* 保存経路が失敗しても bouncing が戻り、ボタンが使える状態に復帰する回帰。
   （Artifact ビューアで capability 取得が reject するケースの再現） */
test("保存に失敗しても書き出しボタンは無効のままにならない", async ({ page }) => {
  await page.addInitScript(() => {
    window.claude = { use: () => Promise.reject(new Error("downloads unavailable")) };
  });
  await page.goto("/");
  await load(page, [makeTone("stuck.wav", 440)]);

  const bounce = await menuItem(page, "書き出し", "WAV で書き出す");
  await bounce.click();
  await expect(page.getByTestId("probe-off")).toContainText("ms", { timeout: 15_000 });
  await openMenu(page, "書き出し");
  await expect(bounce).toBeEnabled();
  await expect(page.getByTestId("log")).toContainText("ファイル保存が使えない");
  /* afterEach の「ページ例外ゼロ」も本テストの検証対象:
     修正前は use() の reject が unhandled rejection になっていた。 */
});

/* #49: 書き出したあとに編集すると、レンダー結果はもう今のミックスではない。
   「レンダーを試聴」が古い音を黙って鳴らしていた回帰。音に効かない変更
   （ズーム）では捨てないことも、同じテストで固定しておく。 */
test("編集するとレンダー結果は捨てられ、表示だけの変更では残る", async ({ page }) => {
  await load(page, [makeTone("stale1.wav", 440), makeTone("stale2.wav", 330)]);
  /* 試聴は書き出しメニューの項目。レンダー結果が無いときは無効になる（#160）。 */
  const audition = page.getByRole("menuitem", { name: /レンダーを試聴/ });

  const first = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await openMenu(page, "書き出し");
  await expect(audition).toBeEnabled({ timeout: 15_000 });
  await first;

  /* ズームは波形の見え方だけなので、レンダー結果はそのまま使える。 */
  await setRange(page, "#zoom", 200);
  await expect(audition).toBeEnabled();

  /* トラックを消すと、その音を含んだレンダーは今のミックスと違う。
     開いたメニューがヘッダに重ならないよう、先に閉じる。 */
  await closeMenu(page);
  await page.getByRole("button", { name: /を削除/ }).first().click();
  await openMenu(page, "書き出し");
  await expect(audition).toBeDisabled();

  /* 音量のような「消さない編集」でも同じこと。 */
  const second = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await openMenu(page, "書き出し");
  await expect(audition).toBeEnabled({ timeout: 15_000 });
  await second;
  await setRange(page, "#mVol", 0.4);
  await expect(audition).toBeDisabled();
});

/* webm はオフラインの一括レンダーと違い、実時間で再生しながら録る（仕様）。
   テスト音源を短く保つのはそのため。 */
test("webm 書き出しで Opus のファイルが降りてくる", async ({ page }) => {
  await load(page, [makeTone("wm.wav", 440, 2)]);

  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "webm で書き出す");
  await expect(page.getByTestId("log")).toContainText("webm を書き出しました", {
    timeout: 20_000,
  });

  const d = await download;
  expect(d.suggestedFilename()).toBe("prism-river-mix.webm");
  const file = await d.path();
  if (!file) throw new Error("download path unavailable");
  expect(statSync(file).size).toBeGreaterThan(1000);
  /* WebM (Matroska) のマジックナンバー 0x1A45DFA3 で始まっている。 */
  const head = readFileSync(file).subarray(0, 4);
  expect([...head]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);

  await expect(page.getByTestId("probe-webm")).toContainText("実時間");
});

/* #51: 書き出しは同時に1つだけ。webm は実時間かかるので、その最中に WAV / MP3
   を押せると同じミックスのレンダーが2本並走し、長尺ではピークメモリが倍になる。
   ログ行は1つしかないので、後から出た結果が先の結果を消しもする。 */
test("書き出し中は他の書き出しを始められない", async ({ page }) => {
  await load(page, [makeTone("excl.wav", 440, 3)]);
  const wav = page.getByRole("menuitem", { name: "WAV で書き出す", exact: true });
  const webm = page.getByRole("menuitem", { name: /webm/ });
  const mp3 = page.getByRole("menuitem", { name: /MP3/ });

  const download = page.waitForEvent("download");
  await openMenu(page, "書き出し");
  await webm.click();

  /* webm は実時間（3秒）なので、その間ずっと他の2つも押せない。
     閉じたメニューのボタンにも書き出し中と出る（#160）。 */
  await expect(page.getByTestId("menu-export")).toHaveText(/書き出し中/);
  await openMenu(page, "書き出し");
  await expect(webm).toHaveText("webm 書き出し中 …");
  await expect(webm).toBeDisabled();
  await expect(wav).toBeDisabled();
  await expect(mp3).toBeDisabled();

  await expect(page.getByTestId("log")).toContainText("webm を書き出しました", {
    timeout: 20_000,
  });
  await download;

  /* 終わったら3つとも戻る（#4 と同じ「無効のまま死なない」の確認）。 */
  await expect(wav).toBeEnabled();
  await expect(webm).toBeEnabled();
  await expect(mp3).toBeEnabled();
});

/* #20: MP3（LAME / WASM）のオフライン書き出し。webm と違い実時間はかからない。 */
test("MP3 で書き出すと WASM エンコードの計測値が出る", async ({ page }) => {
  await load(page, [makeTone("mp1.wav", 440, 3), makeTone("mp2.wav", 550, 3)]);

  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "MP3 で書き出す");
  await expect(page.getByTestId("log")).toContainText("MP3 を書き出しました", { timeout: 20_000 });

  const d = await download;
  expect(d.suggestedFilename()).toBe("prism-river-mix.mp3");
  const file = await d.path();
  if (!file) throw new Error("download path unavailable");
  const bytes = readFileSync(file);

  /* ヘッダ: ID3v2 タグ、または MPEG フレーム同期（0xFF + 上位3bit）。 */
  const sync = bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
  const id3 = bytes.subarray(0, 3).toString() === "ID3";
  expect(sync || id3).toBe(true);

  /* CBR 192kbps の3秒 ≈ 72KB。同じ尺の WAV（≈0.5MB）より桁で小さい。 */
  expect(bytes.length).toBeGreaterThan(40_000);
  expect(bytes.length).toBeLessThan(150_000);

  /* エンコード時間のテレメトリが埋まり、実時間より速い（=1倍超）と表示される。 */
  await expect(page.getByTestId("probe-mp3")).toContainText("ms");
  await expect(page.getByTestId("probe-mp3")).toContainText("倍速");
});

for (const format of ["WAV", "選択WAV", "MP3", "webm"] as const) {
  test(`${format}のレンダー中に編集しても古い試聴結果が復活しない`, async ({ page }) => {
    await load(page, [makeTone("revision.wav", 440, 1)]);
    if (format === "選択WAV") {
      const ruler = await page.getByTestId("ruler").boundingBox();
      if (!ruler) throw new Error("ruler not found");
      await page.mouse.move(ruler.x + 14, ruler.y + 8);
      await page.mouse.down();
      await page.mouse.move(ruler.x + 56, ruler.y + 8, { steps: 4 });
      await page.mouse.up();
    }
    // Hold only the first render's completion, after the actual graph has rendered.
    await page.evaluate(() => {
      const render = OfflineAudioContext.prototype.startRendering;
      OfflineAudioContext.prototype.startRendering = async function () {
        OfflineAudioContext.prototype.startRendering = render;
        const buf = await render.call(this);
        document.documentElement.dataset.renderReady = "true";
        await new Promise<void>((resolve) => window.addEventListener("release-render", () => resolve(), { once: true }));
        return buf;
      };
    });
    const names = { WAV: "WAV で書き出す", "選択WAV": /選択範囲を WAV/, MP3: /MP3 で書き出す/, webm: /webm で書き出す/ };
    const button = page.getByRole("menuitem", { name: names[format], exact: format === "WAV" });
    const first = page.waitForEvent("download");
    await openMenu(page, "書き出し");
    await button.click();
    await expect(page.locator("html")).toHaveAttribute("data-render-ready", "true");
    await setRange(page, "#mVol", 0);
    await page.evaluate(() => window.dispatchEvent(new Event("release-render")));
    await first;
    await openMenu(page, "書き出し");
    await expect(button).toBeEnabled();
    const audition = page.getByRole("menuitem", { name: "レンダーを試聴" });
    await expect(audition).toBeDisabled();
    const next = page.waitForEvent("download");
    await menu(page, "書き出し", "WAV で書き出す");
    await next;
    await openMenu(page, "書き出し");
    await expect(audition).toBeEnabled();
  });
}

test("WebMの再開待ちから他形式をロックし、再開拒否後はもう一度書き出せる", async ({ page }) => {
  await page.evaluate(() => {
    const decode = AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData = async function (bytes) {
      AudioContext.prototype.decodeAudioData = decode;
      const buffer = await decode.call(this, bytes);
      await this.suspend();
      const resume = this.resume.bind(this);
      this.resume = async () => {
        this.resume = resume;
        document.documentElement.dataset.resumePending = "yes";
        await new Promise<void>((_, reject) => {
          window.addEventListener("reject-resume", () => reject(new Error("resume failed")), { once: true });
        });
      };
      return buffer;
    };
  });
  await load(page, [makeTone("resume.wav", 440, 1)]);
  const webm = page.getByRole("menuitem", { name: /webm/ });
  const wav = page.getByRole("menuitem", { name: "WAV で書き出す", exact: true });
  const mp3 = page.getByRole("menuitem", { name: /MP3 で書き出す/ });
  await openMenu(page, "書き出し");
  await webm.click();
  await expect(page.locator("html")).toHaveAttribute("data-resume-pending", "yes");
  await openMenu(page, "書き出し");
  await expect(wav).toBeDisabled();
  await expect(mp3).toBeDisabled();
  await expect(webm).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event("reject-resume")));
  await expect(page.getByTestId("log")).toContainText("resume failed");
  await expect(wav).toBeEnabled();
  await expect(mp3).toBeEnabled();
  const download = page.waitForEvent("download");
  await openMenu(page, "書き出し");
  await webm.click();
  expect((await download).suggestedFilename()).toBe("prism-river-mix.webm");
});

/* ── #270: ドラム / 打ち込みの作り直しが載る前の書き出し ────────────────── */

/** ドラムを足して、各小節の 3 拍目（8 列目。格子は 1 小節ぶんで、2 小節とも鳴る）にだけキックを置く。 */
async function drumsWithKicks(page: Page) {
  await menu(page, "追加", "ドラムを追加");
  await page.getByTestId("drum-preset-empty").click();
  await page.getByTestId("drum-kick-8").click();
  await expect(page.getByTestId("log")).toContainText("2発", { timeout: 10_000 });
}

/** 書き出しが済むのを待って、落ちてきた WAV のパスを返す。 */
async function wavAfter(page: Page, download: Promise<Download>): Promise<string> {
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 30_000 });
  const file = await (await download).path();
  if (!file) throw new Error("download path unavailable");
  return file;
}

test("テンポを変えてすぐ書き出しても、作り直しを待って新しいテンポのドラムが書かれる（#270）", async ({ page }) => {
  await drumsWithKicks(page);
  /* 作り直しを遅らせて、載る前に書き出しを押す。 */
  await stallRenders(page, 1500);
  await setTempo(page, 90);
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("ドラム / 打ち込みを作り直しています …");
  const file = await wavAfter(page, download);

  /* 90BPM の 16 分は 1/6 秒: キックは 8 / 6 = 1.33 秒と (16 + 8) / 6 = 4 秒。古いテンポのパターンが
     書かれていれば 120BPM の位置（1 秒・3 秒）に立つ。 */
  const hit = wavWindowPeak(file, 1.333, 1.433);
  expect(hit).toBeGreaterThan(3000);
  expect(wavWindowPeak(file, 4, 4.1)).toBeGreaterThan(3000);
  expect(wavWindowPeak(file, 0, 1.32)).toBeLessThan(hit / 10);
  expect(wavWindowPeak(file, 1.9, 3.98)).toBeLessThan(hit / 10);
  /* 待った時間はレンダーの時間に入れず、別に添える。 */
  await expect(page.getByTestId("probe-off")).toContainText("作り直し待ち");
});

test("待っている間にテンポを変え直したら、変え直した後のテンポで書き出す（#270）", async ({ page }) => {
  await drumsWithKicks(page);
  await stallRenders(page, 1500);
  await setTempo(page, 90);
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("ドラム / 打ち込みを作り直しています …");
  /* 90 の作り直しが載る前に、もう一度変える。 */
  await setTempo(page, 60);
  const file = await wavAfter(page, download);

  /* 60BPM の 16 分は 0.25 秒: 2 秒と 6 秒。全長も 60BPM の 2 小節（8 秒）。 */
  const hit = wavWindowPeak(file, 2, 2.1);
  expect(hit).toBeGreaterThan(3000);
  expect(wavWindowPeak(file, 6, 6.1)).toBeGreaterThan(3000);
  expect(wavWindowPeak(file, 0, 1.98)).toBeLessThan(hit / 10);
  expect(wavWindowPeak(file, 2.6, 5.98)).toBeLessThan(hit / 10);
});

test("待っていた作り直しが失敗したら、古いテンポの音は書き出さずに理由を出す（#270）", async ({ page }) => {
  await drumsWithKicks(page);
  let downloads = 0;
  page.on("download", () => downloads++);
  await stallRenders(page, 1500);
  /* テンポを変えた作り直しを、自動のやり直し（#271）も含めて失敗させる。 */
  await failRenders(page, 2);
  await setTempo(page, 90);
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("ドラム / 打ち込みを作り直しています …");
  const log = page.getByTestId("log");
  await expect(log).toContainText("書き出しに失敗しました", { timeout: 15_000 });
  await expect(log).toContainText("ドラム 1 を今のテンポ・拍子で作り直せなかった");
  /* 直し方（トラックの「⚠」＝作り直す・#271）も添える。 */
  await expect(log).toContainText("「⚠」（作り直す。ヘッダ、畳んでいるときは左の帯にあります）を押してから");
  /* 押し直しても同じ（失敗したまま古い音が残っている間は書き出さない）。ボタンは戻る。 */
  await stallRenders(page, 0);
  const wav = await menuItem(page, "書き出し", "WAV で書き出す");
  await expect(wav).toBeEnabled();
  await wav.click();
  await expect(log).toContainText("作り直せなかった");
  await page.waitForTimeout(500);
  expect(downloads).toBe(0);
});

/* ── #271: 作り直せていないトラックと書き出し ─────────────────────────── */

test("作り直せていない間は書き出さず、ヘッダの「作り直す」の後は新しいテンポで書き出す（#271）", async ({ page }) => {
  await drumsWithKicks(page);
  let downloads = 0;
  page.on("download", () => downloads++);
  await failRenders(page, 2);
  await setTempo(page, 90);
  const retry = page.getByTestId("stale-retry");
  await expect(retry).toBeVisible({ timeout: 10_000 });
  const log = page.getByTestId("log");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(log).toContainText("書き出しに失敗しました", { timeout: 15_000 });
  await expect(log).toContainText("ドラム 1 の「⚠」（作り直す。");
  /* テンポだけでなく拍子でも起きるので、「古いテンポの音」とは言わない。 */
  await expect(log).toContainText("今のテンポ・拍子に合わない音のまま書き出さないため");
  await page.waitForTimeout(300);
  expect(downloads).toBe(0);

  await retry.click();
  await expect(retry).toHaveCount(0, { timeout: 10_000 });
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  const file = await wavAfter(page, download);
  /* 90BPM の位置（1.33 秒・4 秒）にキック。 */
  const hit = wavWindowPeak(file, 1.333, 1.433);
  expect(hit).toBeGreaterThan(3000);
  expect(wavWindowPeak(file, 4, 4.1)).toBeGreaterThan(3000);
  expect(wavWindowPeak(file, 0, 1.32)).toBeLessThan(hit / 10);
});

test("失敗の印が残っていても、テンポを戻して音が今のテンポに合っていれば書き出す（#270 / #271）", async ({ page }) => {
  await drumsWithKicks(page);
  await failRenders(page, 2);
  await setTempo(page, 90);
  await expect(page.getByTestId("stale-retry")).toBeVisible({ timeout: 10_000 });
  /* 120 に戻す。鳴っている 120BPM の音がそのまま今のテンポの音なので、作り直しは積まれない
     （失敗の印は残ったまま）。それでも書き出しは止めない。 */
  await setTempo(page, 120);
  await expect(page.getByTestId("stale-retry")).toHaveCount(0);
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  const file = await wavAfter(page, download);
  /* 120BPM の 16 分は 1/8 秒: キックは 1 秒と 3 秒。待ちも入らない。 */
  const hit = wavWindowPeak(file, 1, 1.1);
  expect(hit).toBeGreaterThan(3000);
  expect(wavWindowPeak(file, 3, 3.1)).toBeGreaterThan(3000);
  expect(wavWindowPeak(file, 1.6, 2.98)).toBeLessThan(hit / 10);
  await expect(page.getByTestId("probe-off")).not.toContainText("待ち");
});

test("390px でヘッダ列を畳んでいても、帯に ⚠ が出て、押せば作り直して書き出せる（#271）", async ({ page }) => {
  /* 狭い画面では開いた時点でヘッダ列を畳む（#225）。 */
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await drumsWithKicks(page);
  await page.getByRole("button", { name: "ドラムを閉じる" }).click();
  await expect(page.getByTestId("rack")).toHaveClass(/folded/);
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  let downloads = 0;
  page.on("download", () => downloads++);
  await failRenders(page, 2);
  await setTempo(page, 90);
  const retry = page.getByTestId("stale-retry");
  await expect(retry).toBeVisible({ timeout: 10_000 });
  await expect(retry).toHaveAccessibleName("ドラム 1 を今のテンポ・拍子で作り直す");
  await expect(retry).toHaveAttribute("aria-description", /今のテンポ・拍子に合わない音のまま/);
  /* 帯（幅 28px）の中に収まり、当たり判定は 24px 四方。 */
  const strip = (await page.getByTestId("track-strip").boundingBox())!;
  const box = (await retry.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(strip.x);
  expect(box.x + box.width).toBeLessThanOrEqual(strip.x + strip.width + 0.5);
  expect(box.y + box.height).toBeLessThanOrEqual(strip.y + strip.height + 0.5);
  const hit = await retry.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const on = (x: number, y: number) => el.contains(document.elementFromPoint(x, y));
    return on(cx - 11.5, cy) && on(cx + 11.5, cy) && on(cx, cy - 11.5) && on(cx, cy + 11.5);
  });
  expect(hit).toBe(true);

  const log = page.getByTestId("log");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(log).toContainText("畳んでいるときは左の帯にあります", { timeout: 15_000 });
  await page.waitForTimeout(300);
  expect(downloads).toBe(0);

  await retry.click();
  await expect(retry).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByTestId("track-strip")).toHaveCount(1);
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  const file = await wavAfter(page, download);
  expect(wavWindowPeak(file, 1.333, 1.433)).toBeGreaterThan(3000);
});
