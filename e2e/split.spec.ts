import { readFileSync } from "node:fs";
import { threeTakes } from "./take-fixture";
import { expect, load, makeTone, menu, savedProject, test, wavWindowHz, wavWindowPeak, type Page } from "./helpers";

/**
 * #255: クリップを再生ヘッドで分割する（1 トラックに複数のクリップ）。音声（ソース）と
 * クリップを分けて持つので、分けても PCM は増えず、分けただけなら音も変わらない。
 */

/** 既定のズーム（70px / 秒）。 */
const PPS = 70;

/** ルーラーをクリックして、再生ヘッドを `sec` 秒へ（既定のズーム・横スクロール 0 の前提）。 */
async function seekTo(page: Page, sec: number) {
  const r = await page.getByTestId("ruler").boundingBox();
  if (!r) throw new Error("ruler not found");
  await page.mouse.click(r.x + sec * PPS, r.y + r.height / 2);
}

/** WAV で書き出して、ファイルの中身を返す。 */
async function exportWav(page: Page): Promise<{ bytes: Buffer; path: string }> {
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  const path = await (await download).path();
  if (!path) throw new Error("download failed");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 15_000 });
  return { bytes: readFileSync(path), path };
}

/** 保存された先頭トラックのクリップの並び（offset / trimStart / trimEnd、小数 3 桁）。 */
async function savedClips(page: Page) {
  const t = (await savedProject(page))?.tracks[0];
  return t?.clips.map((c) => [c.offset, c.trimStart, c.trimEnd].map((v) => Math.round(v * 1000) / 1000)) ?? null;
}

const clips = (page: Page) => page.getByTestId("clip");

test("分割しただけでは、書き出した WAV が分割前とバイト単位で一致する。Undo で 1 つに戻る", async ({ page }) => {
  await load(page, [makeTone("split-same.wav", 440, 3)]);
  const before = await exportWav(page);

  await seekTo(page, 1.3);
  await clips(page).click();
  await page.keyboard.press("s");
  await expect(clips(page)).toHaveCount(2);
  await expect(page.getByTestId("log")).toContainText("分割しました");
  /* 後半が選ばれている。足すと元と同じ範囲。 */
  await expect(clips(page).nth(1)).toHaveClass(/selected/);
  await expect.poll(() => savedClips(page)).toHaveLength(2);
  const [a, b] = (await savedClips(page)) ?? [];
  expect(a[0]).toBe(0);
  expect(a[2]).toBe(b[1]);
  expect(b[0]).toBe(a[2]);
  expect(b[2]).toBe(3);

  const after = await exportWav(page);
  expect(after.bytes.equals(before.bytes)).toBe(true);

  await page.keyboard.press("Control+z");
  await expect(clips(page)).toHaveCount(1);
  await expect.poll(() => savedClips(page)).toEqual([[0, 0, 3]]);
  await page.keyboard.press("Control+Shift+z");
  await expect(clips(page)).toHaveCount(2);
});

test("分割して後半を 1 秒後ろへ動かすと、書き出しに 1 秒の無音が挟まる", async ({ page }) => {
  await load(page, [makeTone("split-move.wav", 440, 3)]);
  await seekTo(page, 1);
  await clips(page).click();
  await page.keyboard.press("s");
  await expect(clips(page)).toHaveCount(2);
  await expect.poll(() => savedClips(page)).toHaveLength(2);
  const cut = ((await savedClips(page)) ?? [])[1]?.[0] ?? 0;
  expect(cut).toBeCloseTo(1, 1);

  /* 後半を Shift ドラッグ（スナップなし）で 70px＝1 秒右へ。 */
  const box = await clips(page).nth(1).boundingBox();
  if (!box) throw new Error("clip not found");
  const y = box.y + box.height / 2;
  await page.keyboard.down("Shift");
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + PPS, y, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect.poll(async () => ((await savedClips(page)) ?? [])[1]?.[0]).toBeCloseTo(cut + 1, 3);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");

  const { path } = await exportWav(page);
  expect(wavWindowPeak(path, 0.1, cut - 0.05)).toBeGreaterThan(1000);
  expect(wavWindowPeak(path, cut + 0.02, cut + 0.98)).toBe(0);
  expect(wavWindowPeak(path, cut + 1.05, 3.9)).toBeGreaterThan(1000);
});

test("分割して真ん中のクリップを消すと、その区間だけ無音になる。空のトラックは残る", async ({ page }) => {
  await load(page, [makeTone("split-hole.wav", 440, 3)]);
  await seekTo(page, 1);
  await clips(page).click();
  await page.keyboard.press("s");
  await seekTo(page, 2);
  /* 後半（選ばれたまま）を 2 秒で分ける。Ctrl+T（Logic と同じ）でも分けられる。 */
  await page.keyboard.press("Control+t");
  await expect(clips(page)).toHaveCount(3);
  /* 真ん中を選んで Delete。 */
  await clips(page).nth(1).click();
  await expect(clips(page).nth(1)).toHaveClass(/selected/);
  await page.keyboard.press("Delete");
  await expect(clips(page)).toHaveCount(2);
  await expect(page.getByTestId("track-head")).toHaveCount(1);

  const { path } = await exportWav(page);
  expect(wavWindowPeak(path, 0.1, 0.95)).toBeGreaterThan(1000);
  expect(wavWindowPeak(path, 1.02, 1.98)).toBe(0);
  expect(wavWindowPeak(path, 2.05, 2.9)).toBeGreaterThan(1000);

  /* 残りも消すと、トラックは空のまま残る（#255 の決定 5）。 */
  await clips(page).first().click();
  await page.keyboard.press("Delete");
  await clips(page).first().click();
  await page.keyboard.press("Delete");
  await expect(clips(page)).toHaveCount(0);
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  /* 空のトラックも保存に残り、リロードしても空のまま開く。 */
  await expect.poll(() => savedClips(page)).toEqual([]);
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(clips(page)).toHaveCount(0);
});

