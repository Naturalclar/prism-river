/**
 * 再生位置への追従（#154）。Logic の Catch と同じく、プレイヘッドが表示範囲の
 * 右端付近まで来たら1画面ぶんページ送りし、左へ外れた（ループの折り返し・
 * シーク）ら見える位置へ戻す。DOM に触らない純粋な計算だけをここに置く。
 */

/** 右端の手前この幅に入ったらページ送りする。送った後もプレイヘッドは左端からこの幅の所に置く。 */
export const CATCH_EDGE_PX = 40;

/** 狭い画面で端の帯が表示幅を食い尽くさないように、幅の 1/4 で頭打ちにする。 */
export function catchEdge(width: number): number {
  return Math.min(CATCH_EDGE_PX, width / 4);
}

/** プレイヘッド x（コンテンツ座標の px）が、追従しなくてよい範囲（右端の帯を除いた表示範囲）にあるか。 */
export function inCatchView(x: number, left: number, width: number): boolean {
  return x >= left && x <= left + width - catchEdge(width);
}

/**
 * x を見せるための新しい scrollLeft。動かさなくてよい（または動かせない）ときは null。
 * `max` はスクロールできる上限（scrollWidth - clientWidth）。
 */
export function catchLeft(x: number, left: number, width: number, max: number): number | null {
  if (inCatchView(x, left, width)) return null;
  const next = Math.max(0, Math.min(max, x - catchEdge(width)));
  /* 末尾まで送り切っている等で値が変わらないなら、毎フレーム書き込まない。 */
  return Math.abs(next - left) < 1 ? null : next;
}
