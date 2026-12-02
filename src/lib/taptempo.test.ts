import { describe, expect, it } from "vitest";
import {
  TAP_INTERVALS,
  TAP_MIN,
  TAP_RESET_MAX_MS,
  TAP_RESET_MIN_MS,
  seriesBeat,
  tapEstimate,
  tapFarOutside,
  tapResetGap,
  tapResetMs,
  tapSeries,
  tapTempo,
} from "./taptempo";

/** `gap` ms おきに `n` 回叩いた時刻。 */
const every = (gap: number, n: number, from = 1000) => Array.from({ length: n }, (_, i) => from + i * gap);

/** 間隔の並びから時刻の並びを作る。 */
function fromIntervals(intervals: number[]): number[] {
  const ts = [1000];
  for (const v of intervals) ts.push(ts[ts.length - 1] + v);
  return ts;
}

describe("tapTempo", () => {
  it("500ms 間隔は 120、600ms 間隔は 100", () => {
    expect(tapTempo(every(500, 5))).toBe(120);
    expect(tapTempo(every(600, 5))).toBe(100);
    expect(tapTempo(every(500, 12))).toBe(120);
  });

  it("4 回に満たないうちは出さない", () => {
    expect(tapTempo([])).toBeNull();
    for (let n = 1; n < TAP_MIN; n++) expect(tapTempo(every(500, n))).toBeNull();
    expect(tapTempo(every(500, TAP_MIN))).toBe(120);
  });

  it("各タップが ±20ms ぶれても ±1 BPM に収まる", () => {
    /* 決まった乱数列（LCG）で何通りか。 */
    let seed = 12345;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let round = 0; round < 200; round++) {
      const taps = every(500, TAP_INTERVALS + 1).map((t) => t + (rand() * 2 - 1) * 20);
      const bpm = tapTempo(taps)!;
      expect(Math.abs(bpm - 120)).toBeLessThanOrEqual(1);
    }
    /* いちばん不利な並び: 最初だけ早く、最後だけ遅い（とその逆）。 */
    const base = every(500, TAP_INTERVALS + 1);
    const wide = base.map((t, i) => t + (i === 0 ? -20 : i === base.length - 1 ? 20 : 0));
    const narrow = base.map((t, i) => t + (i === 0 ? 20 : i === base.length - 1 ? -20 : 0));
    expect(Math.abs(tapTempo(wide)! - 120)).toBeLessThanOrEqual(1);
    expect(Math.abs(tapTempo(narrow)! - 120)).toBeLessThanOrEqual(1);
  });

  it("速いテンポでは 2 秒以上あいたらやり直す", () => {
    /* 600ms で 5 回 → 2 秒あけて 500ms で叩き直す。600 × 2.5 は 1.5 秒なので、下限の 2 秒。 */
    const first = every(600, 5);
    const again = (n: number) => every(500, n, first[4] + TAP_RESET_MIN_MS);
    expect(tapTempo(first)).toBe(100);
    /* 叩き直して 4 回そろうまでは、前の 100 も引きずらない。 */
    expect(tapTempo([...first, ...again(1)])).toBeNull();
    expect(tapTempo([...first, ...again(3)])).toBeNull();
    expect(tapTempo([...first, ...again(4)])).toBe(120);
    /* 2 秒にわずかに届かない間隔は、やり直しにしない（40 BPM＝1500ms は叩ける）。 */
    expect(tapTempo(every(1500, 4))).toBe(40);
  });

  it("遅いテンポで 1 回叩きそこねても、やり直しにならない（#235）", () => {
    /* 60BPM（1 秒おき）の途中で 1 回抜かした（2 秒あいた）。固定の 2 秒ではやり直しだった。 */
    expect(tapTempo(fromIntervals([1000, 1000, 2000, 1000]))).toBe(60);
    expect(tapTempo(fromIntervals([1000, 2000, 1000, 1000]))).toBe(60);
    /* 1.5 秒おき（40BPM）で 4 回は 40。 */
    expect(tapTempo(every(1500, 4))).toBe(40);
    /* 50BPM（1.2 秒おき）で 1 回抜かす（2.4 秒）のも続き。 */
    expect(tapTempo(fromIntervals([1200, 1200, 2400, 1200]))).toBe(50);
  });

  it("30BPM より遅く叩いても値が出る（40 に丸めて、丸める前の値も分かる・#235）", () => {
    /* 固定の 2 秒では毎回やり直しになり、いつまでも値が出なかった。 */
    expect(tapEstimate(every(2000, 4))).toEqual({ bpm: 40, raw: 30 });
    expect(tapEstimate(every(1900, 5))).toEqual({ bpm: 40, raw: 32 });
    /* 範囲の上の端も同じ。範囲内なら丸める前と同じ値。 */
    expect(tapEstimate(every(200, 5))).toEqual({ bpm: 240, raw: 300 });
    expect(tapEstimate(every(500, 5))).toEqual({ bpm: 120, raw: 120 });
    expect(tapEstimate(every(500, 3))).toBeNull();
  });

  it("押しそこね（1 回抜け / 二度押し）の間隔は捨てる", () => {
    /* 500ms おきの途中で 1 回抜かした（1000ms あいた）。 */
    expect(tapTempo([0, 500, 1000, 2000, 2500, 3000])).toBe(120);
    /* 途中で二度押し（500 が 80 と 420 に割れた）。80 は捨て、420 は残るので少し速く出る。 */
    const doubled = tapTempo([0, 500, 1000, 1080, 1500, 2000, 2500, 3000])!;
    expect(doubled).toBeGreaterThanOrEqual(120);
    expect(doubled).toBeLessThanOrEqual(123);
    /* 捨てなければ 1000ms が平均を引き下げて 100 になる。 */
    expect(tapTempo([0, 500, 1000, 2000, 2500])).toBe(120);
  });

  it("間隔が 2 つの山に同数で割れても数を返す（山の間に中央値が落ちても全部は捨てない）", () => {
    /* 毎回の二度押し: 1 拍が 500 と 80 に割れる。拍は長いほうで、240 ではない。 */
    expect(tapTempo(fromIntervals([500, 80, 500, 80]))).toBe(120);
    expect(tapTempo(fromIntervals([400, 100, 400, 100, 400, 100, 400, 100]))).toBe(150);
    /* 長いほうが短いほうのほぼ 2 倍・3 倍なら、拍を抜かした間隔。短いほうが拍。 */
    expect(tapTempo(fromIntervals([500, 1000, 500, 1000]))).toBe(120);
    expect(tapTempo(fromIntervals([500, 1040, 480, 960]))).toBe(122);
    expect(tapTempo(fromIntervals([400, 1200, 400, 1200]))).toBe(150);
    expect(tapTempo(fromIntervals([500, 500, 1600, 1600]))).toBe(120);
    /* 倍数から離れていれば、途中で速さを変えたものとして長いほう。 */
    expect(tapTempo(fromIntervals([500, 500, 1300, 1300]))).toBe(46);
    expect(tapTempo(fromIntervals([300, 300, 1400, 1400]))).toBe(43);
    /* 同数でなければ多いほう。 */
    expect(tapTempo(fromIntervals([500, 500, 500, 1600, 1600]))).toBe(120);
    expect(tapTempo(fromIntervals([80, 500, 80, 80, 500, 80, 80]))).toBe(240);
  });

  it("どんな並びでも NaN や無限大を返さない", () => {
    let seed = 2024;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    /* 極端に短い・長い・0・負（時刻が戻る）の間隔を混ぜる。 */
    const pick = () => {
      const r = rand();
      if (r < 0.1) return 0;
      if (r < 0.15) return -rand() * 500;
      if (r < 0.3) return rand() * 5;
      if (r < 0.45) return 1500 + rand() * 600;
      return 50 + rand() * 1500;
    };
    for (let round = 0; round < 5000; round++) {
      const n = Math.floor(rand() * 14);
      const taps = fromIntervals(Array.from({ length: n }, pick));
      const bpm = tapTempo(taps);
      if (bpm === null) continue;
      expect(Number.isInteger(bpm), JSON.stringify(taps)).toBe(true);
      expect(bpm).toBeGreaterThanOrEqual(40);
      expect(bpm).toBeLessThanOrEqual(240);
    }
    expect(tapTempo([Number.NaN, 1, 2, 3])).toBeNull();
  });

  it("直近 8 個の間隔だけを見る（叩きながら速さを変えると追いつく）", () => {
    const slow = every(600, 6);
    const fast = every(500, TAP_INTERVALS + 1, slow[5] + 500);
    expect(tapTempo([...slow, ...fast])).toBe(120);
  });

  it("整数に丸め、40〜240 に収める", () => {
    expect(tapTempo(every(130, 6))).toBe(240); // 461 BPM 相当
    expect(tapTempo(every(1900, 4))).toBe(40); // 31.6 BPM 相当
    expect(tapTempo(every(460, 5))).toBe(130); // 130.43…
    expect(Number.isInteger(tapTempo(every(333, 5)))).toBe(true);
  });

  it("同じ時刻が並んでも壊れない", () => {
    expect(tapTempo([100, 100, 100, 100])).toBeNull();
  });
});

