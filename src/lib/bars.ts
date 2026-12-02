/**
 * 秒 ↔ 小節・拍の変換と、小節表示のルーラーの刻み（#211）。
 *
 * 「1 拍 / 1 小節は何秒か」「この秒は何小節目の何拍目か」はここだけで決める。
 * いまはテンポが曲全体で 1 つ・拍子は 4/4 固定なので中身は割り算だが、拍子の変更
 * （#219）やテンポが途中で変わる曲（#216）が入るときに、差し替える場所を 1 か所に
 * しておく。呼ぶ側は bpm の数値ではなく `Meter` を持ち回り、`4` を自分で書かない。
 */

import { stepSec } from "./grid";

/** ルーラーと時計の表示。小節・拍（`bars`）か、分・秒（`time`）。 */
export type TimeDisplay = "bars" | "time";

/** 既定は時間。テンポを決めていない素材（録音・読み込んだ音）でも意味が通る方。 */
export const DEFAULT_TIME_DISPLAY: TimeDisplay = "time";

export const isTimeDisplay = (v: unknown): v is TimeDisplay => v === "bars" || v === "time";

/** テンポと拍子。小節・拍の計算はすべてこれを受け取る。 */
export type Meter = {
  bpm: number;
  /** 1 小節の拍数。 */
  beatsPerBar: number;
  /** 1 拍を何等分して数えるか。4 なら 16 分音符。 */
  stepsPerBeat: number;
};

/** 4/4 の 1 小節の拍数。拍子を変えられるようになったら（#219）`meterOf` の引数にする。 */
const BEATS_PER_BAR = 4;
/**
 * 1 拍（4 分音符）を 16 分音符で数えたときの数。拍子とは無関係に 4。
 * `STEPS / 拍数` で出すと 4/4 のときだけたまたま合う値になるので、別に決めておく。
 * #219 で 6/8 のように拍の単位が変わるときは、`Meter` の作り方ごとここを見直す。
 */
const SIXTEENTHS_PER_BEAT = 4;

/** プロジェクトのテンポから `Meter` を作る。拍子は 4/4 固定（#219 で引数が増える）。 */
export function meterOf(bpm: number): Meter {
  return { bpm, beatsPerBar: BEATS_PER_BAR, stepsPerBeat: SIXTEENTHS_PER_BEAT };
}

/** 1 ステップ（16 分音符）の秒数。ドラム / ピアノロールの格子（`grid.ts`）と同じ刻み。 */
export function sixteenthSec(m: Meter): number {
  /* stepSec は「1 拍 = 16 分 4 つ」で決めてあるので、拍の長さへ戻してから割る。 */
  return (stepSec(m.bpm) * SIXTEENTHS_PER_BEAT) / m.stepsPerBeat;
}

/** 1 拍の秒数。120BPM なら 0.5s。 */
export function beatSec(m: Meter): number {
  return sixteenthSec(m) * m.stepsPerBeat;
}

/** 1 小節の秒数。120BPM・4/4 なら 2s。 */
export function barSec(m: Meter): number {
  return beatSec(m) * m.beatsPerBar;
}

/** 1 小節のステップ数。4/4 なら 16。 */
export function stepsPerBar(m: Meter): number {
  return m.beatsPerBar * m.stepsPerBeat;
}

/** 小節・拍・16 分の位置。どれも 1 始まり（曲の頭は 1.1.1）。 */
export type BarPos = { bar: number; beat: number; sixteenth: number };

/**
 * 割り算の誤差を吸う幅（ステップ単位）。90BPM の 1 ステップは 0.1666…s で、
 * 「16 ステップ目ちょうど」の秒を割り戻すと 15.999999… になることがある。
 * そのまま切り捨てると 2.1.1 が 1.4.4 と表示される。
 */
const EPS = 1e-6;

/** 頭から数えたステップ番号（0 始まり）を位置に直す。 */
export function posOfStep(step: number, m: Meter): BarPos {
  const per = stepsPerBar(m);
  const s = Math.max(0, Math.floor(step));
  const inBar = s % per;
  return {
    bar: Math.floor(s / per) + 1,
    beat: Math.floor(inBar / m.stepsPerBeat) + 1,
    sixteenth: (inBar % m.stepsPerBeat) + 1,
  };
}

