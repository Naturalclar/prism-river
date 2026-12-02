import { describe, expect, it } from "vitest";
import {
  applyPreset,
  decodeDrumPattern,
  emptyPattern,
  encodeDrumPattern,
  expandPattern,
  gridColumns,
  isUnrolled,
  patternBarsMax,
  patternDuration,
  patternSteps,
  presetHits,
  presetIdsFor,
  reshapeDrums,
  reshapedSteps,
  reshapeCuts,
  setPatternBars,
  shapeOf,
  starterPattern,
  storedBars,
  toggleStepSeen,
  stepSec,
  toggleStep,
  voiceForGmNote,
  DRUM_VOICES,
  type DrumHits,
  type DrumPattern,
  type PresetId,
} from "./drums";
import { stepsPerBarOf, type TimeSig } from "./grid";

const SIG_44: TimeSig = { num: 4, den: 4 };
const SIG_34: TimeSig = { num: 3, den: 4 };
const SIG_68: TimeSig = { num: 6, den: 8 };
/** そのプリセットがある拍子でだけ呼ぶ。 */
const preset = (id: PresetId, sig = SIG_44): DrumHits => presetHits(id, sig)!;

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
    /* 小節数の上限は画面で選べる 4 ではなく、拍子の変更で伸びうる長さ（#219・4/4 なら 64）。 */
    expect(patternDuration({ ...emptyPattern(9999) }, 120)).toBeCloseTo(
      patternDuration(emptyPattern(64), 120),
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
    const p: DrumPattern = { ...emptyPattern(2), hits: preset("eight") };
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
    const p: DrumPattern = { ...emptyPattern(1), hits: preset("four") };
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
    const p = oneKick(15, 2);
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
      const hits = preset(id);
      for (const row of Object.values(hits)) expect(row).toHaveLength(16);
    }
  });

  it("四つ打ちはキックが4拍（0/4/8/12）に来る", () => {
    const kick = preset("four").kick;
    expect(kick.flatMap((on, i) => (on ? [i] : []))).toEqual([0, 4, 8, 12]);
  });

  it("クリアは全部 false", () => {
    expect(Object.values(preset("empty")).flat().some(Boolean)).toBe(false);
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
    /* 上限は拍子の変更で伸びうる長さまで（#219・4/4 は 64 小節）。画面で選べる 4 を
       超えた小節数も正当な保存なので、4 には丸めない。 */
    const wild = { ...emptyPattern(), bars: 9999 };
    const got = decodeDrumPattern(JSON.stringify(wild));
    expect(got?.bars).toBe(64);
    expect(decodeDrumPattern(JSON.stringify({ ...emptyPattern(), bars: 6 }))?.bars).toBe(6);
    expect(decodeDrumPattern(JSON.stringify({ ...emptyPattern(), bars: -3 }))?.bars).toBe(1);
  });
});

/* ── 拍子（#219） ─────────────────────────────────────────────────────── */

const on = (row: boolean[]) => row.flatMap((x, i) => (x ? [i] : []));

/** 鳴る位置（頭からのステップ番号）を音色ごとに。繰り返しは開いて数える。 */
function hitSteps(p: DrumPattern): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const voice of DRUM_VOICES) {
    const row = p.hits[voice];
    out[voice] = Array.from({ length: patternSteps(p) }, (_, i) => i).filter((i) => row[i % row.length]);
  }
  return out;
}

