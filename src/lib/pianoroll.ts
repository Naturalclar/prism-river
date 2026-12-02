import {
  BARS_MAX,
  BARS_MIN,
  STEPS_PER_WHOLE,
  barsLimit,
  barsToHold,
  PATTERN_STEPS_MAX,
  clampNum,
  spanOf,
  stepSec,
  stepsDuration,
} from "./grid";
import type { MidiSong } from "./midi";
import { constantBpm, localSec, type LocalTempo } from "./tempomap";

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
   * **鳴る中身の長さ**（ステップ数）。ふつうは格子の全長と同じで、拍子を変えて格子が次の
   * 小節まで伸びたときだけ、伸ばす前の長さを覚えている（`lib/grid.ts` の `spanOf`）。
   * `notes` の音の頭は必ずこれより手前。
   */
  span: number;
  /** 格子の表示位置。音そのものは `notes[].midi` が正本。 */
  octave: number;
  program: number;
  /** 鳴る音。格子の中（`span` より手前）にあるものだけ。 */
  notes: RollNote[];
  /**
   * 小節数のスライダーで減らしたときに格子の外へ出た音の**取り置き**。鳴らないし、格子にも
   * 出ない。拍子を変えても出てこない（`lib/drums.ts` の冒頭と同じ理由で `span` とは別に
   * 持つ）。出てくるのはスライダーで小節数を戻したときだけ。無ければ省く。
   */
  kept?: RollKept;
};

/**
 * 取り置き。頭から数えて `from` ステップ目から `span` ステップ目の手前までに頭がある音。
 * `span` は減らす前の中身の長さ（戻しきったときに `RollPattern.span` へ戻す）。
 */
export type RollKept = { from: number; span: number; notes: RollNote[] };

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
export function rollDuration(p: RollPattern, tempo: number | LocalTempo): number {
  const bpm = typeof tempo === "number" ? tempo : constantBpm(tempo);
  return bpm === null ? localSec(tempo as LocalTempo, rollSteps(p)) : stepsDuration(bpm, rollSteps(p));
}

/** 取り置きを `from` ステップ目から先だけにする。残らなければ undefined。 */
function keptFrom(kept: RollKept | undefined, from: number): RollKept | undefined {
  if (!kept || from <= kept.from) return kept;
  if (from >= kept.span) return undefined;
  return { from, span: kept.span, notes: kept.notes.filter((n) => n.step >= from) };
}

/** `kept` を付け替える。無いときは項目ごと外す（`kept: undefined` を残さない）。 */
function withKept(p: RollPattern, kept: RollKept | undefined): RollPattern {
  const { kept: _old, ...rest } = p;
  return kept ? { ...rest, kept } : rest;
}

/** 取り置きも入れた小節数。小節数のスライダーはここまで戻せる。 */
export function storedRollBars(p: RollPattern): number {
  return p.kept ? Math.max(p.bars, barsToHold(p.kept.span, p.stepsPerBar)) : p.bars;
}

/**
 * 編集のあとで `span` を合わせる。伸びた格子（`span` より先）に音を置いたら、その音の
 * **頭の次のステップ**までを中身として覚える（拍子を戻したときに切り捨てない）。音を
 * 消しても縮めない——長さを決め直すのは小節数のスライダーだけ。
 *
 * 音の終わりでは測らない。格子の右端をはみ出す長さの音（16 ステップの小節の 15 列目に
 * 置いた長さ 8）は端で切って鳴らしているので、終わりで測ると、拍子を変えて格子が
 * 伸びただけで中身が増えたことになり、拍子を戻しても元の小節数に戻らない。
 *
 * 取り置きのある所まで中身が伸びたら、重なった分の取り置きは捨てる（`lib/drums.ts` と同じ）。
 */
function withSpan(p: RollPattern): RollPattern {
  const total = rollSteps(p);
  const end = Math.max(0, ...p.notes.filter((n) => n.step < total).map((n) => n.step + 1));
  const next = spanOf(Math.max(p.span, end), p.bars, p.stepsPerBar);
  const kept = keptFrom(p.kept, next);
  if (next === p.span && kept === p.kept) return p;
  return withKept({ ...p, span: next }, kept);
}

