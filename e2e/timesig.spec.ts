import { meterOf, secAt } from "../src/lib/bars";
import { putCopy } from "./fixture";
import {
  expect,
  load,
  makeTone,
  menu,
  savedProject,
  setRange,
  setTempo,
  setTimeSig,
  stallRenders,
  test,
  wavWindowPeak,
  type Page,
} from "./helpers";

/**
 * #219: 拍子（段 1・曲全体で 1 つ）。LCD の `4/4` を押して分子（1〜16）と分母
 * （2 / 4 / 8 / 16）を選ぶ。ルーラーの小節線・時計・スナップの格子・メトロノーム・
 * ドラム / ピアノロールの格子がこれに従う。テンポ（4 分音符の数）とクリップの位置は
 * 変わらない。
 */

const sig = (page: Page) => page.getByTestId("timesig");
const pop = (page: Page) => page.getByTestId("timesig-pop");
const pos = (page: Page) => page.getByTestId("clock-pos");

/** WAV を書き出して、落ちてきたファイルのパスを返す。 */
async function exportWav(page: Page): Promise<string> {
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  const file = await (await download).path();
  if (!file) throw new Error("download path unavailable");
  return file;
}

/** ドラムの格子を空にしてから、キックを指定の列にだけ置く。 */
async function onlyKickAt(page: Page, ...steps: number[]) {
  await page.getByTestId("drum-preset-empty").click();
  for (const step of steps) {
    // oxlint-disable-next-line no-await-in-loop
    await page.getByTestId(`drum-kick-${step}`).click();
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.getByTestId(`drum-kick-${step}`)).toHaveAttribute("aria-pressed", "true");
  }
}

const kickRow = (page: Page) => page.locator('[data-testid^="drum-kick-"]');
/** キックの行で、押してある列の番号。 */
const kicksOn = (page: Page) =>
  kickRow(page).evaluateAll((els) => els.flatMap((el, i) => (el.getAttribute("aria-pressed") === "true" ? [i] : [])));
/** キックの行で、小節の頭の印が付いている列の番号。 */
const barStarts = (page: Page) =>
  kickRow(page).evaluateAll((els) => els.flatMap((el, i) => (el.classList.contains("bar") ? [i] : [])));
const beatStarts = (page: Page) =>
  kickRow(page).evaluateAll((els) => els.flatMap((el, i) => (el.classList.contains("beat") ? [i] : [])));

async function waitSavedSig(page: Page, num: number, den: number) {
  await expect.poll(async () => (await savedProject(page))?.timeSig, { timeout: 15_000 }).toEqual({ num, den });
}

/* ── ルーラーの描画を拾う（bars.spec と同じやり方） ─────────────────────── */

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

/** 描き直しを待って、ラベル（文字 → x）と線を返す。 */
async function drawnAfter(page: Page, action: () => Promise<void>) {
  /* 前の操作の描き直しが遅れて届くと混ざるので、2 フレーム待ってから空にする。 */
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  await page.evaluate(() => {
    (window as unknown as RulerDraw).rulerDraw = { text: [], lines: [] };
  });
  await action();
  const read = () => page.evaluate(() => (window as unknown as RulerDraw).rulerDraw);
  await expect.poll(async () => (await read()).text.length).toBeGreaterThan(0);
  const d = await read();
  return { at: new Map(d.text.map((t) => [t.s, t.x])), lines: d.lines };
}

const sorted = (xs: number[]) => xs.slice().sort((a, b) => a - b); // oxlint-disable-line unicorn/no-array-sort
/** 小節線（上まで伸びる線）の x を左から。 */
const barLines = (lines: Draw["lines"]) => sorted([...new Set(lines.filter((l) => l.top < 10).map((l) => l.x))]);
const minorLines = (lines: Draw["lines"]) => sorted([...new Set(lines.filter((l) => l.top > 20).map((l) => l.x))]);

/* ── メトロノームの予約を拾う（metronome.spec と同じやり方） ─────────────── */

type Tapped = { when: number; hz: number; cancelled: boolean };
type Played = { when: number; offset: number };
type Tap = Window & { metroClicks: Tapped[]; metroPlays: Played[] };
const HI = 1600;
const LO = 1000;

async function tapClicks(page: Page) {
  await page.addInitScript(() => {
    const clicks: { when: number; hz: number; cancelled: boolean }[] = [];
    const plays: { when: number; offset: number }[] = [];
    Object.assign(window, { metroClicks: clicks, metroPlays: plays });
    const byNode = new WeakMap<OscillatorNode, { cancelled: boolean }>();
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (when = 0) {
      /* ドラムや MIDI の合成は OfflineAudioContext。鳴らすほうだけ数える。 */
      if (this.context instanceof AudioContext) {
        const c = { when, hz: this.frequency.value, cancelled: false };
        clicks.push(c);
        byNode.set(this, c);
      }
      return start.call(this, when);
    };
    const stop = OscillatorNode.prototype.stop;
    OscillatorNode.prototype.stop = function (...args) {
      const c = byNode.get(this);
      if (c && args.length === 0) c.cancelled = true;
      return stop.apply(this, args);
    };
    const play = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0, ...rest) {
      if (this.context instanceof AudioContext) plays.push({ when, offset });
      return play.call(this, when, offset, ...rest);
    };
  });
  await page.reload();
  await expect(page.getByTestId("metronome")).toBeVisible();
}

/** 実際に鳴る（捨てられていない）クリックを、タイムライン上の位置と高さで。 */
async function clickPositions(page: Page): Promise<{ pos: number; hz: number }[]> {
  return page.evaluate(() => {
    const w = window as unknown as Tap;
    const p = w.metroPlays[0];
    return (
      w.metroClicks
        .filter((c) => !c.cancelled)
        // oxlint-disable-next-line no-array-sort
        .sort((a, b) => a.when - b.when)
        .map((c) => ({ pos: p.offset + (c.when - p.when), hz: c.hz }))
    );
  });
}

