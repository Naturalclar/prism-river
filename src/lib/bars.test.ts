import { describe, expect, it } from "vitest";
import {
  barRulerLabel,
  barSec,
  beatSec,
  formatBars,
  isBarStart,
  isBeatStart,
  isTimeDisplay,
  meterOf,
  pickBarRulerStep,
  posAt,
  secAt,
  sixteenthSec,
  snapGridSec,
  snapGridSteps,
  stepsPerBar,
} from "./bars";
import { BPM_MAX, BPM_MIN, stepSec } from "./grid";

describe("meterOf / 長さ", () => {
  it("120BPM・4/4 は 16 分 0.125s、1 拍 0.5s、1 小節 2s", () => {
    const m = meterOf(120);
    expect(m).toEqual({ bpm: 120, beatsPerBar: 4, stepsPerBeat: 4 });
    expect(sixteenthSec(m)).toBeCloseTo(0.125, 12);
    expect(beatSec(m)).toBeCloseTo(0.5, 12);
    expect(barSec(m)).toBeCloseTo(2, 12);
    expect(stepsPerBar(m)).toBe(16);
  });

  it("16 分の長さはドラム / ピアノロールの格子（grid.ts）と同じ", () => {
    for (const bpm of [40, 90, 120, 133.33, 240]) expect(sixteenthSec(meterOf(bpm))).toBeCloseTo(stepSec(bpm), 12);
  });

  it("拍子を変えると小節の長さだけが変わる（#219 で差し替える所）", () => {
    const m = meterOf(120, { num: 3, den: 4 });
    expect(m).toEqual({ bpm: 120, beatsPerBar: 3, stepsPerBeat: 4 });
    expect(beatSec(m)).toBeCloseTo(0.5, 12);
    expect(barSec(m)).toBeCloseTo(1.5, 12);
    expect(formatBars(1.5, m)).toBe("2.1.1");
    expect(formatBars(1.25, m)).toBe("1.3.3");
  });
});

describe("posAt / formatBars", () => {
  const m = meterOf(120);

  it("0 秒は 1.1.1、120BPM の 2.0 秒は 2.1.1", () => {
    expect(formatBars(0, m)).toBe("1.1.1");
    expect(formatBars(2, m)).toBe("2.1.1");
    expect(posAt(2, m)).toEqual({ bar: 2, beat: 1, sixteenth: 1 });
  });

  it("120BPM の 32 秒は 17.1.1", () => {
    expect(formatBars(32, m)).toBe("17.1.1");
  });

  it("拍と 16 分が進む", () => {
    expect(formatBars(0.5, m)).toBe("1.2.1");
    expect(formatBars(0.625, m)).toBe("1.2.2");
    expect(formatBars(1.875, m)).toBe("1.4.4");
  });

  it("16 分の途中は切り捨てる（次の 16 分に届くまで番号は進まない）", () => {
    expect(formatBars(0.124, m)).toBe("1.1.1");
    expect(formatBars(1.999, m)).toBe("1.4.4");
  });

  it("負値・NaN・無限大は曲の頭", () => {
    expect(formatBars(-1, m)).toBe("1.1.1");
    expect(formatBars(Number.NaN, m)).toBe("1.1.1");
    expect(formatBars(Number.POSITIVE_INFINITY, m)).toBe("1.1.1");
  });

  it("90BPM: 1 小節は 2.666…s。割り切れない境界でも前の 16 分に落ちない", () => {
    const m90 = meterOf(90);
    expect(barSec(m90)).toBeCloseTo(8 / 3, 12);
    expect(formatBars(8 / 3, m90)).toBe("2.1.1");
    expect(formatBars(2.6666, m90)).toBe("1.4.4");
    expect(formatBars(2, m90)).toBe("1.4.1");
    /* 1 ステップずつ足していった秒（誤差が積もる）でも、番号が 1 つずつ進む。 */
    let t = 0;
    for (let i = 0; i < 16 * 200; i++) {
      const p = posAt(t, m90);
      expect((p.bar - 1) * 16 + (p.beat - 1) * 4 + (p.sixteenth - 1)).toBe(i);
      t += sixteenthSec(m90);
    }
  });
});