describe("拍子ごとの格子（#219）", () => {
  it("空のパターンは 1 小節ぶんの列を持ち、長さは小節数 × 1 小節のステップ数", () => {
    const p = emptyPattern(2, 12);
    expect(gridColumns(p)).toBe(12);
    expect(isUnrolled(p)).toBe(false);
    expect(patternSteps(p)).toBe(24);
    /* 120BPM・3/4 の 2 小節は 3 秒。 */
    expect(patternDuration(p, 120)).toBe(3);
  });

  it("3/4 の打点は 12 ステップごとに繰り返す", () => {
    const p = toggleStep(emptyPattern(2, 12), "kick", 0);
    expect(expandPattern(p, 120).map((h) => h.atSec)).toEqual([0, 1.5]);
  });

  it("新しいドラムは、プリセットのある拍子ならその先頭、無ければ空", () => {
    expect(starterPattern(SIG_44).hits).toEqual(preset("four"));
    expect(starterPattern(SIG_34).hits).toEqual(preset("eight", SIG_34));
    expect(starterPattern(SIG_68).hits).toEqual(preset("eight", SIG_68));
    const seven = starterPattern({ num: 7, den: 8 });
    expect(seven.stepsPerBar).toBe(14);
    expect(gridColumns(seven)).toBe(14);
    expect(expandPattern(seven, 120)).toEqual([]);
    for (const sig of [SIG_44, SIG_34, SIG_68]) expect(starterPattern(sig).bars).toBe(2);
  });

  it("プリセットは 4/4・3/4・6/8 にだけある。クリアはどの拍子にもある", () => {
    expect(presetIdsFor(SIG_44)).toEqual(["four", "eight", "shuffle", "empty"]);
    expect(presetIdsFor(SIG_34)).toEqual(["eight", "empty"]);
    expect(presetIdsFor(SIG_68)).toEqual(["eight", "empty"]);
    for (const sig of [{ num: 5, den: 4 }, { num: 7, den: 8 }, { num: 2, den: 2 }, { num: 12, den: 8 }]) {
      expect(presetIdsFor(sig)).toEqual(["empty"]);
      expect(presetHits("eight", sig)).toBeNull();
      expect(preset("empty", sig).kick).toHaveLength(stepsPerBarOf(sig));
    }
  });

  it("どの拍子のプリセットも、行の長さが 1 小節のステップ数に合っている", () => {
    for (const sig of [SIG_44, SIG_34, SIG_68]) {
      for (const id of presetIdsFor(sig)) {
        for (const row of Object.values(preset(id, sig))) expect(row).toHaveLength(stepsPerBarOf(sig));
      }
    }
  });

  it("3/4 は 2・3 拍目にスネア、6/8 は 4 つ目の 8 分にスネア（3 + 3）", () => {
    expect(on(preset("eight", SIG_34).snare)).toEqual([4, 8]);
    expect(on(preset("eight", SIG_68).snare)).toEqual([6]);
    expect(on(preset("eight", SIG_68).hatClosed)).toEqual([0, 2, 4, 6, 8, 10]);
  });

  it("プリセットを当てると小節数は引き継ぐ。その拍子に無いものと、形が合わない格子には当てない", () => {
    const p = { ...emptyPattern(3, 12) };
    expect(applyPreset(p, "eight", SIG_34)).toEqual({ bars: 3, stepsPerBar: 12, span: 36, hits: preset("eight", SIG_34) });
    expect(applyPreset(p, "four", SIG_34)).toBe(p);
    /* 格子がまだ 4/4 の形（組み直し待ち）のときに 3/4 のプリセットは当てない。 */
    const old = emptyPattern(2, 16);
    expect(applyPreset(old, "eight", SIG_34)).toBe(old);
  });

  it("toggleStep は格子の外の番号では何もしない（行の長さを崩さない）", () => {
    const p = emptyPattern(1, 12);
    expect(toggleStep(p, "kick", 12)).toBe(p);
    expect(toggleStep(p, "kick", -1)).toBe(p);
    expect(toggleStep(p, "kick", 1.5)).toBe(p);
    expect(toggleStep(p, "snare", 11).hits.snare[11]).toBe(true);
    expect(p.hits.snare[11]).toBe(false);
  });
});