/** メトロノームを点けて頭から再生し、クリックが `count` 個たまったら止めて返す。 */
async function playClicks(page: Page, count: number) {
  await page.getByTestId("metronome").click();
  await expect(page.getByTestId("metronome")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect.poll(async () => (await clickPositions(page)).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(count);
  await page.getByRole("button", { name: "一時停止", exact: true }).click();
  return (await clickPositions(page)).slice(0, count);
}

/* ── 操作 ─────────────────────────────────────────────────────────────── */

test("既定は 4/4 で、LCD の拍子を押して分子と分母を選ぶとその場で変わる", async ({ page }) => {
  /* 自動保存はトラックがあるときだけ走るので、1 本置いておく。 */
  await load(page, [makeTone("sig-pick.wav", 440, 1)]);
  await expect(sig(page)).toHaveText("4/4");
  await expect(sig(page)).toHaveAttribute("aria-label", "拍子 4/4");
  await expect(sig(page)).toHaveAttribute("aria-expanded", "false");

  await sig(page).click();
  await expect(pop(page)).toBeVisible();
  await expect(sig(page)).toHaveAttribute("aria-expanded", "true");
  /* 分子は 1〜16、分母は 2 / 4 / 8 / 16。 */
  expect(await page.getByTestId("timesig-num").locator("option").allTextContents()).toEqual(
    Array.from({ length: 16 }, (_, i) => String(i + 1)),
  );
  expect(await page.getByTestId("timesig-den").locator("option").allTextContents()).toEqual(["2", "4", "8", "16"]);

  /* 選んだ時点で反映される（確定ボタンは無い）。箱は開いたまま、続けて分母も選べる。 */
  await page.getByTestId("timesig-num").selectOption("6");
  await expect(sig(page)).toHaveText("6/4");
  await page.getByTestId("timesig-den").selectOption("8");
  await expect(sig(page)).toHaveText("6/8");
  await expect(sig(page)).toHaveAttribute("aria-label", "拍子 6/8");
  await expect(page.getByTestId("timesig-note")).toContainText("16 分 × 12");
  await expect(pop(page)).toBeVisible();

  /* 外側を押すと閉じる。テンポは変わっていない。 */
  await page.mouse.click(700, 420);
  await expect(pop(page)).toHaveCount(0);
  await expect(page.getByTestId("bpm")).toHaveValue("120");
  await waitSavedSig(page, 6, 8);
});

test("キーボードだけで開いて選べ、Escape でボタンに戻る。欄の中の Space は再生にならない", async ({ page }) => {
  await load(page, [makeTone("sig-keys.wav", 440, 2)]);
  await sig(page).focus();
  await page.keyboard.press("Enter");
  await expect(pop(page)).toBeVisible();
  /* 開いたら分子の欄にフォーカスが入っている。 */
  await expect(page.getByTestId("timesig-num")).toBeFocused();
  /* 数字を打つと、その選択肢になる（<select> の標準の動き）。 */
  await page.keyboard.type("7");
  await expect(sig(page)).toHaveText("7/4");
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("timesig-den")).toBeFocused();
  await page.keyboard.type("8");
  await expect(sig(page)).toHaveText("7/8");

  /* 欄の中の Space は欄のもの（選択肢を開く）。再生は始まらない。 */
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  /* Escape で閉じ、フォーカスはボタンへ戻る。 */
  if (await pop(page).count()) await page.keyboard.press("Escape");
  await expect(pop(page)).toHaveCount(0);
  await expect(sig(page)).toBeFocused();
  await expect(sig(page)).toHaveText("7/8");

  /* ↓ でも開く。Tab で箱の外へ出ると閉じる。 */
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("timesig-num")).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(pop(page)).toHaveCount(0);
});

