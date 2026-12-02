/**
 * タップテンポ（#217）: 拍に合わせて叩いた時刻の並びから BPM を出す。
 *
 * ここは時刻の並び → BPM の計算だけ。いつ叩いたかを覚えておくこと、叩き終わりを
 * 待ってプロジェクトのテンポにすることは `src/audio/tapper.ts` が持つ。
 */
import { BPM_MAX, BPM_MIN, clampBpm } from "./grid";

/*
 * やり直し（新しい一連のタップの始まり）の決め方（#235）。
 *
 * 固定の 2 秒だと、遅いテンポで使えない: 60BPM（間隔 1 秒）で 1 回叩きそこねると次の
 * 間隔が 2 秒になってやり直しになり、30BPM より遅いと毎回やり直しで値が出ない。
 * そこで、ここまでの一連のタップの拍（`seriesBeat`）を物差しにする:
 *
 * - 拍の 2.5 倍以上あいたらやり直し。ただし 2〜4 秒に収める（下限は速いテンポで叩き直す
 *   ときに長く待たせないため、上限は叩き終わりの確定もこの間隔だけ待つため）。間隔が
 *   まだ無い 2 回目は 4 秒: どの速さで叩き始めたのか分からないので、遅いテンポの 2 回目を
 *   やり直しにしない
 * - 2 秒以上あいて、拍の 1.5 倍以上で、2 倍・3 倍（拍を抜かした間）でもなければ、それも
 *   やり直し。60BPM で叩いたあと 2.4 秒おいて 120 を叩き始めたのを、60 の続きにしない。
 *   2 倍ちょうど近く（1 回の叩きそこね）は続き。2 秒より短い間は今までどおり続きにして、
 *   見込みの側（仲間外れの間隔を捨てる）に任せる
 *
 * 拍は直前の 1 つの間隔ではなく一連の見込みの拍なので、二度押しの短い間隔の直後でも
 * やり直しの間隔は縮まない。
 */
/** やり直しの間隔の下限（ms）。これより短い間はいつも続き。 */
export const TAP_RESET_MIN_MS = 2000;
/** やり直しの間隔の上限（ms）。拍がまだ分からないとき（1 回だけ叩いたとき）もこれ。 */
export const TAP_RESET_MAX_MS = 4000;
/** やり直しの間隔は、拍の何倍か。 */
export const TAP_RESET_RATIO = 2.5;

/** 一連のタップの拍が `beat` ms（まだ分からなければ null）のときの、やり直しの間隔（ms）。 */
export function tapResetGap(beat: number | null): number {
  if (beat === null || !(beat > 0)) return TAP_RESET_MAX_MS;
  return Math.min(TAP_RESET_MAX_MS, Math.max(TAP_RESET_MIN_MS, beat * TAP_RESET_RATIO));
}

/** テンポを出すのに要る回数。3 回（間隔 2 つ）では押しそこねを見分けられない。 */
export const TAP_MIN = 4;
/** 平均に使う間隔の数。直近だけを見るので、叩きながら速さを変えると追いつく。 */
export const TAP_INTERVALS = 8;
/**
 * 間隔どうしが何倍（何分の 1）まで離れていても同じ速さの仲間と見なすか。1 回抜かすと
 * 2 倍、二度押しは半分以下になるので外れる。人の叩きのばらつき（±10% 程度）や、
 * 叩きながら少しずつ速さを変えたときの差は残す。
 */
const OUTLIER_RATIO = 1.5;

/**
 * いま続いている一連のタップ（古い順）。最後にやり直した所（`tapBreaks`）より後ろだけを、
 * 平均に使う分（間隔 `TAP_INTERVALS` 個＝時刻は 1 つ多い）まで残す。覚えておく側はこれで
 * 並びを切り詰める（叩き続けても配列が伸びない）。
 *
 * やり直すかどうかは、その時点の一連（の直近 `TAP_INTERVALS` 個）の拍で決める。覚えて
 * おく側が切り詰めた並びで `tapBreaks` を呼んでも同じ答えになるように。
 */
export function tapSeries(taps: readonly number[]): number[] {
  let from = 0;
  for (let i = 1; i < taps.length; i++) {
    const window = taps.slice(Math.max(from, i - (TAP_INTERVALS + 1)), i);
    if (tapBreaks(window, taps[i] - taps[i - 1])) from = i;
  }
  return taps.slice(Math.max(from, taps.length - (TAP_INTERVALS + 1)));
}

/**
 * 一連のタップ（`tapSeries` を通したもの）の拍（ms）。間隔が無ければ null。見込み
 * （`tapEstimate`）と同じ選び方で、回数が 4 回に満たなくても出す。
 */
export function seriesBeat(series: readonly number[]): number | null {
  const w = series.slice(-(TAP_INTERVALS + 1));
  const intervals = w
    .slice(1)
    .map((t, i) => t - w[i])
    .filter((v) => v > 0);
  return intervals.length ? beatOf(intervals) : null;
}

