/**
 * クリップ移動のスナップ計算（#66）。DOM に依存しない純粋関数。
 *
 * スナップ点の収集（他トラックの開始 / 終端、0 秒）は Engine 側の仕事で、
 * ここは「候補のオフセットを、しきい値内で最も近いスナップ点に吸着させる」だけ。
 *
 * 拍の格子（#212）も同じ関数に通す。格子は曲の端まで並ぶので全部は渡さず、
 * 動かしている端の近くの線だけを `gridTargetsNear` で拾って候補に足す。
 */

import { secAtStep, stepAtSec, type TempoMap } from "./tempomap";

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
 * 格子はルーラーに見える一番細かい線で、4/4 では約 15.5px（ラベルの最小間隔 62px の
 * 1/4）まで詰まる。そこへ左右 8px（`SNAP_PX`）で吸い付かせると、線と線の間のどこに
 * 置いても必ずどちらかの線に乗る＝常に格子へ丸めるのと同じになり、「しきい値の中だけ
 * 吸着する」という決めごとが崩れる。線の間隔が 32px より狭いズーム（15.5〜32px）では
 * 片側の幅を間隔の 1/4 までにして、線と線の間の半分は必ず自由に置けるようにする。
 */
const GRID_REACH_RATIO = 4;

/** 格子の線に吸い付く幅（秒）。ふだんは `thresholdSec` そのまま、線が詰まるズームでだけ狭まる。 */
export function gridReachSec(intervalSec: number, thresholdSec: number): number {
  return Math.min(thresholdSec, intervalSec / GRID_REACH_RATIO);
}

/**
 * `at`（秒）から `reachSec` 以内にある格子の時刻を返す（#212）。格子は 0 秒から
 * `unitSec × unitsPerLine` おき。見るのは `at` に一番近い線とその両隣だけで、
 * 曲全体は数えない。
 *
 * 拍の格子では `unitSec` に 16 分の秒、`unitsPerLine` に線の間隔のステップ数
 * （`snapGridSteps`）を渡す。時刻は `(線の番号 × ステップ数) × 16 分の秒` で出す:
 * - 足し込まない（長尺で誤差が積もる）
 * - 整数どうしを先に掛ける。ルーラーの線と小節の頭（`lib/bars.ts` の `secAt`）は
 *   「頭から数えたステップ番号 × 16 分の秒」なので、同じ式にすればビット単位で一致する。
 *   間隔を先に秒へ直して `番号 × 間隔` とすると、3/4 や 6/8 の 12 ステップ、7/8 の
 *   14 ステップのように 2 の累乗でない間隔で 1ulp ずれることがある（#219）
 *
 * テンポが途中で変わる曲（#216）では `unitSec` の代わりにテンポトラックを渡す。線は
 * 区間ごとの間隔で並び、時刻は `secAtStep(並び, 線の番号 × ステップ数)`——ルーラーの線
 * （`lib/bars.ts` の `secOfStep`）と同じ式で、変わり目の点の上の線はその点の秒そのもの。
 *
 * 間隔や幅が 0 以下・数でないときは空。
 */
export function gridTargetsNear(
  at: number,
  unit: number | TempoMap,
  reachSec: number,
  unitsPerLine = 1,
): number[] {
  if (!Number.isFinite(at) || !(reachSec >= 0) || !Number.isInteger(unitsPerLine) || !(unitsPerLine > 0)) return [];
  const lineAt = (i: number) => (typeof unit === "number" ? i * unitsPerLine * unit : secAtStep(unit, i * unitsPerLine));
  let k: number;
  if (typeof unit === "number") {
    const interval = unit * unitsPerLine;
    if (!(interval > 0)) return [];
    /* 0 秒より前の線は無い（Math.max は -0 も 0 にする）。 */
    k = Math.max(0, Math.round(at / interval));
  } else {
    k = Math.max(0, Math.round(stepAtSec(unit, at) / unitsPerLine));
  }
  const out: number[] = [];
  for (const i of [k - 1, k, k + 1]) {
    if (i < 0) continue;
    const p = lineAt(i);
    if (Math.abs(at - p) <= reachSec) out.push(p);
  }
  return out;
}

/**
 * クリップの移動のスナップ（#212）。相手によって、合わせる端が違う。
 *
 * - 他クリップの端と 0 秒（`edgeTargets`）: 自分の**左端・右端の両方**が候補（`snapOffset`）。
 *   「前のクリップの終わりに自分の頭を付ける」「次のクリップの頭に自分の尻を付ける」の
 *   どちらもやりたい
 * - 拍の格子（`gridTargets`・左端の近くの線）: **左端だけ**（Logic と同じ）。右端も格子に
 *   合わせると、長さが格子の整数倍でないクリップでは左端用と右端用の吸着する幅が互い違いに
 *   並び、どこへ動かしてもどちらかに捕まって半端な刻みで跳ぶ。線と線の間に自由に置ける
 *   幅が無くなり、Shift の無いタッチ操作では逃げ場が無い
 *
 * 両方がしきい値内なら、動かす量の小さい方（近い方）。同じなら今までのスナップ（端）。
 */
export function snapMove(
  offset: number,
  duration: number,
  edgeTargets: readonly number[],
  gridTargets: readonly number[],
  thresholdSec: number,
): SnapResult {
  const edge = snapOffset(offset, duration, edgeTargets, thresholdSec);
  const grid = snapEdge(offset, gridTargets, thresholdSec);
  if (grid.snapped === null) return edge;
  if (edge.snapped !== null && Math.abs(edge.offset - offset) <= Math.abs(grid.at - offset)) return edge;
  return { offset: grid.at, snapped: grid.snapped };
}
