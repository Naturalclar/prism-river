import { expect, load, makeTone, peakMeter, setRange, test, wavWindowPeak, type Page } from "./helpers";

/**
 * #159: トラックの削除を取り消す。消した直後のログに「元に戻す」が出て、
 * それか Ctrl+Z / Cmd+Z で、同じ位置に同じ設定のまま戻ること。
 */

const heads = (page: Page) => page.getByTestId("track-head");
const head = (page: Page, i: number) => heads(page).nth(i);
const undoButton = (page: Page) => page.getByRole("button", { name: /の削除を元に戻す$/ });

test("✕ で消したトラックを「元に戻す」と Ctrl+Z で同じ位置・同じ設定に戻せる", async ({ page }) => {
  /* 真ん中だけ長くして、トリムの効き（全長）を見分けられるようにする。 */
  await load(page, [makeTone("undoA.wav", 440), makeTone("undoB.wav", 550, 4), makeTone("undoC.wav", 660)]);

  /* 真ん中のトラックに設定を載せる: 音量・パン・バス・ソロ・トリム・EQ。 */
  await setRange(page, '[aria-label="undoB の音量"]', 0.5);
  await setRange(page, '[aria-label="undoB のパン"]', 0.4);
  await page.getByRole("button", { name: "undoB を弦バスへ" }).click();
  await page.getByRole("button", { name: "undoB をソロ" }).click();
  const clip = page.getByTestId("clip").nth(1);
  const box = await clip.boundingBox();
  if (!box) throw new Error("clip not found");
  /* 右端を 70px（既定ズームで 1 秒）左へ。 */
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width - 4, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 4 - 70, y, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator(".clock i")).toHaveText("/ 00:03.00");
  const trimmedWidth = (await clip.boundingBox())?.width ?? 0;
  await page.getByRole("button", { name: "undoB のエフェクト" }).click();
  await setRange(page, '[data-testid="fx-low"]', 6);
  await page.getByRole("button", { name: "undoB のエフェクト" }).click();

  const expectRestored = async () => {
    await expect(heads(page)).toHaveCount(3);
    await expect(head(page, 0)).toContainText("undoA");
    await expect(head(page, 1)).toContainText("undoB");
    await expect(head(page, 2)).toContainText("undoC");
    await expect(page.getByLabel("undoB の音量")).toHaveValue("0.5");
    await expect(page.getByLabel("undoB のパン")).toHaveValue("0.4");
    await expect(page.getByRole("button", { name: "undoB を弦バスへ" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "undoB をソロ" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".clock i")).toHaveText("/ 00:03.00");
    expect(Math.abs(((await clip.boundingBox())?.width ?? 0) - trimmedWidth)).toBeLessThan(1);
    await page.getByRole("button", { name: "undoB のエフェクト" }).click();
    await expect(page.getByTestId("fx-low")).toHaveValue("6");
    await page.getByRole("button", { name: "undoB のエフェクト" }).click();
  };

  /* ✕ で消す → ログに通知と「元に戻す」が出る。 */
  await page.getByRole("button", { name: "undoB を削除", exact: true }).click();
  await expect(heads(page)).toHaveCount(2);
  await expect(page.getByTestId("log")).toContainText("undoB を削除しました");
  await expect(undoButton(page)).toBeVisible();

  await undoButton(page).click();
  await expectRestored();
  await expect(page.getByTestId("log")).toContainText("undoB を元に戻しました");
  /* 通知が別の文に変わったら、ボタンも消える。 */
  await expect(undoButton(page)).toHaveCount(0);

  /* 戻したトラックは選択された状態になる。そのまま Delete キーで消して Ctrl+Z でも戻る。 */
  await expect(head(page, 1)).toHaveClass(/selected/);
  await page.keyboard.press("Delete");
  await expect(heads(page)).toHaveCount(2);
  await page.keyboard.press("Control+z");
  await expectRestored();

  /* 戻したあとは取り消す対象が無いので、もう一度押しても増えない。 */
  await page.keyboard.press("Control+z");
  await expect(heads(page)).toHaveCount(3);

  /* 戻したトラックは書き出しにも乗る（ソロなので鳴るのは undoB だけ）。 */
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "ミックスを書き出す", exact: true }).click();
  const file = await (await download).path();
  if (!file) throw new Error("download path unavailable");
  expect(wavWindowPeak(file, 0.2, 2.8)).toBeGreaterThan(1000);

  /* 戻した状態は自動保存（#80）にも乗る: リロードしても同じ並びで戻ってくる。 */
  await page.waitForTimeout(2500);
  await page.reload();
  await expect(heads(page)).toHaveCount(3, { timeout: 15_000 });
  await expect(head(page, 1)).toContainText("undoB");
  await expect(page.getByLabel("undoB の音量")).toHaveValue("0.5");
});

test("再生中に消して戻すと、そのまま鳴り出す", async ({ page }) => {
  await load(page, [makeTone("liveA.wav", 440, 6), makeTone("liveB.wav", 550, 6)]);
  /* liveA をミュートしておけば、liveB を消している間は無音になる。 */
  await page.getByRole("button", { name: "liveA をミュート" }).click();

  await page.keyboard.press("Space");
  expect(await peakMeter(page, 600)).toBeGreaterThan(0);

  await page.getByRole("button", { name: "liveB を削除", exact: true }).click();
  await page.waitForTimeout(300);
  expect(await peakMeter(page, 400)).toBe(0);

  await undoButton(page).click();
  await expect(heads(page)).toHaveCount(2);
  expect(await peakMeter(page, 800)).toBeGreaterThan(0);
});

test("新規プロジェクトのあとは、前のプロジェクトで消したトラックを戻せない", async ({ page }) => {
  await load(page, [makeTone("goneA.wav", 440), makeTone("goneB.wav", 550)]);
  await page.getByRole("button", { name: "goneA を削除", exact: true }).click();
  await expect(heads(page)).toHaveCount(1);

  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "新規プロジェクト", exact: true }).click();
  await expect(heads(page)).toHaveCount(0);
  await expect(page.getByTestId("log")).toContainText("新規プロジェクトを始めました");

  await page.keyboard.press("Control+z");
  await expect(heads(page)).toHaveCount(0);
  await expect(undoButton(page)).toHaveCount(0);
});
