import { describe, expect, it } from "vitest";
import { beatSec, meterOf, secAt, sixteenthSec, snapGridSec, snapGridSteps } from "./bars";
import { gridReachSec, gridTargetsNear, SNAP_PX, snapEdge, snapMove, snapOffset } from "./snap";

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
  /** Engine と同じ組み立て: 動かしている端の近くの格子の線。 */
  const grid = (at: number) => gridTargetsNear(at, interval, reach);
  /** 移動。edges は他クリップの端と 0 秒。 */
  const move = (offset: number, duration: number, edges: number[]) =>
    snapMove(offset, duration, edges, grid(offset), TH_PX);

  it("このズームの格子は拍（0.5s）", () => {
    expect(interval).toBeCloseTo(0.5, 12);
  });

  it("移動: 1.03s は 1.0s（拍の頭）に吸着する", () => {
    expect(move(1.03, 3, [0])).toEqual({ offset: 1, snapped: 1 });
  });

  it("移動: しきい値の外（1.2s）は吸着しない", () => {
    expect(move(1.2, 3.1, [0])).toEqual({ offset: 1.2, snapped: null });
  });

  it("移動: 格子に合わせるのは左端だけ（右端が拍に近くても動かない）", () => {
    /* 長さ 0.8s・左端 1.24s（拍から遠い）・右端 2.04s（2.0s の線のすぐ隣）。 */
    expect(move(1.24, 0.8, [0])).toEqual({ offset: 1.24, snapped: null });
  });

  it("移動: 他クリップの端には、今までどおり右端も合う", () => {
    /* 右端 2.04s を、他クリップの端 2.07s に。左端はどの線からも遠い。 */
    const r = move(1.24, 0.8, [0, 2.07]);
    expect(r.offset).toBeCloseTo(1.27, 12);
    expect(r.snapped).toBe(2.07);
  });

  it("移動: 格子とクリップの端が両方しきい値内なら近い方", () => {
    /* クリップの端 1.06・格子 1.0。1.04 からは端（0.02）が近く、1.02 からは格子（0.02）が近い。 */
    expect(move(1.04, 3.1, [0, 1.06]).offset).toBe(1.06);
    expect(move(1.02, 3.1, [0, 1.06]).offset).toBe(1);
    /* 右端合わせ（端）と左端合わせ（格子）の競合も、動かす量の小さい方。
       左端 1.05（格子 1.0 まで 0.05）・右端 1.85（端 1.87 まで 0.02）→ 端。 */
    expect(move(1.05, 0.8, [0, 1.87]).offset).toBeCloseTo(1.07, 12);
    expect(move(1.01, 0.8, [0, 1.87]).offset).toBe(1);
  });

  it("トリム / ループ範囲: 端が拍に吸着し、外なら素通し、競合は近い方", () => {
    const edge = (at: number, edges: number[]) => snapEdge(at, [...edges, ...grid(at)], TH_PX);
    expect(edge(1.03, [0])).toEqual({ at: 1, snapped: 1 });
    expect(edge(1.2, [0])).toEqual({ at: 1.2, snapped: null });
    expect(edge(1.04, [0, 1.06]).at).toBe(1.06);
    expect(edge(1.02, [0, 1.06]).at).toBe(1);
  });

  it("ループ範囲: 全長より先の線には吸着しない（全長＝クリップの終端の方が必ず近い）", () => {
    /* 全長 3.45s。3.5s の線は 3.5px 先にあるが、端は全長までしか動かず、全長もスナップ点。 */
    const total = 3.45;
    expect(grid(total)).toEqual([3.5]);
    for (let px = 0; px < 8; px++) {
      const at = total - px / PPS;
      expect(snapEdge(at, [0, total, ...grid(at)], TH_PX).at, `${px}px 手前`).toBe(total);
    }
    /* もっと手前まで見ても、全長を超える位置にはならない。 */
    for (let px = 8; px < 40; px++) {
      const at = total - px / PPS;
      expect(snapEdge(at, [0, total, ...grid(at)], TH_PX).at, `${px}px 手前`).toBeLessThanOrEqual(total);
    }
  });

  it("格子を足さなければ（スナップ OFF）、クリップの端にだけ吸着する", () => {
    expect(snapMove(1.03, 3, [0], [], TH_PX)).toEqual({ offset: 1.03, snapped: null });
    expect(snapMove(1.04, 3, [0, 1.06], [], TH_PX).offset).toBe(1.06);
  });
});

describe("移動: 線と線の間に、自由に置ける幅が残る", () => {
  const m = meterOf(120);

  /** 格子の線 2 本の間を 1px ずつ動かし、吸着しなかった位置の割合を返す。 */
  const freeRatio = (pps: number, duration: number) => {
    const th = SNAP_PX / pps;
    const interval = snapGridSec(pps, m);
    const reach = gridReachSec(interval, th);
    /* 0 秒（唯一の「端」）から十分離れた、線と線の間。クリップの両端とも 0 秒に届かない。 */
    const from = Math.ceil((duration + 4) / interval) * interval;
    const n = Math.round(interval * pps);
    let free = 0;
    for (let px = 0; px < n; px++) {
      const at = from + px / pps;
      const r = snapMove(at, duration, [0], gridTargetsNear(at, interval, reach), th);
      if (r.snapped === null) free++;
      /* 吸着したなら、左端が線の上にある（右端合わせで半端な位置へ跳ばない）。 */
      else expect(Math.abs(r.offset / interval - Math.round(r.offset / interval)), `${pps}px/s ${px}px`).toBeLessThan(1e-9);
    }
    return free / n;
  };

  it("長さが格子の整数倍でないクリップでも、どのズームでも半分ほどは吸着しない", () => {
    /* 右端も格子に合わせていたときは、1.25s のクリップで 70px/s は 35 か所中 31、
       40 / 200 / 8px/s は全部が吸着していた。1px 刻みの端数ぶんだけ 5 割を割ることを許す。 */
    for (const pps of [8, 15, 30, 40, 70, 100, 124, 200, 400]) {
      for (const duration of [1.25, 0.7, 3.3, 7.77]) {
        expect(freeRatio(pps, duration), `${pps}px/s ${duration}s`).toBeGreaterThanOrEqual(0.45);
      }
    }
  });

  it("既定ズーム（拍 = 35px）は左右 8px ずつだけ吸着する", () => {
    /* 35 か所のうち 0〜8px と 27〜34px の 17 か所が吸着、18 か所が自由。 */
    expect(freeRatio(70, 1.25)).toBeCloseTo(18 / 35, 9);
  });
});

