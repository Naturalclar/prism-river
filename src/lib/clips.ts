/**
 * クリップの置き方の計算（#255）。1 本のトラックは「音声（ソース）の一覧」と「クリップの
 * 並び」を持ち、クリップは「どのソースの / どこからどこまでを / タイムラインのどこに /
 * どんなフェードで」鳴らすかだけを持つ。ソースは参照で共有するので、分割しても PCM は
 * 増えない。テイク（#162）はソースそのもので、コンプ（#258）は「区間ごとに別のソースを
 * 指すクリップの並び」になる——専用の形は持たない。
 *
 * ここはソースの中身（AudioBuffer）を知らない。長さ（秒）と置き方の数だけを扱うので、
 * DOM にも Web Audio にも依存せず vitest からそのまま叩ける。
 *
 * **録音テイクの仮クリップ（`lib/rectake.ts` の `RecTake`）とは別物。**
 */

import { clamp } from "./time";
import { MIN_CLIP } from "./trim";

/**
 * クリップの置き方。`offset` はタイムライン上の秒、`trimStart` / `trimEnd` はソースの
 * バッファの中の秒（非破壊のトリム）、フェードはクリップの実効長に対する秒。
 */
export type ClipPlace = {
  offset: number;
  trimStart: number;
  trimEnd: number;
  fadeIn: number;
  fadeOut: number;
};

/**
 * ソースが録られた位置（#255）。「バッファの `trimStart` 秒目が、タイムラインの `offset`
 * 秒に録れていた」という対応。テイクを差し替えるときの基準で、差し替えても伴奏との
 * タイミングが保たれるのはこれがあるから。
 */
export type Anchor = { offset: number; trimStart: number };

/** 置き方の 5 つの値だけを写す（ノードや参照を持つクリップから値を抜くとき）。 */
export function placeOf(p: ClipPlace): ClipPlace {
  return { offset: p.offset, trimStart: p.trimStart, trimEnd: p.trimEnd, fadeIn: p.fadeIn, fadeOut: p.fadeOut };
}

/** 実効長（秒）。 */
export function lengthOf(p: ClipPlace): number {
  return p.trimEnd - p.trimStart;
}

/** タイムライン上の終端（秒）。 */
export function endOf(p: ClipPlace): number {
  return p.offset + (p.trimEnd - p.trimStart);
}

/**
 * タイムラインの `at` 秒でクリップを 2 つに分ける（#255）。足すと元と同じ範囲になる:
 * 前半は `[trimStart, cut)`、後半は `[cut, trimEnd)`。
 *
 * - 頭のフェードは前半に、尻のフェードは後半に残す。前半・後半の長さを超えるぶんは
 *   詰める（フェードが分割点をまたいでいたときだけ、その部分の音が変わる）
 * - `sampleRate` を渡すと、切る位置をバッファのサンプルの境目に丸める。前半の終わりと
 *   後半の頭が同じサンプルの境目になるので、つなぎ目で 1 サンプルの重なりや欠けが
 *   起きない（分割しただけなら書き出しが一致する）
 * - どちらかが `min`（最短長）より短くなる位置・クリップの外では分けない（null）
 */
export function splitPlace(p: ClipPlace, at: number, sampleRate?: number, min = MIN_CLIP): [ClipPlace, ClipPlace] | null {
  if (!Number.isFinite(at)) return null;
  let cut = p.trimStart + (at - p.offset);
  if (sampleRate && sampleRate > 0) cut = Math.round(cut * sampleRate) / sampleRate;
  /* 浮動小数の丸めで最短長ぎりぎりが割れないよう、比べるときだけ 1µs の逃げを見る。 */
  if (cut - p.trimStart < min - 1e-6 || p.trimEnd - cut < min - 1e-6) return null;
  const left = cut - p.trimStart;
  const right = p.trimEnd - cut;
  return [
    { offset: p.offset, trimStart: p.trimStart, trimEnd: cut, fadeIn: Math.min(p.fadeIn, left), fadeOut: 0 },
    { offset: p.offset + left, trimStart: cut, trimEnd: p.trimEnd, fadeIn: 0, fadeOut: Math.min(p.fadeOut, right) },
  ];
}

/**
 * クリップが指すソースを差し替えたときの置き方（#255 の「テイクの切り替えはクリップ単位」）。
 *
 * タイムライン上の範囲（`offset` と実効長）とフェードはそのまま、バッファの中の範囲だけを
 * 2 つのソースの録った位置の差で読み替える。クリップを動かしていても、その動かした量は
 * 差し替え先にもそのまま掛かる（差し替え先も、元の録った位置から同じだけずれて鳴る）。
 *
 * 差し替え先がその範囲を録っていない（読み替えた範囲がバッファの外に出る）なら null
 * ——選べない。`toLength` は差し替え先のバッファの長さ（秒）。`eps` はバッファの長さが
 * サンプル数に丸まるぶんの逃げ。
 */
export function retarget(p: ClipPlace, from: Anchor, to: Anchor, toLength: number, eps = 1e-3): ClipPlace | null {
  /* 差し替え先のバッファの位置 = 元のバッファの位置 + d。 */
  const d = from.offset - from.trimStart - (to.offset - to.trimStart);
  const trimStart = p.trimStart + d;
  const trimEnd = p.trimEnd + d;
  if (trimStart < -eps || trimEnd > toLength + eps) return null;
  const s = clamp(trimStart, 0, toLength);
  return { ...placeOf(p), trimStart: s, trimEnd: clamp(trimEnd, s, toLength) };
}

