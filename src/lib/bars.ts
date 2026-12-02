/**
 * 秒 ↔ 小節・拍の変換と、小節表示のルーラーの刻み（#211）。
 *
 * 「1 拍 / 1 小節は何秒か」「この秒は何小節目の何拍目か」はここだけで決める。
 * テンポと拍子は曲全体で 1 つずつ（#210 / #219）。`meterOf(bpm, 拍子)` が `Meter` を
 * 作る唯一の場所で、ルーラーの小節線・時計の `小節.拍.16分`・スナップの格子（#212）・
 * メトロノーム（#213）は全部これを通す。呼ぶ側は bpm の数値ではなく `Meter` を
 * 持ち回り、`4` や `16` を自分で書かない。テンポが途中で変わる曲（#216）が入るときも
 * 差し替える場所はここ。
 *
 * 拍の数え方（#219）:
 * - 刻み（1 ステップ）は拍子に関係なく 16 分音符。BPM は 4 分音符の数のまま
 * - 「拍」は分母の音符。6/8 の 1 拍は 8 分（2 ステップ）で、1 小節に 6 拍。付点 4 分を
 *   拍にする数え方（2 拍子として数える 6/8）はしない
 * - 位置の 3 つ目（`小節.拍.16分`）は「その拍の中の何番目の 16 分か」。4 分の拍なら
 *   1〜4、8 分の拍なら 1〜2、2 分の拍なら 1〜8。**分母が 16 の拍子では 1 拍が 16 分
 *   そのものなので、3 つ目はいつも 1**（`2.5.1`）。桁は落とさない: 拍子によって形が
 *   変わると、同じ欄を読むたびに「いまは何桁の表示か」を考えることになる
 */

import { DEFAULT_TIME_SIG, stepSec, stepsPerBeatOf, type TimeSig } from "./grid";

/** ルーラーと時計の表示。小節・拍（`bars`）か、分・秒（`time`）。 */
export type TimeDisplay = "bars" | "time";

/** 既定は時間。テンポを決めていない素材（録音・読み込んだ音）でも意味が通る方。 */
export const DEFAULT_TIME_DISPLAY: TimeDisplay = "time";

export const isTimeDisplay = (v: unknown): v is TimeDisplay => v === "bars" || v === "time";

/** テンポと拍子。小節・拍の計算はすべてこれを受け取る。 */
export type Meter = {
  /** 4 分音符の数（毎分）。拍子が何でも 4 分音符で数える。 */
  bpm: number;
  /** 1 小節の拍数（拍子の分子）。 */
  beatsPerBar: number;
  /** 1 拍のステップ（16 分音符）数。分母が 4 なら 4、8 なら 2、16 なら 1、2 なら 8。 */
  stepsPerBeat: number;
};

/** プロジェクトのテンポと拍子から `Meter` を作る。拍子を省くと 4/4。 */
export function meterOf(bpm: number, sig: TimeSig = DEFAULT_TIME_SIG): Meter {
  return { bpm, beatsPerBar: sig.num, stepsPerBeat: stepsPerBeatOf(sig) };
}

/** 1 ステップ（16 分音符）の秒数。ドラム / ピアノロールの格子（`grid.ts`）と同じ刻み。 */
export function sixteenthSec(m: Meter): number {
  return stepSec(m.bpm);
}

/** 1 拍（分母の音符）の秒数。120BPM なら 4 分の拍で 0.5s、8 分の拍で 0.25s。 */
export function beatSec(m: Meter): number {
  return sixteenthSec(m) * m.stepsPerBeat;
}

/** 1 小節の秒数。120BPM なら 4/4 で 2s、3/4 と 6/8 で 1.5s。 */
export function barSec(m: Meter): number {
  return beatSec(m) * m.beatsPerBar;
}

/** 1 小節のステップ数。4/4 なら 16、3/4 と 6/8 なら 12。 */
export function stepsPerBar(m: Meter): number {
  return m.beatsPerBar * m.stepsPerBeat;
}

/**
 * 小節・拍・16 分の位置。どれも 1 始まり（曲の頭は 1.1.1）。`sixteenth` は拍の中の
 * 16 分の番号（分母が 16 の拍子ではいつも 1。ファイル頭のコメント）。
 */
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
  /* 16 分 → 拍 → 小節。拍が 16 分そのもの（分母 16）や、1 小節が 1 拍（分子 1）の
     拍子では同じ刻みが重なるので、1 つにまとめる。 */
  const levels = [...new Set([1, m.stepsPerBeat, bar])];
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
 * スナップの格子の間隔（ステップ数・#212）。小節表示のルーラーがそのズームで描く
 * **一番細かい線**（補助線があれば補助線、無ければラベル付きの線）に合わせる。
 * ズームインするほど小節 → 拍 → 16 分と細かく合う（Logic の「スマート」スナップと
 * 同じ考え方）。見えていない線に吸い付くと、どこに合ったのかが画面から読めない。
 *
 * ルーラーが時間表示のときも同じ値を返す（テンポはどちらの表示でもある）。
 *
 * 秒ではなくステップ数で返すのは、格子の時刻を `線の番号 × ステップ数 × 16 分の秒` で
 * 出すため（`lib/snap.ts` の `gridTargetsNear`）。3/4 の 12 ステップのように 2 の累乗で
 * ない間隔を先に秒へ直すと、小節線（`secAt`）と 1ulp ずれることがある。
 */
export function snapGridSteps(pxPerSec: number, m: Meter): number {
  const { major, minor } = pickBarRulerStep(pxPerSec, m);
  return minor || major;
}

/** スナップの格子の間隔（秒）。吸い付く幅を決めるのに使う。線の時刻は `snapGridSteps` から出す。 */
export function snapGridSec(pxPerSec: number, m: Meter): number {
  return snapGridSteps(pxPerSec, m) * sixteenthSec(m);
}