/* ── 拍子（#219） ─────────────────────────────────────────────────────── */

describe("拍子ごとの格子（#219）", () => {
  it("3/4 の小節線（1.5 秒おき）に吸い付く", () => {
    const m = meterOf(120, { num: 3, den: 4 });
    /* 30px/s では格子は小節。 */
    const steps = snapGridSteps(30, m);
    expect(steps).toBe(12);
    expect(gridTargetsNear(1.45, sixteenthSec(m), 0.1, steps)).toEqual([1.5]);
    expect(gridTargetsNear(3.04, sixteenthSec(m), 0.1, steps)).toEqual([3]);
    /* 4/4 の小節線（2 秒）には吸い付かない。 */
    expect(gridTargetsNear(2.04, sixteenthSec(m), 0.1, steps)).toEqual([]);
  });

  it("格子の時刻は、小節の頭（secAt）とビット単位で一致する（2 の累乗でないステップ数でも）", () => {
    for (const bpm of [40, 90, 93, 133.33, 174, 177.77, 240]) {
      for (const [num, den] of [[3, 4], [6, 8], [7, 8], [5, 4], [9, 16], [3, 2], [11, 8]]) {
        const m = meterOf(bpm, { num, den });
        const unit = sixteenthSec(m);
        const perBar = m.beatsPerBar * m.stepsPerBeat;
        for (const bar of [2, 3, 7, 18, 101, 1000]) {
          const want = secAt(m, bar);
          const got = gridTargetsNear(want + unit / 8, unit, unit / 4, perBar);
          expect(got, `${bpm} ${num}/${den} ${bar} 小節`).toEqual([want]);
          /* 拍の線も同じ。 */
          const beat = secAt(m, bar, m.beatsPerBar);
          expect(gridTargetsNear(beat, unit, unit / 4, m.stepsPerBeat), `${bpm} ${num}/${den} ${bar} 小節の最後の拍`).toEqual([beat]);
        }
      }
    }
  });

  it("線の間隔のステップ数を省くと、今までどおり「番号 × 間隔」", () => {
    expect(gridTargetsNear(1.03, 0.5, 0.1)).toEqual(gridTargetsNear(1.03, 0.5, 0.1, 1));
    /* 整数でないステップ数は受け取らない。 */
    expect(gridTargetsNear(1, 0.5, 0.1, 1.5)).toEqual([]);
    expect(gridTargetsNear(1, 0.5, 0.1, 0)).toEqual([]);
  });

  it("3/4 の小節線へ、クリップの左端が移動で吸い付く", () => {
    const m = meterOf(120, { num: 3, den: 4 });
    const pps = 30;
    const steps = snapGridSteps(pps, m);
    const th = SNAP_PX / pps;
    const reach = gridReachSec(snapGridSec(pps, m), th);
    const at = 4.4;
    const r = snapMove(at, 0.7, [0], gridTargetsNear(at, sixteenthSec(m), reach, steps), th);
    expect(r).toEqual({ offset: 4.5, snapped: 4.5 });
  });
});

describe("テンポトラックの格子（#216）", () => {
  const MEDLEY = [
    { beat: 0, bpm: 120 },
    { beat: 16, bpm: 60 },
  ];

  it("小節の格子は 4 小節目まで 2 秒おき、5 小節目から 4 秒おき。変わり目の線は点の秒そのもの", () => {
    const m = meterOf(MEDLEY);
    expect(gridTargetsNear(8.05, MEDLEY, 0.1, 16)).toEqual([8]);
    expect(gridTargetsNear(8, MEDLEY, 0.1, 16)[0]).toBe(secAt(m, 5));
    expect(gridTargetsNear(11.95, MEDLEY, 0.1, 16)).toEqual([12]);
    /* 120 のままなら 10 秒に線があるが、60 の区間には無い。 */
    expect(gridTargetsNear(10, MEDLEY, 0.1, 16)).toEqual([]);
    expect(gridTargetsNear(6.02, MEDLEY, 0.1, 16)).toEqual([6]);
  });

  it("線は小節線（secAt）とビット単位で一致する", () => {
    const map = [
      { beat: 0, bpm: 93 },
      { beat: 13, bpm: 141.5 },
      { beat: 29.5, bpm: 47 },
    ];
    const m = meterOf(map, { num: 3, den: 4 });
    for (let bar = 1; bar <= 20; bar++) {
      const at = secAt(m, bar);
      expect(gridTargetsNear(at + 0.001, map, 0.01, 12)).toContain(at);
    }
  });

  it("点が 1 つの並びは秒の刻みと同じ線", () => {
    for (const at of [0.3, 1.99, 7.77]) {
      expect(gridTargetsNear(at, [{ beat: 0, bpm: 120 }], 0.2, 4)).toEqual(gridTargetsNear(at, stepSec120, 0.2, 4));
    }
  });
});

const stepSec120 = 60 / 120 / 4;
