import { readFileSync } from "node:fs";
import { closeMenu, expect, load, makeTone, menu, openMenu, savedProject, setRange, setTempo, test, type Page } from "./helpers";

/** プロジェクトのローカル保存・復元・削除（#18）と、自動保存・自動復元（#80）。 */

/**
 * 自動保存が実際に書き終わるまで待つ。成功時はログを出さない作り（黙って保存する
 * のが自動保存の趣旨）なので、副作用そのもの＝IndexedDB のメタを見る。
 */
async function waitAutoSaved(page: Page) {
  await expect
    .poll(async () => savedProject(page), {
      timeout: 15_000,
    })
    .not.toBeNull();
}

/* #18: プロジェクトの保存・復元。メタと音声を IndexedDB から読む。 */
test("プロジェクトを保存してリロード後に復元できる", async ({ page }) => {
  await load(page, [makeTone("keep1.wav", 440), makeTone("keep2.wav", 330, 3)]);

  /* 音量を 50 に変更（range は fill が効かないので setZoom と同じ手で入れる）。 */
  await page.getByLabel("keep1 の音量").evaluate((el, v) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    set?.call(el, String(v));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, 0.5);
  await expect(page.getByTestId("track-head").first()).toContainText("50");

  /* クリップを右へ 140px（既定ズーム 70px/s で 2 秒）動かす → 全長 4 秒。 */
  const box = await page.getByTestId("clip").first().boundingBox();
  if (!box) throw new Error("clip not found");
  const cy = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, cy);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 140, cy, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");

  /* keep1 に EQ LOW -6dB とコンプ ON を設定（#35: fx も保存対象）。 */
  await page.getByRole("button", { name: "keep1 のエフェクト", exact: true }).click();
  await setRange(page, "[data-testid=fx-low]", -6);
  await page.getByTestId("fx-comp").click();
  await expect(page.getByTestId("fxpanel")).toContainText("-6 dB");

  /* バスの割り当ても保存対象（#13）。 */
  await page.getByTestId("track-head").first().getByTestId("bus-keys").click();

  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを保存しました");

  /* リロードすると、押さずとも前回の続きから開く（#80）。 */
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 15_000 });
  await expect(page.getByTestId("log")).toContainText("前回の続きから開きました");
  await expect(page.getByTestId("track-head").first()).toContainText("keep1");
  await expect(page.getByTestId("track-head").first()).toContainText("50");
  await expect(
    page.getByTestId("track-head").first().getByTestId("bus-keys"),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  await expect(page.getByTestId("probe-dec")).toContainText("ms");

  /* fx も復元されている（パネルの表示とコンプの ON 状態で確認）。 */
  await page.getByRole("button", { name: "keep1 のエフェクト", exact: true }).click();
  await expect(page.getByTestId("fxpanel")).toContainText("-6 dB");
  await expect(page.getByTestId("fx-comp")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "エフェクトを閉じる", exact: true }).click();

  /* 復元後も再生と書き出しが通る。 */
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect
    .poll(async () => page.getByTestId("clock-pos").textContent(), { timeout: 5000 })
    .not.toBe("00:00.00");
  await page.getByRole("button", { name: "一時停止", exact: true }).click();
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 15_000 });
  expect((await download).suggestedFilename()).toBe("prism-river-mix.wav");
});

test("保存データを消すとリロード後は素の初期状態に戻る", async ({ page }) => {
  await load(page, [makeTone("wipe.wav", 440)]);
  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを保存しました");

  await menu(page, "プロジェクト", "保存データを消す");
  await expect(page.getByTestId("log")).toContainText("保存データを削除しました");

  await page.reload();
  await openMenu(page, "プロジェクト");
  await expect(page.getByRole("menuitem", { name: "前回を復元" })).toHaveCount(0);
  await closeMenu(page);
  await expect(page.getByText("音声ファイルをここへドロップ")).toBeVisible();
  await expect(page.getByTestId("log")).not.toContainText("前回の続きから開きました");
});

