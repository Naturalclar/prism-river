import { describe, expect, it } from "vitest";
import {
  METER_MAX_DB,
  METER_MIN_DB,
  NO_HOLD,
  PEAK_HOLD_MS,
  formatDb,
  holdPeak,
  isClip,
  measure,
  meterPos,
  toDb,
} from "./meter";

/** 周期がちょうど窓に収まる正弦波（端数の周期が入ると RMS が理論値からずれる）。 */
function sine(amp: number, n = 1024, cycles = 8): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * cycles * i) / n);
  return out;
}

describe("measure → dBFS", () => {
  it("フルスケールの正弦波はピーク 0dBFS・RMS 約 −3dBFS", () => {
    const { peak, rms } = measure(sine(1));
    expect(toDb(peak)).toBeCloseTo(0, 3);
    expect(toDb(rms)).toBeCloseTo(-3.0103, 3);
  });

  it("振幅を半分にすると、ピークも RMS も約 6dB 下がる", () => {
    const full = measure(sine(1));
    const half = measure(sine(0.5));
    expect(toDb(half.peak) - toDb(full.peak)).toBeCloseTo(-6.0206, 3);
    expect(toDb(half.rms) - toDb(full.rms)).toBeCloseTo(-6.0206, 3);
  });

  it("負の側に振れたサンプルもピークに数える", () => {
    expect(measure([0.1, -0.8, 0.3]).peak).toBeCloseTo(0.8, 6);
  });

  it("矩形波（±1）はピークも RMS も 0dBFS", () => {
    const { peak, rms } = measure([1, -1, 1, -1]);
    expect(toDb(peak)).toBe(0);
    expect(toDb(rms)).toBe(0);
  });

  it("無音と空の窓は −∞", () => {
    expect(toDb(measure(new Float32Array(256)).peak)).toBe(-Infinity);
    expect(toDb(measure(new Float32Array(256)).rms)).toBe(-Infinity);
    expect(measure([])).toEqual({ peak: 0, rms: 0 });
  });

  it("toDb は 0 以下と NaN を −∞ にする", () => {
    expect(toDb(0)).toBe(-Infinity);
    expect(toDb(-1)).toBe(-Infinity);
    expect(toDb(Number.NaN)).toBe(-Infinity);
    expect(toDb(2)).toBeCloseTo(6.0206, 3);
  });
});

describe("meterPos", () => {
  it("−60dB が下端、+6dB が上端、その間は dB に対して直線", () => {
    expect(meterPos(METER_MIN_DB)).toBe(0);
    expect(meterPos(METER_MAX_DB)).toBe(1);
    expect(meterPos(0)).toBeCloseTo(60 / 66, 6);
    expect(meterPos(-27)).toBeCloseTo(0.5, 6);
    /* 同じ 12dB の差は、どこでも同じ幅。 */
    expect(meterPos(-12) - meterPos(-24)).toBeCloseTo(meterPos(-36) - meterPos(-48), 6);
  });

  it("範囲の外は端に張り付く", () => {
    expect(meterPos(-Infinity)).toBe(0);
    expect(meterPos(-90)).toBe(0);
    expect(meterPos(12)).toBe(1);
    expect(meterPos(Number.NaN)).toBe(0);
  });
});

describe("isClip", () => {
  it("0dBFS ちょうどは数えず、超えたら数える", () => {
    expect(isClip(1)).toBe(false);
    expect(isClip(0.999)).toBe(false);
    expect(isClip(1.0001)).toBe(true);
  });
});

describe("formatDb", () => {
  it("小数 1 桁。正の値には + を付ける", () => {
    expect(formatDb(-3.24)).toBe("-3.2");
    expect(formatDb(-12)).toBe("-12.0");
    expect(formatDb(1.46)).toBe("+1.5");
  });

  it("0 に丸まる値は符号なしの 0.0", () => {
    expect(formatDb(0)).toBe("0.0");
    expect(formatDb(-0.04)).toBe("0.0");
    expect(formatDb(0.04)).toBe("0.0");
  });

  it("目盛りの下端以下は −∞", () => {
    expect(formatDb(-Infinity)).toBe("-∞");
    expect(formatDb(-60)).toBe("-∞");
    expect(formatDb(-59.9)).toBe("-59.9");
  });
});

describe("holdPeak", () => {
  it("大きい値が来たらすぐ入れ替える", () => {
    const a = holdPeak(NO_HOLD, -20, 100);
    expect(a).toEqual({ db: -20, at: 100 });
    expect(holdPeak(a, -6, 200)).toEqual({ db: -6, at: 200 });
  });

  it("下がっても保持時間の間は残し、過ぎたら今の値へ落とす", () => {
    const a = holdPeak(NO_HOLD, -6, 0);
    const b = holdPeak(a, -30, PEAK_HOLD_MS - 1);
    expect(b).toEqual({ db: -6, at: 0 });
    const c = holdPeak(b, -30, PEAK_HOLD_MS);
    expect(c).toEqual({ db: -30, at: PEAK_HOLD_MS });
  });

  it("同じ値が続く間は保持を延ばす", () => {
    const a = holdPeak(NO_HOLD, -6, 0);
    const b = holdPeak(a, -6, 1000);
    expect(b.at).toBe(1000);
    /* 最後に −6 を見てから数える。 */
    expect(holdPeak(b, -40, 1000 + PEAK_HOLD_MS - 1).db).toBe(-6);
  });

  it("無音になったら、期限のあと −∞ に戻る", () => {
    const a = holdPeak(NO_HOLD, -6, 0);
    expect(holdPeak(a, -Infinity, PEAK_HOLD_MS + 1).db).toBe(-Infinity);
  });
});
