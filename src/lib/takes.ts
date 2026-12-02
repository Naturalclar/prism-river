/**
 * 録音テイク（#162）。1本のトラックが音声を複数持ち、そのうち1つだけを鳴らす。
 *
 * **`lib/rectake.ts` の `RecTake` とは別物。** あちらは録音中にだけ出す仮クリップ
 * （停止してデコードが済んだら捨てる）で、こちらはトラックに残り続ける音声。
 *
 * 持ち方: 使っているテイクの中身は**トラック直下に展開したまま**にする。再生・
 * 書き出し・波形・スナップは従来どおりトラックのフィールドを読むだけでよく、
 * テイクを意識するのは切り替えの瞬間だけになる。使っていないテイクは
 * `takes` に退避しておき、使っているテイクの枠は `null` を置く——同じ値を
 * 2か所に持たないので、退避側の古い写しを読んでしまう事故が型で防げる。
 *
 * DOM にも Web Audio にも依存しないので vitest からそのまま叩ける。
 */

/** `T` はテイクごとに持つフィールドの束。ホストはそれを直下に展開して持つ。 */
export type TakeHost<T> = T & {
  /** 全テイクの枠。`takeIndex` の枠だけ `null`（中身はホスト直下にある）。 */
  takes: (T | null)[];
  /** いま使っているテイクの番号（0 始まり）。 */
  takeIndex: number;
};

function pick<T extends object>(src: T, keys: readonly (keyof T)[]): T {
  const out = {} as T;
  for (const k of keys) out[k] = src[k];
  return out;
}

function put<T extends object>(dst: T, src: T, keys: readonly (keyof T)[]): void {
  for (const k of keys) dst[k] = src[k];
}

/**
 * `index` のテイクに切り替える。今のテイクは退避する。
 * 範囲外・同じ番号なら何もせず false。
 */
export function swapTake<T extends object>(
  host: TakeHost<T>,
  index: number,
  keys: readonly (keyof T)[],
): boolean {
  const next = host.takes[index];
  if (!next || index === host.takeIndex) return false;
  host.takes[host.takeIndex] = pick<T>(host, keys);
  put<T>(host, next, keys);
  host.takes[index] = null;
  host.takeIndex = index;
  return true;
}

/** 新しいテイクを末尾に足して、それを使う。足した番号を返す。 */
export function addTake<T extends object>(
  host: TakeHost<T>,
  take: T,
  keys: readonly (keyof T)[],
): number {
  host.takes[host.takeIndex] = pick<T>(host, keys);
  put<T>(host, take, keys);
  host.takes.push(null);
  host.takeIndex = host.takes.length - 1;
  return host.takeIndex;
}

/** 使っているテイク `index` を消したときに切り替える先。直前、先頭なら次。 */
export function takeAfterDrop(index: number): number {
  return index > 0 ? index - 1 : 1;
}

/**
 * `index` のテイクを消す。最後の1つは消せない（音の無いトラックは作らない——
 * それはトラックの削除）。使っているテイクを消したら、直前のテイク（先頭を
 * 消したなら次）に切り替える。消したテイクを返す（消せなければ null）——
 * 呼び出し側が取っておけば `insertTake()` で戻せる（#188）。
 */
export function dropTake<T extends object>(
  host: TakeHost<T>,
  index: number,
  keys: readonly (keyof T)[],
): T | null {
  if (host.takes.length <= 1 || !Number.isInteger(index)) return null;
  if (index < 0 || index >= host.takes.length) return null;
  if (index === host.takeIndex) swapTake(host, takeAfterDrop(index), keys);
  const [dropped] = host.takes.splice(index, 1);
  if (host.takeIndex > index) host.takeIndex--;
  return dropped ?? null;
}

/**
 * 退避した状態のテイクを `index` 番目へ差し込む（消したテイクを戻す・#188）。
 * 使っているテイクは変えない。`index` が末尾より先なら末尾に足す。
 * 何件か戻すときは、元の番号の小さい順に呼ぶと元の並びになる。
 */
export function insertTake<T extends object>(host: TakeHost<T>, index: number, take: T): number {
  const at = Math.max(0, Math.min(Math.trunc(index), host.takes.length));
  host.takes.splice(at, 0, take);
  if (host.takeIndex >= at) host.takeIndex++;
  return at;
}

/**
 * 全テイクを番号順に。使っているテイクはホスト自身を返すので、書き換えると
 * そのままホストに効く。保存・メモリ集計・一括の書き換え用。
 */
export function eachTake<T extends object>(host: TakeHost<T>): T[] {
  return host.takes.map((t) => t ?? host);
}

/**
 * 使っているテイクだけを残して、他を全部消す。消したテイクを、元の番号と
 * 一緒に番号の小さい順で返す（`insertTake()` で戻せる・#188）。
 */
export function keepOnlyActive<T extends object>(host: TakeHost<T>): { take: T; index: number }[] {
  const dropped: { take: T; index: number }[] = [];
  host.takes.forEach((take, index) => {
    if (take) dropped.push({ take, index });
  });
  host.takes = [null];
  host.takeIndex = 0;
  return dropped;
}
