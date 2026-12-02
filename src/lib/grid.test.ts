import { describe, expect, it } from "vitest";
import {
  BARS_MAX,
  BPM_MAX,
  BPM_MIN,
  DEFAULT_BPM,
  DEFAULT_TIME_SIG,
  PATTERN_STEPS_MAX,
  TIME_SIG_DENS,
  barsLimit,
  barsToHold,
  clampBpm,
  groupStepsOf,
  isCompound,
  isTimeSig,
  normalizeBpm,
  normalizeTimeSig,
  sameTimeSig,
  spanOf,
  stepSec,
  stepsDuration,
  stepsPerBarOf,
  stepsPerBeatOf,
  timeSigLabel,
} from "./grid";

describe("normalizeBpm（#210）", () => {
  it("範囲内の値はそのまま通す", () => {
    expect(normalizeBpm(96)).toBe(96);
    expect(normalizeBpm(BPM_MIN)).toBe(BPM_MIN);
    expect(normalizeBpm(BPM_MAX)).toBe(BPM_MAX);
  });

  it("範囲外は 40〜240 に丸める", () => {
    expect(normalizeBpm(0)).toBe(40);
    expect(normalizeBpm(-30)).toBe(40);
    expect(normalizeBpm(39.99)).toBe(40);
    expect(normalizeBpm(1000)).toBe(240);
  });

  it("小数は持てて、第 2 位までにそろえる", () => {
    expect(normalizeBpm(92.5)).toBe(92.5);
    expect(normalizeBpm(120.004)).toBe(120);
    expect(normalizeBpm(100 / 3)).toBe(40);
    expect(normalizeBpm(400 / 3)).toBe(133.33);
  });

  it("数でない値・NaN・無限大は既定の 120", () => {
    expect(DEFAULT_BPM).toBe(120);
    expect(normalizeBpm(undefined)).toBe(120);
    expect(normalizeBpm(null)).toBe(120);
    expect(normalizeBpm("96")).toBe(120);
    expect(normalizeBpm(Number.NaN)).toBe(120);
    expect(normalizeBpm(Number.POSITIVE_INFINITY)).toBe(120);
  });
});

describe("clampBpm（#234）", () => {
  it("範囲内はそのまま、範囲外は 40〜240 に丸める（小数はそろえない）", () => {
    expect(clampBpm(96)).toBe(96);
    expect(clampBpm(92.505)).toBe(92.505);
    expect(clampBpm(10)).toBe(BPM_MIN);
    expect(clampBpm(1000)).toBe(BPM_MAX);
  });

  it("NaN・無限大は既定の 120 に倒す（NaN を素通ししない）", () => {
    expect(clampBpm(Number.NaN)).toBe(DEFAULT_BPM);
    expect(clampBpm(Number.POSITIVE_INFINITY)).toBe(DEFAULT_BPM);
    expect(clampBpm(Number.NEGATIVE_INFINITY)).toBe(DEFAULT_BPM);
  });

  it("normalizeBpm は clampBpm を小数第 2 位にそろえたもの", () => {
    for (const v of [Number.NaN, Number.POSITIVE_INFINITY, -1, 0, 39.999, 40, 92.505, 133.3333, 240, 240.01, 1e9]) {
      expect(normalizeBpm(v)).toBe(Math.round(clampBpm(v) * 100) / 100);
    }
  });
});

describe("格子の長さ", () => {
  it("テンポが NaN・無限大でも有限の長さを返す（120BPM として数える）", () => {
    expect(stepSec(Number.NaN)).toBe(stepSec(120));
    expect(stepSec(Number.POSITIVE_INFINITY)).toBe(stepSec(120));
    expect(stepsDuration(Number.NaN, 16)).toBe(2);
    expect(stepsDuration(Number.NEGATIVE_INFINITY, 16)).toBe(2);
  });


  it("120BPM の 16 分は 0.125 秒、1 小節は 2 秒", () => {
    expect(stepSec(120)).toBeCloseTo(0.125, 10);
    expect(stepsDuration(120, 16)).toBeCloseTo(2, 10);
  });

  it("長さは「ステップ数 × 16 分の秒」ちょうど（小節線と同じ式）", () => {
    for (const bpm of [40, 90, 93, 120, 133.33, 177.77, 240]) {
      for (const steps of [12, 14, 20, 24, 36, 42]) expect(stepsDuration(bpm, steps)).toBe(steps * stepSec(bpm));
    }
    expect(stepsDuration(120, 12)).toBe(1.5);
    expect(stepsDuration(120, -3)).toBe(0);
  });
});

const sig = (num: number, den: number) => ({ num, den });

