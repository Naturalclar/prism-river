import { type MidiNote, type MidiSong } from "./midi";

/**
 * MIDI 実機入力（#56）のノート化と保存形式。
 *
 * Web MIDI の `midimessage` から拾ったイベント列を、SMF 解析（midi.ts）と
 * 同じ `MidiNote` に開く。ここまで来れば内蔵シンセの `renderMidi` が
 * 1行も変わらずに鳴らせる。DOM に依存しないので vitest からそのまま叩ける。
 */

/** 受信した1ノートイベント。時刻は録音開始からの相対秒。 */
export type MidiInEvent = {
  atSec: number;
  kind: "on" | "off";
  midi: number;
  velocity: number;
  channel: number;
};

/**
 * Web MIDI の生メッセージ（`MIDIMessageEvent.data`）を解釈する。
 * note on / off 以外（CC・ピッチベンド等）は段1では扱わないので null。
 */
export function parseMidiMessage(data: ArrayLike<number>, atSec: number): MidiInEvent | null {
  if (data.length < 3) return null;
  const type = data[0] & 0xf0;
  const channel = data[0] & 0x0f;
  const midi = data[1] & 0x7f;
  const velocity = data[2] & 0x7f;
  /* velocity 0 の note on は note off と同じ意味（SMF 解析と同じ扱い）。 */
  if (type === 0x90) return { atSec, kind: velocity > 0 ? "on" : "off", midi, velocity, channel };
  if (type === 0x80) return { atSec, kind: "off", midi, velocity, channel };
  return null;
}

/**
 * イベント列をノート列に閉じる。note off が来ないまま停止した音は
 * `endSec`（録音停止時刻）で閉じる。off だけが来た音は捨てる。
 */
export function notesFromEvents(events: MidiInEvent[], endSec: number): MidiNote[] {
  /* 鳴りっぱなしの音を (channel, midi) ごとに積む。同じ音の重なりも取り違えない
     （SMF 解析と同じ持ち方）。 */
  const open = new Map<number, { atSec: number; velocity: number }[]>();
  const notes: MidiNote[] = [];
  const close = (key: number, started: { atSec: number; velocity: number }, at: number) => {
    notes.push({
      startSec: Math.max(0, started.atSec),
      durSec: Math.max(0.01, at - started.atSec),
      midi: key % 128,
      velocity: Math.max(1, started.velocity),
      channel: Math.floor(key / 128),
      /* 実機入力の段1は音色を選ばない。0（ピアノ系の波形）で鳴らす。 */
      program: 0,
    });
  };

  for (const e of events) {
    const key = e.channel * 128 + e.midi;
    if (e.kind === "on") {
      const stack = open.get(key) ?? [];
      stack.push({ atSec: e.atSec, velocity: e.velocity });
      open.set(key, stack);
    } else {
      const started = open.get(key)?.pop();
      if (started) close(key, started, e.atSec);
    }
  }
  for (const [key, stack] of open) for (const started of stack) close(key, started, endSec);

  notes.sort((x, y) => x.startSec - y.startSec || x.midi - y.midi);
  return notes;
}

/** イベント列を `renderMidi` が食える形にまとめる。ノートが無ければ null。 */
export function songFromEvents(events: MidiInEvent[], endSec: number): MidiSong | null {
  const notes = notesFromEvents(events, endSec);
  return notes.length ? songOf(notes) : null;
}

function songOf(notes: MidiNote[]): MidiSong {
  return {
    notes,
    durationSec: notes.reduce((m, n) => Math.max(m, n.startSec + n.durSec), 0),
    format: 0,
    /* Set から起こした新しい配列なので、その場で並べてよい。 */
    // oxlint-disable-next-line no-array-sort
    channels: [...new Set(notes.map((n) => n.channel))].sort((x, y) => x - y),
  };
}

/* ── タイムラインへの置き方（#233） ───────────────────────────────────────
   ♪ はマイクの ● と同じく再生と一緒に動く。録ったノートは「弾いたときに
   トランスポートが指していた位置」に置く——クリックや伴奏に合わせて 3 小節目の
   頭で弾いた音は、3 小節目の頭に載る。 */