test("開いたままウィンドウ幅を変えると閉じる。390px でも箱が画面に収まる", async ({ page }) => {
  await sig(page).click();
  await expect(pop(page)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(pop(page)).toHaveCount(0);

  await sig(page).click();
  const box = await pop(page).boundingBox();
  if (!box) throw new Error("popover not found");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.getByTestId("timesig-num").selectOption("3");
  await expect(sig(page)).toHaveText("3/4");
});

/* ── ルーラーと時計 ───────────────────────────────────────────────────── */

test("3/4 に変えると、ルーラーの小節線の間隔が 4/4 の 3/4 倍になる", async ({ page }) => {
  await captureRuler(page);
  await load(page, [makeTone("sig-ruler.wav", 440, 8)]);
  const four = await drawnAfter(page, () => pos(page).click());
  /* 既定ズーム 70px/s・120BPM・4/4 は 1 小節 = 2s = 140px。 */
  expect(barLines(four.lines).slice(0, 3)).toEqual([0.5, 140.5, 280.5]);

  /* 拍子を変えたその場で描き直る。3/4 は 1 小節 = 1.5s = 105px。 */
  const three = await drawnAfter(page, () => setTimeSig(page, 3, 4));
  expect(barLines(three.lines).slice(0, 4)).toEqual([0.5, 105.5, 210.5, 315.5]);
  expect(three.at.get("2")! - three.at.get("1")!).toBe(105);
  expect((three.at.get("2")! - three.at.get("1")!) / (four.at.get("2")! - four.at.get("1")!)).toBe(3 / 4);
  /* 拍（4 分 = 35px）の補助線は、1 小節に 2 本。 */
  expect(minorLines(three.lines).slice(0, 4)).toEqual([35.5, 70.5, 140.5, 175.5]);

  /* 6/8 も 1 小節 105px。拍は 8 分（17.5px）で、補助線は 1 小節に 5 本。 */
  /* 分子 → 分母の順に選ぶので、途中の 6/4 の描画を拾わないよう、分母の変更だけを見る。 */
  await drawnAfter(page, () => setTimeSig(page, 6, 4));
  const six = await drawnAfter(page, () => setTimeSig(page, 6, 8));
  expect(barLines(six.lines).slice(0, 3)).toEqual([0.5, 105.5, 210.5]);
  expect(minorLines(six.lines).slice(0, 6)).toEqual([18.5, 35.5, 53.5, 70.5, 88.5, 123.5]);

  /* 7/8 は 1 小節 = 1.75s = 122.5px（線は px に丸めて描く）。 */
  const seven = await drawnAfter(page, () => setTimeSig(page, 7, 8));
  expect(barLines(seven.lines).slice(0, 3)).toEqual([0.5, 123.5, 245.5]);
});

test("時計の小節表示は拍子に従う（120BPM・3/4 の 1.5 秒は 2.1.1）", async ({ page }) => {
  await load(page, [makeTone("sig-clock.wav", 440, 8)]);
  await pos(page).click();
  await expect(pos(page)).toHaveText("1.1.1");
  /* ルーラーの 105px（1.5 秒）へシーク。4/4 では 1 小節目の 4 拍目。 */
  await page.getByTestId("ruler").click({ position: { x: 105, y: 12 } });
  await expect(pos(page)).toHaveText("1.4.1");
  await setTimeSig(page, 3, 4);
  await expect(pos(page)).toHaveText("2.1.1");
  /* 6/8 でも 1.5 秒は 2 小節目の頭。1.25 秒（87.5px）は 6 つ目の 8 分。 */
  await setTimeSig(page, 6, 8);
  await expect(pos(page)).toHaveText("2.1.1");
  await page.getByTestId("ruler").click({ position: { x: 88, y: 12 } });
  await expect(pos(page)).toHaveText("1.6.1");
  /* 時間表示は拍子と無関係。全長も変わらない（クリップは動かない）。 */
  await pos(page).click();
  await expect(pos(page)).toHaveText(/^00:01\.2\d$/);
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00");
});

/* ── メトロノーム ─────────────────────────────────────────────────────── */

test("3/4・120BPM のメトロノームは、高い音が 1.5 秒おきに立つ", async ({ page }) => {
  await tapClicks(page);
  await load(page, [makeTone("sig-click3.wav", 440, 8)]);
  await setTimeSig(page, 3, 4);
  const clicks = await playClicks(page, 8);
  /* 4 分（0.5 秒）おきに鳴る。 */
  for (const [i, c] of clicks.entries()) expect(c.pos).toBeCloseTo(i * 0.5, 6);
  expect(clicks.map((c) => c.hz)).toEqual([HI, LO, LO, HI, LO, LO, HI, LO]);
  const accents = clicks.filter((c) => c.hz === HI).map((c) => c.pos);
  for (const [i, at] of accents.entries()) expect(at).toBeCloseTo(i * 1.5, 6);
});

test("6/8・120BPM のメトロノームは、8 分（0.25 秒）おきに鳴り、高い音は 1.5 秒おき", async ({ page }) => {
  await tapClicks(page);
  await load(page, [makeTone("sig-click6.wav", 440, 8)]);
  await setTimeSig(page, 6, 8);
  const clicks = await playClicks(page, 14);
  for (const [i, c] of clicks.entries()) expect(c.pos).toBeCloseTo(i * 0.25, 6);
  /* 1 小節に 6 回、頭だけ高い。 */
  expect(clicks.map((c) => c.hz)).toEqual([HI, LO, LO, LO, LO, LO, HI, LO, LO, LO, LO, LO, HI, LO]);
  const accents = clicks.filter((c) => c.hz === HI).map((c) => c.pos);
  for (const [i, at] of accents.entries()) expect(at).toBeCloseTo(i * 1.5, 6);
});

test("再生中に拍子を変えると、次の拍から新しい数え方で鳴る", async ({ page }) => {
  await tapClicks(page);
  await load(page, [makeTone("sig-click-live.wav", 440, 12)]);
  await page.getByTestId("metronome").click();
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect.poll(async () => (await clickPositions(page)).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
  await setTimeSig(page, 3, 4);
  /* 変えた時点で積んであった分（先読みは 0.15 秒）より先のクリックを見る。 */
  const edge = Math.max(...(await clickPositions(page)).map((c) => c.pos)) + 0.01;
  const later = async () => (await clickPositions(page)).filter((c) => c.pos > edge);
  await expect.poll(async () => (await later()).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(7);
  await page.getByRole("button", { name: "一時停止", exact: true }).click();
  /* 変えた後に積まれたクリックは、3/4 の小節線（1.5 秒の倍数）でだけ高い。 */
  const after = await later();
  expect(after.length).toBeGreaterThanOrEqual(6);
  for (const c of after) {
    const onBar = Math.abs(c.pos / 1.5 - Math.round(c.pos / 1.5)) < 1e-6;
    expect(c.hz, `pos=${c.pos}`).toBe(onBar ? HI : LO);
  }
  expect(after.some((c) => c.hz === HI)).toBe(true);
});

/* ── ドラム / ピアノロール ─────────────────────────────────────────────── */

test("3/4 でドラムを追加すると、格子が 1 小節 12 列で出て、書き出した WAV の打点がその位置に立つ", async ({ page }) => {
  await setTimeSig(page, 3, 4);
  await menu(page, "追加", "ドラムを追加");
  await expect(page.getByTestId("drumpanel")).toBeVisible();
  await expect(kickRow(page)).toHaveCount(12);
  /* 小節の頭は 0、拍の頭は 4 分ごと（0 / 4 / 8）。 */
  expect(await barStarts(page)).toEqual([0]);
  expect(await beatStarts(page)).toEqual([0, 4, 8]);
  /* 3/4 のプリセットから始まる（1 拍目にキック、2・3 拍目にスネア）。四つ打ちは出さない。 */
  await expect.poll(() => kicksOn(page)).toEqual([0]);
  await expect(page.getByTestId("drum-snare-4")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("drum-snare-8")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("drum-preset-eight")).toBeVisible();
  await expect(page.getByTestId("drum-preset-four")).toHaveCount(0);
  await expect(page.getByTestId("drum-preset-shuffle")).toHaveCount(0);
  /* 120BPM・3/4 の 2 小節 = 3.00 秒。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:03.00");

  /* 最後の列（12 列目 = 1.375 秒）にだけキック。2 小節目は 1.5 秒後の 2.875 秒。 */
  await onlyKickAt(page, 11);
  const file = await exportWav(page);
  const hit1 = wavWindowPeak(file, 1.375, 1.475);
  const hit2 = wavWindowPeak(file, 2.875, 2.975);
  expect(hit1).toBeGreaterThan(3000);
  expect(hit2).toBeGreaterThan(3000);
  /* 打点の直前は静か（位置が 1 ステップでも早ければここに掛かる）。 */
  expect(wavWindowPeak(file, 0, 1.36)).toBeLessThan(hit1 / 10);
  expect(wavWindowPeak(file, 1.9, 2.86)).toBeLessThan(hit1 / 10);
});

test("6/8 の格子は 3 + 3 に区切られ、プリセットの無い拍子（7/8）は空の格子から始まる", async ({ page }) => {
  await setTimeSig(page, 6, 8);
  await menu(page, "追加", "ドラムを追加");
  await expect(kickRow(page)).toHaveCount(12);
  /* 8 分 3 つ（6 ステップ）ごと。3/4 の 4 分ごと（0 / 4 / 8）とは違う。 */
  expect(await beatStarts(page)).toEqual([0, 6]);
  await expect(page.getByTestId("drum-snare-6")).toHaveAttribute("aria-pressed", "true");

  await setTimeSig(page, 7, 8);
  await menu(page, "追加", "ドラムを追加");
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  /* 新しいドラムの格子が開く。1 小節 14 列で、どこも押されていない。 */
  await expect(kickRow(page)).toHaveCount(14);
  expect(await page.locator('.drum-step[aria-pressed="true"]').count()).toBe(0);
  expect(await beatStarts(page)).toEqual([0, 2, 4, 6, 8, 10, 12]);
  await expect(page.getByTestId("drum-preset-empty")).toBeVisible();
  await expect(page.locator(".drum-presets button")).toHaveCount(1);
  /* 120BPM・7/8 の 2 小節 = 3.50 秒。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:03.50");
});

test("4/4 の 2 小節のドラムを 3/4 にしても打点の時刻は変わらず、格子は 3 小節に伸びる", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  /* 1 小節を 2 回繰り返す形: キックは 0 秒と 2 秒、4 列目（0.375 秒）と 2.375 秒。 */
  await onlyKickAt(page, 0, 3);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  const before = await exportWav(page);
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 15_000 });

  await setTimeSig(page, 3, 4);
  /* 32 ステップが入る 3 小節（36 列）。打点は頭から数えた 16 分の位置のまま。 */
  await expect(kickRow(page)).toHaveCount(36);
  expect(await barStarts(page)).toEqual([0, 12, 24]);
  await expect.poll(() => kicksOn(page)).toEqual([0, 3, 16, 19]);
  await expect(page.getByTestId("drum-bars")).toHaveValue("3");
  /* クリップは 3 小節ぶん（4.5 秒）に伸びる。伸びたのは尻の無音。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.50");

  const after = await exportWav(page);
  for (const at of [0, 0.375, 2, 2.375]) {
    const was = wavWindowPeak(before, at, at + 0.1);
    expect(was, `${at}s（変える前）`).toBeGreaterThan(3000);
    expect(wavWindowPeak(after, at, at + 0.1), `${at}s（変えた後）`).toBe(was);
  }
  /* 3/4 の小節の頭（1.5 秒・3 秒）へ打点が移ったりはしない。足された 4〜4.5 秒は無音。 */
  expect(wavWindowPeak(after, 1.5, 1.95)).toBeLessThan(300);
  expect(wavWindowPeak(after, 3, 3.5)).toBeLessThan(300);
  expect(wavWindowPeak(after, 4, 4.5)).toBe(0);

  /* 4/4 に戻すと、元の「1 小節を 2 回繰り返す」形と長さに戻る（伸びた分を積み重ねない）。 */
  await setTimeSig(page, 4, 4);
  await expect(kickRow(page)).toHaveCount(16);
  await expect.poll(() => kicksOn(page)).toEqual([0, 3]);
  await expect(page.getByTestId("drum-bars")).toHaveValue("2");
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");

  /* 伸びた分（3/4 の 3 小節目の後ろ）に打点を置いてから戻すと、その打点は消えずに 3 小節になる。 */
  await setTimeSig(page, 3, 4);
  await expect(kickRow(page)).toHaveCount(36);
  await page.getByTestId("drum-kick-34").click();
  await expect(page.getByTestId("drum-kick-34")).toHaveAttribute("aria-pressed", "true");
  await setTimeSig(page, 4, 4);
  await expect(kickRow(page)).toHaveCount(48);
  await expect.poll(() => kicksOn(page)).toEqual([0, 3, 16, 19, 34]);
  /* 小節数を 2 に減らすと 3 小節目は鳴らなくなり、格子にも出ない（残りは 1 小節の繰り返しに
     戻る）。打点は取ってあり（その旨が出る）、3 に戻せば戻る。 */
  await expect(page.getByTestId("drum-kept")).toHaveCount(0);
  await setRange(page, "[data-testid=drum-bars]", 2);
  await expect(kickRow(page)).toHaveCount(16);
  await expect.poll(() => kicksOn(page)).toEqual([0, 3]);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  await expect(page.getByTestId("drum-kept")).toContainText("この先 1 小節ぶんの打点を取ってあります");
  await setRange(page, "[data-testid=drum-bars]", 3);
  await expect(kickRow(page)).toHaveCount(48);
  await expect.poll(() => kicksOn(page)).toEqual([0, 3, 16, 19, 34]);
  await expect(page.getByTestId("drum-kept")).toHaveCount(0);
});

test("伸びた格子の小節数を 1 つ下げても打点は消えず、戻せる。下げたまま 4/4 に戻しても欠けない", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  /* 4/4 の 4 小節。最後の小節の終わり（63 ステップ目）まで打点がある形にする。 */
  await onlyKickAt(page, 0, 15);
  await setRange(page, "[data-testid=drum-bars]", 4);
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00");

  await setTimeSig(page, 3, 4);
  /* 64 ステップが入る 6 小節（72 列）。画面で選べる 4 小節を超えるが切らない。 */
  await expect(kickRow(page)).toHaveCount(72);
  const all = [0, 15, 16, 31, 32, 47, 48, 63];
  await expect.poll(() => kicksOn(page)).toEqual(all);
  await expect(page.getByTestId("drum-bars")).toHaveValue("6");
  await expect(page.getByTestId("drum-bars")).toHaveAttribute("max", "6");

  /* 5 へ下げる。6 小節目（60 ステップ目以降）は鳴らないが、スライダーの上限は 6 のまま。 */
  await setRange(page, "[data-testid=drum-bars]", 5);
  await expect(kickRow(page)).toHaveCount(60);
  await expect.poll(() => kicksOn(page)).toEqual(all.filter((i) => i < 60));
  await expect(page.getByTestId("drum-bars")).toHaveAttribute("max", "6");
  await expect(page.locator(".clock i")).toHaveText("/ 00:07.50");
  /* 6 に戻すと、63 ステップ目の打点も戻る。 */
  await setRange(page, "[data-testid=drum-bars]", 6);
  await expect(kickRow(page)).toHaveCount(72);
  await expect.poll(() => kicksOn(page)).toEqual(all);

  /* 5 に下げたまま 4/4 に戻すと、鳴っていた 60 ステップが入る 4 小節。取り置きの 63
     ステップ目は、拍子を変えても出てこない（鳴らない）。 */
  await setRange(page, "[data-testid=drum-bars]", 5);
  await expect(kickRow(page)).toHaveCount(60);
  await setTimeSig(page, 4, 4);
  await expect(kickRow(page)).toHaveCount(64);
  await expect.poll(() => kicksOn(page)).toEqual(all.filter((i) => i < 60));
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00");
  await expect(page.getByTestId("drum-kept")).toContainText("格子の先の打点を取ってあります");
  const without = await exportWav(page);
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 15_000 });
  expect(wavWindowPeak(without, 7.875, 7.975)).toBeLessThan(300);
  expect(wavWindowPeak(without, 6, 6.1)).toBeGreaterThan(3000);

  /* 3/4 に戻して小節数を 6 に戻すと出てくる。そこから 4/4 に戻せば、元の 4 小節・元の打点
     （1 小節の繰り返し）で、最後の打点（63 ステップ目 = 7.875 秒）も鳴る。 */
  await setTimeSig(page, 3, 4);
  await expect(kickRow(page)).toHaveCount(60);
  await setRange(page, "[data-testid=drum-bars]", 6);
  await expect(kickRow(page)).toHaveCount(72);
  await expect.poll(() => kicksOn(page)).toEqual(all);
  await setTimeSig(page, 4, 4);
  await expect(kickRow(page)).toHaveCount(16);
  await expect.poll(() => kicksOn(page)).toEqual([0, 15]);
  await expect(page.getByTestId("drum-bars")).toHaveValue("4");
  const file = await exportWav(page);
  expect(wavWindowPeak(file, 7.875, 7.975)).toBeGreaterThan(3000);
});