describe("secAt", () => {
  it("小節の頭・拍・16 分の秒を返す", () => {
    const m = meterOf(120);
    expect(secAt(m, 1)).toBe(0);
    expect(secAt(m, 2)).toBeCloseTo(2, 12);
    expect(secAt(m, 17)).toBeCloseTo(32, 12);
    expect(secAt(m, 1, 2)).toBeCloseTo(0.5, 12);
    expect(secAt(m, 1, 4, 4)).toBeCloseTo(1.875, 12);
    expect(secAt(m, 0)).toBe(0);
  });

  it("位置 → 秒 → 位置で元に戻る（割り切れないテンポでも）", () => {
    for (const bpm of [40, 61, 90, 92.5, 120, 133.33, 174, 240]) {
      const m = meterOf(bpm);
      for (const bar of [1, 2, 17, 100, 999])
        for (let beat = 1; beat <= 4; beat++)
          for (let sixteenth = 1; sixteenth <= 4; sixteenth++)
            expect(posAt(secAt(m, bar, beat, sixteenth), m), `${bpm} ${bar}.${beat}.${sixteenth}`).toEqual({
              bar,
              beat,
              sixteenth,
            });
    }
  });

  /* 4/4 は拍数と 1 拍のステップ数がどちらも 4 で、2 つを取り違えても気づけない。 */
  it("4/4 以外の Meter でも、位置 → 秒 → 位置で元に戻る", () => {
    const meters = [
      { bpm: 120, beatsPerBar: 3, stepsPerBeat: 4 },
      { bpm: 90, beatsPerBar: 6, stepsPerBeat: 2 },
      { bpm: 133.33, beatsPerBar: 5, stepsPerBeat: 3 },
    ];
    for (const m of meters) {
      for (const bar of [1, 2, 17, 100])
        for (let beat = 1; beat <= m.beatsPerBar; beat++)
          for (let sixteenth = 1; sixteenth <= m.stepsPerBeat; sixteenth++)
            expect(posAt(secAt(m, bar, beat, sixteenth), m), JSON.stringify({ m, bar, beat, sixteenth })).toEqual({
              bar,
              beat,
              sixteenth,
            });
    }
  });

  it("6/8 の秒数: 1 ステップは 16 分のまま、拍は 8 分（2 ステップ）、小節は 6 拍（#219）", () => {
    /* BPM は 4 分音符の数のまま。120BPM の 8 分は 0.25 秒、6/8 の 1 小節は 1.5 秒。 */
    const m = meterOf(120, { num: 6, den: 8 });
    expect(m).toEqual({ bpm: 120, beatsPerBar: 6, stepsPerBeat: 2 });
    expect(beatSec(m)).toBeCloseTo(0.25, 12);
    expect(sixteenthSec(m)).toBeCloseTo(0.125, 12);
    expect(barSec(m)).toBeCloseTo(1.5, 12);
    expect(stepsPerBar(m)).toBe(12);
    /* 2 小節目の 4 拍目の裏 = 1.5 + 3 × 0.25 + 0.125。 */
    expect(secAt(m, 2, 4, 2)).toBeCloseTo(2.375, 12);
    expect(secAt(m, 1, 6)).toBeCloseTo(1.25, 12);
    expect(formatBars(2.375, m)).toBe("2.4.2");
    expect(barRulerLabel(12, m)).toBe("2");
    expect(barRulerLabel(14, m)).toBe("2.2");
    expect(barRulerLabel(15, m)).toBe("2.2.2");
    expect(isBarStart(12, m)).toBe(true);
    expect(isBarStart(6, m)).toBe(false);
    expect(isBeatStart(6, m)).toBe(true);
    expect(isBeatStart(7, m)).toBe(false);
  });

  it("秒 → 位置 → 秒は、その秒が入っている 16 分の頭へ戻る", () => {
    const m = meterOf(90);
    for (const t of [0, 0.1, 1.234, 2.7, 59.99, 600]) {
      const p = posAt(t, m);
      const back = secAt(m, p.bar, p.beat, p.sixteenth);
      expect(back).toBeLessThanOrEqual(t + 1e-9);
      expect(t - back).toBeLessThan(sixteenthSec(m));
    }
  });
});

