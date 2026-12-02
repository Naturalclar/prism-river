import { describe, expect, it } from "vitest";
import {
  clearRollNotes,
  decodeRoll,
  emptyRoll,
  encodeRoll,
  isBlackKey,
  midiForRow,
  noteName,
  reshapeRoll,
  reshapedRollSteps,
  rollBarsMax,
  rollDuration,
  rollSteps,
  setRollBars,
  soundingLen,
  storedRollBars,
  toMidiSong,
  toggleNote,
  toggleRollNote,
  ROLL_BASE_MIDI,
} from "./pianoroll";

describe("格子の寸法", () => {
  it("小節ぶん横に伸びる（ドラムのような繰り返しではない）", () => {
    expect(rollSteps(emptyRoll(1))).toBe(16);
    expect(rollSteps(emptyRoll(4))).toBe(64);
  });

  it("尺は bars 小節 × 4拍", () => {
    expect(rollDuration(emptyRoll(1), 120)).toBeCloseTo(2, 6);
    expect(rollDuration(emptyRoll(2), 60)).toBeCloseTo(8, 6);
  });
});

describe("行と音程", () => {
  it("一番下の行は C3、オクターブで 12 ずつ動く", () => {
    expect(midiForRow(0, 0)).toBe(ROLL_BASE_MIDI);
    expect(midiForRow(0, 1)).toBe(ROLL_BASE_MIDI + 12);
    expect(midiForRow(12, 0)).toBe(ROLL_BASE_MIDI + 12);
  });

  it("音名は MIDI 60 が C4", () => {
    expect(noteName(60)).toBe("C4");
    expect(noteName(61)).toBe("C#4");
    expect(noteName(48)).toBe("C3");
  });

  it("黒鍵を判定する", () => {
    expect(isBlackKey(61)).toBe(true);
    expect(isBlackKey(60)).toBe(false);
  });
});

describe("toggleNote", () => {
  it("置く / もう一度押すと外す", () => {
    const one = toggleNote([], 0, 60, 1);
    expect(one).toEqual([{ step: 0, midi: 60, len: 1 }]);
    expect(toggleNote(one, 0, 60, 1)).toEqual([]);
  });

  it("同じ音程で重なる範囲は、あとから置いた方に揃える", () => {
    const long = toggleNote([], 0, 60, 4);
    const over = toggleNote(long, 2, 60, 1);
    /* 0..4 の音は退き、2 の音だけが残る（消したつもりの音が鳴り続けない）。 */
    expect(over).toEqual([{ step: 2, midi: 60, len: 1 }]);
  });

  it("音程が違えば重なっても両方残る（和音）", () => {
    const a = toggleNote([], 0, 60, 4);
    const b = toggleNote(a, 0, 64, 4);
    expect(b).toHaveLength(2);
  });

  it("隣り合うだけなら退けない", () => {
    const a = toggleNote([], 0, 60, 2);
    const b = toggleNote(a, 2, 60, 2);
    expect(b).toHaveLength(2);
  });
});

describe("toMidiSong", () => {
  it("ステップが秒になり、長さも刻みぶん伸びる", () => {
    const p = { ...emptyRoll(1), notes: [{ step: 4, midi: 60, len: 2 }] };
    const song = toMidiSong(p, 120);
    expect(song.notes).toHaveLength(1);
    expect(song.notes[0].startSec).toBeCloseTo(0.5, 6);
    expect(song.notes[0].durSec).toBeCloseTo(0.25, 6);
    expect(song.notes[0].midi).toBe(60);
  });

  it("同じロールを 120 と 60 で開くと、尺も音の位置も長さも 2 倍になる（#214）", () => {
    const p = {
      ...emptyRoll(2),
      notes: [
        { step: 0, midi: 60, len: 1 },
        { step: 6, midi: 64, len: 4 },
        { step: 20, midi: 67, len: 8 },
      ],
    };
    const fast = toMidiSong(p, 120);
    const slow = toMidiSong(p, 60);
    expect(slow.durationSec).toBeCloseTo(fast.durationSec * 2, 6);
    expect(slow.notes).toHaveLength(fast.notes.length);
    for (let i = 0; i < fast.notes.length; i++) {
      expect(slow.notes[i].midi).toBe(fast.notes[i].midi);
      expect(slow.notes[i].startSec).toBeCloseTo(fast.notes[i].startSec * 2, 6);
      expect(slow.notes[i].durSec).toBeCloseTo(fast.notes[i].durSec * 2, 6);
    }
  });

  it("音が途中で終わってもクリップの尺は格子の全長", () => {
    const p = { ...emptyRoll(2), notes: [{ step: 0, midi: 60, len: 1 }] };
    expect(toMidiSong(p, 120).durationSec).toBeCloseTo(4, 6);
  });

  it("右端をはみ出す音は端で切る", () => {
    const p = { ...emptyRoll(1), notes: [{ step: 14, midi: 60, len: 8 }] };
    /* 残り 2 ステップぶんだけ鳴る。 */
    expect(toMidiSong(p, 120).notes[0].durSec).toBeCloseTo(0.25, 6);
  });

  it("音色は program として全ノートに乗る", () => {
    const p = { ...emptyRoll(), program: 33, notes: [{ step: 0, midi: 60, len: 1 }] };
    expect(toMidiSong(p, 120).notes[0].program).toBe(33);
  });

  it("空でも尺のある無音になる", () => {
    const song = toMidiSong(emptyRoll(1), 120);
    expect(song.notes).toEqual([]);
    expect(song.durationSec).toBeCloseTo(2, 6);
  });
});