describe("reshapeDrums: 拍子を変えても打点は 16 分の位置のまま（#219）", () => {
  const four2: DrumPattern = { ...emptyPattern(2), hits: preset("four") };

  it("4/4 の 2 小節（32 ステップ）を 3/4 にすると 3 小節（36 ステップ）。打点は 1 つも動かない", () => {
    const got = reshapeDrums(four2, 12);
    expect(got.bars).toBe(3);
    expect(got.stepsPerBar).toBe(12);
    expect(patternSteps(got)).toBe(36);
    /* 小節ごとに中身が違うので、全小節ぶんの列を持つ。 */
    expect(isUnrolled(got)).toBe(true);
    expect(gridColumns(got)).toBe(36);
    expect(hitSteps(got)).toEqual(hitSteps(four2));
    /* 伸びた 4 ステップは空。 */
    for (const voice of DRUM_VOICES) expect(got.hits[voice].slice(32).some(Boolean)).toBe(false);
  });

  it("秒に開いても、鳴る時刻は変わらない（伸びるのは尻の無音だけ）", () => {
    const got = reshapeDrums(four2, 12);
    expect(expandPattern(got, 120)).toEqual(expandPattern(four2, 120));
    expect(patternDuration(four2, 120)).toBe(4);
    expect(patternDuration(got, 120)).toBe(4.5);
  });

  it("いろいろな拍子へ変えても、どの打点も同じステップに残る", () => {
    const sources: DrumPattern[] = [
      four2,
      { ...emptyPattern(4), hits: preset("shuffle") },
      { ...emptyPattern(1), hits: preset("eight") },
      { ...emptyPattern(3, 12), hits: preset("eight", SIG_34) },
      reshapeDrums({ ...emptyPattern(2), hits: preset("shuffle") }, 14),
    ];
    for (const src of sources) {
      for (const per of [1, 2, 4, 8, 12, 14, 16, 20, 24, 128]) {
        const got = reshapeDrums(src, per);
        const label = `${src.stepsPerBar}×${src.bars} → ${per}`;
        expect(got.stepsPerBar, label).toBe(per);
        expect(hitSteps(got), label).toEqual(hitSteps(src));
        /* 中身（span）が入る最小の小節数。span は持ち越す。 */
        expect(got.bars, label).toBe(Math.ceil(src.span / per));
        expect(got.span, label).toBe(src.span);
        /* 元の拍子へ戻すと、元のパターンそのもの。 */
        expect(reshapeDrums(got, src.stepsPerBar), `${label} → 戻す`).toEqual(src);
        const cols = gridColumns(got);
        expect(cols === per || cols === got.bars * per, label).toBe(true);
        for (const voice of DRUM_VOICES) expect(got.hits[voice], label).toHaveLength(cols);
      }
    }
  });

  it("同じステップ数の拍子（3/4 ↔ 6/8）では同じオブジェクトを返す", () => {
    const p = emptyPattern(2, 12);
    expect(reshapeDrums(p, 12)).toBe(p);
    expect(reshapeDrums(four2, 16)).toBe(four2);
  });

  it("どの小節も同じ中身になるなら、1 小節を繰り返す形に戻す", () => {
    /* 4/4 の四つ打ちは 2/4 でも毎小節同じ（キックが 2 拍・ハットが裏）。 */
    const half = reshapeDrums(four2, 8);
    expect(half.bars).toBe(4);
    expect(isUnrolled(half)).toBe(false);
    expect(gridColumns(half)).toBe(8);
    /* 4/4 へ戻すと元の形そのもの。 */
    expect(reshapeDrums(half, 16)).toEqual(four2);
  });

  it("4/4 → 3/4 → 4/4 と戻すと、元の 2 小節に戻る（切り上げた分を覚えていて積み重ねない）", () => {
    const waltz = reshapeDrums(four2, 12);
    expect(waltz.span).toBe(32);
    expect(patternSteps(waltz)).toBe(36);
    expect(reshapeDrums(waltz, 16)).toEqual(four2);
  });

  it("3/4 → 6/8 と選ぶ途中で 6/4 を通っても、伸びた分は積み重ならない", () => {
    const viaSixFour = reshapeDrums(reshapeDrums(reshapeDrums(four2, 12), 24), 12);
    expect(viaSixFour).toEqual(reshapeDrums(four2, 12));
    expect(viaSixFour.bars).toBe(3);
  });

  it("伸びた分に打点を置いたら、そこまでが中身になり、拍子を戻しても消えない", () => {
    const waltz = reshapeDrums(four2, 12);
    const more = toggleStep(waltz, "snare", 34);
    expect(more.span).toBe(35);
    const back = reshapeDrums(more, 16);
    expect(back.bars).toBe(3);
    expect(hitSteps(back).snare).toEqual([34]);
    expect(hitSteps(back).kick).toEqual(hitSteps(four2).kick);
    /* 打点を消しても span は縮めない（長さを縮めるのは小節数のスライダー）。 */
    expect(toggleStep(more, "snare", 34).span).toBe(35);
    /* span の内側の編集では変わらない。 */
    expect(toggleStep(waltz, "snare", 5).span).toBe(32);
  });

  it("小節数を選び直すと、選んだ小節数ちょうどが鳴る中身になる", () => {
    const waltz = reshapeDrums(four2, 12);
    expect(setPatternBars(waltz, 2).span).toBe(24);
    expect(setPatternBars(waltz, 4).span).toBe(48);
    expect(setPatternBars(emptyPattern(2), 3).span).toBe(48);
  });

  it("伸びた格子をクリアしても、伸びた分は中身に数えない（4/4 → 3/4 → クリア → 4/4 は 2 小節）", () => {
    const waltz = reshapeDrums(four2, 12);
    const cleared = applyPreset(waltz, "empty", SIG_34);
    expect(cleared.bars).toBe(3);
    expect(cleared.span).toBe(32);
    expect(isUnrolled(cleared)).toBe(false);
    expect(reshapeDrums(cleared, 16)).toEqual(emptyPattern(2));
    /* 打点のあるプリセットは最後の小節まで鳴るので、そこまでが中身（最後のハットは 35 ステップ目）。 */
    const beat = applyPreset(waltz, "eight", SIG_34);
    expect(beat.span).toBe(35);
    expect(reshapeDrums(beat, 16).bars).toBe(3);
  });

  it("上限（1024 ステップ）に掛かって切れるかどうかを、変える前に言える", () => {
    const long = { ...emptyPattern(64), span: 1024 };
    /* 1 小節 12 ステップでは 85 小節 = 1020 ステップまで。 */
    expect(reshapeCuts(long, 12)).toBe(true);
    expect(reshapeCuts(long, 16)).toBe(false);
    expect(reshapeCuts(long, 8)).toBe(false);
    expect(reshapeCuts(four2, 12)).toBe(false);
  });

  it("画面で選べる 4 小節を超えても切らない", () => {
    const p: DrumPattern = { ...emptyPattern(4), hits: preset("eight") };
    const got = reshapeDrums(p, 12);
    expect(got.bars).toBe(6);
    expect(hitSteps(got)).toEqual(hitSteps(p));
    expect(patternBarsMax(got)).toBe(6);
    expect(patternBarsMax(p)).toBe(4);
  });
});

