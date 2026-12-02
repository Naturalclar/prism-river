/**
 * メトロノーム（#213）の計算。どの拍をいつ鳴らすか、だけを決める純粋関数。
 *
 * 拍はタイムラインの 0 秒から数える（1 拍目＝0 秒）。再生位置や録音の経過から
 * 数えると、途中から再生したときやループの折り返しで小節線とずれていく。
 * オーディオ時計への予約と発音は `src/audio/metronome.ts`。
 *
 * 鳴らす拍は拍子の分母の音符（#219）。4/4 は 4 分で 4 回、6/8 は 8 分で 6 回、
 * 高い音は小節の頭の 1 回だけ。1 小節の拍数と 1 拍のステップ数は `lib/bars.ts` の
 * `meterOf` が出した値を引数で受ける（ここでは拍子を決めない）。省いたときは 4/4。
 *
 * テンポが途中で変わる曲（#216）では、テンポの代わりにテンポトラック（点の並び）を
 * 受け取る。拍の番号はテンポに関係なく頭から数え、時刻だけを区間ごとの間隔で出す
 * （`secAtStep`・ルーラーの拍の線と同じ式）。120 → 5 小節目から 60 なら、クリックの間隔は
 * 変わり目の点ちょうどで 0.5 秒から 1 秒に替わる。
 */
import { clampBpm, stepSec } from "./grid";
import { secAtStep, stepAtSec, type TempoMap } from "./tempomap";

/** 4 分音符 1 つの長さ（秒）。120BPM なら 0.5。 */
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
export function clicksIn(
  /** テンポ（BPM）か、テンポトラック（#216）。 */
  bpm: number | TempoMap,
  fromSec: number,
  toSec: number,
  /** 1 小節の拍数（拍子の分子）。 */
  beatsPerBar = 4,
  /** 1 拍のステップ（16 分音符）数。4 分の拍なら 4、8 分なら 2。 */
  stepsPerBeat = 4,
): Click[] {
  if (!Number.isFinite(fromSec) || !Number.isFinite(toSec)) return [];
  if (typeof bpm === "number" && !Number.isFinite(bpm)) return [];
  const span = Math.max(1, Math.floor(stepsPerBeat));
  const per = Math.max(1, Math.floor(beatsPerBar));
  const out: Click[] = [];
  let first: number;
  let atOf: (i: number) => number;
  if (typeof bpm === "number") {
    const step = stepSec(bpm);
    first = Math.ceil((fromSec - EDGE) / (span * step));
    /* 「頭からのステップ番号 × 16 分の秒」。ルーラーの拍の線（`lib/bars.ts` の `secAt`）と
       同じ式なので、どの拍子でもクリックは線の上にビット単位で乗る。 */
    atOf = (i) => i * span * step;
  } else {
    const map = bpm;
    first = Math.ceil(stepAtSec(map, fromSec - EDGE) / span);
    atOf = (i) => secAtStep(map, i * span);
  }
  for (let i = Math.max(0, first); out.length < MAX_CLICKS; i++) {
    const at = atOf(i);
    if (at >= toSec - EDGE) break;
    out.push({ at, beat: i, accent: i % per === 0 });
  }
  return out;
}

/* ── 予約の計画 ────────────────────────────────────────────────────── */

/**
 * 時計の起点（`at`）がこれ以内の過去なら「いま始まった」とみなし、起点の拍から鳴らす。
 * 録音だけの時計は、録り始めた時刻が起点で、予約を組む時点ではもう数 ms 過去に
 * なっている。ここで「いまの位置から」にすると、1 小節目の頭（高い音）が鳴らない。
 */
export const START_GRACE = 0.05;

/**
 * これより遅れた拍は鳴らさない。タイマーが止まっていた（メインスレッドが詰まった・
 * 裏のタブで間引かれた）あいだの拍を後からまとめて鳴らすと、拍から外れた所で
 * 何個も同時に鳴る。遅れた拍は捨て、次の拍から続ける。
 */
export const LATE_LIMIT = 0.025;

/** 2 つの予約がこれより近ければ、同じ拍（の積み直し）とみなす。 */
const SAME_CLICK = 0.001;

/** タイムラインとオーディオ時計の対応: オーディオ時計の `at` にタイムラインの `pos` を通る。 */
export type ClickAnchor = {
  at: number;
  pos: number;
  /** ここより先（タイムライン）は鳴らさない。 */
  end: number;
  /** テンポ。途中で変わる曲ではテンポトラック（#216・同じ並びのあいだは同じ配列）。 */
  bpm: number | TempoMap;
  beatsPerBar: number;
  /** 1 拍のステップ（16 分音符）数（#219）。 */
  stepsPerBeat: number;
};

/** 時計が替わったとき、タイムラインのどこから積み始めるか。`now` はオーディオ時計。 */
export function clickCursor(a: ClickAnchor, now: number): number {
  /* 鳴り出す前（再生の予約ぶんの間）と、始まった直後は起点から。途中なら今の位置から。 */
  return now - a.at <= START_GRACE ? a.pos : a.pos + (now - a.at);
}

export type PlannedClick = {
  /** 鳴らす時刻（オーディオ時計）。 */
  when: number;
  /** タイムライン上の位置（秒）。 */
  pos: number;
  accent: boolean;
};

/**
 * `cursor`（ここまでは積んである）から、`now + ahead` に当たる位置までの拍を積む。
 * 返す `cursor` は次に続きを積む位置。遅れすぎた拍は捨てる（`LATE_LIMIT`）が、
 * 始まった直後（`START_GRACE`）の拍は少し遅れても鳴らす。
 */
export function planClicks(
  a: ClickAnchor,
  cursor: number,
  now: number,
  ahead: number,
  /** もう鳴り出した（か、積んである）クリックの時刻。同じ時刻には二度積まない。 */
  taken: readonly number[] = [],
): { clicks: PlannedClick[]; cursor: number } {
  const to = Math.min(a.end, a.pos + (now + ahead - a.at));
  if (!(to > cursor)) return { clicks: [], cursor };
  const late = now - a.at <= START_GRACE ? START_GRACE : LATE_LIMIT;
  const clicks: PlannedClick[] = [];
  for (const k of clicksIn(a.bpm, cursor, to, a.beatsPerBar, a.stepsPerBeat)) {
    const when = a.at + (k.at - a.pos);
    if (now - when > late) continue;
    /* 再生を始めた直後にテンポを変えると、起点から積み直す（`START_GRACE`）。起点の
       拍はもう鳴り出していて捨てられないので、同じ拍をもう一度鳴らさない。 */
    if (taken.some((t) => Math.abs(t - when) < SAME_CLICK)) continue;
    clicks.push({ when, pos: k.at, accent: k.accent });
  }
  return { clicks, cursor: to };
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
