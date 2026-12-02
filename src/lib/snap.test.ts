import { describe, expect, it } from "vitest";
import { beatSec, meterOf, snapGridSec } from "./bars";
import { gridReachSec, gridTargetsNear, SNAP_PX, snapEdge, snapOffset } from "./snap";

/* しきい値 0.1s（既定ズーム 70px/s で約 7px 相当）で見る。 */
const TH = 0.1;

describe("snapOffset", () => {
  it("しきい値内なら左端がスナップ点に吸着する", () => {
    expect(snapOffset(1.94, 1, [2], TH)).toEqual({ offset: 2, snapped: 2 });
    expect(snapOffset(2.06, 1, [2], TH)).toEqual({ offset: 2, snapped: 2 });
  });

  it("しきい値の外なら素通し", () => {
    expect(snapOffset(1.8, 1, [2], TH)).toEqual({ offset: 1.8, snapped: null });
  });

  it("右端合わせも候補になる（自分の終端を相手の端に揃える）", () => {
    /* 右端 = 3.05 が 3 に吸着 → offset は 2。 */
    expect(snapOffset(2.05, 1, [3], TH)).toEqual({ offset: 2, snapped: 3 });
  });

  it("右端合わせで offset が負になる組み合わせは捨てる", () => {
    /* duration 2 の右端を 0.5 に合わせると offset -1.5。左端も遠いので素通し。 */
    expect(snapOffset(0.3, 2, [0.5], 0.4)).toEqual({ offset: 0.5, snapped: 0.5 });
    expect(snapOffset(0.3, 2, [0.5], 0.15)).toEqual({ offset: 0.3, snapped: null });
  });

  it("候補が複数あればずれが最小のものを採る", () => {
    /* 左端→2 のずれ 0.06、左端→2.1 のずれ 0.04。 */
    expect(snapOffset(2.06, 1, [2, 2.1], TH)).toEqual({ offset: 2.1, snapped: 2.1 });
    /* 左端→5 のずれ 0.08 より、右端→6 のずれ 0.02 が近い。 */
    expect(snapOffset(5.08, 0.9, [5, 6], TH)).toEqual({
      offset: 6 - 0.9,
      snapped: 6,
    });
  });

  it("0 秒にも吸着する（曲頭にぴったり戻せる）", () => {
    expect(snapOffset(0.07, 1, [0], TH)).toEqual({ offset: 0, snapped: 0 });
  });

  it("スナップ点が無ければ素通し", () => {
    expect(snapOffset(1.23, 1, [], TH)).toEqual({ offset: 1.23, snapped: null });
  });
});

describe("snapEdge", () => {
  it("しきい値内なら最も近いスナップ点に吸着する", () => {
    expect(snapEdge(1.95, [2], TH)).toEqual({ at: 2, snapped: 2 });
    expect(snapEdge(2.05, [2], TH)).toEqual({ at: 2, snapped: 2 });
  });

  it("しきい値の外なら素通し", () => {
    expect(snapEdge(1.8, [2], TH)).toEqual({ at: 1.8, snapped: null });
  });

  it("候補が複数あればずれが最小のものを採る", () => {
    expect(snapEdge(2.06, [2, 2.1], TH)).toEqual({ at: 2.1, snapped: 2.1 });
  });

  it("候補が無ければ素通し", () => {
    expect(snapEdge(1.5, [], TH)).toEqual({ at: 1.5, snapped: null });
  });

  it("0 秒もスナップ点として扱える（値が 0 でも吸着する）", () => {
    expect(snapEdge(0.04, [0, 3], TH)).toEqual({ at: 0, snapped: 0 });
  });
});

/* ── 拍の格子（#212） ─────────────────────────────────────────────────── */

describe("gridTargetsNear", () => {
  it("近くの格子の線だけを返す（曲全体は数えない）", () => {
    expect(gridTargetsNear(1.03, 0.5, 0.1)).toEqual([1]);
    expect(gridTargetsNear(0.97, 0.5, 0.1)).toEqual([1]);
    expect(gridTargetsNear(1.25, 0.5, 0.1)).toEqual([]);
    /* 1 時間先でも前後 2 本しか見ない。 */
    expect(gridTargetsNear(3600.02, 0.5, 0.1)).toEqual([3600]);
  });

  it("線のちょうど上・幅のちょうど端も拾う", () => {
    expect(gridTargetsNear(2, 0.5, 0.1)).toEqual([2]);
    expect(gridTargetsNear(0.75, 0.5, 0.25)).toEqual([0.5, 1]);
  });

  it("0 秒より前の線は無い", () => {
    expect(gridTargetsNear(0.04, 0.5, 0.1)).toEqual([0]);
    expect(gridTargetsNear(-0.04, 0.5, 0.1)).toEqual([0]);
    expect(gridTargetsNear(-1, 0.5, 0.1)).toEqual([]);
  });

  it("時刻は「番号 × 間隔」ちょうど（足し込みの誤差を持たない）", () => {
    /* 90BPM の 1 拍は 0.6666…s。300 拍目の近くでも、返るのは 300 × 間隔そのもの。 */
    const beat = beatSec(meterOf(90));
    expect(gridTargetsNear(300 * beat + 0.01, beat, 0.05)).toEqual([300 * beat]);
  });

  it("間隔や幅がおかしいときは空（割り算で落ちない）", () => {
    expect(gridTargetsNear(1, 0, 0.1)).toEqual([]);
    expect(gridTargetsNear(1, -0.5, 0.1)).toEqual([]);
    expect(gridTargetsNear(1, Number.NaN, 0.1)).toEqual([]);
    expect(gridTargetsNear(Number.NaN, 0.5, 0.1)).toEqual([]);
    expect(gridTargetsNear(1, 0.5, Number.NaN)).toEqual([]);
  });
});

