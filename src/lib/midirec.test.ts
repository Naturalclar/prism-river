import { describe, expect, it } from "vitest";
import {
  decodeMidiRec,
  encodeMidiRec,
  MIDIREC_VERSION,
  notesFromEvents,
  parseMidiMessage,
  placeTake,
  positionAt,
  songFromEvents,
  type ClockMark,
  type MidiInEvent,
} from "./midirec";
import { meterOf, posAt, secAt } from "./bars";

const on = (atSec: number, midi: number, velocity = 100, channel = 0): MidiInEvent => ({
  atSec,
  kind: "on",
  midi,
  velocity,
  channel,
});
const off = (atSec: number, midi: number, channel = 0): MidiInEvent => ({
  atSec,
  kind: "off",
  midi,
  velocity: 0,
  channel,
});

describe("parseMidiMessage", () => {
  it("note on / off を読む", () => {
    expect(parseMidiMessage([0x90, 69, 100], 1.5)).toEqual({
      atSec: 1.5,
      kind: "on",
      midi: 69,
      velocity: 100,
      channel: 0,
    });
    expect(parseMidiMessage([0x83, 60, 0], 2)).toEqual({
      atSec: 2,
      kind: "off",
      midi: 60,
      velocity: 0,
      channel: 3,
    });
  });

  it("velocity 0 の note on は note off（よく使われる省略形）", () => {
    expect(parseMidiMessage([0x90, 69, 0], 1)?.kind).toBe("off");
  });

  it("ノート以外（CC / ピッチベンド）と短すぎるデータは null", () => {
    expect(parseMidiMessage([0xb0, 1, 64], 0)).toBeNull();
    expect(parseMidiMessage([0xe0, 0, 64], 0)).toBeNull();
    expect(parseMidiMessage([0x90, 69], 0)).toBeNull();
  });
});

describe("notesFromEvents", () => {
  it("on と off を対にして1音にする", () => {
    const notes = notesFromEvents([on(0.5, 69), off(1.0, 69)], 2);
    expect(notes).toHaveLength(1);
    expect(notes[0].startSec).toBeCloseTo(0.5);
    expect(notes[0].durSec).toBeCloseTo(0.5);
    expect(notes[0].midi).toBe(69);
  });

  it("off が来ないまま停止した音は endSec で閉じる", () => {
    const notes = notesFromEvents([on(1, 60)], 3);
    expect(notes[0].durSec).toBeCloseTo(2);
  });

  it("off だけが来た音は捨てる（対応する on が無い）", () => {
    expect(notesFromEvents([off(1, 60)], 2)).toHaveLength(0);
  });

  it("同じ音の重なりは後着の off から先着に閉じず、スタックで対応づける", () => {
    const notes = notesFromEvents([on(0, 60), on(0.5, 60), off(1, 60), off(2, 60)], 3);
    expect(notes).toHaveLength(2);
    /* 後に押した方が先の off で閉じる（スタック）。合計の長さで確かめる。 */
    const durs = notes.map((n) => n.durSec);
    expect(Math.min(...durs)).toBeCloseTo(0.5);
    expect(Math.max(...durs)).toBeCloseTo(2);
  });

  it("チャンネルが違う同じノート番号は混ざらない", () => {
    const notes = notesFromEvents([on(0, 60, 100, 0), on(0, 60, 100, 9), off(1, 60, 9)], 2);
    expect(notes).toHaveLength(2);
    expect(notes.find((n) => n.channel === 9)?.durSec).toBeCloseTo(1);
    expect(notes.find((n) => n.channel === 0)?.durSec).toBeCloseTo(2);
  });
});

describe("songFromEvents", () => {
  it("ノートが無ければ null（空録音はトラックにしない）", () => {
    expect(songFromEvents([], 5)).toBeNull();
  });

  it("durationSec は最後のノートの終端", () => {
    const song = songFromEvents([on(0, 60), off(1, 60), on(2, 64), off(2.5, 64)], 10);
    expect(song?.durationSec).toBeCloseTo(2.5);
    expect(song?.channels).toEqual([0]);
  });
});

describe("encodeMidiRec / decodeMidiRec", () => {
  it("往復で同じノート列に戻る", () => {
    const song = songFromEvents([on(0.25, 69, 90), off(1.25, 69)], 2);
    if (!song) throw new Error("song should exist");
    const back = decodeMidiRec(encodeMidiRec(song));
    expect(back?.notes).toEqual(song.notes);
    expect(back?.durationSec).toBeCloseTo(song.durationSec);
  });

  it("壊れた JSON・版違い・空ノートは null", () => {
    expect(decodeMidiRec("{oops")).toBeNull();
    expect(decodeMidiRec(JSON.stringify({ version: MIDIREC_VERSION + 1, notes: [] }))).toBeNull();
    expect(decodeMidiRec(JSON.stringify({ version: MIDIREC_VERSION, notes: [] }))).toBeNull();
    expect(
      decodeMidiRec(JSON.stringify({ version: MIDIREC_VERSION, notes: [{ startSec: "0" }] })),
    ).toBeNull();
  });

  it("範囲外の値はクランプして読む", () => {
    const json = JSON.stringify({
      version: MIDIREC_VERSION,
      notes: [{ startSec: -1, durSec: 0, midi: 300, velocity: 0, channel: 99, program: -5 }],
    });
    const song = decodeMidiRec(json);
    expect(song?.notes[0]).toEqual({
      startSec: 0,
      durSec: 0.01,
      midi: 127,
      velocity: 1,
      channel: 15,
      program: 0,
    });
  });
});

