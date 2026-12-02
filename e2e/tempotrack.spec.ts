import { formatBars, meterOf } from "../src/lib/bars";
import type { TempoMap } from "../src/lib/tempomap";
import { makeMidi, putCopy } from "./fixture";
import {
  expect,
  load,
  makeTone,
  menu,
  openMenu,
  savedProject,
  stallRenders,
  test,
  wavWindowPeak,
  type Page,
} from "./helpers";

/**
 * #216: テンポトラック。曲の途中でテンポを変える点を、ルーラーの下のレーンで足す・
 * 動かす・消す。段差だけ（カーブ無し）、拍子は曲全体で 1 つ。
 *
 * 確かめる例はどれも Issue の確認方法と同じ「120BPM → 5 小節目（8 秒）から 60BPM」か、
 * それを 2 小節目に寄せたもの。
 */

const PPS = 70;
const lane = (page: Page) => page.getByTestId("tempo-lane");
const point = (page: Page, i: number) => page.getByTestId("tempo-point").nth(i);
const bpm = (page: Page) => page.getByTestId("bpm");
const savedMap = (page: Page) => async () => (await savedProject(page))?.tempoMap ?? null;
const offset = (page: Page, nth: number) => async () => (await savedProject(page))?.tracks[nth]?.offset ?? null;

/** プロジェクトメニューの「テンポのレーン」を押す。 */
async function toggleLane(page: Page, open: boolean) {
  const list = await openMenu(page, "プロジェクト");
  const item = list.getByTestId("tempolane");
  await expect(item).toHaveAttribute("aria-checked", String(!open));
  await item.click();
  if (open) await expect(lane(page)).toBeVisible();
  else await expect(lane(page)).toHaveCount(0);
}
const openLane = (page: Page) => toggleLane(page, true);

/** レーンの `sec` 秒の所をダブルクリックして点を足す（拍に吸着する）。 */
async function addPointAt(page: Page, sec: number) {
  const n = await page.getByTestId("tempo-point").count();
  const b = await lane(page).boundingBox();
  if (!b) throw new Error("lane not found");
  await page.mouse.dblclick(b.x + sec * PPS, b.y + b.height / 2);
  await expect(page.getByTestId("tempo-point")).toHaveCount(n + 1);
}

/** 点にフォーカスして、↑↓ でテンポを `to` にする（Shift で 10 ずつ）。 */
async function pointTo(page: Page, i: number, from: number, to: number) {
  await point(page, i).focus();
  let d = to - from;
  while (Math.abs(d) >= 10) {
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press(d > 0 ? "Shift+ArrowUp" : "Shift+ArrowDown");
    d -= Math.sign(d) * 10;
  }
  while (d !== 0) {
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press(d > 0 ? "ArrowUp" : "ArrowDown");
    d -= Math.sign(d);
  }
  await expect(point(page, i)).toHaveAccessibleName(new RegExp(`: ${to} BPM$`));
}

/** n 本目のクリップの真ん中を掴んで dx px 動かす（tempo.spec と同じ）。 */
async function moveClip(page: Page, nth: number, dx: number) {
  const b = await page.getByTestId("clip").nth(nth).boundingBox();
  if (!b) throw new Error("clip not found");
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 8 });
  await page.mouse.up();
}

async function exportWavFile(page: Page): Promise<string> {
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 30_000 });
  const p = await (await download).path();
  if (!p) throw new Error("download path unavailable");
  return p;
}

const MEDLEY: TempoMap = [
  { beat: 0, bpm: 120 },
  { beat: 16, bpm: 60 },
];

/* ── レーン ─────────────────────────────────────────────────────────── */