test("減らして取ってあるドラムの打点は、拍子を行き来しても出てこず、パターンも伸びていかない", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  /* 4/4 の 4 小節の四つ打ち（キックは 4 ステップごと）。 */
  await setRange(page, "[data-testid=drum-bars]", 4);
  await setTimeSig(page, 3, 4);
  await expect(kickRow(page)).toHaveCount(72);
  /* 3 小節に減らす（36 ステップ = 4.50 秒）。残った 3 小節はどれも同じ中身（4 分ごとのキック）
     なので、1 小節 12 列の繰り返しに戻る。 */
  await setRange(page, "[data-testid=drum-bars]", 3);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.50");
  await expect(kickRow(page)).toHaveCount(12);
  await expect.poll(() => kicksOn(page)).toEqual([0, 4, 8]);
  const heard = [0, 4, 8, 12, 16, 20, 24, 28, 32];

  /* 4/4 に戻すと 3 小節（6.00 秒）。伸びた 36〜47 ステップ目は空で、キック 36 / 40 / 44 は出ない。 */
  await setTimeSig(page, 4, 4);
  await expect(kickRow(page)).toHaveCount(48);
  await expect.poll(() => kicksOn(page)).toEqual(heard);
  await expect(page.locator(".clock i")).toHaveText("/ 00:06.00");
  const file = await exportWav(page);
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 15_000 });
  expect(wavWindowPeak(file, 4, 4.1)).toBeGreaterThan(3000);
  expect(wavWindowPeak(file, 4.45, 6)).toBeLessThan(300);

  /* 何度行き来しても 3 小節のまま（伸びていかない）。 */
  for (let i = 0; i < 2; i++) {
    // oxlint-disable-next-line no-await-in-loop
    await setTimeSig(page, 3, 4);
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.getByTestId("drum-bars")).toHaveValue("3");
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.locator(".clock i")).toHaveText("/ 00:04.50");
    // oxlint-disable-next-line no-await-in-loop
    await setTimeSig(page, 4, 4);
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.getByTestId("drum-bars")).toHaveValue("3");
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.locator(".clock i")).toHaveText("/ 00:06.00");
  }
  await expect.poll(() => kicksOn(page)).toEqual(heard);
});

