import { expect, load, makeTone, meterSwing, setRange, test, type Page } from "./helpers";

/**
 * トラック別・バス別のレベルメーター（#242）。測るのはポスト（実際に出ていく音）だけで、
 * 録音中の入力レベルは録音先のトラック（新しいトラックなら仮のレーン）に出る。
 */

const MASTER = "[data-testid=meter-master]";
const bus = (id: string) => `[data-testid=meter-bus-${id}]`;
/** n 本目（0 始まり）のトラックヘッダのメーター。 */
const track = (n: number) => `[data-testid=track-head]:nth-child(${n + 1}) [data-testid=meter-track]`;

const play = (page: Page) => page.getByRole("button", { name: "再生", exact: true });
const pause = (page: Page) => page.getByRole("button", { name: "一時停止", exact: true });
const mic = (page: Page) => page.getByRole("button", { name: "マイクから録音", exact: true });
const stopRec = (page: Page) => page.getByRole("button", { name: "録音を停止", exact: true });

test("ソロにした 1 本のメーターだけが振れ、そのバスとマスターも振れる", async ({ page }) => {
  await load(page, [makeTone("m-a.wav", 440, 8), makeTone("m-b.wav", 330, 8)]);
  await page.getByRole("button", { name: "m-a をソロ", exact: true }).click();
  await page.getByTestId("track-head").first().getByTestId("bus-strings").click();

  /* 再生前はどれも振れていない（止まっている間は読まない）。 */
  expect(await meterSwing(page, track(0), 200)).toBe(0);

  await play(page).click();
  await expect(pause(page)).toBeVisible();
  await page.waitForTimeout(300);

  const [a, b, strings, winds, master] = await Promise.all([
    meterSwing(page, track(0), 800),
    meterSwing(page, track(1), 800),
    meterSwing(page, bus("strings"), 800),
    meterSwing(page, bus("winds"), 800),
    meterSwing(page, MASTER, 800),
  ]);
  /* 0.3 は −40dB。減衰トーン（頭で −3dB、0.5 秒ごとに鳴り直す）なら必ず超える。 */
  expect(a).toBeGreaterThan(0.3);
  expect(b).toBe(0);
  expect(strings).toBeGreaterThan(0.3);
  expect(winds).toBe(0);
  expect(master).toBeGreaterThan(0.3);

  /* 数字はリセットしてからの最大ピーク。鳴った側だけに入り、止めても残る。 */
  const reads = page.getByTestId("meter-read");
  await expect(reads.nth(0)).toHaveText(/^-\d+\.\d$/);
  await expect(reads.nth(1)).toHaveText("-∞");
  await pause(page).click();
  await expect(play(page)).toBeVisible();
  await expect(reads.nth(0)).toHaveText(/^-\d+\.\d$/);
  /* 止めたら帯は 0 に戻る。 */
  expect(await meterSwing(page, track(0), 200)).toBe(0);
  expect(await meterSwing(page, MASTER, 200)).toBe(0);
  /* 押すとリセット。ヘッダの中のボタンなので、押してもトラックの選択は変わらない。 */
  await reads.nth(0).click();
  await expect(reads.nth(0)).toHaveText("-∞");
  await expect(page.getByTestId("track-head").first()).not.toHaveClass(/selected/);
});

test("ミュートしたトラックのメーターは振れない", async ({ page }) => {
  await load(page, [makeTone("mute-a.wav", 440, 8), makeTone("mute-b.wav", 330, 8)]);
  await play(page).click();
  await expect(pause(page)).toBeVisible();
  await page.waitForTimeout(300);
  expect(await meterSwing(page, track(0), 600)).toBeGreaterThan(0.3);

  await page.getByRole("button", { name: "mute-a をミュート", exact: true }).click();
  /* 窓（約 23ms）に残っているミュート前の音が抜けるのを待つ。 */
  await page.waitForTimeout(300);
  const [a, b] = await Promise.all([meterSwing(page, track(0), 600), meterSwing(page, track(1), 600)]);
  expect(a).toBe(0);
  expect(b).toBeGreaterThan(0.3);
});

