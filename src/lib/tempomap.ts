/**
 * テンポトラック（#216）。曲の途中でテンポが変わる曲の、秒 ↔ 拍の変換。
 *
 * テンポは「位置（拍）と BPM の点の並び」で持つ。位置は曲の頭から数えた 4 分音符の数
 * （秒ではない）で、先頭の点はいつも 0 拍。点から次の点までは同じテンポ（段差だけで、
 * なめらかな変化は無い）。点が 1 つだけなら、今までの「曲全体で 1 つのテンポ」と同じ。
 *
 * 位置を拍で持つのは Logic Pro と同じで、テンポを変えても点が小節線から離れないため。
 * 秒で持つと、前の区間のテンポを変えたとたんに後ろの点が小節の途中へずれる。
 *
 * 中の計算は 16 分音符（1 ステップ）で行う。点が 1 つのときは、どの関数も今までの式
 * （「ステップ番号 × 1 ステップの秒」・`lib/bars.ts` / `lib/snap.ts` / `lib/metronome.ts`）と
 * ビット単位で同じ値を返す——区間の頭の秒（0）とステップ（0）を足し引きするだけで、
 * 0 の足し算は値を変えないから。テンポトラックを使わない曲では、ルーラー・スナップ・
 * メトロノーム・保存の値が 1ulp も動かない。
 *
 * DOM にも Engine にも依存しない。
 */

import { normalizeBpm, stepSec, STEPS_PER_WHOLE } from "./grid";

/** テンポの点。`beat` は曲の頭からの 4 分音符の数、`bpm` はそこから次の点までのテンポ。 */
export type TempoPoint = { beat: number; bpm: number };

/** 点の並び（位置の昇順・先頭は 0 拍）。変えるときは新しい配列に置き換える（同じ配列を書き換えない）。 */
export type TempoMap = readonly TempoPoint[];

/** 1 拍（4 分音符）のステップ数。 */
const STEPS_PER_QUARTER = STEPS_PER_WHOLE / 4;

/**
 * 点の位置の細かさ（1 拍をいくつに分けるか）。MIDI のよくある分解能と同じ 960。
 * Shift で格子に吸わせずに置いた点も、保存にはこの細かさで丸めて残す（小数の端数を
 * 持ち越さない）。整数の拍はそのまま。
 */
export const BEAT_RES = 960;

/** 点の数の上限。壊れた保存が何万点も持ち込まないための歯止め。 */
export const TEMPO_POINTS_MAX = 512;

/** 点を置ける一番後ろ（拍）。240BPM でも 70 時間ぶんで、現実の曲には届かない。 */
export const BEAT_MAX = 1_000_000;

export const roundBeat = (beat: number) => Math.round(beat * BEAT_RES) / BEAT_RES;

/**
 * テンポの欄・TAP が変える区間（#216）。操作を**始めた**ときに再生位置が入っていた区間の
 * 点の番号と位置。確定は叩き終わり・指を離したときなので、その間に再生位置が変わり目を
 * 越えても、始めた区間のテンポを変える。確定の時点でその点が動いた・消えていれば変えない。
 */
export type TempoTarget = { index: number; beat: number };

/** 点が 1 つだけのテンポトラック（＝今までの曲全体で 1 つのテンポ）。 */
export function singleTempo(bpm: number): TempoMap {
  return [{ beat: 0, bpm: normalizeBpm(bpm) }];
}

export const isSingle = (map: TempoMap) => map.length <= 1;

/**
 * 保存から読んだ値をテンポトラックにする。読めないものでプロジェクトごと読めなく
 * しない（テンポが変わるだけで音声は同じ）:
 * - 配列でない・使える点が 1 つも無い → `bpm` だけの 1 点
 * - 位置か BPM が数でない点は捨てる。BPM は 40〜240 に丸め（`normalizeBpm`）、位置は
 *   0〜`BEAT_MAX` に収めて `BEAT_RES` で丸める
 * - 並びが崩れていれば並べ直す。同じ位置の点は後のものを残す
 * - 0 拍に点が無ければ、`bpm`（保存の `bpm` ＝ 先頭の点の値）で 0 拍に足す
 * - `TEMPO_POINTS_MAX` を超えたぶんは後ろを捨てる
 */