test("伸びた格子をクリアしてから 4/4 に戻すと、元の小節数に戻る", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await onlyKickAt(page, 0, 3);
  await setTimeSig(page, 3, 4);
  await expect(kickRow(page)).toHaveCount(36);
  await page.getByTestId("drum-preset-empty").click();
  await expect(kickRow(page)).toHaveCount(12);
  await expect(page.getByTestId("drum-bars")).toHaveValue("3");
  await setTimeSig(page, 4, 4);
  await expect(kickRow(page)).toHaveCount(16);
  await expect(page.getByTestId("drum-bars")).toHaveValue("2");
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
});

test("拍子を変えても、読み込んだ音声のクリップは動かず、書き出しも変わらない", async ({ page }) => {
  await load(page, [makeTone("sig-audio.wav", 440, 2)]);
  const before = await exportWav(page);
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 15_000 });
  await setTimeSig(page, 7, 8);
  await waitSavedSig(page, 7, 8);
  const t = (await savedProject(page))?.tracks[0];
  expect(t?.offset).toBe(0);
  expect((t?.trimEnd ?? 0) - (t?.trimStart ?? 0)).toBeCloseTo(2, 6);
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");
  const after = await exportWav(page);
  for (const at of [0, 0.5, 1, 1.5]) expect(wavWindowPeak(after, at, at + 0.2)).toBe(wavWindowPeak(before, at, at + 0.2));
});