test("レーンは普段たたんであり、プロジェクトメニューで開け閉めできる。開くと左の見出しも同じ高さだけ伸びる", async ({ page }) => {
  await load(page, [makeTone("tt-lane.wav", 440, 4)]);
  await expect(lane(page)).toHaveCount(0);
  const clipTop = (await page.getByTestId("clip").boundingBox())?.y ?? 0;
  const headTop = (await page.getByTestId("track-head").boundingBox())?.y ?? 0;

  await openLane(page);
  /* 点は曲の頭の 1 つだけ。今のテンポ。 */
  await expect(page.getByTestId("tempo-point")).toHaveCount(1);
  await expect(point(page, 0)).toHaveAccessibleName("テンポの点 曲の頭: 120 BPM");
  /* レーンの行とヘッダの行がそろったまま、同じだけ下がる。 */
  const clipTop2 = (await page.getByTestId("clip").boundingBox())?.y ?? 0;
  const headTop2 = (await page.getByTestId("track-head").boundingBox())?.y ?? 0;
  expect(clipTop2 - clipTop).toBeCloseTo(48, 0);
  expect(headTop2 - headTop).toBeCloseTo(clipTop2 - clipTop, 0);

  /* 端末の設定なのでリロードしても開いたまま。閉じれば元の位置。 */
  await page.reload();
  await expect(lane(page)).toBeVisible();
  await toggleLane(page, false);
});

test("点を足すと、その小節から先の小節線の間隔だけが変わる", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { bars: number[] };
    w.bars = [];
    const moveTo = CanvasRenderingContext2D.prototype.moveTo;
    CanvasRenderingContext2D.prototype.moveTo = function (x, y) {
      /* 小節線は上まで伸びる（上端 4px）。 */
      if (this.canvas.closest?.(".ruler") && y < 10) w.bars.push(x);
      return moveTo.call(this, x, y);
    };
  });
  await page.reload();
  await load(page, [makeTone("tt-bars.wav", 440, 20)]);
  await page.getByTestId("clock-pos").click();
  await expect(page.getByTestId("clock-pos")).toHaveText("1.1.1");
  const barsAt = async () => {
    const xs = await page.evaluate(() => (window as unknown as { bars: number[] }).bars);
    // oxlint-disable-next-line no-array-sort
    return [...new Set(xs)].sort((a, b) => a - b).slice(0, 8);
  };
  await expect.poll(async () => (await barsAt()).length).toBe(8);
  /* 120BPM: 2 秒（140px）おき。 */
  expect(await barsAt()).toEqual([0, 140, 280, 420, 560, 700, 840, 980].map((x) => x + 0.5));

  await openLane(page);
  await addPointAt(page, 8);
  /* 足しただけではテンポは変わらない（その位置の今のテンポ）。5 小節目の頭（16 拍目）に吸着する。 */
  await expect(point(page, 1)).toHaveAccessibleName("テンポの点 5.1.1: 120 BPM");
  await expect.poll(savedMap(page), { timeout: 15_000 }).toEqual([
    { beat: 0, bpm: 120 },
    { beat: 16, bpm: 120 },
  ]);

  await pointTo(page, 1, 120, 60);
  await expect.poll(savedMap(page), { timeout: 15_000 }).toEqual(MEDLEY);
  /* ↓ を押すたびに描き直されて途中のテンポの線も混ざるので、読み直して 1 回だけ描かせる。 */
  await page.reload();
  await expect(page.getByTestId("clock-pos")).toHaveText("1.1.1");
  /* 4 小節目までは 2 秒おきのまま、5 小節目（8 秒）から 4 秒（280px）おき。 */
  await expect.poll(barsAt).toEqual([0, 140, 280, 420, 560, 840, 1120, 1400].map((x) => x + 0.5));

  /* 時計の小節表示も区間ごとに数える。12 秒は 6 小節目の頭。 */
  const r = await page.getByTestId("ruler").boundingBox();
  if (!r) throw new Error("ruler not found");
  await page.mouse.click(r.x + 12 * PPS, r.y + r.height / 2);
  await expect(page.getByTestId("clock-pos")).toHaveText("6.1.1");
});