/**
 * MIDI 録音中のトランスポートの時計の 1 区切り。時刻は全部同じ時計の秒。
 * `from` 以降に弾いた音は、時刻 `at` にタイムラインの `pos` を通る直線の上に置く。
 * `at` より手前（再生の予約ぶん、まだ鳴り出していない間）は `pos` に留める
 * （`Engine.now()` と同じ扱い。聴こえる前に弾いた音を区切りの手前へ落とさない）。
 * 再生を始め直すたび（ループの折り返し・シーク・組み直し）に 1 つ足す。
 */
export type ClockMark = { from: number; at: number; pos: number };

/** 時刻 `t` にトランスポートが指していた位置。`marks` は `from` の昇順で 1 つ以上。 */
export function positionAt(marks: ClockMark[], t: number): number {
  let m = marks[0];
  for (const x of marks) {
    if (x.from > t) break;
    m = x;
  }
  return m.pos + Math.max(0, t - m.at);
}

/**
 * 録ったイベント列を、置く位置（`offset`・タイムラインの秒）とノート列にする。
 * イベントの時刻・`endSec`・`marks` は同じ時計の秒。ノートが無ければ null。
 *
 * 置く位置は録り始めた位置（最初の区切りの `pos`）。ループで区間の頭へ戻って
 * それより手前で弾いた音があれば、その音の位置まで前へ広げる。音の長さは弾いた
 * とおりの秒（`notesFromEvents`）のままで、折り返しをまたいで押さえた音も切らない。
 * 周を重ねて弾いた音は、同じ 1 本に重ねて置く（Logic Pro の MIDI のサイクル録音の
 * 既定「結合」と同じ）。
 */
export function placeTake(
  events: MidiInEvent[],
  endSec: number,
  marks: ClockMark[],
): { offset: number; song: MidiSong } | null {
  if (!marks.length) return null;
  const notes = notesFromEvents(events, endSec);
  if (!notes.length) return null;
  const at = notes.map((n) => positionAt(marks, n.startSec));
  const offset = at.reduce((m, x) => Math.min(m, x), marks[0].pos);
  /* notesFromEvents が作った自前のノートなので、その場で書き換えて並べてよい。 */
  for (const [i, n] of notes.entries()) n.startSec = Math.max(0, at[i] - offset);
  // oxlint-disable-next-line no-array-sort
  notes.sort((x, y) => x.startSec - y.startSec || x.midi - y.midi);
  return { offset, song: songOf(notes) };
}

/* ── 保存形式（#18） ─────────────────────────────────────────────────────
   実機入力には元ファイルが無いので、ドラム / ピアノロールと同じく
   srcBytes にノート列の JSON を入れる。これが音の正本になる。 */

export const MIDIREC_VERSION = 1;

export function encodeMidiRec(song: MidiSong): string {
  return JSON.stringify({ version: MIDIREC_VERSION, notes: song.notes });
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function isNote(v: unknown): v is MidiNote {
  if (typeof v !== "object" || v === null) return false;
  const n = v as Record<string, unknown>;
  return (
    num(n.startSec) &&
    num(n.durSec) &&
    num(n.midi) &&
    num(n.velocity) &&
    num(n.channel) &&
    num(n.program)
  );
}

/** 保存された JSON を検証して開く。壊れていたら null（復元側で「保存なし」に倒す）。 */
export function decodeMidiRec(json: string): MidiSong | null {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const p = v as Record<string, unknown>;
  if (p.version !== MIDIREC_VERSION) return null;
  if (!Array.isArray(p.notes) || !p.notes.every(isNote) || !p.notes.length) return null;
  const notes = (p.notes as MidiNote[]).map((n) => ({
    startSec: Math.max(0, n.startSec),
    durSec: Math.max(0.01, n.durSec),
    midi: Math.min(127, Math.max(0, Math.round(n.midi))),
    velocity: Math.min(127, Math.max(1, Math.round(n.velocity))),
    channel: Math.min(15, Math.max(0, Math.round(n.channel))),
    program: Math.min(127, Math.max(0, Math.round(n.program))),
  }));
  return {
    notes,
    durationSec: notes.reduce((m, n) => Math.max(m, n.startSec + n.durSec), 0),
    format: 0,
    /* 上と同じく自前の新しい配列。 */
    // oxlint-disable-next-line no-array-sort
    channels: [...new Set(notes.map((n) => n.channel))].sort((x, y) => x - y),
  };
}