describe("やり直しの間隔（#235）", () => {
  it("直前の間隔の 2.5 倍。ただし 2〜4 秒。間隔がまだ無ければ 4 秒", () => {
    expect(tapResetGap(null)).toBe(TAP_RESET_MAX_MS);
    expect(TAP_RESET_MIN_MS).toBe(2000);
    expect(TAP_RESET_MAX_MS).toBe(4000);
    expect(tapResetGap(300)).toBe(2000);
    expect(tapResetGap(500)).toBe(2000);
    expect(tapResetGap(1000)).toBe(2500);
    expect(tapResetGap(1500)).toBe(3750);
    expect(tapResetGap(2000)).toBe(4000);
    expect(tapResetGap(10_000)).toBe(4000);
    expect(tapResetGap(0)).toBe(TAP_RESET_MAX_MS);
  });

  it("tapResetMs は一連のタップの拍から決まる（直前の 1 つの間隔ではない）", () => {
    expect(tapResetMs([])).toBe(4000);
    expect(tapResetMs([1000])).toBe(4000);
    expect(tapResetMs([1000, 2000])).toBe(2500);
    expect(tapResetMs(every(500, 6))).toBe(2000);
    expect(tapResetMs(every(1500, 5))).toBe(3750);
    /* 二度押しの短い間隔（1000 が 80 と 920 に割れた）の直後でも、拍は 1 秒のまま。 */
    expect(seriesBeat(fromIntervals([1000, 1000, 1000, 80]))).toBe(1000);
    expect(tapResetMs(fromIntervals([1000, 1000, 1000, 80]))).toBe(2500);
    /* 1 回抜かした 2 秒の直後でも、拍は 1 秒のまま。 */
    expect(tapResetMs(fromIntervals([1000, 1000, 1000, 2000]))).toBe(2500);
  });

  it("間をおいて別の速さを叩き始めたら、前の速さの続きにしない（#235 のレビュー）", () => {
    const series = (first: number, n: number, pause: number, second: number, m: number) => {
      const a = every(first, n);
      return [...a, ...every(second, m, a[n - 1] + pause)];
    };
    /* 60 × 5 → 2.4 秒おいて 120 × 4 は 120。 */
    expect(tapTempo(series(1000, 5, 2400, 500, 4))).toBe(120);
    /* 40 × 5 → 3.6 秒おいて 80 × 4 は 80。 */
    expect(tapTempo(series(1500, 5, 3600, 750, 4))).toBe(80);
    /* 50 × 5 → 2.9 秒おいて 100 × 4 は 100。 */
    expect(tapTempo(series(1200, 5, 2900, 600, 4))).toBe(100);
    /* 本当の叩きそこね（2 倍）は続き。 */
    expect(tapTempo(series(1000, 5, 2000, 1000, 2))).toBe(60);
    expect(tapSeries(series(1000, 5, 2000, 1000, 2))).toHaveLength(7);
    expect(tapTempo(series(1200, 5, 2450, 1200, 2))).toBe(50);
  });

  it("叩いている速さでやり直しの所が変わる", () => {
    /* 1 秒おきのあとは、2 倍近く（1 回の叩きそこね）なら続き、2.5 倍であけばやり直し。 */
    expect(tapSeries([0, 1000, 2000, 4100])).toEqual([0, 1000, 2000, 4100]);
    expect(tapSeries([0, 1000, 2000, 4500])).toEqual([4500]);
    /* 2 倍・3 倍から離れた 2 秒以上の間（2.4 倍）も、やり直し（新しい速さの叩き始め）。 */
    expect(tapSeries([0, 1000, 2000, 4400])).toEqual([4400]);
    /* 2 秒より短い間は、倍数でなくても続き（仲間外れの間隔は見込みの側で捨てる）。 */
    expect(tapSeries([0, 500, 1000, 2300])).toEqual([0, 500, 1000, 2300]);
    /* 2 回目は、どの速さか分からないので 4 秒まで待つ。 */
    expect(tapSeries([0, 3999])).toEqual([0, 3999]);
    expect(tapSeries([0, 4000])).toEqual([4000]);
    /* やり直した所の次の間隔は、前の一連の速さ（500ms）を引きずらない。 */
    expect(tapSeries([0, 500, 1000, 3000, 6500])).toEqual([3000, 6500]);
  });
});