describe("setPatternBars（#219）", () => {
  it("1 小節を繰り返す形は、回数だけが変わる", () => {
    const p: DrumPattern = { ...emptyPattern(2), hits: preset("four") };
    const got = setPatternBars(p, 4);
    expect(got.bars).toBe(4);
    expect(got.hits).toEqual(p.hits);
    expect(setPatternBars(p, 2)).toBe(p);
  });

  it("選べるのは 1〜4 小節。拍子の変更で伸びたパターンは今の長さまで", () => {
    const p = emptyPattern(2);
    expect(setPatternBars(p, 99).bars).toBe(4);
    expect(setPatternBars(p, 0).bars).toBe(1);
    const long = reshapeDrums({ ...emptyPattern(4), hits: preset("eight") }, 12);
    expect(setPatternBars(long, 99)).toBe(long);
    expect(setPatternBars(long, 5).bars).toBe(5);
  });

  it("全小節を並べた形を縮めると、外に出た打点は鳴らず格子にも出ないが、取り置きに残る", () => {
    const full = reshapeDrums({ ...emptyPattern(2), hits: preset("four") }, 12);
    const got = setPatternBars(full, 2);
    expect(got.bars).toBe(2);
    expect(patternSteps(got)).toBe(24);
    expect(got.span).toBe(24);
    expect(storedBars(got)).toBe(3);
    expect(patternBarsMax(got)).toBe(4);
    const kept = hitSteps(full);
    for (const voice of DRUM_VOICES) expect(hitSteps(got)[voice]).toEqual(kept[voice].filter((i) => i < 24));
    for (const voice of DRUM_VOICES) expect(got.hits[voice].length === 12 || got.hits[voice].length === 24).toBe(true);
    expect(got.kept).toMatchObject({ from: 24, span: 32 });
    expect(expandPattern(got, 120).every((h) => h.atSec < 3)).toBe(true);
    /* 戻すと元のパターンそのもの。 */
    expect(setPatternBars(got, 3)).toEqual(full);
  });

  it("スライダーを 1 つずつ下げて戻すと、打点は 1 つも欠けずに戻る", () => {
    /* 4/4 の 4 小節 → 3/4 の 6 小節。5 へ下げ、6 へ戻す。 */
    const src: DrumPattern = { ...emptyPattern(4), hits: preset("eight") };
    const six = reshapeDrums(src, 12);
    expect(six.bars).toBe(6);
    const five = setPatternBars(six, 5);
    /* 上限は縮まない（戻せる）。 */
    expect(patternBarsMax(five)).toBe(6);
    expect(setPatternBars(five, 6)).toEqual(six);
    /* 1 まで下げてから戻しても同じ。 */
    let p = six;
    for (const bars of [5, 4, 3, 2, 1, 2, 3, 4, 5, 6]) p = setPatternBars(p, bars);
    expect(p).toEqual(six);
    expect(reshapeDrums(p, 16)).toEqual(src);
  });

  it("取り置きは拍子を変えても鳴らない。格子が伸びた分は空のまま（R1）", () => {
    /* 4/4 の 4 小節の四つ打ち → 3/4（6 小節）→ 3 小節に減らす（36 ステップ・4.5 秒）。 */
    const src: DrumPattern = { ...emptyPattern(4), hits: preset("four") };
    const three = setPatternBars(reshapeDrums(src, 12), 3);
    const heard = hitSteps(three);
    expect(Math.max(...heard.kick)).toBeLessThan(36);
    /* 4/4 に戻すと 3 小節（48 ステップ）。36〜47 は空で、キック 36 / 40 / 44 は出てこない。 */
    const back = reshapeDrums(three, 16);
    expect(back.bars).toBe(3);
    expect(hitSteps(back)).toEqual(heard);
    /* 何度行き来しても伸びていかない。 */
    let p = back;
    for (const per of [12, 16, 12, 14, 16, 12]) p = reshapeDrums(p, per);
    expect(p).toEqual(three);
    expect(reshapeDrums(p, 16)).toEqual(back);
    /* スライダーで戻したときだけ出てくる。全部戻すと元のパターン。 */
    expect(reshapeDrums(setPatternBars(p, 6), 16)).toEqual(src);
    expect(hitSteps(setPatternBars(back, 4)).kick).toEqual(hitSteps(src).kick);
  });

  it("1 小節を繰り返す形でも、4 小節を超えていれば減らした後に戻せる（R3）", () => {
    /* 4/4 の 4 小節の四つ打ちは、2/4 では 8 小節の繰り返し。 */
    const src: DrumPattern = { ...emptyPattern(4), hits: preset("four") };
    const eight = reshapeDrums(src, 8);
    expect(eight.bars).toBe(8);
    expect(isUnrolled(eight)).toBe(false);
    const seven = setPatternBars(eight, 7);
    expect(patternBarsMax(seven)).toBe(8);
    expect(setPatternBars(seven, 8)).toEqual(eight);
    expect(reshapeDrums(setPatternBars(seven, 8), 16)).toEqual(src);
    /* 4 小節以下のふつうの繰り返しでは、取り置きを作らない（回数が変わるだけ）。 */
    expect(setPatternBars(emptyPattern(4), 2).kept).toBeUndefined();
  });

  it("組み直した後の長さを、組み直さずに先読みできる", () => {
    const src: DrumPattern = { ...emptyPattern(4), hits: preset("eight") };
    const six = reshapeDrums(src, 12);
    for (const per of [8, 12, 14, 16, 20]) {
      for (const q of [src, six, setPatternBars(six, 5), setPatternBars(src, 1)]) {
        expect(reshapedSteps(q, per), `${q.stepsPerBar}×${q.bars} → ${per}`).toBe(patternSteps(reshapeDrums(q, per)));
      }
    }
  });

  it("取り置きがあるあいだの編集でも、取り置きは減らない。プリセットを当てたら捨てる", () => {
    const six = reshapeDrums({ ...emptyPattern(4), hits: preset("eight") }, 12);
    const five = toggleStep(setPatternBars(six, 5), "kick", 1);
    expect(storedBars(five)).toBe(6);
    expect(hitSteps(setPatternBars(five, 6)).hatClosed).toEqual(hitSteps(six).hatClosed);
    /* 出ていない列は押せない。 */
    expect(toggleStep(setPatternBars(six, 5), "kick", 60)).toEqual(setPatternBars(six, 5));
    const beat = applyPreset(setPatternBars(six, 5), "eight", SIG_34);
    expect(beat.kept).toBeUndefined();
    expect(storedBars(beat)).toBe(5);
    expect(patternBarsMax(beat)).toBe(5);
    /* 取り置きは保存で往復する。形の合わない取り置きは、取り置きだけを捨てて読む。 */
    const saved = setPatternBars(six, 5);
    expect(decodeDrumPattern(encodeDrumPattern(saved))).toEqual(saved);
    const broken = JSON.parse(encodeDrumPattern(saved));
    broken.kept.hits.kick = [true];
    const { kept: _kept, ...plain } = saved;
    expect(decodeDrumPattern(JSON.stringify(broken))).toEqual(plain);
  });

  it("全小節を並べた形を増やすと、頭から繰り返して埋める", () => {
    const full = reshapeDrums({ ...emptyPattern(2), hits: preset("four") }, 12);
    const got = setPatternBars(full, 4);
    expect(got.bars).toBe(4);
    const src = hitSteps(full);
    for (const voice of DRUM_VOICES) {
      expect(hitSteps(got)[voice]).toEqual([...src[voice], ...src[voice].map((i) => i + 36).filter((i) => i < 48)]);
    }
  });

});