describe("拍子（#219）", () => {
  it("1 小節のステップ数は 16 × 分子 / 分母", () => {
    expect(stepsPerBarOf(sig(4, 4))).toBe(16);
    expect(stepsPerBarOf(sig(3, 4))).toBe(12);
    expect(stepsPerBarOf(sig(6, 8))).toBe(12);
    expect(stepsPerBarOf(sig(7, 8))).toBe(14);
    expect(stepsPerBarOf(sig(5, 4))).toBe(20);
    expect(stepsPerBarOf(sig(2, 2))).toBe(16);
    expect(stepsPerBarOf(sig(1, 16))).toBe(1);
    expect(stepsPerBarOf(sig(16, 2))).toBe(128);
  });

  it("選べる拍子はどれも、1 小節が整数個のステップになる", () => {
    for (let num = 1; num <= 16; num++) {
      for (const den of TIME_SIG_DENS) {
        expect(Number.isInteger(stepsPerBarOf(sig(num, den))), `${num}/${den}`).toBe(true);
        expect(stepsPerBarOf(sig(num, den))).toBe(num * stepsPerBeatOf(sig(num, den)));
      }
    }
  });

  it("1 拍は分母の音符。4 分 → 4 ステップ、8 分 → 2、16 分 → 1、2 分 → 8", () => {
    expect(stepsPerBeatOf(sig(4, 4))).toBe(4);
    expect(stepsPerBeatOf(sig(6, 8))).toBe(2);
    expect(stepsPerBeatOf(sig(5, 16))).toBe(1);
    expect(stepsPerBeatOf(sig(2, 2))).toBe(8);
  });

  it("既定は 4/4。表示は 分子/分母", () => {
    expect(DEFAULT_TIME_SIG).toEqual({ num: 4, den: 4 });
    expect(timeSigLabel(sig(6, 8))).toBe("6/8");
    expect(timeSigLabel(sig(12, 16))).toBe("12/16");
  });

  it("isTimeSig: 分子は 1〜16 の整数、分母は 2 / 4 / 8 / 16 だけ", () => {
    for (const ok of [sig(1, 2), sig(4, 4), sig(16, 16), sig(7, 8)]) expect(isTimeSig(ok)).toBe(true);
    for (const bad of [sig(0, 4), sig(17, 4), sig(3.5, 4), sig(4, 3), sig(4, 1), sig(4, 32), sig(Number.NaN, 4)]) {
      expect(isTimeSig(bad), JSON.stringify(bad)).toBe(false);
    }
    for (const bad of [null, undefined, "3/4", 34, [3, 4], {}, { num: "3", den: 4 }, { num: 3 }]) {
      expect(isTimeSig(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("normalizeTimeSig: 受け取れない値はまとめて 4/4。余分な項目は落とす", () => {
    expect(normalizeTimeSig(sig(3, 4))).toEqual({ num: 3, den: 4 });
    expect(normalizeTimeSig({ num: 6, den: 8, extra: 1 })).toEqual({ num: 6, den: 8 });
    /* 片方だけ丸めて「誰も選んでいない拍子」を作らない。 */
    expect(normalizeTimeSig(sig(5, 3))).toEqual({ num: 4, den: 4 });
    expect(normalizeTimeSig(sig(99, 8))).toEqual({ num: 4, den: 4 });
    for (const bad of [undefined, null, "6/8", 3]) expect(normalizeTimeSig(bad)).toEqual({ num: 4, den: 4 });
    /* 既定値のオブジェクトを使い回さない（書き換えられても既定が壊れない）。 */
    expect(normalizeTimeSig(undefined)).not.toBe(DEFAULT_TIME_SIG);
  });

  it("sameTimeSig は値で比べる。3/4 と 6/8 は別の拍子", () => {
    expect(sameTimeSig(sig(3, 4), sig(3, 4))).toBe(true);
    expect(sameTimeSig(sig(3, 4), sig(6, 8))).toBe(false);
  });

  it("複合拍子は、分子が 3 の倍数で 3 より大きく、分母が 8 か 16", () => {
    for (const s of [sig(6, 8), sig(9, 8), sig(12, 8), sig(6, 16), sig(15, 16)]) expect(isCompound(s)).toBe(true);
    for (const s of [sig(3, 8), sig(3, 4), sig(6, 4), sig(4, 4), sig(7, 8), sig(12, 2)]) expect(isCompound(s)).toBe(false);
  });

  it("格子の区切り: ふつうは 1 拍ごと、複合拍子は 3 拍ごと（6/8 は 3 + 3）", () => {
    expect(groupStepsOf(sig(4, 4))).toBe(4);
    expect(groupStepsOf(sig(3, 4))).toBe(4);
    expect(groupStepsOf(sig(6, 8))).toBe(6);
    expect(groupStepsOf(sig(12, 8))).toBe(6);
    expect(groupStepsOf(sig(7, 8))).toBe(2);
    expect(groupStepsOf(sig(6, 16))).toBe(3);
    expect(groupStepsOf(sig(2, 2))).toBe(8);
  });
});

describe("パターンの小節数（#219）", () => {
  it("barsToHold: 今のステップが全部入る最小の小節数に切り上げる", () => {
    /* 4/4 の 2 小節（32 ステップ）は 3/4 では 3 小節。 */
    expect(barsToHold(32, 12)).toBe(3);
    expect(barsToHold(16, 12)).toBe(2);
    expect(barsToHold(24, 12)).toBe(2);
    expect(barsToHold(36, 16)).toBe(3);
    expect(barsToHold(12, 16)).toBe(1);
    expect(barsToHold(0, 16)).toBe(1);
  });

  it("spanOf: 最後の小節に掛かる整数だけを通し、ほかは格子の全長にする", () => {
    /* 3/4 の 3 小節（36 ステップ）。25〜36 が正当。 */
    expect(spanOf(32, 3, 12)).toBe(32);
    expect(spanOf(36, 3, 12)).toBe(36);
    expect(spanOf(25, 3, 12)).toBe(25);
    for (const bad of [24, 0, -1, 37, 30.5, Number.NaN, "32", null, undefined]) expect(spanOf(bad, 3, 12)).toBe(36);
  });

  it("画面で選べる 4 小節を超えても切らない。歯止めは 1024 ステップ", () => {
    expect(BARS_MAX).toBe(4);
    expect(barsToHold(64, 12)).toBe(6);
    expect(barsToHold(64, 1)).toBe(64);
    expect(barsLimit(16)).toBe(PATTERN_STEPS_MAX / 16);
    expect(barsLimit(12)).toBe(85);
    expect(barsLimit(1)).toBe(1024);
    /* 1 小節が長い拍子でも、選べる 4 小節は必ず通す。 */
    expect(barsLimit(128)).toBe(8);
    expect(barsLimit(512)).toBe(4);
    expect(barsToHold(100_000, 16)).toBe(64);
  });
});