/**
 * 再生（または書き出し）を `from` 秒から始めるときに、クリップごとに鳴らすもの（#255）。
 * 再生と書き出しはどちらもこれを通す——別々に数えると、片方だけ直して音がずれる。
 *
 * - `at`: 鳴り出すタイムライン上の秒（`from` 以降）
 * - `skip`: クリップの頭から読み飛ばす秒（`from` がクリップの途中なら正）
 * - `start`: バッファの中で読み始める秒（`trimStart + skip`）
 * - `dur`: 鳴らす長さ（実効長 − `skip`）
 *
 * もう終わっているクリップ（`from` が終端以降）は入れない。並びは渡した順のまま、
 * `index` は渡した配列の番号。重なったクリップは両方鳴らす（足し算）。
 */
export type ClipPlay = { index: number; at: number; skip: number; start: number; dur: number };

export function clipPlays(places: readonly ClipPlace[], from: number): ClipPlay[] {
  const out: ClipPlay[] = [];
  places.forEach((p, index) => {
    const eff = p.trimEnd - p.trimStart;
    const skip = Math.max(0, from - p.offset);
    if (!(eff > 0) || skip >= eff) return;
    out.push({ index, at: p.offset + skip, skip, start: p.trimStart + skip, dur: eff - skip });
  });
  return out;
}

/**
 * 並びの中で、タイムラインの `at` 秒にかかっているクリップの番号（無ければ -1）。
 * 頭ちょうどは含め、終端ちょうどは含めない。重なっていれば後ろ（上に描かれる側）。
 */
export function clipAt(places: readonly ClipPlace[], at: number): number {
  for (let i = places.length - 1; i >= 0; i--) {
    const p = places[i];
    if (at >= p.offset && at < endOf(p)) return i;
  }
  return -1;
}

/**
 * ソースのバッファが別の長さに作り直されたとき（ストレッチの掛け直し・パターンの作り直し）に、
 * そのソースを指すクリップの置き方を新しい長さへ比例させる。
 *
 * バッファの中の秒（トリム・フェード）は長さの比で伸縮する。タイムライン上の位置は、
 * 並びの中でいちばん前のクリップの頭を動かさずに、そこからの距離を同じ比で伸縮する——
 * 1 つのクリップならその頭はそのまま（#25 のストレッチと同じ動き）、分割したクリップは
 * つなぎ目が離れも重なりもしない（前半が伸びたぶん後半が後ろへずれる）。
 *
 * `lengths` はクリップごとの `[古い長さ, 新しい長さ]`（作り直していないソースのクリップは
 * null）。掛け算は `rescaleSeconds` と同じ順（先に掛けてから割る）。
 */
export function rescalePlaces(places: readonly ClipPlace[], lengths: readonly ([number, number] | null)[]): ClipPlace[] {
  const resized = (i: number) => {
    const l = lengths[i];
    return l !== null && l !== undefined && l[0] > 0 && l[0] !== l[1];
  };
  const moving = places.filter((_, i) => resized(i));
  if (!moving.length) return places.map(placeOf);
  const anchor = Math.min(...moving.map((p) => p.offset));
  return places.map((p, i) => {
    const l = lengths[i];
    if (!resized(i) || !l) return placeOf(p);
    const [from, to] = l;
    const fit = (sec: number) => (sec * to) / from;
    const trimStart = clamp(fit(p.trimStart), 0, to);
    const trimEnd = clamp(fit(p.trimEnd), trimStart, to);
    const eff = trimEnd - trimStart;
    const fadeIn = clamp(fit(p.fadeIn), 0, eff);
    return {
      /* 頭のクリップ（anchor）は引き算と足し算を通さずにそのまま残す（丸めで動かさない）。 */
      offset: p.offset === anchor ? p.offset : Math.max(0, anchor + fit(p.offset - anchor)),
      trimStart,
      trimEnd,
      fadeIn,
      fadeOut: clamp(fit(p.fadeOut), 0, Math.max(0, eff - fadeIn)),
    };
  });
}

/**
 * `[start, end)` にかかるクリップを切り詰めた並び（#255 のパンチイン。#258 で
 * 「テイクレーンで区間を選び直すと、前のクリップを切り詰めて置き換える」に使う）。
 *
 * 区間の外のクリップはそのまま、区間に収まるクリップは外し、区間をまたぐクリップは
 * 外側の部分だけを残す（両側にはみ出すなら 2 つ）。切った側のフェードは外し、残った
 * 側のフェードは長さに収める。1 サンプルにも満たない切れ端（1µs 未満）は残さない。
 * `index` は元の並びの番号で、並びの順は元のまま（2 つに分かれたら前側が先）。
 */
export function carve(places: readonly ClipPlace[], start: number, end: number): { index: number; place: ClipPlace }[] {
  const out: { index: number; place: ClipPlace }[] = [];
  places.forEach((p, index) => {
    const e = endOf(p);
    if (!(end > start) || e <= start || p.offset >= end) {
      out.push({ index, place: placeOf(p) });
      return;
    }
    const head = start - p.offset;
    if (head > 1e-6) {
      out.push({ index, place: { offset: p.offset, trimStart: p.trimStart, trimEnd: p.trimStart + head, fadeIn: Math.min(p.fadeIn, head), fadeOut: 0 } });
    }
    const tail = e - end;
    if (tail > 1e-6) {
      out.push({ index, place: { offset: end, trimStart: p.trimEnd - tail, trimEnd: p.trimEnd, fadeIn: 0, fadeOut: Math.min(p.fadeOut, tail) } });
    }
  });
  return out;
}

/**
 * 「使っていない」ソースの番号。どのクリップからも指されていないもの（#258 の
 * 「使っているテイク以外をすべて削除」の読み替え）。`used` はクリップが指すソースの番号。
 */
export function unusedSources(count: number, used: readonly number[]): number[] {
  const seen = new Set(used);
  return Array.from({ length: count }, (_, i) => i).filter((i) => !seen.has(i));
}