/* #80 の本体: 保存を押していなくても、リロードで作業内容が戻る。 */
test("保存を押さなくても、編集した内容がリロード後に残る", async ({ page }) => {
  await load(page, [makeTone("auto1.wav", 440), makeTone("auto2.wav", 330, 3)]);
  await setRange(page, "[aria-label='auto1 の音量']", 0.5);
  await expect(page.getByTestId("track-head").first()).toContainText("50");
  await waitAutoSaved(page);

  /* 「プロジェクトを保存（この端末）」は一度も押していない。 */
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 15_000 });
  await expect(page.getByTestId("track-head").first()).toContainText("auto1");
  await expect(page.getByTestId("track-head").first()).toContainText("50");
});

/* 生成トラック（#54 / #55）は元ファイルが手元に無いので、失うと本当に戻せない。 */
test("打ち込んだドラムも、保存を押さずにリロードして戻る", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await page.getByTestId("drum-preset-empty").click();
  await page.getByTestId("drum-kick-5").click();
  await expect(page.getByTestId("drum-kick-5")).toHaveAttribute("aria-pressed", "true");
  await waitAutoSaved(page);

  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });
  await page.getByRole("button", { name: /のドラム$/ }).click();
  await expect(page.getByTestId("drum-kick-5")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("drum-kick-0")).toHaveAttribute("aria-pressed", "false");
});

/* #214: パターンは自分のテンポを持たない。戻すときはプロジェクトのテンポで鳴らす。 */
test("テンポを変えたドラムと打ち込みは、リロードしても同じテンポ・同じ長さで戻る", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await menu(page, "追加", "打ち込みを追加");
  await setTempo(page, 90);
  /* ドラム 2小節＝5.33 秒、打ち込み 1小節＝2.67 秒。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:05.33", { timeout: 15_000 });
  await expect
    .poll(async () => {
      const saved = await savedProject(page);
      return [saved?.bpm, ...(saved?.tracks.map((t) => t.trimEnd.toFixed(2)) ?? [])];
    }, { timeout: 15_000 })
    .toEqual([90, "5.33", "2.67"]);

  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 15_000 });
  await expect(page.getByTestId("bpm")).toHaveValue("90");
  await expect(page.locator(".clock i")).toHaveText("/ 00:05.33");
  await expect(page.getByTestId("log")).not.toContainText("失敗");
  const saved = await savedProject(page);
  expect(saved?.tracks.map((t) => t.trimEnd.toFixed(2))).toEqual(["5.33", "2.67"]);
});

test("自動保存を切ると、編集はリロード後に残らない", async ({ page }) => {
  await load(page, [makeTone("off.wav", 440)]);
  await waitAutoSaved(page);

  await openMenu(page, "プロジェクト");
  await page.getByTestId("autosave").click();
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("autosave")).toHaveAttribute("aria-checked", "false");
  await closeMenu(page);
  await setRange(page, "[aria-label='off の音量']", 0.5);
  await expect(page.getByTestId("track-head").first()).toContainText("50");

  /* 切ったあとの編集は書かれない（切る前の状態のまま戻る）。 */
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });
  await expect(page.getByTestId("track-head").first()).toContainText("85");
  /* 設定自体もリロードをまたいで残る。 */
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("autosave")).toHaveAttribute("aria-checked", "false");
});

/* 全部消したことは保存に反映しない。誤って消した作業が保存データごと消えるのを
   避けるための判断で、戻す道（「前回を復元」）が残ることまで含めて固定する。 */