describe("gridReachSec", () => {
  it("線が十分離れていれば、クリップの端と同じしきい値", () => {
    expect(gridReachSec(0.5, 0.1)).toBe(0.1);
  });

  it("線が詰まるズームでは間隔の 1/4 まで狭まる（どこに置いても吸着する、にしない）", () => {
    expect(gridReachSec(0.125, 0.1)).toBeCloseTo(0.03125, 12);
    /* 片側 1/4 ずつ＝線と線の間の半分は自由に置ける。 */
    const interval = 0.125;
    const reach = gridReachSec(interval, 0.1);
    expect(gridTargetsNear(interval * 8.5, interval, reach)).toEqual([]);
    expect(gridTargetsNear(interval * 8.3, interval, reach)).toEqual([]);
    expect(gridTargetsNear(interval * 8.2, interval, reach)).toEqual([interval * 8]);
  });
});

describe("拍の格子へのスナップ（120BPM・既定ズーム 70px/s）", () => {
  const PPS = 70;
  const m = meterOf(120);
  const TH_PX = SNAP_PX / PPS; /* ≒ 0.114s */
  const interval = snapGridSec(PPS, m);
  const reach = gridReachSec(interval, TH_PX);
  /** Engine と同じ組み立て: クリップの端（edges）に、動かしている端の近くの格子を足す。 */
  const targets = (edges: number[], ...at: number[]) => [
    ...edges,
    ...at.flatMap((a) => gridTargetsNear(a, interval, reach)),
  ];

  it("このズームの格子は拍（0.5s）", () => {
    expect(interval).toBeCloseTo(0.5, 12);
  });

  it("移動: 1.03s は 1.0s（拍の頭）に吸着する", () => {
    expect(snapOffset(1.03, 3, targets([0], 1.03, 4.03), TH_PX)).toEqual({ offset: 1, snapped: 1 });
  });

  it("移動: しきい値の外（1.2s）は吸着しない", () => {
    expect(snapOffset(1.2, 3.1, targets([0], 1.2, 4.3), TH_PX)).toEqual({ offset: 1.2, snapped: null });
  });

  it("移動: 右端が拍に近ければ、右端を拍に合わせる", () => {
    /* 長さ 0.8s・左端 1.24s（拍から遠い）・右端 2.04s → 右端を 2.0s に。 */
    const r = snapOffset(1.24, 0.8, targets([0], 1.24, 2.04), TH_PX);
    expect(r.offset).toBeCloseTo(1.2, 12);
    expect(r.snapped).toBe(2);
  });

  it("移動: 格子とクリップの端が両方しきい値内なら近い方", () => {
    /* クリップの端 1.06・格子 1.0。1.04 からは端（0.02）が近く、1.02 からは格子（0.02）が近い。 */
    expect(snapOffset(1.04, 3.1, targets([0, 1.06], 1.04, 4.14), TH_PX).offset).toBe(1.06);
    expect(snapOffset(1.02, 3.1, targets([0, 1.06], 1.02, 4.12), TH_PX).offset).toBe(1);
  });

  it("トリム / ループ範囲: 端が拍に吸着し、外なら素通し、競合は近い方", () => {
    expect(snapEdge(1.03, targets([0], 1.03), TH_PX)).toEqual({ at: 1, snapped: 1 });
    expect(snapEdge(1.2, targets([0], 1.2), TH_PX)).toEqual({ at: 1.2, snapped: null });
    expect(snapEdge(1.04, targets([0, 1.06], 1.04), TH_PX).at).toBe(1.06);
    expect(snapEdge(1.02, targets([0, 1.06], 1.02), TH_PX).at).toBe(1);
  });

  it("格子を足さなければ（スナップ OFF）、クリップの端にだけ吸着する", () => {
    expect(snapOffset(1.03, 3, [0], TH_PX)).toEqual({ offset: 1.03, snapped: null });
    expect(snapOffset(1.04, 3, [0, 1.06], TH_PX).offset).toBe(1.06);
  });
});
