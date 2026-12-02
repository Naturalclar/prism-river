import { describe, expect, it } from "vitest";
import { emptyPattern, reshapeDrums } from "../lib/drums";
import { emptyRoll } from "../lib/pianoroll";
import { projectMetaOf, settledTrim } from "./project";
import type { Track } from "./types";

/* `settledTrim` が読む項目だけを持つ、トラックの代わり。 */
function track(over: Partial<Track> & { duration: number }): Track {
  const { duration, ...rest } = over;
  return {
    trimStart: 0,
    trimEnd: duration,
    fadeIn: 0,
    fadeOut: 0,
    patternTempo: [{ step: 0, bpm: 120 }],
    drums: null,
    roll: null,
    buf: { duration },
    ...rest,
  } as unknown as Track;
}

const SIG_44 = { num: 4, den: 4 };
const SIG_34 = { num: 3, den: 4 };

describe("settledTrim: 作り直しが載った後のトリムの先読み（#214 / #219）", () => {
  it("読み込んだ音声・作り直しを待っていないパターンは今の値のまま", () => {
    const audio = track({ duration: 3, patternTempo: null, trimStart: 0.5, trimEnd: 2 });
    expect(settledTrim(audio, 60, SIG_34)).toEqual({ trimStart: 0.5, trimEnd: 2, fadeIn: 0, fadeOut: 0 });
    const drums = track({ duration: 4, drums: emptyPattern(2) });
    expect(settledTrim(drums, 120, SIG_44)).toEqual({ trimStart: 0, trimEnd: 4, fadeIn: 0, fadeOut: 0 });
  });

  it("テンポだけが変わるときは、尺の比（BPM に反比例）を掛ける", () => {
    const t = track({ duration: 4, drums: emptyPattern(2), trimStart: 1, trimEnd: 3, fadeIn: 0.5, fadeOut: 0.25 });
    expect(settledTrim(t, 60, SIG_44)).toEqual({ trimStart: 2, trimEnd: 6, fadeIn: 1, fadeOut: 0.5 });
    expect(settledTrim(t, 240, SIG_44)).toEqual({ trimStart: 0.5, trimEnd: 1.5, fadeIn: 0.25, fadeOut: 0.125 });
  });

  it("拍子で格子が伸びるときは、右端まで使っていたクリップが新しい右端まで伸びる", () => {
    /* 4/4 の 2 小節（4 秒）→ 3/4 の 3 小節（4.5 秒）。 */
    const t = track({ duration: 4, drums: emptyPattern(2) });
    expect(settledTrim(t, 120, SIG_34)).toEqual({ trimStart: 0, trimEnd: 4.5, fadeIn: 0, fadeOut: 0 });
    /* 詰めてあるクリップは秒のまま。 */
    const cut = track({ duration: 4, drums: emptyPattern(2), trimStart: 0.5, trimEnd: 3 });
    expect(settledTrim(cut, 120, SIG_34)).toEqual({ trimStart: 0.5, trimEnd: 3, fadeIn: 0, fadeOut: 0 });
    /* 打ち込みも同じ（1 小節 2 秒 → 3/4 の 2 小節 3 秒）。 */
    const roll = track({ duration: 2, roll: emptyRoll(1) });
    expect(settledTrim(roll, 120, SIG_34).trimEnd).toBe(3);
  });

  it("拍子で格子が縮むとき（3/4 → 4/4 へ戻す）は、新しい右端に収める", () => {
    const waltz = reshapeDrums(emptyPattern(2), 12);
    const t = track({ duration: 4.5, drums: waltz });
    expect(settledTrim(t, 120, SIG_44).trimEnd).toBe(4);
    /* 伸びた分（4〜4.5 秒）に詰めてあった右端も、新しい尺の中へ。 */
    const cut = track({ duration: 4.5, drums: waltz, trimEnd: 4.2 });
    expect(settledTrim(cut, 120, SIG_44).trimEnd).toBe(4);
  });

  it("テンポと拍子が同時に待っているときは、両方を掛ける", () => {
    /* 120 → 60BPM（秒は 2 倍）かつ 4/4 → 3/4（32 → 36 ステップ）: 4 秒 → 9 秒。 */
    const t = track({ duration: 4, drums: emptyPattern(2), trimStart: 0.5 });
    expect(settledTrim(t, 60, SIG_34)).toEqual({ trimStart: 1, trimEnd: 9, fadeIn: 0, fadeOut: 0 });
  });

  it("ストレッチ込みの長さでも、今のバッファの長さから比で出す", () => {
    /* 0.5 倍速で 8 秒になっているドラム。3/4 では 9 秒。 */
    const t = track({ duration: 8, drums: emptyPattern(2) });
    expect(settledTrim(t, 120, SIG_34).trimEnd).toBe(9);
  });
});