test("点はキーボードで操作できる。Delete は点を消し、選んでいるトラックは消さない", async ({ page }) => {
  await load(page, [makeTone("tt-keys.wav", 440, 12)]);
  await openLane(page);
  await addPointAt(page, 8);
  /* トラックを選んでおく（Delete がトラックへ行けば消える）。 */
  await page.getByTestId("clip").click();
  await expect(page.getByTestId("track-head").first()).toHaveClass(/selected/);

  await pointTo(page, 1, 120, 100);
  await page.keyboard.press("ArrowRight");
  await expect(point(page, 1)).toHaveAccessibleName("テンポの点 5.2.1: 100 BPM");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(point(page, 1)).toHaveAccessibleName("テンポの点 4.4.1: 100 BPM");
  await expect.poll(savedMap(page), { timeout: 15_000 }).toEqual([
    { beat: 0, bpm: 120 },
    { beat: 15, bpm: 100 },
  ]);

  await page.keyboard.press("Delete");
  await expect(page.getByTestId("tempo-point")).toHaveCount(1);
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  /* フォーカスは手前の点（曲の頭）へ。曲の頭の点は消えず、位置も動かない。 */
  await expect(point(page, 0)).toBeFocused();
  await page.keyboard.press("Backspace");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("tempo-point")).toHaveCount(1);
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  /* 曲の頭の点の ↑ は、プロジェクトのテンポ（LCD）と同じもの。 */
  await page.keyboard.press("ArrowUp");
  await expect(bpm(page)).toHaveValue("121");
  /* 点が 1 つに戻った保存は、今までと同じ形（tempoMap を書かない）。 */
  await expect.poll(async () => (await savedProject(page))?.bpm, { timeout: 15_000 }).toBe(121);
  const meta = await savedProject(page);
  expect(meta && "tempoMap" in meta).toBe(false);

  /* Space は点の上でも再生（全体のキー操作のまま）。 */
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  await page.keyboard.press("Space");
});

test("点にフォーカスがあっても、Alt+↑↓ はテンポではなくトラックの並べ替え（#254）になる", async ({ page }) => {
  await load(page, [makeTone("tt-alt-a.wav", 440, 4), makeTone("tt-alt-b.wav", 330, 4)]);
  await openLane(page);
  /* 下のトラックを選び、曲の頭の点にフォーカスを移す。 */
  await page.getByTestId("clip").nth(1).click();
  await expect(page.getByTestId("track-head").nth(1)).toHaveClass(/selected/);
  await point(page, 0).focus();
  await page.keyboard.press("Alt+ArrowUp");
  /* テンポは変わらず、選んでいたトラックが上へ動く。 */
  await expect(bpm(page)).toHaveValue("120");
  await expect(page.getByTestId("track-head").first()).toContainText("tt-alt-b");
  /* 修飾キーなしの ↑ は今までどおり点のもの。 */
  await page.keyboard.press("ArrowUp");
  await expect(bpm(page)).toHaveValue("121");
  await expect(page.getByTestId("track-head").first()).toContainText("tt-alt-b");
});

test("点にフォーカスがあるときの Ctrl+Backspace / Ctrl+Delete は点を消し、選択中のトラックは消さない", async ({ page }) => {
  await load(page, [makeTone("tt-mod-del.wav", 440, 12)]);
  await openLane(page);
  await addPointAt(page, 4);
  await addPointAt(page, 8);
  await page.getByTestId("clip").click();
  await expect(page.getByTestId("track-head").first()).toHaveClass(/selected/);
  await point(page, 2).focus();
  await page.keyboard.press("Control+Backspace");
  await expect(page.getByTestId("tempo-point")).toHaveCount(2);
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await page.keyboard.press("Control+Delete");
  await expect(page.getByTestId("tempo-point")).toHaveCount(1);
  await expect(page.getByTestId("track-head")).toHaveCount(1);
});

test("点を左右にドラッグすると拍に吸着して動き、上下でテンポが変わる（離したときに確定）", async ({ page }) => {
  await load(page, [makeTone("tt-drag.wav", 440, 12)]);
  await openLane(page);
  await addPointAt(page, 8);
  const b = await point(page, 1).boundingBox();
  if (!b) throw new Error("point not found");
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  /* 右へ 1 秒（70px）＝ 2 拍。 */
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 72, y, { steps: 6 });
  /* 離すまでは Engine は変わらない。 */
  await expect(point(page, 1)).toHaveAccessibleName("テンポの点 5.1.1: 120 BPM");
  await page.mouse.up();
  await expect(point(page, 1)).toHaveAccessibleName("テンポの点 5.3.1: 120 BPM");

  /* 上へ 40px ＝ +20BPM。 */
  const c = await point(page, 1).boundingBox();
  if (!c) throw new Error("point not found");
  await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
  await page.mouse.down();
  await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2 - 40, { steps: 6 });
  await page.mouse.up();
  await expect(point(page, 1)).toHaveAccessibleName("テンポの点 5.3.1: 140 BPM");
  await expect.poll(savedMap(page), { timeout: 15_000 }).toEqual([
    { beat: 0, bpm: 120 },
    { beat: 18, bpm: 140 },
  ]);
});

