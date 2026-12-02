/**
 * クリップ移動のスナップ計算（#66）。DOM に依存しない純粋関数。
 *
 * スナップ点の収集（他トラックの開始 / 終端、0 秒）は Engine 側の仕事で、
 * ここは「候補のオフセットを、しきい値内で最も近いスナップ点に吸着させる」だけ。
 *
 * 拍の格子（#212）も同じ関数に通す。格子は曲の端まで並ぶので全部は渡さず、
 * 動かしている端の近くの線だけを `gridTargetsNear` で拾って候補に足す。
 */

/** しきい値のピクセル数。秒に直すのは呼び出し側（`SNAP_PX / pxPerSec`）。
    ズームインするほど精密になる（DAW の慣習どおり）。 */
export const SNAP_PX = 8;

export type SnapResult = {
  offset: number;
  /** 吸着したスナップ点（秒）。吸着しなかったら null。 */
  snapped: number | null;
};

/**
 * 自分の左端（offset）と右端（offset + duration）の両方を候補にし、
 * しきい値内で最もずれの小さい合わせ方を採る。右端合わせで offset が
 * 負になる組み合わせ（自分より短い位置に終端を合わせる）は捨てる。
 */
export function snapOffset(
  offset: number,
  duration: number,
  targets: readonly number[],
  thresholdSec: number,
): SnapResult {
  type Best = { offset: number; dist: number; point: number };
  let best: Best | null = null;
  const consider = (candidate: number, dist: number, point: number) => {
    if (candidate < 0 || dist > thresholdSec) return;
    if (!best || dist < best.dist) best = { offset: candidate, dist, point };
  };
  for (const p of targets) {
    consider(p, Math.abs(offset - p), p); /* 左端を p に */
    consider(p - duration, Math.abs(offset + duration - p), p); /* 右端を p に */
  }
  /* クロージャ内の代入は TS のフロー解析が追わないので、ここで明示して読む。 */
  const hit = best as Best | null;
  return hit ? { offset: hit.offset, snapped: hit.point } : { offset, snapped: null };
}

export type EdgeSnapResult = {
  /** スナップ後の位置（秒・タイムライン上）。 */
  at: number;
  /** 吸着したスナップ点（秒）。吸着しなかったら null。 */
  snapped: number | null;
};

/**
 * トリム（長さ変更）のスナップ（#84）。
 *
 * 移動の `snapOffset` は自分の左右端の2候補から選ぶが、トリムは**掴んでいる端
 * そのもの**が唯一の候補なので、単純に最も近いスナップ点へ寄せるだけでよい。
 *
 * 引数も戻り値もタイムライン上の秒。バッファ内の時刻との変換は呼び出し側
 * （Engine）の仕事——`timeline = offset + (sec - trimStart)` で、この式は
 * 左端（offset が連動する）でも右端でも同じ形になる。
 */
export function snapEdge(
  at: number,
  targets: readonly number[],
  thresholdSec: number,
): EdgeSnapResult {
  let best: { point: number; dist: number } | null = null;
  for (const p of targets) {
    const dist = Math.abs(at - p);
    if (dist > thresholdSec) continue;
    if (!best || dist < best.dist) best = { point: p, dist };
  }
  return best ? { at: best.point, snapped: best.point } : { at, snapped: null };
}

/**
 * 格子の線に吸い付く幅を、線の間隔の何分の 1 までに抑えるか（#212）。
 *
 * ズームによっては格子の線が 6px おきまで詰まる。そこへ左右 8px（`SNAP_PX`）で
 * 吸い付かせると、どこに置いても必ずどれかの線に乗る＝常に格子へ丸めるのと同じに
 * なり、「しきい値の中だけ吸着する」という決めごとが崩れる。線と線の間の半分は
 * 必ず自由に置けるよう、片側の幅を間隔の 1/4 までにする。
 */
const GRID_REACH_RATIO = 4;

/** 格子の線に吸い付く幅（秒）。ふだんは `thresholdSec` そのまま、線が詰まるズームでだけ狭まる。 */
export function gridReachSec(intervalSec: number, thresholdSec: number): number {
  return Math.min(thresholdSec, intervalSec / GRID_REACH_RATIO);
}

/**
 * `at`（秒）から `reachSec` 以内にある格子の時刻を返す（#212）。格子は 0 秒から
 * `intervalSec` おき。見るのは `at` を挟む前後の 2 本だけで、曲全体は数えない。
 *
 * 時刻は「番号 × 間隔」で出す（足し込むと長尺で誤差が積もり、小節の頭ちょうどに
 * 乗らなくなる）。間隔や幅が 0 以下・数でないときは空。
 */
export function gridTargetsNear(at: number, intervalSec: number, reachSec: number): number[] {
  if (!Number.isFinite(at) || !(intervalSec > 0) || !(reachSec >= 0)) return [];
  const lo = Math.max(0, Math.floor(at / intervalSec));
  const out: number[] = [];
  for (const i of [lo, lo + 1]) {
    const p = i * intervalSec;
    if (Math.abs(at - p) <= reachSec) out.push(p);
  }
  return out;
}