test("打ち込みの格子も拍子に従い、拍子を変えてもノートの位置は変わらない", async ({ page }) => {
  await setTimeSig(page, 3, 4);
  await menu(page, "追加", "打ち込みを追加");
  await expect(page.getByTestId("rollpanel")).toBeVisible();
  const row = page.locator('[data-testid^="roll-60-"]');
  await expect(row).toHaveCount(12);
  /* 120BPM・3/4 の 1 小節 = 1.50 秒。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:01.50");
  await page.getByTestId("roll-60-10").click();
  await expect(page.getByTestId("roll-60-10")).toHaveAttribute("aria-pressed", "true");

  /* 5/4（20 列）にしても、ノートは 11 列目（1.25 秒）のまま。 */
  await setTimeSig(page, 5, 4);
  await expect(row).toHaveCount(20);
  await expect(page.getByTestId("roll-60-10")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.50");
  const file = await exportWav(page);
  expect(wavWindowPeak(file, 1.26, 1.4)).toBeGreaterThan(1000);
  expect(wavWindowPeak(file, 0, 1.2)).toBeLessThan(50);

  /* 2/4（1 小節 8 列）では、元の 12 ステップが入る 2 小節（16 列）になる。途中の 5/4 で
     伸びた分は積み重ならない。小節の頭は 0 と 8。 */
  await setTimeSig(page, 2, 4);
  await expect(row).toHaveCount(16);
  await expect(page.getByTestId("roll-60-10")).toHaveAttribute("aria-pressed", "true");
  expect(await row.evaluateAll((els) => els.flatMap((el, i) => (el.classList.contains("bar") ? [i] : [])))).toEqual([0, 8]);
  /* 3/4 に戻すと元の 1 小節。 */
  await setTimeSig(page, 3, 4);
  await expect(row).toHaveCount(12);
  await expect(page.locator(".clock i")).toHaveText("/ 00:01.50");
});

test("右端をはみ出す長さの音は、拍子を変えて格子が伸びても長く鳴らない", async ({ page }) => {
  await menu(page, "追加", "打ち込みを追加");
  /* 16 列の 15 列目に長さ 8。鳴るのは右端までの 2 ステップ（1.75〜2.0 秒）。 */
  await page.getByTestId("roll-len-8").click();
  await page.getByTestId("roll-60-14").click();
  await expect(page.getByTestId("roll-60-14")).toHaveAttribute("aria-pressed", "true");
  await setTimeSig(page, 3, 4);
  const row = page.locator('[data-testid^="roll-60-"]');
  await expect(row).toHaveCount(24);
  await expect(page.locator(".clock i")).toHaveText("/ 00:03.00");
  /* 続きのセルも、伸びた分（16 列目以降）には出ない。 */
  expect(await row.evaluateAll((els) => els.flatMap((el, i) => (el.classList.contains("held") ? [i] : [])))).toEqual([15]);
  const file = await exportWav(page);
  expect(wavWindowPeak(file, 1.8, 1.95)).toBeGreaterThan(1000);
  /* 音は 2.0 秒で止まり（余韻が消えた後は無音）、伸びた小節へ鳴り続けない。 */
  expect(wavWindowPeak(file, 2.5, 3)).toBeLessThan(50);
  /* 4/4 に戻すと元の 1 小節。 */
  await setTimeSig(page, 4, 4);
  await expect(row).toHaveCount(16);
});

/* ── 組み直しを待っている間の操作（レンダーを遅らせて作る） ───────────────── */

test("拍子を変えた直後（組み直しの前）に保存されたものを読み戻しても、クリップは伸びた格子の全長ある", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await onlyKickAt(page, 0, 3);
  await expect.poll(async () => (await savedProject(page))?.tracks[0]?.trimEnd, { timeout: 15_000 }).toBeCloseTo(4, 2);

  /* 組み直しを止めておく。画面の格子は 4/4 のまま、拍子だけ 3/4 になる。全長は、組み直しが
     載った後の長さ（4.50 秒）を先に出す（ループ区間の切り詰めや保存と食い違わせない）。 */
  await stallRenders(page, 8000);
  await setTimeSig(page, 3, 4);
  await waitSavedSig(page, 3, 4);
  await expect(kickRow(page)).toHaveCount(16);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.50");
  /* 途中の保存も、載った後のトリムで書かれている。 */
  expect((await savedProject(page))?.tracks[0].trimEnd).toBeCloseTo(4.5, 3);

  /* 組み直しが載る前に閉じる。読み戻すと格子は 3 小節（36 列）で、クリップも 4.50 秒。 */
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });
  await expect(sig(page)).toHaveText("3/4");
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.50");
  await page.getByRole("button", { name: /のドラム$/ }).click();
  await expect(kickRow(page)).toHaveCount(36);
  await expect.poll(() => kicksOn(page)).toEqual([0, 3, 16, 19]);
});

test("組み直しを待っている間に押した列は、見えていた格子（1 小節の繰り返し）のとおりに全小節へ効く", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  await expect.poll(() => kicksOn(page)).toEqual([0, 4, 8, 12]);

  await stallRenders(page, 1500);
  await setTimeSig(page, 3, 4);
  /* まだ 4/4 の 16 列が出ている。14 列目を押す＝両方の小節の 14 列目（13 と 29 ステップ目）。 */
  await expect(kickRow(page)).toHaveCount(16);
  await page.getByTestId("drum-kick-13").click();
  await stallRenders(page, 0);

  await expect(kickRow(page)).toHaveCount(36, { timeout: 15_000 });
  await expect.poll(() => kicksOn(page), { timeout: 15_000 }).toEqual([0, 4, 8, 12, 13, 16, 20, 24, 28, 29]);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.50");
  /* 4/4 に戻すと、4/4 で 14 列目を押したのと同じ 1 小節の繰り返し。 */
  await setTimeSig(page, 4, 4);
  await expect(kickRow(page)).toHaveCount(16);
  await expect.poll(() => kicksOn(page)).toEqual([0, 4, 8, 12, 13]);
});

/* #251 で期待値を変えた: 拍子の変更も履歴に載るので、Ctrl+Z は拍子 → 削除の順に戻し、
   戻したドラムは消したときの 4/4 のまま。その後で拍子を変えれば、戻したドラムも組み直す。 */
