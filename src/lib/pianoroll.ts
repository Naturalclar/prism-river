import {
  BARS_MAX,
  BARS_MIN,
  STEPS_PER_WHOLE,
  barsLimit,
  barsToHold,
  clampNum,
  stepSec,
  stepsDuration,
} from "./grid";
import type { MidiSong } from "./midi";

/**
 * ピアノロール（#55）。ブラウザ上でノートを置いて曲を作る。
 *
 * ノートは `lib/midi.ts` の `MidiNote` に開いてから `audio/midi.ts` の内蔵シンセに
 * 渡す。つまり**レンダー側は1行も変えずに鳴る**（読み込んだ MIDI と同じ経路）。
 *
 * ドラムの格子（#54）とは**小節の扱いが違う**。ドラムは同じ1小節を bars 回
 * 繰り返すが、メロディは小節ごとに中身が変わるので、格子は `bars × 1 小節の
 * ステップ数` の全長ぶん並ぶ（繰り返さない）。刻みは `lib/grid.ts` で共通。
 *
 * 1 小節のステップ数はプロジェクトの拍子で決まる（#219）。`stepsPerBar` はその控えで、
 * 拍子が変わったら Engine が `reshapeRoll` で組み直す（`lib/drums.ts` の冒頭と同じ理由）。
 *
 * ロールは自分のテンポを持たない（#214）。秒に開くときにプロジェクトのテンポを
 * 引数で受け取る（ドラムと同じ。理由は `lib/drums.ts` の冒頭）。
 *
 * DOM に依存しないので vitest からそのまま叩ける（`lib/` の他と同じ方針）。
 */

/** 格子の縦の本数。2オクターブぶん並べる。 */
export const ROLL_ROWS = 24;

/** 一番下の行の音（C3）。オクターブシフトはこれを 12 単位で動かす。 */
export const ROLL_BASE_MIDI = 48;

export const OCTAVE_MIN = -2;
export const OCTAVE_MAX = 2;

/** 置くノートの長さ（ステップ数）。ドラッグでの伸縮は範囲外なので選択式にする。 */
export const NOTE_LENGTHS = [1, 2, 4, 8] as const;
export type NoteLength = (typeof NOTE_LENGTHS)[number];

/** 音色。内蔵シンセは GM の program から波形を決めるので、代表値を並べる。 */
export const TONES = [
  { program: 0, label: "ピアノ" },
  { program: 16, label: "オルガン" },
  { program: 33, label: "ベース" },
  { program: 80, label: "リード" },
] as const;

/** 1音。`step` は格子の左端からの通し番号（小節はまたぐ）。 */
export type RollNote = { step: number; midi: number; len: number };

export type RollPattern = {
  bars: number;
  /** この格子が 1 小節を何ステップとして組んであるか（#219）。拍子の正本は Engine。 */
  stepsPerBar: number;
  /**
   * 中身のある長さ（ステップ数）。ふつうは格子の全長と同じ。違うのは 2 つの場合:
   * - 拍子を変えて格子が次の小節まで伸びたとき: 伸ばす前の長さを覚えていて、格子より短い
   *   （拍子を戻すと元の小節数に戻る）
   * - 小節数のスライダーで減らしたとき: 格子の外に出た音を消さずに取ってあり、格子より
   *   長い（戻せば音も戻る）。鳴るのは格子の中だけ
   */
  span: number;
  /** 格子の表示位置。音そのものは `notes[].midi` が正本。 */
  octave: number;
  program: number;
  notes: RollNote[];
};

/** 4/4 の 1 小節のステップ数。拍子の控えが無い保存（#219 より前）の読み方。 */
const LEGACY_STEPS_PER_BAR = STEPS_PER_WHOLE;

/** 空のロール。`stepsPerBar` を省くと 4/4。 */
export function emptyRoll(bars = 1, stepsPerBar = LEGACY_STEPS_PER_BAR): RollPattern {
  return { bars, stepsPerBar, span: bars * stepsPerBar, octave: 0, program: 0, notes: [] };
}