describe("pickBarRulerStep", () => {
  const m = meterOf(120);
  /* 120BPM: 16 分 = 0.125s、拍 = 0.5s、小節 = 2s。 */

  it("ズームに応じて 16 分 → 拍 → 1 / 2 / 4 / 8 小節おきになる", () => {
    expect(pickBarRulerStep(500, m)).toEqual({ major: 1, minor: 0 });
    expect(pickBarRulerStep(400, m)).toEqual({ major: 4, minor: 1 });
    expect(pickBarRulerStep(124, m)).toEqual({ major: 4, minor: 1 });
    expect(pickBarRulerStep(123, m)).toEqual({ major: 16, minor: 4 });
    expect(pickBarRulerStep(70, m)).toEqual({ major: 16, minor: 4 });
    expect(pickBarRulerStep(31, m)).toEqual({ major: 16, minor: 4 });
    expect(pickBarRulerStep(30, m)).toEqual({ major: 32, minor: 16 });
    expect(pickBarRulerStep(15, m)).toEqual({ major: 64, minor: 32 });
    expect(pickBarRulerStep(8, m)).toEqual({ major: 64, minor: 32 });
    expect(pickBarRulerStep(4, m)).toEqual({ major: 128, minor: 64 });
  });

  it("どのテンポ・どのズームでも、ラベルは 62px 以上離れ、それより細かい刻みでは足りない", () => {
    for (const bpm of [BPM_MIN, 61, 90, 120, 174, BPM_MAX]) {
      const mm = meterOf(bpm);
      const px16 = (pps: number) => sixteenthSec(mm) * pps;
      for (let pps = 8; pps <= 400; pps++) {
        const { major, minor } = pickBarRulerStep(pps, mm);
        const where = `${bpm}BPM ${pps}px/s`;
        expect(major * px16(pps), where).toBeGreaterThanOrEqual(62);
        /* 1 段細かい刻み（＝補助線の候補）では 62px に足りない＝選んだのが最小。 */
        if (major > 1) {
          const finer = major > 16 ? major / 2 : major === 16 ? 4 : 1;
          expect(finer * px16(pps), where).toBeLessThan(62);
        }
        /* 補助線はラベルの刻みを割り切り、帯にならない間隔がある。 */
        if (minor) {
          expect(major % minor, where).toBe(0);
          expect(minor * px16(pps), where).toBeGreaterThanOrEqual(6);
        }
        /* 1 小節より粗い刻みは必ず小節の頭に乗る。 */
        if (major >= 16) expect(major % 16, where).toBe(0);
      }
    }
  });

  it("ラベルの文字幅（11px 等幅 ≒ 6.6px/字）が次のラベルに届かない", () => {
    for (const bpm of [BPM_MIN, 120, BPM_MAX]) {
      const mm = meterOf(bpm);
      for (const pps of [8, 30, 70, 124, 400]) {
        const { major } = pickBarRulerStep(pps, mm);
        const gap = major * sixteenthSec(mm) * pps;
        /* 3 時間ぶんの位置まで見る。 */
        const last = Math.floor((3 * 3600) / sixteenthSec(mm) / major) * major;
        for (const step of [0, major, major * 3, last])
          expect(barRulerLabel(step, mm).length * 6.6 + 4, `${bpm} ${pps} ${step}`).toBeLessThan(gap);
      }
    }
  });

  it("pxPerSec が 0 や NaN でも止まる", () => {
    expect(pickBarRulerStep(0, m).major).toBeGreaterThan(0);
    expect(pickBarRulerStep(Number.NaN, m).major).toBeGreaterThan(0);
  });
});

