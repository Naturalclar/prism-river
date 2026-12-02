import { expect, load, makeTone, test, type Page } from "./helpers";

/**
 * 右クリックメニューのキーボード操作（#284）。作法は WAI-ARIA の menu で、Deck のメニュー
 * （#160）と揃える: 開いたら先頭の項目へ、↑↓ で移り（端で折り返す）、Home / End で端へ、
 * Enter / Space で実行、Escape と Tab で閉じて開いた元へ戻る。
 */

/* 名前のボタン。hasText は部分一致なので、全文の入る title で引く。 */
const nameButton = (page: Page, name: string) => page.locator(`button.head-name[title="${name}"]`);
const ctx = (page: Page) => page.getByTestId("ctxmenu");
const item = (page: Page, name: string) => ctx(page).getByRole("menuitem", { name, exact: true });

test("トラック名で Shift+F10 → ↓ → Enter で 2 つ目の項目（名前を変更）が実行される", async ({ page }) => {
  await load(page, [makeTone("keyA.wav", 440, 1), makeTone("keyB.wav", 330, 1)]);
  const b = nameButton(page, "keyB");
  await b.focus();
  await page.keyboard.press("Shift+F10");
  await expect(ctx(page)).toBeVisible();
  /* 開いたら先頭の項目にフォーカスが入る。 */
  await expect(item(page, "複製")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(item(page, "名前を変更")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(ctx(page)).toHaveCount(0);
  const input = page.getByTestId("trackname-input");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("keyB");
  await page.keyboard.type("Bass");
  await page.keyboard.press("Enter");
  await expect(page.locator(".head-name")).toHaveText(["keyA", "Bass"]);
});

test("↑↓ は端で折り返し、Home / End で端へ。押せない項目にも止まるが、実行はされない", async ({ page }) => {
  await load(page, [makeTone("navA.wav", 440, 1), makeTone("navB.wav", 330, 1)]);
  const a = nameButton(page, "navA");
  await a.focus();
  await page.keyboard.press("Shift+F10");
  await expect(item(page, "複製")).toBeFocused();
  /* 先頭で ↑ は末尾（削除）へ、末尾で ↓ は先頭へ。 */
  await page.keyboard.press("ArrowUp");
  await expect(item(page, "削除")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(item(page, "複製")).toBeFocused();
  await page.keyboard.press("End");
  await expect(item(page, "削除")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(item(page, "複製")).toBeFocused();

  /* 先頭のトラックの「上へ移動」は押せない（aria-disabled）が、矢印では止まる。 */
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const up = item(page, "上へ移動");
  await expect(up).toBeFocused();
  await expect(up).toHaveAttribute("aria-disabled", "true");
  /* Enter / Space では何も起きず、メニューも開いたまま。 */
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await expect(ctx(page)).toBeVisible();
  await expect(up).toBeFocused();
  await expect(page.locator(".head-name")).toHaveText(["navA", "navB"]);
  /* 隣の「下へ移動」は Space で実行でき、閉じて名前のボタンへ戻る（続けてキーで触れる）。 */
  await page.keyboard.press("ArrowDown");
  await expect(item(page, "下へ移動")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(ctx(page)).toHaveCount(0);
  await expect(page.locator(".head-name")).toHaveText(["navB", "navA"]);
  await expect(nameButton(page, "navA")).toBeFocused();
});

test("Escape で閉じるとトラック名へフォーカスが戻り、選択は外れない。Tab でも閉じて戻る", async ({ page }) => {
  await load(page, [makeTone("escA.wav", 440, 1)]);
  const a = nameButton(page, "escA");
  await a.focus();
  await page.keyboard.press("Shift+F10");
  await expect(item(page, "複製")).toBeFocused();
  /* メニューを開くとそのトラックが選ばれる。 */
  await expect(a).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await expect(ctx(page)).toHaveCount(0);
  await expect(a).toBeFocused();
  /* メニューを閉じた Escape で選択は外れない（#253）。次の Escape で外れる。 */
  await expect(a).toHaveAttribute("aria-pressed", "true");

  await page.keyboard.press("Shift+F10");
  await expect(item(page, "複製")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(ctx(page)).toHaveCount(0);
  await expect(a).toBeFocused();
  await page.keyboard.press("Shift+F10");
  await expect(item(page, "複製")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(ctx(page)).toHaveCount(0);
  await expect(a).toBeFocused();
  await expect(a).toHaveAttribute("aria-pressed", "true");

  await page.keyboard.press("Escape");
  await expect(a).toHaveAttribute("aria-pressed", "false");
});
