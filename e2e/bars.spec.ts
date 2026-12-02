import { formatBars, meterOf } from "../src/lib/bars";
import { expect, load, makeTone, menu, savedProject, setRange, test, type Page } from "./helpers";
import { putCopy } from "./fixture";

/**
 * #211: ルーラーと時計を小節・拍で表示する。切り替えは時計の位置の数字（ボタン）で、
 * ルーラーと時計で共通の 1 つの設定。プロジェクトと一緒に保存する。既定は時間表示。
 */

const pos = (page: Page) => page.getByTestId("clock-pos");
const bpm = (page: Page) => page.getByTestId("bpm");

async function typeBpm(page: Page, text: string) {
  await bpm(page).click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

/* ルーラーは canvas に描くので、描画の呼び出し（ラベルの文字と x、線の x と上端）を拾う。
   座標はタイルぶんずらした後の全体座標（＝ルーラー左端からの px）。 */
type Draw = { text: { s: string; x: number }[]; lines: { x: number; top: number }[] };
type RulerDraw = { rulerDraw: Draw };

async function captureRuler(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as RulerDraw;
    w.rulerDraw = { text: [], lines: [] };
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (...args) {
      if (this.canvas.closest?.(".ruler")) w.rulerDraw.text.push({ s: args[0], x: args[1] });
      return fillText.apply(this, args);
    };
    const moveTo = CanvasRenderingContext2D.prototype.moveTo;
    CanvasRenderingContext2D.prototype.moveTo = function (x, y) {
      if (this.canvas.closest?.(".ruler")) w.rulerDraw.lines.push({ x, top: y });
      return moveTo.call(this, x, y);
    };
  });
  await page.goto("/");
}

const resetDraw = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as RulerDraw).rulerDraw = { text: [], lines: [] };
  });
const draw = (page: Page) => page.evaluate(() => (window as unknown as RulerDraw).rulerDraw);

/** 描き直しを待って、ラベル（文字 → x）を返す。 */
async function labelsAfter(page: Page, action: () => Promise<void>) {
  await resetDraw(page);
  await action();
  await expect.poll(async () => (await draw(page)).text.length).toBeGreaterThan(0);
  const d = await draw(page);
  return { at: new Map(d.text.map((t) => [t.s, t.x])), lines: d.lines };
}

/** 線の x を、上端の高さで選んで左から並べる。小節線は上まで伸び（top < 10）、
    ラベル付きの拍の線は 18、補助線は 24 から始まる。 */
const sorted = (xs: number[]) => xs.slice().sort((a, b) => a - b); // oxlint-disable-line unicorn/no-array-sort
const linesAt = (lines: Draw["lines"], pick: (top: number) => boolean) =>
  sorted([...new Set(lines.filter((l) => pick(l.top)).map((l) => l.x))]);
const barLines = (lines: Draw["lines"]) => linesAt(lines, (top) => top < 10);
const minorLines = (lines: Draw["lines"]) => linesAt(lines, (top) => top > 20);

async function waitSavedDisplay(page: Page, value: "bars" | "time") {
  await expect.poll(async () => (await savedProject(page))?.timeDisplay, { timeout: 15_000 }).toBe(value);
}

test("既定は時間表示で、時計の位置を押すと小節・拍になり、もう一度で戻る", async ({ page }) => {
  await captureRuler(page);
  await load(page, [makeTone("bars-a.wav", 440, 8)]);

  /* 読み上げの名前は「位置 ＋ 今の数字」。切り替えの説明は名前ではなく説明の側にある。 */
  const toggle = page.getByRole("button", { name: /^位置 / });
  await expect(toggle).toHaveCount(1);
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(pos(page)).toHaveText("00:00.00");
  await expect(pos(page)).toHaveAccessibleName("位置 00:00.00");
  await expect(pos(page)).toHaveAccessibleDescription(/押すと小節・拍の表示/);
  const timeBox = await page.locator(".clock").boundingBox();
  const timePos = await pos(page).boundingBox();

  const bars = await labelsAfter(page, () => pos(page).click());
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(pos(page)).toHaveText("1.1.1");
  await expect(pos(page)).toHaveAccessibleName("位置 1.1.1");
  await expect(pos(page)).toHaveAccessibleDescription(/押すと時間表示/);
  /* 全長は時間のまま。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00");
  /* ルーラーは小節番号（1 始まり）。時間のラベルは出ない。 */
  expect([...bars.at.keys()].slice(0, 4)).toEqual(["1", "2", "3", "4"]);
  expect([...bars.at.keys()].some((s) => s.includes(":"))).toBe(false);

  /* 切り替えても LCD の箱と数字の欄の大きさは変わらない（Deck の幅を動かさない・#160）。 */
  const barsBox = await page.locator(".clock").boundingBox();
  const barsPos = await pos(page).boundingBox();
  if (!timeBox || !timePos || !barsBox || !barsPos) throw new Error("clock not found");
  /* 広がらないこと。幅は CSS の ch で決めているので、文字の実寸とは 1/64px の丸めだけずれうる。 */
  expect(barsBox.width).toBeLessThanOrEqual(timeBox.width);
  expect(barsBox.width).toBeCloseTo(timeBox.width, 1);
  expect(barsBox.height).toBe(timeBox.height);
  expect(barsPos.width).toBeCloseTo(timePos.width, 1);
  expect(barsPos.height).toBe(timePos.height);

  /* キーボードでも切り替えられる（Enter。Space は再生のまま・#151）。 */
  await pos(page).focus();
  const time = await labelsAfter(page, () => page.keyboard.press("Enter"));
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(pos(page)).toHaveText("00:00.00");
  expect([...time.at.keys()][0]).toBe("00:00");
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
});