test("隣とテンポが大きく違う点を左右にドラッグしても、点はカーソルの位置に付いてくる", async ({ page }) => {
  await load(page, [makeTone("tt-drag2.wav", 440, 12)]);
  await openLane(page);
  await addPointAt(page, 8);
  /* 掴む点は 40BPM、手前の区間は 120BPM。 */
  await pointTo(page, 1, 120, 40);
  const b = await point(page, 1).boundingBox();
  if (!b) throw new Error("point not found");
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  /* 右へ 1 秒（70px）。点が動ける所は手前の区間（120BPM）が続くので 2 拍先。 */
  await page.mouse.move(x + 70, y, { steps: 6 });
  /* 描いている点もカーソルの下にある。 */
  const during = await point(page, 1).boundingBox();
  expect((during?.x ?? 0) + (during?.width ?? 0) / 2).toBeCloseTo(x + 70, 0);
  await page.mouse.up();
  await expect(point(page, 1)).toHaveAccessibleName("テンポの点 5.3.1: 40 BPM");
  const after = await point(page, 1).boundingBox();
  expect((after?.x ?? 0) + (after?.width ?? 0) / 2).toBeCloseTo(x + 70, 0);
});

test("テンポの点の編集は Undo / Redo できる。点の値を戻すと、後ろのクリップの位置も戻る（#289）", async ({ page }) => {
  await load(page, [makeTone("tt-u-a.wav", 440, 1), makeTone("tt-u-b.wav", 330, 1)]);
  await moveClip(page, 1, 12 * PPS);
  await expect.poll(offset(page, 1), { timeout: 15_000 }).toBe(12);
  await openLane(page);
  await addPointAt(page, 8);
  await pointTo(page, 1, 120, 60);
  await expect.poll(offset(page, 1), { timeout: 15_000 }).toBe(16);

  /* 点のテンポの変更を戻しきると 120 に戻り、クリップも 12 秒へちょうど戻る。
     ↑↓ を押した回数ぶん積まれるので、点の値が 120 になるまで戻す。 */
  for (let i = 0; i < 10; i++) {
    // oxlint-disable-next-line no-await-in-loop
    if ((await point(page, 1).getAttribute("aria-label"))?.endsWith(": 120 BPM")) break;
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press("Control+z");
  }
  await expect(point(page, 1)).toHaveAccessibleName(/: 120 BPM$/);
  await expect.poll(offset(page, 1), { timeout: 15_000 }).toBe(12);
  /* もう 1 つ戻すと、点を足したことも戻る。 */
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("tempo-point")).toHaveCount(1);
  /* やり直すと点が戻り、続けてやり直すと値も戻ってクリップが 16 秒へ。 */
  await page.keyboard.press("Control+Shift+z");
  await expect(page.getByTestId("tempo-point")).toHaveCount(2);
  for (let i = 0; i < 10; i++) {
    // oxlint-disable-next-line no-await-in-loop
    if ((await point(page, 1).getAttribute("aria-label"))?.endsWith(": 60 BPM")) break;
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press("Control+Shift+z");
  }
  await expect(point(page, 1)).toHaveAccessibleName(/: 60 BPM$/);
  await expect.poll(offset(page, 1), { timeout: 15_000 }).toBe(16);
  await expect.poll(savedMap(page), { timeout: 15_000 }).toEqual([
    { beat: 0, bpm: 120 },
    { beat: 16, bpm: 60 },
  ]);
});

/* ── 位置・メトロノーム・パターン ───────────────────────────────────── */