/** 格子の総ステップ数。ドラムと違い、小節ぶんが横に伸びる。 */
export function rollSteps(p: RollPattern): number {
  return clampNum(Math.floor(p.bars), BARS_MIN, barsLimit(p.stepsPerBar)) * p.stepsPerBar;
}

/** クリップの尺。ノートが途中で終わってもここまでは伸ばす（拍を保つため）。 */
export function rollDuration(p: RollPattern, bpm: number): number {
  return stepsDuration(bpm, rollSteps(p));
}

/**
 * `span` として受け取れる値に直す。最後の小節に掛かるか、それより先（スライダーで減らして
 * 取ってある分）の整数だけが正当で、それ以外（無い・古い保存・小節を増やした後）は
 * 格子の全長にする。
 */
function rollSpanOf(span: unknown, bars: number, stepsPerBar: number): number {
  const total = bars * stepsPerBar;
  const ok =
    typeof span === "number" &&
    Number.isInteger(span) &&
    span > total - stepsPerBar &&
    span <= barsLimit(stepsPerBar) * stepsPerBar;
  return ok ? span : total;
}

/**
 * 編集のあとで `span` を合わせる。伸びた格子（`span` より先）に音を置いたら、その音の
 * **頭の次のステップ**までを中身として覚える（拍子を戻したときに切り捨てない）。音を
 * 消しても縮めない——長さを決め直すのは小節数のスライダーだけ。
 *
 * 音の終わりでは測らない。格子の右端をはみ出す長さの音（16 ステップの小節の 15 列目に
 * 置いた長さ 8）は端で切って鳴らしているので、終わりで測ると、拍子を変えて格子が
 * 伸びただけで中身が増えたことになり、拍子を戻しても元の小節数に戻らない。
 */
function withSpan(p: RollPattern): RollPattern {
  const end = Math.max(0, ...p.notes.map((n) => n.step + 1));
  const next = rollSpanOf(Math.max(p.span, end), p.bars, p.stepsPerBar);
  return next === p.span ? p : { ...p, span: next };
}

/**
 * その音が鳴る長さ（ステップ数）。中身の終わり（`span`）と格子の右端の手前のほうで切る。
 * ふつうはどちらも同じ。拍子の変更で格子が伸びているときも、伸びる前の右端で切れたまま
 * （伸びた分は無音で、音が長くなったりしない）。格子の外の音は 0。格子の表示（続きの
 * セル）もこれに合わせる。
 */
export function soundingLen(p: RollPattern, n: RollNote): number {
  return Math.max(0, Math.min(n.len, Math.min(p.span, rollSteps(p)) - n.step));
}

/**
 * 拍子が変わったとき、格子を新しい 1 小節のステップ数に組み直す（#219）。
 *
 * ノートは頭から数えた 16 分の位置（`step`）のまま動かさない。変わるのは小節の
 * 区切りだけで、鳴っている長さが入りきる小節数まで格子を伸ばす（4/4 の 1 小節 ＝ 16
 * ステップは、3/4 では 2 小節 ＝ 24 ステップ）。音は 1 つも消えない。`span` は持ち越す
 * ので、4/4 へ戻すと元の 1 小節に戻る。スライダーで減らして取ってある音も持ち越す。
 * 同じステップ数なら同じオブジェクトを返す。
 */
export function reshapeRoll(p: RollPattern, stepsPerBar: number): RollPattern {
  if (p.stepsPerBar === stepsPerBar) return p;
  const bars = barsToHold(Math.min(p.span, rollSteps(p)), stepsPerBar);
  /* 取っておける長さ。上限（`PATTERN_STEPS_MAX`）で頭打ちになったときだけ、外の音が落ちる。 */
  const room = barsToHold(p.span, stepsPerBar) * stepsPerBar;
  const next = { ...p, bars, stepsPerBar, notes: p.notes.filter((n) => n.step < room) };
  return { ...next, span: rollSpanOf(Math.min(p.span, room), bars, stepsPerBar) };
}

/** `reshapeRoll` した後の格子のステップ数。組み直しが載る前に長さを先読みするのに使う。 */
export function reshapedRollSteps(p: RollPattern, stepsPerBar: number): number {
  if (p.stepsPerBar === stepsPerBar) return rollSteps(p);
  return barsToHold(Math.min(p.span, rollSteps(p)), stepsPerBar) * stepsPerBar;
}