test("BPM を 120 → 60 にすると、ルーラーの小節線の間隔が 2 倍になる", async ({ page }) => {
  await captureRuler(page);
  await load(page, [makeTone("bars-b.wav", 440, 8)]);
  const at120 = await labelsAfter(page, () => pos(page).click());

  /* 既定ズーム 70px/s・120BPM は 1 小節 = 2s = 140px。 */
  const b120 = barLines(at120.lines);
  expect(b120.slice(0, 3)).toEqual([0.5, 140.5, 280.5]);
  expect(at120.at.get("2")! - at120.at.get("1")!).toBe(140);
  /* 拍は弱い補助線で、小節を 4 つに割る。 */
  expect(minorLines(at120.lines).slice(0, 3)).toEqual([35.5, 70.5, 105.5]);

  /* テンポを変えたその場で描き直る（スクロールやズームを待たない）。 */
  const at60 = await labelsAfter(page, () => typeBpm(page, "60"));
  const b60 = barLines(at60.lines);
  expect(b60.slice(0, 3)).toEqual([0.5, 280.5, 560.5]);
  expect(at60.at.get("2")! - at60.at.get("1")!).toBe(280);
  /* 1 拍が 70px に広がったので、拍にもラベル（1.2 / 1.3 …）が付き、補助線は 16 分になる。 */
  expect([...at60.at.keys()].slice(0, 5)).toEqual(["1", "1.2", "1.3", "1.4", "2"]);
  expect(linesAt(at60.lines, (top) => top === 18).slice(0, 3)).toEqual([70.5, 140.5, 210.5]);
  expect(minorLines(at60.lines).slice(0, 3)).toEqual([18.5, 35.5, 53.5]);

  /* ラベルどうしは 62px 以上離れている。240BPM を 30px/s まで引くと 1 小節 = 30px なので、
     4 小節おきに間引き、補助線は 2 小節おきになる。 */
  const at240 = await labelsAfter(page, () => typeBpm(page, "240"));
  expect(barLines(at240.lines).slice(0, 3)).toEqual([0.5, 70.5, 140.5]);
  const far = await labelsAfter(page, () => setRange(page, "#zoom", 30));
  expect([...far.at.keys()].slice(0, 3)).toEqual(["1", "5", "9"]);
  const xs = sorted([...far.at.values()]);
  for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(62);
  expect(minorLines(far.lines).slice(0, 2)).toEqual([60.5, 180.5]);
});

test("ルーラーで決めた位置を、時計は小節表示と時間表示で同じ場所として出す", async ({ page }) => {
  await load(page, [makeTone("bars-c.wav", 440, 8)]);
  const ruler = await page.getByTestId("ruler").boundingBox();
  if (!ruler) throw new Error("ruler not found");

  /* 70px/s なので 140px = 2.0 秒。120BPM なら 2 小節目の頭。 */
  await page.mouse.click(ruler.x + 140, ruler.y + ruler.height / 2);
  await expect(pos(page)).toHaveText("00:02.00");
  await expect(pos(page)).toHaveAccessibleName("位置 00:02.00");
  await pos(page).click();
  await expect(pos(page)).toHaveText("2.1.1");
  /* 動いたあとの位置も名前に出る（数字は DOM に直に書いている）。 */
  await expect(pos(page)).toHaveAccessibleName("位置 2.1.1");
  /* 止まったままテンポを変えると、再生位置は拍に付いて動く（#215）: 2 小節目の頭のまま、
     秒では 2 秒 → 4 秒。 */
  await typeBpm(page, "60");
  await expect(pos(page)).toHaveText("2.1.1");
  await pos(page).click();
  await expect(pos(page)).toHaveText("00:04.00");
  await pos(page).click();
  await typeBpm(page, "120");
  await expect(pos(page)).toHaveText("2.1.1");

  /* 小節表示のままでも、ルーラーのクリックは今までどおりその秒へシークする。 */
  await page.mouse.click(ruler.x + 70 * 3.25, ruler.y + ruler.height / 2);
  await expect(pos(page)).toHaveText("2.3.3");
  await pos(page).click();
  await expect(pos(page)).toHaveText("00:03.25");

  /* 小節表示でもルーラーの横ドラッグはループ範囲になる。 */
  await pos(page).click();
  await page.mouse.move(ruler.x + 70, ruler.y + ruler.height / 2);
  await page.mouse.down();
  await page.mouse.move(ruler.x + 210, ruler.y + ruler.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByTestId("loop-band")).toBeVisible();
  const band = await page.getByTestId("loop-band").boundingBox();
  expect(band?.width).toBeCloseTo(140, 0);
});