describe("decodeRoll", () => {
  it("書いたものを読み戻せる", () => {
    const p = { ...emptyRoll(2), program: 16, notes: [{ step: 3, midi: 62, len: 2 }] };
    expect(decodeRoll(encodeRoll(p))).toEqual(p);
  });

  it("古い保存に残っている bpm は読み捨てる。エラーにはしない（#214）", () => {
    const p = { ...emptyRoll(2), program: 16, notes: [{ step: 3, midi: 62, len: 2 }] };
    for (const bpm of [96, 9999, "96", null]) {
      const got = decodeRoll(JSON.stringify({ ...p, bpm }));
      expect(got).toEqual(p);
      expect(got).not.toHaveProperty("bpm");
    }
  });

  it("余分な項目を持ったオブジェクトを渡しても、bpm は書かない（#214）", () => {
    const p = { ...emptyRoll(2), notes: [{ step: 3, midi: 62, len: 2 }] };
    expect(JSON.parse(encodeRoll({ ...p, bpm: 96 } as typeof p))).toEqual(p);
  });

  it("壊れた JSON・型違いは null", () => {
    expect(decodeRoll("{")).toBeNull();
    expect(decodeRoll("null")).toBeNull();
    expect(decodeRoll(JSON.stringify({ bars: 1 }))).toBeNull();
    expect(decodeRoll(JSON.stringify({ ...emptyRoll(), notes: [{ step: 0 }] }))).toBeNull();
  });

  it("範囲外の値はクランプ、格子の外のノートは捨てる", () => {
    const wild = {
      ...emptyRoll(9999),
      octave: 9,
      program: 999,
      notes: [
        { step: 0, midi: 60, len: 1 },
        /* 格子（上限の 64 小節 = 1024 ステップ）に収まらない位置。 */
        { step: 1024, midi: 60, len: 1 },
      ],
    };
    const got = decodeRoll(JSON.stringify(wild));
    /* 上限は拍子の変更で伸びうる長さまで（#219・4/4 は 64 小節）。画面で選べる 4 を
       超えた小節数も正当な保存なので、4 には丸めない。 */
    expect(got?.bars).toBe(64);
    expect(got?.octave).toBe(2);
    expect(got?.program).toBe(127);
    expect(got?.notes).toEqual([{ step: 0, midi: 60, len: 1 }]);
  });
});

/* ── 拍子（#219） ─────────────────────────────────────────────────────── */

describe("拍子ごとの格子（#219）", () => {
  it("3/4 の 1 小節は 12 ステップ、6/8 も 12、7/8 は 14、5/4 は 20", () => {
    expect(rollSteps(emptyRoll(1, 12))).toBe(12);
    expect(rollSteps(emptyRoll(2, 14))).toBe(28);
    expect(rollSteps(emptyRoll(1, 20))).toBe(20);
    /* 120BPM・3/4 の 2 小節は 3 秒。 */
    expect(rollDuration(emptyRoll(2, 12), 120)).toBe(3);
  });

  it("秒に開くと、尺は拍子の小節ぶん。格子の右端をはみ出す音は端で切る", () => {
    const p = { ...emptyRoll(1, 12), notes: [{ step: 10, midi: 60, len: 4 }] };
    const song = toMidiSong(p, 120);
    expect(song.durationSec).toBe(1.5);
    expect(song.notes[0].startSec).toBe(1.25);
    expect(song.notes[0].durSec).toBe(0.25);
  });
});