describe("範囲の外とはっきり言えるか（#235 のレビュー）", () => {
  it("端から 3% より外だけ。端の値のばらつき（241 / 39）は外と言わない", () => {
    expect(tapFarOutside(241)).toBe(false);
    expect(tapFarOutside(247)).toBe(false);
    expect(tapFarOutside(248)).toBe(true);
    expect(tapFarOutside(300)).toBe(true);
    expect(tapFarOutside(39)).toBe(false);
    expect(tapFarOutside(38.8)).toBe(false);
    expect(tapFarOutside(38)).toBe(true);
    expect(tapFarOutside(30)).toBe(true);
    expect(tapFarOutside(120)).toBe(false);
  });
});

describe("tapSeries", () => {
  it("最後に 2 秒以上あいた所より後ろだけを残す", () => {
    expect(tapSeries([0, 500, 1000, 3000, 3500])).toEqual([3000, 3500]);
    expect(tapSeries([0, 500, 2499])).toEqual([0, 500, 2499]);
    expect(tapSeries([0, 500, 2500])).toEqual([2500]);
    expect(tapSeries([])).toEqual([]);
  });

  it("間隔 8 個ぶん（時刻 9 個）までに切り詰める", () => {
    const kept = tapSeries(every(500, 20));
    expect(kept).toHaveLength(TAP_INTERVALS + 1);
    expect(kept.at(-1)).toBe(1000 + 19 * 500);
  });
});