describe("positionAt / placeTake（#233）", () => {
  /* 120BPM・4/4 の 3 小節目の頭（4 秒）から、時刻 10 に ♪ を押して再生を始めた。
     再生は 60ms 先（10.06）に鳴り出す。 */
  const start: ClockMark = { from: 10, at: 10.06, pos: 4 };

  it("鳴り出すまでは区切りの位置に留まり、その後は時計どおりに進む", () => {
    expect(positionAt([start], 10.02)).toBe(4);
    expect(positionAt([start], 10.56)).toBeCloseTo(4.5, 9);
    /* 最初の区切りより前の時刻（開いた直後に届いた音）も、録り始めた位置に置く。 */
    expect(positionAt([start], 9.9)).toBe(4);
  });

  it("録り始めた位置に置き、ノートは弾いた拍に載る", () => {
    const m = meterOf(120);
    const placed = placeTake(
      [on(10.06 + 0.5, 60), off(10.06 + 0.9, 60), on(10.06 + 2, 64), off(10.06 + 2.25, 64)],
      13,
      [start],
    );
    expect(placed?.offset).toBe(4);
    const notes = placed?.song.notes ?? [];
    expect(notes.map((n) => n.startSec)).toEqual([expect.closeTo(0.5, 9), expect.closeTo(2, 9)]);
    expect(notes[0].durSec).toBeCloseTo(0.4, 9);
    /* 3 小節目 2 拍目と 4 小節目の頭。 */
    expect(posAt(4 + notes[0].startSec, m)).toEqual({ bar: 3, beat: 2, sixteenth: 1 });
    expect(posAt(4 + notes[1].startSec, m)).toEqual({ bar: 4, beat: 1, sixteenth: 1 });
  });

  it("拍子とテンポトラックがあっても、置くのは弾いたときの秒なので同じ小節・拍に載る", () => {
    /* 3/4、1 小節目は 90BPM、3 小節目（6 拍目）から 150BPM。 */
    const m = meterOf(
      [
        { beat: 0, bpm: 90 },
        { beat: 6, bpm: 150 },
      ],
      { num: 3, den: 4 },
    );
    const bar3 = secAt(m, 3);
    const beat3 = secAt(m, 3, 3);
    const placed = placeTake([on(1 + (beat3 - bar3), 60), off(1.1 + (beat3 - bar3), 60)], 5, [
      { from: 1, at: 1, pos: bar3 },
    ]);
    expect(placed?.offset).toBeCloseTo(bar3, 9);
    expect(posAt((placed?.offset ?? 0) + (placed?.song.notes[0].startSec ?? 0), m)).toEqual({
      bar: 3,
      beat: 3,
      sixteenth: 1,
    });
  });

  it("ループで折り返した後に弾いた音は、同じ位置に重ねて置く（結合）", () => {
    /* 区間 4〜8 秒。1 周目は 10.06 に 4 秒、2 周目は 14.12 に 4 秒から鳴り出す。 */
    const marks: ClockMark[] = [start, { from: 14.06, at: 14.12, pos: 4 }];
    const placed = placeTake(
      [on(12.06, 60), off(12.3, 60), on(16.12, 62), off(16.3, 62), on(13.9, 67), off(14.5, 67)],
      17,
      marks,
    );
    expect(placed?.offset).toBe(4);
    const notes = placed?.song.notes ?? [];
    /* 1 周目と 2 周目の音が、どちらも 6 秒（2 秒目）に載る。 */
    expect(notes.filter((n) => Math.abs(n.startSec - 2) < 1e-9).map((n) => n.midi)).toEqual([60, 62]);
    /* 折り返しをまたいで押さえた音は、押さえた秒のまま切らない。 */
    const held = notes.find((n) => n.midi === 67);
    expect(held?.startSec).toBeCloseTo(3.84, 9);
    expect(held?.durSec).toBeCloseTo(0.6, 9);
  });

  it("区間の途中から録り始めて頭へ戻ったら、手前で弾いた音の所まで前へ広げる", () => {
    /* 5 秒から録り始め、区間 4〜8 の終わりで 4 秒へ戻った。 */
    const marks: ClockMark[] = [
      { from: 0, at: 0, pos: 5 },
      { from: 3, at: 3.06, pos: 4 },
    ];
    const placed = placeTake([on(1, 60), off(1.2, 60), on(3.56, 62), off(3.7, 62)], 4, marks);
    expect(placed?.offset).toBeCloseTo(4.5, 9);
    expect(placed?.song.notes.map((n) => [n.midi, n.startSec])).toEqual([
      [62, 0],
      [60, expect.closeTo(1.5, 9)],
    ]);
  });

  it("ノートが無い・区切りが無いなら null", () => {
    expect(placeTake([], 1, [start])).toBeNull();
    expect(placeTake([on(0.1, 60)], 1, [])).toBeNull();
  });
});
