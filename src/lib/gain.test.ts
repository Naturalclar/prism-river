import { describe, expect, it } from "vitest";
import {
  addDb,
  applyDbDelta,
  clampGain,
  dbToGain,
  FADER_UNITY,
  faderToGain,
  formatDb,
  GAIN_MAX,
  GAIN_MAX_DB,
  gainToDb,
  gainToFader,
  parseDb,
  STEP_FLOOR_DB,
  stepDb,
} from "./gain";

describe("gainToDb / dbToGain", () => {
  it("round-trips unity, half and silence", () => {
    expect(gainToDb(1)).toBe(0);
    expect(dbToGain(0)).toBe(1);
    expect(gainToDb(0.5)).toBeCloseTo(-6.0206, 4);
    expect(dbToGain(gainToDb(0.5))).toBeCloseTo(0.5, 12);
    expect(gainToDb(0)).toBe(-Infinity);
    expect(dbToGain(-Infinity)).toBe(0);
  });

  it("treats negative gains as silence", () => {
    expect(gainToDb(-0.1)).toBe(-Infinity);
  });

  it("puts the top of the range at +6dB", () => {
    expect(GAIN_MAX_DB).toBe(6);
    expect(gainToDb(GAIN_MAX)).toBeCloseTo(6, 12);
    expect(GAIN_MAX).toBeCloseTo(1.9953, 4);
  });
});

describe("addDb", () => {
  /* ミックス操作 API の gainDbDelta と同じ計算。 */
  it("multiplies by the dB delta", () => {
    expect(addDb(0.8, 0)).toBe(0.8);
    expect(addDb(1, -6)).toBeCloseTo(0.5012, 4);
    expect(gainToDb(addDb(0.25, 3))).toBeCloseTo(gainToDb(0.25) + 3, 10);
  });
});

describe("clampGain", () => {
  it("keeps the saved range 0..+6dB", () => {
    expect(clampGain(0.42)).toBe(0.42);
    expect(clampGain(-1)).toBe(0);
    expect(clampGain(5)).toBe(GAIN_MAX);
    expect(clampGain(Number.NaN)).toBe(0);
    expect(clampGain(Infinity)).toBe(GAIN_MAX);
  });

  /* 前の上限（1.4）で保存した値は、そのまま読める。 */
  it("leaves the old maximum alone", () => {
    expect(clampGain(1.4)).toBe(1.4);
  });
});

describe("faderToGain / gainToFader", () => {
  it("maps the ends to silence and +6dB", () => {
    expect(faderToGain(0)).toBe(0);
    expect(faderToGain(1)).toBeCloseTo(GAIN_MAX, 12);
    expect(gainToFader(0)).toBe(0);
    expect(gainToFader(GAIN_MAX)).toBeCloseTo(1, 12);
  });

  it("round-trips positions and gains", () => {
    for (const p of [0.01, 0.2, 0.5, FADER_UNITY, 0.9, 1]) expect(gainToFader(faderToGain(p))).toBeCloseTo(p, 12);
    for (const g of [0.001, 0.1, 0.42, 0.85, 1, 1.4, GAIN_MAX]) expect(faderToGain(gainToFader(g))).toBeCloseTo(g, 12);
  });

  /* 0dB 付近が広く、下が詰まる: −20〜0dB がつまみの幅の 4 割ほどを占める。 */
  it("gives the -20..0dB range a wide part of the travel", () => {
    expect(FADER_UNITY).toBeCloseTo(0.794, 3);
    const span = FADER_UNITY - gainToFader(dbToGain(-20));
    expect(span).toBeGreaterThan(0.35);
    /* 線形のつまみ（倍率をそのまま 0〜上限に並べる）なら同じ範囲は 0.45 で、−40dB 以下は 0.005 しかない。
       カーブでは −60〜−40dB にも幅が残る。 */
    expect(gainToFader(dbToGain(-40)) - gainToFader(dbToGain(-60))).toBeGreaterThan(0.05);
  });

  it("is monotonic", () => {
    let prev = -1;
    for (let p = 0; p <= 1.0001; p += 0.01) {
      const g = faderToGain(p);
      expect(g).toBeGreaterThan(prev);
      prev = g;
    }
  });

  it("clamps out-of-range positions and gains", () => {
    expect(faderToGain(-0.5)).toBe(0);
    expect(faderToGain(2)).toBeCloseTo(GAIN_MAX, 12);
    expect(faderToGain(Number.NaN)).toBe(0);
    expect(gainToFader(10)).toBeCloseTo(1, 12);
  });
});

describe("formatDb", () => {
  it("shows signed tenths of a dB", () => {
    expect(formatDb(1)).toBe("0.0 dB");
    expect(formatDb(dbToGain(1.5))).toBe("+1.5 dB");
    expect(formatDb(0.5)).toBe("-6.0 dB");
    expect(formatDb(GAIN_MAX)).toBe("+6.0 dB");
    expect(formatDb(dbToGain(-12.34))).toBe("-12.3 dB");
  });

  it("shows silence as -∞", () => {
    expect(formatDb(0)).toBe("-∞");
  });

  it("does not show a sign on values that round to unity", () => {
    expect(formatDb(dbToGain(-0.04))).toBe("0.0 dB");
    expect(formatDb(dbToGain(0.04))).toBe("0.0 dB");
  });

  it("drops the decimal below -100dB", () => {
    expect(formatDb(dbToGain(-99.9))).toBe("-99.9 dB");
    expect(formatDb(dbToGain(-150.4))).toBe("-150 dB");
  });
});

