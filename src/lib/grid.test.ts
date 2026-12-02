import { describe, expect, it } from "vitest";
import { BPM_MAX, BPM_MIN, DEFAULT_BPM, barsDuration, normalizeBpm, stepSec } from "./grid";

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

describe("格子の長さ", () => {
  it("120BPM の 16 分は 0.125 秒、1 小節は 2 秒", () => {
    expect(stepSec(120)).toBeCloseTo(0.125, 10);
    expect(barsDuration(120, 1)).toBeCloseTo(2, 10);
  });
});