export function normalizeTempoMap(v: unknown, bpm: number): TempoMap {
  if (!Array.isArray(v)) return singleTempo(bpm);
  const byBeat = new Map<number, number>();
  for (const p of v as unknown[]) {
    if (typeof p !== "object" || p === null) continue;
    const { beat, bpm: b } = p as Record<string, unknown>;
    if (typeof beat !== "number" || !Number.isFinite(beat) || beat < 0) continue;
    if (typeof b !== "number" || !Number.isFinite(b)) continue;
    byBeat.set(roundBeat(Math.min(beat, BEAT_MAX)), normalizeBpm(b));
  }
  if (!byBeat.has(0)) {
    if (byBeat.size === 0) return singleTempo(bpm);
    byBeat.set(0, normalizeBpm(bpm));
  }
  // oxlint-disable-next-line no-array-sort
  const points = [...byBeat].sort((a, b) => a[0] - b[0]).map(([beat, b]) => ({ beat, bpm: b }));
  return points.slice(0, TEMPO_POINTS_MAX);
}

export function sameTempoMap(a: TempoMap, b: TempoMap): boolean {
  return a === b || (a.length === b.length && a.every((p, i) => p.beat === b[i].beat && p.bpm === b[i].bpm));
}

/** 描き直しの依存（`Tiles` の deps）などに使う文字列。同じ並びなら同じ文字列。 */
export function tempoKey(map: TempoMap): string {
  return map.map((p) => `${p.beat}:${p.bpm}`).join(",");
}

/* ── 区間 ─────────────────────────────────────────────────────────────── */

/** 区間ごとの頭のステップ・頭の秒・1 ステップの秒。並びごとに 1 回だけ作る。 */
type Segs = { steps: number[]; secs: number[]; ss: number[] };

const segCache = new WeakMap<TempoMap, Segs>();

function segsOf(map: TempoMap): Segs {
  const hit = segCache.get(map);
  if (hit) return hit;
  const steps: number[] = [];
  const secs: number[] = [];
  const ss: number[] = [];
  for (let i = 0; i < map.length; i++) {
    steps.push(map[i].beat * STEPS_PER_QUARTER);
    ss.push(stepSec(map[i].bpm));
    /* 頭の秒は前の区間の頭から足していく。区間の数だけ足すので、長尺でも積もる誤差は
       点の数ぶん（1 拍ごとに足すのとは違う）。 */
    secs.push(i === 0 ? 0 : secs[i - 1] + (steps[i] - steps[i - 1]) * ss[i - 1]);
  }
  const segs = { steps, secs, ss };
  segCache.set(map, segs);
  return segs;
}