describe("テンポトラック（#216）", () => {
  it("変わり目をまたぐ作り直しを待っている間も、載った後の長さで数える", () => {
    /* 120BPM で作った 2 小節（4 秒）。後半が 60BPM になると 2 + 4 = 6 秒。 */
    const t = track({ duration: 4, drums: emptyPattern(2) });
    const need = [{ step: 0, bpm: 120 }, { step: 16, bpm: 60 }];
    expect(settledTrim(t, need, SIG_44)).toEqual({ trimStart: 0, trimEnd: 6, fadeIn: 0, fadeOut: 0 });
    /* 詰めた右端（3 秒＝24 ステップ目）は 4 秒へ。 */
    const cut = track({ duration: 4, drums: emptyPattern(2), trimEnd: 3 });
    expect(settledTrim(cut, need, SIG_44).trimEnd).toBe(4);
    /* 作った時計と同じなら今の値のまま。 */
    const done = track({ duration: 6, drums: emptyPattern(2), patternTempo: need, trimEnd: 5 });
    expect(settledTrim(done, need, SIG_44).trimEnd).toBe(5);
  });

  it("保存: 点が 1 つなら tempoMap を書かず今までの形、2 つ以上なら書いて bpm は先頭の点", () => {
    const meta = (tempo: { beat: number; bpm: number }[]) =>
      projectMetaOf([], 0.9, 70, { strings: 1, winds: 1, keys: 1 }, { strings: "a", winds: "b", keys: "c" }, null, tempo, "time", SIG_44, () => null);
    const one = meta([{ beat: 0, bpm: 96 }]);
    expect(one.bpm).toBe(96);
    expect("tempoMap" in one).toBe(false);
    const two = meta([{ beat: 0, bpm: 120 }, { beat: 16, bpm: 60 }]);
    expect(two.bpm).toBe(120);
    expect(two.tempoMap).toEqual([{ beat: 0, bpm: 120 }, { beat: 16, bpm: 60 }]);
  });

  it("作り直せていないトラック（#271）は先読みせず今のトリムを書き、その音を作った時計を添える", () => {
    /* 120BPM の 2 小節（4 秒）の音のまま、テンポだけ 60 になった。 */
    const t = track({
      duration: 4, drums: emptyPattern(2), id: "t1", name: "ドラム 1", srcName: "ドラム 1.drums.json",
      fx: { room: 0, chain: [] }, takes: [null], stretch: null, midiChannel: null, bus: null,
    });
    const meta = (stale: boolean) =>
      projectMetaOf([t], 0.9, 70, { strings: 1, winds: 1, keys: 1 }, { strings: "a", winds: "b", keys: "c" }, null,
        [{ beat: 0, bpm: 60 }], "time", SIG_44, () => [{ step: 0, bpm: 60 }], () => stale);
    /* ふつうは作り直し後（8 秒）を書き、時計は添えない。 */
    expect(meta(false).tracks[0]).toMatchObject({ trimStart: 0, trimEnd: 8 });
    expect("patternClock" in meta(false).tracks[0]).toBe(false);
    /* 作り直せていなければ、鳴っている 4 秒と、120BPM の時計。 */
    expect(meta(true).tracks[0]).toMatchObject({ trimStart: 0, trimEnd: 4, patternClock: [{ step: 0, bpm: 120 }] });
  });
});