/**
 * そのロールで選べる小節数の上限。拍子の変更で `BARS_MAX` を超えたぶんはそのまま持てる。
 * 減らしても、取ってある音が入る小節数までは戻せる。
 */
export function rollBarsMax(p: RollPattern): number {
  return Math.max(BARS_MAX, Math.floor(p.bars), Math.ceil(p.span / p.stepsPerBar));
}

/**
 * 小節数を変える。格子が横に伸び縮みする。**減らしても音は消さない**（スライダーは
 * 動かすたびに確定するので、通り過ぎた値で消えると戻せない）。格子の外に出た音は
 * 鳴らさずに取っておき、戻せば音も戻る。取ってある分より先へ増やすと、選んだ小節数
 * ちょうどが新しい中身の長さ（`span`）になる。
 */
export function setRollBars(p: RollPattern, bars: number): RollPattern {
  const next = clampNum(Math.round(bars), BARS_MIN, rollBarsMax(p));
  if (!Number.isFinite(next) || next === p.bars) return p;
  return { ...p, bars: next, span: rollSpanOf(p.span, next, p.stepsPerBar) };
}

/** 音を全部消す。スライダーで減らして取ってあった分も捨てる。 */
export function clearRollNotes(p: RollPattern): RollPattern {
  return { ...p, notes: [], span: rollSpanOf(Math.min(p.span, rollSteps(p)), p.bars, p.stepsPerBar) };
}

/** 格子の行（0 が一番下）を MIDI ノート番号に直す。 */
export function midiForRow(row: number, octave: number): number {
  return ROLL_BASE_MIDI + clampNum(octave, OCTAVE_MIN, OCTAVE_MAX) * 12 + row;
}