test("消したドラムを、拍子を変えたあとで元に戻すと、拍子ごと消す前に戻り、その後の拍子に付いてくる", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await onlyKickAt(page, 0, 3);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  await page.getByRole("button", { name: "ドラム 1 を削除", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await setTimeSig(page, 3, 4);
  await page.keyboard.press("Control+z");
  await expect(sig(page)).toHaveText("4/4");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  await setTimeSig(page, 3, 4);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.50", { timeout: 10_000 });
  await page.getByRole("button", { name: /のドラム$/ }).click();
  await expect(kickRow(page)).toHaveCount(36);
  await expect.poll(() => kicksOn(page)).toEqual([0, 3, 16, 19]);
});

test("テンポと拍子を続けて変えても、最後のテンポ・拍子の長さと格子に落ち着く", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await onlyKickAt(page, 0, 3);
  await menu(page, "追加", "打ち込みを追加");
  await page.getByTestId("roll-60-10").click();
  await expect(page.getByTestId("roll-60-10")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");

  /* レンダーを遅らせて、テンポ → 拍子 → テンポ と、前の作り直しが載る前に続けて変える。 */
  await stallRenders(page, 600);
  await setTempo(page, 60);
  await setTimeSig(page, 3, 4);
  await setTempo(page, 90);
  await stallRenders(page, 0);

  /* 90BPM の 16 分は 1/6 秒。ドラムは 3 小節（36 ステップ）= 6 秒、打ち込みは 2 小節（24 ステップ）= 4 秒。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:06.00", { timeout: 20_000 });
  await expect
    .poll(async () => (await savedProject(page))?.tracks.map((t) => Math.round((t.trimEnd - t.trimStart) * 1000) / 1000), { timeout: 20_000 })
    .toEqual([6, 4]);
  /* ドラムの格子は開いたまま（打ち込みを足しても閉じない）。 */
  await expect(kickRow(page)).toHaveCount(36);
  await expect.poll(() => kicksOn(page)).toEqual([0, 3, 16, 19]);
  /* 打点は 90BPM の同じステップ（16 ステップ目 = 2.667 秒）で鳴る。 */
  const file = await exportWav(page);
  expect(wavWindowPeak(file, 16 / 6, 16 / 6 + 0.1)).toBeGreaterThan(3000);
  /* キック（0 秒・0.5 秒）の後、打ち込みの音（10 ステップ目 = 1.667 秒）までは静か。 */
  expect(wavWindowPeak(file, 0.9, 1.6)).toBeLessThan(300);

  /* 読み戻しても同じ長さ。 */
  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("保存しました", { timeout: 15_000 });
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 15_000 });
  await expect(page.locator(".clock i")).toHaveText("/ 00:06.00");
});

test("打ち込みの小節数を減らしても音は消えず、戻せる", async ({ page }) => {
  await menu(page, "追加", "打ち込みを追加");
  await setRange(page, "[data-testid=roll-bars]", 2);
  const row = page.locator('[data-testid^="roll-60-"]');
  await expect(row).toHaveCount(32);
  await page.getByTestId("roll-60-20").click();
  await expect(page.getByTestId("roll-60-20")).toHaveAttribute("aria-pressed", "true");
  await setRange(page, "[data-testid=roll-bars]", 1);
  await expect(row).toHaveCount(16);
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");
  await expect(page.getByTestId("roll-kept")).toContainText("この先 1 小節ぶんの音を取ってあります");
  await setRange(page, "[data-testid=roll-bars]", 2);
  await expect(page.getByTestId("roll-kept")).toHaveCount(0);
  await expect(row).toHaveCount(32);
  await expect(page.getByTestId("roll-60-20")).toHaveAttribute("aria-pressed", "true");
  /* クリアは取ってある分も捨てる。 */
  await setRange(page, "[data-testid=roll-bars]", 1);
  await page.getByTestId("roll-clear").click();
  await setRange(page, "[data-testid=roll-bars]", 2);
  await expect(row).toHaveCount(32);
  await expect(page.getByTestId("roll-60-20")).toHaveAttribute("aria-pressed", "false");
});

test("減らして取ってある打ち込みの音は、拍子を行き来しても鳴らず、ロールも伸びていかない", async ({ page }) => {
  await menu(page, "追加", "打ち込みを追加");
  await setRange(page, "[data-testid=roll-bars]", 4);
  const row = page.locator('[data-testid^="roll-60-"]');
  await expect(row).toHaveCount(64);
  /* 0・33・40 ステップ目に音。 */
  for (const step of [0, 33, 40]) {
    // oxlint-disable-next-line no-await-in-loop
    await page.getByTestId(`roll-60-${step}`).evaluate((b) => (b as HTMLElement).click());
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.getByTestId(`roll-60-${step}`)).toHaveAttribute("aria-pressed", "true");
  }
  /* 2 小節に減らす（4.00 秒）。33・40 は格子の外。 */
  await setRange(page, "[data-testid=roll-bars]", 2);
  await expect(row).toHaveCount(32);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");

  /* 3/4 では 3 小節（4.50 秒・36 列）。33 列目は格子の中に入るが、取り置きなので出ないし鳴らない。 */
  await setTimeSig(page, 3, 4);
  await expect(row).toHaveCount(36);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.50");
  await expect(page.getByTestId("roll-60-33")).toHaveAttribute("aria-pressed", "false");
  const file = await exportWav(page);
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 15_000 });
  expect(wavWindowPeak(file, 0.02, 0.2)).toBeGreaterThan(1000);
  expect(wavWindowPeak(file, 1, 4.5)).toBeLessThan(50);

  /* 4/4 に戻すと元の 2 小節（3 小節に伸びない）。行き来しても同じ。 */
  await setTimeSig(page, 4, 4);
  await expect(row).toHaveCount(32);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  await setTimeSig(page, 3, 4);
  await setTimeSig(page, 4, 4);
  await expect(row).toHaveCount(32);
  await expect(page.getByTestId("roll-bars")).toHaveValue("2");
  /* 小節数を戻したときだけ出てくる。 */
  await setRange(page, "[data-testid=roll-bars]", 4);
  await expect(row).toHaveCount(64);
  await expect(page.getByTestId("roll-60-33")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("roll-60-40")).toHaveAttribute("aria-pressed", "true");
});

/* ── ループ区間・録音 ──────────────────────────────────────────────────── */