describe("decodeDrumPattern と拍子（#219）", () => {
  it("stepsPerBar の無い保存（拍子を選べる前）は 4/4 の 16 ステップで読む", () => {
    const p = oneKick(3, 2);
    const { stepsPerBar: _per, span: _span, ...old } = p;
    expect(decodeDrumPattern(JSON.stringify(old))).toEqual(p);
  });

  it("3/4 の格子と、全小節を並べた格子を読み戻せる", () => {
    const waltz = starterPattern(SIG_34, 2);
    expect(decodeDrumPattern(encodeDrumPattern(waltz))).toEqual(waltz);
    const full = reshapeDrums({ ...emptyPattern(2), hits: preset("four") }, 12);
    expect(decodeDrumPattern(encodeDrumPattern(full))).toEqual(full);
  });

  it("span は往復する。無い・格子と合わない保存は、格子の全長として読む", () => {
    const waltz = reshapeDrums({ ...emptyPattern(2), hits: preset("four") }, 12);
    expect(decodeDrumPattern(encodeDrumPattern(waltz))?.span).toBe(32);
    const { span: _span, ...old } = waltz;
    expect(decodeDrumPattern(JSON.stringify(old))?.span).toBe(36);
    for (const span of [0, 24, 37, 30.5, "32", null]) {
      expect(decodeDrumPattern(JSON.stringify({ ...waltz, span }))?.span, String(span)).toBe(36);
    }
    /* 打点が span より先にあれば、打点のある所まで広げて読む（最後のハットは 30 ステップ目）。 */
    expect(decodeDrumPattern(JSON.stringify({ ...waltz, span: 25 }))?.span).toBe(31);
  });

  it("全小節を並べた格子では、行の長さが小節数を決める", () => {
    const full = reshapeDrums({ ...emptyPattern(2), hits: preset("four") }, 12);
    expect(decodeDrumPattern(JSON.stringify({ ...full, bars: 1 }))?.bars).toBe(3);
    expect(decodeDrumPattern(JSON.stringify({ ...full, bars: 99 }))?.bars).toBe(3);
  });

  it("行の長さが小節の整数倍でない・行ごとに違う・stepsPerBar が変な保存は null", () => {
    const p = emptyPattern(2, 12);
    expect(decodeDrumPattern(JSON.stringify({ ...p, stepsPerBar: 16 }))).toBeNull();
    expect(decodeDrumPattern(JSON.stringify({ ...p, stepsPerBar: 0 }))).toBeNull();
    expect(decodeDrumPattern(JSON.stringify({ ...p, stepsPerBar: 1.5 }))).toBeNull();
    expect(decodeDrumPattern(JSON.stringify({ ...p, stepsPerBar: "12" }))).toBeNull();
    expect(decodeDrumPattern(JSON.stringify({ ...p, stepsPerBar: 4096 }))).toBeNull();
    expect(decodeDrumPattern(JSON.stringify({ ...p, hits: { ...p.hits, kick: Array(24).fill(false) } }))).toBeNull();
    /* 長すぎる格子（壊れた保存が何時間ぶんものレンダーを起こさないように）。 */
    const huge = Array(16 * 65).fill(false);
    expect(decodeDrumPattern(JSON.stringify({ bars: 65, stepsPerBar: 16, hits: { kick: huge, snare: huge, hatClosed: huge, hatOpen: huge } }))).toBeNull();
  });
});