describe("parseDb", () => {
  it("reads typed dB values", () => {
    expect(parseDb("-6")).toBeCloseTo(dbToGain(-6), 12);
    expect(parseDb(" -6 dB ")).toBeCloseTo(dbToGain(-6), 12);
    expect(parseDb("+1.5db")).toBeCloseTo(dbToGain(1.5), 12);
    expect(parseDb("0")).toBe(1);
    expect(parseDb(".5")).toBeCloseTo(dbToGain(0.5), 12);
    expect(parseDb("−3")).toBeCloseTo(dbToGain(-3), 12);
  });

  /* 日本語入力が ON のまま打った形（#241 のレビュー）。欄は type="text" なので IME が掛かる。 */
  it("reads full-width and IME forms", () => {
    expect(parseDb("－６")).toBeCloseTo(dbToGain(-6), 12);
    expect(parseDb("ー6")).toBeCloseTo(dbToGain(-6), 12);
    expect(parseDb("ー６")).toBeCloseTo(dbToGain(-6), 12);
    expect(parseDb("＋１．５")).toBeCloseTo(dbToGain(1.5), 12);
    expect(parseDb("−3")).toBeCloseTo(dbToGain(-3), 12);
    expect(parseDb("－６ｄＢ")).toBeCloseTo(dbToGain(-6), 12);
    expect(parseDb("ー∞")).toBe(0);
    expect(parseDb("　-6　")).toBeCloseTo(dbToGain(-6), 12);
  });

  it("reads silence", () => {
    expect(parseDb("-∞")).toBe(0);
    expect(parseDb("-inf")).toBe(0);
    expect(parseDb("-Infinity")).toBe(0);
  });

  it("clamps above +6dB", () => {
    expect(parseDb("+12")).toBe(GAIN_MAX);
  });

  it("rejects what is not a number", () => {
    expect(parseDb("")).toBeNull();
    expect(parseDb("  ")).toBeNull();
    expect(parseDb("abc")).toBeNull();
    expect(parseDb("1e3")).toBeNull();
    expect(parseDb("0x10")).toBeNull();
    expect(parseDb("--6")).toBeNull();
    expect(parseDb("dB")).toBeNull();
  });

  it("round-trips its own display", () => {
    for (const g of [0, 0.5, 1, dbToGain(1.5), GAIN_MAX]) {
      const back = parseDb(formatDb(g))!;
      expect(formatDb(back)).toBe(formatDb(g));
    }
  });
});

describe("applyDbDelta", () => {
  /* ミックス操作 API の gainDbDelta の上限は +6dB（#241。前は倍率 1.4 ≈ +2.9dB）。 */
  it("accepts results up to +6dB", () => {
    /* 0.85 に +4.5dB は 1.427 倍。前の上限 1.4 では断っていた。 */
    expect(applyDbDelta(0.85, 4.5)).toBeCloseTo(1.427, 3);
    expect(applyDbDelta(1, 6)).toBe(GAIN_MAX);
    expect(applyDbDelta(0.5, 0)).toBe(0.5);
    expect(applyDbDelta(0.5, -200)).toBeGreaterThan(0);
  });

  it("rejects results just above +6dB", () => {
    expect(applyDbDelta(1, 6.001)).toBeNull();
    expect(applyDbDelta(GAIN_MAX, 0.001)).toBeNull();
    expect(applyDbDelta(0.85, 40)).toBeNull();
  });

  it("rejects non-numbers", () => {
    expect(applyDbDelta(1, Number.NaN)).toBeNull();
    expect(applyDbDelta(1, Infinity)).toBeNull();
    expect(applyDbDelta(1, -Infinity)).toBeNull();
  });
});

describe("stepDb", () => {
  it("moves to the next whole dB", () => {
    expect(gainToDb(stepDb(0.85, 1, 1))).toBeCloseTo(-1, 9);
    expect(gainToDb(stepDb(0.85, -1, 1))).toBeCloseTo(-2, 9);
    expect(gainToDb(stepDb(1, 1, 1))).toBeCloseTo(1, 9);
    expect(gainToDb(stepDb(1, -1, 1))).toBeCloseTo(-1, 9);
  });

  it("keeps stepping from values already on the grid", () => {
    let g = 1;
    for (let i = 0; i < 12; i++) g = stepDb(g, -1, 1);
    expect(gainToDb(g)).toBeCloseTo(-12, 9);
    for (let i = 0; i < 30; i++) g = stepDb(g, 1, 0.1);
    expect(gainToDb(g)).toBeCloseTo(-9, 9);
  });

  it("stops at +6dB", () => {
    expect(stepDb(dbToGain(5.5), 1, 1)).toBe(GAIN_MAX);
    expect(stepDb(GAIN_MAX, 1, 6)).toBe(GAIN_MAX);
    expect(gainToDb(stepDb(GAIN_MAX, -1, 6))).toBeCloseTo(0, 9);
  });

  it("goes between the floor and silence", () => {
    expect(gainToDb(stepDb(0, 1, 1))).toBeCloseTo(STEP_FLOOR_DB, 9);
    expect(stepDb(0, -1, 1)).toBe(0);
    expect(stepDb(dbToGain(STEP_FLOOR_DB), -1, 1)).toBe(0);
    /* マウスで床より下に置いた値も、↑ は床まで上がる（中途半端な −79dB には行かない）。 */
    expect(gainToDb(stepDb(dbToGain(-80), 1, 1))).toBeCloseTo(STEP_FLOOR_DB, 9);
    expect(stepDb(dbToGain(-80), -1, 1)).toBe(0);
  });
});