/** 一連のタップ `series` のあと、`gap` ms あけた次のタップがやり直しになるか。 */
export function tapBreaks(series: readonly number[], gap: number): boolean {
  if (series.length === 0) return false;
  const beat = seriesBeat(series);
  if (gap >= tapResetGap(beat)) return true;
  return beat !== null && gap >= TAP_RESET_MIN_MS && gap >= beat * OUTLIER_RATIO && !isSkippedBeats(gap, beat);
}

/**
 * 一連のタップの次のタップが、どれだけあいたら必ずやり直しになるか（ms）。叩き終わりの
 * 確定もこれだけ待つ（`src/audio/tapper.ts`）: 次に叩けば続きになりうる間は、まだ
 * 叩き終わっていない。
 */
export function tapResetMs(series: readonly number[]): number {
  return tapResetGap(seriesBeat(series));
}

/**
 * 叩いた速さ（40〜240 に収める前の BPM）が、範囲の外とはっきり言えるか（#235）。端の
 * 値を叩いても、叩きのばらつきで 241 や 39 になる。そのたびに「丸めました」と出すと
 * うるさいので、端から 3% より外のときだけ伝える（38.8 未満・247.2 より上）。
 */
export const TAP_RANGE_SLACK = 0.03;
export function tapFarOutside(raw: number): boolean {
  return raw < BPM_MIN * (1 - TAP_RANGE_SLACK) || raw > BPM_MAX * (1 + TAP_RANGE_SLACK);
}

/** 抜かした拍と見なす倍率からのずれ（割合）。人の叩きのばらつきぶん。 */
const SKIP_TOLERANCE = 0.1;

/** `long` が `short` のほぼ 2 倍・3 倍か（＝拍を 1 つ・2 つ抜かした間隔か）。 */
function isSkippedBeats(long: number, short: number): boolean {
  const ratio = long / short;
  const whole = Math.round(ratio);
  return (whole === 2 || whole === 3) && Math.abs(ratio - whole) <= whole * SKIP_TOLERANCE;
}

/**
 * タップの時刻（ms・古い順）から BPM を出す。まだ出せないときは null。数でない値
 * （NaN・無限大）は返さない。
 *
 * - 一連のタップが `TAP_MIN` 回に満たなければ null
 * - 直近 `TAP_INTERVALS` 個までの間隔のうち、いちばん仲間の多い速さの間隔だけを平均する。
 *   仲間から外れた間隔（押しそこね）は捨てる
 * - 整数に丸め（テンポの UI が整数刻みのため）、40〜240 に収める
 *
 * 「中央値から外れたものを捨てる」だと、間隔が 2 つの山に同数で割れたとき（毎回の
 * 二度押し 500, 80, 500, 80 や、途中で大きく速さを変えた 500, 500, 1600, 1600）に
 * 中央値が山の間に落ち、全部が外れ値になって平均が 0/0 になる。山そのものを選ぶので、
 * 選んだ山には必ず 1 つ以上の間隔がある。
 *
 * 山が同数に割れたとき:
 * - 長いほうが短いほうのほぼ 2 倍・3 倍なら、長いほうは拍を抜かした間隔なので、短いほうが
 *   拍（500, 1000, 500, 1000 は 120 であって 60 ではない）
 * - そうでなければ長いほう。二度押しは 1 拍を短い 2 つに割るので、短いほうの山は拍では
 *   ない（500, 80, 500, 80 は 120 であって 240 ではない）
 */
export function tapTempo(taps: readonly number[]): number | null {
  return tapEstimate(taps)?.bpm ?? null;
}

/**
 * `tapTempo` と同じ見込みに、40〜240 に収める前の値（`raw`）を添えたもの。範囲の端に
 * 丸めたことを伝えるのに使う（#235）。30BPM で叩いて黙って 40 になると、叩きそこねた
 * のか範囲の外なのか画面から分からない。
 */
export function tapEstimate(taps: readonly number[]): { bpm: number; raw: number } | null {
  const series = tapSeries(taps);
  if (series.length < TAP_MIN) return null;
  /* 同じ時刻が並ぶ・時刻が戻る（間隔が 0 以下）ものは間隔として数えない。 */
  const intervals = series.slice(1).map((t, i) => t - series[i]).filter((v) => v > 0);
  if (intervals.length < TAP_MIN - 1) return null;
  const beat = beatOf(intervals);
  const raw = Math.round(60000 / beat);
  return Number.isFinite(raw) ? { bpm: clampBpm(raw), raw } : null;
}

/** 間隔（正の数・1 つ以上）から拍を選ぶ。選び方は `tapTempo` のコメント。 */
function beatOf(intervals: readonly number[]): number {
  const groups = intervals.map((center) => {
    const near = intervals.filter((v) => v <= center * OUTLIER_RATIO && v >= center / OUTLIER_RATIO);
    return { count: near.length, mean: near.reduce((a, b) => a + b, 0) / near.length };
  });
  const most = Math.max(...groups.map((g) => g.count));
  const means = groups.filter((g) => g.count === most).map((g) => g.mean);
  const long = Math.max(...means);
  const short = Math.min(...means);
  return isSkippedBeats(long, short) ? short : long;
}