describe("toggleStepSeen: 押したときに見えていた形で反転する（#219）", () => {
  const four2: DrumPattern = { ...emptyPattern(2), hits: preset("four") };

  it("形が同じなら toggleStep と同じ", () => {
    expect(toggleStepSeen(four2, "kick", 13, shapeOf(four2))).toEqual(toggleStep(four2, "kick", 13));
  });

  it("1 小節を繰り返す形の 14 列目を押した人は、全部の小節の 14 列目を変えたつもりでいる", () => {
    /* 4/4 の格子が見えている間に押し、順番が来たときには 3/4（36 列）に組み直されている。 */
    const seen = shapeOf(four2);
    const got = toggleStepSeen(reshapeDrums(four2, 12), "kick", 13, seen);
    expect(hitSteps(got).kick).toEqual([0, 4, 8, 12, 13, 16, 20, 24, 28, 29]);
    /* 4/4 に戻すと、4/4 の格子で 14 列目を押したのと同じ。 */
    expect(reshapeDrums(got, 16)).toEqual(toggleStep(four2, "kick", 13));
    /* 既に押してある列なら、全部の小節で外れる。 */
    const off = toggleStepSeen(reshapeDrums(four2, 12), "kick", 4, seen);
    expect(hitSteps(off).kick).toEqual([0, 8, 12, 16, 24, 28]);
  });

  it("全小節を並べた形で押した列は、頭から数えたその 1 ステップだけ", () => {
    const waltz = reshapeDrums(four2, 12);
    const got = toggleStepSeen(reshapeDrums(waltz, 16), "snare", 30, shapeOf(waltz));
    expect(hitSteps(got).snare).toEqual([30]);
    /* 今の格子に無い位置（伸びていた分）は何もしない。 */
    const back = reshapeDrums(waltz, 16);
    expect(toggleStepSeen(back, "snare", 34, shapeOf(waltz))).toBe(back);
    expect(toggleStepSeen(back, "snare", 99, shapeOf(waltz))).toBe(back);
  });
});