test("変わり目より後ろのクリップは、点のテンポを変えても同じ小節の頭にある", async ({ page }) => {
  await load(page, [makeTone("tt-a.wav", 440, 1), makeTone("tt-b.wav", 330, 1)]);
  /* 2 本目を 12 秒（120BPM の 7 小節目の頭）へ。 */
  await moveClip(page, 1, 12 * PPS);
  await expect.poll(offset(page, 1), { timeout: 15_000 }).toBe(12);

  await openLane(page);
  await addPointAt(page, 8);
  await pointTo(page, 1, 120, 60);
  /* 5 小節目（8 秒）から 60BPM: 7 小節目の頭は 8 + 8 = 16 秒。手前の 1 本目は動かない。 */
  await expect.poll(offset(page, 1), { timeout: 15_000 }).toBe(16);
  expect(await offset(page, 0)()).toBe(0);
  expect(formatBars(16, meterOf(MEDLEY))).toBe("7.1.1");

  /* 戻すと元の 12 秒にちょうど戻る。 */
  await pointTo(page, 1, 60, 120);
  await expect.poll(offset(page, 1), { timeout: 15_000 }).toBe(12);
  /* 点を消しても（同じテンポなので）動かない。 */
  await point(page, 1).focus();
  await page.keyboard.press("Delete");
  await expect(page.getByTestId("tempo-point")).toHaveCount(1);
  await page.waitForTimeout(300);
  expect(await offset(page, 1)()).toBe(12);
});

test("メトロノームはテンポの変わり目で間隔を変える", async ({ page }) => {
  await page.addInitScript(() => {
    const clicks: { when: number; hz: number }[] = [];
    const plays: { when: number; offset: number }[] = [];
    const cancelled = new WeakSet<OscillatorNode>();
    const byNode = new Map<OscillatorNode, { when: number; hz: number }>();
    Object.assign(window, { metroClicks: clicks, metroPlays: plays, metroCancelled: cancelled, metroByNode: byNode });
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (when = 0) {
      if (this.context instanceof AudioContext) {
        const c = { when, hz: this.frequency.value, live: true };
        clicks.push(c);
        byNode.set(this, c);
      }
      return start.call(this, when);
    };
    const stop = OscillatorNode.prototype.stop;
    OscillatorNode.prototype.stop = function (...args) {
      const c = byNode.get(this) as { live: boolean } | undefined;
      if (c && args.length === 0) c.live = false;
      return stop.apply(this, args);
    };
    const play = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when = 0, off = 0, ...rest) {
      if (this.context instanceof AudioContext) plays.push({ when, offset: off });
      return play.call(this, when, off, ...rest);
    };
  });
  await page.reload();
  await load(page, [makeTone("tt-metro.wav", 440, 6)]);
  await openLane(page);
  /* 2 小節目の頭（2 秒・4 拍目）から 60BPM。 */
  await addPointAt(page, 2);
  await pointTo(page, 1, 120, 60);
  await expect.poll(savedMap(page), { timeout: 15_000 }).toEqual([
    { beat: 0, bpm: 120 },
    { beat: 4, bpm: 60 },
  ]);

  await page.getByTestId("metronome").click();
  await page.getByRole("button", { name: "再生", exact: true }).click();
  type Live = { when: number; hz: number; live: boolean };
  const live = () =>
    page.evaluate(() =>
      // oxlint-disable-next-line no-array-sort
      ((window as unknown as { metroClicks: Live[] }).metroClicks.filter((c) => c.live)).sort((a, b) => a.when - b.when),
    );
  await expect.poll(async () => (await live()).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(7);
  await page.getByRole("button", { name: "一時停止", exact: true }).click();
  const [p] = await page.evaluate(() => (window as unknown as { metroPlays: { when: number; offset: number }[] }).metroPlays);
  const clicks = (await live()).slice(0, 7);
  const pos = clicks.map((c) => p.offset + (c.when - p.when));
  /* 0.5 秒おきに 4 つ、2 秒（変わり目）から 1 秒おき。 */
  const want = [0, 0.5, 1, 1.5, 2, 3, 4];
  for (const [i, x] of pos.entries()) expect(x).toBeCloseTo(want[i], 6);
  /* 小節の頭（0 秒と 2 秒・6 秒）だけ高い。 */
  expect(clicks.map((c) => c.hz)).toEqual([1600, 1000, 1000, 1000, 1600, 1000, 1000]);
});