describe("barRulerLabel / isBarStart", () => {
  const m = meterOf(120);

  it("小節の頭は小節番号だけ、拍の頭は 小節.拍、それ以外は 小節.拍.16分", () => {
    expect(barRulerLabel(0, m)).toBe("1");
    expect(barRulerLabel(16, m)).toBe("2");
    expect(barRulerLabel(16 * 16, m)).toBe("17");
    expect(barRulerLabel(4, m)).toBe("1.2");
    expect(barRulerLabel(28, m)).toBe("2.4");
    expect(barRulerLabel(1, m)).toBe("1.1.2");
    expect(barRulerLabel(31, m)).toBe("2.4.4");
  });

  it("小節の頭だけ true", () => {
    expect(isBarStart(0, m)).toBe(true);
    expect(isBarStart(32, m)).toBe(true);
    expect(isBarStart(4, m)).toBe(false);
    expect(isBarStart(17, m)).toBe(false);
  });
});

describe("isTimeDisplay", () => {
  it("bars / time だけを通す", () => {
    expect(isTimeDisplay("bars")).toBe(true);
    expect(isTimeDisplay("time")).toBe(true);
    expect(isTimeDisplay("beats")).toBe(false);
    expect(isTimeDisplay(undefined)).toBe(false);
    expect(isTimeDisplay(null)).toBe(false);
  });
});

describe("snapGridSec（スナップの格子・#212）", () => {
  const m = meterOf(120);

  it("ルーラーに見える一番細かい線に合わせる: ズームインするほど 小節 → 拍 → 16 分", () => {
    expect(snapGridSec(500, m)).toBeCloseTo(0.125, 12); /* 16 分おきのラベル・補助線なし */
    expect(snapGridSec(400, m)).toBeCloseTo(0.125, 12); /* 拍おきのラベル・16 分の補助線 */
    expect(snapGridSec(124, m)).toBeCloseTo(0.125, 12);
    expect(snapGridSec(123, m)).toBeCloseTo(0.5, 12); /* 1 小節おきのラベル・拍の補助線 */
    expect(snapGridSec(70, m)).toBeCloseTo(0.5, 12);
    expect(snapGridSec(30, m)).toBeCloseTo(2, 12); /* 2 小節おきのラベル・1 小節の補助線 */
    expect(snapGridSec(8, m)).toBeCloseTo(4, 12);
  });

  it("テンポが変われば格子も変わる", () => {
    /* 90BPM・70px/s: 拍は 46.7px（ラベルは 1 小節おき）→ 格子は拍 = 0.666…s。 */
    expect(snapGridSec(70, meterOf(90))).toBeCloseTo(2 / 3, 12);
    /* 60BPM: 拍が 70px でラベルが拍おきになり、補助線の 16 分（0.25s）が格子。 */
    expect(snapGridSec(70, meterOf(60))).toBeCloseTo(0.25, 12);
    /* 240BPM: 1 小節 70px でラベルは 1 小節おき、補助線の拍（0.25s）が格子。 */
    expect(snapGridSec(70, meterOf(240))).toBeCloseTo(0.25, 12);
  });

  it("どのテンポ・どのズームでも、格子は 16 分の整数倍で、ルーラーの線と同じ", () => {
    for (const bpm of [BPM_MIN, 90, 120, 174, BPM_MAX]) {
      const mm = meterOf(bpm);
      for (let pps = 8; pps <= 400; pps += 7) {
        const { major, minor } = pickBarRulerStep(pps, mm);
        expect(snapGridSec(pps, mm), `${bpm}BPM ${pps}px/s`).toBeCloseTo((minor || major) * sixteenthSec(mm), 12);
      }
    }
  });
});

/* ── 拍子（#219） ─────────────────────────────────────────────────────── */

const sig = (num: number, den: number) => ({ num, den });

