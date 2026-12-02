/**
 * タップテンポ（#217）: 拍に合わせて叩いた時刻の並びから BPM を出す。
 *
 * ここは時刻の並び → BPM の計算だけ。いつ叩いたかを覚えておくこと、叩き終わりを
 * 待ってプロジェクトのテンポにすることは `src/audio/tapper.ts` が持つ。
 */
import { clampBpm } from "./grid";

/** これ以上あいたら、叩き直したものとして前の分を捨てる（ms）。 */
export const TAP_RESET_MS = 2000;
/** テンポを出すのに要る回数。3 回（間隔 2 つ）では押しそこねを見分けられない。 */
export const TAP_MIN = 4;
/** 平均に使う間隔の数。直近だけを見るので、叩きながら速さを変えると追いつく。 */
export const TAP_INTERVALS = 8;
/**
 * 間隔が中央値の何倍（何分の 1）を超えたら押しそこねと見なすか。1 回抜かすと 2 倍、
 * 二度押しは半分以下になる。人の叩きのばらつき（±10% 程度）や、叩きながら少しずつ
 * 速さを変えたときの差は残す。
 */
const OUTLIER_RATIO = 1.5;

/**
 * いま続いている一連のタップ（古い順）。最後に `TAP_RESET_MS` 以上あいた所より後ろ
 * だけを、平均に使う分（間隔 `TAP_INTERVALS` 個＝時刻は 1 つ多い）まで残す。
 * 覚えておく側はこれで並びを切り詰める（叩き続けても配列が伸びない）。
 */
export function tapSeries(taps: readonly number[]): number[] {
  let from = 0;
  for (let i = 1; i < taps.length; i++) {
    if (taps[i] - taps[i - 1] >= TAP_RESET_MS) from = i;
  }
  return taps.slice(Math.max(from, taps.length - (TAP_INTERVALS + 1)));
}

function median(sorted: readonly number[]): number {
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * タップの時刻（ms・古い順）から BPM を出す。まだ出せないときは null。
 *
 * - 一連のタップが `TAP_MIN` 回に満たなければ null
 * - 直近 `TAP_INTERVALS` 個までの間隔のうち、中央値から大きく外れたもの（押しそこね）を
 *   除いて平均する
 * - 整数に丸め（テンポの UI が整数刻みのため）、40〜240 に収める
 */
export function tapTempo(taps: readonly number[]): number | null {
  const series = tapSeries(taps);
  if (series.length < TAP_MIN) return null;
  const intervals = series.slice(1).map((t, i) => t - series[i]);
  /* 複製してから並べるので、intervals は書き換わらない（下でそのまま使う）。 */
  // oxlint-disable-next-line no-array-sort
  const sorted = [...intervals].sort((a, b) => a - b);
  const mid = median(sorted);
  /* 同じ時刻が並ぶ（間隔 0）など、時刻として成り立たない並びからは出さない。 */
  if (!(mid > 0)) return null;
  const kept = intervals.filter((v) => v <= mid * OUTLIER_RATIO && v >= mid / OUTLIER_RATIO);
  const mean = kept.reduce((a, b) => a + b, 0) / kept.length;
  return clampBpm(Math.round(60000 / mean));
}