test("分割を繰り返しても PCM メモリ（下段の計測値）は増えず、リロードしても分割が残る", async ({ page }) => {
  await load(page, [makeTone("split-ram.wav", 440, 4)]);
  const ram = page.getByTestId("probe-ram");
  await expect(ram).toContainText("MB");
  const before = await ram.textContent();
  await clips(page).click();
  for (const sec of [0.5, 1, 1.5, 2, 2.5, 3, 3.5]) {
    // oxlint-disable-next-line no-await-in-loop
    await seekTo(page, sec);
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press("s");
  }
  await expect(clips(page)).toHaveCount(8);
  await expect(ram).toHaveText(before ?? "");

  /* 保存の音声は 1 つのまま（ソースを共有している）。 */
  await expect.poll(async () => (await savedProject(page))?.tracks[0].sources.length).toBe(1);
  await expect.poll(async () => (await savedProject(page))?.tracks[0].clips.length).toBe(8);
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(clips(page)).toHaveCount(8);
  await expect(ram).toHaveText(before ?? "");
});

test("右クリックメニューの「再生ヘッドで分割」「クリップを消す」。再生ヘッドがクリップの外なら分けない", async ({ page }) => {
  await load(page, [makeTone("split-menu.wav", 440, 2)]);
  await seekTo(page, 1);
  await clips(page).click({ button: "right" });
  await page.getByTestId("ctx-split").click();
  await expect(clips(page)).toHaveCount(2);

  await clips(page).first().click({ button: "right" });
  await page.getByTestId("ctx-remove-clip").click();
  await expect(clips(page)).toHaveCount(1);
  await expect(page.getByTestId("track-head")).toHaveCount(1);

  /* 再生ヘッド（0.5 秒）は残ったクリップ（1〜2 秒）の外。 */
  await seekTo(page, 0.5);
  await clips(page).click();
  await page.keyboard.press("s");
  await expect(clips(page)).toHaveCount(1);
  await expect(page.getByTestId("log")).toContainText("分割しません");
});

test("ドラム（パターンのトラック）は分割の対象外", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await page.locator(".rack-top").click();
  await seekTo(page, 1);
  await clips(page).click();
  await page.keyboard.press("s");
  await expect(clips(page)).toHaveCount(1);
  await expect(page.getByTestId("log")).toContainText("分割できません");
  await clips(page).click({ button: "right" });
  await expect(page.getByTestId("ctx-split")).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("テイクの切り替えはクリップ単位: 分けた後半だけを別のテイクにできる（コンプの形）", async ({ page }) => {
  /* 3 テイク（330 / 550 / 770Hz・0 秒から録った）のトラック。使っているのはテイク 2（550Hz・3 秒）。 */
  const { path } = await threeTakes("split-takes.prism");
  await page.setInputFiles("[data-testid=picker]", path);
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  await seekTo(page, 1.5);
  await clips(page).first().click();
  await page.keyboard.press("s");
  await expect(clips(page)).toHaveCount(3);

  /* 後半（選ばれている）のテイクを開く。テイク 1 は 2 秒しか録っていないので、1.5〜3 秒の
     区間には選べない。テイク 3（4 秒）は選べる。 */
  const badges = page.getByTestId("take-badge");
  await expect(badges).toHaveCount(2);
  await badges.nth(1).click();
  const menuBox = page.getByTestId("take-menu");
  await expect(menuBox.getByTestId("take-pick-1")).toBeDisabled();
  await menuBox.getByTestId("take-pick-3").click();
  await expect(badges.nth(1)).toContainText("テイク 3 / 3");
  await expect(badges.nth(0)).toContainText("テイク 2 / 3");

  /* 前半は 550Hz、後半は 770Hz で書き出される。 */
  const { path: out } = await exportWav(page);
  expect(wavWindowHz(out, 0.2, 1.3)).toBeCloseTo(550, -1);
  expect(wavWindowHz(out, 1.7, 2.8)).toBeCloseTo(770, -1);

  /* 保存も往復する。後半のクリップは 3 番目のソースを指す。 */
  await expect.poll(async () => (await savedProject(page))?.tracks[0].clips.map((c) => c.source)).toEqual([1, 2]);
  /* , で前のテイクへ戻す（テイク 1 は選べないので飛ばさず、テイク 2 に止まる）。 */
  await page.keyboard.press(",");
  await expect(badges.nth(1)).toContainText("テイク 2 / 3");
  await page.keyboard.press(",");
  await expect(badges.nth(1)).toContainText("テイク 2 / 3");

  /* 分割したクリップが使っているテイクは消せない（ログで理由を伝える）。 */
  await badges.nth(0).click();
  await page.getByTestId("take-menu").getByTestId("take-del-2").click();
  await expect(page.getByTestId("log")).toContainText("分割したクリップが使っているので消せません");
});
