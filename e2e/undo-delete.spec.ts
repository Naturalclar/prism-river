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

test("再生中に消して戻すと、コンプの配線ごと戻ってそのまま鳴り出す", async ({ page }) => {
  await load(page, [makeTone("liveA.wav", 440, 8), makeTone("liveB.wav", 550, 8)]);
  /* liveA をミュートしておけば、liveB を消している間は無音になる。 */
  await page.getByRole("button", { name: "liveA をミュート" }).click();

  await page.keyboard.press("Space");
  await page.waitForTimeout(300);
  const plain = await peakMeter(page, 600);
  expect(plain).toBeGreaterThan(0);

  /* 深くかかるコンプを ON にして、メーターがはっきり下がることを先に見ておく。
     書き出しは設定からオフラインで組み直すので、生のノードの配線（fxHigh →
     コンプ → pan）を戻せているかは、再生中のメーターでしか見えない。 */
  await page.getByRole("button", { name: "liveB のエフェクト" }).click();
  await page.getByTestId("fx-comp").click();
  await expect(page.getByTestId("fx-threshold")).toBeEnabled();
  await setRange(page, '[data-testid="fx-threshold"]', -50);
  await setRange(page, '[data-testid="fx-ratio"]', 20);
  await expect(page.getByTestId("fx-ratio")).toHaveValue("20");
  await page.waitForTimeout(500);
  const comped = await peakMeter(page, 600);
  expect(comped).toBeGreaterThan(0);
  expect(comped).toBeLessThan(plain * 0.75);

  await page.getByRole("button", { name: "liveB を削除", exact: true }).click();
  await page.waitForTimeout(300);
  expect(await peakMeter(page, 400)).toBe(0);

  await undoButton(page).click();
  await expect(heads(page)).toHaveCount(2);
  await page.waitForTimeout(500);
  const restored = await peakMeter(page, 800);
  /* コンプを素通しに繋ぎ直していれば plain の高さに戻ってしまう。 */
  expect(restored).toBeGreaterThan(0);
  expect(restored).toBeLessThan((plain + comped) / 2);
  expect(Math.abs(restored - comped)).toBeLessThan(comped * 0.35);
});

/* レビュー指摘: パターン編集が前の処理（ストレッチ）の後ろで待っている間に消して
   戻すと、待っていた変更のまとまりが残り、以後の格子の編集が足されるだけで
   レンダーされなくなっていた。 */
test("編集待ちのあいだに消して戻したドラムも、そのあと格子を編集できる", async ({ page }) => {
  await page.getByRole("button", { name: "ドラムを追加" }).click();
  await page.getByTestId("drum-preset-empty").click();
  await expect(page.getByTestId("drum-kick-0")).toHaveAttribute("aria-pressed", "false");
  /* 長い音にしてストレッチを遅くし、その後ろに格子の編集を待たせる。 */
  await setRange(page, '[data-testid="drum-bpm"]', 40);
  await setRange(page, '[data-testid="drum-bars"]', 4);
  await expect(page.getByTestId("log")).toContainText("40BPM / 4小節", { timeout: 15_000 });

  await page.getByRole("button", { name: "ドラム 1 の移調・テンポ" }).click();
  await page.getByTestId("stretch-tempo-0.5").click();
  await page.getByTestId("drum-kick-1").click();
  await page.getByRole("button", { name: "ドラム 1 を削除", exact: true }).click();
  await expect(heads(page)).toHaveCount(0);
  /* ストレッチも待っていた編集も、消えている間に順番が来て見送られる。 */
  await page.waitForTimeout(4000);
  await page.keyboard.press("Control+z");
  await expect(heads(page)).toHaveCount(1);

  await page.getByRole("button", { name: "ドラム 1 のドラム" }).click();
  await page.getByTestId("drum-kick-2").click();
  await expect(page.getByTestId("drum-kick-2")).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });
  await page.getByTestId("drum-kick-3").click();
  await expect(page.getByTestId("drum-kick-3")).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });
});

test("通知が別の文に替わったあとは、Ctrl+Z でも戻らない", async ({ page }) => {
  await load(page, [makeTone("lateA.wav", 440), makeTone("lateB.wav", 550)]);
  await page.getByRole("button", { name: "lateA を削除", exact: true }).click();
  await expect(undoButton(page)).toBeVisible();
  /* ログに別の文を出す操作（バスの割り当て）。 */
  await page.getByRole("button", { name: "lateB を弦バスへ" }).click();
  await expect(page.getByTestId("log")).toContainText("lateB → 弦バス");
  await expect(undoButton(page)).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(heads(page)).toHaveCount(1);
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