test("トラックを全部消しても保存データは残り、前回を復元で戻せる", async ({ page }) => {
  await load(page, [makeTone("keepme.wav", 440)]);
  await waitAutoSaved(page);

  /* ヘッダの中央はバス行のボタンに当たる（#161）ので、名前を押して選ぶ。 */
  await page.getByTestId("track-head").first().locator(".head-name").click();
  await page.keyboard.press("Delete");
  await expect(page.getByTestId("track-head")).toHaveCount(0);

  /* 削除も touched なので自動保存が予約される。その待ち時間（1.2秒）を過ぎても
     保存データが残っていることを見る——ここを待たないと、消す実装でも通ってしまう。 */
  await page.waitForTimeout(2500);
  expect(await savedProject(page)).not.toBeNull();

  /* 空になっても保存は消えないので、ボタンが出て戻せる。 */
  await menu(page, "プロジェクト", "前回を復元");
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });
  await expect(page.getByTestId("track-head").first()).toContainText("keepme");
});

/* 壊れた保存データで起動できなくなるのが最悪なので、空で立ち上がって理由を出す。 */
test("保存データが壊れていても起動でき、理由が出る", async ({ page }) => {
  await load(page, [makeTone("broken.wav", 440)]);
  await waitAutoSaved(page);

  /* メタは残したまま音声だけ消す＝復元の途中で失敗する形にする。 */
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("prism-river");
    open.addEventListener("success", () => {
      const db = open.result;
      const tx = db.transaction("audio", "readwrite");
      tx.objectStore("audio").clear();
      tx.addEventListener("complete", () => { db.close(); resolve(); });
      tx.addEventListener("abort", () => reject(tx.error));
    });
  }));

  await page.reload();
  await expect(page.getByTestId("log")).toContainText("復元に失敗しました", { timeout: 15_000 });
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  /* 起動はできているので、そのまま読み込み直せる。 */
  await load(page, [makeTone("again.wav", 440)]);
});

test("復元中にリロード・デコード失敗があっても元の保存から再試行できる", async ({ page }) => {
  await load(page, [makeTone("first.wav", 330), makeTone("second.wav", 550)]);
  await page.getByRole("button", { name: "first のエフェクト", exact: true }).click();
  await page.getByTestId("fx-comp").click();
  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを保存しました");
  const saved = () => savedProject(page);
  const original = await saved();

  await page.addInitScript(() => {
    let count = 0;
    const decode = AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData = async function (bytes) {
      if (++count === 2) {
        if (sessionStorage.getItem("interrupted")) throw new Error("test decode failure");
        sessionStorage.setItem("interrupted", "yes");
        await new Promise<void>(() => {});
      }
      return decode.call(this, bytes);
    };
  });
  await page.reload();
  await page.waitForFunction(() => sessionStorage.getItem("interrupted") === "yes");
  // 2本目の復元を保留したまま、自動保存の待ち時間を超える。
  await page.waitForTimeout(1800);
  expect(await saved()).toEqual(original);
  await page.reload();
  await expect(page.getByTestId("log")).toContainText("test decode failure");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  expect(await saved()).toEqual(original);

  await menu(page, "プロジェクト", "前回を復元");
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await expect(page.getByTestId("track-head").nth(1)).toContainText("second");
  await setRange(page, "[aria-label='first の音量']", 0.42);
  await expect.poll(saved).not.toEqual(original);
  const meta = (await saved())!;
  expect(meta.tracks).toHaveLength(2);
  expect(meta.tracks[0].vol).toBe(0.42);
});

