import { describe, expect, it } from "vitest";
import { formatLoudness, integratedLufs, kWeighting, measureLoudness, samplePeakDb, truePeakDb } from "./loudness";

const db = (v: number) => 10 ** (v / 20);

/** 正弦波。peakDb はピークの dBFS。 */
function sine(hz: number, peakDb: number, seconds: number, sampleRate: number, phase = 0): Float32Array {
  const n = Math.round(seconds * sampleRate);
  const out = new Float32Array(n);
  const a = db(peakDb);
  for (let i = 0; i < n; i++) out[i] = a * Math.sin((2 * Math.PI * hz * i) / sampleRate + phase);
  return out;
}

const concat = (...parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

const stereo = (ch: Float32Array) => [ch, ch];

describe("kWeighting", () => {
  /* BS.1770-4 の表 1・表 2 に載っている 48kHz の係数。計算で組んだ係数が
     規格の表と一致することを、式ではなく表の値で確かめる。 */
  it("reproduces the coefficients tabulated in BS.1770 at 48 kHz", () => {
    const [shelf, hpf] = kWeighting(48000);
    expect(shelf.b0).toBeCloseTo(1.53512485958697, 8);
    expect(shelf.b1).toBeCloseTo(-2.69169618940638, 8);
    expect(shelf.b2).toBeCloseTo(1.19839281085285, 8);
    expect(shelf.a1).toBeCloseTo(-1.69065929318241, 8);
    expect(shelf.a2).toBeCloseTo(0.73248077421585, 8);
    expect(hpf.a1).toBeCloseTo(-1.99004745483398, 8);
    expect(hpf.a2).toBeCloseTo(0.99007225036621, 8);
  });

  it("does not reuse the 48 kHz coefficients at 44.1 kHz", () => {
    const [a] = kWeighting(48000);
    const [b] = kWeighting(44100);
    expect(Math.abs(a.b1 - b.b1)).toBeGreaterThan(0.01);
  });
});

describe("integratedLufs", () => {
  /* EBU Tech 3341 の適合テスト 1 に相当: 1kHz・-23dBFS の正弦波を両チャンネル同相で
     入れると -23.0 ±0.1 LUFS。44.1kHz と 48kHz の両方で成り立つこと（係数を
     サンプルレートから作っている確認）。 */
  for (const sr of [44100, 48000]) {
    it(`reads a 1 kHz -23 dBFS stereo sine as -23 LUFS at ${sr} Hz`, () => {
      expect(integratedLufs(stereo(sine(1000, -23, 10, sr)), sr)).toBeCloseTo(-23, 1);
    });
  }

  it("follows the level 1:1", () => {
    const sr = 44100;
    const loud = integratedLufs(stereo(sine(1000, -20, 5, sr)), sr);
    const quiet = integratedLufs(stereo(sine(1000, -26, 5, sr)), sr);
    expect(loud - quiet).toBeCloseTo(6, 2);
  });

  it("counts one channel 3 dB below the same tone on both", () => {
    const sr = 44100;
    const tone = sine(1000, -23, 5, sr);
    expect(integratedLufs([tone, new Float32Array(tone.length)], sr)).toBeCloseTo(-26.01, 1);
    expect(integratedLufs([tone], sr)).toBeCloseTo(-26.01, 1);
  });

  /* K 特性: 低域は落とし、高域は持ち上げる。同じ振幅でも周波数で値が変わる
     （RMS メーターとの違い）。数値は規格のフィルタの周波数特性から。 */
  it("weights by frequency: lows read lower, highs higher", () => {
    const sr = 44100;
    const at = (hz: number) => integratedLufs(stereo(sine(hz, -23, 5, sr)), sr);
    expect(at(50)).toBeLessThan(at(1000) - 2);
    expect(at(8000)).toBeGreaterThan(at(1000) + 2.5);
    /* 高域シェルフは +4dB で頭打ち。1kHz で既に +0.7dB なので差は 3.3dB 強。 */
    expect(at(8000)).toBeLessThan(at(1000) + 4);
  });

  /* 絶対ゲート: -70 LUFS に届かないブロックは数えない。全体がそれより静かなら
     「測定値なし」で、-80 のような値は出さない。すぐ上（-69）なら測れる。 */
  it("has no reading below the -70 LUFS absolute gate, and one just above it", () => {
    const sr = 44100;
    expect(integratedLufs(stereo(sine(1000, -80, 3, sr)), sr)).toBe(-Infinity);
    expect(integratedLufs(stereo(sine(1000, -71, 3, sr)), sr)).toBe(-Infinity);
    expect(integratedLufs(stereo(sine(1000, -69, 3, sr)), sr)).toBeCloseTo(-69, 1);
  });

  it("gates out silence between passages", () => {
    const sr = 44100;
    const tone = sine(1000, -23, 5, sr);
    const gap = new Float32Array(5 * sr);
    /* ゲート無しの平均なら、半分が無音なので 3dB 下がって -26 になる。
       音と無音の境目をまたぐブロック（3 か所 × 3 個）は規格どおり数に入るので、
       そのぶんだけ -23 より下がる（計算上 -23.18）。 */
    const lufs = integratedLufs(stereo(concat(tone, gap, tone, gap)), sr);
    expect(lufs).toBeGreaterThan(-23.3);
    expect(lufs).toBeLessThan(-23);
  });

  it("ignores silence that does not share a block with sound", () => {
    const sr = 44100;
    /* 尻に無音を足しても、境目をまたぐ 3 ブロックぶんしか変わらない——無音を
       10 秒足しても 60 秒足しても同じ値になる。 */
    const tone = sine(1000, -23, 5, sr);
    const short = integratedLufs(stereo(concat(tone, new Float32Array(10 * sr))), sr);
    const long = integratedLufs(stereo(concat(tone, new Float32Array(60 * sr))), sr);
    expect(long).toBeCloseTo(short, 6);
    expect(short).toBeGreaterThan(-23.3);
  });

  it("gates out passages more than 10 LU below the rest (relative gate)", () => {
    const sr = 44100;
    /* -43dBFS は絶対ゲート（-70）は通るが、全体から 10 LU 以上低いので外れる。
       ゲート無しの平均なら -25.97。境目をまたぐ 3 ブロックぶんだけ -23 より下がる。 */
    const lufs = integratedLufs(stereo(concat(sine(1000, -23, 10, sr), sine(1000, -43, 10, sr))), sr);
    expect(lufs).toBeGreaterThan(-23.2);
    expect(lufs).toBeLessThan(-23);
  });

  it("keeps passages within 10 LU of the rest", () => {
    const sr = 44100;
    /* -29dBFS は 6dB 下なので外れず、エネルギー平均（-25.0）になる。 */
    const lufs = integratedLufs(stereo(concat(sine(1000, -23, 10, sr), sine(1000, -29, 10, sr))), sr);
    expect(lufs).toBeCloseTo(-25.0, 1);
  });

  it("has no reading for silence or for less than one 400 ms block", () => {
    expect(integratedLufs(stereo(new Float32Array(44100)), 44100)).toBe(-Infinity);
    expect(integratedLufs(stereo(sine(1000, -23, 0.3, 44100)), 44100)).toBe(-Infinity);
    expect(integratedLufs([], 44100)).toBe(-Infinity);
  });
});

describe("truePeakDb", () => {
  /* fs/4 の正弦波を 45° ずらすと、サンプルは山の両脇（±0.707）にしか落ちず、
     本当の山（1.0）はちょうどサンプルの真ん中に来る。 */
  it("finds the inter-sample peak of an fs/4 sine sampled off its crests", () => {
    const sr = 44100;
    const ch = sine(sr / 4, 0, 1, sr, Math.PI / 4);
    /* 頭と尻をなだらかに立ち上げる。いきなり 0.707 から始めると、その段差が
       帯域制限で山より高く振れ（約 +0.1dB）、定常部の山を測れない。 */
    const ramp = sr / 10;
    for (let i = 0; i < ramp; i++) {
      const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / ramp);
      ch[i] *= g;
      ch[ch.length - 1 - i] *= g;
    }
    expect(samplePeakDb([ch])).toBeCloseTo(-3.01, 2);
    expect(truePeakDb([ch])).toBeCloseTo(0, 1);
    expect(truePeakDb([ch])).toBeGreaterThan(samplePeakDb([ch]) + 2.9);
  });

  it("matches the sample peak when the crests are well sampled", () => {
    const ch = sine(100, -6, 1, 44100);
    expect(truePeakDb([ch])).toBeCloseTo(-6, 1);
    expect(truePeakDb([ch])).toBeGreaterThanOrEqual(samplePeakDb([ch]));
  });

  it("takes the loudest channel", () => {
    const sr = 44100;
    expect(truePeakDb([sine(100, -12, 0.5, sr), sine(100, -3, 0.5, sr)])).toBeCloseTo(-3, 1);
  });

  /* 0dBFS に張り付いた矩形波は、帯域制限すると角が 0dBFS を超えて振れる。
     「サンプルは 0dBFS を超えていないのに再生でクリップする」典型。 */
  it("reports overshoot above 0 dBTP for a full-scale square wave", () => {
    const ch = new Float32Array(4410);
    for (let i = 0; i < ch.length; i++) ch[i] = Math.floor(i / 5) % 2 ? -1 : 1;
    expect(samplePeakDb([ch])).toBe(0);
    expect(truePeakDb([ch])).toBeGreaterThan(1);
  });

  it("is -Infinity for silence and empty input", () => {
    expect(truePeakDb([new Float32Array(100)])).toBe(-Infinity);
    expect(truePeakDb([])).toBe(-Infinity);
  });
});

describe("measureLoudness / formatLoudness", () => {
  it("formats the way the export log shows it", () => {
    expect(formatLoudness({ integrated: -14.23, truePeak: -0.84, samplePeak: -1 })).toBe("-14.2 LUFS / TP -0.8 dBTP");
  });

  it("says why there is no reading instead of printing -Infinity", () => {
    const text = formatLoudness(measureLoudness(stereo(new Float32Array(44100)), 44100));
    expect(text).not.toContain("Infinity");
    expect(text).toContain("測定不能");
  });

  it("measures both figures in one call", () => {
    const sr = 44100;
    const m = measureLoudness(stereo(sine(1000, -23, 3, sr)), sr);
    expect(m.integrated).toBeCloseTo(-23, 1);
    expect(m.truePeak).toBeCloseTo(-23, 1);
    expect(m.samplePeak).toBeLessThanOrEqual(m.truePeak);
  });
});