test("再生して止めた位置の時計が、小節表示と時間表示で同じ位置を指す", async ({ page }) => {
  await load(page, [makeTone("bars-d.wav", 440, 8)]);
  await typeBpm(page, "90");
  await pos(page).click();
  await page.getByRole("button", { name: "再生", exact: true }).click();
  /* 再生中は小節表示が進む。 */
  await expect(pos(page)).not.toHaveText("1.1.1");
  await page.waitForTimeout(700);
  await page.getByRole("button", { name: "一時停止", exact: true }).click();

  const bars = (await pos(page).textContent()) ?? "";
  expect(bars).toMatch(/^\d+\.[1-4]\.[1-4]$/);
  await pos(page).click();
  const time = (await pos(page).textContent()) ?? "";
  const m = time.match(/^(\d\d):(\d\d\.\d\d)$/);
  if (!m) throw new Error(`時間表示ではない: ${time}`);
  const sec = Number(m[1]) * 60 + Number(m[2]);
  expect(sec).toBeGreaterThan(0.3);
  /* 時間表示は 1/100 秒に丸めてあるので、その幅の両端のどちらかと一致すればよい
     （16 分の境界ちょうどで止まったときだけ両端が違う番号になる）。 */
  const meter = meterOf(90);
  expect([formatBars(sec - 0.005, meter), formatBars(sec + 0.005, meter)]).toContain(bars);

  /* 止まっている間は何度切り替えても同じ表示に戻る。 */
  await pos(page).click();
  await expect(pos(page)).toHaveText(bars);
  await pos(page).click();
  await expect(pos(page)).toHaveText(time);
});

test("表示の切り替えはリロード後も残り、新規プロジェクトで時間表示に戻る", async ({ page }) => {
  await captureRuler(page);
  await load(page, [makeTone("bars-keep.wav", 440, 4)]);
  await pos(page).click();
  /* 「プロジェクトを保存（この端末）」は押していない。切り替えだけで自動保存が走る。 */
  await waitSavedDisplay(page, "bars");

  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });
  await expect(pos(page)).toHaveAttribute("aria-pressed", "true");
  await expect(pos(page)).toHaveText("1.1.1");
  /* ルーラーも小節のまま。 */
  await expect.poll(async () => (await draw(page)).text.at(-1)?.s ?? ":").not.toContain(":");

  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await expect(pos(page)).toHaveAttribute("aria-pressed", "false");
  await expect(pos(page)).toHaveText("00:00.00");
});

test("プロジェクトファイル（.prism）に書き出して読み込んでも表示の切り替えが戻る", async ({ page }) => {
  await load(page, [makeTone("bars-file.wav", 440, 4)]);
  await pos(page).click();
  await expect(pos(page)).toHaveText("1.1.1");

  const download = page.waitForEvent("download");
  await menu(page, "プロジェクト", "ファイルに書き出す（.prism）");
  const tmp = await (await download).path();
  if (!tmp) throw new Error("download path unavailable");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを書き出しました");
  const prism = putCopy("bars.prism", tmp);

  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await expect(pos(page)).toHaveText("00:00.00");

  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(pos(page)).toHaveAttribute("aria-pressed", "true");
  await expect(pos(page)).toHaveText("1.1.1");
});

/* 長尺・高ズームでも、小節表示のルーラーは canvas の一辺上限を踏まない（#1）。 */
test("小節表示でも、長いルーラーはタイルに割れて描かれる", async ({ page }) => {
  await captureRuler(page);
  await load(page, [makeTone("bars-long.wav", 440, 60)]);
  await pos(page).click();
  await setRange(page, "#zoom", 400);
  const sizes = () =>
    page.locator(".ruler canvas").evaluateAll((cs) => cs.map((c) => (c as HTMLCanvasElement).width));
  await expect.poll(async () => (await sizes()).length).toBeGreaterThan(1);
  for (const w of await sizes()) expect(w).toBeLessThanOrEqual(16384);
  /* 最大ズーム（400px/s）・120BPM は拍おきのラベル（1 / 1.2 / 1.3 …）と 16 分の補助線。 */
  await expect.poll(async () => (await draw(page)).text.map((t) => t.s)).toContain("1.2");

  /* 16 分おきにラベルが付くまで寄っても、線の長さは 小節 ＞ 拍 ＞ 16 分（40BPM の 16 分は 150px）。 */
  await resetDraw(page);
  await typeBpm(page, "40");
  await expect.poll(async () => (await draw(page)).text.map((t) => t.s)).toContain("1.1.2");
  const tops = new Map((await draw(page)).lines.map((l) => [l.x, l.top]));
  const [bar, sixteenth, beat] = [tops.get(0.5)!, tops.get(150.5)!, tops.get(600.5)!];
  expect(bar).toBeLessThan(beat);
  expect(beat).toBeLessThan(sixteenth);
});
