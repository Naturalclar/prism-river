import { describe, expect, it } from "vitest";
import { LiveLoudness, formatLufs, lufsBarPos } from "./liveloudness";
import { integratedLufs, kWeighting, kWeightingIir, stepEnergies, stepFrames } from "./loudness";

const SR = 48000;

function sine(hz: number, amp: number, seconds: number): Float32Array {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR);
  return out;
}

/** 再生中の経路と同じく、100ms ごとの K 特性後の二乗和を 1 つずつ渡す。 */
function feed(live: LiveLoudness, channels: Float32Array[]): void {
  for (const e of stepEnergies(channels, SR).sums) live.push(e);
}

describe("kWeightingIir", () => {
  it("passes the same coefficients as kWeighting to IIRFilterNode (a0 = 1)", () => {
    for (const sr of [44100, 48000, 96000]) {
      const iir = kWeightingIir(sr);
      const bq = kWeighting(sr);
      expect(iir).toHaveLength(2);
      for (let i = 0; i < 2; i++) {
        expect(iir[i].feedforward).toEqual([bq[i].b0, bq[i].b1, bq[i].b2]);
        expect(iir[i].feedback).toEqual([1, bq[i].a1, bq[i].a2]);
      }
    }
  });
});

describe("LiveLoudness", () => {
  it("reads a stereo 1 kHz sine at -23 dBFS as -23 LUFS momentary and short-term", () => {
    const live = new LiveLoudness(SR);
    const ch = sine(1000, 10 ** (-23 / 20), 4);
    feed(live, [ch, ch]);
    const r = live.read();
    expect(r.momentary).toBeCloseTo(-23, 1);
    expect(r.shortTerm).toBeCloseTo(-23, 1);
    expect(r.integrated).toBeCloseTo(-23, 1);
  });

  it("matches the offline integrated loudness when fed the whole mix in order", () => {
    /* 大きい区間と小さい区間（相対ゲートで落ちる）を混ぜて、ゲーティングまで同じことを見る。 */
    const loud = sine(440, 0.5, 3);
    const quiet = sine(3000, 0.01, 2);
    const mid = sine(80, 0.3, 2.5);
    const ch = new Float32Array(loud.length + quiet.length + mid.length);
    ch.set(loud, 0);
    ch.set(quiet, loud.length);
    ch.set(mid, loud.length + quiet.length);
    const live = new LiveLoudness(SR);
    feed(live, [ch, ch]);
    expect(live.read().integrated).toBeCloseTo(integratedLufs([ch, ch], SR), 9);
  });

  it("shows nothing until 400 ms have arrived after a restart, and keeps the integrated total", () => {
    const live = new LiveLoudness(SR);
    const ch = sine(1000, 0.1, 1);
    feed(live, [ch, ch]);
    const before = live.read().integrated;
    live.restart();
    expect(live.read().momentary).toBeNull();
    expect(live.read().shortTerm).toBeNull();
    expect(live.read().integrated).toBe(before);
    /* 3 刻みでは窓が埋まらない。4 刻み目で出る。 */
    const step = stepFrames(SR);
    for (let i = 0; i < 3; i++) live.push(0.01 * step);
    expect(live.read().momentary).toBeNull();
    live.push(0.01 * step);
    expect(live.read().momentary).not.toBeNull();
  });

  it("uses what it has for short-term until 3 s have arrived", () => {
    const live = new LiveLoudness(SR);
    const step = stepFrames(SR);
    /* 1 秒は大きく、その後 0.5 秒は小さい。Short-term は 1.5 秒ぶんの平均。 */
    for (let i = 0; i < 10; i++) live.push(0.1 * step);
    for (let i = 0; i < 5; i++) live.push(0.001 * step);
    const r = live.read();
    const expected = -0.691 + 10 * Math.log10((10 * 0.1 + 5 * 0.001) / 15);
    expect(r.shortTerm).toBeCloseTo(expected, 9);
    /* Momentary は直近 400ms だけ（小さい側）。 */
    expect(r.momentary).toBeCloseTo(-0.691 + 10 * Math.log10(0.001), 9);
  });

  it("does not form a block across a restart (the gap is not counted)", () => {
    const live = new LiveLoudness(SR);
    const step = stepFrames(SR);
    for (let i = 0; i < 3; i++) live.push(0.1 * step);
    live.restart();
    for (let i = 0; i < 3; i++) live.push(0.1 * step);
    expect(live.read().integrated).toBe(-Infinity);
    expect(live.read().seconds).toBe(0);
  });

  it("forgets the integrated total on reset", () => {
    const live = new LiveLoudness(SR);
    const ch = sine(1000, 0.1, 1);
    feed(live, [ch, ch]);
    expect(live.read().seconds).toBeGreaterThan(0);
    live.resetIntegrated();
    expect(live.read().integrated).toBe(-Infinity);
    expect(live.read().seconds).toBe(0);
    /* 窓は残るので、Momentary はそのまま出る。 */
    expect(live.read().momentary).not.toBeNull();
  });

  it("reads silence as -Infinity, not as no measurement", () => {
    const live = new LiveLoudness(SR);
    for (let i = 0; i < 4; i++) live.push(0);
    expect(live.read().momentary).toBe(-Infinity);
  });
});

describe("display helpers", () => {
  it("formats missing, silent and measured values", () => {
    expect(formatLufs(null)).toBe("—");
    expect(formatLufs(-Infinity)).toBe("-∞");
    expect(formatLufs(-23.04)).toBe("-23.0");
  });

  it("maps -60..0 LUFS onto the bar", () => {
    expect(lufsBarPos(null)).toBe(0);
    expect(lufsBarPos(-Infinity)).toBe(0);
    expect(lufsBarPos(-60)).toBe(0);
    expect(lufsBarPos(-30)).toBeCloseTo(0.5);
    expect(lufsBarPos(3)).toBe(1);
  });
});
