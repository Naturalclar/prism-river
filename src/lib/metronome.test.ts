import { describe, expect, it } from "vitest";
import {
  beatSec,
  clickCursor,
  clicksIn,
  LATE_LIMIT,
  DEFAULT_METRONOME_VOL,
  METRONOME_LEVELS,
  metronomeLevelOf,
  normalizeMetronomeVol,
  planClicks,
  START_GRACE,
  type ClickAnchor,
} from "./metronome";
import { meterOf, secAt } from "./bars";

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

  it("NaN のテンポは 120 として数え、NaN 秒の間隔にしない（#234）", () => {
    expect(beatSec(Number.NaN)).toBe(0.5);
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
    /* 省くと 4/4。 */
    expect(clicksIn(120, 0, 4)).toEqual(clicksIn(120, 0, 4, 4, 4));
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

/* オーディオ時計の 10 秒にタイムラインの 0 秒を通る、120BPM の時計。 */
function anchor(over: Partial<ClickAnchor> = {}): ClickAnchor {
  return { at: 10, pos: 0, end: Number.POSITIVE_INFINITY, bpm: 120, beatsPerBar: 4, stepsPerBeat: 4, ...over };
}

describe("予約の計画", () => {
  it("鳴り出す前（再生の予約ぶんの間）は起点から積む", () => {
    const a = anchor({ pos: 3.2 });
    expect(clickCursor(a, 9.94)).toBe(3.2);
    const { clicks, cursor } = planClicks(a, 3.2, 9.94, 0.5);
    /* 9.94 + 0.5 = 10.44 → タイムラインの 3.64 まで。入るのは 3.5 の拍だけ。 */
    expect(clicks).toEqual([{ when: 10 + (3.5 - 3.2), pos: 3.5, accent: false }]);
    expect(cursor).toBeCloseTo(3.64, 9);
  });

  it("起点が少し過去でも、始まった直後なら 1 拍目を落とさない（録音だけの時計）", () => {
    /* 録り始めた時刻を読んでから予約を組むまでに、オーディオ時計が 12ms 進んだ。 */
    const a = anchor();
    const now = 10.012;
    expect(clickCursor(a, now)).toBe(0);
    const { clicks } = planClicks(a, clickCursor(a, now), now, 0.15);
    expect(clicks).toEqual([{ when: 10, pos: 0, accent: true }]);
    /* 猶予の内側なら鳴らす。 */
    const edge = 10 + START_GRACE - 0.001;
    expect(planClicks(a, clickCursor(a, edge), edge, 0.15).clicks.map((c) => c.pos)).toEqual([0]);
  });

  it("途中から始める（ON にした・時計が替わった）ときは、過ぎた拍を鳴らさず次の拍から", () => {
    const a = anchor();
    const now = 10.7;
    expect(clickCursor(a, now)).toBeCloseTo(0.7, 9);
    const { clicks } = planClicks(a, clickCursor(a, now), now, 0.5);
    expect(clicks.map((c) => c.pos)).toEqual([1]);
    expect(clicks[0].when).toBe(11);
    /* 猶予を少しでも過ぎていたら、起点の拍は遅れて鳴らさない。 */
    const justPast = 10 + START_GRACE + 0.001;
    expect(planClicks(a, clickCursor(a, justPast), justPast, 0.15).clicks).toEqual([]);
  });

  it("タイマーが止まっていた間の拍は、後からまとめて鳴らさない", () => {
    /* 1.0 秒ぶんまで積んだ所でメインスレッドが 1.3 秒詰まり、次に呼ばれたのが 2.3 秒ぶん。
       1.0 / 1.5 / 2.0 の拍はもう過去（1.3 / 0.8 / 0.3 秒遅れ）なので捨て、2.5 から続ける。 */
    const a = anchor();
    const { clicks, cursor } = planClicks(a, 1, 12.3, 0.4);
    expect(clicks).toEqual([{ when: 12.5, pos: 2.5, accent: false }]);
    expect(cursor).toBeCloseTo(2.7, 9);
    /* 続きは普通に積める（捨てた拍を後から拾い直さない）。 */
    expect(planClicks(a, cursor, 12.35, 0.8).clicks.map((c) => c.pos)).toEqual([3]);
  });

  it("わずかな遅れ（タイマーの揺れ）は鳴らし、それを超えたら捨てる", () => {
    const a = anchor();
    const within = 11 + LATE_LIMIT - 0.001;
    expect(planClicks(a, 1, within, 0.1).clicks.map((c) => c.pos)).toEqual([1]);
    const beyond = 11 + LATE_LIMIT + 0.001;
    expect(planClicks(a, 1, beyond, 0.1).clicks).toEqual([]);
  });

  it("もう鳴り出した拍は、時計が替わって積み直しても二度鳴らさない", () => {
    /* 再生を始めて 20ms 後にテンポを 120 → 60 に変えた。起点（0 秒の拍）は 120 のときに
       鳴り出している。猶予の内なので起点から積み直すが、同じ拍は積まない。 */
    const a = anchor({ bpm: 60 });
    const now = 10.02;
    expect(clickCursor(a, now)).toBe(0);
    expect(planClicks(a, 0, now, 1.2).clicks.map((c) => c.pos)).toEqual([0, 1]);
    expect(planClicks(a, 0, now, 1.2, [10]).clicks.map((c) => c.pos)).toEqual([1]);
    /* 別の拍の時刻は関係ない。 */
    expect(planClicks(a, 0, now, 1.2, [9.5, 10.5]).clicks.map((c) => c.pos)).toEqual([0, 1]);
  });

  it("end より先は積まず、cursor も end で止まる", () => {
    const a = anchor({ end: 2 });
    const { clicks, cursor } = planClicks(a, 1.2, 11.2, 5);
    expect(clicks.map((c) => c.pos)).toEqual([1.5]);
    expect(cursor).toBe(2);
    expect(planClicks(a, 2, 13, 5)).toEqual({ clicks: [], cursor: 2 });
  });

  it("先読みを刻んで呼び続けても、1 回で積んだのと同じ拍になる", () => {
    const a = anchor({ bpm: 177.77, beatsPerBar: 3 });
    const got: number[] = [];
    let cursor = clickCursor(a, 9.95);
    for (let now = 9.95; now < 30; now += 0.025) {
      const p = planClicks(a, cursor, now, 0.15);
      got.push(...p.clicks.map((c) => c.pos));
      cursor = p.cursor;
    }
    expect(got).toEqual(clicksIn(177.77, 0, cursor, 3).map((c) => c.at));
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

/* ── 拍子（#219） ─────────────────────────────────────────────────────── */

describe("拍子ごとのクリック（#219）", () => {
  it("3/4・120BPM: 4 分で鳴り、高い音は 1.5 秒おき", () => {
    const c = clicksIn(120, 0, 4.5, 3, 4);
    expect(c.map((x) => x.at)).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4]);
    expect(c.filter((x) => x.accent).map((x) => x.at)).toEqual([0, 1.5, 3]);
  });

  it("6/8・120BPM: 8 分（0.25 秒おき）で 1 小節に 6 回、高い音は頭の 1 回だけ（1.5 秒おき）", () => {
    const c = clicksIn(120, 0, 3, 6, 2);
    expect(c).toHaveLength(12);
    expect(c.map((x) => x.at)).toEqual([0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75]);
    expect(c.filter((x) => x.accent).map((x) => x.at)).toEqual([0, 1.5]);
  });

  it("7/8 は 8 分で 7 回、2/2 は 2 分で 2 回、5/16 は 16 分で 5 回", () => {
    expect(clicksIn(120, 0, 1.75, 7, 2).map((x) => x.accent)).toEqual([true, false, false, false, false, false, false]);
    expect(clicksIn(120, 0, 4, 2, 8).map((x) => x.at)).toEqual([0, 1, 2, 3]);
    expect(clicksIn(120, 0, 4, 2, 8).map((x) => x.accent)).toEqual([true, false, true, false]);
    expect(clicksIn(120, 0, 0.625, 5, 1).map((x) => x.at)).toEqual([0, 0.125, 0.25, 0.375, 0.5]);
  });

  it("どの拍子・テンポでも、クリックはルーラーの拍の線（secAt）とビット単位で同じ位置", () => {
    for (const bpm of [40, 90, 93, 133.33, 177.77, 240]) {
      for (const [num, den] of [[3, 4], [6, 8], [7, 8], [5, 4], [9, 16], [3, 2]]) {
        const m = meterOf(bpm, { num, den });
        const c = clicksIn(bpm, 0, 60, m.beatsPerBar, m.stepsPerBeat);
        expect(c.length).toBeGreaterThan(10);
        for (const x of c) {
          const bar = Math.floor(x.beat / m.beatsPerBar) + 1;
          const beat = (x.beat % m.beatsPerBar) + 1;
          expect(x.at, `${bpm} ${num}/${den} ${bar}.${beat}`).toBe(secAt(m, bar, beat));
          expect(x.accent).toBe(beat === 1);
        }
      }
    }
  });

  it("窓を分けても、同じ拍を落とさず二度鳴らさない（6/8）", () => {
    const whole = clicksIn(93, 0, 20, 6, 2).map((x) => x.beat);
    const parts: number[] = [];
    for (let from = 0; from < 20; from += 0.15) parts.push(...clicksIn(93, from, Math.min(20, from + 0.15), 6, 2).map((x) => x.beat));
    expect(parts).toEqual(whole);
  });

  it("予約の計画も拍子に従う（6/8 は 8 分で積む）", () => {
    const a: ClickAnchor = { at: 10, pos: 0, end: Number.POSITIVE_INFINITY, bpm: 120, beatsPerBar: 6, stepsPerBeat: 2 };
    const { clicks } = planClicks(a, 0, 10, 1.6);
    expect(clicks.map((k) => k.pos)).toEqual([0, 0.25, 0.5, 0.75, 1, 1.25, 1.5]);
    expect(clicks.map((k) => k.accent)).toEqual([true, false, false, false, false, false, true]);
    expect(clicks.map((k) => k.when)).toEqual([10, 10.25, 10.5, 10.75, 11, 11.25, 11.5]);
  });
});

describe("テンポトラック（#216）: 120BPM → 5 小節目から 60BPM", () => {
  const MEDLEY = [
    { beat: 0, bpm: 120 },
    { beat: 16, bpm: 60 },
  ];

  it("クリックの間隔は変わり目（8 秒）ちょうどで 0.5 秒から 1 秒に替わる", () => {
    const at = clicksIn(MEDLEY, 6, 12).map((c) => c.at);
    expect(at).toEqual([6, 6.5, 7, 7.5, 8, 9, 10, 11]);
    const gaps = at.slice(1).map((x, i) => x - at[i]);
    expect(gaps).toEqual([0.5, 0.5, 0.5, 0.5, 1, 1, 1]);
  });

  it("小節の頭だけ高い。変わり目の 5 小節目の頭も高い", () => {
    const c = clicksIn(MEDLEY, 7, 13);
    expect(c.filter((x) => x.accent).map((x) => x.at)).toEqual([8, 12]);
    expect(c.find((x) => x.at === 8)?.beat).toBe(16);
  });

  it("クリックはルーラーの拍の線（secAt）の上にビット単位で乗る", () => {
    const m = meterOf(MEDLEY);
    const c = clicksIn(MEDLEY, 0, 40);
    for (const k of c) {
      const bar = Math.floor(k.beat / 4) + 1;
      expect(k.at).toBe(secAt(m, bar, (k.beat % 4) + 1));
    }
  });

  it("窓を分けても、1 つの窓で数えたのと同じ拍（変わり目で分けても）", () => {
    const whole = clicksIn(MEDLEY, 0, 20).map((c) => c.at);
    const split = [...clicksIn(MEDLEY, 0, 8), ...clicksIn(MEDLEY, 8, 13.3), ...clicksIn(MEDLEY, 13.3, 20)].map((c) => c.at);
    expect(split).toEqual(whole);
  });

  it("点が 1 つの並びは数と同じ", () => {
    expect(clicksIn([{ beat: 0, bpm: 93 }], 0, 30)).toEqual(clicksIn(93, 0, 30));
  });
});