/** 黒鍵の行。格子の背景を分けて、目で音程を追えるようにする。 */
export function isBlackKey(midi: number): boolean {
  return [1, 3, 6, 8, 10].includes(((midi % 12) + 12) % 12);
}

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** 表示用の音名（C4 など）。MIDI 60 を C4 とする一般的な表記。 */
export function noteName(midi: number): string {
  return `${NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

const byPosition = (a: RollNote, b: RollNote) => a.step - b.step || a.midi - b.midi;

/**
 * ノートを置く / 外す。同じ位置に既にあれば外す（格子のトグルと同じ操作感）。
 * 長さが重なった同じ音程のノートは**あとから置いた方に揃える**——重なったまま
 * 残すと、消したつもりの音が鳴り続けて気づけない。
 */
export function toggleNote(
  notes: RollNote[],
  step: number,
  midi: number,
  len: NoteLength,
): RollNote[] {
  const hit = notes.find((n) => n.midi === midi && n.step === step);
  if (hit) return notes.filter((n) => n !== hit);
  const end = step + len;
  /* 同じ音程で範囲がかぶるものは退ける。 */
  const kept = notes.filter((n) => n.midi !== midi || n.step + n.len <= step || n.step >= end);
  /* 新しい配列を作ってから並べるので、元の notes は書き換わらない。 */
  // oxlint-disable-next-line no-array-sort
  return [...kept, { step, midi, len }].sort(byPosition);
}

/**
 * ロールにノートを置く / 外す（`toggleNote`）。伸びた格子（`span` より先）へ掛かる音を
 * **置いた**ときは、その音の終わり（格子の右端まで）を中身に含める——置いた長さの
 * とおりに鳴り、拍子を戻しても切れない。外したときは縮めない。
 */
export function toggleRollNote(p: RollPattern, step: number, midi: number, len: NoteLength): RollPattern {
  const notes = toggleNote(p.notes, step, midi, len);
  const placed = notes.some((n) => n.step === step && n.midi === midi) && step < rollSteps(p);
  const end = placed ? Math.min(rollSteps(p), step + len) : 0;
  return withSpan({ ...p, span: rollSpanOf(Math.max(p.span, end), p.bars, p.stepsPerBar), notes });
}

/**
 * 内蔵シンセに渡せる形に開く。`durationSec` を格子の全長にしておくと、
 * ノートが途中で終わってもクリップの尺が縮まない。`bpm` はプロジェクトのテンポ（#214）。
 */
export function toMidiSong(p: RollPattern, bpm: number): MidiSong {
  const sec = stepSec(bpm);
  /* 内蔵シンセの同時発音数の見積もり（audio/midi.ts）はノートが開始順に
     並んでいることを前提にしているので、ここで必ず揃えてから渡す。
     複製してから並べるので、元の notes は書き換わらない。 */
  // oxlint-disable-next-line no-array-sort
  const ordered = [...p.notes].sort(byPosition);
  return {
    notes: ordered
      .filter((n) => soundingLen(p, n) > 0)
      .map((n) => ({
        startSec: n.step * sec,
        /* 格子の右端をはみ出す音は端で切る（`soundingLen`。拍子の変更で伸びた分へは伸ばさない）。 */
        durSec: soundingLen(p, n) * sec,
        midi: n.midi,
        velocity: 100,
        channel: 0,
        program: p.program,
      })),
    durationSec: rollDuration(p, bpm),
    format: 0,
    channels: [0],
  };
}

/* ── 保存・復元（#18）用の符号化 ─────────────────────────────────────── */

/* 書く項目を並べて書く（`encodeDrumPattern` と同じ理由）。 */
export function encodeRoll(p: RollPattern): string {
  return JSON.stringify({
    bars: p.bars,
    stepsPerBar: p.stepsPerBar,
    span: p.span,
    octave: p.octave,
    program: p.program,
    notes: p.notes,
  });
}

function isNote(v: unknown): v is RollNote {
  if (typeof v !== "object" || v === null) return false;
  const n = v as Record<string, unknown>;
  return (
    typeof n.step === "number" &&
    Number.isFinite(n.step) &&
    typeof n.midi === "number" &&
    Number.isFinite(n.midi) &&
    typeof n.len === "number" &&
    Number.isFinite(n.len)
  );
}

/**
 * 保存されたロールを検証して返す。壊れていれば null（呼び出し側で伝える）。
 * 生成トラックには元ファイルが無いので、**このデータが音の正本**になる。
 * #214 より前の保存に入っている `bpm` は読み捨てる（`decodeDrumPattern` と同じ）。
 * #219 より前の保存には `stepsPerBar` が無い。4/4（16 ステップ）として読む。
 */
export function decodeRoll(json: string): RollPattern | null {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const p = v as Record<string, unknown>;
  if (typeof p.bars !== "number" || !Number.isFinite(p.bars)) return null;
  if (typeof p.octave !== "number" || !Number.isFinite(p.octave)) return null;
  if (typeof p.program !== "number" || !Number.isFinite(p.program)) return null;
  if (!Array.isArray(p.notes) || !p.notes.every(isNote)) return null;
  const per = p.stepsPerBar === undefined ? LEGACY_STEPS_PER_BAR : p.stepsPerBar;
  /* 1 小節がいちばん長いのは 16/2 の 128 ステップ。 */
  if (typeof per !== "number" || !Number.isInteger(per) || per < 1 || per > STEPS_PER_WHOLE * 8) return null;
  /* 小節数は画面で選べる 4 までとは限らない（拍子の変更で伸びる・`barsLimit`）。 */
  const bars = clampNum(Math.round(p.bars), BARS_MIN, barsLimit(per));
  const span = rollSpanOf(p.span, bars, per);
  /* 格子の外でも、取ってある分（`span` まで）の音は残す。 */
  const total = Math.max(per * bars, span);
  return withSpan({
    bars,
    stepsPerBar: per,
    span,
    octave: clampNum(Math.round(p.octave), OCTAVE_MIN, OCTAVE_MAX),
    program: clampNum(Math.round(p.program), 0, 127),
    /* 範囲外のノートは捨てる。鳴らないのに格子から消せない音が残るのを避ける。 */
    notes: (p.notes as RollNote[])
      .filter((n) => n.step >= 0 && n.step < total && n.midi >= 0 && n.midi <= 127 && n.len >= 1)
      .map((n) => ({ step: Math.round(n.step), midi: Math.round(n.midi), len: Math.round(n.len) })),
  });
}