test("テンポの変わり目をまたぐドラムは、変わり目より後ろの打点が新しいテンポで鳴る（書き出した WAV）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  /* キックだけを 1 拍ごと（0 / 4 / 8 / 12 ステップ）。2 小節の繰り返し。 */
  await page.getByTestId("drum-preset-empty").click();
  for (const s of [0, 4, 8, 12]) {
    // oxlint-disable-next-line no-await-in-loop
    await page.getByTestId(`drum-kick-${s}`).click();
  }
  await expect(page.getByTestId("drum-kick-12")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");

  await openLane(page);
  /* 2 小節目の頭（2 秒）から 60BPM。パターンの後半（2 小節目）だけが遅くなる。 */
  await addPointAt(page, 2);
  await pointTo(page, 1, 120, 60);
  await expect(page.getByTestId("log")).toContainText("120→60BPM / 2小節", { timeout: 15_000 });
  /* 1 小節目 2 秒 ＋ 2 小節目 4 秒。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:06.00");
  await expect(page.getByTestId("drum-tempo")).toHaveText(/テンポトラックに従う/);

  const file = await exportWavFile(page);
  /* 前半は 0.5 秒おき、後半（2 秒から）は 1 秒おき。キックの減衰は 0.3 秒。 */
  for (const at of [0, 0.5, 1, 1.5, 2, 3, 4, 5]) {
    expect(wavWindowPeak(file, at, at + 0.06), `kick at ${at}`).toBeGreaterThan(3000);
  }
  for (const at of [2.5, 3.5, 4.5]) {
    expect(wavWindowPeak(file, at - 0.05, at + 0.1), `silence at ${at}`).toBeLessThan(300);
  }

  /* 変わり目より後ろ（8 秒）へ動かすと、全体が 60BPM で作り直される。 */
  await moveClip(page, 0, 8 * PPS);
  await expect(page.getByTestId("log")).toContainText(/— 60BPM \/ 2小節/, { timeout: 15_000 });
  const clipW = async () => (await page.getByTestId("clip").boundingBox())?.width ?? 0;
  /* 8 秒の所では全体が 60BPM: 2 小節で 8 秒（560px）。 */
  await expect.poll(clipW, { timeout: 15_000 }).toBeCloseTo(8 * PPS, 0);

  /* 移動を戻すと、元の位置（またぐ所）のテンポで作り直される: 2 + 4 秒（420px）。 */
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await savedProject(page))?.tracks[0]?.offset, { timeout: 15_000 }).toBe(0);
  await expect.poll(clipW, { timeout: 15_000 }).toBeCloseTo(6 * PPS, 0);
  /* やり直すと、また 60BPM の 8 秒。 */
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(clipW, { timeout: 15_000 }).toBeCloseTo(8 * PPS, 0);
});

test("変わり目をまたぐドラムの作り直しを待っている間の保存も、読み戻すと載った後と同じ長さ", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  await page.getByRole("button", { name: "ドラムを閉じる" }).click();
  await openLane(page);
  await addPointAt(page, 2);
  const width0 = (await page.getByTestId("clip").boundingBox())?.width ?? 0;
  /* レンダーを遅らせて、作り直しが載る前の状態を作る。 */
  await stallRenders(page, 4000);
  await pointTo(page, 1, 120, 60);
  /* 全長は載る前から載った後の長さ（2 + 4 秒）。クリップの幅はまだ前のまま。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:06.00");
  expect((await page.getByTestId("clip").boundingBox())?.width).toBeCloseTo(width0, 0);
  /* 途中の保存も載った後の秒（右端まで使うクリップは 6 秒まで）。 */
  await expect.poll(async () => (await savedProject(page))?.tracks[0]?.trimEnd, { timeout: 15_000 }).toBeCloseTo(6, 6);
  expect(await savedMap(page)()).toEqual([
    { beat: 0, bpm: 120 },
    { beat: 4, bpm: 60 },
  ]);

  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator(".clock i")).toHaveText("/ 00:06.00");
  expect((await page.getByTestId("clip").boundingBox())?.width).toBeCloseTo(6 * PPS, 0);
});