/** `xs` の中で `x` 以下の最後の番号（無ければ 0）。点の頭ちょうどは後ろの区間に入る。 */
function lastAtOrBefore(xs: readonly number[], x: number): number {
  let lo = 0;
  let hi = xs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** その秒が入っている区間の番号（点の番号）。0 秒より前は先頭の区間。 */
export function segmentAtSec(map: TempoMap, sec: number): number {
  return lastAtOrBefore(segsOf(map).secs, sec);
}

/** そのステップが入っている区間の番号。 */
export function segmentAtStep(map: TempoMap, step: number): number {
  return lastAtOrBefore(segsOf(map).steps, step);
}

/* ── 秒 ↔ ステップ・拍 ─────────────────────────────────────────────────── */

/**
 * 頭から数えたステップ（16 分）の位置 → 秒。小数のステップも、負のステップ（先頭の
 * 区間を手前へ延ばした所）も受け取る。点が 1 つなら `step × 1 ステップの秒` そのもの。
 */
export function secAtStep(map: TempoMap, step: number): number {
  const s = segsOf(map);
  const i = lastAtOrBefore(s.steps, step);
  return s.secs[i] + (step - s.steps[i]) * s.ss[i];
}

/** 秒 → 頭からのステップ（小数）。点が 1 つなら `秒 ÷ 1 ステップの秒` そのもの。 */
export function stepAtSec(map: TempoMap, sec: number): number {
  const s = segsOf(map);
  const i = lastAtOrBefore(s.secs, sec);
  return s.steps[i] + (sec - s.secs[i]) / s.ss[i];
}

/** 拍（4 分音符）の位置 → 秒。 */
export function secAtBeat(map: TempoMap, beat: number): number {
  return secAtStep(map, beat * STEPS_PER_QUARTER);
}

/** 秒 → 拍（4 分音符・小数）。 */
export function beatAtSec(map: TempoMap, sec: number): number {
  return stepAtSec(map, sec) / STEPS_PER_QUARTER;
}

/** その秒のテンポ。点の位置ちょうどは、その点のテンポ（変わった後）。 */
export function bpmAtSec(map: TempoMap, sec: number): number {
  return map[segmentAtSec(map, sec)].bpm;
}

/** その拍のテンポ。 */
export function bpmAtBeat(map: TempoMap, beat: number): number {
  return map[segmentAtStep(map, beat * STEPS_PER_QUARTER)].bpm;
}

/** 並びの中でいちばん速いテンポ。ルーラーの刻み（線が一番詰まる所でも読める間隔）を決めるのに使う。 */
export function fastestBpm(map: TempoMap): number {
  return Math.max(...map.map((p) => p.bpm));
}

/* ── テンポを変えたときの位置（#215 の一般化） ─────────────────────────── */

/**
 * `from` と `to` が、曲の頭から `step` までずっと同じテンポか。区間の切り方（同じ
 * テンポの点が増えた・消えた）は違ってもよい。`step` ちょうどの点は見ない（その点の
 * テンポが変わっても、点の位置の秒は手前の区間だけで決まる）。
 */
export function sameUpTo(from: TempoMap, to: TempoMap, step: number): boolean {
  if (from === to) return true;
  for (const p of [...from, ...to]) {
    const at = p.beat * STEPS_PER_QUARTER;
    if (at >= step) continue;
    if (from[segmentAtStep(from, at)].bpm !== to[segmentAtStep(to, at)].bpm) return false;
  }
  return true;
}

/** 曲全体で秒の数え方が同じ並びか（同じテンポの点が増えた・消えただけなら同じ）。 */
export function sameTiming(a: TempoMap, b: TempoMap): boolean {
  return sameUpTo(a, b, Number.POSITIVE_INFINITY);
}

/**
 * `.mid` などから持ち込むテンポの並びを詰める（#216）。BPM を 40〜240・小数第 2 位に
 * そろえたうえで、前の点と同じテンポになった点は捨てる（秒の数え方は変わらない）。
 * 演奏をそのまま録った MIDI は細かいテンポの揺れを何百も持つことがあり、点の上限
 * （`TEMPO_POINTS_MAX`）に収めるため。位置の順に並べて返す。
 */
export function compactTempos(points: readonly TempoPoint[]): TempoPoint[] {
  // oxlint-disable-next-line no-array-sort
  const sorted = points.filter((p) => Number.isFinite(p.beat) && Number.isFinite(p.bpm)).slice().sort((a, b) => a.beat - b.beat);
  const out: TempoPoint[] = [];
  for (const p of sorted) {
    const bpm = normalizeBpm(p.bpm);
    const last = out.at(-1);
    if (last && roundBeat(p.beat) === last.beat) last.bpm = bpm;
    else if (!last || last.bpm !== bpm) out.push({ beat: roundBeat(Math.max(0, p.beat)), bpm });
  }
  return out;
}

/**
 * `from` のテンポで `sec` 秒の位置と同じ拍に当たる、`to` での秒。クリップの開始位置・
 * ループ区間・再生位置をテンポに付けて動かす（#215 の規則を区間ごとに）。
 *
 * - その位置より手前のテンポが変わっていなければ、秒はそのまま（後ろの区間を変えても、
 *   同じテンポの点を足しても、手前のクリップは 1ulp も動かない）
 * - 点が 1 つどうしなら `秒 × 古いBPM ÷ 新しいBPM`（#215 の `secAtTempo` とビット単位で同じ）
 *
 * 式: 古い区間 i（頭のステップ a、頭の秒 s、テンポ B）の中の位置は、新しい区間 j（頭の
 * ステップ a'、頭の秒 s'、テンポ B'）の中で `s' + ((a − a') × 15 + (sec − s) × B) / B'`。
 * 15 は 1 ステップ × BPM の秒（60 秒 ÷ 4）。区間の頭がそろっていれば（a = a'。同じ区間の
 * テンポを変えたとき）掛けてから割る形になり、比を先に作る誤差が乗らない。
 */
export function moveSec(sec: number, from: TempoMap, to: TempoMap): number {
  if (!Number.isFinite(sec)) return sec;
  const step = stepAtSec(from, sec);
  if (sameUpTo(from, to, step)) return sec;
  const a = segsOf(from);
  const b = segsOf(to);
  const i = lastAtOrBefore(a.secs, sec);
  const j = lastAtOrBefore(b.steps, step);
  return b.secs[j] + ((a.steps[i] - b.steps[j]) * 15 + (sec - a.secs[i]) * from[i].bpm) / to[j].bpm;
}

/* ── 編集 ─────────────────────────────────────────────────────────────── */

/** `i` 番の点のテンポを変えた並び。範囲外の番号なら同じ並び。 */
export function withPointBpm(map: TempoMap, i: number, bpm: number): TempoMap {
  if (!map[i] || !Number.isFinite(bpm)) return map;
  const next = normalizeBpm(bpm);
  if (next === map[i].bpm) return map;
  return map.map((p, k) => (k === i ? { beat: p.beat, bpm: next } : p));
}

/**
 * `beat` に点を足した並び。テンポを省くとその位置の今のテンポ（足しただけでは何も
 * 変わらない）。既に点がある位置・範囲外・上限を超えるときは同じ並び。
 */
export function withPointAdded(map: TempoMap, beat: number, bpm = bpmAtBeat(map, beat)): TempoMap {
  if (!Number.isFinite(beat) || map.length >= TEMPO_POINTS_MAX) return map;
  const at = roundBeat(beat);
  if (at <= 0 || at > BEAT_MAX || map.some((p) => p.beat === at)) return map;
  const i = map.findIndex((p) => p.beat > at);
  const point = { beat: at, bpm: normalizeBpm(bpm) };
  return i < 0 ? [...map, point] : [...map.slice(0, i), point, ...map.slice(i)];
}

/**
 * `i` 番の点を `beat` へ動かした並び。先頭の点（0 拍）は動かせない。両隣の点を越える・
 * 重なる位置へは動かさない（同じ並び）——点の順番が入れ替わると、どの区間のテンポを
 * 掴んでいたのかが分からなくなる。
 */
export function withPointMoved(map: TempoMap, i: number, beat: number): TempoMap {
  if (i <= 0 || i >= map.length || !Number.isFinite(beat)) return map;
  const at = roundBeat(beat);
  if (at === map[i].beat || at <= map[i - 1].beat || (i + 1 < map.length && at >= map[i + 1].beat) || at > BEAT_MAX) return map;
  return map.map((p, k) => (k === i ? { beat: at, bpm: p.bpm } : p));
}

/** `i` 番の点を消した並び。先頭の点は消せない（同じ並び）。 */
export function withPointRemoved(map: TempoMap, i: number): TempoMap {
  if (i <= 0 || i >= map.length) return map;
  return map.filter((_, k) => k !== i);
}

/* ── パターン（ドラム / 打ち込み）の局所の時計 ──────────────────────────── */

/**
 * パターンの頭から数えたステップと、そこから先のテンポ。先頭は 0 ステップ。
 * パターンの打点・ノートはステップ（拍）で置いてあるので、置かれた位置のテンポトラックを
 * パターンの頭から見た形に切り出して、これで秒に開く。テンポの変わり目をまたぐ
 * パターンは、変わり目より後ろの打点が新しいテンポで鳴る（Logic の MIDI と同じ）。
 *
 * 1 つだけ（変わり目をまたがない）なら、今までどおりそのテンポの等間隔。
 */
export type LocalTempo = readonly { step: number; bpm: number }[];

/** 変わり目とパターンの端がこれより近ければ、変わり目は端にあるものとみなす（ステップ）。 */
const LOCAL_EPS = 1e-6;

/**
 * テンポトラックのうち、頭が `anchor` ステップ目にある `steps` ステップのパターンに
 * 掛かる部分。`anchor` は小数でも負でもよい（トリムで頭を詰めたクリップは、パターンの
 * 頭がクリップの左端より手前にある）。
 */
export function localTempo(map: TempoMap, anchor: number, steps: number): LocalTempo {
  const i = segmentAtStep(map, anchor);
  const out: { step: number; bpm: number }[] = [{ step: 0, bpm: map[i].bpm }];
  for (let k = i + 1; k < map.length; k++) {
    const at = map[k].beat * STEPS_PER_QUARTER - anchor;
    if (at >= steps - LOCAL_EPS) break;
    /* 頭がほんの少しだけ点より手前（割り算の誤差）なら、点のテンポから始まるものとする。 */
    if (at <= LOCAL_EPS) out[0] = { step: 0, bpm: map[k].bpm };
    else out.push({ step: at, bpm: map[k].bpm });
  }
  return out;
}

/** 1 つのテンポだけならその BPM、変わり目をまたぐなら null。 */
export function constantBpm(lt: LocalTempo): number | null {
  return lt.length === 1 ? lt[0].bpm : null;
}

/** 同じ時計か。変わり目の位置は誤差（`LOCAL_EPS`）の内なら同じとみなす。 */
export function sameLocalTempo(a: LocalTempo, b: LocalTempo): boolean {
  return (
    a === b ||
    (a.length === b.length && a.every((p, i) => p.bpm === b[i].bpm && Math.abs(p.step - b[i].step) <= LOCAL_EPS))
  );
}

/** パターンの頭からのステップ → パターンの頭からの秒。1 つのテンポなら `step × 1 ステップの秒`。 */
export function localSec(lt: LocalTempo, step: number): number {
  if (lt.length === 1) return step * stepSec(lt[0].bpm);
  let acc = 0;
  let i = 0;
  while (i + 1 < lt.length && lt[i + 1].step <= step) {
    acc += (lt[i + 1].step - lt[i].step) * stepSec(lt[i].bpm);
    i++;
  }
  return acc + (step - lt[i].step) * stepSec(lt[i].bpm);
}

/** パターンの頭からの秒 → ステップ（小数）。`localSec` の逆。 */
export function localStep(lt: LocalTempo, sec: number): number {
  if (lt.length === 1) return sec / stepSec(lt[0].bpm);
  let acc = 0;
  let i = 0;
  while (i + 1 < lt.length) {
    const next = acc + (lt[i + 1].step - lt[i].step) * stepSec(lt[i].bpm);
    if (next > sec) break;
    acc = next;
    i++;
  }
  return lt[i].step + (sec - acc) / stepSec(lt[i].bpm);
}

/** ログに出す形。`120BPM`、変わり目をまたぐなら `120→60BPM`。 */
export function localTempoLabel(lt: LocalTempo): string {
  return `${lt.map((p) => p.bpm).join("→")}BPM`;
}

/**
 * パターンの頭の位置（頭からのステップ・小数）。クリップの左端（`offset` 秒）が
 * テンポトラックの上で何ステップ目かから、トリムで詰めた分（`trimSec`。パターンの
 * 頭からの秒で、ストレッチの伸びは外したもの）を引く。トリムしていなければ左端そのもの。
 *
 * 詰めた分のステップ数は、その音を作った時計（`rendered`）で数える。テンポトラックが
 * 変わった直後（作り直しが載る前）は、詰めた秒は前の時計のものなので、今のテンポで
 * 数え直すと頭がずれる。作った時計が分からないとき（保存から読み直すとき）は、保存の
 * トリムは「今の位置で作り直した後の秒」（`settledTrim`）なので、パターンの頭は
 * タイムラインの `offset − trimSec` 秒そのもの。
 */
export function patternAnchor(
  map: TempoMap,
  offset: number,
  trimSec: number,
  rendered: LocalTempo | null,
): number {
  if (!(trimSec > 0)) return stepAtSec(map, offset);
  if (rendered) return stepAtSec(map, offset) - localStep(rendered, trimSec);
  /* 頭がタイムラインの 0 秒より前でも、先頭の区間を手前へ延ばして数える（`localTempo` と同じ）。 */
  return stepAtSec(map, offset - trimSec);
}
