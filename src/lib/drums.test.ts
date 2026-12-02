import { describe, expect, it } from "vitest";
import {
  decodeDrumPattern,
  emptyPattern,
  encodeDrumPattern,
  expandPattern,
  patternDuration,
  presetHits,
  STEPS,
  stepSec,
  voiceForGmNote,
  type DrumPattern,
} from "./drums";

/** 1音だけ置いたパターン。時刻の検証用。 */
function oneKick(step: number, bars = 1): DrumPattern {
  const p = emptyPattern(bars);
  p.hits.kick[step] = true;
  return p;
}

describe("stepSec / patternDuration", () => {
  it("120BPM の16分音符は 0.125 秒", () => {
    expect(stepSec(120)).toBeCloseTo(0.125, 6);
  });

  it("BPM が倍になればステップは半分", () => {
    expect(stepSec(240)).toBeCloseTo(stepSec(120) / 2, 6);
  });

  it("全長は bars 小節 × 4拍", () => {
    /* 120BPM の1小節は 2 秒（4拍 × 0.5s）。 */
    expect(patternDuration(emptyPattern(1), 120)).toBeCloseTo(2, 6);
    expect(patternDuration(emptyPattern(4), 120)).toBeCloseTo(8, 6);
    expect(patternDuration(emptyPattern(2), 60)).toBeCloseTo(8, 6);
  });

  it("BPM と小節数は範囲外でも壊れない（クランプする）", () => {
    expect(stepSec(0)).toBeCloseTo(stepSec(40), 6);
    expect(patternDuration({ ...emptyPattern(99) }, 120)).toBeCloseTo(
      patternDuration(emptyPattern(4), 120),
      6,
    );
    expect(patternDuration(emptyPattern(1), 0)).toBeCloseTo(patternDuration(emptyPattern(1), 40), 6);
  });
});

describe("expandPattern", () => {
  it("置いた位置がステップ番号 × ステップ長になる", () => {
    expect(expandPattern(oneKick(0), 120)).toEqual([{ voice: "kick", atSec: 0, velocity: 1 }]);
    expect(expandPattern(oneKick(4), 120)[0].atSec).toBeCloseTo(0.5, 6);
    expect(expandPattern(oneKick(15), 120)[0].atSec).toBeCloseTo(1.875, 6);
  });

  it("同じパターンを 120 と 60 で開くと、長さも打点の時刻も 2 倍になる（#214）", () => {
    /* パターンは自分のテンポを持たない。プロジェクトのテンポだけで秒が決まる。 */
    const p: DrumPattern = { ...emptyPattern(2), hits: presetHits("eight") };
    const fast = expandPattern(p, 120);
    const slow = expandPattern(p, 60);
    expect(patternDuration(p, 60)).toBeCloseTo(patternDuration(p, 120) * 2, 6);
    expect(slow).toHaveLength(fast.length);
    expect(fast.length).toBeGreaterThan(0);
    for (let i = 0; i < fast.length; i++) {
      expect(slow[i].voice).toBe(fast[i].voice);
      expect(slow[i].atSec).toBeCloseTo(fast[i].atSec * 2, 6);
    }
  });

  it("90BPM の四つ打ちは、キックが 1 拍（60/90 秒）おきに立つ（#214）", () => {
    const p: DrumPattern = { ...emptyPattern(1), hits: presetHits("four") };
    const kicks = expandPattern(p, 90).filter((h) => h.voice === "kick");
    expect(kicks.map((h) => h.atSec)).toEqual([0, 1, 2, 3].map((beat) => expect.closeTo((beat * 60) / 90, 6)));
  });

  it("小節ぶん繰り返し、2周目は1小節ぶんずれる", () => {
    const hits = expandPattern(oneKick(0, 3), 120);
    expect(hits).toHaveLength(3);
    expect(hits[1].atSec).toBeCloseTo(2, 6);
    expect(hits[2].atSec).toBeCloseTo(4, 6);
  });

  it("繰り返しても最後の音は全長より前にある", () => {
    const p = oneKick(STEPS - 1, 2);
    const last = expandPattern(p, 120).at(-1);
    expect(last?.atSec).toBeLessThan(patternDuration(p, 120));
  });

  it("同じステップに複数の音色が乗る", () => {
    const p = emptyPattern(1);
    p.hits.kick[0] = true;
    p.hits.hatClosed[0] = true;
    const hits = expandPattern(p, 120);
    expect(new Set(hits.map((h) => h.voice))).toEqual(new Set(["kick", "hatClosed"]));
    expect(hits.every((h) => h.atSec === 0)).toBe(true);
  });

  it("空のパターンは1発も鳴らない", () => {
    expect(expandPattern(emptyPattern(), 120)).toEqual([]);
  });
});