/**
 * その音が鳴る長さ（ステップ数）。中身の終わり（`span`）で切る。ふつうは格子の右端と
 * 同じ。拍子の変更で格子が伸びているときも、伸びる前の右端で切れたまま（伸びた分は
 * 無音で、音が長くなったりしない）。格子の表示（続きのセル）もこれに合わせる。
 */
export function soundingLen(p: RollPattern, n: RollNote): number {
  return Math.max(0, Math.min(n.len, p.span - n.step));
}

/**
 * 拍子が変わったとき、格子を新しい 1 小節のステップ数に組み直す（#219）。
 *
 * ノートは頭から数えた 16 分の位置（`step`）のまま動かさない。変わるのは小節の
 * 区切りだけで、中身（`span`）が入りきる小節数まで格子を伸ばす（4/4 の 1 小節 ＝ 16
 * ステップは、3/4 では 2 小節 ＝ 24 ステップ）。伸びた分は**必ず空**で、音は 1 つも
 * 消えず、増えもしない。`span` は持ち越すので、4/4 へ戻すと元の 1 小節に戻る。
 * 取り置き（`kept`）はそのまま持ち越し、鳴る側へは出さない。
 * 同じステップ数なら同じオブジェクトを返す。
 */
export function reshapeRoll(p: RollPattern, stepsPerBar: number): RollPattern {
  if (p.stepsPerBar === stepsPerBar) return p;
  const bars = barsToHold(p.span, stepsPerBar);
  const total = bars * stepsPerBar;
  /* `barsToHold` が上限（`PATTERN_STEPS_MAX`）で頭打ちになったときだけ、外の音が落ちる。 */
  const span = Math.min(p.span, total);
  return withKept({ ...p, bars, stepsPerBar, span, notes: p.notes.filter((n) => n.step < span) }, keptFrom(p.kept, span));
}

/** `reshapeRoll` した後の格子のステップ数。組み直しが載る前に長さを先読みするのに使う。 */
export function reshapedRollSteps(p: RollPattern, stepsPerBar: number): number {
  if (p.stepsPerBar === stepsPerBar) return rollSteps(p);
  return barsToHold(p.span, stepsPerBar) * stepsPerBar;
}

/**
 * そのロールで選べる小節数の上限。拍子の変更で `BARS_MAX` を超えたぶんはそのまま持てる。
 * 減らしても、取り置きのある小節数までは戻せる。
 */
export function rollBarsMax(p: RollPattern): number {
  return Math.max(BARS_MAX, Math.floor(p.bars), storedRollBars(p));
}

/**
 * 小節数を変える。格子が横に伸び縮みする。**減らしても音は消さない**（スライダーは
 * 動かすたびに確定するので、通り過ぎた値で消えると戻せない）。格子の外に出た音は
 * 取り置き（`kept`）へ移し、鳴らさず、格子にも出さない。増やすと、新しい格子に入る分が
 * 取り置きから戻る（戻りきったら、元の中身の長さ `span` も戻る）。取り置きの無い所は
 * 空の小節になる。
 */
export function setRollBars(p: RollPattern, bars: number): RollPattern {
  const next = clampNum(Math.round(bars), BARS_MIN, rollBarsMax(p));
  if (!Number.isFinite(next) || next === p.bars) return p;
  const per = p.stepsPerBar;
  const total = next * per;
  if (total < rollSteps(p)) {
    const out = p.notes.filter((n) => n.step >= total);
    const end = p.kept?.span ?? p.span;
    const kept: RollKept | undefined =
      end > total ? { from: total, span: end, notes: [...out, ...(p.kept?.notes ?? [])] } : undefined;
    return withKept({ ...p, bars: next, span: total, notes: p.notes.filter((n) => n.step < total) }, kept);
  }
  const kept = p.kept;
  const span = kept && kept.span <= total && kept.span > total - per ? kept.span : total;
  const back = kept ? kept.notes.filter((n) => n.step < total) : [];
  // oxlint-disable-next-line no-array-sort
  const notes = back.length > 0 ? [...p.notes, ...back].sort(byPosition) : p.notes;
  return withKept({ ...p, bars: next, span, notes }, keptFrom(kept, total));
}

