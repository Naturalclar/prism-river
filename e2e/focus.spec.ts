import { expect, load, makeTone, setTempo, test, type Page } from "./helpers";

/**
 * #281: テンポの欄を編集した後に、クリップを Shift+ドラッグすると、ブラウザが
 * 選択範囲を伸ばそうとしてフォーカスがテンポの欄へ戻っていた。以後の Space が欄の
 * 文字入力になり、再生が始まらない（Ctrl+Z も欄の中の取り消しになる）。
 *
 * Chromium では、欄で確定した後に Ctrl+Z でテンポを戻すと起きる（#251 の e2e で
 * 見つかった手順）。タイムライン（.reel）を user-select:none にして直した。
 */

const play = (page: Page) => page.getByRole("button", { name: "再生", exact: true });
const pause = (page: Page) => page.getByRole("button", { name: "一時停止", exact: true });

/** (x, y) から Shift を押したまま dx ピクセル右へ引く。 */
async function shiftDrag(page: Page, x: number, y: number, dx: number) {
  await page.keyboard.down("Shift");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
}

/** テンポを打って確定し、Ctrl+Z で戻す（フォーカスは欄の外にある）。 */
async function editTempo(page: Page) {
  await setTempo(page, 100);
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("bpm")).toHaveValue("120");
  await expect(page.getByTestId("bpm")).not.toBeFocused();
}

for (const [label, where] of [
  ["波形（移動）", (b: { x: number; width: number }) => b.x + Math.min(60, b.width / 2)],
  ["左端（トリム）", (b: { x: number }) => b.x + 2],
] as const) {
  test(`テンポの欄を編集した後にクリップの${label}を Shift+ドラッグしても、Space で再生が始まる`, async ({ page }) => {
    await load(page, [makeTone("focus.wav", 440, 6)]);
    await editTempo(page);

    const b = await page.getByTestId("clip").boundingBox();
    if (!b) throw new Error("clip not found");
    await shiftDrag(page, where(b), b.y + b.height / 2, 40);

    await expect(page.getByTestId("bpm")).not.toBeFocused();
    await expect(play(page)).toBeVisible();
    await page.keyboard.press("Space");
    await expect(pause(page)).toBeVisible();
    /* 欄に Space が入っていない。 */
    await expect(page.getByTestId("bpm")).toHaveValue("120");
  });
}

test("クリップを Shift+ドラッグしても、画面の文字が範囲選択されない", async ({ page }) => {
  await load(page, [makeTone("focus-sel.wav", 440, 6)]);
  /* ログの文字を押してキャレットを置く。続く Shift+ドラッグは、以前はそこから
     クリップまでの文字を範囲選択していた（選択の起点が入力欄だと、上のフォーカスの戻り）。 */
  await page.getByTestId("log").click();
  const b = await page.getByTestId("clip").boundingBox();
  if (!b) throw new Error("clip not found");
  await shiftDrag(page, b.x + 60, b.y + b.height / 2, 40);
  expect(await page.evaluate(() => getSelection()?.type)).not.toBe("Range");
});
