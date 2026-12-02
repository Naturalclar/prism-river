import { describe, expect, it } from "vitest";
import { formatLoudness, integratedLufs, overshootNote, kWeighting, measureLoudness, samplePeakDb, truePeakDb } from "./loudness";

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

/** 頭と尻を 50ms かけてなだらかに立ち上げ / 立ち下げる（切り口の影響を測定から外す）。 */
function fade(ch: Float32Array, ramp = 2205): Float32Array {
  for (let i = 0; i < ramp; i++) {
    const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / ramp);
    ch[i] *= g;
    ch[ch.length - 1 - i] *= g;
  }
  return ch;
}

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

  /* 相対ゲートの基準は「絶対ゲートを通ったブロック」の平均（2 段）。長い無音を
     基準に混ぜると基準が下がり、-37 の区間が残って約 -26 になってしまう。 */
  it("sets the relative gate from the blocks that passed the absolute gate", () => {
    const sr = 44100;
    const lufs = integratedLufs(
      stereo(concat(sine(1000, -23, 10, sr), sine(1000, -37, 10, sr), new Float32Array(60 * sr))),
      sr,
    );
    expect(lufs).toBeCloseTo(-23.05, 1);
  });

  /* 相対ゲートの幅は -10 LU。-23 と -32 の基準は -25.5 - 10 = -35.5、-23 と -34.5 の
     基準は -25.7 - 10 = -35.7 で、どちらの静かな側もぎりぎり残る（-8 LU なら
     -34.5 の側が外れて -23 付近になる）。 */
  it("places the relative gate 10 LU below, not closer", () => {
    const sr = 44100;
    const pair = (quiet: number) =>
      integratedLufs(stereo(concat(sine(1000, -23, 10, sr), sine(1000, quiet, 10, sr))), sr);
    expect(pair(-32)).toBeCloseTo(-25.49, 1);
    expect(pair(-34.5)).toBeCloseTo(-25.7, 1);
  });

  /* ブロックは 400ms。0.35 秒では 1 つも取れず、0.45 秒なら 1 つ取れる。 */
  it("needs a full 400 ms block before it reads anything", () => {
    const sr = 44100;
    expect(integratedLufs(stereo(sine(1000, -23, 0.35, sr)), sr)).toBe(-Infinity);
    expect(integratedLufs(stereo(sine(1000, -23, 0.45, sr)), sr)).toBeCloseTo(-23, 1);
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
    /* 頭と尻はなだらかに立ち上げる。いきなり 0.707 から始めると、切り口の折れ目が
       帯域制限で山より高く振れ（約 +0.3dB）、定常部の山を測れない。 */
    const ch = fade(sine(sr / 4, 0, 1, sr, Math.PI / 4));
    expect(samplePeakDb([ch])).toBeCloseTo(-3.01, 2);
    expect(truePeakDb([ch])).toBeCloseTo(0, 1);
    expect(truePeakDb([ch])).toBeGreaterThan(samplePeakDb([ch]) + 2.9);
  });

  /* 山がサンプルから 1/4 だけずれた位置に来る fs/4 の正弦波。サンプルも、真ん中
     （1/2）の補間点も山から 1/4 離れていて -0.69dB にしか届かない。1/4 と 3/4 の
     位相まで補間して初めて 0dBTP と読める（4 倍であることの確認）。 */
  it("interpolates at quarter-sample positions, not only halfway", () => {
    const ch = fade(sine(11025, 0, 1, 44100, (3 * Math.PI) / 8));
    expect(samplePeakDb([ch])).toBeCloseTo(-0.69, 1);
    expect(truePeakDb([ch])).toBeGreaterThan(-0.05);
    expect(truePeakDb([ch])).toBeLessThan(0.05);
  });

  /* 0dBTP の正弦波を位相を変えながら読んだときの幅。低く読む側は 4 倍の格子の
     粗さ（山が補間点の間に落ちる）と補間フィルタの高域の落ち込みの合計で、
     fs/4 で -0.16dB、fs/3 で -0.27dB、0.4fs で -0.44dB まで（この実装の実測）。
     高く読む側はフィルタの通過域の誤差で +0.04dB まで。窓をきつくすると高域が、
     ゆるくすると通過域が、この幅から外れる。 */
  it("stays within the stated error for 0 dBTP sines up to 0.4 fs", () => {
    const sr = 44100;
    const span = (ratio: number) => {
      let lo = Infinity;
      let hi = -Infinity;
      for (let p = 0; p < 32; p++) {
        const v = truePeakDb([fade(sine(sr * ratio, 0, 0.25, sr, (p / 32) * Math.PI))]);
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
      return { lo, hi };
    };
    for (const [ratio, floor] of [[0.1, -0.03], [0.25, -0.17], [1 / 3, -0.28], [0.4, -0.45]] as const) {
      const { lo, hi } = span(ratio);
      expect(lo).toBeGreaterThan(floor);
      expect(hi).toBeLessThan(0.05);
    }
  });

  /* 波形の途中で切れた信号（選択範囲の書き出し）。外を 0 と見なすと切り口の段差が
     行き過ぎて -5.0dBTP と読むが、測りたいのは中身のピーク。 */
  it("does not count the cut at the buffer edge as a peak", () => {
    const sr = 44100;
    /* 110Hz を 10 と 1/4 周期で切る＝最後のサンプルが山。 */
    const ch = sine(110, -6, 10.25 / 110, sr);
    expect(samplePeakDb([ch])).toBeCloseTo(-6, 2);
    expect(truePeakDb([ch])).toBeCloseTo(-6, 1);
    /* 頭が山で始まる側も同じ。 */
    expect(truePeakDb([Float32Array.from(ch, (_, i) => ch[ch.length - 1 - i])])).toBeCloseTo(-6, 1);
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

describe("overshootNote", () => {
  it("is empty while both peaks are at or below 0 dB", () => {
    expect(overshootNote({ integrated: -14, truePeak: 0, samplePeak: -0.3 })).toBe("");
  });

  it("tells samples over full scale (clipped in the WAV) from inter-sample overs", () => {
    expect(overshootNote({ integrated: -9, truePeak: 0.6, samplePeak: 0.45 })).toContain("頭が潰れます");
    expect(overshootNote({ integrated: -9, truePeak: 0.6, samplePeak: 0.45 })).toContain("+0.5 dB");
    const between = overshootNote({ integrated: -9, truePeak: 0.6, samplePeak: -0.2 });
    expect(between).toContain("サンプルの間");
    expect(between).not.toContain("潰れ");
  });

  /* 実際の信号で: 1.2 倍の正弦波はサンプルが超える。fs/4 を 45° ずらした
     1.2 倍の正弦波は、サンプルは 0.85 までで、間だけ超える。 */
  it("classifies real signals", () => {
    const sr = 44100;
    const over = measureLoudness(stereo(sine(440, 20 * Math.log10(1.2), 1, sr)), sr);
    expect(overshootNote(over)).toContain("サンプルピーク");
    const between = measureLoudness(stereo(fade(sine(sr / 4, 20 * Math.log10(1.2), 1, sr, Math.PI / 4))), sr);
    expect(overshootNote(between)).toContain("サンプルの間");
  });
});
