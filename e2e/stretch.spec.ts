import type { Page } from "@playwright/test";
import { expect, load, makeTone, menu, test, wavWindowHz } from "./helpers";

/**
 * タイムストレッチ / ピッチシフト（#25）。Rubber Band（WASM）をオフラインで
 * 掛ける。見るのは「速さだけ変わって高さは変わらない」——`playbackRate` と
 * 何が違うのかがここにしか出ないので、書き出した WAV の周波数まで見る。
 */

/** トラックの移調・テンポパネルを開く。 */
async function openPanel(page: Page, name: string) {
  await page.getByRole("button", { name: `${name} の移調・テンポ`, exact: true }).click();
  await expect(page.getByTestId("stretchpanel")).toBeVisible();
}

/** 書き出した WAV を受け取る。 */
async function exportWav(page: Page): Promise<string> {
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 30_000 });
  const p = await (await download).path();
  if (!p) throw new Error("download path unavailable");
  return p;
}

test("0.5倍速にすると尺が2倍になり、計測値が出る", async ({ page }) => {
  await load(page, [makeTone("slow.wav", 440, 2)]);
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");
  await openPanel(page, "slow");

  await page.getByTestId("stretch-tempo-0.5").click();
  await expect(page.getByTestId("log")).toContainText("テンポ 0.5x", { timeout: 30_000 });
  /* 尺が2倍になる（クリップも時計もここで決まる）。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00", { timeout: 30_000 });
  await expect(page.getByTestId("stretch-tempo-val")).toHaveText("0.50x");

  /* #25 の確認方法どおり、処理時間をテレメトリに出す。 */
  await expect(page.getByTestId("probe-stretch")).toContainText("ms");
  await expect(page.getByTestId("probe-stretch")).toContainText("倍速");
});

/* 本命: ピッチが変わらないこと。playbackRate では絶対に通らない。 */
test("テンポを落としてもピッチは変わらない", async ({ page }) => {
  await load(page, [makeTone("pitch.wav", 440, 3)]);
  await openPanel(page, "pitch");

  /* まず素のままの周波数を測る（測り方の較正も兼ねる）。 */
  const before = wavWindowHz(await exportWav(page), 0.5, 1.5);
  expect(before).toBeGreaterThan(430);
  expect(before).toBeLessThan(450);

  await page.getByTestId("stretch-tempo-0.5").click();
  await expect(page.locator(".clock i")).toHaveText("/ 00:06.00", { timeout: 30_000 });

  const after = wavWindowHz(await exportWav(page), 1, 2);
  expect(after).toBeGreaterThan(430);
  expect(after).toBeLessThan(450);
});