describe("reshapeRoll: 拍子を変えてもノートは 16 分の位置のまま（#219）", () => {
  const src = {
    ...emptyRoll(2),
    program: 16,
    octave: 1,
    notes: [
      { step: 0, midi: 60, len: 2 },
      { step: 13, midi: 64, len: 4 },
      { step: 31, midi: 67, len: 1 },
    ],
  };

  it("4/4 の 2 小節（32 ステップ）を 3/4 にすると 3 小節（36 ステップ）。ノートは 1 つも動かない", () => {
    const got = reshapeRoll(src, 12);
    expect(got.bars).toBe(3);
    expect(got.stepsPerBar).toBe(12);
    expect(rollSteps(got)).toBe(36);
    expect(got.notes).toEqual(src.notes);
    expect(got.program).toBe(16);
    expect(got.octave).toBe(1);
  });

  it("秒に開いても、鳴る時刻と長さは変わらない（伸びるのは尻の無音だけ）", () => {
    const got = reshapeRoll(src, 12);
    expect(toMidiSong(got, 120).notes).toEqual(toMidiSong(src, 120).notes);
    expect(toMidiSong(src, 120).durationSec).toBe(4);
    expect(toMidiSong(got, 120).durationSec).toBe(4.5);
  });

  it("いろいろな拍子へ変えても、どのノートも同じステップに残る", () => {
    for (const per of [1, 2, 4, 8, 12, 14, 16, 20, 24, 128]) {
      const got = reshapeRoll(src, per);
      expect(got.notes, `→ ${per}`).toEqual(src.notes);
      expect(got.bars, `→ ${per}`).toBe(Math.ceil(32 / per));
      /* 行って戻ると、元のロールそのもの（切り上げた分を覚えていて積み重ねない）。 */
      expect(got.span, `→ ${per}`).toBe(32);
      expect(reshapeRoll(got, 16), `→ ${per} → 16`).toEqual(src);
    }
  });

  it("同じステップ数の拍子（3/4 ↔ 6/8）では同じオブジェクトを返す", () => {
    const p = emptyRoll(2, 12);
    expect(reshapeRoll(p, 12)).toBe(p);
  });

  it("格子の右端をはみ出す音は、拍子を変えて格子が伸びても長くならない", () => {
    /* 16 ステップの小節の 15 列目に長さ 8。鳴るのは端までの 2 ステップ（0.25 秒）。 */
    const p = { ...emptyRoll(1), notes: [{ step: 14, midi: 60, len: 8 }] };
    expect(toMidiSong(p, 120).notes[0].durSec).toBe(0.25);
    const waltz = reshapeRoll(p, 12);
    expect(rollSteps(waltz)).toBe(24);
    expect(soundingLen(waltz, waltz.notes[0])).toBe(2);
    expect(toMidiSong(waltz, 120).notes).toEqual(toMidiSong(p, 120).notes);
    /* 保存して読み戻しても、ほかの音を触っても、中身の長さは増えない。4/4 に戻すと 1 小節。 */
    const read = decodeRoll(encodeRoll(waltz))!;
    expect(read.span).toBe(16);
    const edited = toggleRollNote(toggleRollNote(read, 2, 64, 1), 2, 64, 1);
    expect(edited.span).toBe(16);
    expect(reshapeRoll(edited, 16)).toEqual(p);
  });

  it("4/4 の 4 小節の最後にはみ出す音があっても、拍子を変えて戻すと 4 小節のまま", () => {
    const p = { ...emptyRoll(4), notes: [{ step: 62, midi: 60, len: 8 }] };
    const there = decodeRoll(encodeRoll(toggleRollNote(reshapeRoll(p, 12), 0, 64, 1)))!;
    expect(there.span).toBe(64);
    expect(reshapeRoll(there, 16).bars).toBe(4);
  });

  it("伸びた分に音を置いたら、その終わりまでが中身になり、拍子を戻しても消えない", () => {
    const waltz = reshapeRoll(src, 12);
    const more = toggleRollNote(waltz, 33, 72, 2);
    expect(more.span).toBe(35);
    expect(soundingLen(more, { step: 33, midi: 72, len: 2 })).toBe(2);
    const back = reshapeRoll(more, 16);
    expect(back.bars).toBe(3);
    expect(back.notes).toContainEqual({ step: 33, midi: 72, len: 2 });
    /* 格子の右端をはみ出す長さは、格子の端までを数える。 */
    expect(toggleRollNote(waltz, 35, 72, 8).span).toBe(36);
    /* 消しても縮めない。span の内側の編集では変わらない。 */
    expect(toggleRollNote(more, 33, 72, 2).span).toBe(35);
    expect(toggleRollNote(waltz, 4, 72, 2).span).toBe(32);
    /* 小節数を選び直すと、選んだ小節数ちょうどが鳴る中身になる。 */
    expect(setRollBars(waltz, 2).span).toBe(24);
    expect(setRollBars(waltz, 4).span).toBe(48);
  });

  it("span は保存で往復する。無い・格子と合わない保存は、格子の全長として読む", () => {
    const waltz = reshapeRoll(src, 12);
    expect(decodeRoll(encodeRoll(waltz))).toEqual(waltz);
    for (const span of [0, 24, 37, 30.5, "32", null, undefined, 99_999]) {
      expect(decodeRoll(JSON.stringify({ ...waltz, span }))?.span, String(span)).toBe(36);
    }
    /* 音の頭が span より先にあれば、そこまで広げて読む（最後の音の頭は 32 ステップ目）。 */
    expect(decodeRoll(JSON.stringify({ ...waltz, span: 26 }))?.span).toBe(32);
  });

  it("画面で選べる 4 小節を超えても切らない", () => {
    const p = { ...emptyRoll(4), notes: [{ step: 63, midi: 60, len: 1 }] };
    const got = reshapeRoll(p, 12);
    expect(got.bars).toBe(6);
    expect(got.notes).toEqual(p.notes);
    expect(rollBarsMax(got)).toBe(6);
    expect(rollBarsMax(p)).toBe(4);
  });
});

