/**
 * トラックの並べ替え（#254）の計算。DOM にも Engine にも依存しない純粋関数。
 *
 * 位置の言い方が 2 つあるので、取り違えないよう名前を分ける。
 * - 「すき間」（slot）: 行と行のあいだ。0 は先頭の上、count は末尾の下。ドラッグ中に
 *   挿入位置の線を出す所で、行が n 本ならすき間は n + 1 個ある
 * - 「番号」（index）: 並べ替えた後の配列の中の位置。0 〜 count − 1
 * 自分より下のすき間へ落とすと、自分が抜けたぶん番号は 1 つ詰まる——ここを
 * 呼び出し側（ドラッグ・キー・メニュー）ごとに書くと 1 つずれるので、ここに閉じる。
 */

/**
 * 縦位置 `y`（1 行目の上端からの px）に一番近いすき間。行の上半分なら上、下半分なら下。
 * 列の外へ引いても先頭 / 末尾に留まる。
 */
export function slotAt(y: number, rowHeight: number, count: number): number {
  if (!(rowHeight > 0) || !Number.isFinite(y) || count <= 0) return 0;
  return Math.max(0, Math.min(count, Math.round(y / rowHeight)));
}

/**
 * `from` 番の行をすき間 `slot` へ落としたときの、移動後の番号。
 * 自分のすぐ上・すぐ下のすき間は「動かさない」なので `from` がそのまま返る。
 */
export function slotToIndex(from: number, slot: number, count: number): number {
  if (!inRange(from, count)) return from;
  const s = Math.max(0, Math.min(count, Math.trunc(slot)));
  return s > from ? s - 1 : s;
}

/** 番号を 0 〜 count − 1 に収める。端より先への指定（先頭で「上へ」など）は端に留める。 */
export function clampIndex(to: number, count: number): number {
  if (count <= 0 || !Number.isFinite(to)) return 0;
  return Math.max(0, Math.min(count - 1, Math.trunc(to)));
}

/**
 * `from` 番の要素を `to` 番へ動かした新しい配列。他の要素どうしの順番は変えない。
 * 動かない指定（同じ番号・範囲外の `from`）では**同じ配列**を返すので、
 * 呼び出し側は `===` で「何も変わらなかった」を見分けられる。
 */
export function moveItem<T>(items: readonly T[], from: number, to: number): readonly T[] {
  if (!inRange(from, items.length)) return items;
  const dest = clampIndex(to, items.length);
  if (dest === from) return items;
  const next = items.slice();
  const [item] = next.splice(from, 1);
  next.splice(dest, 0, item);
  return next;
}

function inRange(i: number, count: number): boolean {
  return Number.isInteger(i) && i >= 0 && i < count;
}