test("伸びた小節に引いたループ区間は、4/4 に戻すと消え、3/4 に戻すとまた出る。再生中でも止まらない", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await page.getByRole("button", { name: "ドラムを閉じる" }).click();
  await setTimeSig(page, 3, 4);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.50");

  /* 4.0〜4.5 秒（3/4 で伸びた分）にループ区間を引く。70px/s・格子は拍（0.5 秒）。 */
  const r = (await page.getByTestId("ruler").boundingBox())!;
  const y = r.y + r.height / 2;
  await page.mouse.move(r.x + 281, y);
  await page.mouse.down();
  await page.mouse.move(r.x + 314, y, { steps: 6 });
  await page.mouse.up();
  const loop = async () => (await savedProject(page))?.loop ?? null;
  await expect.poll(loop, { timeout: 15_000 }).toEqual({ start: 4, end: 4.5 });
  await expect(page.getByRole("button", { name: "ループ", exact: true })).toHaveAttribute("aria-pressed", "true");

  /* 区間の中を繰り返し鳴らしている間に 4/4 へ戻す。全長は 4.00 秒になり、区間は全長の
     外に出る。折り返しが止まらなくなったり例外が出たりしない（ページのエラーは fixture が見る）。 */
  /* 区間のすぐ手前（3.86 秒）から鳴らし、区間に入って折り返すのを待つ。帯の上は押さない
     （× に当たると区間を解除してしまう）。 */
  await page.getByTestId("ruler").click({ position: { x: 270, y: 6 } });
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  await page.waitForTimeout(900);
  expect(await pos(page).textContent()).toMatch(/^00:04\.[0-4]\d$/);
  await expect(page.getByTestId("loop-band")).toBeVisible();
  await setTimeSig(page, 4, 4);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  await expect(page.getByTestId("loop-band")).toBeHidden();
  await expect.poll(loop, { timeout: 15_000 }).toBeNull();
  /* 区間が無くなったので全体ループとして鳴り続け、位置は全長の中にある。 */
  await page.waitForTimeout(600);
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  const at = await pos(page).textContent();
  expect(at).toMatch(/^00:0[0-3]\.\d\d$/);

  /* 3/4 に戻すと、同じ区間がまた出る。 */
  await setTimeSig(page, 3, 4);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.50");
  await expect(page.getByTestId("loop-band")).toBeVisible();
  await expect.poll(loop, { timeout: 15_000 }).toEqual({ start: 4, end: 4.5 });
  await page.getByRole("button", { name: "一時停止", exact: true }).click();

  /* 自分で解除した区間は、拍子を行き来しても戻らない。 */
  await page.getByTestId("loop-clear").click();
  await setTimeSig(page, 4, 4);
  await setTimeSig(page, 3, 4);
  await expect(page.getByTestId("loop-band")).toBeHidden();
});

test("録音中は拍子のボタンも押せない（テンポと同じ）", async ({ page }) => {
  await load(page, [makeTone("sig-rec.wav", 440, 8)]);
  await expect(sig(page)).toBeEnabled();
  /* 箱を開いたまま録り始めると、箱は閉じる。 */
  await sig(page).click();
  await expect(pop(page)).toBeVisible();
  await page.getByRole("button", { name: "マイクから録音", exact: true }).evaluate((b) => (b as HTMLElement).click());
  await expect(page.getByTestId("log")).toContainText("録音中");
  await expect(sig(page)).toBeDisabled();
  await expect(sig(page)).toHaveAttribute("title", /録音中は拍子を変えられません/);
  await expect(pop(page)).toHaveCount(0);
  await expect(sig(page)).toHaveText("4/4");

  /* 実時間でしか録れないので、内容が入るぶんだけ待ってから止める（短すぎるとテイクが載らない）。 */
  await page.waitForTimeout(900);
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 15_000 });
  await expect(sig(page)).toBeEnabled();
  await setTimeSig(page, 3, 4);
});

/* ── 保存 ─────────────────────────────────────────────────────────────── */

test("拍子はリロード後も残り、ドラムの格子もその拍子で戻る。新規プロジェクトで 4/4 に戻る", async ({ page }) => {
  await setTimeSig(page, 3, 4);
  await menu(page, "追加", "ドラムを追加");
  await onlyKickAt(page, 0, 11);
  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("保存しました", { timeout: 15_000 });
  expect((await savedProject(page))?.timeSig).toEqual({ num: 3, den: 4 });

  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });
  await expect(sig(page)).toHaveText("3/4");
  await expect(page.locator(".clock i")).toHaveText("/ 00:03.00");
  await page.getByRole("button", { name: /のドラム$/ }).click();
  await expect(kickRow(page)).toHaveCount(12);
  await expect.poll(() => kicksOn(page)).toEqual([0, 11]);

  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await expect(sig(page)).toHaveText("4/4");
});

test("プロジェクトファイル（.prism）に書き出して読み込んでも、拍子と伸びた格子が戻る", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await onlyKickAt(page, 0, 3);
  await setTimeSig(page, 3, 4);
  await expect(kickRow(page)).toHaveCount(36);
  await setTimeSig(page, 6, 8);
  await expect(sig(page)).toHaveText("6/8");

  const download = page.waitForEvent("download");
  await menu(page, "プロジェクト", "ファイルに書き出す（.prism）");
  const tmp = await (await download).path();
  if (!tmp) throw new Error("download path unavailable");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを書き出しました");
  const prism = putCopy("timesig.prism", tmp);

  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await expect(sig(page)).toHaveText("4/4");

  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(sig(page)).toHaveText("6/8");
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.50");
  await page.getByRole("button", { name: /のドラム$/ }).click();
  await expect(kickRow(page)).toHaveCount(36);
  await expect.poll(() => kicksOn(page)).toEqual([0, 3, 16, 19]);
  /* 6/8 の区切り（6 ステップごと）。 */
  expect((await beatStarts(page)).slice(0, 4)).toEqual([0, 6, 12, 18]);
});

/* ── スナップ ─────────────────────────────────────────────────────────── */

test("スナップの格子は 3/4 の小節線に、ルーラーの線とぴったり同じ秒で合う", async ({ page }) => {
  /* 93BPM・30px/s: 3/4 の 1 小節は 12 ステップ = 1.935…秒 = 58px で、格子は小節おき。
     12 ステップは 2 の累乗でないので、掛け算の順序を間違えると 1ulp ずれる。 */
  await load(page, [makeTone("sig-snap.wav", 440, 0.7)]);
  await setTempo(page, 93);
  await setTimeSig(page, 3, 4);
  await setRange(page, "#zoom", 30);
  const m = meterOf(93, { num: 3, den: 4 });
  const bar2 = secAt(m, 2);
  const bar3 = secAt(m, 3);
  expect(bar2).toBeCloseTo(1.9355, 4);

  const drag = async (dx: number) => {
    const clip = page.getByTestId("clip").first();
    const b = await clip.boundingBox();
    if (!b) throw new Error("clip not found");
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 6 });
    await page.mouse.up();
  };
  const offset = async () => (await savedProject(page))?.tracks[0]?.offset ?? null;

  /* +55px（1.833 秒）。2 小節目の頭（58.06px）まで 3px なので吸着する。4/4 の格子なら
     小節線は 2.58 秒（77px）で届かない。 */
  await drag(55);
  await expect.poll(offset).toBe(bar2);
  /* さらに +55px。3 小節目の頭（116.1px）まで 3px。 */
  await drag(55);
  await expect.poll(offset).toBe(bar3);
});