describe("presetHits", () => {
  it("どのプリセットも 16 ステップぶんの行を持つ", () => {
    for (const id of ["four", "eight", "shuffle", "empty"] as const) {
      const hits = presetHits(id);
      for (const row of Object.values(hits)) expect(row).toHaveLength(STEPS);
    }
  });

  it("四つ打ちはキックが4拍（0/4/8/12）に来る", () => {
    const kick = presetHits("four").kick;
    expect(kick.flatMap((on, i) => (on ? [i] : []))).toEqual([0, 4, 8, 12]);
  });

  it("クリアは全部 false", () => {
    expect(Object.values(presetHits("empty")).flat().some(Boolean)).toBe(false);
  });
});

describe("voiceForGmNote", () => {
  it("GM のドラムマップを音色に対応づける", () => {
    expect(voiceForGmNote(35)).toBe("kick");
    expect(voiceForGmNote(36)).toBe("kick");
    expect(voiceForGmNote(38)).toBe("snare");
    expect(voiceForGmNote(40)).toBe("snare");
    expect(voiceForGmNote(42)).toBe("hatClosed");
    expect(voiceForGmNote(44)).toBe("hatClosed");
    expect(voiceForGmNote(46)).toBe("hatOpen");
    /* シンバル類は余韻の長いノイズが一番近いのでオープンハットに寄せる。 */
    expect(voiceForGmNote(49)).toBe("hatOpen");
    expect(voiceForGmNote(51)).toBe("hatOpen");
  });

  it("対応する音色が無いものは null（黙って鳴らさない対象）", () => {
    /* タム類（41/43/45/47/48/50）と範囲外。 */
    for (const n of [41, 43, 45, 47, 48, 50, 0, 127]) expect(voiceForGmNote(n)).toBeNull();
  });
});

describe("decodeDrumPattern", () => {
  it("書いたものを読み戻せる", () => {
    const p = oneKick(3, 2);
    expect(decodeDrumPattern(encodeDrumPattern(p))).toEqual(p);
  });

  it("古い保存に残っている bpm は読み捨てる。エラーにはしない（#214）", () => {
    /* #214 より前の保存はパターンごとに bpm を持っていた。数でなくても落とさない。 */
    const p = oneKick(3, 2);
    for (const bpm of [96, 9999, "96", null]) {
      const got = decodeDrumPattern(JSON.stringify({ ...p, bpm }));
      expect(got).toEqual(p);
      expect(got).not.toHaveProperty("bpm");
    }
  });

  it("余分な項目を持ったオブジェクトを渡しても、bpm は書かない（#214）", () => {
    const stale = { ...oneKick(3, 2), bpm: 96 };
    expect(JSON.parse(encodeDrumPattern(stale))).toEqual(oneKick(3, 2));
  });

  it("壊れた JSON・型違い・行の長さ違いは null", () => {
    expect(decodeDrumPattern("{")).toBeNull();
    expect(decodeDrumPattern("null")).toBeNull();
    expect(decodeDrumPattern(JSON.stringify({ bars: 1 }))).toBeNull();
    expect(decodeDrumPattern(JSON.stringify({ ...emptyPattern(), bars: "2" }))).toBeNull();
    const short = emptyPattern() as unknown as { hits: Record<string, boolean[]> };
    short.hits.kick = [true, false];
    expect(decodeDrumPattern(JSON.stringify(short))).toBeNull();
  });

  it("範囲外の小節数はクランプして読む（保存を壊さない）", () => {
    const wild = { ...emptyPattern(), bars: 42 };
    const got = decodeDrumPattern(JSON.stringify(wild));
    expect(got?.bars).toBe(4);
  });
});