describe("拍子ごとの小節・拍（#219）", () => {
  it("meterOf は拍子を省くと 4/4。拍は分母の音符", () => {
    expect(meterOf(120)).toEqual(meterOf(120, sig(4, 4)));
    expect(meterOf(96, sig(7, 8))).toEqual({ bpm: 96, beatsPerBar: 7, stepsPerBeat: 2 });
    expect(meterOf(96, sig(5, 16))).toEqual({ bpm: 96, beatsPerBar: 5, stepsPerBeat: 1 });
    expect(meterOf(96, sig(2, 2))).toEqual({ bpm: 96, beatsPerBar: 2, stepsPerBeat: 8 });
  });

  it("1 小節のステップ数: 4/4 → 16、3/4 → 12、6/8 → 12、7/8 → 14、5/4 → 20", () => {
    expect(stepsPerBar(meterOf(120, sig(4, 4)))).toBe(16);
    expect(stepsPerBar(meterOf(120, sig(3, 4)))).toBe(12);
    expect(stepsPerBar(meterOf(120, sig(6, 8)))).toBe(12);
    expect(stepsPerBar(meterOf(120, sig(7, 8)))).toBe(14);
    expect(stepsPerBar(meterOf(120, sig(5, 4)))).toBe(20);
  });

  it("16 分の秒は拍子で変わらない（BPM は 4 分音符の数のまま）", () => {
    for (const s of [sig(3, 4), sig(6, 8), sig(7, 8), sig(5, 4), sig(2, 2), sig(9, 16)]) {
      expect(sixteenthSec(meterOf(120, s))).toBe(0.125);
      expect(sixteenthSec(meterOf(90, s))).toBe(stepSec(90));
    }
  });

  it("120BPM・3/4: 1.5 秒は 2.1.1", () => {
    const m = meterOf(120, sig(3, 4));
    expect(formatBars(0, m)).toBe("1.1.1");
    expect(formatBars(1.5, m)).toBe("2.1.1");
    expect(formatBars(1.49, m)).toBe("1.3.4");
    expect(formatBars(3, m)).toBe("3.1.1");
    expect(secAt(m, 2)).toBe(1.5);
    expect(secAt(m, 17)).toBe(24);
  });

  it("120BPM・6/8: 小節は 1.5 秒、拍は 8 分で 6 つ、3 つ目の欄は 1〜2", () => {
    const m = meterOf(120, sig(6, 8));
    expect(barSec(m)).toBe(1.5);
    expect(beatSec(m)).toBe(0.25);
    expect(formatBars(1.5, m)).toBe("2.1.1");
    expect(formatBars(1.25, m)).toBe("1.6.1");
    expect(formatBars(1.375, m)).toBe("1.6.2");
    expect(formatBars(0.75, m)).toBe("1.4.1");
  });

  it("7/8 と 5/4", () => {
    const seven = meterOf(120, sig(7, 8));
    expect(barSec(seven)).toBe(1.75);
    expect(formatBars(1.75, seven)).toBe("2.1.1");
    expect(formatBars(1.5, seven)).toBe("1.7.1");
    const five = meterOf(120, sig(5, 4));
    expect(barSec(five)).toBe(2.5);
    expect(formatBars(2.5, five)).toBe("2.1.1");
    expect(formatBars(2, five)).toBe("1.5.1");
  });

  it("分母が 16 の拍子は 1 拍が 16 分そのものなので、3 つ目の欄はいつも 1", () => {
    const m = meterOf(120, sig(5, 16));
    expect(formatBars(0, m)).toBe("1.1.1");
    expect(formatBars(0.125, m)).toBe("1.2.1");
    expect(formatBars(0.5, m)).toBe("1.5.1");
    expect(formatBars(0.625, m)).toBe("2.1.1");
    for (let step = 0; step < 40; step++) expect(posAt(step * 0.125, m).sixteenth).toBe(1);
  });

  it("分母が 2 の拍子は 1 拍が 2 分音符で、3 つ目の欄は 1〜8", () => {
    const m = meterOf(120, sig(3, 2));
    expect(barSec(m)).toBe(3);
    expect(formatBars(0.875, m)).toBe("1.1.8");
    expect(formatBars(1, m)).toBe("1.2.1");
    expect(formatBars(3, m)).toBe("2.1.1");
  });

  it("選べるどの拍子でも、位置 → 秒 → 位置で元に戻る", () => {
    for (const bpm of [BPM_MIN, 90, 120, 133.33, BPM_MAX]) {
      for (let num = 1; num <= 16; num++) {
        for (const den of [2, 4, 8, 16]) {
          const m = meterOf(bpm, sig(num, den));
          for (const bar of [1, 2, 17, 300]) {
            for (const beat of [1, m.beatsPerBar]) {
              for (const sixteenth of [1, m.stepsPerBeat]) {
                expect(posAt(secAt(m, bar, beat, sixteenth), m), `${bpm} ${num}/${den} ${bar}.${beat}.${sixteenth}`).toEqual({
                  bar,
                  beat,
                  sixteenth,
                });
              }
            }
          }
        }
      }
    }
  });

  it("選べるどの拍子でも、秒 → 位置 → 秒は、その秒が入っている 16 分の頭へ戻る", () => {
    for (const s of [sig(3, 4), sig(6, 8), sig(7, 8), sig(5, 4), sig(11, 16), sig(3, 2)]) {
      const m = meterOf(93, s);
      for (const t of [0, 0.1, 1.234, 2.7, 59.99, 600]) {
        const p = posAt(t, m);
        const back = secAt(m, p.bar, p.beat, p.sixteenth);
        expect(back).toBeLessThanOrEqual(t + 1e-9);
        expect(t - back).toBeLessThan(sixteenthSec(m));
      }
    }
  });

  it("ルーラーのラベルと線は拍子に従う", () => {
    const m = meterOf(120, sig(3, 4));
    expect(barRulerLabel(0, m)).toBe("1");
    expect(barRulerLabel(12, m)).toBe("2");
    expect(barRulerLabel(16, m)).toBe("2.2");
    expect(barRulerLabel(17, m)).toBe("2.2.2");
    expect(isBarStart(12, m)).toBe(true);
    expect(isBarStart(16, m)).toBe(false);
    expect(isBeatStart(16, m)).toBe(true);
  });

  it("ルーラーの刻み: 3/4 は 16 分 → 拍（4）→ 小節（12）→ 2 小節（24）…", () => {
    const m = meterOf(120, sig(3, 4));
    expect(pickBarRulerStep(500, m)).toEqual({ major: 1, minor: 0 });
    expect(pickBarRulerStep(200, m)).toEqual({ major: 4, minor: 1 });
    /* 70px/s: 拍は 35px、小節は 105px。4/4 の小節線（140px おき）の 3/4 の間隔。 */
    expect(pickBarRulerStep(70, m)).toEqual({ major: 12, minor: 4 });
    expect(pickBarRulerStep(30, m)).toEqual({ major: 24, minor: 12 });
    expect(pickBarRulerStep(8, m)).toEqual({ major: 96, minor: 48 });
  });

  it("ルーラーの刻み: 拍と 16 分、拍と小節が同じ長さの拍子では、同じ刻みを 2 度並べない", () => {
    /* 5/16: 拍 = 16 分。 */
    const sixteen = meterOf(120, sig(5, 16));
    expect(pickBarRulerStep(500, sixteen)).toEqual({ major: 1, minor: 0 });
    expect(pickBarRulerStep(200, sixteen)).toEqual({ major: 5, minor: 1 });
    expect(pickBarRulerStep(70, sixteen)).toEqual({ major: 10, minor: 5 });
    /* 1/4: 拍 = 小節。 */
    const one = meterOf(120, sig(1, 4));
    expect(pickBarRulerStep(200, one)).toEqual({ major: 4, minor: 1 });
    expect(pickBarRulerStep(70, one)).toEqual({ major: 8, minor: 4 });
    /* 1/16: 16 分 = 拍 = 小節。 */
    const tiny = meterOf(120, sig(1, 16));
    expect(pickBarRulerStep(500, tiny)).toEqual({ major: 1, minor: 0 });
    expect(pickBarRulerStep(70, tiny)).toEqual({ major: 8, minor: 4 });
  });

  it("どの拍子でも、ラベル付きの線は補助線の整数倍の位置にあり、補助線より粗い", () => {
    for (let num = 1; num <= 16; num++) {
      for (const den of [2, 4, 8, 16]) {
        const m = meterOf(120, sig(num, den));
        for (let pps = 8; pps <= 400; pps += 13) {
          const { major, minor } = pickBarRulerStep(pps, m);
          expect(Number.isInteger(major) && major >= 1, `${num}/${den} ${pps}`).toBe(true);
          if (minor) {
            expect(major % minor, `${num}/${den} ${pps}`).toBe(0);
            expect(major, `${num}/${den} ${pps}`).toBeGreaterThan(minor);
          }
          expect(snapGridSteps(pps, m)).toBe(minor || major);
        }
      }
    }
  });

  it("スナップの格子は、3/4・70px/s では拍（0.5 秒）、ズームアウトすると小節（1.5 秒）", () => {
    const m = meterOf(120, sig(3, 4));
    expect(snapGridSteps(70, m)).toBe(4);
    expect(snapGridSec(70, m)).toBe(0.5);
    expect(snapGridSteps(30, m)).toBe(12);
    expect(snapGridSec(30, m)).toBe(1.5);
  });
});

