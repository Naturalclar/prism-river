/**
 * メトロノーム（#213）の計算。どの拍をいつ鳴らすか、だけを決める純粋関数。
 *
 * 拍はタイムラインの 0 秒から数える（1 拍目＝0 秒）。再生位置や録音の経過から
 * 数えると、途中から再生したときやループの折り返しで小節線とずれていく。
 * オーディオ時計への予約と発音は `src/audio/metronome.ts`。
 *
 * 拍子は今は 4/4 固定（#219 で変わる）。1 小節の拍数は必ず引数で受け、ここの
 * 既定値を 1 か所替えれば済むようにしてある。
 */
import { clampBpm } from "./grid";

/** 1 小節の拍数の既定（4/4）。 */
export const BEATS_PER_BAR = 4;

/** 1 拍の長さ（秒）。120BPM なら 0.5。 */
export function beatSec(bpm: number): number {
  return 60 / clampBpm(bpm);
}

export type Click = {
  /** タイムライン上の位置（秒）。 */
  at: number;
  /** 0 秒から数えた拍の番号（0 始まり）。 */
  beat: number;
  /** 小節の頭（1 拍目）。高い音で鳴らす。 */
  accent: boolean;
};

/* 窓の端と拍が浮動小数の誤差ぶんだけずれても、拍を落としたり二度鳴らしたり
   しないための幅。両端に同じ向きで掛けるので、続きの窓（前の to＝次の from）に
   分けても、1 つの窓で数えたのと同じ拍になる。 */
const EDGE = 1e-9;

/** 1 回の呼び出しで返す上限。窓を無限大で呼んでも固まらないように。 */
const MAX_CLICKS = 4096;

/**
 * タイムラインの `[fromSec, toSec)` に入る拍。`fromSec` ちょうどの拍は含み、
 * `toSec` ちょうどの拍は含まない（ループの終わり＝次の周の頭で、二度鳴らさない）。
 */
export function clicksIn(bpm: number, fromSec: number, toSec: number, beatsPerBar = BEATS_PER_BAR): Click[] {
  if (!Number.isFinite(bpm) || !Number.isFinite(fromSec) || !Number.isFinite(toSec)) return [];
  const beat = beatSec(bpm);
  const per = Math.max(1, Math.floor(beatsPerBar));
  const out: Click[] = [];
  for (let i = Math.max(0, Math.ceil((fromSec - EDGE) / beat)); out.length < MAX_CLICKS; i++) {
    const at = i * beat;
    if (at >= toSec - EDGE) break;
    out.push({ at, beat: i, accent: i % per === 0 });
  }
  return out;
}

/** クリックの高さ（Hz）。小節の頭だけ高くして、どこが 1 拍目か耳で分かるようにする。 */
export const CLICK_HZ = 1000;
export const CLICK_ACCENT_HZ = 1600;

/* ── 音量 ──────────────────────────────────────────────────────────── */

/** メニューで選べる 3 段階。Engine が持つのは `gain` の数値 1 つ。 */
export const METRONOME_LEVELS = [
  { id: "low", label: "小", gain: 0.2 },
  { id: "mid", label: "中", gain: 0.45 },
  { id: "high", label: "大", gain: 0.9 },
] as const;

export type MetronomeLevel = (typeof METRONOME_LEVELS)[number]["id"];

export const DEFAULT_METRONOME_VOL = 0.45;

/** 保存から読んだ値を音量にする。数でないものは既定に倒し、0〜1 に丸める。 */
export function normalizeMetronomeVol(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return DEFAULT_METRONOME_VOL;
  return Math.min(1, Math.max(0, v));
}

/** いまの音量に一番近い段階。メニューのチェックに使う。 */
export function metronomeLevelOf(vol: number): MetronomeLevel {
  let best: (typeof METRONOME_LEVELS)[number] = METRONOME_LEVELS[0];
  for (const l of METRONOME_LEVELS) if (Math.abs(l.gain - vol) < Math.abs(best.gain - vol)) best = l;
  return best.id;
}
