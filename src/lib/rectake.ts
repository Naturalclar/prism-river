/**
 * 録音中の仮クリップ（#63）。停止してデコードが終わるまでトラックは現れないので、
 * その間「いま、どこに、鳴っている音が録れているか」を見せるための入れ物。
 *
 * **波形の正確さは狙っていない。** 値は `AnalyserNode` をフレームごとに読んだ
 * ものなので、フレーム間（約16ms）の瞬間的なピークは取りこぼす。正確な波形は
 * 停止後のデコードで `computePeaks()` から出るので、こちらは差し替えて捨てる。
 *
 * DOM に依存しないので vitest からそのまま叩ける（`lib/` の他と同じ方針）。
 */

/** 1列ぶんの時間（秒）。20ms は 60fps の1フレームより粗く、取りこぼしが出にくい。 */
export const TAKE_SLICE = 0.02;

export type RecTake = {
  /** タイムライン上の開始位置（秒）。録り始めた位置で、動かない。 */
  at: number;
  /**
   * 録音の頭のうち、`at` より手前にあたる長さ（秒）。普段は 0。
   * 仮クリップにも本物にも出さない（`takeSpan()` がトリムで切る）。
   */
  lead: number;
  /** ここまでに録れた長さ（秒）。`lead` のぶんは含まない。 */
  dur: number;
  /** `TAKE_SLICE` ごとの振幅（0〜1）。長さは容量で、有効なのは dur までぶん。 */
  amp: Float32Array;
};

/**
 * `at` はクリップを置くタイムライン位置。`lead` は、録音がそれより何秒早く
 * 回り始めたか。録音と同時に始めた再生（#147）は少し先の時刻に予約されるので、
 * 音が鳴り出す（＝`at` に着く）までの予約ぶんが録音の頭に余分に入る。
 */
export function emptyTake(at: number, lead = 0): RecTake {
  /* 4秒ぶんから始めて、足りなくなったら倍にする。 */
  return { at, lead, dur: 0, amp: new Float32Array(Math.ceil(4 / TAKE_SLICE)) };
}

/**
 * 録り終えたバッファ（長さ `duration` 秒）を置く位置と、頭のトリム。
 * `lead` のぶんを非破壊のトリムで切って、聴いていた音と同じ位置に揃える。
 * `minClip` は残す最短の実効長（`lib/trim.ts` の `MIN_CLIP`）。`lead` より
 * 短い録音でも、長さ 0 のクリップにはしない。
 */
export function takeSpan(
  take: RecTake,
  duration: number,
  minClip: number,
): { offset: number; trimStart: number } {
  return { offset: take.at, trimStart: Math.max(0, Math.min(take.lead, duration - minClip)) };
}

/**
 * サイクル録音（#166）の1周。ループ再生しながら録ると、録音は1本のまま回り続け、
 * 再生だけが区間の終わりで頭へ折り返す。その折り返しごとに1周として区切る。
 *
 * `from` / `to` は**録音の頭からの秒**（＝デコードしたバッファの中の位置）。
 * 折り返しでは再生が予約ぶん（数十ms）止まるので、前の周の `to` と次の周の
 * `from` の間にはその隙間がある——どちらの周にも入れない（何も聴こえていない間の音）。
 */
export type RecPass = {
  /** タイムライン上の開始位置（秒）。1周目は録り始めた位置、2周目以降は区間の頭。 */
  at: number;
  /** この周の音が始まる位置。1周目は `RecTake.lead` と同じ意味。 */
  from: number;
  /** 折り返した位置。まだ回っている（＝最後の）周は null。 */
  to: number | null;
};

/** 止めた時点で録りかけだった周を残す最短の長さ（秒）。これより短ければ捨てる。 */
export const MIN_PASS = 1;

/** 残す周の上限。短い区間を回し続けたときに、テイクが際限なく増えないように。 */
export const MAX_PASSES = 32;

