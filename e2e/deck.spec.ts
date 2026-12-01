import { closeMenu, expect, load, makeTone, menu, menuItem, openMenu, test, type Page } from "./helpers";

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

/**
 * Deck が1段に収まり、右端に余り（.spacer の幅）が `slack` px 以上あること。
 * E2E は Web フォントを遮断していて、フォールバックの幅は本番の IBM Plex と 1280 で
 * 約 23px、1366 で約 11px ずれる。高さだけ見ると「Plex では折り返すがフォールバック
 * では収まる」退行を通すので、余りの下限で守る。下限は「Plex でも書き出し中の文言
 * （1文字ぶん 12.5px）が伸びて収まる」ように取ってある。
 */
async function expectOneRow(page: Page, slack: number) {
  const height = await page.locator(".deck").evaluate((e) => e.getBoundingClientRect().height);
  expect(height).toBeLessThan(80);
  const spacer = await page.locator(".deck > .spacer").evaluate((e) => e.getBoundingClientRect().width);
  expect(spacer).toBeGreaterThanOrEqual(slack);
}

test("1366×768 でもアプリ名を出したまま1段に収まる", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await load(page, [makeTone("deck0.wav", 440, 1)]);
  await expect(page.locator(".brand h1")).toBeVisible();
  expect((await page.locator(".brand h1").boundingBox())?.width ?? 0).toBeGreaterThan(50);
  await expectOneRow(page, 25);
  /* 1280 では見た目から外す（見出しとしては残る）。 */
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(page.getByRole("heading", { name: "Prism River" })).toHaveCount(1);
  expect((await page.locator(".brand").boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
});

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
  await expectOneRow(page, 36);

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

  /* 項目は Tab の移動先に入らない。先頭の項目から Tab 1回でメニューを閉じ、
     次の要素（書き出しのボタン）へ進む。 */
  await page.keyboard.press("Enter");
  await expect(items.nth(0)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByTestId("menu-export")).toBeFocused();
  await expect(add).toHaveAttribute("aria-expanded", "false");

  /* Shift+Tab は開いたボタンへ戻して閉じる。 */
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menu")).toHaveCount(1);
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByTestId("menu-export")).toBeFocused();

  /* ↑ で開くと末尾（押せる項目のうち最後）に入る。 */
  const project = page.getByTestId("menu-project");
  await project.focus();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("menu").locator("[role^=menuitem]:not([disabled])").last()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(project).toBeFocused();
});

test("開いたままウィンドウ幅を変えると閉じる（位置がボタンからずれるため）", async ({ page }) => {
  await openMenu(page, "追加");
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test(".prism の書き出し中は、閉じたプロジェクトのボタンにも出る", async ({ page }) => {
  await load(page, [makeTone("deck4.wav", 440, 1)]);
  /* まとめる処理の途中で止め、書き出し中の表示を見る。 */
  await page.evaluate(() => {
    const orig = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function () {
      Blob.prototype.arrayBuffer = orig;
      document.documentElement.dataset.packing = "yes";
      await new Promise<void>((r) => window.addEventListener("finish-pack", () => r(), { once: true }));
      return orig.call(this);
    };
  });
  const download = page.waitForEvent("download");
  await menu(page, "プロジェクト", "ファイルに書き出す（.prism）");
  await expect(page.locator("html")).toHaveAttribute("data-packing", "yes");
  await expect(page.getByTestId("menu-project")).toHaveText(/書き出し中/);
  const item = await menuItem(page, "プロジェクト", "ファイルに書き出し中 …");
  await expect(item).toBeDisabled();
  await closeMenu(page);
  await page.evaluate(() => window.dispatchEvent(new Event("finish-pack")));
  await download;
  await expect(page.getByTestId("log")).toContainText("プロジェクトを書き出しました");
  await expect(page.getByTestId("menu-project")).toHaveText(/^プロジェクト/);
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
