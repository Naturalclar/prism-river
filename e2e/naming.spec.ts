import { expect, test, type Page } from "./helpers";

/**
 * アプリが付ける連番の名前（#181）。番号は今あるトラックから数えるので、
 * リロードで復元したあとも、新規プロジェクトのあとも、既にある名前と重ならない。
 */

async function record(page: Page) {
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("rec-clip")).toBeVisible();
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("rec-clip")).toHaveCount(0, { timeout: 10_000 });
}

/** 選択を外す（録音トラックを選んだままだと、次の ● は録り直しになる）。 */
async function deselect(page: Page) {
  const reel = await page.getByTestId("reel").boundingBox();
  if (!reel) throw new Error("reel not found");
  await page.mouse.click(reel.x + reel.width - 20, reel.y + reel.height - 20);
  await expect(page.locator(".head.selected")).toHaveCount(0);
}


async function reloadAndRestore(page: Page) {
  /* 自動保存が書き終わってからリロードする。 */
  await page.waitForTimeout(1600);
  await page.reload();
  await expect(page.getByTestId("log")).toContainText("前回の続きから開きました", { timeout: 15_000 });
}

test("リロード後に録音しても、既にある「録音 1」と同じ名前にならない", async ({ page }) => {
  await record(page);
  await expect(page.getByTestId("track-head")).toContainText("録音 1");
  await reloadAndRestore(page);
  await expect(page.getByTestId("track-head")).toHaveCount(1);

  await record(page);
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await expect(page.getByTestId("track-head").nth(1)).toContainText("録音 2");
});

test("リロード後にドラムと打ち込みを足しても、番号が続きになる", async ({ page }) => {
  await page.getByRole("button", { name: "ドラムを追加", exact: true }).click();
  await page.getByRole("button", { name: "打ち込みを追加", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await reloadAndRestore(page);

  await page.getByRole("button", { name: "ドラムを追加", exact: true }).click();
  await page.getByRole("button", { name: "打ち込みを追加", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(4);
  await expect(page.getByTestId("track-head").nth(2)).toContainText("ドラム 2");
  await expect(page.getByTestId("track-head").nth(3)).toContainText("打ち込み 2");
});

test("新規プロジェクトでは 1 から数え直す", async ({ page }) => {
  await record(page);
  await deselect(page);
  await record(page);
  await expect(page.getByTestId("track-head").nth(1)).toContainText("録音 2");

  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "新規プロジェクト", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("新規プロジェクトを始めました");
  await record(page);
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await expect(page.getByTestId("track-head")).toContainText("録音 1");
});

/* 録り直したテイクの元ファイル名も同じ連番から付ける。トラック名だけで数えると、
   「録音 1」のテイク（録音 2.webm）と、次の新しいトラック「録音 2」が食い違う。 */
test("録り直しで使った番号は、次の新しいトラックに使い回さない", async ({ page }) => {
  await record(page);
  await record(page);
  await expect(page.getByTestId("log")).toContainText("録音 1 — テイク 2");
  await deselect(page);
  await record(page);
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await expect(page.getByTestId("track-head").nth(1)).toContainText("録音 3");
});