/** 音を全部消す。取り置き（小節数を減らして格子の外へ出してあった音）も捨てる。 */
export function clearRollNotes(p: RollPattern): RollPattern {
  return withKept({ ...p, notes: [] }, undefined);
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
  return withSpan({ ...p, span: spanOf(Math.max(p.span, end), p.bars, p.stepsPerBar), notes });
}

/**
 * 内蔵シンセに渡せる形に開く。`durationSec` を格子の全長にしておくと、
 * ノートが途中で終わってもクリップの尺が縮まない。`bpm` はプロジェクトのテンポ（#214）。
 */
export function toMidiSong(p: RollPattern, tempo: number | LocalTempo): MidiSong {
  const bpm = typeof tempo === "number" ? tempo : constantBpm(tempo);
  const sec = bpm === null ? 0 : stepSec(bpm);
  /* テンポの変わり目をまたぐパターン（#216）は、音の頭と終わりを区間ごとに秒へ開く。
     変わり目をまたいで伸ばした音は、変わり目から先が新しいテンポの長さになる。 */
  const lt = tempo as LocalTempo;
  const startOf = (step: number) => (bpm === null ? localSec(lt, step) : step * sec);
  const lenOf = (step: number, len: number) => (bpm === null ? localSec(lt, step + len) - localSec(lt, step) : len * sec);
  /* 内蔵シンセの同時発音数の見積もり（audio/midi.ts）はノートが開始順に
     並んでいることを前提にしているので、ここで必ず揃えてから渡す。
     複製してから並べるので、元の notes は書き換わらない。 */
  // oxlint-disable-next-line no-array-sort
  const ordered = [...p.notes].sort(byPosition);
  return {
    notes: ordered
      .filter((n) => soundingLen(p, n) > 0)
      .map((n) => ({
        startSec: startOf(n.step),
        /* 格子の右端をはみ出す音は端で切る（`soundingLen`。拍子の変更で伸びた分へは伸ばさない）。 */
        durSec: lenOf(n.step, soundingLen(p, n)),
        midi: n.midi,
        velocity: 100,
        channel: 0,
        program: p.program,
      })),
    durationSec: rollDuration(p, tempo),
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
    ...(p.kept ? { kept: p.kept } : {}),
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
  const total = per * bars;
  const kept = decodeRollKept(p.kept);
  return withSpan({
    ...(kept ? { kept } : {}),
    bars,
    stepsPerBar: per,
    span: spanOf(p.span, bars, per),
    octave: clampNum(Math.round(p.octave), OCTAVE_MIN, OCTAVE_MAX),
    program: clampNum(Math.round(p.program), 0, 127),
    /* 範囲外のノートは捨てる。鳴らないのに格子から消せない音が残るのを避ける。 */
    notes: (p.notes as RollNote[])
      .filter((n) => n.step >= 0 && n.step < total && n.midi >= 0 && n.midi <= 127 && n.len >= 1)
      .map((n) => ({ step: Math.round(n.step), midi: Math.round(n.midi), len: Math.round(n.len) })),
  });
}

const tidy = (n: RollNote): RollNote => ({ step: Math.round(n.step), midi: Math.round(n.midi), len: Math.round(n.len) });

/** 取り置きを検証する。形が合わなければ取り置きだけを捨てる（鳴る側は読める）。 */
function decodeRollKept(v: unknown): RollKept | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const { from, span, notes } = v as Record<string, unknown>;
  if (typeof from !== "number" || typeof span !== "number" || !Number.isInteger(from) || !Number.isInteger(span)) return undefined;
  if (from < 1 || span <= from || span > PATTERN_STEPS_MAX) return undefined;
  if (!Array.isArray(notes) || !notes.every(isNote)) return undefined;
  return {
    from,
    span,
    notes: (notes as RollNote[])
      .map(tidy)
      .filter((n) => n.step >= from && n.step < span && n.midi >= 0 && n.midi <= 127 && n.len >= 1),
  };
}
