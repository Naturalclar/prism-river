import { describe, expect, it } from "vitest";
import {
  BEATS_PER_BAR,
  beatSec,
  clicksIn,
  DEFAULT_METRONOME_VOL,
  METRONOME_LEVELS,
  metronomeLevelOf,
  normalizeMetronomeVol,
} from "./metronome";

const ats = (bpm: number, from: number, to: number, per?: number) => clicksIn(bpm, from, to, per).map((c) => c.at);

describe("beatSec", () => {
  it("1 拍の長さは 60 / BPM", () => {
    expect(beatSec(120)).toBe(0.5);
    expect(beatSec(60)).toBe(1);
    expect(beatSec(240)).toBe(0.25);
  });

  it("範囲外のテンポは 40〜240 に丸めて、0 除算や負の長さにしない", () => {
    expect(beatSec(0)).toBe(60 / 40);
    expect(beatSec(1000)).toBe(0.25);
  });
});

describe("clicksIn", () => {
  it("120BPM では 0.5 秒おき。小節の頭（4 拍ごと）だけ accent", () => {
    const c = clicksIn(120, 0, 4);
    expect(c.map((x) => x.at)).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]);
    expect(c.map((x) => x.accent)).toEqual([true, false, false, false, true, false, false, false]);
    expect(c.map((x) => x.beat)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("窓は [from, to)。from ちょうどは含み、to ちょうどは含まない", () => {
    expect(ats(120, 1, 2)).toEqual([1, 1.5]);
    expect(ats(120, 2, 2)).toEqual([]);
    expect(ats(120, 3, 2)).toEqual([]);
  });

  it("小節の途中から始まる窓でも、拍は 0 秒から数える", () => {
    const c = clicksIn(120, 1.2, 2.6);
    expect(c.map((x) => x.at)).toEqual([1.5, 2, 2.5]);
    /* 2 秒が 2 小節目の頭。窓の最初の拍が accent になるわけではない。 */
    expect(c.map((x) => x.accent)).toEqual([false, true, false]);
  });

  it("負の位置から始まる窓は 0 秒から", () => {
    expect(ats(120, -3, 1)).toEqual([0, 0.5]);
  });

  it("続きの窓に細かく分けても、落とさず二度鳴らさない", () => {
    /* 先読みの予約と同じ形: 前の窓の to を次の窓の from にして少しずつ進める。
       0.1 の足し算は誤差が溜まるので、端の扱いが甘いと拍が抜けたり重なったりする。 */
    for (const bpm of [120, 93, 177.77, 40, 240]) {
      const got: number[] = [];
      let from = 0;
      while (from < 30) {
        const to = from + 0.1;
        got.push(...clicksIn(bpm, from, to).map((c) => c.beat));
        from = to;
      }
      const want = clicksIn(bpm, 0, from).map((c) => c.beat);
      expect(got).toEqual(want);
    }
  });

  it("テンポを変えると、同じ位置からでも新しいテンポの拍になる", () => {
    /* 再生中に 1.2 秒の所で 120 → 60 に変えた: 次の拍は 60BPM の格子の 2 秒。 */
    expect(ats(120, 1.2, 3.2)).toEqual([1.5, 2, 2.5, 3]);
    expect(ats(60, 1.2, 3.2)).toEqual([2, 3]);
    const c = clicksIn(90, 1.2, 4);
    expect(c.map((x) => x.beat)).toEqual([2, 3, 4, 5]);
    expect(c[0].at).toBeCloseTo(4 / 3, 9);
    expect(c.map((x) => x.accent)).toEqual([false, false, true, false]);
  });

  it("2 小節のループ区間は、何周しても同じ 8 拍で頭が accent", () => {
    /* 120BPM の 2 小節＝4 秒。区間 4〜8 秒を 3 周ぶん、毎回同じ窓で数える。 */
    const one = clicksIn(120, 4, 8);
    expect(one.map((x) => x.at)).toEqual([4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5]);
    expect(one.filter((x) => x.accent).map((x) => x.at)).toEqual([4, 6]);
    for (let pass = 0; pass < 3; pass++) expect(clicksIn(120, 4, 8)).toEqual(one);
    /* 区間の終わり（8 秒）は次の周の頭（4 秒）と同時に鳴るので、ここでは鳴らさない。 */
    expect(one.some((x) => x.at === 8)).toBe(false);
  });

  it("小節線に乗っていないループ区間では、区間の頭ではなく小節線で accent", () => {
    const c = clicksIn(120, 1, 3);
    expect(c.map((x) => x.at)).toEqual([1, 1.5, 2, 2.5]);
    expect(c.map((x) => x.accent)).toEqual([false, false, true, false]);
  });

  it("1 小節の拍数を渡すと accent の間隔が変わる（#219 の拍子）", () => {
    expect(clicksIn(120, 0, 3, 3).map((x) => x.accent)).toEqual([true, false, false, true, false, false]);
    expect(clicksIn(120, 0, 1.5, 1).map((x) => x.accent)).toEqual([true, true, true]);
    expect(BEATS_PER_BAR).toBe(4);
  });

  it("数でない引数や無限大の窓では固まらない", () => {
    expect(clicksIn(Number.NaN, 0, 4)).toEqual([]);
    expect(clicksIn(120, 0, Number.POSITIVE_INFINITY)).toEqual([]);
    expect(clicksIn(120, Number.NaN, 4)).toEqual([]);
    /* 0 や小数の拍数でも 1 以上の整数として扱う。 */
    expect(clicksIn(120, 0, 1, 0).map((x) => x.accent)).toEqual([true, true]);
  });

  it("長い窓でも位置は掛け算で出すので、誤差が積もらない", () => {
    const c = clicksIn(93, 600, 601);
    for (const x of c) expect(x.at).toBe(x.beat * beatSec(93));
  });
});

describe("音量", () => {
  it("保存から読んだ値を 0〜1 に丸め、数でなければ既定にする", () => {
    expect(normalizeMetronomeVol(0.2)).toBe(0.2);
    expect(normalizeMetronomeVol(-1)).toBe(0);
    expect(normalizeMetronomeVol(9)).toBe(1);
    expect(normalizeMetronomeVol("0.2")).toBe(DEFAULT_METRONOME_VOL);
    expect(normalizeMetronomeVol(Number.NaN)).toBe(DEFAULT_METRONOME_VOL);
    expect(normalizeMetronomeVol(null)).toBe(DEFAULT_METRONOME_VOL);
  });

  it("既定は「中」。段階は一番近いものを選ぶ", () => {
    expect(metronomeLevelOf(DEFAULT_METRONOME_VOL)).toBe("mid");
    for (const l of METRONOME_LEVELS) expect(metronomeLevelOf(l.gain)).toBe(l.id);
    expect(metronomeLevelOf(0)).toBe("low");
    expect(metronomeLevelOf(1)).toBe("high");
  });
});