/**
 * 秒 → 位置。その秒が入っている 16 分に**切り捨てる**（時計と同じで、次の 16 分に
 * 届くまでは今の番号のまま。四捨五入だと拍の頭より前に数字が進む）。
 * 負値と NaN は曲の頭。
 */
export function posAt(seconds: number, m: Meter): BarPos {
  const s = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  return posOfStep(Math.floor(s / sixteenthSec(m) + EPS), m);
}

/** 位置 → 秒。拍と 16 分は省くと小節の頭。 */
export function secAt(m: Meter, bar: number, beat = 1, sixteenth = 1): number {
  const steps = (bar - 1) * stepsPerBar(m) + (beat - 1) * m.stepsPerBeat + (sixteenth - 1);
  return Math.max(0, steps) * sixteenthSec(m);
}

/** 位置 → `小節.拍.16分`（例 `17.1.1`）。 */
export function barPosLabel(p: BarPos): string {
  return `${p.bar}.${p.beat}.${p.sixteenth}`;
}

/** 秒 → `小節.拍.16分`。時計の小節表示。 */
export function formatBars(seconds: number, m: Meter): string {
  return barPosLabel(posAt(seconds, m));
}

/* ── ルーラー ─────────────────────────────────────────────────────────── */

/** ラベルどうしの最小間隔（px）。時間表示の `pickRulerStep` と同じ。 */
const LABEL_MIN_PX = 62;
/** これより詰まる補助線は描かない（線が帯になって読めない）。 */
const MINOR_MIN_PX = 6;

/**
 * 小節表示のルーラーの刻み。単位はステップ（16 分）。
 * `major` ごとにラベル付きの線、`minor` ごとに補助線（0 なら補助線なし）。
 */
export type BarRulerStep = { major: number; minor: number };

/**
 * ラベルが 62px 以上離れる最小の刻みを選ぶ。細かい方から 16 分 → 拍 → 1 小節 →
 * 2 / 4 / 8 / 16 … 小節。補助線はその 1 段細かい刻み（1 小節おきなら拍、
 * 拍おきなら 16 分、4 小節おきなら 2 小節）。
 */
export function pickBarRulerStep(pxPerSec: number, m: Meter): BarRulerStep {
  const px = sixteenthSec(m) * pxPerSec;
  const bar = stepsPerBar(m);
  const levels = [1, m.stepsPerBeat, bar];
  let i = 0;
  /* pxPerSec が 0 や NaN でも止まるよう上限を置く（2^40 小節は現実の尺を超える）。 */
  while (levels[i] * px < LABEL_MIN_PX && i < 40) {
    i++;
    if (i >= levels.length) levels.push(levels[i - 1] * 2);
  }
  const minor = i > 0 && levels[i - 1] * px >= MINOR_MIN_PX ? levels[i - 1] : 0;
  return { major: levels[i], minor };
}

/**
 * ルーラーのラベル。小節の頭は小節番号だけ（`17`）、拍の頭は `17.2`、
 * それ以外は `17.2.3`。刻みが粗いときに `.1.1` を並べても読む量が増えるだけなので落とす。
 */
export function barRulerLabel(step: number, m: Meter): string {
  const p = posOfStep(step, m);
  if (p.sixteenth !== 1) return barPosLabel(p);
  return p.beat === 1 ? String(p.bar) : `${p.bar}.${p.beat}`;
}

/** そのステップが拍の頭か。ルーラーで 16 分の線より長く描く。 */
export function isBeatStart(step: number, m: Meter): boolean {
  return step % m.stepsPerBeat === 0;
}

/** そのステップが小節の頭か。ルーラーで線を強く描く。 */
export function isBarStart(step: number, m: Meter): boolean {
  return step % stepsPerBar(m) === 0;
}

/**
 * スナップの格子の間隔（秒・#212）。小節表示のルーラーがそのズームで描く**一番細かい線**
 * （補助線があれば補助線、無ければラベル付きの線）に合わせる。ズームインするほど
 * 小節 → 拍 → 16 分と細かく合う（Logic の「スマート」スナップと同じ考え方）。
 * 見えていない線に吸い付くと、どこに合ったのかが画面から読めない。
 *
 * ルーラーが時間表示のときも同じ値を返す（テンポはどちらの表示でもある）。
 */
export function snapGridSec(pxPerSec: number, m: Meter): number {
  const { major, minor } = pickBarRulerStep(pxPerSec, m);
  return (minor || major) * sixteenthSec(m);
}