/** 1周を足す。上限を超えたら古い周から捨てる（聴き比べたいのは新しいほう）。 */
export function pushPass(passes: RecPass[], closedAt: number, next: RecPass): void {
  const last = passes[passes.length - 1];
  if (last) last.to = closedAt;
  passes.push(next);
  while (passes.length > MAX_PASSES) passes.shift();
}

export type PassSpan = {
  /** タイムライン上の位置（秒）。 */
  offset: number;
  /** バッファ内の範囲（秒）。 */
  from: number;
  to: number;
  /** 折り返しまで録り切った周か。止めたときに回っていた周は false。 */
  complete: boolean;
};

/**
 * 録り終えたバッファ（長さ `duration` 秒）を、周ごとの範囲に分ける。
 *
 * - 範囲はバッファに収める。短すぎて音が残らない周（`minClip` 未満）は出さない
 * - 止めたときに録りかけだった最後の周は、`MIN_PASS` より短ければ捨てる。
 *   ただし他に周が無ければ残す（録ったものを空にしない）
 * - 1周しか無いときの結果は `takeSpan()` と同じ位置になる
 */
export function passSpans(passes: RecPass[], duration: number, minClip: number): PassSpan[] {
  const spans: PassSpan[] = [];
  for (const p of passes) {
    const to = Math.min(p.to ?? duration, duration);
    const from = Math.max(0, Math.min(p.from, to - minClip));
    if (to - from < minClip) continue;
    spans.push({ offset: p.at, from, to, complete: p.to !== null });
  }
  const last = spans[spans.length - 1];
  if (spans.length > 1 && last && !last.complete && last.to - last.from < MIN_PASS) spans.pop();
  return spans;
}

/**
 * 使うテイクにする周（`passSpans()` の結果の番号）。最後まで録り切った周のうち
 * いちばん新しいもの。録り切った周が無ければ最後の周。
 */
export function chosenPass(spans: PassSpan[]): number {
  for (let i = spans.length - 1; i >= 0; i--) if (spans[i].complete) return i;
  return spans.length - 1;
}

function grown(src: Float32Array, need: number): Float32Array {
  let n = Math.max(1, src.length);
  while (n <= need) n *= 2;
  const next = new Float32Array(n);
  next.set(src);
  return next;
}

/**
 * 経過時間（録り始めからの秒）とそのときの振幅を書き込む。
 *
 * `elapsed` は**オーディオ時計で測った値**を渡すこと。rAF は裏に回ると間引かれる
 * ので、フレーム数で数えると仮クリップだけ尺が縮み、停止後に現れる本物と
 * 食い違う。
 */
export function growTake(take: RecTake, elapsed: number, amp: number): void {
  /* 巻き戻りと停滞は無視（時計の分解能によっては同じ値が続けて来る）。 */
  if (!(elapsed > take.dur)) return;
  const from = Math.floor(take.dur / TAKE_SLICE);
  const to = Math.floor(elapsed / TAKE_SLICE);
  if (to >= take.amp.length) take.amp = grown(take.amp, to);
  /* フレームが飛んだぶんも同じ値で埋める。0 のまま残すと、描画の取りこぼしが
     「無音の隙間」に見えてしまう——無音区間こそがこの表示で一番読ませたい
     情報なので、偽の隙間は出さない。 */
  for (let i = from; i <= to; i++) take.amp[i] = Math.max(take.amp[i], amp);
  take.dur = elapsed;
}

/** 開始からの秒に対応する振幅。範囲外は 0（まだ録れていない＝描かない）。 */
export function takeAmpAt(take: RecTake, sec: number): number {
  if (sec < 0 || sec >= take.dur) return 0;
  return take.amp[Math.floor(sec / TAKE_SLICE)] ?? 0;
}

/**
 * `AnalyserNode.getByteTimeDomainData()` のバイト列からピーク振幅（0〜1）を出す。
 * メーターの `rms()` と違いピークを採るのは、細かい立ち上がりを潰さずに
 * 「音が入っているか」を見せたいため。
 */
export function peakOfBytes(buf: Uint8Array): number {
  let peak = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = Math.abs(buf[i] - 128) / 128;
    if (v > peak) peak = v;
  }
  return peak;
}
