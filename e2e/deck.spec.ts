import { closeMenu, expect, load, makeTone, menu, openMenu, test } from "./helpers";

/**
 * #160: Deck のボタン 12〜13 個を 追加 / 書き出し / プロジェクト の3つのメニューに
 * まとめ、1280×720 でも Deck を1段に収める。どの操作もメニューから届くこと、
 * メニューがキーボードだけで使えることを固定する。
 */

const ALL: Record<"追加" | "書き出し" | "プロジェクト", (string | RegExp)[]> = {
  追加: ["音声を追加", "ドラムを追加", "打ち込みを追加"],
  書き出し: ["WAV で書き出す", /^選択範囲を WAV で書き出す/, "webm で書き出す", "MP3 で書き出す", "レンダーを試聴"],
  プロジェクト: [
    "プロジェクトを読み込む",
    "プロジェクトを保存（この端末）",
    "ファイルに書き出す（.prism）",
    "前回を復元",
    "新規プロジェクト",
    "保存データを消す",
  ],
};

test("1280×720 で Deck は1段に収まり、全部の操作にメニューから届く", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  /* 保存データがある状態にして、条件つきの「前回を復元」「保存データを消す」も出す。 */
  await load(page, [makeTone("deck1.wav", 440, 2), makeTone("deck2.wav", 550, 2)]);
  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを保存しました");
  await page.getByRole("button", { name: /^deck1 を削除$/ }).click();
  await page.getByRole("button", { name: /^deck2 を削除$/ }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(0);

  /* 1段 = キー（34px）＋上下の余白。2段に折り返すと 110px を超える。 */
  const height = await page.locator(".deck").evaluate((e) => e.getBoundingClientRect().height);
  expect(height).toBeLessThan(80);

  /* メニューは1つずつしか開かないので、順に開いて確かめる。 */
  const check = async (name: keyof typeof ALL) => {
    const list = await openMenu(page, name);
    await Promise.all(
      ALL[name].map((item) =>
        expect(list.getByRole("menuitem", { name: item, exact: typeof item === "string" })).toHaveCount(1),
      ),
    );
    /* 画面からはみ出さない。 */
    const box = await list.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 1280 && box.y + box.height <= 720).toBe(true);
    await closeMenu(page);
  };
  await check("追加");
  await check("書き出し");
  await check("プロジェクト");
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("autosave")).toHaveAttribute("role", "menuitemcheckbox");
});

test("メニューはキーボードだけで開いて選べ、Escape でボタンに戻る", async ({ page }) => {
  const add = page.getByTestId("menu-add");
  await expect(add).toHaveAttribute("aria-haspopup", "menu");
  await expect(add).toHaveAttribute("aria-expanded", "false");

  /* Enter で開くと先頭の項目にフォーカスが入る。 */
  await add.focus();
  await page.keyboard.press("Enter");
  await expect(add).toHaveAttribute("aria-expanded", "true");
  const items = page.getByRole("menu").getByRole("menuitem");
  await expect(items.nth(0)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(items.nth(2)).toBeFocused();
  /* 末尾から ↓ で先頭へ回る。 */
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(0)).toBeFocused();

  /* Escape で閉じ、フォーカスは開いたボタンへ戻る。 */
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(add).toBeFocused();
  await expect(add).toHaveAttribute("aria-expanded", "false");

  /* ↓ でも開ける。Space で項目を実行でき、再生には化けない（#168 の ownsKeys）。 */
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(0)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toHaveText("ドラムを追加");
  await page.keyboard.press("Space");
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(add).toBeFocused();
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();

  /* ↑ で開くと末尾（押せる項目のうち最後）に入る。Tab で外へ出ると閉じる。 */
  const project = page.getByTestId("menu-project");
  await project.focus();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("menu").locator("[role^=menuitem]:not([disabled])").last()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("トラックが無い・書き出し中などの無効状態がメニュー項目に乗る", async ({ page }) => {
  const exp = await openMenu(page, "書き出し");
  await Promise.all(
    ["WAV で書き出す", "webm で書き出す", "MP3 で書き出す", "レンダーを試聴"].map((name) =>
      expect(exp.getByRole("menuitem", { name, exact: true })).toBeDisabled(),
    ),
  );
  /* 押せる項目が無くても Escape で閉じられる。 */
  await closeMenu(page);
  await expect(page.getByTestId("menu-export")).toBeFocused();

  const proj = await openMenu(page, "プロジェクト");
  await expect(proj.getByRole("menuitem", { name: "プロジェクトを保存（この端末）" })).toBeDisabled();
  await expect(proj.getByRole("menuitem", { name: "新規プロジェクト" })).toBeDisabled();
  await expect(proj.getByRole("menuitem", { name: "プロジェクトを読み込む" })).toBeEnabled();
  /* 外側を押すと閉じる。 */
  await page.getByTestId("log").click();
  await expect(page.getByRole("menu")).toHaveCount(0);

  await load(page, [makeTone("deck3.wav", 440, 1)]);
  await openMenu(page, "書き出し");
  await expect(page.getByRole("menuitem", { name: "WAV で書き出す", exact: true })).toBeEnabled();
});