/* ── 保存・読み込み・LCD ─────────────────────────────────────────────── */

test("テンポトラックはリロードと .prism の往復で戻る", async ({ page }) => {
  await load(page, [makeTone("tt-save.wav", 440, 12)]);
  await openLane(page);
  await addPointAt(page, 8);
  await pointTo(page, 1, 120, 60);
  await expect.poll(savedMap(page), { timeout: 15_000 }).toEqual(MEDLEY);
  /* 保存の bpm は先頭の点（古いビルドはこれだけを読む）。 */
  expect((await savedProject(page))?.bpm).toBe(120);

  await page.reload();
  await expect(page.getByTestId("tempo-point")).toHaveCount(2);
  await expect(point(page, 1)).toHaveAccessibleName("テンポの点 5.1.1: 60 BPM");

  const download = page.waitForEvent("download");
  await menu(page, "プロジェクト", "ファイルに書き出す（.prism）");
  const tmp = await (await download).path();
  if (!tmp) throw new Error("download path unavailable");
  const prism = putCopy("tempotrack.prism", tmp);
  /* 新規にしてから読み戻す。 */
  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(page.getByTestId("tempo-point")).toHaveCount(1);
  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(page.getByTestId("tempo-point")).toHaveCount(2, { timeout: 15_000 });
  await expect(point(page, 1)).toHaveAccessibleName("テンポの点 5.1.1: 60 BPM");
});

test("LCD のテンポは再生位置のテンポを出し、↑ はその区間のテンポを変える", async ({ page }) => {
  await load(page, [makeTone("tt-lcd.wav", 440, 14)]);
  await openLane(page);
  await addPointAt(page, 8);
  await pointTo(page, 1, 120, 60);
  const r = await page.getByTestId("ruler").boundingBox();
  if (!r) throw new Error("ruler not found");
  const seek = (sec: number) => page.mouse.click(r.x + sec * PPS, r.y + r.height / 2);

  await seek(10);
  await expect(bpm(page)).toHaveValue("60");
  await seek(3);
  await expect(bpm(page)).toHaveValue("120");
  /* 再生して変わり目を越えると、欄が 120 → 60 に替わる（毎フレーム）。 */
  await seek(7.5);
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect(bpm(page)).toHaveValue("60", { timeout: 5000 });
  await page.getByRole("button", { name: "一時停止", exact: true }).click();

  /* 欄の ↑ は再生位置（2 つ目の区間）のテンポだけを変える。 */
  await bpm(page).focus();
  await page.keyboard.press("ArrowUp");
  await expect.poll(savedMap(page), { timeout: 15_000 }).toEqual([
    { beat: 0, bpm: 120 },
    { beat: 16, bpm: 61 },
  ]);
  await expect(bpm(page)).toHaveValue("61");
});

/* ── 確定までに再生位置が変わり目を越えても、始めた区間を変える ───────── */

/** 120 → 5 小節目（8 秒）から 60 の曲を作り、7.2 秒から再生する。 */
async function playAcross(page: Page, from = 7.2) {
  await load(page, [makeTone("tt-cross.wav", 440, 16)]);
  await openLane(page);
  await addPointAt(page, 8);
  await pointTo(page, 1, 120, 60);
  await expect.poll(savedMap(page), { timeout: 15_000 }).toEqual(MEDLEY);
  const r = await page.getByTestId("ruler").boundingBox();
  if (!r) throw new Error("ruler not found");
  await page.mouse.click(r.x + from * PPS, r.y + r.height / 2);
  await page.getByRole("button", { name: "再生", exact: true }).click();
}

/** 時計（00:01.23）を秒で読む。 */
async function clockSec(page: Page): Promise<number> {
  const t = (await page.getByTestId("clock-pos").textContent()) ?? "00:00.00";
  const [m, sec] = t.split(":");
  return Number(m) * 60 + Number(sec);
}