/* ── テンポトラック（#216） ─────────────────────────────────────────── */

describe("テンポトラック: 120BPM → 5 小節目から 60BPM", () => {
  const MEDLEY = [
    { beat: 0, bpm: 120 },
    { beat: 16, bpm: 60 },
  ];
  const m = meterOf(MEDLEY);

  it("点が 1 つの並びは数と同じ Meter（並びを持たない）", () => {
    expect(meterOf([{ beat: 0, bpm: 96 }])).toEqual(meterOf(96));
    expect(m.tempo).toBe(MEDLEY);
    expect(m.bpm).toBe(120);
  });

  it("小節の頭: 4 小節目までは 2 秒おき、5 小節目（8 秒）から 4 秒おき", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map((bar) => secAt(m, bar))).toEqual([0, 2, 4, 6, 8, 12, 16]);
    /* 拍の長さ: 変わり目の手前は 0.5 秒、後ろは 1 秒。 */
    expect(secAt(m, 4, 4) - secAt(m, 4, 3)).toBe(0.5);
    expect(secAt(m, 5, 2) - secAt(m, 5, 1)).toBe(1);
  });

  it("秒 → 位置と往復。変わり目ちょうどは 5.1.1", () => {
    expect(formatBars(8, m)).toBe("5.1.1");
    expect(formatBars(7.99, m)).toBe("4.4.4");
    expect(formatBars(9, m)).toBe("5.2.1");
    expect(formatBars(12, m)).toBe("6.1.1");
    for (let bar = 1; bar <= 12; bar++) {
      for (let beat = 1; beat <= 4; beat++) {
        for (const six of [1, 3]) expect(posAt(secAt(m, bar, beat, six), m)).toEqual({ bar, beat, sixteenth: six });
      }
    }
  });

  it("ルーラーの刻みはいちばん速い区間で決める（遅い区間でもラベルが重ならない）", () => {
    expect(sixteenthSec(m)).toBe(stepSec(120));
    expect(pickBarRulerStep(70, m)).toEqual(pickBarRulerStep(70, meterOf(120)));
    expect(sixteenthSec(meterOf([{ beat: 0, bpm: 60 }, { beat: 8, bpm: 200 }]))).toBe(stepSec(200));
  });
});