test("保存が途中で失敗しても直前の2本を音声ごと復元できる", async ({ page }) => {
  await openMenu(page, "プロジェクト");
  await page.getByTestId("autosave").click();
  await load(page, [makeTone("short.wav", 330, 1), makeTone("long.wav", 550, 3)]);
  const save = () => menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await save();
  await expect(page.getByTestId("log")).toContainText("プロジェクトを保存しました");
  await page.getByRole("button", { name: "short を削除", exact: true }).click();
  await page.evaluate(() => {
    // 旧保存形式はlocalStorage、新保存形式では同一トランザクションのメタ書き込みを失敗させる。
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "prism-river.project") throw new DOMException("test quota", "QuotaExceededError");
      return set.call(this, key, value);
    };
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.name === "project") request.addEventListener("success", () => this.transaction.abort());
      return request;
    };
  });
  await save();
  await expect(page.getByTestId("log")).toContainText("保存に失敗しました");
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveText([/short/, /long/]);
  await expect(page.locator(".clock i")).toHaveText("/ 00:03.00");
  await page.getByRole("button", { name: "long を削除", exact: true }).click();
  await expect(page.locator(".clock i")).toHaveText("/ 00:01.00");
  await save();
  await expect(page.getByTestId("log")).toContainText("プロジェクトを保存しました");
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveText([/short/]);
});

test("旧形式の保存を復元し、localStorageが満杯でも新形式で保存できる", async ({ page }) => {
  await openMenu(page, "プロジェクト");
  await page.getByTestId("autosave").click();
  const wav = makeTone("legacy.wav", 440);
  await load(page, [wav]);
  const save = () => menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await save();
  await expect(page.getByTestId("log")).toContainText("プロジェクトを保存しました");
  const meta = await savedProject(page);
  await page.evaluate(async ({ json, pcm }) => {
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase("prism-river");
      req.addEventListener("success", () => resolve());
      req.addEventListener("error", () => reject(req.error));
    });
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open("prism-river", 1);
      req.addEventListener("upgradeneeded", () => {
        const audio = req.result.createObjectStore("audio");
        audio.put(new Blob([Uint8Array.from(atob(pcm), c => c.charCodeAt(0))]), 0);
      });
      req.addEventListener("success", () => { req.result.close(); resolve(); });
      req.addEventListener("error", () => reject(req.error));
    });
    localStorage.setItem("prism-river.project", json);
  }, { json: JSON.stringify(meta), pcm: readFileSync(wav).toString("base64") });
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveText([/legacy/]);
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); };
  });
  await setRange(page, "#mVol", 0.42);
  await save();
  await expect(page.getByTestId("log")).toContainText("プロジェクトを保存しました");
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveText([/legacy/]);
  await expect(page.locator("#mVol")).toHaveValue("0.42");
});

test("別タブが音声を入れ替えた後の自動保存でも、設定と同じ音声が残る", async ({ page, context }) => {
  await load(page, [makeTone("left.wav", 330), makeTone("right.wav", 660)]);
  await waitAutoSaved(page);
  const other = await context.newPage();
  try {
    await other.route(/https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/, r => r.abort());
    await other.goto("/");
    await expect(other.getByTestId("track-head")).toHaveCount(2);
    await other.getByRole("button", { name: "left を削除", exact: true }).click();
    await expect.poll(async () => (await savedProject(other))?.tracks.length).toBe(1);
    await setRange(page, "#mVol", 0.4);
    await expect.poll(async () => (await savedProject(page))?.masterVol).toBe(0.4);
    await page.reload();
    await expect(page.getByTestId("track-head")).toHaveText([/left/, /right/]);
  } finally {
    await other.close();
  }
});

test("空き容量の見積もりが音声より小さくても設定だけ手動保存できる", async ({ page }) => {
  await openMenu(page, "プロジェクト");
  await page.getByTestId("autosave").click();
  await load(page, [makeTone("quota.wav", 440)]);
  const save = () => menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await save();
  await expect(page.getByTestId("log")).toContainText("プロジェクトを保存しました");
  await page.evaluate(() => {
    navigator.storage.estimate = async () => ({ usage: 1000000, quota: 1008192 });
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "audio") throw new Error("unexpected audio rewrite");
      return put.apply(this, args);
    };
  });
  await setRange(page, "#mVol", 0.42);
  await save();
  await expect.poll(async () => (await savedProject(page))?.masterVol).toBe(0.42);
  await page.reload();
  await expect(page.locator("#mVol")).toHaveValue("0.42");
});
