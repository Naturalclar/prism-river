/**
 * 格子（ステップ）とテンポの共通部分。
 *
 * ドラムの格子（#54）とピアノロール（#55）で同じ刻みと同じ BPM の範囲を使う。
 * 2つの格子 UI が別々の時間軸を持つと、並べたときに拍が合わなくなる。
 *
 * プロジェクト全体のテンポ（#210）もこの範囲と既定値を使う。正本は `Engine` が
 * 持ち、ここは値の範囲と丸めだけを決める。ドラム / 打ち込みのトラックごとの BPM を
 * プロジェクトのテンポにそろえるのは #214、小節・拍の表示は #211、スナップは #212。
 */

/** 1小節あたりのステップ数。16分音符なので 4拍 × 4。 */
export const STEPS = 16;

export const BPM_MIN = 40;
export const BPM_MAX = 240;
/** 新規プロジェクトのテンポ（#210）。Logic Pro の既定と同じ。 */
export const DEFAULT_BPM = 120;
export const BARS_MIN = 1;
export const BARS_MAX = 4;

export const clampNum = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export const clampBpm = (bpm: number) => clampNum(bpm, BPM_MIN, BPM_MAX);

/**
 * プロジェクトのテンポとして受け取れる値に直す（#210）。数でないもの・NaN・無限大は
 * 既定の 120 に倒し、範囲外は 40〜240 に丸める。小数は持てる（UI は整数刻みだが、
 * 保存やタップテンポが小数を渡しても壊れない）。浮動小数の端数が保存に残らない
 * よう、小数第 2 位までにそろえる。
 */
export function normalizeBpm(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return DEFAULT_BPM;
  return Math.round(clampBpm(v) * 100) / 100;
}

/** 1ステップ（16分音符）の長さ（秒）。120BPM なら 0.125s。 */
export function stepSec(bpm: number): number {
  return 60 / clampNum(bpm, BPM_MIN, BPM_MAX) / (STEPS / 4);
}

/** `bars 小節 × 4拍` の長さ（秒）。クリップの尺はこれちょうどにする。 */
export function barsDuration(bpm: number, bars: number): number {
  return stepSec(bpm) * STEPS * clampNum(bars, BARS_MIN, BARS_MAX);
}