describe("setRollBars（#219）", () => {
  const p = {
    ...emptyRoll(2, 12),
    notes: [
      { step: 10, midi: 60, len: 4 },
      { step: 12, midi: 62, len: 1 },
    ],
  };

  it("縮めると外に出た音は鳴らず格子にも出ないが、取り置きに残る。戻せば音も戻る", () => {
    const one = setRollBars(p, 1);
    expect(rollSteps(one)).toBe(12);
    expect(one.span).toBe(12);
    /* 鳴るのは格子の中だけ。格子をまたぐ音は右端で切れる。 */
    expect(toMidiSong(one, 120).notes.map((n) => [n.startSec, n.durSec])).toEqual([[1.25, 0.25]]);
    expect(toMidiSong(one, 120).durationSec).toBe(1.5);
    expect(one.notes).toEqual([{ step: 10, midi: 60, len: 4 }]);
    expect(one.kept).toEqual({ from: 12, span: 24, notes: [{ step: 12, midi: 62, len: 1 }] });
    /* 上限は縮まない（戻せる）。戻すと元のロールそのもの。 */
    expect(storedRollBars(one)).toBe(2);
    expect(rollBarsMax(one)).toBe(4);
    expect(setRollBars(one, 2)).toEqual(p);
    expect(setRollBars(p, 4).notes).toEqual(p.notes);
    expect(setRollBars(p, 2)).toBe(p);
  });

  it("拍子の変更で 4 小節を超えたロールも、1 つ下げて戻せる。取り置きは保存でも残る", () => {
    const src = { ...emptyRoll(4), notes: [{ step: 63, midi: 60, len: 1 }] };
    const six = reshapeRoll(src, 12);
    const five = setRollBars(six, 5);
    expect(rollSteps(five)).toBe(60);
    expect(rollBarsMax(five)).toBe(6);
    expect(toMidiSong(five, 120).notes).toEqual([]);
    expect(setRollBars(five, 6)).toEqual(six);
    expect(reshapeRoll(setRollBars(five, 6), 16)).toEqual(src);
    expect(decodeRoll(encodeRoll(five))).toEqual(five);
    /* 形の合わない取り置きは、取り置きだけを捨てて読む。 */
    const { kept: _kept, ...plain } = five;
    expect(decodeRoll(JSON.stringify({ ...five, kept: { from: 60, span: 10, notes: [] } }))).toEqual(plain);
    expect(decodeRoll(JSON.stringify({ ...five, kept: "x" }))).toEqual(plain);
  });

  it("取り置きは拍子を変えても鳴らない。格子が伸びた分は空のまま（R1）", () => {
    /* 4/4 の 4 小節、音は 0・33・40 ステップ目。2 小節に減らす（4 秒）。 */
    const src = { ...emptyRoll(4), notes: [0, 33, 40].map((step) => ({ step, midi: 60, len: 1 })) };
    const two = setRollBars(src, 2);
    expect(two.notes.map((n) => n.step)).toEqual([0]);
    /* 3/4 では 3 小節（36 ステップ）。33 ステップ目は格子の中だが、取り置きなので鳴らない。 */
    const waltz = reshapeRoll(two, 12);
    expect(waltz.bars).toBe(3);
    expect(toMidiSong(waltz, 120).notes.map((n) => n.startSec)).toEqual([0]);
    /* 4/4 に戻すと元の 2 小節。何度行き来しても伸びていかない。 */
    let q = waltz;
    for (const per of [16, 12, 14, 16, 12, 16]) q = reshapeRoll(q, per);
    expect(q).toEqual(two);
    /* スライダーで戻したときだけ出てくる。 */
    expect(setRollBars(q, 4)).toEqual(src);
    expect(setRollBars(waltz, 4).notes.map((n) => n.step)).toEqual([0, 33, 40]);
  });

  it("格子の端の近くに長い音を置いても、取り置きの同じ音程の音は消えない（R4）", () => {
    const src = { ...emptyRoll(2), notes: [{ step: 18, midi: 60, len: 2 }] };
    const one = setRollBars(src, 1);
    /* 15 列目から長さ 8（格子の外の 18 ステップ目と重なる長さ）。 */
    const placed = toggleRollNote(one, 14, 60, 8);
    expect(placed.kept?.notes).toEqual([{ step: 18, midi: 60, len: 2 }]);
    expect(setRollBars(placed, 2).notes).toEqual([
      { step: 14, midi: 60, len: 8 },
      { step: 18, midi: 60, len: 2 },
    ]);
  });

  it("取り置きより先へ増やすと、選んだ小節数が新しい長さになる。クリアは取り置きも捨てる", () => {
    const one = setRollBars(p, 1);
    expect(setRollBars(one, 3).span).toBe(36);
    expect(setRollBars(one, 3).kept).toBeUndefined();
    const cleared = clearRollNotes(one);
    expect(cleared.notes).toEqual([]);
    expect(cleared.kept).toBeUndefined();
    expect(setRollBars(cleared, 2).notes).toEqual([]);
    /* 伸びた格子（span が格子より短い）をクリアしても、伸びた分は中身に数えない。 */
    const waltz = reshapeRoll({ ...emptyRoll(1), notes: [{ step: 3, midi: 60, len: 1 }] }, 12);
    expect(clearRollNotes(waltz).span).toBe(16);
  });

  it("組み直した後の長さを、組み直さずに先読みできる", () => {
    for (const per of [8, 12, 14, 16, 20]) {
      for (const q of [p, setRollBars(p, 1), reshapeRoll(p, 16)]) {
        expect(reshapedRollSteps(q, per), `${q.stepsPerBar}×${q.bars} → ${per}`).toBe(rollSteps(reshapeRoll(q, per)));
      }
    }
  });

  it("選べるのは 1〜4 小節。拍子の変更で伸びたロールは今の長さまで", () => {
    expect(setRollBars(emptyRoll(1), 99).bars).toBe(4);
    expect(setRollBars(emptyRoll(2), 0).bars).toBe(1);
    const long = reshapeRoll(emptyRoll(4), 12);
    expect(setRollBars(long, 99)).toBe(long);
  });
});

describe("decodeRoll と拍子（#219）", () => {
  it("stepsPerBar の無い保存（拍子を選べる前）は 4/4 の 16 ステップで読む", () => {
    const p = { ...emptyRoll(2), notes: [{ step: 20, midi: 62, len: 2 }] };
    const { stepsPerBar: _per, span: _span, ...old } = p;
    expect(decodeRoll(JSON.stringify(old))).toEqual(p);
  });

  it("3/4 のロールを読み戻せる。格子の外のノートは拍子の格子で判定する", () => {
    const p = { ...emptyRoll(2, 12), notes: [{ step: 23, midi: 62, len: 1 }] };
    expect(decodeRoll(encodeRoll(p))).toEqual(p);
    const out = { ...emptyRoll(2, 12), notes: [{ step: 24, midi: 62, len: 1 }] };
    expect(decodeRoll(JSON.stringify(out))?.notes).toEqual([]);
  });

  it("stepsPerBar が変な保存は null", () => {
    for (const stepsPerBar of [0, -4, 1.5, "12", 4096, null]) {
      expect(decodeRoll(JSON.stringify({ ...emptyRoll(1), stepsPerBar }))).toBeNull();
    }
  });
});