test("LCD のドラッグは押したときの区間を変える（離す前に変わり目を越えても）", async ({ page }) => {
  await playAcross(page);
  await expect(bpm(page)).toHaveValue("120");
  const b = await bpm(page).boundingBox();
  if (!b) throw new Error("bpm not found");
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  /* 上へ 9px ＝ +3BPM。 */
  await page.mouse.move(x, y - 9, { steps: 4 });
  await expect.poll(() => clockSec(page), { timeout: 5000 }).toBeGreaterThan(8.2);
  await page.mouse.up();
  await expect.poll(savedMap(page), { timeout: 15_000 }).toEqual([
    { beat: 0, bpm: 123 },
    { beat: 16, bpm: 60 },
  ]);
});

test("LCD に打った数字は、打ち始めたときの区間に入る（確定前に変わり目を越えても）", async ({ page }) => {
  await playAcross(page);
  await bpm(page).click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("100");
  await expect.poll(() => clockSec(page), { timeout: 5000 }).toBeGreaterThan(8.2);
  await page.keyboard.press("Enter");
  await expect.poll(savedMap(page), { timeout: 15_000 }).toEqual([
    { beat: 0, bpm: 100 },
    { beat: 16, bpm: 60 },
  ]);
});

test("TAP は叩き始めたときの区間を変える（2 秒後の確定が変わり目を越えても）", async ({ page }) => {
  await playAcross(page, 6);
  /* 0.6 秒おき＝100BPM。叩き終わりの確定（2 秒後）は変わり目（8 秒）より後。 */
  for (let i = 0; i < 4; i++) {
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press("t");
    // oxlint-disable-next-line no-await-in-loop
    if (i < 3) await page.waitForTimeout(600);
  }
  await expect.poll(async () => (await savedMap(page)())?.[0]?.bpm, { timeout: 15_000 }).not.toBe(120);
  expect(await clockSec(page)).toBeGreaterThan(8);
  const map = await savedMap(page)();
  expect(map?.[0]?.bpm).toBeGreaterThan(95);
  expect(map?.[0]?.bpm).toBeLessThan(105);
  expect(map?.[1]).toEqual({ beat: 16, bpm: 60 });
});

test("録音中はレーンの点も足す操作も使えない", async ({ page }) => {
  await load(page, [makeTone("tt-rec.wav", 440, 4)]);
  await openLane(page);
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");
  await expect(point(page, 0)).toBeDisabled();
  await expect(point(page, 0)).toHaveAttribute("title", /録音中はテンポを変えられません/);
  /* ダブルクリックしても足さない。 */
  const b = await lane(page).boundingBox();
  if (!b) throw new Error("lane not found");
  await page.mouse.dblclick(b.x + 2 * PPS, b.y + b.height / 2);
  await expect(page.getByTestId("tempo-point")).toHaveCount(1);
  const list = await openMenu(page, "プロジェクト");
  await expect(list.getByTestId("tempo-add")).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 15_000 });
});

test("空のプロジェクトに読み込んだ .mid のテンポの並びがテンポトラックになる。トラックがあれば変えない", async ({ page }) => {
  const mid = makeMidi(
    "tt-tempo.mid",
    [
      { atBeat: 0, beats: 1, midi: 60 },
      { atBeat: 8, beats: 1, midi: 64 },
    ],
    0,
    [
      { atBeat: 0, bpm: 120 },
      { atBeat: 4, bpm: 90 },
    ],
  );
  await page.setInputFiles("[data-testid=picker]", mid);
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });
  await expect(page.getByTestId("log")).toContainText("テンポトラックをファイルのテンポの並び（2 点）にしました");
  await expect.poll(savedMap(page), { timeout: 15_000 }).toEqual([
    { beat: 0, bpm: 120 },
    { beat: 4, bpm: 90 },
  ]);

  /* もう 1 本読み込んでも（トラックがある）テンポトラックは変えない。 */
  const other = makeMidi("tt-tempo2.mid", [{ atBeat: 0, beats: 1, midi: 67 }], 0, [{ atBeat: 0, bpm: 150 }]);
  await page.setInputFiles("[data-testid=picker]", other);
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 15_000 });
  await page.waitForTimeout(300);
  expect(await savedMap(page)()).toEqual([
    { beat: 0, bpm: 120 },
    { beat: 4, bpm: 90 },
  ]);
});