test("マスターが 0dBFS を超えるとクリップの印が点き、止めても残り、押すと消える", async ({ page }) => {
  await load(page, [makeTone("hot.wav", 440, 8)]);
  const read = page.getByTestId("meter-master-read");
  const bars = page.locator(MASTER);

  await play(page).click();
  await expect(pause(page)).toBeVisible();
  /* 既定の音量（0.85）では頭のピークが 0.7 × 0.85 ≈ −4.5dBFS で、超えない。 */
  await expect(read).toHaveText(/^-\d+\.\d$/);
  await page.waitForTimeout(700);
  await expect(read).not.toHaveAttribute("data-clip");
  await expect(bars).not.toHaveAttribute("data-clip");

  /* トラック 1.4 × マスター 1.4 で、頭のピークは 0.7 × 1.96 ≈ +2.7dBFS。 */
  await setRange(page, 'input[aria-label="hot の音量"]', 1.4);
  await setRange(page, "#mVol", 1.4);
  await expect(read).toHaveAttribute("data-clip", "", { timeout: 5000 });
  await expect(bars).toHaveAttribute("data-clip", "");
  await expect(read).toHaveText(/^\+\d\.\d$/);
  /* トラックの出口（pan の後ろ）はマスター音量の手前なので、0.7 × 1.4 ≈ −0.2dBFS で超えない。 */
  await expect(page.getByTestId("meter-read")).not.toHaveAttribute("data-clip");

  /* 止めても残る。 */
  await pause(page).click();
  await expect(play(page)).toBeVisible();
  await expect(read).toHaveAttribute("data-clip", "");
  await expect(read).toHaveText(/^\+\d\.\d$/);

  /* 押すと消え、数字も戻る。数字だけでなく、帯の上を押しても効く（当たり判定は部品全体）。 */
  const box = await bars.boundingBox();
  if (!box) throw new Error("マスターのメーターが見つからない");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(read).not.toHaveAttribute("data-clip");
  await expect(bars).not.toHaveAttribute("data-clip");
  await expect(read).toHaveText("-∞");
});

test("新しいトラックへの録音中は、入力レベルが仮のレーンに出て、マスターには出ない", async ({ page }) => {
  await mic(page).click();
  await expect(page.getByTestId("rec-clip")).toBeVisible();
  const lane = "[data-testid=rec-lane] [data-testid=meter-rec]";
  await expect(page.locator(lane)).toBeVisible();

  /* フェイクマイクはビープを断続的に鳴らすので、1 回は入る長さで見る。 */
  const [input, master] = await Promise.all([meterSwing(page, lane, 2500), meterSwing(page, MASTER, 2500)]);
  expect(input).toBeGreaterThan(0.2);
  expect(master).toBe(0);

  await stopRec(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("meter-rec")).toHaveCount(0);
});

test("録り直し中は、入力レベルが録音先のトラックのメーターに出て、マスターには出ない", async ({ page }) => {
  await mic(page).click();
  await expect(page.getByTestId("rec-clip")).toBeVisible();
  await page.waitForTimeout(700);
  await stopRec(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("rec")).toHaveAttribute("title", /録音 1 に録り直す/);

  await mic(page).click();
  await expect(page.getByTestId("log")).toContainText("録音 1 に録り直し中");
  /* 録音先の前のテイクは鳴らさない（#164）ので、マスターへ出ていく音は無い。 */
  const [input, master] = await Promise.all([meterSwing(page, track(0), 2500), meterSwing(page, MASTER, 2500)]);
  expect(input).toBeGreaterThan(0.2);
  expect(master).toBe(0);
  /* ヘッダ列を開いている間は、レーンの側のメーターは出さない（同じ値が 2 か所に出る）。 */
  await expect(page.getByTestId("lane").getByTestId("meter-rec")).toBeHidden();

  /* ヘッダ列を畳むとヘッダのメーターが無くなるので、レーンに出す。 */
  await page.getByTestId("rack-fold").click();
  await expect(page.getByTestId("lane").getByTestId("meter-rec")).toBeVisible();
  expect(await meterSwing(page, "[data-testid=lane] [data-testid=meter-rec]", 2500)).toBeGreaterThan(0.2);

  await stopRec(page).click();
  await expect(page.getByTestId("rec-clip")).toHaveCount(0, { timeout: 10_000 });
});