test("ピッチだけ +12半音 上げると尺は変わらず高さが倍になる", async ({ page }) => {
  await load(page, [makeTone("up.wav", 220, 3)]);
  await openPanel(page, "up");

  await page.getByTestId("stretch-pitch").press("End");
  await page.getByRole("button", { name: "このキーを適用" }).click();
  await expect(page.getByTestId("log")).toContainText("ピッチ +12半音", { timeout: 30_000 });
  await expect(page.locator(".pitch-controls [role=status]")).toContainText("適用中 +12 半音");
  /* 尺は動かない。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:03.00");

  const hz = wavWindowHz(await exportWav(page), 0.5, 1.5);
  expect(hz).toBeGreaterThan(420);
  expect(hz).toBeLessThan(460);
});

const stretchWorker = /\/assets\/stretchworker-.*\.js$/;

/** 書き出しが待ちに入るまで Worker の起動を止めておく。 */
async function holdStretchWorker(page: Page, fail = false): Promise<() => void> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route(stretchWorker, async (route) => {
    await gate;
    if (fail) await route.abort();
    else await route.continue();
  });
  return release;
}

test("移調を計算中に始めた WAV 書き出しにも、新しいピッチが入る", async ({ page }) => {
  const release = await holdStretchWorker(page);
  await load(page, [makeTone("export-pitch.wav", 440, 3)]);
  await openPanel(page, "export-pitch");
  const pitch = page.getByTestId("stretch-pitch");
  await pitch.press("ArrowRight");
  await pitch.press("ArrowRight");
  await pitch.press("ArrowRight");
  await page.getByRole("button", { name: "このキーを適用" }).click();
  await expect(page.getByTestId("log")).toContainText("ピッチ +3半音 を計算中");

  let file: string;
  try {
    [file] = await Promise.all([
      exportWav(page),
      expect(page.getByTestId("log")).toContainText("ストレッチの計算を待っています").then(release),
    ]);
  } finally {
    release();
  }
  const hz = wavWindowHz(file, 0.5, 1.5);
  expect(hz).toBeGreaterThan(510);
  expect(hz).toBeLessThan(535);
});

test("書き出しの待ち時間中にストレッチが失敗したら止まり、設定を戻せば書き出せる", async ({ page }) => {
  const release = await holdStretchWorker(page, true);
  await load(page, [makeTone("broken-stretch.wav", 440, 3)]);
  await openPanel(page, "broken-stretch");

  const downloads: string[] = [];
  page.on("download", (download) => downloads.push(download.suggestedFilename()));
  try {
    await page.getByTestId("stretch-tempo-0.5").click();
    await expect(page.getByTestId("log")).toContainText("テンポ 0.5x");
    await menu(page, "書き出し", "WAV で書き出す");
    await expect(page.getByTestId("log")).toContainText("ストレッチの計算を待っています");
  } finally {
    release();
  }
  await expect(page.getByTestId("log")).toContainText("ストレッチに失敗したため止めました");
  expect(downloads).toEqual([]);

  await page.unroute(stretchWorker);
  await page.getByTestId("stretch-reset").click();
  const hz = wavWindowHz(await exportWav(page), 0.5, 1.5);
  expect(hz).toBeGreaterThan(430);
  expect(hz).toBeLessThan(450);
});

test("等倍に戻すと元の尺と音に戻る（掛け直しは元の音から）", async ({ page }) => {
  await load(page, [makeTone("back.wav", 440, 2)]);
  await openPanel(page, "back");

  await page.getByTestId("stretch-tempo-0.5").click();
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00", { timeout: 30_000 });
  /* 0.5倍 → 2倍 と続けて掛けても、掛け合わせ（0.25倍速・8秒）にはならない。 */
  await page.getByTestId("stretch-tempo-1.5").click();
  await expect(page.locator(".clock i")).toHaveText("/ 00:01.33", { timeout: 30_000 });

  await page.getByTestId("stretch-reset").click();
  await expect(page.getByTestId("log")).toContainText("等倍に戻しました", { timeout: 30_000 });
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");
});

test("トリムした位置はストレッチしても比例して残る", async ({ page }) => {
  await load(page, [makeTone("trimmed.wav", 440, 4)]);

  /* 右端を 140px（＝2秒ぶん）縮めて、実効長を 2秒 にする。 */
  const box = await page.getByTestId("clip").boundingBox();
  if (!box) throw new Error("clip not found");
  const cy = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width - 4, cy);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 4 - 140, cy, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");

  await openPanel(page, "trimmed");
  await page.getByTestId("stretch-tempo-0.5").click();
  /* 素材が 8秒 になり、トリムも比例して伸びるので実効長は 4秒。
     比例させないと「素材の真ん中で切れる」ようになる。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00", { timeout: 30_000 });
});

test("保存 → リロード → 復元でストレッチが戻る", async ({ page }) => {
  await load(page, [makeTone("keepts.wav", 440, 2)]);
  await openPanel(page, "keepts");
  await page.getByTestId("stretch-tempo-0.5").click();
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00", { timeout: 30_000 });

  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを保存しました");

  await page.reload();
  /* リロードすると自動で戻る（#80）。 */
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });
  /* 尺が戻っている＝復元でもストレッチが掛け直されている。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00", { timeout: 30_000 });

  await openPanel(page, "keepts");
  await expect(page.getByTestId("stretch-tempo-val")).toHaveText("0.50x");
});

test("複製したトラックは元音源から掛け直し、保存後も移調と尺を保つ", async ({ page }) => {
  await load(page, [makeTone("source.wav", 220, 3)]);
  await openPanel(page, "source");
  await page.getByTestId("stretch-tempo-0.5").click();
  await expect(page.getByTestId("stretch-tempo-val")).toHaveText("0.50x");
  const pitch = page.getByTestId("stretch-pitch");
  await pitch.press("End");
  await page.getByRole("button", { name: "このキーを適用" }).click();
  await expect(page.locator(".pitch-controls [role=status]")).toContainText("適用中 +12 半音");
  await page.getByTestId("track-head").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "複製" }).click();
  await page.getByRole("button", { name: "source のコピー をソロ" }).click();
  await expect(page.locator(".pitch-controls [role=status]")).toContainText("適用中 +12 半音");
  await expect(page.getByTestId("stretch-tempo-val")).toHaveText("0.50x");
  await pitch.press("ArrowLeft");
  await page.getByRole("button", { name: "このキーを適用" }).click();
  await expect(page.locator(".pitch-controls [role=status]")).toContainText("適用中 +11 半音");
  const hz = wavWindowHz(await exportWav(page), 3.5, 4.5);
  expect(hz).toBeGreaterThan(400);
  expect(hz).toBeLessThan(430);
  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("保存しました");
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await openPanel(page, "source のコピー");
  await expect(page.locator(".pitch-controls [role=status]")).toContainText("適用中 +11 半音");
  expect(wavWindowHz(await exportWav(page), 3.5, 4.5)).toBe(hz);
  await openPanel(page, "source");
  await expect(page.locator(".pitch-controls [role=status]")).toContainText("適用中 +12 半音");
  await expect(page.getByRole("button", { name: "source の移調・テンポ", exact: true })).toHaveText("移調 +12");
  await page.getByRole("button", { name: "移調を0に戻す" }).click();
  await page.getByRole("button", { name: "このキーを適用" }).click();
  await expect(page.locator(".pitch-controls [role=status]")).toContainText("適用中 ±0 半音");
  await expect(page.getByTestId("stretch-tempo-val")).toHaveText("0.50x");
  await openPanel(page, "source のコピー");
  await expect(page.locator(".pitch-controls [role=status]")).toContainText("適用中 +11 半音");
});

test("半音ボタンは短い区間だけを試聴し、採用時に全尺を変換する", async ({ page }) => {
  await load(page, [makeTone("phrase.wav", 220, 12)]);
  await openPanel(page, "phrase");
  await page.evaluate(() => {
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(data, transfer) {
      if (data.params) {
        const seconds = data.channels[0].length / data.sampleRate;
        document.body.dataset.pitchJobs = (document.body.dataset.pitchJobs ?? "") + `/${data.params.semitones}@${seconds}`;
      }
      Reflect.apply(send, this, [data, transfer]);
    };
  });
  const up = page.getByRole("button", { name: "1半音上げる" });
  await up.dblclick();
  await expect(page.getByTestId("stretch-pitch-val")).toHaveText("+2 半音");
  const status = page.locator(".pitch-controls [role=status]");
  await expect(status).toContainText("適用中 ±0 半音 ・ 試聴中 +2 半音");
  await expect(page.locator("body")).toHaveAttribute("data-pitch-jobs", "/2@5");
  await page.getByRole("button", { name: "適用済みの音を聴く" }).click();
  await expect(status).toContainText("適用済みの音を試聴中");
  await page.getByRole("button", { name: "ストレッチを閉じる" }).click();
  await openPanel(page, "phrase");
  await expect(page.getByTestId("stretch-pitch-val")).toHaveText("±0 半音");
  await up.click();
  await page.getByRole("button", { name: "このキーを適用" }).click();
  await expect(status).toContainText("適用中 +1 半音");
  await expect(page.locator("body")).toHaveAttribute("data-pitch-jobs", /\/1@12$/);
});

test("移調試聴中にFXパネルを開閉しても比較操作は移調側に残る", async ({ page }) => {
  await load(page, [makeTone("phrase.wav", 220, 2)]);
  await openPanel(page, "phrase");
  await page.getByRole("button", { name: "1半音上げる" }).click();
  const status = page.locator(".pitch-controls [role=status]");
  await expect(status).toContainText("試聴中 +1 半音");
  await page.getByRole("button", { name: /のエフェクト$/ }).click();
  await expect(page.getByTestId("fxpanel")).toBeVisible();
  await expect(page.getByRole("button", { name: "B: FXあり" })).toHaveCount(0);
  await page.getByRole("button", { name: "エフェクトを閉じる" }).click();
  await expect(status).toContainText("試聴中 +1 半音");
  await page.getByRole("button", { name: "適用済みの音を聴く" }).click();
  await expect(status).toContainText("適用済みの音を試聴中");
});
