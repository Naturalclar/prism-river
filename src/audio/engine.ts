import { MAX_PITCH_SECONDS } from "../lib/pitch";
import { prepareGroupPitch, type PitchState } from "./group-pitch";
import { MixPlans, mixError } from "./mix-plans";
import { MAX_COMPARE_SECONDS, playComparison, prepareComparison, prepareMixPair, type PreparedPair, type CompareSide } from "./comparison";
import { encodeMp3InWorker } from "./mp3";
import { measureLoudnessInWorker } from "./loudness";
import {
  applyPreset,
  decodeDrumPattern,
  encodeDrumPattern,
  patternSteps,
  reshapedSteps,
  reshapeCuts,
  reshapeDrums,
  setPatternBars,
  shapeOf,
  starterPattern,
  toggleStepSeen,
  type DrumPattern,
  type DrumVoice,
  type PresetId,
} from "../lib/drums";
import { DRUM_CHANNEL, MidiParseError, parseSmf, type MidiSong } from "../lib/midi";
import {
  clearRollNotes,
  decodeRoll,
  emptyRoll,
  encodeRoll,
  reshapeRoll,
  rollSteps,
  reshapedRollSteps,
  setRollBars,
  toMidiSong,
  toggleRollNote,
  type NoteLength,
  type RollPattern,
} from "../lib/pianoroll";
import { MP3_KBPS } from "../lib/mp3";
import { formatLoudness, overshootNote } from "../lib/loudness";
import { nextNumber, normalizeTrackName, TRACK_NAME_MAX, trackNameIsCut } from "../lib/naming";
import { computePeaks, type Peaks } from "../lib/peaks";
import { moveItem } from "../lib/reorder";
import {
  chosenPass,
  emptyTake,
  growTake,
  passSpans,
  peakOfBytes,
  pushPass,
  takeSpan,
  type RecPass,
  type RecTake,
} from "../lib/rectake";
import { DEFAULT_TIME_DISPLAY, isTimeDisplay, meterOf, sixteenthSec, snapGridSteps, type Meter, type TimeDisplay } from "../lib/bars";
import { BPM_MAX, BPM_MIN, DEFAULT_BPM, DEFAULT_TIME_SIG, PATTERN_STEPS_MAX, isTimeSig, normalizeBpm, normalizeTimeSig, sameTimeSig, stepsPerBarOf, type TimeSig } from "../lib/grid";
import { beatMover, type BeatMemo } from "../lib/beatpos";
import {
  beatAtSec,
  bpmAtSec,
  isSingle,
  localSec,
  localTempo,
  localTempoLabel,
  normalizeTempoMap,
  patternAnchor,
  sameLocalTempo,
  sameTempoMap,
  segmentAtSec,
  singleTempo,
  withPointAdded,
  withPointBpm,
  withPointMoved,
  withPointRemoved,
  compactTempos,
  TEMPO_POINTS_MAX,
  constantBpm,
  type LocalTempo,
  type TempoTarget,
  type TempoMap,
} from "../lib/tempomap";
import { History, type HistoryEntry } from "../lib/history";
import { normalizeMetronomeVol } from "../lib/metronome";
import { Metronome, type ClickClock } from "./metronome";
import { clampLoop, loopEnd, loopStart, makeLoop, type LoopRange } from "../lib/loop";
import { gridReachSec, gridTargetsNear, SNAP_PX, snapEdge, snapMove } from "../lib/snap";
import { isProjectFileName, packProject, PROJECT_FILE_NAME, unpackProject } from "../lib/projectfile";
import {
  isIdentity,
  normalizeStretch,
  rescaleSeconds,
  timeRatio,
  type StretchParams,
} from "../lib/stretch";
import {
  BUS_IDS,
  defaultBusNames,
  gridSnapOn,
  setGridSnapOn,
  setTempoLaneOn,
  tempoLaneOn,
  metronomeOn,
  metronomeVol,
  normalizeBusName,
  setMetronomeOn,
  setMetronomeVol,
  takeBlobRanges,
  type BusId,
  type BusNames,
  type BusVols,
  type FxMeta,
  type ProjectMeta,
} from "../lib/store";
import {
  carve,
  clipAt,
  clipPlays,
  endOf,
  lengthOf,
  placeOf,
  rescalePlaces,
  retarget,
  splitPlace,
  unusedSources,
  type Anchor,
  type ClipPlace,
} from "../lib/clips";
import type { MeterLevel } from "../lib/meter";
import { clamp } from "../lib/time";
import { MIN_CLIP, keepTrimOnResize, retimeTrim, trimEndTo, trimStartTo } from "../lib/trim";
import { encodeWav } from "../lib/wav";
import { deliverBlob, deliverWav, recordToWebm, renderMix, webmSupported } from "./bounce";
import { connectRoom, insertFxChain, scheduleFades } from "./graph";
import { MeterTaps, meterAnalyser, readAnalyser } from "./meters";
import { cloneFxChain, findFx, normalizeFxChain, type FxItem } from "../lib/fx";
import { renderDrums } from "./drums";
import { renderMidi } from "./midi";
import { slicePhrase, stretchInWorker } from "./stretch";
import { decodeMidiRec, encodeMidiRec, songFromEvents } from "../lib/midirec";
import { openMidiIn, type MidiInSession } from "./midiin";
import { projectBlobsOf, projectMetaOf, settledTrim } from "./project";
import { collectRecording, openMic, releaseRecording, type RecSession } from "./recorder";
import {
  defaultFx,
  HUE,
  type Clip,
  type FxTarget,
  type Snapshot,
  type Source,
  type Telemetry,
  type Track,
} from "./types";

/* 型と定数は types.ts が正本。コンポーネントは従来どおりここから import できる。 */
export { BUS_COLOR, CLIP_PAD, HUE, LANE_H } from "./types";
export { BUS_IDS, BUS_NAME_MAX, limitBusName, type BusId } from "../lib/store";
export type { Clip, ClipView, FxTarget, Snapshot, Source, Telemetry, Track, TrackFx, TrackView } from "./types";

/* 拡張子は入口の粗い篩。実際に読めるかは decodeAudioData（ブラウザ依存）が決める。
   opus / oga / webm / weba も通す — 自前の webm 書き出しを読み戻せるように（#22）。 */
const AUDIO_EXT = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|webm|weba)$/i;
/* 動画コンテナも受け入れる（#31）。decodeAudioData はバイト列から音声トラック
   だけをデコードできる場合がある（ブラウザとコンテナ依存）ので、入口では
   弾かずに既存のデコード経路へ流し、ダメなら動画由来と分かる文言で伝える。
   webm は音声にも動画にも使われるので、拡張子では動画扱いしない。 */
const VIDEO_EXT = /\.(mp4|mov|m4v|mkv)$/i;

/* MIDI は音声ではなく音符イベントなので、decodeAudioData では永久に読めない（#46）。
   拡張子から audio/midi が付いて入口を通ってしまうため、ここで先に振り分けて
   SMF 解析＋内蔵シンセのレンダー経路へ送る。 */
const MIDI_EXT = /\.(mid|midi|smf)$/i;

/* アプリ内で作ったドラムトラックの目印（#54）。元ファイルが無いので、
   srcBytes にはパターンの JSON を入れてある。復元はここで振り分ける。 */
const DRUMS_EXT = /\.drums\.json$/i;

function isDrumsFile(f: { name: string }): boolean {
  return DRUMS_EXT.test(f.name);
}

/* 打ち込みトラックの目印（#55）。ドラムと同じく srcBytes は音ではなくノートの JSON。 */
const ROLL_EXT = /\.roll\.json$/i;

function isRollFile(f: { name: string }): boolean {
  return ROLL_EXT.test(f.name);
}

/* MIDI 実機入力で録ったトラックの目印（#56）。元ファイルが無いので、
   srcBytes には受信したノート列の JSON が入っている。 */
const MIDIREC_EXT = /\.midirec\.json$/i;

function isMidiRecFile(f: { name: string }): boolean {
  return MIDIREC_EXT.test(f.name);
}

/* マイク録音で作った音声の目印（#164）。`finishRecording` が付ける元ファイル名で、
   録り直しの録音先にできるトラックをこれで見分ける。読み込んだ伴奏を選んだまま
   ● を押しても、その伴奏が録り直しの対象にならないようにするための区別。
   他の生成トラック（ドラム / 打ち込み / MIDI 録音）と同じく名前で見るので、
   保存形式に手を入れずに、復元後も既存の保存データでも効く。
   `録音 3-2.wav` はサイクル録音（#166）で周ごとに切り出したテイク。 */
const REC_SRC = /^録音 \d+(-\d+)?\.(webm|ogg|m4a|wav)$/;

/** エラー文言の分岐用。音声の取り込みか、動画からの音声取り出しか。 */
function isVideoFile(f: File): boolean {
  return f.type.startsWith("video/") || VIDEO_EXT.test(f.name);
}

function isMidiFile(f: { name: string; type?: string }): boolean {
  return /^audio\/(x-)?midi$/.test(f.type ?? "") || MIDI_EXT.test(f.name);
}

/** GM のチャンネル番号（0 始まり）を人が読む名前にする。 */
function channelLabel(channel: number): string {
  return channel === DRUM_CHANNEL ? "ドラム" : `ch${channel + 1}`;
}

/**
 * 消して、まだ「元に戻す」が効くもの（#159）。履歴（#251）の 1 件が握る。
 * トラックまるごとか、1本のトラックの中のテイク（#188）。
 */
type Trash = {
  /** 削除の通知文。裏の通知でログが替わったあとも、ボタンの脇に残す（#192）。 */
  message: string;
  /** 「〜の削除を元に戻す」の「〜」。 */
  label: string;
} & (
  | {
      kind: "track";
      track: Track;
      index: number;
      stretchGen: number;
      /** 消す前のループ区間と、削除で切り詰められた後の区間（#88）。 */
      loop: LoopRange | null;
      cut: LoopRange | null;
    }
  | {
      kind: "takes";
      track: Track;
      /** 消したテイク（ソース）と元の番号。番号の小さい順。 */
      items: { take: Source; index: number }[];
      /**
       * 使っていたテイクを消したときの、消す前のクリップの並び（戻すときに、また使う
       * 状態へ戻す）。使っていないテイクだけを消したなら null。
       */
      clips: ClipsState | null;
      /** 消したときのトラックのストレッチ設定。戻すテイクに掛かっているのはこれ。 */
      stretch: StretchParams | null;
    }
);

/** 2 つのループ区間が同じ値か（どちらも無い、も同じ）。 */
const sameLoop = (a: LoopRange | null, b: LoopRange | null): boolean =>
  a === b || (a !== null && b !== null && a.start === b.start && a.end === b.end);

/**
 * 履歴（#251）の 1 件。戻す / やり直す関数は `lib/history.ts` の規則どおり
 * （できたら true・もうできないなら false・今はできないなら例外）。
 */
type Edit = HistoryEntry & {
  /** 削除の 1 件なら、消したもの。ログの「元に戻す」はこれが先頭にあるときだけ出す。 */
  trash?: Trash;
  /** ミックス操作 API / まとめて移調の「採用」（`MixPlans.apply`）で積んだ 1 件。 */
  plan?: boolean;
  /** 戻す / やり直す関数が自分でログの文を出す（既定の「元に戻しました: …」を重ねない）。 */
  says?: boolean;
};

/**
 * クリップの並びの控え（#251 / #255）。移動・トリム・フェード・分割・クリップの削除・
 * テイクの切り替えの前後を、クリップごとに「どのソースを・どう置いていたか」で控える。
 * クリップのオブジェクトは同じものを握り直すので、戻したクリップの選択や波形の
 * キャッシュの扱いが、新しく作り直すより単純になる。
 *
 * `len` は控えたときのソースのバッファの全長。トリムとフェードはバッファの中の秒数
 * なので、音が作り直されて長さが変わる（ストレッチ・テンポ変更でのパターンの作り直し）と、
 * 同じ秒数が別の場所を指す。書き戻すときは今の全長との比で伸縮する（`refit` が
 * 作り直しのときにしているのと同じ規則）。
 */
type ClipState = { clip: Clip; source: Source; place: ClipPlace; len: number };
type ClipsState = ClipState[];

function clipsState(t: Track): ClipsState {
  return t.clips.map((c) => ({ clip: c, source: c.source, place: placeOf(c), len: c.source.buf.duration }));
}

function sameClips(a: ClipsState, b: ClipsState): boolean {
  return (
    a.length === b.length &&
    a.every((x, i) => {
      const y = b[i];
      return (
        x.clip === y.clip &&
        x.source === y.source &&
        x.len === y.len &&
        (Object.keys(x.place) as (keyof ClipPlace)[]).every((k) => x.place[k] === y.place[k])
      );
    })
  );
}

/** 履歴の表示名に使う、エフェクトの呼び名（「EQ（ボーカル）」）。 */
function fxLabel(item: FxItem): string {
  return item.type === "comp" ? "コンプ" : "EQ";
}

/** トラック・ソース・クリップの id。保存（`m.id`）の形 `t[a-z0-9]+` に合わせる。 */
let idSeq = 0;
function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${(idSeq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** バッファ全体を `at` 秒に置く置き方（読み込んだまま・録ったまま）。 */
function wholePlace(buf: AudioBuffer, offset = 0, trimStart = 0, trimEnd = buf.duration): ClipPlace {
  return { offset, trimStart, trimEnd, fadeIn: 0, fadeOut: 0 };
}

/**
 * ソースを作る。`place` は録った・読み込んだときの置き方で、録った位置（`origin`）と
 * 丸ごと使うときの置き方（`home`）の最初の値になる。`buf` は等倍で渡すこと
 * （`origin` / `home` は等倍の秒で持つ）。
 */
function makeSource(srcName: string, srcBytes: Blob, buf: AudioBuffer, decodeMs: number, place: ClipPlace): Source {
  return {
    id: newId("s"),
    srcName,
    srcBytes,
    buf,
    /* 等倍のうちは同じ実体。ストレッチをかけたときだけ2本になる（#25）。 */
    rawBuf: buf,
    decodeMs,
    origin: { offset: place.offset, trimStart: place.trimStart },
    home: placeOf(place),
  };
}

function makeClip(source: Source, place: ClipPlace): Clip {
  return { id: newId("c"), source, ...placeOf(place), src: null, fade: null, peaks: null };
}

/**
 * ソースのバッファの秒と等倍の秒の比（使うときの秒 ÷ 等倍の秒）。ストレッチが掛かって
 * いればその長さの比、掛かっていない（等倍・ストレッチ待ち）なら、トラックの設定で
 * 使うときの比（`timeRatio`。待っているソースの長さは、掛かった後の長さで見せる）。
 */
function usedScale(t: Track, k: Source): number {
  if (k.buf !== k.rawBuf) return k.rawBuf.duration > 0 ? k.buf.duration / k.rawBuf.duration : 1;
  return t.stretch ? timeRatio(t.stretch) : 1;
}

/** 等倍の秒で持っている置き方を、そのソースを使うときの秒へ（`usedScale`）。 */
function usedPlace(t: Track, k: Source, p: ClipPlace): ClipPlace {
  const s = usedScale(t, k);
  if (s === 1) return placeOf(p);
  return { offset: p.offset, trimStart: p.trimStart * s, trimEnd: p.trimEnd * s, fadeIn: p.fadeIn * s, fadeOut: p.fadeOut * s };
}

/** 使うときの秒の置き方を、等倍の秒へ（`usedPlace` の逆）。保存と `home` の控えに使う。 */
function rawPlace(t: Track, k: Source, p: ClipPlace): ClipPlace {
  const s = usedScale(t, k);
  if (s === 1) return placeOf(p);
  return { offset: p.offset, trimStart: p.trimStart / s, trimEnd: p.trimEnd / s, fadeIn: p.fadeIn / s, fadeOut: p.fadeOut / s };
}

/** 録った位置を、そのソースを使うときの秒で（`retarget` の基準）。 */
function usedOrigin(t: Track, k: Source): Anchor {
  return { offset: k.origin.offset, trimStart: k.origin.trimStart * usedScale(t, k) };
}

/** 置き方をバッファの長さに収める（保存の値・控えの値を書き戻すとき）。 */
function clampPlace(p: ClipPlace, len: number): ClipPlace {
  const trimEnd = clamp(p.trimEnd, 0, len);
  const trimStart = clamp(p.trimStart, 0, trimEnd);
  const eff = trimEnd - trimStart;
  const fadeIn = clamp(p.fadeIn, 0, eff);
  return { offset: Math.max(0, p.offset), trimStart, trimEnd, fadeIn, fadeOut: clamp(p.fadeOut, 0, Math.max(0, eff - fadeIn)) };
}

function putPlace(c: Clip, p: ClipPlace): void {
  c.offset = p.offset;
  c.trimStart = p.trimStart;
  c.trimEnd = p.trimEnd;
  c.fadeIn = p.fadeIn;
  c.fadeOut = p.fadeOut;
  c.peaks = null;
}

/**
 * ソースのバッファを差し替える（ストレッチの掛け直し・解除・パターンの作り直し）。
 * まとめて渡すのは、分割したクリップのつなぎ目を保つため（`rescalePlaces` はトラックの
 * 中で一番前のクリップの頭を基準に、全クリップの位置を同じ比で動かす）。
 *
 * `rescale` はトリム・フェードを新しい尺に比例させるかどうか。ユーザー操作
 * では要る（0.5倍速にした瞬間に「後半を捨てるトリム」が曲の真ん中を指す、
 * という音では気づけないズレになる）が、保存の復元では**保存済みの値が
 * すでにストレッチ後の秒数**なので比例させてはいけない。
 * `origin` / `home` は等倍の秒で持っているので、ここでは触らない。
 */
function refit(t: Track, bufs: Map<Source, AudioBuffer>, rescale: boolean): void {
  const lengths = t.clips.map((c): [number, number] | null => {
    const next = bufs.get(c.source);
    return next ? [c.source.buf.duration, next.duration] : null;
  });
  for (const [k, buf] of bufs) k.buf = buf;
  for (const c of t.clips) if (bufs.has(c.source)) c.peaks = null;
  if (!rescale) return;
  const next = rescalePlaces(t.clips, lengths);
  t.clips.forEach((c, i) => {
    if (lengths[i]) putPlace(c, next[i]);
  });
}

/**
 * `[start, end)` にかかるクリップを切り詰める（#255 のパンチイン・#258 の選び直しと同じ
 * 規則）。区間の中に収まるクリップは外し、またぐクリップは外側だけ残す（両側にはみ出す
 * クリップは 2 つになる）。前側の部分は元のクリップのオブジェクトを使い回す。
 */
function carveClips(clips: Clip[], start: number, end: number): Clip[] {
  const parts = carve(clips, start, end);
  const used = new Set<Clip>();
  return parts.map(({ index, place }) => {
    const c = clips[index];
    if (used.has(c)) return makeClip(c.source, place);
    used.add(c);
    putPlace(c, place);
    return c;
  });
}

/** いちばん前（タイムライン上で先）のクリップ。無ければ null。 */
function earliest(clips: Clip[]): Clip | null {
  return clips.reduce<Clip | null>((m, c) => (!m || c.offset < m.offset ? c : m), null);
}

/** クリップが指しているソース（重複なし・クリップの並び順）。 */
function usedSources(t: Track): Source[] {
  return [...new Set(t.clips.map((c) => c.source))];
}

/**
 * オーディオ側の状態を全部持つ素のクラス。React の外に置いてあるのは意図的で、
 * プレイヘッドとレベルメーターは毎フレーム動くので仮想 DOM を挟まない。
 * 構造が変わったとき（トラックの増減など）だけ `emit()` で React に知らせる。
 */
const DEFAULT_MASTER_VOL = 0.9;
const DEFAULT_PX_PER_SEC = 70;

export class Engine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private monitor: GainNode | null = null;
  private pitchPreview: AbortController | null = null;
  private compare: Snapshot["fxComparison"] = null;
  private comparison: ReturnType<typeof playComparison> | null = null;
  private compareGeneration = 0;
  /** グループバス。トラックは pan → busGain → master。作成は audio() で。 */
  private busGain: Record<BusId, GainNode> | null = null;
  private busVol: BusVols = { strings: 1, winds: 1, keys: 1 };
  /** バスの表示名（#209）。音には効かないが、プロジェクトの一部として保存する。 */
  private busNames: BusNames = defaultBusNames();
  /** プロジェクトを置き換えた回数（新規・読み込み・復元）。開いたままの改名の下書きを捨てる目印（#209）。 */
  private projectGen = 0;
  /** マスターの L/R のメーター用。monitor の後ろ＝実際に出ていく音。 */
  private analyser: { L: AnalyserNode; R: AnalyserNode } | null = null;
  /** トラック別・バス別のメーターの枝（#242）。読まれたノードにだけ付く。 */
  private taps = new MeterTaps();

  private tracks: Track[] = [];
  /** 録音セッション。マイクのストリームと入力レベル用のアナライザを持つ。 */
  private rec: RecSession | null = null;
  private projectGeneration = 0;
  private openingMic = false;
  /** マイクの許可待ちの間に 停止 が押された（録音を始めずに取り消す）。 */
  private micCancelled = false;
  /** 録音中だったので見送った再生の組み直しがある（rebuildIfPlaying 参照）。 */
  private rebuildDeferred = false;
  private recRaf = 0;
  /**
   * 録音の通し番号。仮クリップの作り直し（`recTakeId`）に使うだけで、名前には
   * 使わない——名前の連番は今あるトラックから数える（`nextNumbered`・#181）。
   */
  private recSeq = 0;
  /** 録音中の仮クリップ（#63）。本物に差し替わるまでのあいだだけ持つ。 */
  private take: RecTake | null = null;
  /** 録り始めのオーディオ時計。仮クリップの経過はこれとの差で測る（#63）。 */
  private recT0 = 0;
  /**
   * 録音が回り始めたオーディオ時計（#166）。録音の中の位置（＝デコードした
   * バッファの中の秒）は、これとの差で測る。`recT0` と違い、周が変わっても動かない。
   */
  private recBase = 0;
  /** 録音中の周（#166）。ループで折り返すたびに増える。普段は1つだけ。 */
  private recPasses: RecPass[] = [];
  /**
   * いま何周目か。`recPasses` は上限を超えると古い周を捨てるので、その長さでは
   * 数えられない（仮クリップの作り直しとログは、捨てた後も周ごとに進めたい）。
   */
  private recPassNo = 1;
  /**
   * 録り直しの録音先（#164）。録音中だけ持ち、null なら新しいトラックを作る。
   * 録音中、このトラックの前のテイクは鳴らさない（`play()` が飛ばす）。
   */
  private recTarget: Track | null = null;
  /** 仮クリップを出すレーン。停止後もデコードが済むまで同じレーンに残す。 */
  private recLane: string | null = null;
  /**
   * 直前の録音がトラック（テイク）になるまでの約束。止めてすぐ録り直すと、
   * 前の録音はまだデコード中でトラックが無い——そのとき次の録音は、これが
   * 着地したトラックを録音先にする（`recAwait`）。
   */
  private landing: Promise<Track | null> | null = null;
  private recAwait: Promise<Track | null> | null = null;
  /** MIDI 実機入力のセッション（#56）。マイク録音とは独立に持つ。 */
  private midiIn: MidiInSession | null = null;
  private openingMidi = false;
  private pxPerSec = DEFAULT_PX_PER_SEC;
  private playing = false;
  private looping = false;
  /** ループ区間（#88）。null なら従来どおりミックス全体を繰り返す。 */
  private loop: LoopRange | null = null;
  private seekAt = 0;
  private startedAt = 0;
  private raf = 0;
  private decodeTotal = 0;
  private nextHue = 0;
  private masterVol = DEFAULT_MASTER_VOL;
  /**
   * プロジェクトのテンポ（#210）。拍子が何でも 4 分音符の数。テンポトラック（#216）の
   * 点の並び（`lib/tempomap.ts`）で持ち、点が 1 つなら曲全体で 1 つのテンポ。変えるときは
   * 新しい配列に置き換える（同じ配列のあいだは同じテンポ。控えやメトロノームが比べる）。
   */
  private tempo: TempoMap = singleTempo(DEFAULT_BPM);
  /**
   * テンポのレーン（ルーラーの下・#216）を開いているか。プロジェクトではなく端末の
   * 表示設定（`gridSnap` と同じ扱い）。
   */
  private tempoLaneOpen = tempoLaneOn();
  /** プロジェクトの拍子（#219）。曲全体で 1 つ。変えるたびに新しいオブジェクトに置き換える。 */
  private timeSig: TimeSig = { ...DEFAULT_TIME_SIG };
  /**
   * 直前のテンポ変更で動かした位置の控え（#215）。テンポを何度変えても誤差を重ねず、
   * 元のテンポへ戻したら元の位置へちょうど戻すためのもの（`lib/beatpos.ts`）。
   * 保存はしない——読み込み直した後は、その時点の位置が新しい元の値になる。
   */
  private beatMemo: BeatMemo | null = null;
  /**
   * テンポの変更で切り詰められたループ区間の、切り詰める前の値（#215）。
   *
   * 音声は伸びないので、遅くすると区間が曲の終わりより先に出て、`touched()` が
   * 全長で切り詰める（収まらなければ区間ごと消える）。切り詰めた値だけを次の変更で
   * 動かすと、↓↑ のたびに区間が縮み、消えた区間は戻らない。`want` に切り詰める前の
   * 区間（`tempo` のときの秒）を、`got` に切り詰めた結果を控えておき、次のテンポ変更の
   * ときに区間がまだ `got` のままなら、`want` のほうを動かして切り詰め直す。
   *
   * ユーザーが区間を引き直す・解除する、新規・読み込みで捨てる。別の理由（トラックの
   * 削除など）で区間が変わっていれば `got` と合わないので使われない。保存はしない。
   * `beatMemo` には混ぜない——あちらは値で引くので、切り詰めた端（＝全長）と同じ値の
   * 無関係な位置まで巻き込む。
   */
  private loopWanted: { want: LoopRange; got: LoopRange | null; tempo: TempoMap } | null = null;
  /* メトロノーム（#213）。ON / OFF と音量は端末の設定で、プロジェクトには載せない
     （`lib/store.ts` の metronomeOn のコメント）。新規プロジェクトでも戻さない。 */
  private metroOn = metronomeOn();
  private metroVol = metronomeVol();
  private metro = new Metronome(() => this.clickClock(), this.metroVol);
  private metroQueued = false;
  /** ルーラーと時計を小節・拍で出すか、分・秒で出すか（#211）。2 つで共通の 1 つの設定。 */
  private timeDisplay: TimeDisplay = DEFAULT_TIME_DISPLAY;
  /**
   * 拍の格子へのスナップ（#212）を使うか。プロジェクトではなく端末の設定なので、
   * 新規プロジェクトや読み込みでは変えない（localStorage から読んだ値のまま）。
   */
  private gridSnap = gridSnapOn();
  private lastRender: AudioBuffer | null = null;
  private mixRevision = 0;
  private listeningPlan: string | null = null;
  readonly mixPlans = new MixPlans({
    tracks: () => this.tracks,
    selection: () => this.loop,
    /* 試聴の前にもドラム / 打ち込みの作り直しを待つ（#270）。載れば編集の番号が進むので、
       待つ前に作った案は `prepare` が stale_revision で断る（古い音で試聴させない）。 */
    settle: async () => {
      try {
        await this.patternsSettled();
      } catch (err) {
        mixError("render_failed", err instanceof Error ? err.message : String(err));
      }
    },
    render: (candidate, range) => prepareMixPair(this.audio(), this.tracks, candidate, this.masterVol, this.busVol, range),
    listen: (id, pair, side) => this.listenToPlan(id, pair, side),
    stop: id => { if (this.listeningPlan === id) this.cancelComparison(); },
    write: values => this.writeMixValues(values),
    /* 採用は編集と同じ履歴に 1 件積む（#251）。API の undo() は履歴の先頭を戻す。 */
    commit: (apply, undo, label) => {
      /* 採用できないとき（編集の完了待ちなど）は apply が例外を投げ、何も積まない。 */
      apply();
      this.grabbed = null;
      this.history.push({
        label,
        plan: true,
        undo: () => {
          undo();
          return true;
        },
        redo: () => {
          apply();
          return true;
        },
      });
      /* apply の中の touched() は積む前に走っている。メニューの「元に戻す: …」を描き直す。 */
      this.emit();
    },
    undo: () => this.step("undo"),
    undoesPlan: () => this.history.undoTop?.plan === true,
  });
  private selectedId: string | null = null;
  /**
   * 選択の 2 段目（#255）。波形をクリックしたクリップ。いつも選択中のトラック
   * （`selectedId`）の中のクリップで、ヘッダをクリックすると外れる（トラックだけの選択）。
   * Delete・テイクの切り替え・分割はクリップが選ばれていればそれに効く。
   */
  private selectedClipId: string | null = null;
  private fxId: string | null = null;
  private drumsId: string | null = null;
  private rollId: string | null = null;
  private stretchId: string | null = null;
  /** ストレッチを計算中のトラック（#25）。連打で古い結果を後から被せないための世代も持つ。 */
  private stretching = new Set<string>();
  private stretchGen = new Map<string, number>();
  /** 同じトラックのパターン編集とTSを入力順に適用する。 */
  private patternEdits = new WeakMap<Track, Promise<void>>();
  /**
   * 最後のパターン編集（作り直しを含む）が失敗したトラック。次に成功すれば外す。
   * 書き出しの前（`patternsSettled`）に、古いテンポ・拍子の音のまま残っていないかを見る（#270）。
   */
  private patternFailed = new WeakSet<Track>();
  private pendingRollChanges = new WeakMap<Track, Array<(roll: RollPattern) => RollPattern>>();
  private pendingDrumChanges = new WeakMap<Track, Array<(pattern: DrumPattern) => DrumPattern>>();
  /**
   * 「中身は変えず、今のテンポでレンダーし直すだけ」の変更（#214）。格子の編集と
   * 同じ列（`schedulePatternChanges`）に積む。同じ関数かどうかで見分けて、これだけの
   * ときはトリムとフェードを捨てずに比率で保つ。
   */
  private readonly retime = <P,>(p: P): P => p;
  /** テンポの作り直しが載ったが、再生の組み直しをまだしていない（`rebuildAfterRetime`）。 */
  private retimeRebuild = false;
  private auditionSrc: AudioBufferSourceNode | null = null;
  private bouncing = false;
  private webmBusy = false;
  private mp3Busy = false;
  /* 書き出さずにラウドネスだけ測っている最中（#243）。 */
  private loudBusy = false;
  /* .prism の書き出し中（#160）。音声の書き出しの排他（exporting）には含めない。 */
  private projectBusy = false;
  private message = "音声ファイルを読み込むと計測が始まります。";
  /**
   * 編集の履歴（Undo / Redo・#251）。編集のたびに「戻す関数 / やり直す関数 /
   * 表示名」を 1 件積む。スタックそのものは `lib/history.ts`。保存はしない
   * （リロードで消える）。新規 / プロジェクトの読み込みで空にする。
   *
   * **積むもの**: 音量 / パン / ミュート / ソロ、FX、バスの割り当て・音量・名前、
   * マスター音量、クリップの移動・トリム・フェード、テイクの切り替え、テンポ、拍子、
   * ループ範囲、トラックの改名・並べ替え、ミックス操作 API の採用、トラックとテイクの
   * 削除。ズーム・選択・パネルの開閉・トランスポート・端末の設定（スナップ・
   * メトロノーム）・読み出し（メーター・ラウドネスの計測）は積まない。
   *
   * **まだ積めない編集**（トラック / テイクの追加・複製、録音、ドラム / 打ち込みの
   * 編集、ストレッチの適用。#251 の段 2）は、入口で `endUndo()` を呼んで履歴を
   * 空にする。積めない編集を飛び越えてその前の編集だけを戻すと、Ctrl+Z を押した
   * 人の「いまの操作を戻したい」に対して、前に消したトラックが急に戻ってくる
   * ような事故になる（#159）うえ、控えた値（トリムの秒数など）が、作り直された
   * 音に合わなくなる。段 2 でそれぞれを積めるようにしたら、その `endUndo()` を外す。
   * 裏の処理の通知（`report()`）や、編集ではない操作（書き出し・保存・再生）では
   * 空にしない（#192）。
   *
   * 削除の 1 件は Track（テイクなら Take）をノードごと握る（#159 / #188）。
   * 履歴に残っている間は PCM が解放されない（README の制約）。
   */
  private history = new History<Edit>();
  /**
   * ドラッグ中のクリップの、掴む前の形（#251）。`nudgeOffset` / `trimTo` / `fadeTo`
   * は動かしている間ずっと Track を直に書き換えるので、最初の 1 回の前に控えて
   * おき、離したとき（`commitOffset` など）に「掴む前 → 離した形」を 1 件積む。
   */
  private grabbed: { track: Track; state: ClipsState } | null = null;
  /** ポインタを押している間（`pointerHeld`）。 */
  private held = false;
  /** 戻す / やり直すが始めた、まだ終わっていない非同期の処理の数（`settle`）。 */
  private settling = 0;
  private telemetry: Telemetry = {
    sampleRate: "—",
    latency: "—",
    decoded: "—",
    ram: "—",
    offline: "未実行",
    webm: "未実行",
    mp3: "未実行",
    midi: "未実行",
    stretch: "未実行",
    offlineOk: false,
  };

  private listeners = new Set<() => void>();
  private frameListeners = new Set<() => void>();
  /** 音に効く変更（touched）だけを受け取る購読。自動保存（#80）用。 */
  private touchListeners = new Set<() => void>();
  private snap: Snapshot = this.build();

  /* ── 購読 ──────────────────────────────────────────────────────────── */

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): Snapshot => this.snap;

  /** 毎フレーム呼ばれる購読。プレイヘッド・時計・メーターがこれで動く。 */
  onFrame = (fn: () => void): (() => void) => {
    this.frameListeners.add(fn);
    return () => this.frameListeners.delete(fn);
  };

  emitFrame(): void {
    for (const fn of this.frameListeners) fn();
  }

  private emit(): void {
    this.syncMetronome();
    this.snap = this.build();
    for (const fn of this.listeners) fn();
    /* 時計の全長やプレイヘッドは DOM 直書きなので、構造が変わったらここでも一度描き直す。 */
    this.emitFrame();
  }

  private build(): Snapshot {
    const solo = this.tracks.some((t) => t.solo);
    /* ログの「元に戻す」は、次に戻すのが削除のときだけ出す（#159 / #251）。 */
    const trash = this.history.undoTop?.trash ?? null;
    return {
      tracks: this.tracks.map((t) => ({
        id: t.id,
        name: t.name,
        color: t.color,
        vol: t.vol,
        panv: t.panv,
        mute: t.mute,
        solo: t.solo,
        clips: t.clips.map((c) => ({
          id: c.id,
          offset: c.offset,
          duration: c.trimEnd - c.trimStart,
          trimStart: c.trimStart,
          fadeIn: c.fadeIn,
          fadeOut: c.fadeOut,
          selected: t.id === this.selectedId && c.id === this.selectedClipId,
          takeIndex: t.sources.indexOf(c.source),
          sourceId: c.source.id,
          takeOk: t.sources.map((k) => this.takeFits(t, c, k)),
        })),
        bus: t.bus,
        fx: { room: t.fx.room, chain: cloneFxChain(t.fx.chain) },
        dimmed: t.mute || (solo && !t.solo),
        selected: t.id === this.selectedId,
        stretch: t.stretch ? { ...t.stretch } : null,
        stretching: this.stretching.has(t.id),
        drums: t.drums ? { ...t.drums, hits: { ...t.drums.hits } } : null,
        roll: t.roll ? { ...t.roll, notes: [...t.roll.notes] } : null,
        takeCount: t.sources.length,
        takes: t.sources.map((k) => {
          /* クリップが 1 つでそのテイクを使っているなら、今のクリップの長さと位置。
             ほかは丸ごと使ったときの置き方（ストレッチ待ちのテイクも掛かった後の長さ）。 */
          const only = t.clips.length === 1 && t.clips[0].source === k ? t.clips[0] : null;
          const p = only ?? usedPlace(t, k, k.home);
          return { duration: p.trimEnd - p.trimStart, offset: p.offset };
        }),
        splittable: this.takesAllowed(t),
      })),
      pxPerSec: this.pxPerSec,
      playing: this.playing,
      looping: this.looping,
      loop: this.loop ? { ...this.loop } : null,
      duration: this.total(),
      bpm: this.tempo[0].bpm,
      tempoMap: this.tempo,
      tempoLane: this.tempoLaneOpen,
      timeSig: this.timeSig,
      metronome: this.metroOn,
      metronomeVol: this.metroVol,
      timeDisplay: this.timeDisplay,
      gridSnap: this.gridSnap,
      masterVol: this.masterVol,
      busVol: { ...this.busVol },
      busNames: { ...this.busNames },
      projectGen: this.projectGen,
      fxId: this.fxId,
      drumsId: this.drumsId,
      rollId: this.rollId,
      stretchId: this.stretchId,
      telemetry: this.telemetry,
      message: this.message,
      restorable: trash ? trash.label : null,
      undoNote: trash && trash.message !== this.message ? trash.message : null,
      undoLabel: this.history.undoTop?.label ?? null,
      redoLabel: this.history.redoTop?.label ?? null,
      hasRender: this.lastRender !== null,
      auditioning: this.auditionSrc !== null,
      fxComparison: this.listeningPlan === null ? this.compare : null,
      bouncing: this.bouncing,
      exporting: this.exporting,
      recording: this.rec !== null,
      tempoLocked: this.tempoLocked(),
      openingMic: this.openingMic,
      recTakeId: this.take ? `${this.recSeq}-${this.recPassNo}` : null,
      recTrackId: this.take ? this.recLane : null,
      recInto: (this.rec ? this.recTarget : this.retakeTarget())?.name ?? null,
      midiRecording: this.midiIn !== null,
      openingMidi: this.openingMidi,
      webmBusy: this.webmBusy,
      mp3Busy: this.mp3Busy,
      loudBusy: this.loudBusy,
      projectBusy: this.projectBusy,
    };
  }

  /*
   * ログへの書き込みは2種類ある（#192）。どちらで書くかは「その文を出した
   * きっかけが、いまのユーザーの操作か」で決める。
   *
   * - `say()`: ユーザーの操作にその場で（await を挟まずに）応える文。編集・
   *   新規 / 読み込み・書き出しの開始など。
   * - `report()`: await の後に出る文＝裏で進んでいた処理の進捗・完了・失敗。
   *   ストレッチ・ドラム / 打ち込みのレンダー・書き出し（WAV / webm / MP3）・
   *   録音のデコード・MIDI の受信音数・読み込みの続き・再生の終了など。
   *
   * どちらも履歴（#251）には触らない。#251 より前は `say()` が直前の削除の
   * 取り消しを終えていたが、いまは編集のほうが履歴に 1 件積むので、文を出すこと
   * 自体は取り消しと関係がない。履歴を空にするのは `endUndo()` だけで、呼ぶのは
   * 「まだ履歴に積めない編集」の入口（`history` のコメント）。
   * 裏の処理の通知でログの文が削除の通知から替わっても、次に戻すのが削除である
   * 間は、削除の通知はボタンと一緒に文の前へ残る（Snapshot の `undoNote`）。
   */

  /** ユーザーの操作への応答。 */
  private say(m: string): void {
    this.message = m;
    this.emit();
  }

  /** 裏の処理の進捗・完了・失敗（#192、上の規則）。 */
  private report(m: string): void {
    this.message = m;
    this.emit();
  }

  /**
   * 履歴を空にする（#192 / #251）。まだ履歴に積めない編集（追加・複製・録音・
   * パターン編集・ストレッチ）の入口で、ユーザーが操作した時点で呼ぶ。握っていた
   * Track もここで放す。
   */
  private endUndo(): void {
    this.grabbed = null;
    if (!this.history.size) return;
    this.history.clear();
    this.emit();
  }

  /* ── 履歴（Undo / Redo・#251） ─────────────────────────────────────── */

  /**
   * 値を書き換える編集を 1 件積む。`undo` / `redo` は普段のセッターを呼び直す
   * だけでよい（戻している最中の積み直しは `History` が無視する）。スライダーの
   * ように動かしている間ずっと呼ばれるセッターは `key` を渡す——指を離すまで
   * （`endGesture()`）の分が 1 件にまとまる。`unchanged` は、離した時点で「動かし
   * 始める前の値に戻っている」かを答える関数——引いて元の値で離しただけなら、
   * Undo が空振りする 1 件を残さない。
   *
   * セッターの中では、`touched()` / `say()` より前に呼ぶこと（その `emit()` が
   * メニューの「元に戻す: …」を新しい 1 件で描く）。
   */
  private record(
    label: string,
    undo: () => void,
    redo: () => void,
    key?: string,
    unchanged?: () => boolean,
  ): void {
    this.grabbed = null;
    this.history.push(
      {
        label,
        unchanged,
        undo: () => {
          undo();
          return true;
        },
        redo: () => {
          redo();
          return true;
        },
      },
      key,
    );
  }

  /**
   * 操作の切れ目（ポインタやキーを押した・離した）。App がウィンドウ全体で拾って
   * 呼ぶ。ここより前に積んだスライダーの動きと、後の動きを別の 1 件にする。
   * 部品ごとに「離した」を拾わないのは、スライダーが増えるたびに付け忘れると、
   * 別々の操作が黙って 1 件にまとまるため。
   */
  endGesture(): void {
    /* ポインタを押している間のキー（Shift でスナップを切る、など）は切れ目にしない。
       引いている途中で 1 件が割れる。 */
    if (this.held) return;
    const top = this.history.undoTop;
    this.history.seal();
    /* 何も変えなかった 1 件が消えたら、メニューの「元に戻す: …」を描き直す。 */
    if (this.history.undoTop !== top) this.emit();
  }

  /**
   * ポインタ（マウスのボタン・指）を押している間か。App が知らせる。押している間は
   * Undo / Redo を受けない——ドラッグの途中で戻すと、掴む前の形（`grabbed`）や
   * まとめている途中の 1 件と、戻した結果が混ざる（クリップを引いたまま Ctrl+Z を
   * 押すと、ドラッグの前半が履歴から漏れていた）。スライダーを掴んでいる間も同じ。
   */
  pointerHeld(on: boolean): void {
    this.held = on;
  }

  /**
   * 直前の編集を元に戻す（Ctrl+Z / ⌘Z・メニュー・ログの「元に戻す」）。戻すものが
   * 無ければ false。ドラッグ中は何もせず true（キーはブラウザへ流さない）。
   */
  undo(): boolean {
    return this.replay("undo");
  }

  /** 直前に戻した編集をやり直す（Shift+Ctrl+Z / Shift+⌘Z / Ctrl+Y・メニュー）。 */
  redo(): boolean {
    return this.replay("redo");
  }

  private replay(dir: "undo" | "redo"): boolean {
    if (this.held) return true;
    try {
      return this.step(dir);
    } catch (err) {
      /* 今は戻せない（計算中など）。履歴はそのままなので、後でもう一度押せる。 */
      this.report(err instanceof Error ? err.message : String(err));
      return true;
    }
  }

  /**
   * 履歴を 1 件進める / 戻す。今はできないときは例外（`MixPlans.undo()` は API の
   * 呼び出し側へそのまま投げる）。
   */
  /**
   * 戻す / やり直す関数が始めた、await を挟む処理を数える。終わるまで次の 1 件へ
   * 進ませない（`step`）。同じタスクの中で `undo()` を続けて呼ばれても順序が崩れない。
   */
  private settle(work: Promise<unknown>): void {
    this.settling++;
    void work
      .catch((err: unknown) => this.report(err instanceof Error ? err.message : String(err)))
      .finally(() => {
        this.settling--;
      });
  }

  private step(dir: "undo" | "redo"): boolean {
    /* 前の 1 件（await を挟むテイクの操作）がまだ載っていない。その結果を前提に
       する次の 1 件を先に動かすと、対象が違うと見て捨ててしまう。 */
    if (this.settling > 0) {
      throw new Error("前の「元に戻す / やり直す」がまだ終わっていません。終わってからもう一度試してください。");
    }
    this.grabbed = null;
    const r = this.history[dir]();
    if (!r) return false;
    const did = dir === "undo" ? "元に戻" : "やり直";
    if (!r.ok) this.message = `${r.entry.label} は${did}せませんでした（対象がもうありません）。`;
    else if (!r.entry.says) this.message = `${did}しました: ${r.entry.label}`;
    /* 中のセッターが emit() 済みでも、文と、メニューの次の 1 件はここで描き直す。 */
    this.emit();
    return true;
  }

  /**
   * 音に効く変更のあとはこれで締める（#49）。表示だけの変更（選択・ズーム・
   * FX パネルの開閉・トランスポート）は `emit()` のままでよい。
   *
   * オーディオの機能を足すときは、その setter がどちらで終わるかを見ること。
   * `emit()` で済ませるとレンダー結果が古いまま残り、「レンダーを試聴」が
   * 編集前のミックスを鳴らす——例外も無音も出ないので気づけない類になる。
   */
  private touched(): void {
    /* 編集で曲が短くなるとループ区間が全長の外に出ることがある（#88）。
       到達しない終端を待ち続けないよう、音に効く変更のたびに読み直す。 */
    this.loop = clampLoop(this.loop, this.total());
    this.invalidateRender();
    this.emit();
    this.notifyProjectChanged();
  }

  private notifyProjectChanged(): void {
    this.mixPlans.changed();
    for (const fn of this.touchListeners) fn();
  }

  /** 保存対象の編集を自動保存などの購読者に通知する。 */
  onTouched = (fn: () => void): (() => void) => {
    this.touchListeners.add(fn);
    return () => this.touchListeners.delete(fn);
  };

  /**
   * レンダー結果を捨てる。試聴中ならそれも止める。作り直しはしない
   * （レンダーは尺に比例するので、押されたときだけでよい）。
   */
  private invalidateRender(): void {
    this.mixRevision++;
    this.cancelComparison();
    if (!this.lastRender) return;
    this.lastRender = null;
    this.stopAudition();
  }

  /* ── グラフ ────────────────────────────────────────────────────────── */

  private audio(): AudioContext {
    if (this.ctx) return this.ctx;
    const Ctor = window.AudioContext ?? window.webkitAudioContext;
    if (!Ctor) throw new Error("このブラウザは Web Audio API に対応していません。");
    const ctx = new Ctor();
    const master = ctx.createGain();
    master.gain.value = this.masterVol;
    const splitter = ctx.createChannelSplitter(2);
    const aL = meterAnalyser(ctx);
    const aR = meterAnalyser(ctx);
    const monitor = ctx.createGain();
    this.monitor = monitor;
    master.connect(monitor);
    monitor.connect(splitter);
    splitter.connect(aL, 0);
    splitter.connect(aR, 1);
    monitor.connect(ctx.destination);

    /* グループバス3系統。将来のバスエフェクト（#12 と同型）は
       busGain と master の間に挿す。 */
    const busGain = {} as Record<BusId, GainNode>;
    for (const b of BUS_IDS) {
      const g = ctx.createGain();
      g.gain.value = this.busVol[b];
      g.connect(master);
      busGain[b] = g;
    }
    this.busGain = busGain;

    this.ctx = ctx;
    this.master = master;
    this.analyser = { L: aL, R: aR };

    const lat = ctx.outputLatency || ctx.baseLatency;
    this.telemetry = {
      ...this.telemetry,
      sampleRate: `${ctx.sampleRate.toLocaleString()} Hz`,
      latency: lat ? `${(lat * 1000).toFixed(1)} ms` : "非公開",
    };
    return ctx;
  }

  /* ── 読み込み ──────────────────────────────────────────────────────── */

  async ingest(files: ArrayLike<File>): Promise<void> {
    const all = Array.from(files);
    const list = all.filter(
      (f) =>
        f.type.startsWith("audio/") ||
        AUDIO_EXT.test(f.name) ||
        isVideoFile(f) ||
        isMidiFile(f) ||
        isProjectFileName(f.name),
    );
    /* 対応外は黙って落とさず、名前を挙げて伝える（#22）。 */
    const skipped = all.filter((f) => !list.includes(f));
    if (!list.length) {
      this.say(
        skipped.length
          ? `対応外のファイルのみでした: ${skipped.map((f) => f.name).join(" / ")}（読める拡張子: mp3 / wav / m4a / aac / ogg / opus / flac / webm、動画 mp4 / mov / mkv、MIDI mid / midi、プロジェクト prism）`
          : "音声（または音声つき動画）ファイルが見つかりませんでした。",
      );
      return;
    }
    /* 読み込みはユーザーの操作。以降の文は await の後なので report()（#192）。 */
    this.endUndo();
    const ctx = this.audio();
    if (ctx.state === "suspended") await ctx.resume();

    const before = this.tracks.length;
    for (const f of list) {
      this.report(`読み込み中: ${f.name} …`);
      /* 1本ずつ順に読む。並列にすると読み込み中のログが混ざるうえ、
         デコード済みの PCM が一度にメモリへ乗る。 */
      // oxlint-disable-next-line no-await-in-loop
      await (isProjectFileName(f.name)
        ? this.ingestProjectFile(f)
        : isMidiFile(f)
          ? this.ingestMidi(ctx, f)
          : this.decodeInto(ctx, f));
    }
    if (skipped.length) {
      this.report(`${skipped.length}件を対応外としてスキップ: ${skipped.map((f) => f.name).join(" / ")}`);
    }
    /* 再生中に足したトラックも、その場から鳴らす（#50）。移動やトリムと同じ
       扱いで、全部読み終えてから1回だけ組み直す（1本ごとに組み直すと、
       既に鳴っているトラックがファイルの数だけ途切れる）。 */
    if (this.tracks.length > before) this.rebuildIfPlaying();
    this.refreshTelemetry();
    /* トラックの増減は音に効く変更なので touched() で締める（README「作りの前提」）。
       ここが emit() のままだと、読み込んだトラックが自動保存に乗らない（#80）。 */
    this.touched();
  }

  /**
   * MIDI（#46）。音声ではなく音符イベントなので decodeAudioData には渡さず、
   * SMF を解析して内蔵シンセでレンダーし、チャンネルごとに1本のトラックにする。
   * AudioBuffer になった時点で以降の機能（トリム / FX / バス / 書き出し / 保存）は
   * そのまま効く。
   */
  private async ingestMidi(ctx: AudioContext, f: File): Promise<void> {
    let song: MidiSong;
    try {
      song = parseSmf(await f.arrayBuffer());
    } catch (err) {
      /* 「ブラウザが対応していない」ではなく、読めない理由をそのまま出す。 */
      this.report(
        err instanceof MidiParseError
          ? `${f.name}: ${err.message}`
          : `${f.name} を MIDI として読めませんでした。`,
      );
      return;
    }

    const base = f.name.replace(/\.[^.]+$/, "");
    /* 空のプロジェクトに読み込んだときだけ、ファイルのテンポの並びをプロジェクトの
       テンポトラックにする（#216）。小節線がファイルの拍に合う。トラックがあるときは
       今のテンポのまま（読み込んだだけで、置いてあるクリップの小節が変わらないように）。 */
    const adopted = this.tracks.length === 0 && song.tempos ? this.adoptMidiTempo(song.tempos) : "";
    /* チャンネル10（ドラム）も他と同じく1トラックにする。音色の対応が無い
       ノート（タム類など）だけが鳴らずに残り、その本数を下でまとめて伝える（#58）。 */
    const voices = song.channels;

    let totalMs = 0;
    let totalNotes = 0;
    let unplayable = 0;
    for (const ch of voices) {
      const notes = song.notes.filter((n) => n.channel === ch);
      const part: MidiSong = {
        ...song,
        notes,
        channels: [ch],
        durationSec: notes.reduce((m, n) => Math.max(m, n.startSec + n.durSec), 0),
      };
      this.report(`${f.name}: ${channelLabel(ch)} をレンダー中（${notes.length}音）…`);
      // oxlint-disable-next-line no-await-in-loop
      const r = await renderMidi(part, ctx.sampleRate);
      totalMs += r.ms;
      totalNotes += r.rendered;
      unplayable += r.skipped;
      const t = this.push(
        voices.length > 1 ? `${base} ${channelLabel(ch)}` : base,
        f.name,
        f,
        r.buf,
        r.ms,
      );
      t.midiChannel = ch;
    }
    this.decodeTotal += totalMs;
    const rt = totalMs > 0 ? Math.round(song.durationSec / (totalMs / 1000)) : 0;
    this.telemetry = {
      ...this.telemetry,
      midi: `${totalNotes}音 / ${totalMs.toFixed(0)} ms（約${rt}倍速）`,
    };
    this.report(
      `${f.name} — MIDI ${song.notes.length}音 / ${voices.length}トラック（チャンネルごと）/ ` +
        `${song.durationSec.toFixed(2)}s / 内蔵シンセで ${totalMs.toFixed(0)}ms でレンダー` +
        (unplayable
          ? `。うち ${unplayable}音は対応する音色が無いので鳴らしていません（タム・シンバル類）`
          : "") +
        adopted,
    );
  }

  /**
   * `.mid` のテンポの並びをプロジェクトのテンポトラックにする（#216）。ログに足す文を返す。
   * BPM は 40〜240 に丸めるので、その外のテンポを使うファイルでは小節線と音がずれる
   * （そのときは伝える）。録音中は変えない（`setTempoMap` が断る）。
   */
  private adoptMidiTempo(tempos: { beat: number; bpm: number }[]): string {
    /* 同じテンポが続く点は先に詰める（演奏を録った MIDI の細かい揺れを上限に収めるため）。 */
    const compact = compactTempos(tempos);
    const map = normalizeTempoMap(compact, compact[0]?.beat === 0 ? compact[0].bpm : DEFAULT_BPM);
    if (this.tempoLocked()) return "";
    this.setTempoMap(map);
    /* 読み込みは履歴に載らない編集なので、テンポだけを積んで残さない（最初の Ctrl+Z が
       トラックを残したままテンポだけを戻してしまう）。ほかの載らない編集と同じく空にする。 */
    this.endUndo();
    const clipped = tempos.some((p) => p.bpm < BPM_MIN || p.bpm > BPM_MAX);
    /* 0 拍に補った点のぶんを数えない。上限で後ろを捨てたなら黙らない。 */
    const cut = compact.length > TEMPO_POINTS_MAX;
    const head = isSingle(map) ? `テンポを ${map[0].bpm}BPM` : `テンポトラックをファイルのテンポの並び（${map.length} 点）`;
    return (
      `。${head}にしました` +
      (clipped ? `（${BPM_MIN}〜${BPM_MAX}BPM の外のテンポは丸めたので、その区間の小節線は音とずれます）` : "") +
      (cut ? `。テンポの変化が ${compact.length} 個あり、先頭の ${TEMPO_POINTS_MAX} 個だけを取り込みました` : "")
    );
  }

  /** 保存された MIDI から、指定チャンネルぶんだけ鳴らし直す（復元用）。 */
  private async renderMidiChannel(
    ctx: AudioContext,
    bytes: ArrayBuffer,
    channel: number | undefined,
  ): Promise<AudioBuffer> {
    const song = parseSmf(bytes);
    const notes =
      channel === undefined ? song.notes : song.notes.filter((n) => n.channel === channel);
    const part: MidiSong = {
      ...song,
      notes,
      channels: channel === undefined ? song.channels : [channel],
      durationSec: notes.reduce((m, n) => Math.max(m, n.startSec + n.durSec), 0),
    };
    const r = await renderMidi(part, ctx.sampleRate);
    return r.buf;
  }

  private async decodeInto(ctx: AudioContext, f: File): Promise<void> {
    try {
      const bytes = await f.arrayBuffer();
      const t0 = performance.now();
      const buf = await ctx.decodeAudioData(bytes);
      const ms = performance.now() - t0;
      this.decodeTotal += ms;
      this.push(f.name.replace(/\.[^.]+$/, ""), f.name, f, buf, ms);
      const via = isVideoFile(f) ? "動画から音声のみ取り込み / " : "";
      this.report(
        `${f.name} — ${via}${buf.duration.toFixed(2)}s / ${buf.numberOfChannels}ch / ${buf.sampleRate}Hz / デコード ${ms.toFixed(0)}ms`,
      );
    } catch {
      this.report(
        isVideoFile(f)
          ? `${f.name} から音声を取り出せませんでした（このブラウザはこの動画コンテナの音声デコードに対応していません）`
          : `${f.name} をデコードできませんでした（この形式はブラウザが対応していません）`,
      );
    }
  }

  /**
   * トラックを 1 本足す。音声はソース 1 つ・クリップ 1 つ（`place` の置き方。省けば
   * 0 秒にバッファ全体）。`buf` は等倍で渡すこと。
   */
  private push(name: string, srcName: string, srcBytes: Blob, buf: AudioBuffer, ms: number, place: ClipPlace = wholePlace(buf)): Track {
    const ctx = this.audio();
    const gain = ctx.createGain();
    const pan = ctx.createStereoPanner();
    /* エフェクトは gain と pan の間に、配列（fx.chain）の並びで挟む（#260）。
       ON の要素は素通しの設定でも常設（ゲイン 0dB の棚/ピークは素通しなので、
       未使用でも音は変わらない）。OFF の要素（既定ではコンプ）は線ごと外れている。 */
    const fx = defaultFx();
    const fxUnits: Track["fxUnits"] = new Map();
    const fxWire = insertFxChain(ctx, gain, pan, fx.chain, { units: fxUnits, keepFlat: true });
    if (this.master) pan.connect(this.master);
    const source = makeSource(srcName, srcBytes, buf, ms, place);
    const t: Track = {
      id: newId("t"),
      name,
      sources: [source],
      clips: [makeClip(source, place)],
      midiChannel: null,
      drums: null,
      roll: null,
      patternTempo: null,
      stretch: null,
      gain,
      pan,
      vol: 0.85,
      panv: 0,
      mute: false,
      solo: false,
      bus: null,
      fx,
      fxUnits,
      fxWire,
      roomSend: null,
      color: HUE[this.nextHue++ % HUE.length],
    };
    gain.gain.value = t.vol;
    this.tracks.push(t);
    this.balance();
    /* トラックが増えた時点で、既存のレンダー結果は今のミックスではない。 */
    this.invalidateRender();
    return t;
  }

  /**
   * トラックの選択（ヘッダのクリック・トラック名の Enter）。`null` で解除。トグルは
   * 呼び出し側が行う。クリップの選択（2 段目・#255）は外れる。
   */
  select(id: string | null): void {
    if (this.selectedId === id && this.selectedClipId === null) return;
    this.cancelComparison();
    this.selectedId = id;
    this.selectedClipId = null;
    this.followSelection();
    this.emit();
  }

  /**
   * クリップの選択（波形のクリック・#255）。そのクリップのトラックも選ばれる。
   * `null` ならクリップの選択だけを外す（トラックの選択は残す）。
   */
  selectClip(trackId: string, clipId: string | null): void {
    const t = this.find(trackId);
    if (!t) return;
    const clip = clipId === null ? null : (t.clips.find((c) => c.id === clipId) ?? null);
    if (this.selectedId === t.id && this.selectedClipId === (clip?.id ?? null)) return;
    this.cancelComparison();
    this.selectedId = t.id;
    this.selectedClipId = clip?.id ?? null;
    this.followSelection();
    this.emit();
  }

  /** Escape から（#255）。クリップが選ばれていればその選択だけを外す。外したら true。 */
  deselectClip(): boolean {
    if (this.selectedClipId === null) return false;
    this.selectedClipId = null;
    this.emit();
    return true;
  }

  /** 選択中のクリップ（選択中のトラックの中にあるときだけ）。 */
  private selectedClip(): { track: Track; clip: Clip } | null {
    const t = this.selectedId ? this.find(this.selectedId) : undefined;
    const clip = t?.clips.find((c) => c.id === this.selectedClipId);
    return t && clip ? { track: t, clip } : null;
  }

  /**
   * 開いているパネル（FX / ドラム格子 / ロール）を選択トラックへ向ける（#76 / #79）。
   * FX は全トラック共通なのでそのまま追従し、格子は選んだのが別種のトラックなら
   * そのまま。閉じているパネルは開かない（選択のたびに出てくると邪魔なので）。
   */
  private followSelection(): void {
    const t = this.selectedId ? this.find(this.selectedId) : undefined;
    if (!t) return;
    if (this.fxId) this.fxId = t.id;
    if (this.drumsId && t.drums) this.drumsId = t.id;
    if (this.rollId && t.roll) this.rollId = t.id;
    if (this.stretchId) this.stretchId = t.id;
  }

  /**
   * Delete キーから。クリップが選ばれていればそのクリップ（#255）、トラックだけが
   * 選ばれていればトラックを消す。選択が無ければ何もしない。
   */
  removeSelected(): void {
    const sel = this.selectedClip();
    if (sel) this.removeClip(sel.track.id, sel.clip.id);
    else if (this.selectedId) this.remove(this.selectedId);
  }

  /** Ctrl+D / Cmd+D から。選択が無ければ何もしない。 */
  duplicateSelected(): void {
    if (this.selectedId) this.duplicate(this.selectedId);
  }

  /**
   * トラックを `toIndex` 番（移動後の配列での位置）へ並べ替える（#254）。動いたら true。
   * 入れ替えるのは配列の順番だけで、ノードには触らない——ミックスは足し算なので
   * 順番は音に関係せず、再生中でも繋ぎ直さないから途切れない。色もトラックに
   * 付いたまま動く（順番で塗り直さない）。
   *
   * 締め方はループ区間（`setLoop`）と同じ: 保存には載せる（`ProjectMeta.tracks` の順番が
   * そのまま並び）が、`touched()` にはしない。音が変わらないので、書き出し済みの
   * レンダー結果は今のミックスのまま使える（float32 の足し算は足す順で最下位ビットが
   * 変わりうるが、16bit にして 1 段以内——e2e/reorder.spec.ts で見ている）。
   *
   * 結果は `report()` でログ（`role="status"`）に出す（録音中だけは省く。`reportMove`）。フォーカスは動かしたトラックに
   * 残り、並びを読み上げる手段がほかに無いので、文が無いとスクリーンリーダーには
   * 動いたかどうかが伝わらない。
   *
   * 履歴に積む（#251）。戻すのは元の番号へもう一度動かすだけ。削除の 1 件が覚えて
   * いるのは番号（`trash.index`）だが、並べ替えも履歴に載るので、順に戻せば削除を
   * 戻す時点の並びは消したときと同じで、元の位置に戻る。
   * 録音先（`recLane`）・選択・開いているパネルは id で持っているので順番に依らない。
   */
  moveTrack(id: string, toIndex: number): boolean {
    const from = this.tracks.findIndex((t) => t.id === id);
    const next = moveItem(this.tracks, from, toIndex);
    if (next === this.tracks) return false;
    const t = this.tracks[from];
    const to = next.indexOf(t);
    const go = (at: number): boolean => {
      if (!this.tracks.includes(t)) return false;
      this.moveTrack(t.id, at);
      return true;
    };
    this.grabbed = null;
    this.history.push({ label: `並べ替え（${t.name}）`, undo: () => go(from), redo: () => go(to) });
    this.tracks = [...next];
    this.reportMove(`${t.name} を ${this.tracks.indexOf(t) + 1} 番目へ移動しました（全 ${this.tracks.length} 本）。`);
    this.notifyProjectChanged();
    return true;
  }

  /**
   * 1 つ上（-1）/ 下（+1）へ。端ではそれ以上動かず、動かなかったこともログで伝える
   * （押したのに何も読まれないと、効かなかったのか端なのかが分からない）。
   */
  nudgeTrack(id: string, by: -1 | 1): boolean {
    const from = this.tracks.findIndex((t) => t.id === id);
    if (from < 0) return false;
    if (this.moveTrack(id, from + by)) return true;
    this.reportMove(`${this.tracks[from].name} は${by < 0 ? "いちばん上" : "いちばん下"}です。`);
    return false;
  }

  /**
   * 並べ替えの通知。録音中（マイク・MIDI）はログに出さず、画面だけ更新する——ログは
   * 録音が終わるまで「録音中 … もう一度 ● を押すと…」の案内を出している場所で、
   * 並べ替えの文で置き換えると、止め方の案内が録音の終わりまで戻らない。
   * ログのほかに読み上げの領域は無いので、録音中だけは通知を省く。
   */
  private reportMove(m: string): void {
    if (this.rec !== null || this.take !== null || this.midiIn !== null) this.emit();
    else this.report(m);
  }

  /** Alt+↑ / Alt+↓ から。選択が無ければ何もしない。 */
  nudgeSelected(by: -1 | 1): boolean {
    return this.selectedId !== null && this.nudgeTrack(this.selectedId, by);
  }

  /**
   * トラックを複製して元の直後に挿入し、複製側を選択する（#77）。
   * `buf` と `srcBytes` は再生・保存時に読むだけの不変データなので**参照を共有**
   * する——コピーすると PCM がまるごと倍になるだけ（10分ステレオ1本で約202MB）。
   * テレメトリの RAM 表示は同じバッファを 1 回だけ数える（#255 の分割と同じ）。
   */
  duplicate(id: string): void {
    const src = this.find(id);
    if (!src) return;
    /* 複製はまだ履歴に積めない（#251 の段 2）。 */
    this.endUndo();
    const first = src.sources[0];
    const t = this.push(`${src.name} のコピー`, first.srcName, first.srcBytes, first.rawBuf, 0);
    /* push は末尾に足すので、元の直後へ並べ直す。 */
    this.tracks.splice(this.tracks.indexOf(t), 1);
    this.tracks.splice(this.tracks.indexOf(src) + 1, 0, t);
    t.stretch = src.stretch ? { ...src.stretch } : null;
    t.vol = src.vol;
    t.panv = src.panv;
    t.pan.pan.value = src.panv;
    t.mute = src.mute;
    /* solo は写さない（複製した瞬間に2本ソロになるのは紛らわしい）。 */
    /* ソースもクリップも全部連れていく（#162 / #255）。バッファと元ファイルは参照の
       共有。ソースは別のオブジェクトにして、複製した側のクリップは複製した側のソースを
       指す（片方のテイクを消しても、もう片方のクリップが消えたソースを指さない）。
       波形のキャッシュは持ち越さない。 */
    const copies = new Map(src.sources.map((k) => [k, { ...k, id: newId("s"), origin: { ...k.origin }, home: placeOf(k.home) }]));
    t.sources = src.sources.map((k) => copies.get(k) as Source);
    t.clips = src.clips.map((c) => makeClip(copies.get(c.source) as Source, c));
    /* fx は applyFx でデータとノードの両方へ（配線込み）。 */
    this.applyFx(t, src.fx);
    t.bus = src.bus;
    this.routeTrack(t);
    t.midiChannel = src.midiChannel;
    /* パターンはディープコピー。片方の格子の編集がもう片方に波及しない。 */
    t.drums = src.drums ? structuredClone(src.drums) : null;
    t.roll = src.roll ? structuredClone(src.roll) : null;
    /* 音は元と同じ実体なので、作られたテンポも同じ。元がテンポ変更のレンダー待ち
       なら複製も古いテンポの音なので、同じく作り直す（#214）。 */
    t.patternTempo = src.patternTempo;
    this.retimePatterns();
    this.selectedId = t.id;
    /* 開いているパネルも複製側へ向ける（#76 / #79 の規則）。 */
    this.followSelection();
    this.balance();
    this.refreshTelemetry();
    this.rebuildIfPlaying();
    this.say(`${src.name} を複製しました。`);
    this.touched();
  }

  /**
   * ユーザー操作での削除（✕ / 右クリックの「削除」/ Delete キー）。消したトラックは
   * 履歴の 1 件として取っておき、ログの「元に戻す」か Ctrl+Z / Cmd+Z で戻せる
   * （#159 / #251）。確認ダイアログにしなかったのは、毎回出ると操作の流れが止まるため。
   */
  remove(id: string): void {
    const t = this.find(id);
    if (!t) return;
    const edit: Edit = {
      label: `${t.name} の削除`,
      says: true,
      undo: () => this.restoreTrack(edit),
      redo: () => {
        if (!this.tracks.includes(t)) return false;
        this.dropTrack(t, edit);
        return true;
      },
    };
    this.grabbed = null;
    this.history.push(edit);
    this.dropTrack(t, edit);
  }

  /** トラックを外し、戻すのに要るものを `edit.trash` に控える（削除とそのやり直し）。 */
  private dropTrack(t: Track, edit: Edit): void {
    const index = this.tracks.indexOf(t);
    /* ストレッチの世代は detach で消えるので先に控える（戻すときに進める）。 */
    const stretchGen = this.stretchGen.get(t.id) ?? 0;
    /* 曲が短くなると、下の touched() がループ区間を切り詰める（#88）。戻すときに
       区間も戻せるよう、消す前のものを控える。 */
    const loop = this.loop ? { ...this.loop } : null;
    this.detach(t);
    /* テンポの作り直し（#214）を待っていたトラックは、消えると自分の番が見送られ、
       番の終わりの組み直しも走らない。先に載った他のトラックがこの 1 本を待って
       いたなら、ここで組み直す。 */
    this.rebuildAfterRetime(t);
    const message = `${t.name} を削除しました。`;
    edit.trash = { kind: "track", track: t, index, stretchGen, loop, cut: null, message, label: t.name };
    this.message = message;
    this.touched();
    /* 切り詰められた後の区間。戻すとき、その後に引き直されていなければ元へ戻す。 */
    edit.trash.cut = this.loop ? { ...this.loop } : null;
  }

  /**
   * ログの「元に戻す」から。次に戻すのが削除のときだけ戻す（ボタンはそのときだけ
   * 出ている）。Ctrl+Z と同じ 1 件を戻すので、両者が食い違うことはない。
   */
  restoreRemoved(): boolean {
    return this.history.undoTop?.trash ? this.undo() : false;
  }

  /**
   * 消したトラックを、元の位置（番号）へ元の設定のまま戻す（#159）。
   * Track をまるごと取ってあるので、音量・パン・ソロ / ミュート・バス・トリム・
   * フェード・FX・ストレッチ・パターン・テイクはそのまま。外した配線だけ
   * 組み直す。戻せたら true。
   *
   * 消している間にテンポが変わっていても、位置は消したときの拍に戻る（#215）。
   * 取ってある Track / テイクの `offset` は `setBpm` が一緒に動かしているので、
   * ここでは何もしない。
   */
  private restoreTrack(edit: Edit): boolean {
    const s = edit.trash;
    if (s?.kind !== "track") return false;
    const t = s.track;
    /* 起こらないはずだが、同じ id が居るなら二重に並べない。 */
    if (this.find(t.id)) return false;
    /* detach で外した配線を push() と同じ形に繋ぎ直す。
       ノード（EQ・コンプ）は fxUnits に残っているので、それを使い回す。 */
    this.wireFx(t);
    this.routeTrack(t);
    /* 消している間に返ってきたストレッチの結果は捨てられている。まだ計算中の
       ものが戻したあとに返っても被せないよう、世代を進めておく。 */
    this.stretchGen.set(t.id, s.stretchGen + 1);
    this.tracks.splice(Math.min(s.index, this.tracks.length), 0, t);
    /* 消している間にテンポが変わっていたら、戻した音は古いテンポのまま（#214）。 */
    this.retimePatterns();
    this.selectedId = t.id;
    this.followSelection();
    this.balance();
    this.refreshTelemetry();
    /* 再生中なら、戻したトラックもその場から鳴らす（読み込み・複製と同じ）。
       録音中は録音が終わるまで見送る（rebuildIfPlaying 参照）。 */
    this.rebuildIfPlaying();
    /* 削除で切り詰められたループ区間を戻す。消した後に引き直されていたら触らない。 */
    if (s.loop && this.loop?.start === s.cut?.start && this.loop?.end === s.cut?.end) {
      this.loop = { ...s.loop };
      this.loopWanted = null;
    }
    this.message = `${t.name} を元に戻しました。`;
    /* 音に効く変更なので touched() で締める＝自動保存（#80）にも乗る。 */
    this.touched();
    return true;
  }

  /** トラックをミックスから外す。取り消し用には取っておかない（呼び出し側の責任）。 */
  private detach(t: Track): void {
    const id = t.id;
    if (this.selectedId === id) {
      this.selectedId = null;
      this.selectedClipId = null;
    }
    if (this.fxId === id) this.fxId = null;
    if (this.drumsId === id) this.drumsId = null;
    if (this.rollId === id) this.rollId = null;
    if (this.stretchId === id) this.stretchId = null;
    this.stretching.delete(id);
    this.stretchGen.delete(id);
    this.stopSrc(t);
    this.clearRoom(t);
    try {
      t.fxWire?.disconnect();
      t.fxWire = null;
      t.gain.disconnect();
      t.pan.disconnect();
    } catch {
      /* 既に切れているだけなので無視してよい */
    }
    this.tracks = this.tracks.filter((x) => x !== t);
    if (!this.tracks.length) this.halt();
    this.refreshTelemetry();
    this.balance();
  }

  private find(id: string): Track | undefined {
    return this.tracks.find((t) => t.id === id);
  }

  /* ── テイク（#162）とクリップ（#255） ─────────────────────────────── */

  /**
   * テイクを重ねられる・クリップを分割できるトラックか。ドラム / 打ち込みはパターンが
   * 音の正本で、編集のたびに `srcBytes` と音を丸ごと作り直す——別の音声を並べて持つ
   * 余地も、切った位置を保つ余地も無い（#255 の決定 4: 切るならパターンを編集する）。
   */
  private takesAllowed(t: Track): boolean {
    return !t.drums && !t.roll;
  }

  /** ストレッチの計算中はテイクを動かさない（結果を載せる先が入れ替わるため）。 */
  private takeBusy(t: Track): boolean {
    if (!this.stretching.has(t.id)) return false;
    this.report(`${t.name} はストレッチの計算中です。終わってからテイクを操作してください。`);
    return true;
  }

  /**
   * 利用者の操作でテイクを動かせるか（#165）。録音中は動かさない——再生の
   * 組み直しは録音が終わるまで見送るので、切り替えても音が変わらず、画面と
   * 聴こえている音が食い違う。録音が載せるテイク（`attachTake`）はここを通らない。
   */
  private takeLocked(t: Track): boolean {
    if (this.rec) {
      this.report("録音中はテイクを切り替え・削除できません。録音を止めてから操作してください。");
      return true;
    }
    return this.takeBusy(t);
  }

  /**
   * 履歴からテイクを動かす前に呼ぶ（#251）。録音中・ストレッチの計算中は、利用者の
   * 操作と同じ理由（`takeLocked`）で動かせない。「今はできない」なので例外にする
   * ——履歴の 1 件は残り、終わってからもう一度戻せる。
   */
  private needTakeFree(t: Track): void {
    if (this.rec) throw new Error("録音中はテイクを元に戻す・やり直すことができません。録音を止めてから操作してください。");
    if (this.stretching.has(t.id)) {
      throw new Error(`${t.name} はストレッチの計算中です。終わってからもう一度試してください。`);
    }
  }

  /** このソースを使う前に、ストレッチを掛ける待ちが入るか（`stretchSource` が実際に計算する条件）。 */
  private awaitsStretch(t: Track, k: Source): boolean {
    return t.stretch !== null && k.buf === k.rawBuf;
  }

  private takeChanged(message: string): void {
    this.refreshTelemetry();
    this.rebuildIfPlaying();
    this.report(message);
    this.touched();
  }

  /**
   * クリップ `c` でテイク `k` を選べるか（#255 の決定 2）。クリップが 1 つのトラックでは
   * テイクを丸ごと差し替えるので、いつでも選べる（今までと同じ動き）。分割したクリップは
   * タイムライン上の範囲を保って中身だけを差し替えるので、`k` がその区間を録っていな
   * ければ選べない。
   */
  private takeFits(t: Track, c: Clip, k: Source): boolean {
    if (t.clips.length <= 1 || c.source === k) return true;
    return retarget(c, usedOrigin(t, c.source), usedOrigin(t, k), k.rawBuf.duration * usedScale(t, k)) !== null;
  }

  /**
   * テイクの操作の対象のクリップ。`clipId` を渡されればそれ、無ければ選択中のクリップ、
   * それも無ければクリップが 1 つだけのトラックのそのクリップ。決まらなければ null。
   */
  private takeClip(t: Track, clipId?: string | null): Clip | null {
    if (clipId) return t.clips.find((c) => c.id === clipId) ?? null;
    const sel = this.selectedClip();
    if (sel?.track === t) return sel.clip;
    return t.clips.length === 1 ? t.clips[0] : null;
  }

  /**
   * 音声ファイルを、トラックの新しいテイクとして足す。足したテイクが使われ、
   * 前のテイクは消さずに残る。音量・パン・FX・バスはトラックのものがそのまま効く。
   * 足せたら true。
   */
  async addTake(id: string, file: File): Promise<boolean> {
    const t = this.find(id);
    if (!t) return false;
    /* 結果の文はデコードの後に出るので、操作した時点で取り消しを終える（#192）。 */
    this.endUndo();
    if (!this.takesAllowed(t)) {
      this.say(`${t.name} はパターンから音を作るトラックなので、テイクを重ねられません。`);
      return false;
    }
    const generation = this.projectGeneration;
    const ctx = this.audio();
    let raw: AudioBuffer;
    let ms: number;
    try {
      const bytes = await file.arrayBuffer();
      const t0 = performance.now();
      raw = await ctx.decodeAudioData(bytes);
      ms = performance.now() - t0;
    } catch {
      this.report(`${file.name} をデコードできませんでした（この形式はブラウザが対応していません）`);
      return false;
    }
    if (generation !== this.projectGeneration || !this.tracks.includes(t)) return false;
    return this.attachTake(t, [makeSource(file.name, file, raw, ms, wholePlace(raw, t.clips[0]?.offset ?? 0))]);
  }

  /**
   * デコード済みの音をテイク（ソース）として載せる。まとめて何テイクでも足せて（サイクル
   * 録音・#166）、そのうち `use` 番目を使う。どれも等倍（`buf === rawBuf`）で
   * 渡すこと。トラックにストレッチが掛かっていれば、使うテイクには載せる前に
   * 同じ設定を掛ける——掛けずに載せると、切り替えた瞬間だけ元の速さ・高さで鳴る。
   * 使わないテイクは等倍のまま置き、次に使うときに掛かる。
   *
   * 使うテイクの置き方（#255）: クリップが 1 つ以下なら、今までどおりそのテイクを丸ごと
   * 使う（前のテイクの置き方は控えておく）。分割したトラックでは、新しいテイクの範囲に
   * かかる今のクリップを切り詰めて、その範囲を新しいテイクのクリップにする（パンチイン。
   * #258 の「区間を選び直すと前のクリップを切り詰めて置き換える」と同じ規則）。
   */
  private async attachTake(t: Track, takes: Source[], use = 0, onAttach?: () => void): Promise<boolean> {
    /* デコードを待つ間にストレッチが走り出していたら載せない。その結果は
       「計算を始めたときに使っていたテイク」のものなので、ここで使うテイクを
       入れ替えると、新しいテイクの上に別のテイクの音が載る。 */
    if (this.takeBusy(t)) return false;
    const chosen = takes[use];
    if (!chosen) return false;
    try {
      if (!(await this.stretchSource(t, chosen))) return false;
    } catch (err) {
      this.report(`${t.name} のテイクを足せませんでした（${err instanceof Error ? err.message : String(err)}）`);
      return false;
    }
    if (!this.tracks.includes(t) || !this.takesAllowed(t)) return false;
    this.decodeTotal += takes.reduce((n, k) => n + k.decodeMs, 0);
    onAttach?.();
    const base = t.sources.length;
    t.sources.push(...takes);
    const place = clampPlace(usedPlace(t, chosen, chosen.home), chosen.buf.duration);
    if (t.clips.length > 1) {
      t.clips = [...carveClips(t.clips, place.offset, endOf(place)), makeClip(chosen, place)];
    } else if (t.clips.length === 1) {
      const c = t.clips[0];
      c.source.home = rawPlace(t, c.source, c);
      c.source = chosen;
      putPlace(c, place);
    } else {
      t.clips = [makeClip(chosen, place)];
    }
    this.takeChanged(
      takes.length > 1
        ? `${t.name} — テイク ${base + 1}〜${base + takes.length} を足しました（使うのはテイク ${base + use + 1}）。`
        : `${t.name} — テイク ${base + 1} を足しました（${lengthOf(place).toFixed(2)}s）。`,
    );
    return true;
  }

  /**
   * 使うテイクを切り替える（#255 の決定 2: クリップ単位）。再生中ならその場で音も切り替わる。
   * `index` は 0 始まり。`clipId` を省くと選択中のクリップ（クリップが 1 つのトラックなら
   * そのクリップ）。範囲外・いま使っているテイク・その区間を録っていないテイクなら何もしない。
   */
  selectTake(id: string, index: number, clipId?: string | null): Promise<boolean> {
    return this.switchTake(id, index, clipId ?? null);
  }

  private async switchTake(id: string, index: number, clipId: string | null): Promise<boolean> {
    const t = this.find(id);
    const take = t?.sources[index];
    if (!t || !take) return false;
    const c = this.takeClip(t, clipId);
    if (!c || c.source === take) return false;
    if (this.takeLocked(t)) return false;
    if (!this.takeFits(t, c, take)) {
      this.report(`${t.name} — テイク ${index + 1} はこのクリップの区間を録っていないので選べません。`);
      return false;
    }
    try {
      if (!(await this.stretchSource(t, take))) return false;
    } catch (err) {
      this.report(`${t.name} のテイクを切り替えられませんでした（${err instanceof Error ? err.message : String(err)}）`);
      return false;
    }
    /* 待っている間にクリップやテイクが消えていたら、切り替える相手が違うのでやめる。 */
    if (!this.tracks.includes(t) || !t.clips.includes(c) || !t.sources.includes(take) || c.source === take) return false;
    const before = clipsState(t);
    if (t.clips.length === 1) {
      /* 丸ごとの差し替え（#162 の動き）。今の置き方を控え、差し替え先の置き方を使う。 */
      c.source.home = rawPlace(t, c.source, c);
      c.source = take;
      putPlace(c, clampPlace(usedPlace(t, take, take.home), take.buf.duration));
    } else {
      const p = retarget(c, usedOrigin(t, c.source), usedOrigin(t, take), take.buf.duration);
      if (!p) return false;
      c.source = take;
      putPlace(c, p);
    }
    /* 戻すのはクリップの並びの控え（`putClips`）。控えたソースは使っていた＝ストレッチが
       掛かっているので、戻すときに待つものは無い（設定が変わる編集は履歴を空にする）。 */
    this.recordClips(t, `テイクの切り替え（${t.name}）`, before, () => `${t.name} — テイク ${t.sources.indexOf(c.source) + 1} / ${t.sources.length} に切り替えました。`);
    this.takeChanged(`${t.name} — テイク ${index + 1} / ${t.sources.length} に切り替えました。`);
    return true;
  }

  /**
   * テイクを消す。最後の1つは消せない（それはトラックの削除）。クリップが 1 つの
   * トラックで使っているテイクを消したら、直前のテイク（先頭なら次）に切り替わる。
   * 分割したクリップが使っているテイクは消せない（#255。どのクリップを何に差し替えるかが
   * 決まらないため。先にクリップを消すか、別のテイクに切り替える）。消したテイクは
   * 履歴の 1 件として取っておき、ログの「元に戻す」か Ctrl+Z / Cmd+Z で戻せる
   * （#188。トラックの削除と同じ仕組み・#159 / #251）。
   */
  removeTake(id: string, index: number): Promise<boolean> {
    return this.dropTakeAt(id, index, null);
  }

  /**
   * `removeTake` の中身。`again` はやり直しのとき、もとの履歴の 1 件——新しく
   * 積まずに、控え（`trash`）だけ消し直したテイクで置き換える。
   */
  private async dropTakeAt(id: string, index: number, again: Edit | null): Promise<boolean> {
    const t = this.find(id);
    if (!t || t.sources.length <= 1) return false;
    if (!Number.isInteger(index) || index < 0 || index >= t.sources.length) return false;
    if (this.takeLocked(t)) return false;
    const take = t.sources[index];
    const users = t.clips.filter((c) => c.source === take);
    if (users.length && t.clips.length > 1) {
      this.report(`${t.name} のテイク ${index + 1} は分割したクリップが使っているので消せません。先にクリップを消すか、別のテイクに切り替えてください。`);
      return false;
    }
    const clip = users[0] ?? null;
    const next = clip ? t.sources[index > 0 ? index - 1 : 1] : null;
    if (clip && next) {
      /* 切り替え先がストレッチ待ちなら、消す前に掛けておく。 */
      try {
        /* 待つものが無いときは await を挟まない（履歴からのやり直しが、呼び出しの中で
           消し終わるように。`step` の `settling`）。 */
        if (this.awaitsStretch(t, next) && !(await this.stretchSource(t, next))) return false;
      } catch (err) {
        this.report(`${t.name} のテイクを消せませんでした（${err instanceof Error ? err.message : String(err)}）`);
        return false;
      }
      /* 待っている間に並びが変わったら、消す相手が違うのでやめる。 */
      if (!this.tracks.includes(t) || t.sources[index] !== take || clip.source !== take || t.clips.length !== 1 || !t.sources.includes(next)) {
        return false;
      }
    }
    const before = clip ? clipsState(t) : null;
    if (clip && next) {
      take.home = rawPlace(t, take, clip);
      clip.source = next;
      putPlace(clip, clampPlace(usedPlace(t, next, next.home), next.buf.duration));
    }
    t.sources.splice(index, 1);
    const label = `${t.name} のテイク ${index + 1}`;
    const edit: Edit = again ?? {
      label: `${label} の削除`,
      says: true,
      undo: () => this.restoreTakes(edit),
      redo: () => {
        const at = edit.trash?.kind === "takes" ? edit.trash.items[0]?.take : undefined;
        const i = at ? t.sources.indexOf(at) : -1;
        if (!this.tracks.includes(t) || t.sources.length <= 1 || i < 0) return false;
        this.needTakeFree(t);
        /* 消し直しは await を挟むことがある。済むまでは控えを空にしておき、その間に
           （または消し直せずに）戻されても、居るテイクを二重に差し込まない。 */
        if (edit.trash?.kind === "takes") edit.trash.items = [];
        /* 切り替え先にストレッチを掛ける待ちが無ければ、この呼び出しの中で消し終わる。 */
        const using = t.clips.length === 1 && t.clips[0].source === at;
        const to = using ? t.sources[i > 0 ? i - 1 : 1] : null;
        const work = this.dropTakeAt(t.id, i, edit);
        if (to && this.awaitsStretch(t, to)) this.settle(work);
        else void work;
        return true;
      },
    };
    this.trashTakes(edit, t, [{ take, index }], before, label, `${label} を削除しました。`);
    if (clip) this.rebuildIfPlaying();
    this.refreshTelemetry();
    this.touched();
    return true;
  }

  /**
   * どのクリップからも指されていないテイクを全部消す（採用テイクが決まったあとの片付け・
   * #258 の読み替え）。鳴っている音は変わらない。まとめて「元に戻す」で戻せる（#188）。
   */
  removeOtherTakes(id: string): boolean {
    const t = this.find(id);
    if (!t || !this.unusedTakes(t).length) return false;
    if (this.takeLocked(t)) return false;
    const edit: Edit = {
      label: "",
      says: true,
      undo: () => this.restoreTakes(edit),
      redo: () => {
        if (!this.tracks.includes(t) || !this.unusedTakes(t).length) return false;
        this.needTakeFree(t);
        this.dropOtherTakes(t, edit);
        return true;
      },
    };
    this.dropOtherTakes(t, edit);
    return true;
  }

  /** どのクリップからも指されていないテイクの番号（小さい順）。 */
  private unusedTakes(t: Track): number[] {
    return unusedSources(t.sources.length, t.clips.map((c) => t.sources.indexOf(c.source)));
  }

  private dropOtherTakes(t: Track, edit: Edit): void {
    const drop = this.unusedTakes(t);
    const items = drop.map((index) => ({ take: t.sources[index], index }));
    t.sources = t.sources.filter((_, i) => !drop.includes(i));
    const label = `${t.name} の使っていないテイク ${items.length} つ`;
    edit.label = `${label} の削除`;
    this.trashTakes(edit, t, items, null, label, `${label} を削除しました。`);
    /* 鳴っているテイクは同じなので、再生は組み直さない（途切れさせない）。 */
    this.refreshTelemetry();
    this.touched();
  }

  /**
   * 消したテイクを履歴の 1 件（`edit`）に控え、削除の通知を出す（`remove()` と
   * 同じ形）。初めての削除なら履歴に積む。やり直しなら `edit` はもう履歴の中に
   * あるので、控えだけ置き換える。
   */
  private trashTakes(
    edit: Edit,
    t: Track,
    items: { take: Source; index: number }[],
    clips: ClipsState | null,
    label: string,
    message: string,
  ): void {
    const again = edit.trash !== undefined;
    edit.trash = {
      kind: "takes",
      track: t,
      items,
      clips,
      stretch: t.stretch ? { ...t.stretch } : null,
      label,
      message,
    };
    if (!again) {
      this.grabbed = null;
      this.history.push(edit);
    }
    this.message = message;
  }

  /**
   * 消したテイクを、元の番号へ戻す（#188）。録った位置と丸ごと使うときの置き方は
   * テイクが持っているのでそのまま。使っていたテイクを消していたなら、クリップの並びを
   * 消す前へ戻して、また使う状態にする。
   *
   * 消してから戻すまでの間に、録音の着地でテイクが足されていることがある（裏の
   * 処理なので取り消しは終わらない・#192）。足されたテイクは消さず、戻したテイクの
   * 後ろに残す——だから丸ごとの写しで巻き戻さず、消したテイクだけを差し込む。
   */
  private restoreTakes(edit: Edit): boolean {
    const s = edit.trash;
    if (s?.kind !== "takes" || !s.items.length) return false;
    const t = s.track;
    if (!this.tracks.includes(t) || !this.takesAllowed(t)) return false;
    /* ストレッチの設定を変えるのはユーザーの操作で、その時点で履歴は空になって
       いる。ここへ違う設定のまま来ることは無いはずだが、もし違えば、古い設定が
       掛かったテイクをそのまま戻さない（等倍に戻し、次に使うときに掛け直す）。 */
    const same = s.stretch?.tempo === t.stretch?.tempo && s.stretch?.semitones === t.stretch?.semitones;
    for (const { take, index } of s.items) {
      if (!same) take.buf = take.rawBuf;
      t.sources.splice(Math.max(0, Math.min(index, t.sources.length)), 0, take);
    }
    /* 計算中のストレッチは、いま使っているテイクへ結果を載せる。その間は使う
       テイクを入れ替えない（並びだけ戻す）。 */
    const reuse = s.clips !== null && same && !this.stretching.has(t.id) && s.clips.every((x) => t.sources.includes(x.source));
    if (reuse && s.clips) {
      this.putClipsNow(t, s.clips);
      this.rebuildIfPlaying();
    }
    this.refreshTelemetry();
    this.message = `${s.label} を元に戻しました。`;
    /* 音に効く変更なので touched() で締める＝自動保存（#80）にも乗る。 */
    this.touched();
    return true;
  }

  /**
   * 選択中のクリップのテイクを前後に送る（キーボード用・#255 でクリップ単位）。`step` は
   * -1 / +1。分割したクリップでは、その区間を録っていないテイクを飛ばす。端では止まる
   * （回り込むと、最後のテイクから不意に最初へ飛ぶ）。
   */
  stepTakeOfSelected(step: -1 | 1): void {
    const t = this.selectedId ? this.find(this.selectedId) : undefined;
    if (!t || t.sources.length <= 1) return;
    const c = this.takeClip(t);
    if (!c) {
      this.report(`${t.name} はクリップが複数あります。テイクを送るクリップを選んでください。`);
      return;
    }
    for (let i = t.sources.indexOf(c.source) + step; i >= 0 && i < t.sources.length; i += step) {
      if (!this.takeFits(t, c, t.sources[i])) continue;
      void this.selectTake(t.id, i, c.id);
      return;
    }
  }

  /**
   * 再生ヘッドの位置で、クリップを 2 つに分ける（#255）。`clipId` を省くと選択中の
   * クリップ。選んでいなければ、トラックのクリップのうち再生ヘッドにかかっているもの。
   * 再生ヘッドがクリップの外・端に近すぎる（最短長より短くなる）なら何もしない。
   *
   * 分けたクリップは同じソースを指すので PCM は増えない。切る位置はサンプルの境目に
   * 丸めるので、分けただけでは音は変わらない（書き出しも一致する）。後半を選ぶ。
   * 履歴に積み、Undo で 1 つに戻る。分けられたら true。
   */
  splitAtPlayhead(id?: string, clipId?: string | null): boolean {
    const t = id ? this.find(id) : this.selectedId ? this.find(this.selectedId) : undefined;
    if (!t) {
      if (!id) this.say("分割するクリップ（かトラック）を選んでください。");
      return false;
    }
    if (!this.takesAllowed(t)) {
      this.say(`${t.name} はパターンから音を作るトラックなので、クリップを分割できません。切るならパターンを編集してください。`);
      return false;
    }
    const at = this.now();
    const sel = this.selectedClip();
    const c =
      (clipId ? t.clips.find((x) => x.id === clipId) : sel?.track === t ? sel.clip : null) ??
      t.clips[clipAt(t.clips, at)] ??
      null;
    if (!c) {
      this.say(`${t.name} — 再生ヘッドの位置にクリップがありません。`);
      return false;
    }
    const halves = splitPlace(c, at, c.source.buf.sampleRate);
    if (!halves) {
      this.say(`${t.name} — 再生ヘッドがクリップの外か、端に近すぎるので分割しません。`);
      return false;
    }
    const before = clipsState(t);
    const right = makeClip(c.source, halves[1]);
    putPlace(c, halves[0]);
    t.clips.splice(t.clips.indexOf(c) + 1, 0, right);
    this.selectedId = t.id;
    this.selectedClipId = right.id;
    this.recordClips(t, `クリップの分割（${t.name}）`, before);
    this.rebuildIfPlaying();
    this.say(`${t.name} を ${at.toFixed(2)}s で分割しました（クリップ ${t.clips.length} つ）。`);
    this.touched();
    return true;
  }

  /**
   * クリップを消す（#255）。最後の 1 つを消しても空のトラックは残す（決定 5。トラックは
   * FX や音量の設定を持っている）。ソース（テイク）は残す。ドラム / 打ち込みのクリップは
   * パターンの音そのものなので、クリップだけは消さずにトラックを消す。履歴に積む。
   */
  removeClip(id: string, clipId: string): void {
    const t = this.find(id);
    const c = t?.clips.find((x) => x.id === clipId);
    if (!t || !c) return;
    if (!this.takesAllowed(t)) {
      this.remove(id);
      return;
    }
    const before = clipsState(t);
    this.stopClip(c);
    t.clips = t.clips.filter((x) => x !== c);
    if (this.selectedClipId === c.id) this.selectedClipId = null;
    this.recordClips(t, `クリップの削除（${t.name}）`, before);
    this.rebuildIfPlaying();
    this.say(
      t.clips.length
        ? `${t.name} のクリップを削除しました（残り ${t.clips.length} つ）。`
        : `${t.name} のクリップを削除しました。トラックは空のまま残っています（トラックごと消すならヘッダを選んで Delete）。`,
    );
    this.touched();
  }

  /**
   * アプリが付ける連番の名前の次の番号（#181）。トラック名と、全テイクの元
   * ファイル名から数える——録り直したテイクの元ファイル名（`録音 2.webm`）も
   * 同じ連番から付けるので、トラック名だけを見ると番号が食い違う。
   */
  private nextNumbered(prefix: string): number {
    /* 消して履歴に残っている（「元に戻す」が効く）トラック（#159）とテイク（#188）も
       数える。戻したときに同じ名前が並ばないように。戻し済み（やり直し側）のものは
       今のトラックと重なるが、同じ名前を 2 回数えても番号は変わらない。 */
    const all = [...this.tracks];
    const names: string[] = [];
    for (const { trash } of this.history.entries()) {
      if (trash?.kind === "track") all.push(trash.track);
      else if (trash) for (const { take } of trash.items) names.push(take.srcName);
    }
    for (const t of all) {
      names.push(t.name);
      for (const k of t.sources) names.push(k.srcName);
    }
    return nextNumber(names, prefix);
  }

  /** 波形描画用。React には流さず、Clip から直に読む。トリム範囲だけ畳む。 */
  peaksFor(id: string, clipId: string, cols: number): Peaks | null {
    const c = this.find(id)?.clips.find((x) => x.id === clipId);
    if (!c) return null;
    if (!c.peaks || c.peaks.cols !== cols) {
      const buf = c.source.buf;
      const data = buf.getChannelData(0);
      const a = Math.floor(c.trimStart * buf.sampleRate);
      const b = Math.min(data.length, Math.ceil(c.trimEnd * buf.sampleRate));
      c.peaks = computePeaks(data.subarray(a, b), cols);
    }
    return c.peaks;
  }

  private refreshTelemetry(): void {
    /* 使っていないテイクの PCM もメモリには乗っている（#162）。同じバッファは 1 回だけ
       数える——分割したクリップ（#255）と複製したトラック（#77）は参照を共有していて、
       実際のメモリは増えていない。 */
    const bufs = new Set<AudioBuffer>();
    for (const t of this.tracks) for (const k of t.sources) bufs.add(k.buf);
    let ram = 0;
    for (const b of bufs) ram += b.length * b.numberOfChannels * 4;
    this.telemetry = {
      ...this.telemetry,
      decoded: this.decodeTotal ? `${this.decodeTotal.toFixed(0)} ms` : "—",
      ram: this.tracks.length ? `${(ram / 1048576).toFixed(1)} MB` : "—",
    };
  }

  /* ── プロジェクトの保存・復元（#18） ───────────────────────────────── */

  /**
   * 保存・復元の口（App 側）がログ欄に書くための公開版。Engine 自身は
   * ストレージに触らないので、進捗と結果の表示だけここを通る。
   */
  notify(m: string, from: "user" | "background" = "user"): void {
    /* 区別は say() / report() と同じ（#192）。自動保存の失敗のように、ユーザーの
       操作で出たのではない文は "background" で渡す。 */
    if (from === "background") this.report(m);
    else this.say(m);
  }

  /** シリアライズ可能な現在状態。メタの構築は audio/project.ts に置く。 */
  exportProject(): { meta: ProjectMeta; blobs: Blob[] } | null {
    if (!this.tracks.length) return null;
    return {
      meta: projectMetaOf(this.tracks, this.masterVol, this.pxPerSec, this.busVol, this.busNames, this.loop, this.tempo, this.timeDisplay, this.timeSig, (t) => t.patternTempo && this.neededTempo(t)),
      blobs: projectBlobsOf(this.tracks),
    };
  }

  /* ── プロジェクトファイル（#81） ───────────────────────────────────── */

  /**
   * プロジェクトを1ファイル（無圧縮 ZIP・.prism）に書き出す。端末内の保存と
   * 同じ直列化をブラウザの外へ持ち出す形で、保存経路は WAV / webm / MP3 と同じ
   * deliverBlob。サーバーには何も送らない。
   */
  async exportProjectFile(): Promise<void> {
    if (this.projectBusy) return;
    const p = this.exportProject();
    if (!p) return;
    this.projectBusy = true;
    this.say("プロジェクトをまとめています …");
    try {
      const blob = await packProject(p.meta, p.blobs);
      const size = (blob.size / 1048576).toFixed(1);
      const ok = await deliverBlob(blob, PROJECT_FILE_NAME);
      this.report(
        ok
          ? `プロジェクトを書き出しました: ${PROJECT_FILE_NAME}（トラック ${p.meta.tracks.length} 本 / ${size}MB / 無圧縮 ZIP。中身は project.json と音声の元ファイル）。`
          : `プロジェクトはまとめました（${size}MB）。ただしこのビューではファイル保存が使えません。`,
      );
    } catch (err) {
      this.report(`プロジェクトの書き出しに失敗しました: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.projectBusy = false;
      this.emit();
    }
  }

  /**
   * .prism を読み込む。今のトラックは**置き換える**ので、消えることを先に伝えて
   * 確認する（読み込んだ時点で自動保存（#80）が上書きに走るため、確認なしだと
   * 端末内の保存データまで巻き込む）。
   */
  private async ingestProjectFile(f: File): Promise<void> {
    const r = unpackProject(new Uint8Array(await f.arrayBuffer()));
    if ("error" in r) {
      this.report(`${f.name}: ${r.error}`);
      return;
    }
    if (
      this.tracks.length &&
      !window.confirm(
        `${f.name} を開くと、今のトラック ${this.tracks.length} 本は置き換わります（端末内の保存データも上書きされます）。続けますか？`,
      )
    ) {
      this.report(`${f.name} の読み込みをやめました。今のトラックはそのままです。`);
      return;
    }
    try {
      await this.importProject(r.meta, r.blobs);
    } catch (err) {
      this.report(`${f.name} を開けませんでした: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    this.report(
      `${f.name} を開きました（トラック ${r.meta.tracks.length} 本 / 保存日時 ${new Date(r.meta.savedAt).toLocaleString()}）。`,
    );
  }

  /**
   * まっさらに戻す（#96）。トラックを全部消し、マスター・バス・ズーム・区間も
   * 初期値へ。消した本数を返す。端末内の保存データはここでは触らない——
   * 自動保存（#80）は 0 本のときは書かないので、呼び出し側（App）が意図を
   * 確認したうえで消す。
   */
  newProject(): number {
    this.resetRecordingForProject();
    const n = this.tracks.length;
    this.halt(true);
    this.seekAt = 0;
    this.loop = null;
    this.loopWanted = null;
    while (this.tracks.length) this.detach(this.tracks[0]);
    /* 前のプロジェクトのトラックを新しいプロジェクトへ戻せてしまわないように（#159）。
       履歴は丸ごと前のプロジェクトのものなので空にする（#251）。 */
    this.history.clear();
    this.grabbed = null;
    this.nextHue = 0;
    for (const b of BUS_IDS) {
      this.busVol[b] = 1;
      if (this.busGain) this.busGain[b].gain.value = 1;
    }
    /* 前のプロジェクトで付けた名前は、新しい曲の中身とは関係がない（#209）。 */
    this.busNames = defaultBusNames();
    this.projectGen++;
    this.masterVol = DEFAULT_MASTER_VOL;
    if (this.master) this.master.gain.value = this.masterVol;
    this.pxPerSec = DEFAULT_PX_PER_SEC;
    this.tempo = singleTempo(DEFAULT_BPM);
    this.timeSig = { ...DEFAULT_TIME_SIG };
    this.timeDisplay = DEFAULT_TIME_DISPLAY;
    this.balance();
    this.refreshTelemetry();
    this.touched();
    return n;
  }

  /**
   * 保存データからプロジェクトを組み直す。今のトラックは置き換える。
   * 音声は元ファイルのバイト列から通常のデコード経路を通す（＝デコード時間の
   * テレメトリも再計測される）。数値は今の実装の範囲にクランプして読む。
   */
  async importProject(meta: ProjectMeta, blobs: Blob[]): Promise<void> {
    const ctx = this.audio();
    /* resume は**待たない**。起動時の自動復元（#80）はユーザー操作の前に走るので、
       ここで待つと許可が下りるまで進まず、復元そのものが止まる。デコードは
       suspended のままでもできるし、再生時は play() が resume する。 */
    if (ctx.state === "suspended") void ctx.resume();
    // デコードやストレッチの待機中は、画面と自動保存が現在の完全なプロジェクトを参照する。
    const prepared = [];
    const ranges = takeBlobRanges(meta);
    /* テンポ導入前の保存には無い。その場合は 120（#210）。テンポトラック（#216）は
       点が 2 つ以上のときだけ書いてある。無ければ `bpm` だけの 1 点。 */
    const restoredTempo = normalizeTempoMap(meta.tempoMap, normalizeBpm(meta.bpm));
    /* 拍子を選べるようになる前の保存には無い。その場合は 4/4（#219）。 */
    const restoredSig = normalizeTimeSig(meta.timeSig);
    const restoredPerBar = stepsPerBarOf(restoredSig);
    /* 生成トラック（MIDI / ドラム / 打ち込み）は元バイト列が音声ではないので、
       decodeAudioData ではなくそれぞれのレンダー経路を通す（#46）。 */
    const decode = async (
      srcName: string,
      blob: Blob,
      midiChannel: number | undefined,
      /** ドラム / 打ち込みを置く位置（#216）。置かれた位置のテンポで鳴らす。 */
      place?: { offset: number; trimStart: number; stretch: StretchParams | null },
    ) => {
      this.report(`復元中: ${srcName} …`);
      const bytes = await blob.arrayBuffer();
      const t0 = performance.now();
      const savedDrums = isDrumsFile({ name: srcName }) ? decodeDrumPattern(new TextDecoder().decode(bytes)) : null;
      const savedRoll = isRollFile({ name: srcName }) ? decodeRoll(new TextDecoder().decode(bytes)) : null;
      /* パターンの格子は、保存された拍子の形にそろえて読む（#219）。ふつうは既に
         そろっていて何も変わらない。拍子を変えた直後、組み直しが載る前に保存された
         ものだけが食い違っていて、ここで組み直す（打点・ノートの位置は変わらない）。 */
      const saved = savedDrums ?? savedRoll;
      if (saved) this.warnIfCut(saved, restoredPerBar);
      const drums = savedDrums && reshapeDrums(savedDrums, restoredPerBar);
      const roll = savedRoll && reshapeRoll(savedRoll, restoredPerBar);
      /* 組み直しで長さが変わったら、保存されたトリムは前の長さのもの。前の長さ（等倍の秒）を
         控えて、載せるときに持ち越す（下の `keepTrimOnResize`）。 */
      const savedSteps = savedDrums ? patternSteps(savedDrums) : savedRoll ? rollSteps(savedRoll) : 0;
      const nowSteps = drums ? patternSteps(drums) : roll ? rollSteps(roll) : 0;
      /* パターンは保存されたプロジェクトのテンポで、置かれた位置から鳴らす（#214 / #216）。
         `this.tempo` はこの時点ではまだ前のプロジェクトの値なので使わない。保存された
         トリムは、保存した時点の位置で作り直した後の秒（`settledTrim`）なので、同じ時計に
         なるよう頭の位置を解く（`patternAnchor`）。 */
      const ratio = place?.stretch ? timeRatio(place.stretch) : 1;
      const lt = drums || roll
        ? localTempo(
            restoredTempo,
            patternAnchor(restoredTempo, Math.max(0, place?.offset ?? 0), Math.max(0, place?.trimStart ?? 0) / ratio, null),
            nowSteps,
          )
        : null;
      const resizedFrom = savedSteps !== nowSteps && lt ? localSec(lt, savedSteps) : null;
      const midirec = isMidiRecFile({ name: srcName }) ? decodeMidiRec(new TextDecoder().decode(bytes)) : null;
      const buf = await (drums && lt
        ? renderDrums(drums, lt, ctx.sampleRate).then((r) => r.buf)
        : roll && lt
          ? renderMidi(toMidiSong(roll, lt), ctx.sampleRate).then((r) => r.buf)
          : midirec
            ? renderMidi(midirec, ctx.sampleRate).then((r) => r.buf)
            : isMidiFile({ name: srcName })
              ? this.renderMidiChannel(ctx, bytes, midiChannel)
              : ctx.decodeAudioData(bytes));
      /* パターンは読んだ値から書き直して持つ。古い保存の `bpm`（#214）を、
         次の保存や書き出しへそのまま持ち越さないため。 */
      const kept = drums
        ? new Blob([encodeDrumPattern(drums)], { type: "application/json" })
        : roll
          ? new Blob([encodeRoll(roll)], { type: "application/json" })
          : blob;
      return { blob: kept, buf, ms: performance.now() - t0, drums, roll, resizedFrom, lt };
    };
    for (let i = 0; i < meta.tracks.length; i++) {
      const m = meta.tracks[i];
      const mine = blobs.slice(ranges[i].start, ranges[i].start + ranges[i].count);
      if (mine.length !== m.sources.length || mine.some((b) => !(b instanceof Blob))) {
        throw new Error(`${m.name} の音声が足りません`);
      }
      /* パターンが音の正本のトラック（ドラム / 打ち込み）はソース 1 つ・クリップ 1 つ
         （`takesAllowed`）。手で書き換えた保存に余分があっても、載せずに捨てる。 */
      const pattern = isDrumsFile({ name: m.sources[0].srcName }) || isRollFile({ name: m.sources[0].srcName });
      const sourceMetas = pattern ? m.sources.slice(0, 1) : m.sources;
      const clipMetas = pattern
        ? [m.clips.find((c) => c.source === 0) ?? { source: 0, ...m.sources[0].home }]
        : m.clips;
      const stretch = normalizeStretch(m.stretch);
      const used = new Set(clipMetas.map((c) => c.source));
      /* ingest と同じく1つずつ。並列に読むと PCM が一度にメモリへ乗る。
         テイクは全部ここでデコードする（#163）。使うときまで遅らせると、
         切り替えのたびにデコード待ちが入り、失敗もそこで初めて分かる。
         ストレッチはクリップが使っているソースにだけ掛け、使っていないソースは等倍の
         まま置く（次に使うときに掛かる・`stretchSource`）。 */
      const decoded = [];
      for (let j = 0; j < sourceMetas.length; j++) {
        /* ドラム / 打ち込みは置かれた位置のテンポで鳴らす（#216）。クリップは 1 つ。 */
        const at = pattern ? clipMetas[0] : undefined;
        // oxlint-disable-next-line no-await-in-loop
        const d = await decode(
          sourceMetas[j].srcName,
          mine[j],
          m.midiChannel,
          at && { offset: at.offset, trimStart: at.trimStart, stretch: isIdentity(stretch) ? null : stretch },
        );
        // oxlint-disable-next-line no-await-in-loop
        const stretched = used.has(j) && !isIdentity(stretch) ? (await stretchInWorker(ctx, d.buf, stretch)).buf : null;
        decoded.push({ ...d, stretched });
      }
      prepared.push({ m, decoded, sourceMetas, clipMetas, stretch });
    }

    this.resetRecordingForProject();
    this.halt(true);
    this.seekAt = 0;
    this.loop = null;
    this.loopWanted = null;
    while (this.tracks.length) this.detach(this.tracks[0]);
    /* 読み込んだプロジェクトへ、前のプロジェクトのトラックを戻せないように（#159）。
       履歴は丸ごと前のプロジェクトのものなので空にする（#251）。 */
    this.history.clear();
    this.grabbed = null;
    for (const { m, decoded, sourceMetas, clipMetas, stretch } of prepared) {
      this.decodeTotal += decoded.reduce((n, d) => n + d.ms, 0);
      const first = decoded[0];
      const t = this.push(m.name, sourceMetas[0].srcName, first.blob, first.buf, first.ms);
      if (typeof m.id === "string" && /^t[a-z0-9]+$/.test(m.id) && !this.find(m.id)) t.id = m.id;
      t.midiChannel = m.midiChannel ?? null;
      t.drums = first.drums;
      t.roll = first.roll;
      t.patternTempo = first.drums || first.roll ? first.lt : null;
      t.stretch = isIdentity(stretch) ? null : stretch;
      t.sources = sourceMetas.map((k, j) => {
        const d = decoded[j];
        const src = makeSource(k.srcName, d.blob, d.buf, d.ms, wholePlace(d.buf));
        /* ストレッチはトリムより先にかける（#25）。クリップのトリム・フェードは
           ストレッチ後の秒数なので、順序を逆にすると二重に伸縮する。 */
        if (d.stretched) src.buf = d.stretched;
        /* 録った位置と丸ごと使うときの置き方は等倍の秒。v3 までの保存から移した、使って
           いたテイク（`used`）だけはストレッチ後の秒なので、長さの比で等倍へ直す。 */
        const back = k.used && d.stretched ? d.buf.duration / d.stretched.duration : 1;
        src.origin = { offset: k.origin.offset, trimStart: clamp(k.origin.trimStart * back, 0, d.buf.duration) };
        src.home = clampPlace(
          { offset: k.home.offset, trimStart: k.home.trimStart * back, trimEnd: k.home.trimEnd * back, fadeIn: k.home.fadeIn * back, fadeOut: k.home.fadeOut * back },
          d.buf.duration,
        );
        return src;
      });
      t.clips = clipMetas.map((c) => {
        const src = t.sources[c.source];
        const place = clampPlace(c, src.buf.duration);
        /* 拍子を変えた直後、格子の組み直しが載る前に保存されたプロジェクト（#219）。保存された
           トリムは組み直す前の長さのものなので、拍子を変えたときと同じ持ち越し方をする
           （右端まで使っていたクリップは、伸びた格子の右端まで）。保存の秒数はストレッチ後。 */
        const resizedFrom = decoded[c.source].resizedFrom;
        if (resizedFrom !== null) {
          const from = resizedFrom * (t.stretch ? timeRatio(t.stretch) : 1);
          Object.assign(place, keepTrimOnResize({ trimStart: place.trimStart, trimEnd: Math.min(c.trimEnd, from), fadeIn: place.fadeIn, fadeOut: place.fadeOut }, from, src.buf.duration));
        }
        return makeClip(src, place);
      });
      t.vol = clamp(m.vol, 0, 1.4);
      t.panv = clamp(m.panv, -1, 1);
      t.pan.pan.value = t.panv;
      t.mute = m.mute;
      t.solo = m.solo;
      this.applyFx(t, m.fx);
      t.color = m.color;
      t.bus = m.bus ?? null;
      this.routeTrack(t);
    }
    this.nextHue = this.tracks.length;
    for (const b of BUS_IDS) {
      /* バス導入前の保存には busVol が無い。その場合は素通し（1.0）。 */
      this.busVol[b] = clamp(meta.busVol?.[b] ?? 1, 0, 1.4);
      if (this.busGain) this.busGain[b].gain.value = this.busVol[b];
      /* 改名（#209）より前の保存には busNames が無い。その場合は既定名。 */
      this.busNames[b] = normalizeBusName(meta.busNames?.[b] ?? "", b);
    }
    this.projectGen++;
    this.masterVol = clamp(meta.masterVol, 0, 1.4);
    if (this.master) this.master.gain.value = this.masterVol;
    this.pxPerSec = clamp(meta.pxPerSec, 8, 400);
    this.tempo = restoredTempo;
    this.timeSig = restoredSig;
    /* 小節表示の導入前の保存には無い。その場合は時間表示（#211）。 */
    this.timeDisplay = meta.timeDisplay ?? DEFAULT_TIME_DISPLAY;
    /* 区間は復元したトラックの全長に合わせて読み直す（#88）。 */
    this.loop = clampLoop(meta.loop ?? null, this.total());
    this.balance();
    this.refreshTelemetry();
    this.touched();
  }

  /* ── ドラム（#54） ─────────────────────────────────────────────────── */

  /**
   * パターンから AudioBuffer を作ってトラックに載せ替える。追加も編集も
   * ここを通る。元ファイルが無い生成トラックなので、`srcBytes` にはパターンの
   * JSON を入れておく——保存（#18）はトラック1本につき Blob 1つを前提に
   * していて、これが音の正本になる。
   */
  private async renderDrumsInto(t: Track, pattern: DrumPattern, edited: boolean): Promise<void> {
    /* テンポ（と置かれた位置）はレンダーを始める時点の値を 1 回だけ読む。待っている間に
       また変わったら、`setTempoMap` などが積んだ次の番がその時計で作り直す（#214 / #216）。 */
    const need = this.neededTempo(t, patternSteps(pattern), edited);
    /* 拍子の変更で格子が組み直されていれば（`fitDrums`）、別のオブジェクトになっている。 */
    if (!edited && t.patternTempo && sameLocalTempo(t.patternTempo, need) && pattern === t.drums) return;
    /* 格子の長さが変わるか（拍子の変更で小節が増えた）。トリムの扱いが変わる。 */
    const resized = !edited && t.drums !== null && patternSteps(t.drums) !== patternSteps(pattern);
    const ctx = this.audio();
    if (ctx.state === "suspended") await ctx.resume();
    const { buf: raw, ms, hits } = await renderDrums(pattern, need, ctx.sampleRate);
    if (!this.tracks.includes(t)) return;
    const buf = t.stretch ? (await stretchInWorker(ctx, raw, t.stretch)).buf : raw;
    if (!this.tracks.includes(t)) return;

    const bytes = new Blob([encodeDrumPattern(pattern)], { type: "application/json" });
    t.drums = pattern;
    t.sources[0].srcBytes = bytes;
    this.putPatternAudio(t, raw, buf, need, edited, resized);
    this.report(
      `${t.name} — ${localTempoLabel(need)} / ${pattern.bars}小節 / ${hits}発 / ${buf.duration.toFixed(2)}s（レンダー ${ms.toFixed(0)}ms）`,
    );
    this.rebuildAfterPattern(edited);
    this.touched();
  }

  /** ドラムトラックを1本足して格子を開く。プリセットから始める（#54）。 */
  async addDrums(): Promise<void> {
    /* 追加の文はレンダーの後に出るので、押した時点で取り消しを終える（#192）。 */
    this.endUndo();
    const ctx = this.audio();
    if (ctx.state === "suspended") await ctx.resume();
    /* 今の拍子の格子で、その拍子のプリセットから始める。プリセットの無い拍子は空（#219）。 */
    const pattern = starterPattern(this.timeSig, 2);
    /* プロジェクトのテンポで、置く位置（0 秒）から作る（#214 / #216）。 */
    const need = localTempo(this.tempo, 0, patternSteps(pattern));
    const { buf, ms } = await renderDrums(pattern, need, ctx.sampleRate);
    const name = `ドラム ${this.nextNumbered("ドラム")}`;
    const t = this.push(
      name,
      `${name}.drums.json`,
      new Blob([encodeDrumPattern(pattern)], { type: "application/json" }),
      buf,
      ms,
    );
    t.drums = pattern;
    t.patternTempo = need;
    /* レンダーを待っている間にテンポが変わっていたら、そのテンポで作り直す。 */
    this.retimePatterns();
    this.drumsId = t.id;
    /* 格子が向いている先と選択を揃える（#76）。 */
    this.selectedId = t.id;
    this.refreshTelemetry();
    this.rebuildIfPlaying();
    this.report(`${name} を追加しました（${localTempoLabel(need)} / ${pattern.bars}小節）。`);
    this.touched();
  }

  toggleDrumPanel(id: string): void {
    this.drumsId = this.drumsId === id ? null : id;
    /* 開いた格子と選択を食い違わせない（#76）。閉じるときは選択に触らない。 */
    if (this.drumsId) this.selectedId = id;
    this.emit();
  }

  /** 格子のマス目。押した瞬間に鳴りが変わるよう、その場で作り直す。 */
  toggleDrumStep(id: string, voice: DrumVoice, step: number): void {
    const t = this.find(id);
    if (!t?.drums) return;
    /* 押した列が何を指していたかは、画面に出ていた格子の形で決まる。拍子の組み直しを
       待っている間は前の形（1 小節の繰り返し）が出ているので、その形を控えておく（#219）。 */
    const seen = shapeOf(t.drums);
    this.editDrums(id, pattern => toggleStepSeen(pattern, voice, step, seen));
  }

  setDrumBars(id: string, bars: number): void {
    this.editDrums(id, pattern => setPatternBars(pattern, bars));
  }

  /**
   * プリセットで格子を置き換える。小節数は今の値を引き継ぐ。プリセットは拍子ごとに
   * 違う（#219）ので、拍子は順番が来た時点のものを読む——押した後で拍子が変わって
   * いたら、変わった後の拍子の同じ名前のプリセットになる（無ければ何もしない）。
   */
  applyDrumPreset(id: string, preset: PresetId): void {
    this.editDrums(id, pattern => applyPreset(pattern, preset, this.timeSig));
  }

  private editDrums(id: string, update: (pattern: DrumPattern) => DrumPattern): void {
    const t = this.find(id);
    if (!t?.drums) return;
    /* レンダー完了の文（renderDrumsInto）は report() なので、格子を押した時点で
       取り消しを終える。先に始めた別トラックのレンダーの完了では終えない（#192）。 */
    this.endUndo();
    this.schedulePatternChanges(t, this.pendingDrumChanges, () => t.drums, this.fitDrums, update, (p, edited) => this.renderDrumsInto(t, p, edited));
  }

  /**
   * `onTurn` は順番が来たら、トラックが消えていても必ず呼ぶ。まとめ待ちの
   * 変更（`schedulePatternChanges`）の片付けはここで行う——`edit()` の中だけで
   * 片付けると、消している間に順番が来た分が残り、「元に戻す」（#159）で同じ
   * Track が戻ったあとの編集がそこへ足されるだけでレンダーされなくなる。
   */
  private queuePatternEdit(t: Track, edit: () => Promise<void>, onTurn?: () => void): Promise<void> {
    const previous = this.patternEdits.get(t) ?? Promise.resolve();
    const next = previous.then(async () => {
      onTurn?.();
      if (this.tracks.includes(t)) await edit();
      this.patternFailed.delete(t);
    }).catch((err: unknown) => {
      this.patternFailed.add(t);
      if (this.tracks.includes(t)) this.report(`${t.name} の編集に失敗しました（${err instanceof Error ? err.message : String(err)}）`);
    }).finally(() => {
      if (this.patternEdits.get(t) === next) this.patternEdits.delete(t);
    });
    this.patternEdits.set(t, next);
    return next;
  }

  private schedulePatternChanges<P>(
    t: Track, batches: WeakMap<Track, Array<(p: P) => P>>, current: () => P | null,
    /** 格子を今の拍子の形にそろえる（#219）。そろっていれば同じオブジェクトを返す。 */
    fit: (p: P) => P,
    update: (p: P) => P, render: (p: P, edited: boolean) => Promise<void>,
  ): void {
    const pending = batches.get(t);
    if (pending) {
      pending.push(update);
      return;
    }
    // スライダー操作や連打は次のレンダー1回にまとめる。
    const changes = [update];
    batches.set(t, changes);
    void this.queuePatternEdit(
      t,
      async () => {
        const base = current();
        if (base === null) return;
        /* テンポや拍子の変更（`retime`）しか積まれていなければ、ユーザーは中身を変えていない。 */
        const edited = changes.some(change => change !== this.retime);
        /* 先に今の拍子の形へそろえてから、積んである編集を順に当てる（#219）。拍子の
           変更の前後に積まれた編集が、どれも同じ形の格子を受け取る。打点・ノートは
           頭からのステップ番号で持っているので、形をそろえても指す位置は変わらない。 */
        await render(changes.reduce<P>((p, change) => change(p), fit(base)), edited);
      },
      () => {
        if (batches.get(t) === changes) batches.delete(t);
      },
    );
  }

  private readonly fitDrums = (p: DrumPattern): DrumPattern => {
    this.warnIfCut(p);
    return reshapeDrums(p, stepsPerBarOf(this.timeSig));
  };
  private readonly fitRoll = (p: RollPattern): RollPattern => {
    this.warnIfCut(p);
    return reshapeRoll(p, stepsPerBarOf(this.timeSig));
  };

  /**
   * パターンが持てる長さの上限（`PATTERN_STEPS_MAX`）に掛かって尻が切れるときに伝える。
   * 黙って切らない。組み直しは順番を待った後に走るので `report()`。
   */
  private warnIfCut(p: { span: number; stepsPerBar: number }, per = stepsPerBarOf(this.timeSig)): void {
    if (!reshapeCuts(p, per)) return;
    this.report(`パターンが長すぎるため、${PATTERN_STEPS_MAX} ステップ（16 分音符）より先は切りました。`);
  }

  /**
   * そのトラック（ドラム / 打ち込み）を今作り直すなら使う時計（#216）。テンポトラックを
   * パターンの頭から見た形（`LocalTempo`）で、変わり目をまたがなければテンポ 1 つ。
   * パターンの頭は、クリップの左端の位置からトリムで詰めた分を引いた所（`patternAnchor`）。
   * 詰めた分は今の音を作った時計で数えるので、作り直しが載るまでの間も同じ位置を指す。
   *
   * `steps` は作り直すパターンの長さ（省くと今の格子を今の拍子にそろえた長さ）。格子を
   * 編集した後の作り直し（`edited`）はトリムを外して全体を使うので、頭はクリップの左端。
   * ドラム / 打ち込み以外は null。
   */
  private neededTempo(t: Track, steps?: number, edited = false): LocalTempo {
    const per = stepsPerBarOf(this.timeSig);
    const n = steps ?? (t.drums ? reshapedSteps(t.drums, per) : t.roll ? reshapedRollSteps(t.roll, per) : 0);
    /* テンポが 1 つの曲は、どこに置いても同じ時計（今までどおり）。 */
    if (isSingle(this.tempo)) return [{ step: 0, bpm: this.tempo[0].bpm }];
    const ratio = t.stretch ? timeRatio(t.stretch) : 1;
    /* ドラム / 打ち込みのクリップはいつも 1 つ（#255）。 */
    const c = t.clips[0];
    const trimSec = edited || !c ? 0 : c.trimStart / ratio;
    return localTempo(this.tempo, patternAnchor(this.tempo, c?.offset ?? 0, trimSec, t.patternTempo), n);
  }

  /**
   * そのトラックの音と格子が、今のテンポ（と置かれた位置）と拍子のものか。ドラム /
   * 打ち込み以外は常に true。
   */
  private patternFresh(t: Track): boolean {
    if (t.patternTempo === null) return true;
    return sameLocalTempo(t.patternTempo, this.neededTempo(t)) && (t.drums ?? t.roll)?.stepsPerBar === stepsPerBarOf(this.timeSig);
  }

  private putPatternAudio(
    t: Track, raw: AudioBuffer, buf: AudioBuffer, tempo: LocalTempo, edited: boolean,
    /** 拍子の変更で格子の長さ（ステップ数）が変わった。中身は同じで、尻に無音が足されただけ。 */
    resized: boolean,
  ): void {
    /* ドラム / 打ち込みはソース 1 つ・クリップ 1 つ（分割の対象外・#255）。 */
    const source = t.sources[0];
    const c = t.clips[0];
    const before = {
      trimStart: c.trimStart, trimEnd: c.trimEnd, fadeIn: c.fadeIn, fadeOut: c.fadeOut,
      duration: source.buf.duration, tempo: t.patternTempo ?? tempo,
    };
    source.rawBuf = raw;
    t.patternTempo = tempo;
    const was = constantBpm(before.tempo);
    const bpm = constantBpm(tempo);
    if (was === null || bpm === null) {
      /* テンポの変わり目をまたぐ（またいでいた）パターン（#216）。尺の比を一律に掛けると
         変わり目の前後で切る場所がずれるので、切ってある場所をステップで保つ。 */
      this.putStretched(t, new Map([[source, buf]]), t.stretch, false);
      if (!edited) {
        const ratio = t.stretch ? timeRatio(t.stretch) : 1;
        Object.assign(c, retimeTrim(before, before.tempo, tempo, ratio, before.duration, buf.duration));
      }
    } else {
      /* テンポだけが変わったときは、トリムとフェードを尺の比率で保つ（#214）。
         中身は同じなので、切ってあった場所は新しいテンポでも同じ拍に当たる。 */
      this.putStretched(t, new Map([[source, buf]]), t.stretch, !edited && !resized);
      /* 拍子の変更で長さが変わったときは、尺の比率では保てない（伸びたのは尻の無音で、
         打点の秒は変わっていない）。秒のまま保ち、テンポも同時に変わっていればその
         比率だけ掛ける（#219）。 */
      if (resized) Object.assign(c, keepTrimOnResize(before, before.duration, buf.duration, was / bpm));
    }
    /* 丸ごと使うときの置き方も新しい尺へ（保存に載る。等倍の秒）。 */
    source.origin = { offset: c.offset, trimStart: 0 };
    source.home = wholePlace(raw, c.offset);
    if (!edited) return;
    // パターンの編集後は新しい尺全体を使う。
    putPlace(c, wholePlace(buf, c.offset));
  }

  /**
   * 今のテンポと違うテンポで作られたドラム / 打ち込みを、全部レンダーし直す（#214）。
   *
   * 格子の編集と同じ列に積むので、トラックごとに順番が守られ、矢印キーの押しっぱなし
   * のような連続した変更は「待っている 1 回」にまとまる。レンダーは始める時点の
   * テンポを読むので、古いテンポの結果が新しい結果の後に載ることはない。
   * 積んだ本数を返す。
   */
  private retimePatterns(): number {
    let n = 0;
    /* 成功しても失敗しても、番が終わったら再生の組み直しを見る（`rebuildAfterRetime`）。 */
    const settle = (t: Track, render: Promise<void>) => render.finally(() => this.rebuildAfterRetime(t));
    for (const t of this.tracks) {
      if (t.patternTempo === null) continue;
      /* 今の音がこのテンポで作られていても、レンダーが走っている・待っている間は
         積む。120 → 60 のレンダー中に 120 へ戻すと、`patternBpm` はまだ 120 なので
         「合っている」ように見えるが、その後で 60 の結果が載ってしまう。次の番で
         本当に合っていれば、レンダーは何もせずに終わる（`renderDrumsInto` の頭）。 */
      if (this.patternFresh(t) && !this.patternEdits.has(t)) continue;
      if (t.drums) {
        this.schedulePatternChanges(t, this.pendingDrumChanges, () => t.drums, this.fitDrums, this.retime<DrumPattern>, (p, edited) => settle(t, this.renderDrumsInto(t, p, edited)));
        n++;
      } else if (t.roll) {
        this.schedulePatternChanges(t, this.pendingRollChanges, () => t.roll, this.fitRoll, this.retime<RollPattern>, (p, edited) => settle(t, this.renderRollInto(t, p, edited)));
        n++;
      }
    }
    return n;
  }

  /**
   * パターンの音を載せ替えたあとの、再生の組み直し。格子の編集はその場で組み直す。
   * テンポだけの作り直し（#214）は全トラックぶんが続けて載るので、1 本ごとに
   * 組み直すと本数ぶん再生が止まり直す。印だけ付けて `rebuildAfterRetime` に任せる。
   */
  private rebuildAfterPattern(edited: boolean): void {
    if (edited) this.rebuildIfPlaying();
    else this.retimeRebuild = true;
  }

  /**
   * テンポの作り直しが 1 本終わるたびに呼ぶ。まだ古いテンポの音のまま順番を待って
   * いるトラックが他にあれば見送り、最後の 1 本で 1 回だけ組み直す。
   *
   * 数を数えずに今の状態だけを見る: 待っているトラックが消された・失敗した・
   * 途中でまたテンポが変わった、のどれでも数え間違いが起きない。消されたトラックは
   * `tracks` に居ないので待ちに数えず、失敗した番もここを通る（`finally`）。
   */
  private rebuildAfterRetime(done: Track): void {
    if (!this.retimeRebuild) return;
    const waiting = this.tracks.some(
      t => t !== done && !this.patternFresh(t) && this.patternEdits.has(t),
    );
    if (waiting) return;
    this.retimeRebuild = false;
    this.rebuildIfPlaying();
  }

  /* ── ピアノロール（#55） ───────────────────────────────────────────── */

  private editRoll(id: string, update: (roll: RollPattern) => RollPattern): void {
    const t = this.find(id);
    if (!t?.roll) return;
    /* editDrums と同じ（#192）。 */
    this.endUndo();
    this.schedulePatternChanges(t, this.pendingRollChanges, () => t.roll, this.fitRoll, update, (p, edited) => this.renderRollInto(t, p, edited));
  }

  /**
   * ノート列から AudioBuffer を作ってトラックに載せ替える。
   * 鳴らすのは読み込んだ MIDI と同じ内蔵シンセ（`toMidiSong` で開くだけ）なので、
   * レンダー側は1行も変えずに済む。
   */
  private async renderRollInto(t: Track, roll: RollPattern, edited: boolean): Promise<void> {
    /* renderDrumsInto と同じ（#214 / #216）。 */
    const need = this.neededTempo(t, rollSteps(roll), edited);
    if (!edited && t.patternTempo && sameLocalTempo(t.patternTempo, need) && roll === t.roll) return;
    const resized = !edited && t.roll !== null && rollSteps(t.roll) !== rollSteps(roll);
    const ctx = this.audio();
    if (ctx.state === "suspended") await ctx.resume();
    const r = await renderMidi(toMidiSong(roll, need), ctx.sampleRate);
    if (!this.tracks.includes(t)) return;
    const buf = t.stretch ? (await stretchInWorker(ctx, r.buf, t.stretch)).buf : r.buf;
    if (!this.tracks.includes(t) || !t.roll) return;

    // 表示オクターブは計算中も切り替えられる。
    const currentRoll = { ...roll, octave: t.roll.octave };
    const bytes = new Blob([encodeRoll(currentRoll)], { type: "application/json" });
    t.roll = currentRoll;
    t.sources[0].srcBytes = bytes;
    this.putPatternAudio(t, r.buf, buf, need, edited, resized);
    this.report(
      `${t.name} — ${localTempoLabel(need)} / ${roll.bars}小節 / ${roll.notes.length}音 / ${buf.duration.toFixed(2)}s（レンダー ${r.ms.toFixed(0)}ms）`,
    );
    this.rebuildAfterPattern(edited);
    this.touched();
  }

  /** 打ち込みトラックを1本足してロールを開く。空の格子から始まる（#55）。 */
  async addRoll(): Promise<void> {
    /* addDrums と同じ（#192）。 */
    this.endUndo();
    const ctx = this.audio();
    if (ctx.state === "suspended") await ctx.resume();
    const roll = emptyRoll(1, stepsPerBarOf(this.timeSig));
    /* プロジェクトのテンポで、置く位置（0 秒）から作る（#214 / #216）。 */
    const need = localTempo(this.tempo, 0, rollSteps(roll));
    const r = await renderMidi(toMidiSong(roll, need), ctx.sampleRate);
    const name = `打ち込み ${this.nextNumbered("打ち込み")}`;
    const t = this.push(
      name,
      `${name}.roll.json`,
      new Blob([encodeRoll(roll)], { type: "application/json" }),
      r.buf,
      r.ms,
    );
    t.roll = roll;
    t.patternTempo = need;
    this.retimePatterns();
    this.rollId = t.id;
    /* 格子が向いている先と選択を揃える（#76）。 */
    this.selectedId = t.id;
    this.refreshTelemetry();
    this.rebuildIfPlaying();
    this.report(`${name} を追加しました（${localTempoLabel(need)} / ${roll.bars}小節）。格子を押すと音が置けます。`);
    this.touched();
  }

  toggleRollPanel(id: string): void {
    this.rollId = this.rollId === id ? null : id;
    /* 開いたロールと選択を食い違わせない（#76）。閉じるときは選択に触らない。 */
    if (this.rollId) this.selectedId = id;
    this.emit();
  }

  /** 格子のマス目。置く / もう一度押すと外す。 */
  toggleRollNote(id: string, step: number, midi: number, len: NoteLength): void {
    this.editRoll(id, roll => toggleRollNote(roll, step, midi, len));
  }

  /** 小節数。ドラムと違い格子が横に伸びるので、縮めると外に出た音は消える。 */
  setRollBars(id: string, bars: number): void {
    this.editRoll(id, roll => setRollBars(roll, bars));
  }

  /** 表示するオクターブ。音そのものは動かさないので、レンダーし直さなくてよい。 */
  setRollOctave(id: string, octave: number): void {
    const t = this.find(id);
    if (!t?.roll) return;
    t.roll = { ...t.roll, octave };
    this.emit();
  }

  setRollProgram(id: string, program: number): void {
    this.editRoll(id, roll => ({ ...roll, program }));
  }

  clearRoll(id: string): void {
    this.editRoll(id, clearRollNotes);
  }

  /* ── 録音 ──────────────────────────────────────────────────────────── */

  /**
   * 録音ボタンから。開始はユーザー操作起点で呼ぶこと（権限プロンプトの都合）。
   * 録った音声も既存トラックと同じく端末から出ない。
   *
   * 録音と再生は一緒に動く（#147、Logic Pro の標準の動きに合わせた）。停止中に
   * 押せば再生も始まり、止めれば再生も止まる。再生位置は止めた所に残す。
   */
  toggleRecord(): void {
    if (this.stopRecording()) {
      this.haltWithRecording();
      return;
    }
    void this.startRecording();
  }

  /** 録音を止めたときに、鳴っているものを全部止める（位置は止めた所に残す）。 */
  private haltWithRecording(): void {
    /* 再生のほかに試聴・比較が鳴っていることがある（どれも再生を止めて鳴る）。
       録音を止めたのに音だけ残る、を作らない。 */
    this.cancelComparison();
    this.stopAudition();
    if (this.playing) this.halt();
    else this.emit();
  }

  /**
   * 録音だけを止める（再生は呼び出し側が扱う）。録音中でなければ何もせず
   * false を返す。stop() の完了は recorder の "stop" イベントで受ける。
   */
  /** ユーザーの操作（● / Space / 停止）から呼ぶ。録音を止めたら true。 */
  private stopRecording(): boolean {
    if (!this.rec) return false;
    /* 止めたあとの文（デコード中・完了）は録音の停止イベントから出るので
       report()。止める操作をした時点で取り消しを終える（#192）。 */
    this.endUndo();
    if (this.rec.recorder.state !== "inactive") this.rec.recorder.stop();
    return true;
  }

  private resetRecordingForProject(): void {
    this.projectGeneration++;
    cancelAnimationFrame(this.recRaf);
    if (this.rec) this.discardMic(this.rec);
    this.rec = null;
    this.take = null;
    this.recPasses = [];
    this.recTarget = null;
    this.recLane = null;
    this.landing = null;
    this.recAwait = null;
    this.openingMic = false;
    this.micCancelled = false;
    this.rebuildDeferred = false;
    this.midiIn?.close();
    this.midiIn = null;
    this.openingMidi = false;
  }

  private discardMic(rec: RecSession): void {
    if (rec.recorder.state !== "inactive") rec.recorder.stop();
    releaseRecording(rec);
  }

  private async startRecording(): Promise<void> {
    if (this.rec || this.openingMic) return;
    const generation = this.projectGeneration;
    this.openingMic = true;
    this.micCancelled = false;
    /* 録音はトラックかテイクを足す。まだ履歴に積めない（#251 の段 2）。 */
    this.endUndo();
    this.say("マイクを準備しています …");
    let res;
    /* 停止イベントは遅れて届く。取り消して捨てたセッションのものが、その後に
       始まった別の録音を終わらせないよう、いま回っているセッションか確かめる。 */
    let session: RecSession | null = null;
    try {
      res = await openMic(this.audio(), () => {
        if (generation === this.projectGeneration && this.rec === session) void this.finishRecording();
      });
    } catch (err) {
      res = { error: `録音を開始できませんでした: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (generation !== this.projectGeneration) {
      if ("rec" in res) this.discardMic(res.rec);
      return;
    }
    this.openingMic = false;
    if ("error" in res) {
      this.report(res.error);
      return;
    }
    /* 許可待ちの間に 停止 が押されていたら、録音も再生も始めない（#147）。
       止めたはずなのに、許可した瞬間に鳴り出して録り始めるのを防ぐ。 */
    if (this.micCancelled) {
      this.discardMic(res.rec);
      this.report("録音を取り消しました。");
      this.emit();
      return;
    }
    this.rec = session = res.rec;
    /* 「● を押した時刻」ではなく「実際に録り始めた時刻」を採る。openMic は
       getUserMedia の許可待ちで止まることがあり、その間も再生は進むので、
       押した時刻を使うと許可にかかった秒数ぶん手前にクリップが落ちる。
       MediaRecorder が回り始めるのは許可のあと＝ここなので、音の中身と揃う。 */
    this.recSeq++;
    /* 録音先を決める（#164）。再生を始める前に決めること——録り直しなら、その
       トラックの前のテイクは最初から鳴らさない。 */
    this.aimRecording(session, this.landing);
    /* 停止中に押された ● は、録音と同時に現在位置から再生も始める（#147）。
       伴奏が鳴らないと入りのタイミングが取れず、録音と再生を別々に始めると
       クリップがずれる。許可待ちの間に進めないよう、録り始めたここで始める。
       鳴らすものが無い（トラックが無い・位置が末尾）なら録音だけにする。 */
    /* 時計は play() の前に一度だけ読む。play() はトラックの本数ぶん同期で
       仕事をし、その間もオーディオ時計は進むので、後から読むと予約までの
       残りを短く見積もって、そのぶんクリップが遅れる。 */
    const t0 = this.audio().currentTime;
    if (!this.playing && this.seekAt < this.total() - 0.001) this.play();
    /* 録れている範囲をその場で見せる（#63）。位置は録り始めた所＝本物と同じ。
       play() は音を少し先の時刻に予約するので、鳴り出すまでの間、再生位置は
       seekAt より手前を指す。その間に回り始めた録音の頭は、まだ何も聴こえて
       いない余分なので lead として分け、クリップは鳴り出す位置に置く。 */
    const now = this.playing
      ? Math.min(this.total(), this.seekAt + (t0 - this.startedAt))
      : this.seekAt;
    const at = this.playing ? Math.max(now, this.seekAt) : now;
    this.take = emptyTake(at, at - now);
    /* 仮クリップの経過は、lead を過ぎた所（＝クリップの頭）から数える。 */
    this.recT0 = t0 + this.take.lead;
    this.recBase = t0;
    this.recPasses = [{ at, from: this.take.lead, to: null }];
    this.recPassNo = 1;
    this.recTick();
    this.report(
      this.recTarget
        ? `${this.recTarget.name} に録り直し中 … もう一度 ● を押すと、録音と再生を止めて新しいテイクになります。`
        : "録音中 … もう一度 ● を押すと、録音と再生を止めてトラックになります。",
    );
  }

  /* ── 録り直し（#164） ──────────────────────────────────────────────── */

  /** 録り直しの録音先にできるか。マイク録音で作った音声のトラックだけ。 */
  private retakeable(t: Track): boolean {
    return this.takesAllowed(t) && REC_SRC.test(t.sources[0].srcName);
  }

  /** いま ● を押したら録り直しになるトラック。選択中の録音トラック、無ければ null。 */
  private retakeTarget(): Track | null {
    const t = this.selectedId ? this.find(this.selectedId) : undefined;
    return t && this.retakeable(t) ? t : null;
  }

  /**
   * 始まった録音の録音先を決める。普段は選択中の録音トラック。それが無く、前の
   * 録音がまだトラックになっていない（`landing`）なら、それが着地したトラックに
   * する——止めてすぐ ● を押すのは録り直しの一番ふつうの操作で、デコードが
   * 間に合ったかどうかで「同じトラックに重なる / 別のトラックが増える」が
   * 変わっては困る（間に合っていれば、着地したトラックが選ばれている）。
   */
  private aimRecording(session: RecSession, landing: Promise<Track | null> | null): void {
    const selected = this.retakeTarget();
    const pending = selected ? null : landing;
    this.recAwait = pending;
    this.setRecTarget(selected);
    if (!pending) return;
    void pending.then((landed) => {
      /* 待っている間に録音が終わっていたら、続きは landRecording が引き取っている。 */
      if (this.rec !== session || this.recAwait !== pending) return;
      this.recAwait = null;
      this.setRecTarget(landed && this.tracks.includes(landed) && this.retakeable(landed) ? landed : null);
      if (this.recTarget) {
        this.report(`${this.recTarget.name} に録り直し中 … もう一度 ● を押すと、録音と再生を止めて新しいテイクになります。`);
      }
    });
  }

  private setRecTarget(t: Track | null): void {
    this.recTarget = t;
    this.recLane = t?.id ?? null;
    if (!t) return;
    /* 録り直す間、前のテイクは鳴らさない。置き換えるつもりの音が、録っている
       音に被って聴こえるのを避ける。他のトラックはそのまま鳴る。 */
    this.stopSrc(t);
    this.clearRoom(t);
  }

  /* ── サイクル録音（#166） ──────────────────────────────────────────── */

  /**
   * ループの折り返しで、録音を1周として区切る。録音そのものは止めない
   * （`MediaRecorder` を周ごとに作り直すと、境目で音が欠ける）。区切りの時刻だけ
   * 覚えておき、止めたあとにデコードしたバッファをそこで分ける。
   *
   * 時刻はオーディオ時計で取る（#147 と同じ考え方）。次の周の頭は「折り返しを
   * 検出した時刻」ではなく「音が鳴り出す時刻（`startedAt`）」——その間の予約ぶんを
   * 次の周に含めると、周を重ねるほどテイクが聴いていた音より遅れていく。
   */
  private markRecPass(wrapAt: number): void {
    if (!this.rec || !this.take || !this.playing) return;
    pushPass(this.recPasses, wrapAt - this.recBase, {
      at: this.seekAt,
      from: this.startedAt - this.recBase,
      to: null,
    });
    /* 仮クリップも区間の頭から描き直す。前の周を伸ばし続けると、聴いている
       伴奏と違う場所に録れているように見える。経過は鳴り出す時刻から数える。 */
    this.recPassNo++;
    this.take = emptyTake(this.seekAt);
    this.recT0 = this.startedAt;
    /* 区切られていることが録っている最中に分かるようにする。 */
    const into = this.recTarget ? `${this.recTarget.name} に録り直し中` : "録音中";
    this.report(`${into} … ${this.recPassNo} 周目。止めると、1周ごとに1テイクになります。`);
  }

  /**
   * 周ごとに切り出して、それぞれを1テイクにする。切り出しは PCM のコピーで、
   * 元ファイルも周ごとの WAV にする——録音の webm は途中で切れず、全テイクに
   * 同じ webm を持たせると、保存も復元後のメモリもテイクの数だけ膨らむ。
   */
  private cutPasses(buf: AudioBuffer, name: string, spans: ReturnType<typeof passSpans>, ms: number): Source[] {
    const ctx = this.audio();
    return spans.map((span, i) => {
      const cut = slicePhrase(ctx, buf, span.from, span.to - span.from);
      /* デコードは録音全体で1回。先頭のテイクに載せて、合計を合わせる。 */
      return makeSource(`${name}-${i + 1}.wav`, encodeWav(cut), cut, i === 0 ? ms : 0, wholePlace(cut, span.offset));
    });
  }

  /**
   * 周に分かれなかった録音（＝これまでどおりの録音）を、1テイクにする。元ファイルは
   * 録音の webm そのままで、頭の余分（`lead`）は非破壊のトリムで切る（#147）。
   */
  private wholeTake(
    blob: Blob,
    buf: AudioBuffer,
    name: string,
    passes: RecPass[],
    spans: ReturnType<typeof passSpans>,
    ms: number,
  ): Source {
    /* 保存（#18）用に、エンコード済みの録音チャンクを元ファイルとして持たせる。 */
    const ext = blob.type.includes("ogg") ? "ogg" : blob.type.includes("mp4") ? "m4a" : "webm";
    /* 短すぎて周が1つも残らなかったときも、長さ 0 のクリップにはしない
       （`takeSpan` が最短の実効長を残す）。 */
    const whole = takeSpan(emptyTake(passes[0]?.at ?? 0, passes[0]?.from ?? 0), buf.duration, MIN_CLIP);
    const span = spans[0] ?? { offset: whole.offset, from: whole.trimStart, to: buf.duration };
    /* 録った位置は「バッファの lead 秒目が、録り始めた位置に録れていた」（#255）。 */
    return makeSource(`${name}.${ext}`, blob, buf, ms, wholePlace(buf, span.offset, span.from, span.to));
  }

  /** 停止後の後始末とトラック化。着地するまでの約束を `landing` に置く（#164）。 */
  private async finishRecording(): Promise<void> {
    const landing = this.landRecording().catch(() => null);
    this.landing = landing;
    await landing;
    if (this.landing === landing) this.landing = null;
  }

  /**
   * 録った音をトラックにする。録り直しなら録音先の新しいテイクに、そうでなければ
   * 新しいトラックに。着地したトラックを返す（録れなかった・プロジェクトが
   * 切り替わったときは null）。Blob 以降は読み込みと同じ decode の経路。
   */
  private async landRecording(): Promise<Track | null> {
    const rec = this.rec;
    const take = this.take;
    if (!rec || !take) return null;
    const generation = this.projectGeneration;
    /* 次の録音が始まると書き換わるので、ここで写しを取る。 */
    const passes = this.recPasses.map((p) => ({ ...p }));
    let target = this.recTarget;
    const awaited = this.recAwait;
    this.rec = null;
    this.recTarget = null;
    this.recAwait = null;
    cancelAnimationFrame(this.recRaf);
    /* 録音中に見送った組み直しを、録音が終わったここで行う。● で止めたなら
       再生も止まっていて何も起きない。デバイス切断などで録音だけが止まった
       ときに、前のテイクのトラックや、録り直しで黙らせていた前のテイクが
       無音のまま残るのを防ぐ。 */
    if (this.rebuildDeferred || target) {
      this.rebuildDeferred = false;
      this.rebuildIfPlaying();
    }
    const blob = collectRecording(rec);
    if (!blob.size) {
      this.take = null;
      this.report("録音データが空でした。マイクの入力レベルを確認してください。");
      return null;
    }
    this.report("録音をデコード中 …");
    try {
      const bytes = await blob.arrayBuffer();
      const t0 = performance.now();
      const buf = await this.audio().decodeAudioData(bytes);
      if (generation !== this.projectGeneration) return null;
      const ms = performance.now() - t0;
      /* 前の録音の着地を待っていたなら、ここで受け取る（録音のほうが先に
         終わった場合）。着地先がそのまま録音先になる。 */
      if (awaited) {
        const landed = await awaited;
        if (generation !== this.projectGeneration) return null;
        target = landed;
      }
      /* 仮クリップ（#63）は本物を置く直前まで残す。デコード中に消すと、
         どこに録れたのかが一瞬だけ画面から失われる。 */
      const dropProvisional = () => {
        if (this.take === take) this.take = null;
      };
      /* 録り始めた位置に置く（#64）。既定の 0 のままだと、曲の途中に重ねた
         録音が毎回 0秒 へ落ちる。ループを回しながら録っていれば、折り返しごとに
         1周＝1テイクへ分ける（#166）。 */
      const spans = passSpans(passes, buf.duration, MIN_CLIP);
      /* 名前はトラックにする直前に決める（#181）。止めた時点で決めると、前の
         録音がまだデコード中のとき、2つの録音が同じ番号を取る。ここから
         トラック（テイク）に載るまでの間に待ちが入るのは録り直しのストレッチ
         だけで、そのときは新しいトラックを作らないので番号は重ならない。 */
      const name = `録音 ${this.nextNumbered("録音")}`;
      const takes = spans.length > 1 ? this.cutPasses(buf, name, spans, ms) : [this.wholeTake(blob, buf, name, passes, spans, ms)];
      const use = spans.length > 1 ? chosenPass(spans) : 0;
      const first = takes[0];
      const where =
        `${buf.numberOfChannels}ch / ${buf.sampleRate}Hz / 位置 ${takes[use].home.offset.toFixed(2)}s / デコード ${ms.toFixed(0)}ms`;
      /** ログの書き出し。`retake` は録り直し（既にあるトラックへ足した）かどうか。 */
      const landed = (t: Track, retake: boolean) => {
        const no = t.sources.indexOf(takes[use]) + 1;
        return takes.length > 1
          ? `${t.name} — ${takes.length} 周を ${takes.length} テイクに分けました（使うのはテイク ${no}）/ ${where}`
          : `${t.name} — ${retake ? `テイク ${no} / ` : ""}${lengthOf(first.home).toFixed(2)}s / ${where}`;
      };

      /* 録り直し: 録音先に新しいテイクとして載せる。録音中に録音先が消された・
         ストレッチの計算が走っている、などで載せられなければ、録った音を
         捨てずに新しいトラックへ回す。 */
      if (target && this.tracks.includes(target) && this.retakeable(target)) {
        const into = target;
        const ok = await this.attachTake(into, takes, use, dropProvisional);
        if (generation !== this.projectGeneration) return null;
        if (ok) {
          this.selectAfterRecording(into);
          this.report(landed(into, true));
          return into;
        }
      }

      /* 録り直しに回して載せられなかったテイクには、録音先のストレッチが掛かって
         いることがある。新しいトラックは等倍なので、掛かったぶんは戻す。 */
      for (const k of takes) k.buf = k.rawBuf;
      this.decodeTotal += ms;
      dropProvisional();
      const chosen = takes[use];
      const t = this.push(name, chosen.srcName, chosen.srcBytes, chosen.buf, ms, chosen.home);
      /* 組み直しの前に入れること。全テイクを並べ、使うテイクを指すクリップを 1 つ置く。 */
      t.sources = takes;
      t.clips[0].source = chosen;
      /* デコード中に再生が始まっていたら、録音トラックもその場から鳴らす（#50）。
         ● での停止は再生も止める（#147）が、デバイス切断などで録音だけが
         止まったときや、デコード中に再生し直したときはここで拾う。
         ただし次の録音がもう回っているなら組み直さない。このトラックは、
         その録音が終わるか、次に再生を始めたときから鳴る。 */
      this.rebuildIfPlaying();
      this.refreshTelemetry();
      this.selectAfterRecording(t);
      this.report(landed(t, false));
      /* 録音もトラックが増える＝音に効く変更。自動保存（#80）に乗せる。 */
      this.touched();
      return t;
    } catch {
      if (generation !== this.projectGeneration) return null;
      /* 本物が出ないので、仮クリップも消す（残すと差し替わらないまま居座る）。 */
      if (this.take === take) this.take = null;
      this.report("録音をデコードできませんでした（この形式はブラウザが対応していません）");
      return null;
    }
  }

  /**
   * 録ったトラックを選ぶ（#164）。続けて ● を押すだけで同じトラックの録り直しに
   * なる。ただし次の録音がもう回っているなら触らない——その録音先はもう
   * 決まっていて、選択を動かすと画面の表示だけが食い違う。
   */
  private selectAfterRecording(t: Track): void {
    if (this.rec) return;
    this.selectedId = t.id;
    this.followSelection();
    this.emit();
  }

  /** 録音中は再生していなくてもメーターを動かしたいので、専用の rAF を回す。 */
  private recTick = (): void => {
    const rec = this.rec;
    if (!rec) return;
    if (this.take && this.ctx) {
      /* 経過はオーディオ時計で測る。rAF はタブが裏に回ると間引かれるので、
         フレーム数で数えると仮クリップだけ尺が縮む（#63）。 */
      rec.analyser.getByteTimeDomainData(rec.buf);
      growTake(this.take, this.ctx.currentTime - this.recT0, peakOfBytes(rec.buf));
    }
    /* 再生中は tick() が毎フレーム流しているので、二重に呼ばない。 */
    if (!this.playing) this.emitFrame();
    this.recRaf = requestAnimationFrame(this.recTick);
  };

  /** 仮クリップの読み出し（#63）。毎フレーム変わるので React には流さない。 */
  recTakeView(): RecTake | null {
    return this.take;
  }

  /* ── MIDI 入力（#56） ──────────────────────────────────────────────── */

  /**
   * MIDI 録音ボタンから。開始はユーザー操作起点で呼ぶこと（権限プロンプトの
   * 都合、マイクと同じ）。録れるのは音声ではなくノート列なので、停止時に
   * 内蔵シンセ（読み込んだ MIDI と同じ）でレンダーしてトラックにする。
   */
  toggleMidiRecord(): void {
    if (this.midiIn) {
      void this.finishMidiRecord();
      return;
    }
    void this.startMidiRecord();
  }

  private async startMidiRecord(): Promise<void> {
    if (this.midiIn || this.openingMidi) return;
    const generation = this.projectGeneration;
    this.openingMidi = true;
    /* マイク録音と同じ（#251 の段 2）。 */
    this.endUndo();
    this.say("MIDI 入力を準備しています …");
    const res = await openMidiIn((e) => {
      /* 無反応のまま録れていない、が一番困るので受けた音数を都度出す。 */
      if (e.kind !== "on" || !this.midiIn) return;
      const n = this.midiIn.events.filter((x) => x.kind === "on").length;
      this.report(`MIDI 録音中 … 受信 ${n}音。もう一度 ♪ を押すと停止してトラックになります。`);
    }).catch((err: unknown) => ({
      error: `MIDI 入力を準備できませんでした: ${err instanceof Error ? err.message : String(err)}`,
    }));
    if (generation !== this.projectGeneration) {
      if ("midi" in res) res.midi.close();
      return;
    }
    this.openingMidi = false;
    if ("error" in res) {
      this.report(res.error);
      return;
    }
    this.midiIn = res.midi;
    const names = res.midi.inputs.map((i) => i.name || "不明なデバイス").join(" / ");
    this.report(`MIDI 録音中（入力: ${names}）… 弾いてください。もう一度 ♪ を押すと停止します。`);
  }

  /** 停止 → ノート化 → 内蔵シンセでレンダー → トラック化。 */
  private async finishMidiRecord(): Promise<void> {
    const generation = this.projectGeneration;
    const session = this.midiIn;
    if (!session) return;
    /* ♪ で止めた＝ユーザーの操作。レンダー中・完了の文は report()（#192）。 */
    this.endUndo();
    this.midiIn = null;
    session.close();
    /* 停止時刻は開始と同じ performance.now() の時間軸で取る（midiin.ts 参照）。 */
    const endSec = Math.max(0, (performance.now() - session.t0) / 1000);
    const song = songFromEvents(session.events, endSec);
    if (!song) {
      this.say("MIDI 録音を停止しました。ノートを受信していないので、トラックは作りません。");
      return;
    }
    const ctx = this.audio();
    if (ctx.state === "suspended") await ctx.resume();
    this.report(`MIDI 録音をレンダー中（${song.notes.length}音）…`);
    const r = await renderMidi(song, ctx.sampleRate);
    if (generation !== this.projectGeneration) return;
    this.decodeTotal += r.ms;
    const name = `MIDI 録音 ${this.nextNumbered("MIDI 録音")}`;
    /* 元ファイルが無い生成トラックなので、srcBytes はノート列の JSON
       （ドラム / ピアノロールと同じ形）。保存（#18）はこれをそのまま書く。 */
    this.push(
      name,
      `${name}.midirec.json`,
      new Blob([encodeMidiRec(song)], { type: "application/json" }),
      r.buf,
      r.ms,
    );
    this.rebuildIfPlaying();
    this.refreshTelemetry();
    this.report(
      `${name} — ${song.notes.length}音 / ${song.durationSec.toFixed(2)}s / 内蔵シンセで ${r.ms.toFixed(0)}ms でレンダー` +
        (r.skipped
          ? `。うち ${r.skipped}音は対応する音色が無いので鳴らしていません（タム・シンバル類）`
          : ""),
    );
    /* マイク録音と同じく、トラックが増えたので touched() で締める（#80）。 */
    this.touched();
  }

  /* ── グループバス ──────────────────────────────────────────────────── */

  /** トラックの出口（pan）を、割り当てに従ってバスか Master に繋ぎ直す。 */
  private routeTrack(t: Track): void {
    try {
      t.pan.disconnect();
    } catch {
      /* 未接続なだけ */
    }
    const dest = t.bus && this.busGain ? this.busGain[t.bus] : this.master;
    if (dest) t.pan.connect(dest);
    /* 上の disconnect() はメーターの枝（#242）も外している。 */
    this.taps.reattach(t.pan);
  }

  /** バスの割り当て。`null` で外して Master 直結に戻す。再生中も即座に効く。 */
  setBus(id: string, bus: BusId | null): void {
    const t = this.find(id);
    if (!t || t.bus === bus) return;
    const before = t.bus;
    this.record(`バスの割り当て（${t.name}）`, () => this.setBus(id, before), () => this.setBus(id, bus));
    t.bus = bus;
    this.routeTrack(t);
    this.invalidateRender();
    this.notifyProjectChanged();
    this.say(
      bus
        ? `${t.name} → ${this.busNames[bus]}`
        : `${t.name} をバスから外しました（Master 直結）`,
    );
  }

  /**
   * バスの改名（#209）。名前は `normalizeBusName` で整え、空なら既定名に戻す。
   * 音には効かないので `touched()` ではなく（レンダー結果は古くならない）、
   * 保存の購読者にだけ知らせる。
   */
  setBusName(bus: BusId, name: string): void {
    const before = this.busNames[bus];
    const after = normalizeBusName(name, bus);
    if (after === before) return;
    this.record("バス名", () => this.setBusName(bus, before), () => this.setBusName(bus, after));
    this.busNames[bus] = after;
    this.notifyProjectChanged();
    /* 画面の更新は say() の中の emit() に任せている（notifyProjectChanged は emit しない）。
       ログを出さない形に変えるなら、ここで emit() を呼ぶこと。 */
    this.say(`バス名を「${before}」から「${after}」に変えました`);
  }

  /**
   * トラックの改名（#253）。名前は `normalizeTrackName` で整え、見える文字が無ければ
   * 元の名前のままにする。バスの改名と同じく音には効かないので `touched()` ではなく
   * （レンダー結果は古くならない）、保存の購読者にだけ知らせる。履歴に積む（#251。
   * バスの改名と同じ）。変えるのは表示名だけで、元ファイル名（`srcName`）は触らない——`.prism` の中の
   * 音声ファイル名、録り直せるかの判定、連番の数え方（`nextNumbered` はテイクの
   * `srcName` も見る）は改名で動かない。
   */
  renameTrack(id: string, name: string): void {
    const t = this.find(id);
    /* 打ち直さずに確定したときは、上限より長い名前（長いファイル名）でも切らない。 */
    if (!t || name === t.name) return;
    const before = t.name;
    const after = normalizeTrackName(name, before);
    if (after === before) return;
    /* 戻す / やり直すときは整え直さずにそのまま書く。元の名前が上限より長い（長い
       ファイル名のまま）こともあり、`normalizeTrackName` を通すと戻した名前が切れる。 */
    const put = (to: string): boolean => {
      if (!this.tracks.includes(t)) return false;
      t.name = to;
      /* 画面とログは `step()` が描き直す。 */
      this.notifyProjectChanged();
      return true;
    };
    this.grabbed = null;
    this.history.push({
      label: `トラック名（${before}）`,
      undo: () => put(before),
      redo: () => put(after),
    });
    t.name = after;
    this.notifyProjectChanged();
    /* 画面の更新は say() の中の emit() に任せている（setBusName と同じ）。 */
    /* 入力欄は打っている間は切らないので、上限で切ったときはここで伝える。 */
    const cut = trackNameIsCut(name) ? `（${TRACK_NAME_MAX} 文字を超えた分は切りました）` : "";
    this.say(`トラック名を「${before}」から「${after}」に変えました${cut}`);
  }

  setBusVol(bus: BusId, v: number): void {
    const before = this.busVol[bus];
    if (v !== before) {
      this.record(
        `バス音量（${this.busNames[bus]}）`,
        () => this.setBusVol(bus, before),
        () => this.setBusVol(bus, v),
        `busvol:${bus}`,
        () => this.busVol[bus] === before,
      );
    }
    this.busVol[bus] = v;
    if (this.busGain) this.busGain[bus].gain.value = v;
    this.touched();
  }

  /* ── ミキサー ──────────────────────────────────────────────────────── */

  private balance(): void {
    const solo = this.tracks.some((t) => t.solo);
    for (const t of this.tracks) {
      const on = !t.mute && (!solo || t.solo);
      t.gain.gain.value = on ? t.vol : 0;
      if (!on) this.clearRoom(t);
      else if (this.playing) this.syncRoom(t);
    }
  }

  setVol(id: string, v: number): void {
    const t = this.find(id);
    if (!t) return;
    const before = t.vol;
    if (v !== before) {
      this.record(
        `音量（${t.name}）`,
        () => this.setVol(id, before),
        () => this.setVol(id, v),
        `vol:${id}`,
        () => t.vol === before,
      );
    }
    this.writeMixValues([{ track: t, vol: v }]);
  }

  private writeMixValues(values: { track: Track; vol?: number; room?: number }[]): void {
    for (const { track, vol, room } of values) {
      if (vol !== undefined) track.vol = vol;
      if (room !== undefined) track.fx.room = room;
    }
    this.balance();
    for (const { track, room } of values) if (room !== undefined) this.syncRoom(track);
    this.touched();
  }

  setPan(id: string, v: number): void {
    const t = this.find(id);
    if (!t) return;
    const before = t.panv;
    if (v !== before) {
      this.record(
        `パン（${t.name}）`,
        () => this.setPan(id, before),
        () => this.setPan(id, v),
        `pan:${id}`,
        () => t.panv === before,
      );
    }
    t.panv = v;
    t.pan.pan.value = v;
    this.touched();
  }

  toggleSolo(id: string): void {
    const t = this.find(id);
    if (!t) return;
    /* 押すたびに反転するだけなので、戻すのもやり直すのも「もう一度押す」。 */
    this.record(`ソロ（${t.name}）`, () => this.toggleSolo(id), () => this.toggleSolo(id));
    t.solo = !t.solo;
    this.balance();
    this.touched();
  }

  toggleMute(id: string): void {
    const t = this.find(id);
    if (!t) return;
    this.record(`ミュート（${t.name}）`, () => this.toggleMute(id), () => this.toggleMute(id));
    t.mute = !t.mute;
    this.balance();
    this.touched();
  }

  setMaster(v: number): void {
    const before = this.masterVol;
    if (v !== before) {
      this.record(
        "マスター音量",
        () => this.setMaster(before),
        () => this.setMaster(v),
        "master",
        () => this.masterVol === before,
      );
    }
    this.masterVol = v;
    if (this.master) this.master.gain.value = v;
    this.touched();
  }

  /**
   * プロジェクトのテンポを変える（#210）。範囲外は 40〜240 に丸め、数でない値は
   * 無視する。変わったら自動保存の対象にする（#104 のループ区間と同じ扱い）。
   *
   * **位置は拍に付いて動く**（#215）。クリップの開始位置（`offset`。退避中のテイクと、
   * 「元に戻す」用に取ってあるトラック / テイクも）・ループ区間・再生位置を、変える前の
   * テンポでの拍の位置を保つように動かす（3 小節目の頭にあったものは 3 小節目の頭。
   * `新しい秒 = 古い秒 × 古いBPM / 新しいBPM`）。動かすのは位置だけで、読み込んだ
   * 音声・録音・MIDI キーボードの録音（#56）・`.mid`（#46）の中身と長さ、トリム、
   * フェードは秒のまま変えない（速さも高さも変わらない）。
   *
   * ドラム / 打ち込みはこのテンポで鳴るので、全部レンダーし直す（#214）。こちらは
   * クリップの長さ（`bars` 小節ぶん）も変わる。レンダーが載るまでの間も、全長は
   * 載った後の長さで数える（`total()`）ので、ループ区間を古い全長で切り詰めない。
   *
   * 何かが動いた・作り直すものがあるときは `touched()` で締める（今あるレンダー結果は
   * 古くなる）。作り直しはレンダーが終わるたびにもう一度 `touched()` が走る
   * （`renderDrumsInto` / `renderRollInto`）。0 秒のクリップだけでループ区間も無い
   * ときは何も動かず音も変わらないので、レンダー結果は捨てずに `emit()` ＋保存の
   * 通知だけにする。
   *
   * 再生位置も拍に付ける（止めていれば、再生を押すと同じ小節から続く）。再生中は
   * 組み直して、同じ拍から鳴らし続ける。組み直しは 1 回だけ: ドラム / 打ち込みが
   * あれば、その作り直しが全部載った所（`rebuildAfterRetime`）で、無ければその場で。
   * 音声は伸び縮みしないので、クリップの中で鳴っている場所は変わる（同じ拍に当たる
   * 所へ飛ぶ）。
   *
   * **録音中は変えない。** 録音中は再生を組み直さない（#173）ので、クリップを動かしても
   * 聴こえている伴奏は元の位置のままになり、録り始めの位置（秒で控えてある）に置く
   * テイクが、聴いていた音からずれる。止めてからデコードが済むまでの間も同じ。
   *
   * 履歴に積む（#251）。戻すときは元のテンポを入れ直すだけで、位置は元の値へちょうど
   * 戻る（`beatMemo`）。
   *
   * テンポトラック（#216）に点が 2 つ以上あるときは、**再生位置が入っている区間**の
   * テンポを変える（Logic Pro と同じ）。その区間より手前は動かず、その区間と後ろの
   * 位置が拍に付いて動く（`setTempoMap`）。
   */
  setBpm(v: number): void {
    this.setBpmAt(this.tempoTarget(), v);
  }

  /**
   * いま再生位置が入っている区間（#216）。テンポの欄のドラッグ・打ち込み・TAP は、操作を
   * 始めたときにこれを控えておき、確定のときに `setBpmAt` へ渡す。確定は指を離したとき・
   * 叩き終わり（最後のタップから 2 秒後）なので、再生中はその間に変わり目を越えうる。
   * 確定の時点の区間を変えると、触っていない区間のテンポが変わり、後ろのクリップが動く。
   */
  tempoTarget(): TempoTarget {
    const index = isSingle(this.tempo) ? 0 : segmentAtSec(this.tempo, this.now());
    return { index, beat: this.tempo[index].beat };
  }

  /**
   * `target` の区間のテンポを変える（`tempoTarget` で控えたもの）。操作の間にその点が
   * 動いた・消えた（レーンで編集した）ときは、どの区間か分からないので変えずに伝える。
   */
  setBpmAt(target: TempoTarget, v: number): void {
    if (!Number.isFinite(v)) return;
    const p = this.tempo[target.index];
    if (!p || p.beat !== target.beat) {
      /* 何も変えていないので、直前の削除の取り消しは終えない。 */
      this.report("操作の途中でテンポの点が動いたか消えたため、テンポは変えていません。");
      return;
    }
    this.setTempoMap(withPointBpm(this.tempo, target.index, v));
  }

  /** 再生位置のテンポ（#216）。時計のテンポの欄が毎フレーム読む。点が 1 つならそのテンポ。 */
  bpmAtPlayhead(): number {
    return isSingle(this.tempo) ? this.tempo[0].bpm : bpmAtSec(this.tempo, this.now());
  }

  /**
   * テンポトラック（#216）を置き換える。点の並びは `normalizeTempoMap` で読める形に
   * 直してから使う（先頭は 0 拍・並びは昇順・BPM は 40〜240）。位置の動かし方・締め方・
   * 録音中に断るのは `setBpm` と同じで、規則は区間ごと（`lib/beatpos.ts`）: 変わった所より
   * 手前の位置は秒のまま、後ろの位置は同じ拍へ動く。ドラム / 打ち込みは置かれた位置の
   * テンポで作り直す（変わり目をまたぐパターンは、変わり目より後ろの打点が新しいテンポ）。
   */
  setTempoMap(v: TempoMap): void {
    const next = normalizeTempoMap(v, v[0]?.bpm ?? this.tempo[0].bpm);
    if (sameTempoMap(next, this.tempo)) return;
    if (this.tempoLocked()) {
      /* 欄と TAP は録音中は押せなくしてある（`Snapshot.tempoLocked`）。ここは念のための
         最後の砦。何も変えていないので、履歴にも積まない（`takeLocked` と同じ）。 */
      this.report("録音中はテンポを変えられません。録音を止めてから変えてください。");
      return;
    }
    const before = this.tempo;
    /* テンポの欄の ↑↓ の押しっぱなしは 1 件にまとまる（キーを離すと切れる）。レーンの点の
       編集（足す・消す・動かす・値）も同じ 1 種類として積む（#289）。戻すのも同じ
       setTempoMap で、位置とループ区間は `beatMemo` / `loopWanted` で元の値へちょうど戻る。 */
    this.record(
      "テンポ",
      () => this.setTempoMap(before),
      () => this.setTempoMap(next),
      "bpm",
      () => sameTempoMap(this.tempo, before),
    );
    /* 再生位置は、クリップを動かす前の全長で読む。 */
    const at = this.now();
    const mover = beatMover(this.beatMemo, this.tempo, next);
    let moved = false;
    const shift = (sec: number): number => {
      const to = mover.move(sec);
      if (to !== sec) moved = true;
      return to;
    };
    /* クリップの位置と、ソースの録った位置・丸ごと使うときの位置（#255）を同じ規則で動かす。
       同じ値は同じ値へ動くので、分割したクリップの組と録った位置の関係も崩れない。 */
    for (const t of this.tracks) {
      for (const c of t.clips) c.offset = shift(c.offset);
      for (const k of t.sources) {
        k.origin.offset = mover.move(k.origin.offset);
        k.home.offset = mover.move(k.home.offset);
      }
    }
    /* 前の変更で切り詰められた区間は、切り詰める前の値のほうを動かす（`loopWanted`）。 */
    const held = this.loopWanted;
    const from = held && held.tempo === this.tempo && sameLoop(this.loop, held.got) ? held.want : this.loop;
    const want = from ? { start: shift(from.start), end: shift(from.end) } : null;
    this.loop = want;
    /* 消して履歴に取ってあるものも一緒に動かす。戻したときに、消したときの拍の位置へ
       戻る（#159）。音には効かないので `moved` には数えない。やり直し側の 1 件が持つ
       トラック / テイクは今のトラックの中に戻っていることがあるので、二重に動かさない。 */
    const seenClips = new Set<Clip>(this.tracks.flatMap((t) => t.clips));
    const seenSources = new Set<Source>(this.tracks.flatMap((t) => t.sources));
    const parkSource = (k: Source) => {
      if (seenSources.has(k)) return;
      seenSources.add(k);
      k.origin.offset = mover.move(k.origin.offset);
      k.home.offset = mover.move(k.home.offset);
    };
    const parkClip = (c: Clip) => {
      if (seenClips.has(c)) return;
      seenClips.add(c);
      c.offset = mover.move(c.offset);
    };
    for (const { trash } of this.history.entries()) {
      if (trash?.kind === "track") {
        trash.track.clips.forEach(parkClip);
        trash.track.sources.forEach(parkSource);
      } else if (trash) for (const { take } of trash.items) parkSource(take);
    }
    const seek = mover.move(at);
    this.beatMemo = mover.memo;
    this.tempo = next;
    const retimed = this.retimePatterns() > 0;
    /* 区間はここで全長に収める。下の `play()` はその場で `tick()` を回すので、区間の頭が
       全長より先のまま鳴らし直すと、折り返し → 鳴らし直し → 折り返し…が止まらない
       （`touched()` の切り詰めでは遅い）。 */
    this.loop = clampLoop(want, this.total());
    /* 音声は伸びないので、遅くすると再生位置の拍が曲の終わりより先になることがある。 */
    this.seekAt = Math.min(this.total(), seek);
    if (this.playing && retimed) {
      /* 作り直しが載ったら全トラックぶんで 1 回組み直す（`rebuildAfterRetime`）ので、
         ここでは組み直さない（2 回止まり直すことになる）。それまでは今鳴っている音が
         そのまま続き、載った所で新しい位置・新しい長さの音へ 1 回で切り替わる。
         再生位置の数え方だけ、いまこの瞬間から新しい秒に替える。鳴り出す前
         （予約中）なら、鳴り出す時刻はそのまま。 */
      this.startedAt = Math.max(this.startedAt, this.ctx?.currentTime ?? 0);
      this.retimeRebuild = true;
    } else if (this.playing) {
      this.halt(true);
      this.play();
    }
    /* プレイヘッドと時計の描き直しは、下の `touched()` / `emit()` に入っている。 */
    if (moved || retimed) this.touched();
    else {
      this.emit();
      this.notifyProjectChanged();
    }
    /* `touched()` が区間を全長で切り詰めていたら、切り詰める前の値を控える。 */
    this.loopWanted = want && !sameLoop(this.loop, want) ? { want, got: this.loop, tempo: next } : null;
  }

  /*
   * テンポのレーン（#216）からの編集。どれも `setTempoMap` に並びを渡すだけで、位置の
   * 動かし方・録音中に断るのも同じ。並びが変わらない操作（同じ位置へ足す・先頭の点を
   * 消す・隣の点を越えて動かす）は何もしない。ログには書かない（テンポの欄と同じ）。
   */

  /** `beat`（4 分音符の数）に点を足す。テンポはその位置の今のテンポ（足しただけでは何も動かない）。 */
  addTempoPoint(beat: number): void {
    if (this.tempo.length >= TEMPO_POINTS_MAX) {
      /* 足せないことを黙らない（ダブルクリックしても何も起きないように見える）。 */
      this.say(`テンポの点は ${TEMPO_POINTS_MAX} 個までです。足すには、どれかを消してください。`);
      return;
    }
    this.setTempoMap(withPointAdded(this.tempo, beat));
  }

  /**
   * 再生位置に点を足す（プロジェクトメニュー。キーボードとタッチでも足せるように）。
   * 拍の格子へのスナップが ON なら、近い拍（拍子の分母の音符）に吸わせる。見えるように
   * レーンが閉じていれば開く。
   */
  addTempoPointAtPlayhead(): void {
    const unit = this.meter().stepsPerBeat / 4;
    const beat = beatAtSec(this.tempo, this.now());
    if (!this.tempoLaneOpen) this.toggleTempoLane();
    this.addTempoPoint(this.gridSnap ? Math.round(beat / unit) * unit : beat);
  }

  /** `i` 番の点のテンポを変える。その点より手前は動かず、後ろは拍に付いて動く。 */
  setTempoPointBpm(i: number, bpm: number): void {
    this.setTempoMap(withPointBpm(this.tempo, i, bpm));
  }

  /** `i` 番の点を `beat` へ動かす。先頭の点と、隣の点を越える位置へは動かさない。 */
  moveTempoPoint(i: number, beat: number): void {
    this.setTempoMap(withPointMoved(this.tempo, i, beat));
  }

  /** `i` 番の点を消す。先頭の点は消せない。 */
  removeTempoPoint(i: number): void {
    this.setTempoMap(withPointRemoved(this.tempo, i));
  }

  /** テンポを変えられない間か（録音中と、止めてからテイクが載るまで）。理由は `setBpm`。 */
  private tempoLocked(): boolean {
    return this.rec !== null || this.take !== null;
  }

  /**
   * ルーラーと時計の表示を 小節・拍 / 時間 で切り替える（#211）。プロジェクトと
   * 一緒に保存する。見え方だけの設定で、音もクリップの位置も変わらないので、
   * テンポと同じくレンダー結果は捨てない（`emit()` ＋保存の通知）。
   */
  setTimeDisplay(v: TimeDisplay): void {
    if (!isTimeDisplay(v) || v === this.timeDisplay) return;
    this.timeDisplay = v;
    this.emit();
    this.notifyProjectChanged();
  }

  /**
   * テンポのレーン（ルーラーの下・#216）の開け閉め。見え方だけの端末の設定なので、
   * `emit()` だけで締める（保存の通知もしない・ログにも書かない）。
   */
  toggleTempoLane(): void {
    this.tempoLaneOpen = !this.tempoLaneOpen;
    setTempoLaneOn(this.tempoLaneOpen);
    this.emit();
  }

  /**
   * 拍の格子へのスナップ（#212）の ON / OFF。切っても、他のクリップの端と 0 秒への
   * 吸着は残る。音もクリップの位置も変わらず、プロジェクトにも保存しない端末の設定
   * なので、`emit()` だけで締める（保存の通知もしない）。
   */
  setGridSnap(on: boolean): void {
    if (on === this.gridSnap) return;
    this.gridSnap = on;
    setGridSnapOn(on);
    this.say(
      on
        ? "拍の格子へのスナップを ON にしました。クリップの移動・トリム・ループ範囲が、ルーラーの小節・拍の線に吸着します。"
        : "拍の格子へのスナップを OFF にしました。他のクリップの端と 0 秒には今までどおり吸着します。",
    );
    this.emit();
  }

  /* ── メトロノーム（#213） ──────────────────────────────────────────── */

  /**
   * ON なら再生中も録音中もクリックを鳴らす（カウントインは無い）。音には混ぜない
   * ——出力へ直に繋ぐので、書き出しにもメーターにも乗らない（`audio/metronome.ts`）。
   * ミックスも保存対象も変わらないので `emit()` だけ。ログにも書かない（ループと同じ）。
   */
  toggleMetronome(): void {
    this.metroOn = !this.metroOn;
    setMetronomeOn(this.metroOn);
    this.emit();
  }

  /** メトロノームだけの音量（0〜1）。選んだ大きさが分かるよう、その場で 1 つ鳴らす。 */
  setMetronomeVol(v: number): void {
    if (!Number.isFinite(v)) return;
    this.metroVol = normalizeMetronomeVol(v);
    setMetronomeVol(this.metroVol);
    this.metro.setVolume(this.metroVol);
    /* 止まっているときだけ。再生中・録音中は、メトロノームが OFF でも鳴らさない
       ——録音中に鳴らすと、試しの 1 音がテイクに回り込む。ON なら次の拍で分かる。 */
    if (!this.playing && !this.rec) {
      const ctx = this.audio();
      if (ctx.state === "suspended") void ctx.resume();
      this.metro.preview(ctx);
    }
    this.emit();
  }

  /** いまのテンポと拍子。小節・拍に関わる計算は全部これを通す（`lib/bars.ts`）。 */
  private meter(): Meter {
    return meterOf(this.tempo, this.timeSig);
  }

  /**
   * プロジェクトの拍子を変える（#219）。選べない値（分子 1〜16・分母 2 / 4 / 8 / 16 の外）は
   * 無視する。変わったら自動保存の対象にする。
   *
   * **クリップは動かさない。** 位置は秒のままで、変わるのは小節線の引き方（ルーラー・
   * 時計・スナップの格子・メトロノームのアクセント）だけ。テンポ（4 分音符の数）も
   * そのまま。
   *
   * ドラム / 打ち込みは、打点・ノートを 16 分の位置のまま残して格子の小節の区切りだけ
   * 変える（`reshapeDrums` / `reshapeRoll`）。今の長さが新しい小節の整数倍でなければ、
   * 次の小節まで格子が伸びる（尻に無音が足されるだけで、鳴っていた音は変わらない）。
   * 組み直しはテンポの作り直し（#214）と同じ列に積むので、進行中の編集やレンダーと
   * 順番が入れ替わらない。
   *
   * 締め方は `setBpm` と同じ: 組み直すものがあれば `touched()`（長さが変わりうるので
   * 今あるレンダー結果は古くなる）、無ければ `emit()` ＋保存の通知。
   *
   * **録音中は変えない**（`tempoLocked`。テンポと同じ扱いにそろえる）。
   *
   * 履歴に積む（#251。テンポと同じ扱い）。
   */
  setTimeSig(v: TimeSig): void {
    if (!isTimeSig(v)) return;
    const next = normalizeTimeSig(v);
    if (sameTimeSig(next, this.timeSig)) return;
    if (this.tempoLocked()) {
      /* 拍子のボタンは録音中は押せなくしてある（`Snapshot.tempoLocked`）。ここは念のための
         最後の砦（`setBpm` と同じ）。録音中はドラム / 打ち込みの長さを変えない: 再生を
         組み直さない（#173）ので、聴こえている伴奏と画面の長さが食い違う。 */
      this.report("録音中は拍子を変えられません。録音を止めてから変えてください。");
      return;
    }
    /* 履歴に積む（#251）。テンポと同じく、戻すのは元の拍子を入れ直すだけ。格子は
       `span`（中身の長さ）を保って組み直すので、元の拍子に戻せば元の小節数に戻る。 */
    const before = this.timeSig;
    this.record("拍子", () => this.setTimeSig(before), () => this.setTimeSig(next));
    /* 前の変更（テンポか拍子）で切り詰められたループ区間は、切り詰める前の値に戻してから
       数え直す（`loopWanted`）。3/4 で伸びた小節に引いた区間は、4/4 に戻すと全長の外に
       出て消えるが、3/4 に戻せばまた出る。区間の秒は拍子では動かない。 */
    const held = this.loopWanted;
    const want = held && held.tempo === this.tempo && sameLoop(this.loop, held.got) ? held.want : this.loop;
    this.timeSig = next;
    const reshaped = this.retimePatterns() > 0;
    /* 区間はここで全長（組み直しが載った後の長さ・`lengthOf`）に収める。格子が縮むと
       区間の頭が全長より先に出ることがあり、そのまま再生が折り返すと鳴らし直しが
       止まらない（`setBpm` と同じ用心）。再生位置も全長の中へ。 */
    this.loop = clampLoop(want, this.total());
    this.seekAt = Math.min(this.total(), this.seekAt);
    if (reshaped) this.touched();
    else {
      this.emit();
      this.notifyProjectChanged();
    }
    this.loopWanted = want && !sameLoop(this.loop, want) ? { want, got: this.loop, tempo: this.tempo } : null;
  }

  /**
   * クリックを積む時計: オーディオ時計の `at` にタイムラインの `pos` を通る。
   * 鳴らさないとき（OFF・再生も録音もしていない）は null。
   *
   * - 再生中は、聴いている音と同じ時計（`play()` が予約した `startedAt` と `seekAt`）。
   *   ループの折り返しやシークは `halt` → `play` で予約し直すので、この2つが変わり、
   *   それを見てクリックも積み直される。
   * - 再生していない録音（トラックが 0 本・再生位置が末尾・曲の終わりを越えた）は、
   *   `play()` が何も始めないので再生の時計が無い（`now()` は進まない）。このときは
   *   録音の時計を使う: 仮クリップを置く位置 `take.at` と、そこに着く時刻 `recT0`。
   *   録ったテイクはこの位置に置かれるので、クリックは小節線の上に録れる。
   */
  private clickClock(): ClickClock | null {
    const ctx = this.ctx;
    if (!this.metroOn || !ctx) return null;
    /* 止める操作をしてから停止イベントが届くまでの間（`rec` はまだ残っている）は、
       もう録っていないものとして扱う。ここで積むと、止めた直後に 1 つ鳴る。 */
    const recording = this.rec !== null && this.take !== null && this.rec.recorder.state === "recording";
    /* 拍の数え方は小節・拍の表示（#211）と同じ所から取る。拍は拍子の分母の音符（#219）。 */
    const { beatsPerBar, stepsPerBeat } = this.meter();
    /* テンポトラック（#216）は並びのまま渡す（同じ並びのあいだは同じ配列なので、予約を
       積み直すかどうかの比べ方は数と同じ）。点が 1 つなら今までどおり数。 */
    const base = { ctx, bpm: isSingle(this.tempo) ? this.tempo[0].bpm : this.tempo, beatsPerBar, stepsPerBeat };
    if (this.playing) {
      const dur = this.total();
      /* 録音は曲の終わりを越えても同じ時計で続く（#147）ので、そこで切らない。
         ループ中は区間の終わりまで——その先は次の周の頭として積み直す。 */
      const end = this.looping ? loopEnd(this.loop, dur) : recording ? Number.POSITIVE_INFINITY : dur;
      return { ...base, at: this.startedAt, pos: this.seekAt, end };
    }
    if (recording && this.take) {
      return { ...base, at: this.recT0, pos: this.take.at, end: Number.POSITIVE_INFINITY };
    }
    return null;
  }

  /**
   * 状態が変わったら、メトロノームの予約を合わせ直す。`emit()` から呼ぶので、再生・
   * 停止・シーク・ループ・テンポ・録音の開始と終了のどれも通る（経路ごとに呼ぶと、
   * 呼び忘れた所で「止めたのに鳴り続ける」になる）。
   *
   * **その場では合わせず、いまの同期処理が終わってから 1 回だけ**にする。シークや
   * ループの折り返しは `halt()` → `play()` と続けて `emit()` する。間の「再生して
   * いないが録音は回っている」一瞬を見ると、録音の時計（＝直前の再生と同じ時計で、
   * 終わりだけが無い）で区間の終わりちょうどの拍が積まれる。その拍は数 ms 過去なので
   * すぐ鳴り出し、直後の `play()` では捨てられない——サイクル録音の折り返しごとに、
   * 周の頭の 60ms 手前で余計な 1 つが鳴った（e2e/metronome.spec.ts の回帰テスト）。
   * 途中の状態は見ず、落ち着いた状態だけを見る。
   */
  private syncMetronome(): void {
    if (this.metroQueued) return;
    this.metroQueued = true;
    queueMicrotask(() => {
      this.metroQueued = false;
      this.metro.sync();
    });
  }

  setPxPerSec(v: number): void {
    this.pxPerSec = v;
    for (const t of this.tracks) for (const c of t.clips) c.peaks = null;
    this.emit();
  }

  /* ── クリップの移動 ────────────────────────────────────────────────── */

  /** ドラッグ中のクリップ。 */
  private clipOf(id: string, clipId: string): { t: Track; c: Clip } | null {
    const t = this.find(id);
    const c = t?.clips.find((x) => x.id === clipId);
    return t && c ? { t, c } : null;
  }

  /** ドラッグの最初の 1 回の前に、掴む前の並びを控える（#251。`grabbed` のコメント）。 */
  private grab(t: Track): void {
    if (this.grabbed?.track !== t) this.grabbed = { track: t, state: clipsState(t) };
  }

  /**
   * ドラッグを離したとき（`commitOffset` / `commitTrim` / `commitFade`）に、掴む前の
   * 並び → 離した並びを履歴に 1 件積む（#251）。途中の値は積まない。
   */
  private recordClip(t: Track, label: string): void {
    const before = this.grabbed?.track === t ? this.grabbed.state : null;
    this.grabbed = null;
    if (before) this.recordClips(t, label, before);
  }

  /**
   * クリップの並びの編集（移動・トリム・フェード・分割・クリップの削除・テイクの切り替え）を
   * 履歴に 1 件積む（#251 / #255）。`before` は編集の前の控え。何も変わっていなければ積まない。
   * 戻す / やり直すは控えた並びをそのまま書き戻す（`putClips`）。`says` を渡すと、戻した
   * ときのログの文をそれで出す（テイクの切り替え）。
   */
  private recordClips(t: Track, label: string, before: ClipsState, says?: () => string): void {
    this.grabbed = null;
    const after = clipsState(t);
    if (sameClips(before, after)) return;
    const put = (s: ClipsState): boolean => {
      if (!this.tracks.includes(t)) return false;
      /* 控えたソースが今もトラックに居ること（テイクの削除は履歴の上で必ず先に戻る）。 */
      if (!s.every((x) => t.sources.includes(x.source))) return false;
      if (says) this.needTakeFree(t);
      this.putClips(t, s, says);
      return true;
    };
    this.history.push({ label, says: says !== undefined, undo: () => put(before), redo: () => put(after) });
  }

  /**
   * 控えたクリップの並びを書き戻す。ストレッチ待ちのソース（控えた後に設定が変わり、
   * 等倍へ戻された）があれば、掛け終えてから書く（`settle` で数える）。
   */
  private putClips(t: Track, s: ClipsState, says?: () => string): void {
    const waiting = [...new Set(s.map((x) => x.source))].filter((k) => this.awaitsStretch(t, k));
    const done = () => {
      this.putClipsNow(t, s);
      /* 置き場所でテンポが変わるドラム / 打ち込み（#216）は、戻した位置のテンポで作り直す
         （`commitOffset` と同じ）。動かした先のテンポの音のまま残さない。 */
      this.retimePatterns();
      this.rebuildIfPlaying();
      if (says) this.message = says();
      this.touched();
    };
    if (!waiting.length) {
      done();
      return;
    }
    this.settle(
      (async () => {
        for (const k of waiting) {
          // oxlint-disable-next-line no-await-in-loop
          if (!(await this.stretchSource(t, k))) return;
        }
        if (this.tracks.includes(t)) done();
      })(),
    );
  }

  /**
   * 控えた並びをその場で書く。控えた後に音が作り直されて全長が変わっていたら、今の全長
   * との比で伸縮してから書く（`ClipState.len`）。作り直しが「予約されただけでまだ載って
   * いない」ときもこれで合う: 今の（古い）全長に合わせて書いた値を、後から載る作り直しが
   * `refit` で同じ比だけ伸縮し直す。開始位置はタイムライン上の秒なので動かさない。
   */
  private putClipsNow(t: Track, s: ClipsState): void {
    const keep = new Set(s.map((x) => x.clip));
    for (const c of t.clips) if (!keep.has(c)) this.stopClip(c);
    t.clips = s.map(({ clip, source, place, len }) => {
      clip.source = source;
      const now = source.buf.duration;
      const fit = (v: number) => rescaleSeconds(v, len, now);
      const trimStart = clamp(fit(place.trimStart), 0, Math.max(0, now - MIN_CLIP));
      const trimEnd = clamp(fit(place.trimEnd), Math.min(now, trimStart + MIN_CLIP), now);
      const eff = trimEnd - trimStart;
      const fadeIn = clamp(fit(place.fadeIn), 0, eff);
      putPlace(clip, { offset: Math.max(0, place.offset), trimStart, trimEnd, fadeIn, fadeOut: clamp(fit(place.fadeOut), 0, Math.max(0, eff - fadeIn)) });
      return clip;
    });
    if (this.selectedClipId !== null && !t.clips.some((c) => c.id === this.selectedClipId) && this.selectedId === t.id) {
      this.selectedClipId = null;
    }
  }

  /**
   * ドラッグ中に呼ぶ。スナップ後の値を返すので、呼び出し側はそれで DOM を
   * 直に動かす（trimTo と同じ形。再描画はしない）。`snap: false`
   * （Shift ドラッグ）で素通しになる。
   */
  nudgeOffset(id: string, clipId: string, offset: number, snap = true): { offset: number; snapped: boolean } | null {
    const hit = this.clipOf(id, clipId);
    if (!hit) return null;
    const { t, c } = hit;
    this.grab(t);
    const raw = Math.max(0, offset);
    if (!snap) {
      c.offset = raw;
      return { offset: raw, snapped: false };
    }
    /* しきい値はピクセルで持つ。ズームインするほど精密になる。 */
    /* 他クリップの端と 0 秒には左右どちらの端も、拍の格子には左端だけを合わせる
       （理由は snapMove）。 */
    const r = snapMove(
      raw,
      c.trimEnd - c.trimStart,
      this.snapTargets(c),
      this.gridTargets(raw),
      SNAP_PX / this.pxPerSec,
    );
    c.offset = r.offset;
    return { offset: r.offset, snapped: r.snapped !== null };
  }

  /**
   * スナップ点: 0 秒と、自分以外のクリップの開始・終端（実効長）。同じトラックの
   * 別のクリップ（分割した片割れ）も含む（#255）。移動・トリム・ループ区間（#88）で
   * 共有する。`self` が null なら全クリップ。
   */
  private snapTargets(self: Clip | null): number[] {
    const targets = [0];
    for (const x of this.tracks) {
      for (const c of x.clips) {
        if (c === self) continue;
        targets.push(c.offset, endOf(c));
      }
    }
    return targets;
  }

  /**
   * 拍の格子（#212）のうち、`at`（動かしている端・タイムライン上の秒）の近くにある線。
   * トリムとループ範囲は `snapTargets` の候補に足して同じ `snapEdge` に通し、移動は
   * 左端だけを合わせる（`snapMove`）。格子とクリップの端が両方しきい値内なら、近い方が勝つ。
   *
   * 細かさはズームで決まる（`snapGridSec`: ルーラーの小節表示に見える一番細かい線）。
   * ルーラーが時間表示でも効く。スナップ OFF のときは空。
   */
  private gridTargets(at: number): number[] {
    if (!this.gridSnap) return [];
    const meter = this.meter();
    const steps = snapGridSteps(this.pxPerSec, meter);
    /* テンポトラックがあれば、吸い付く幅はいちばん詰まる区間（`sixteenthSec`）で決める。 */
    const unit = sixteenthSec(meter);
    const reach = gridReachSec(steps * unit, SNAP_PX / this.pxPerSec);
    /* 線の時刻は「ステップ番号 × 16 分の秒」で出す。ルーラーの線・小節の頭と同じ式（#219）。
       テンポトラック（#216）があれば区間ごとの間隔（`secAtStep`）。 */
    return gridTargetsNear(at, meter.tempo ?? unit, reach, steps);
  }

  /** ドラッグを離したときに呼ぶ。ここで初めて React と再生を組み直す。 */
  commitOffset(id: string, clipId: string): void {
    const hit = this.clipOf(id, clipId);
    if (!hit) return;
    const { t, c } = hit;
    this.recordClip(t, `クリップの移動（${t.name}）`);
    this.say(`${t.name} の開始位置: ${c.offset.toFixed(2)}s`);
    /* テンポトラックのある曲では、ドラム / 打ち込みは置かれた位置のテンポで鳴る（#216）。
       違うテンポの所へ動かしたら作り直す（同じなら何もしない）。 */
    this.retimePatterns();
    this.rebuildIfPlaying();
    this.touched();
  }

  /* ── トリム ────────────────────────────────────────────────────────── */

  /**
   * 端のドラッグ中に呼ぶ。クランプ後の値を返すので、呼び出し側はそれで
   * DOM を直に動かす（再描画はしない）。左端は offset が連動する。
   * `snap: false`（Shift ドラッグ）で吸着を切る——移動（nudgeOffset）と同じ流儀。
   */
  trimTo(
    id: string,
    clipId: string,
    edge: "start" | "end",
    sec: number,
    snap = true,
  ): { offset: number; trimStart: number; duration: number; snapped: boolean } | null {
    const hit = this.clipOf(id, clipId);
    if (!hit) return null;
    const { t, c } = hit;
    this.grab(t);
    const span = { offset: c.offset, trimStart: c.trimStart, trimEnd: c.trimEnd };

    /* `sec` はバッファ内の時刻、スナップ点はタイムライン上の時刻なので変換する。
       `timeline = offset + (sec - trimStart)` は、左端（offset が連動して動く）でも
       右端でも同じ形になる。 */
    const toTimeline = (v: number) => span.offset + (v - span.trimStart);
    let want = sec;
    let point: number | null = null;
    if (snap) {
      const at = toTimeline(sec);
      const targets = [...this.snapTargets(c), ...this.gridTargets(at)];
      const r = snapEdge(at, targets, SNAP_PX / this.pxPerSec);
      point = r.snapped;
      if (point !== null) want = sec + (r.at - toTimeline(sec));
    }

    const next = edge === "start" ? trimStartTo(span, want) : trimEndTo(span, c.source.buf.duration, want);
    if (next.trimStart !== c.trimStart || next.trimEnd !== c.trimEnd || next.offset !== c.offset) {
      c.trimStart = next.trimStart;
      c.trimEnd = next.trimEnd;
      c.offset = next.offset;
      c.peaks = null;
    }

    /* 最短長（MIN_CLIP）やバッファ全長に阻まれてスナップ点まで届かないことがある。
       届いていないのに枠を光らせると嘘になるので、クランプ後の実際の端で判定する。 */
    const landed = edge === "start" ? c.offset : endOf(c);
    const snapped = point !== null && Math.abs(landed - point) < 1e-6;

    return {
      offset: c.offset,
      trimStart: c.trimStart,
      duration: c.trimEnd - c.trimStart,
      snapped,
    };
  }

  /** トリムのドラッグを離したときに呼ぶ。 */
  commitTrim(id: string, clipId: string): void {
    const hit = this.clipOf(id, clipId);
    if (!hit) return;
    const { t, c } = hit;
    this.recordClip(t, `トリム（${t.name}）`);
    this.say(
      `${t.name} をトリム: 実効 ${(c.trimEnd - c.trimStart).toFixed(2)}s（頭 ${c.trimStart.toFixed(2)}s）`,
    );
    this.rebuildIfPlaying();
    this.touched();
  }

  /* ── エフェクト ────────────────────────────────────────────────────── */

  toggleFxPanel(id: string): void {
    if (this.listeningPlan === null) this.cancelComparison();
    this.fxId = this.fxId === id ? null : id;
    /* 開いたパネルと選択を食い違わせない（#79）。閉じるときは選択に触らない。 */
    if (this.fxId) this.selectedId = id;
    this.emit();
  }

  /**
   * ピッチ解析用に、ループ区間とトラックが重なる所の PCM を写す。クリップが複数あれば
   * （#255）、区間の頭から最初に重なるクリップの中だけ。
   */
  copyPitchPhrase(id: string) {
    const t = this.find(id);
    const loop = this.loop;
    if (!t || !loop) return null;
    const c = earliest(t.clips.filter((x) => endOf(x) > loop.start && x.offset < loop.end));
    if (!c) return null;
    const start = Math.max(loop.start, c.offset);
    const end = Math.min(loop.end, start + MAX_PITCH_SECONDS, endOf(c));
    if (end <= start) return null;
    const buf = c.source.buf;
    const sampleRate = buf.sampleRate;
    const first = Math.round((start - c.offset + c.trimStart) * sampleRate);
    const last = Math.round((end - c.offset + c.trimStart) * sampleRate);
    // A phase-inverted stereo recording can cancel if summed. Analyze its strongest channel.
    let strongest = 0, bestEnergy = -1;
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const data = buf.getChannelData(ch);
      let energy = 0;
      for (let i = first; i < Math.min(last, data.length); i += 8) energy += data[i] ** 2;
      if (energy > bestEnergy) { strongest = ch; bestEnergy = energy; }
    }
    return { pcm: buf.getChannelData(strongest).slice(first, last), sampleRate, start };
  }

  private clearRoom(t: Track): void {
    t.roomSend?.disconnect();
    t.roomSend = null;
  }

  private syncRoom(t: Track): void {
    if (t.fx.room <= 0 || t.gain.gain.value === 0) {
      this.clearRoom(t);
    } else if (t.roomSend) {
      t.roomSend.gain.value = t.fx.room;
    } else {
      /* 取り出し口は FX の配列の末尾、戻し先は pan。#241 で配列の出力を音量ノードに
         変えるときは、戻し先も同じノードに揃える（`wireFx` の申し送りを参照）。 */
      t.roomSend = connectRoom(this.audio(), t.fxWire?.tail ?? t.gain, t.pan, t.fx.room);
    }
  }

  setRoom(id: string, amount: number): void {
    const t = this.find(id);
    if (!t) return;
    this.recordFx({ kind: "track", id }, "リバーブ", () => this.setRoom(id, amount), "room");
    this.writeMixValues([{ track: t, room: clamp(amount, 0, 1) }]);
  }

  /**
   * gain と pan の間に fx.chain を張る（張ってあれば張り直す）。組み方は
   * 書き出しと同じ `insertFxChain`。
   *
   * #241（フェーダーを FX の後ろへ: `source → fade → FX の配列 → 音量 → pan`）への
   * 申し送り。ここと `bounce.ts` の入力・出力ノードを差し替えるだけでは足りない:
   * - **FX の入力にする常設ノードが要る。** 今の入力は常設の `t.gain`（音量）だが、
   *   その前にあるのは再生のたびに作られるノード（`t.src` / `t.fade`）だけ。配列の
   *   入口になる常設ノードを 1 つ足し、再生ごとのノードはそこへ繋ぐ
   * - **Room の戻し先も移す。** `syncRoom` は配列の末尾から取って `t.pan` へ戻している。
   *   出力を音量ノードに変えたら、Room の戻し先も音量ノードにしないと、Room だけが
   *   フェーダーを通らなくなる（`bounce.ts` も同じ）
   * - ミュート / ソロは `t.gain` を 0 にして実現している（`balance`）。`syncRoom` の
   *   「音量 0 なら Room を外す」もそれに依っている
   */
  private wireFx(t: Track): void {
    t.fxWire?.disconnect();
    t.fxWire = insertFxChain(this.audio(), t.gain, t.pan, t.fx.chain, { units: t.fxUnits, keepFlat: true });
  }

  /** 配列の形が変わった（ON / OFF・追加・削除・並べ替え）ときの繋ぎ直し。 */
  private rewireFx(t: Track): void {
    /* Room は配列の末尾から取っているので、末尾が変わる前に外して張り直す。 */
    this.clearRoom(t);
    this.wireFx(t);
    if (this.playing) this.syncRoom(t);
  }

  /**
   * 編集対象（`FxTarget`）から、その FX の配列・ノード・繋ぎ直しを引く。
   * setter はここを通すので、対象の種類が増えても setter は増えない。
   */
  private fxHost(target: FxTarget): { chain: FxItem[]; units: Track["fxUnits"]; rewire(): void } | null {
    const t = this.find(target.id);
    return t ? { chain: t.fx.chain, units: t.fxUnits, rewire: () => this.rewireFx(t) } : null;
  }

  /**
   * エフェクトのパラメータを 1 つ動かす。ノードの値を直に書くだけで繋ぎ直さない
   * ので、再生中でも途切れずに即座に効く。
   */
  setFxParam(target: FxTarget, fxId: string, key: string, v: number): void {
    const host = this.fxHost(target);
    const item = host?.chain.find((x) => x.id === fxId);
    if (!host || !item || !Object.hasOwn(item.params, key)) return;
    this.recordFx(target, fxLabel(item), () => this.setFxParam(target, fxId, key, v), `${fxId}:${key}`);
    (item.params as Record<string, number>)[key] = v;
    host.units.get(fxId)?.set(item);
    this.touched();
  }

  /**
   * 対象のコンプのいまのゲインリダクション（dB・0 以下にするのは表示側の `grReading`）。
   * 停止中・コンプが OFF・コンプが無いときは 0（#247）。毎フレーム読む値なので
   * スナップショットには入れず、`onFrame` の中で呼ぶ。OFF のノードは線から外れて
   * いても最後の値を持ったままなので、ノードの値ではなく on を見て 0 にする。
   */
  compReduction(target: FxTarget): number {
    if (!this.playing) return 0;
    const host = this.fxHost(target);
    const comp = host && findFx(host.chain, "comp");
    if (!host || !comp?.on) return 0;
    return host.units.get(comp.id)?.reduction?.() ?? 0;
  }

  /** エフェクトの ON/OFF。素通しを保証するため、OFF は配線ごと外す。 */
  toggleFx(target: FxTarget, fxId: string): void {
    const host = this.fxHost(target);
    const item = host?.chain.find((x) => x.id === fxId);
    if (!host || !item) return;
    this.recordFx(target, `${fxLabel(item)}の ON / OFF`, () => this.toggleFx(target, fxId));
    item.on = !item.on;
    host.rewire();
    this.touched();
  }

  /**
   * FX の変更を履歴に 1 件積む（#251）。FX のセッターの入口（値を書く前）で呼ぶ。
   * 控えるのは**変更前の fx まるごと**（Room と配列）で、戻すときは `applyFx` で
   * 書き戻す——配列の本数・順番・種類が変わる操作（追加・削除・並べ替え）でも、
   * `insertFxChain` が id ごとにノードを作り直して張り直す。やり直しは同じセッターを
   * もう一度呼ぶ（`again`）。どのつまみかをここは知らない。
   * `slider` はスライダーのとき、つまみを見分ける名前（FX の id とパラメータ名。
   * 同じ種類が 2 つ並んでも別の 1 件になる）。離すまでを 1 件にまとめる。
   */
  private recordFx(target: FxTarget, label: string, again: () => void, slider?: string): void {
    const t = this.find(target.id);
    if (!t) return;
    const before = structuredClone(t.fx);
    const id = t.id;
    const undo = () => {
      const now = this.find(id);
      if (!now) return;
      this.applyFx(now, before);
      /* applyFx はデータと配線まで。リバーブの送りと保存の通知はここで。 */
      this.balance();
      this.syncRoom(now);
      this.touched();
    };
    /* スライダーを引いて元の値で離したら残さない。形を知らずに済むよう、丸ごと比べる。 */
    const was = JSON.stringify(before);
    this.record(
      `${label}（${t.name}）`,
      undo,
      again,
      slider === undefined ? undefined : `fx:${id}:${slider}`,
      () => JSON.stringify(t.fx) === was,
    );
  }

  /**
   * 復元した fx を今の実装の範囲にクランプして、データとノードの両方へ
   * 反映する。データを代入するだけではノードに乗らないので必ずここを通す。
   */
  private applyFx(t: Track, fx: FxMeta): void {
    t.fx.room = clamp(fx.room ?? 0, 0, 1);
    t.fx.chain = normalizeFxChain(fx.chain);
    this.rewireFx(t);
  }

  /* ── フェード ──────────────────────────────────────────────────────── */

  /** フェードハンドルのドラッグ中に呼ぶ。クランプ後の値を返す（DOM 直書き用）。 */
  fadeTo(id: string, clipId: string, edge: "in" | "out", sec: number): { fadeIn: number; fadeOut: number } | null {
    const hit = this.clipOf(id, clipId);
    if (!hit) return null;
    const { t, c } = hit;
    this.grab(t);
    const eff = c.trimEnd - c.trimStart;
    if (edge === "in") c.fadeIn = clamp(sec, 0, Math.max(0, eff - c.fadeOut));
    else c.fadeOut = clamp(sec, 0, Math.max(0, eff - c.fadeIn));
    return { fadeIn: c.fadeIn, fadeOut: c.fadeOut };
  }

  /** フェードのドラッグを離したときに呼ぶ。 */
  commitFade(id: string, clipId: string): void {
    const hit = this.clipOf(id, clipId);
    if (!hit) return;
    const { t, c } = hit;
    this.recordClip(t, `フェード（${t.name}）`);
    this.say(
      `${t.name} のフェード: イン ${c.fadeIn.toFixed(2)}s / アウト ${c.fadeOut.toFixed(2)}s`,
    );
    this.rebuildIfPlaying();
    this.touched();
  }

  /**
   * 再生中にクリップの形が変わったら、位置を保ったままソースを組み直す。
   *
   * **録音中は組み直さない**（#173）。組み直すと再生だけが予約ぶん（約 60ms）
   * 止まり、止まらずに回っている録音が、聴いている音からそのぶんずれる。
   * 編集を重ねれば回数ぶん積み上がり、録ったテイクには直せない形で残る。
   * 見送ったぶんは、録音が終わったとき（`landRecording`）にまとめて組み直す。
   * その間、編集した内容は画面には出るが、音には録音が終わるまで出ない——
   * 一時的な食い違いと、テイクに残るずれなら、前者を取る。
   *
   * シークとループの折り返しはここを通らない（どちらも再生位置そのものを
   * 動かす操作で、見送ると操作が効かなくなる）。
   */
  private rebuildIfPlaying(): void {
    if (!this.playing) return;
    if (this.rec) {
      this.rebuildDeferred = true;
      return;
    }
    const at = this.now();
    this.halt(true);
    this.seekAt = at;
    this.play();
  }

  /* ── タイムストレッチ / ピッチシフト（#25） ───────────────────────── */

  toggleStretchPanel(id: string): void {
    this.stretchId = this.stretchId === id ? null : id;
    /* 開いたパネルと選択を食い違わせない（#76 と同じ扱い）。 */
    if (this.stretchId) this.selectedId = id;
    this.emit();
  }

  /**
   * ストレッチ結果をトラックに載せる（`bufs` はソース → 掛けた後のバッファ。クリップが
   * 使っているソースの全部）。`rescale` の意味は `refit` を参照。
   */
  private putStretched(
    t: Track,
    bufs: Map<Source, AudioBuffer>,
    params: StretchParams | null,
    rescale: boolean,
  ): void {
    /* 設定はテイク間で共通（#162）。変わったら、使っていないテイクに掛かっている
       古い設定のぶんは捨てて等倍へ戻す。掛け直しは次に使うときでよい——
       聴かないテイクまで毎回計算すると、テイクの数だけ待たされる。録った位置と
       丸ごと使うときの置き方は等倍の秒で持っているので、戻しても直すものは無い。 */
    const cur = t.stretch;
    if (cur?.tempo !== params?.tempo || cur?.semitones !== params?.semitones) {
      for (const k of t.sources) if (!bufs.has(k) && k.buf !== k.rawBuf) k.buf = k.rawBuf;
    }
    refit(t, bufs, rescale);
    t.stretch = params;
  }

  /**
   * 使っていない・これから使うソースを、トラックのストレッチ設定に合わせる（#162）。
   * 等倍のトラックと、もう掛かっているソースは何もしない。待っている間に設定が
   * 変わった・トラックが消えたときは false（古い設定の音を載せない）。
   */
  private async stretchSource(t: Track, take: Source): Promise<boolean> {
    const params = t.stretch;
    if (!params || take.buf !== take.rawBuf) return true;
    const id = t.id;
    const gen = (this.stretchGen.get(id) ?? 0) + 1;
    this.stretchGen.set(id, gen);
    this.stretching.add(id);
    this.report(`${t.name} — テイクに ${this.stretchLabel(params)} を掛けています…`);
    try {
      const { buf } = await stretchInWorker(this.audio(), take.rawBuf, params);
      if (gen !== this.stretchGen.get(id) || !this.tracks.includes(t)) return false;
      refit(t, new Map([[take, buf]]), true);
      return true;
    } finally {
      if (gen === this.stretchGen.get(id)) {
        this.stretching.delete(id);
        this.emit();
      }
    }
  }

  stopTrackPitchPreview(id: string): void {
    if (this.listeningPlan === `track-pitch-${id}`) this.cancelComparison();
  }

  async previewTrackPitch(id: string, semitones: number): Promise<void> {
    const track = this.find(id);
    if (!track || this.exporting || this.stretching.has(id)) return;
    this.cancelComparison();
    this.halt();
    this.stopAudition();
    const ctx = this.audio();
    const cursor = this.now();
    /* 試聴するクリップ（#255）: 区間の頭か再生位置にかかっているもの、無ければ先頭。 */
    const c = track.clips[clipAt(track.clips, this.loop?.start ?? cursor)] ?? earliest(track.clips);
    if (!c) throw new Error("トラックと重なる試聴区間を選んでください。");
    const endOfClip = endOf(c);
    const start = Math.max(c.offset, this.loop?.start ?? (cursor < endOfClip ? cursor : c.offset));
    const end = Math.min(endOfClip, this.loop?.end ?? endOfClip, start + 5);
    if (end - start < 1 / ctx.sampleRate) throw new Error("トラックと重なる試聴区間を選んでください。");

    const controller = new AbortController();
    this.pitchPreview = controller;
    this.listeningPlan = `track-pitch-${id}`;
    this.compare = "preparing";
    this.emit();
    try {
      // Resume inside the input gesture. Coalesce repeated half-step changes before copying PCM.
      await Promise.all([ctx.resume(), new Promise(resolve => setTimeout(resolve, 180))]);
      controller.signal.throwIfAborted();
      const local = c.trimStart + start - c.offset;
      const original = slicePhrase(ctx, c.source.buf, local, end - start);
      const params = normalizeStretch({ tempo: track.stretch?.tempo ?? 1, semitones });
      const raw = slicePhrase(ctx, c.source.rawBuf, local * params.tempo, (end - start) * params.tempo);
      const candidate = isIdentity(params) ? raw : (await stretchInWorker(ctx, raw, params, controller.signal)).buf;
      controller.signal.throwIfAborted();
      if (!this.monitor) return;
      const gain = track.vol * this.masterVol * (track.bus ? this.busVol[track.bus] : 1);
      this.comparison = playComparison(ctx, this.monitor, { buffers: [original, candidate], gains: [gain, gain] });
      this.switchComparison("B");
    } catch (error) {
      if (controller.signal.aborted) return;
      this.cancelComparison();
      throw error;
    }
  }

  async previewGroupPitch(ids: string[], delta: number, signal: AbortSignal) {
    const revision = this.mixPlans.inspect().revision;
    const total = this.total();
    const cursor = this.now();
    const start = this.loop?.start ?? (cursor < total ? cursor : 0);
    const end = Math.min(this.loop?.end ?? total, start + MAX_COMPARE_SECONDS);
    if (end - start < 1 / this.audio().sampleRate) throw new Error("試聴できる範囲を選んでください。");
    const check = () => {
      signal.throwIfAborted();
      this.mixPlans.check(revision);
    };
    const idle = () => {
      const busy = this.tracks.find(t => ids.includes(t.id) && (this.stretching.has(t.id) || this.patternEdits.has(t)));
      if (busy) throw new Error(busy.name + " の編集が完了してから試してください。");
    };
    idle();
    const { candidate, before, after } = await prepareGroupPitch(this.audio(), this.tracks, ids, delta, signal, check);
    check();
    const commit = (states: PitchState[]) => {
      idle();
      for (const { track, bufs, stretch } of states) this.putStretched(track, bufs, stretch, false);
      this.rebuildIfPlaying();
      this.touched();
    };
    return this.mixPlans.prepare(
      revision,
      { start, end },
      candidate,
      () => commit(after),
      () => commit(before),
      "まとめて移調の採用",
    );
  }

  /** 「テンポ 0.75x / ピッチ +2半音」のような表示。ログとテレメトリで共有する。 */
  private stretchLabel(p: StretchParams): string {
    const semi = p.semitones === 0 ? "±0" : `${p.semitones > 0 ? "+" : ""}${p.semitones}`;
    return `テンポ ${p.tempo}x / ピッチ ${semi}半音`;
  }

  /**
   * トラックにタイムストレッチ / ピッチシフトをかける（#25）。
   *
   * かけ直しは必ず `rawBuf`（読み込んだままの音）から。かかった音に重ねると
   * 戻せなくなるうえ、回数ぶん音が痩せる。等倍に戻すときは WASM を回さずに
   * `rawBuf` を指し直すだけ。
   */
  async setStretch(id: string, params: StretchParams): Promise<void> {
    const t = this.find(id);
    if (!t) return;
    /* stretchTrack の文はパターン編集の後ろで待ってから出ることもあり、完了の文は
       必ず await の後なので全部 report()。操作した時点でここで終える（#192）。 */
    this.endUndo();
    if (t.roll || t.drums) {
      this.pendingRollChanges.delete(t);
      this.pendingDrumChanges.delete(t);
      return this.queuePatternEdit(t, () => this.stretchTrack(t, params));
    }
    return this.stretchTrack(t, params);
  }

  private async stretchTrack(t: Track, params: StretchParams): Promise<void> {
    const id = t.id;
    const next = normalizeStretch(params);
    const cur = t.stretch ?? { tempo: 1, semitones: 0 };
    if (next.tempo === cur.tempo && next.semitones === cur.semitones) return;

    /* 連打されると古い結果が後から返ることがあるので、最後の1回だけ採る。 */
    const gen = (this.stretchGen.get(id) ?? 0) + 1;
    this.stretchGen.set(id, gen);

    if (isIdentity(next)) {
      /* 進行中の計算（別の比率・テイクの掛け直し）は上で世代を進めたので結果を
         捨てる。その後始末は世代が合わず走らないため、表示はここで消す——
         消さないと「計算中」のまま残り、テイクの操作も塞がる（#162）。 */
      this.stretching.delete(id);
      this.putStretched(t, new Map(usedSources(t).map((k) => [k, k.rawBuf])), null, true);
      this.report(`${t.name} — 等倍に戻しました。`);
      this.rebuildIfPlaying();
      this.touched();
      return;
    }

    const ctx = this.audio();
    this.stretching.add(id);
    this.report(`${t.name} — ${this.stretchLabel(next)} を計算中…`);
    this.emit();
    try {
      if (ctx.state === "suspended") await ctx.resume();
      if (gen !== this.stretchGen.get(id) || !this.tracks.includes(t)) return;
      /* クリップが使っているソースに全部掛ける（#255。分割したクリップは同じソースを指すので
         1 回ぶん）。使っていないソースは次に使うときに掛かる（`stretchSource`）。 */
      const bufs = new Map<Source, AudioBuffer>();
      let ms = 0;
      let rawSec = 0;
      for (const k of usedSources(t)) {
        // oxlint-disable-next-line no-await-in-loop
        const r = await stretchInWorker(ctx, k.rawBuf, next);
        /* 古い世代・消えたトラックの結果は捨てる（表示中の音を勝手に差し替えない）。 */
        if (gen !== this.stretchGen.get(id) || !this.tracks.includes(t)) return;
        bufs.set(k, r.buf);
        ms += r.ms;
        rawSec += k.rawBuf.duration;
      }
      /* 待っている間にクリップの並びが変わり、掛けていないソースを使うようになっていたら、
         古い並びの結果は載せない（次の操作で掛け直す）。 */
      if (usedSources(t).some((k) => !bufs.has(k))) return;
      this.putStretched(t, bufs, next, true);
      const rate = ms > 0 ? rawSec / (ms / 1000) : 0;
      this.telemetry.stretch = `${this.stretchLabel(next)} / ${rawSec.toFixed(1)}s → ${ms.toFixed(0)}ms（実時間の約${Math.round(rate)}倍速）`;
      const len = t.clips.reduce((n, c) => n + lengthOf(c), 0);
      this.report(
        `${t.name} — ${this.stretchLabel(next)} / ${len.toFixed(2)}s（ストレッチ ${ms.toFixed(0)}ms）`,
      );
      this.rebuildIfPlaying();
      this.touched();
    } catch (err) {
      this.report(
        `${t.name} のストレッチに失敗しました（${err instanceof Error ? err.message : String(err)}）`,
      );
    } finally {
      /* 後から来た古い世代の後始末で、進行中の表示を消さない。 */
      if (gen === this.stretchGen.get(id)) {
        this.stretching.delete(id);
        this.emit();
      }
    }
  }

  /* ── トランスポート ────────────────────────────────────────────────── */

  total(): number {
    return this.tracks.reduce((m, t) => t.clips.reduce((n, c) => Math.max(n, c.offset + this.lengthOf(t, c)), m), 0);
  }

  /**
   * クリップの長さ（秒）。テンポや拍子を変えた直後、ドラム / 打ち込みの作り直しが載る
   * までは、トリムが前の値のまま残っている（#214 / #219）。位置とループ区間はもう
   * 新しいテンポの秒へ動いている（#215）ので、長さも載った後の値で数える。古い長さの
   * まま全長を出すと、動かしたばかりのループ区間や再生位置が「全長の外」として
   * 切り詰められ、戻らなくなる。先読みは保存（`projectMetaOf`）と同じ `settledTrim`。
   */
  private lengthOf(t: Track, c: Clip): number {
    const s = settledTrim(t, c, t.patternTempo && this.neededTempo(t), this.timeSig);
    return s.trimEnd - s.trimStart;
  }

  now(): number {
    if (!this.playing || !this.ctx) return this.seekAt;
    /* play() は音を少し先（startedAt）に予約するので、鳴り出すまでの間は
       currentTime - startedAt が負になる。そのまま返すとプレイヘッドが seekAt より
       手前（ズーム最大で十数 px 左、0 秒からなら表示範囲の外）に描かれ、追従（#154）
       が見ている位置もぶれる。鳴り出すまでは seekAt に留める。 */
    return Math.min(this.total(), this.seekAt + Math.max(0, this.ctx.currentTime - this.startedAt));
  }

  isPlaying(): boolean {
    return this.playing;
  }

  private stopSrc(t: Track): void {
    for (const c of t.clips) this.stopClip(c);
  }

  /** クリップの再生ノードを止めて外す（#255。クリップごとに 1 つずつ持つ）。 */
  private stopClip(c: Clip): void {
    if (c.fade) {
      try {
        c.fade.disconnect();
      } catch {
        /* 既に切れている */
      }
      c.fade = null;
    }
    if (!c.src) return;
    try {
      c.src.stop();
      c.src.disconnect();
    } catch {
      /* 既に止まっている */
    }
    c.src = null;
  }

  play(): void {
    this.cancelComparison();
    this.stopAudition();
    if (!this.tracks.length) return;
    const ctx = this.audio();
    if (ctx.state === "suspended") void ctx.resume();
    const at = ctx.currentTime + 0.06;
    this.startedAt = at;
    for (const t of this.tracks) {
      this.stopSrc(t);
      this.clearRoom(t);
      /* 録り直しの録音先は、録音が終わるまで鳴らさない（#164）。 */
      if (t === this.recTarget) continue;
      this.syncRoom(t);
      /* クリップごとに AudioBufferSourceNode を 1 つ（#255）。どこから鳴らすかは書き出しと
         同じ `clipPlays` が決める。同じソースを指すクリップは同じバッファを読むだけなので、
         PCM は増えない。 */
      for (const p of clipPlays(t.clips, this.seekAt)) {
        const c = t.clips[p.index];
        const eff = c.trimEnd - c.trimStart;
        const s = ctx.createBufferSource();
        s.buffer = c.source.buf;
        /* フェードは音量ミキサー（t.gain）とは別の GainNode に張る。 */
        if (c.fadeIn > 0 || c.fadeOut > 0) {
          const f = ctx.createGain();
          scheduleFades(f.gain, at + (c.offset - this.seekAt), eff, c.fadeIn, c.fadeOut);
          s.connect(f);
          f.connect(t.gain);
          c.fade = f;
        } else {
          s.connect(t.gain);
        }
        /* トリムは非破壊なので、start の第2・第3引数でバッファ内の範囲を切る。 */
        s.start(at + (p.at - this.seekAt), p.start, p.dur);
        c.src = s;
      }
    }
    this.playing = true;
    this.emit();
    this.tick();
  }

  /** `quiet` のときは位置を確定させない（シークやドラッグ中の組み直し用）。 */
  halt(quiet = false, letRoomDecay = false): void {
    for (const t of this.tracks) {
      this.stopSrc(t);
      if (!letRoomDecay) this.clearRoom(t);
    }
    if (this.playing && !quiet) this.seekAt = Math.min(this.total(), this.now());
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.emit();
    if (!quiet) this.emitFrame();
  }

  toggle(): void {
    /* 録音中の 再生/一時停止 は、録音ごと止める（#147）。再生が先に終わって
       録音だけ続いているときも、ここで再生を始めずに録音を止める。 */
    if (this.stopRecording()) {
      this.haltWithRecording();
      return;
    }
    if (this.playing) this.halt();
    else this.play();
  }

  stop(): void {
    /* 録音中の停止は、録音も止めて頭へ戻る（#147）。マイクの許可待ちなら、
       その録音は始めさせない。 */
    this.stopRecording();
    if (this.openingMic) this.micCancelled = true;
    this.cancelComparison();
    this.stopAudition();
    this.halt(true);
    this.seekAt = 0;
    this.emitFrame();
  }

  seek(sec: number): void {
    this.cancelComparison();
    if (!this.playing) for (const t of this.tracks) this.clearRoom(t);
    this.seekAt = Math.max(0, Math.min(this.total(), sec));
    if (this.playing) {
      this.halt(true);
      this.play();
    } else {
      this.emitFrame();
    }
  }

  toggleLoop(): void {
    this.looping = !this.looping;
    this.emit();
  }

  /* ── ループ区間（#88） ─────────────────────────────────────────────── */

  /**
   * ルーラーのドラッグから来る2点で区間を決める。順不同で、短すぎる指定
   * （＝ほぼクリック）は区間なしに倒れる。
   *
   * 区間を引いた＝繰り返したい、と読んでループも点ける。消しても looping は
   * そのまま（区間だけ外して全体ループに戻せる）。
   */
  setLoop(a: number, b: number): LoopRange | null {
    this.cancelComparison();
    this.loopWanted = null;
    const before = { loop: this.loop, looping: this.looping };
    this.loop = makeLoop(a, b, this.total());
    if (this.loop || before.loop) this.recordLoop(before, { loop: this.loop, looping: this.loop ? true : this.looping });
    if (this.loop) {
      this.looping = true;
      this.say(`ループ範囲: ${this.loop.start.toFixed(2)}s – ${this.loop.end.toFixed(2)}s`);
    } else {
      this.say("ループ範囲を解除しました（全体を繰り返します）。");
    }
    this.notifyProjectChanged();
    return this.loop;
  }

  /**
   * ループ範囲の変更を履歴に 1 件積む（#251）。区間を引くとループも点くので、
   * 点いていたかどうかも一緒に戻す。
   */
  private recordLoop(
    before: { loop: LoopRange | null; looping: boolean },
    after: { loop: LoopRange | null; looping: boolean },
  ): void {
    const put = (s: { loop: LoopRange | null; looping: boolean }) => {
      this.cancelComparison();
      /* その後の編集で曲が短くなっていれば、今の全長に収める（#88）。 */
      this.loop = clampLoop(s.loop, this.total());
      /* 引き直したのと同じ扱い（`setLoop`）。前のテンポ変更で切り詰めた控えは捨てる。 */
      this.loopWanted = null;
      this.looping = s.looping;
      this.emit();
      this.notifyProjectChanged();
    };
    this.record("ループ範囲", () => put(before), () => put(after));
  }

  clearLoop(): void {
    this.cancelComparison();
    /* テンポの変更で消えた区間（`loopWanted`）も、解除したら戻さない。 */
    this.loopWanted = null;
    if (!this.loop) return;
    this.recordLoop({ loop: this.loop, looping: this.looping }, { loop: null, looping: this.looping });
    this.loop = null;
    this.say("ループ範囲を解除しました（全体を繰り返します）。");
    this.notifyProjectChanged();
  }

  /**
   * ルーラーのドラッグ中に端を吸着させる（#84 のトリムと同じスナップ点。拍の格子
   * （#212）も同じ）。格子の線は全長より先にもあるが、そこへ吸着することはない——
   * `sec` は全長までに丸めてあり、全長（＝一番後ろのクリップの終端）自身がスナップ点
   * なので、その先の線より必ず全長の方が近い。
   * ドラッグ中は React を挟まず DOM を直に書くので、その手前の一点計算だけを
   * Engine から借りる形にしてある。
   */
  snapTime(sec: number, snap = true): number {
    const at = Math.max(0, Math.min(this.total(), sec));
    if (!snap) return at;
    return snapEdge(at, [...this.snapTargets(null), ...this.gridTargets(at)], SNAP_PX / this.pxPerSec).at;
  }

  private tick = (): void => {
    const t = this.now();
    const dur = this.total();
    /* ループ中で区間があれば、折り返しは全長ではなく区間の終わりで起きる（#88）。
       区間の外から再生を始めた場合は、区間の終わりを通過した時点で頭へ入る。 */
    /* 区間の頭が全長より先にあるなら、区間は無いものとして全体を繰り返す。そのまま頭へ
       折り返すと、折り返した先がもう終わりの先なので、下の `play()` → `tick()` が同じ
       判定に戻ってきて止まらない（スタックがあふれる）。区間は編集のたびに全長へ
       切り詰めている（`touched()`）ので普段は起きないが、切り詰める前に鳴らし直す
       経路が 1 つでもあると固まるので、ここでも守る（#215 のレビュー指摘）。 */
    const range = this.loop && this.loop.start < dur - 0.001 ? this.loop : null;
    const end = this.looping ? loopEnd(range, dur) : dur;
    this.emitFrame();
    if (dur > 0 && t >= end - 0.001) {
      if (this.looping) {
        /* 折り返しを検出した時刻。再生はここから予約ぶん止まる。 */
        const wrapAt = this.ctx?.currentTime ?? 0;
        this.seekAt = loopStart(range);
        this.halt(true);
        this.play();
        this.markRecPass(wrapAt);
        return;
      }
      this.halt(false, true);
      this.seekAt = 0;
      this.emitFrame();
      /* 録音は曲の終わりを越えて続く（#147）。止め方が分かるように残す。 */
      this.report(
        this.rec
          ? "再生を終了しました。録音は続いています … ● を押すと停止してトラックになります。"
          : "再生を終了しました。",
      );
      return;
    }
    this.raf = requestAnimationFrame(this.tick);
  };

  /* ── メーター（#242） ──────────────────────────────────────────────── */

  /*
   * どれも「いまの窓のピークと RMS（線形）」を返し、**鳴っていないときは null**
   * （アナライザを読まない）。呼ぶのは `onFrame` の購読者で、React には流さない。
   *
   * 測るのはポスト＝実際に出ていく音だけ（本人判断）: トラックは pan の後ろ
   * （バス / マスターへ出す音）、バスは busGain の後ろ、マスターは monitor の後ろ。
   * ミュートやソロで鳴っていないトラックは、gain が 0 なので振れない。
   */

  /** マスターの L/R。録音の入力レベルは重ねない（録音先のトラックのメーターに出す）。 */
  meterMaster(): [MeterLevel, MeterLevel] | null {
    const a = this.analyser;
    if (!a || !this.playing) return null;
    return [readAnalyser(a.L), readAnalyser(a.R)];
  }

  meterBus(bus: BusId): MeterLevel | null {
    if (!this.busGain || !this.playing) return null;
    return this.taps.read(this.busGain[bus]);
  }

  /**
   * トラックの出口。録り直しの録音先になっている間は、マイクの入力レベルを返す
   * （無音録りに気づくため。録音先は録音が終わるまで鳴らさない＝#164 ので、
   * 出口のレベルと混ざることはない）。
   */
  meterTrack(id: string): MeterLevel | null {
    if (this.recLane === id) {
      const input = this.meterRec();
      if (input) return input;
    }
    if (!this.playing) return null;
    const t = this.find(id);
    return t ? this.taps.read(t.pan) : null;
  }

  /**
   * マイクの入力レベル。録音中だけ。新しいトラックに録っているとき（録音先の
   * トラックがまだ無いとき）は、仮のレーンのメーターがこれを読む。再生していなくても
   * 録音中は `recTick` がフレームを流す。
   */
  meterRec(): MeterLevel | null {
    return this.rec && this.take ? readAnalyser(this.rec.analyser) : null;
  }

  /* ── 書き出し ──────────────────────────────────────────────────────── */

  /**
   * 書き出しは同時に1つだけ（#51）。webm は実時間かかるので、その最中に
   * WAV / MP3 を押せると同じミックスのレンダーが2本並走し、長尺ではピーク
   * メモリが倍になるうえ、ログ行が1つしかないので後着が先の結果を消す。
   */
  private get exporting(): boolean {
    return this.bouncing || this.webmBusy || this.mp3Busy || this.loudBusy;
  }

  async bounce(scope: "mix" | "selection" = "mix"): Promise<void> {
    const range = scope === "selection" ? this.loop : null;
    if (scope === "selection" && !range) return;
    const dur = this.total();
    if (!dur || this.exporting) return;
    this.audio();
    this.bouncing = true;
    this.say("オフラインでミックスを描画中 …");

    /* 失敗しても bouncing を必ず戻す。長尺では encodeWav のメモリ確保が
       落ちることが現実にあり、ここで戻さないと書き出しボタンが死んだままになる。 */
    try {
      const { rendered: output, ms, dur: rendered } = await this.renderMix(scope);
      const wav = encodeWav(output);
      const rt = (rendered / (ms / 1000)).toFixed(0);
      const size = (wav.size / 1048576).toFixed(1);
      this.report(
        `レンダー完了: ${output.duration.toFixed(2)}s / ${size}MB / 実時間の約${rt}倍速。保存を試みています …`,
      );

      let saved = "";
      await deliverWav(wav, rt, size, (m) => {
        saved = m;
        this.report(m);
      }, scope === "selection" ? "prism-river-selection.wav" : undefined);
      /* 測るのは保存の後。書き出しの成否を計測に左右させない（#243）。 */
      await this.appendLoudness(saved, output, "16bit に丸める前のミックス");
    } catch (err) {
      this.report(`書き出しに失敗しました: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.bouncing = false;
      this.emit();
    }
  }

  /**
   * ミックスをオフラインで描く、書き出し（WAV / MP3 / webm）とラウドネス計測の唯一の入口。
   * 「レンダーを試聴」もここで残した結果を鳴らす。Mix API の試聴は `MixPlans.prepare` が
   * 同じ待ち（`patternsSettled`）を通す。
   *
   * 描く前に、ドラム / 打ち込みの作り直しが全部載るのを待つ（`patternsSettled`・#270）。
   * 全長・選択範囲・編集の番号は待った後に読む: 待っている間にテンポを変え直されても、
   * 実際に描く時点の状態で書き出す。返す `ms` は描画だけの時間で、待ちは含めない
   * （テレメトリの倍速が待ちで崩れないように。待った時間は別に添える）。
   *
   * 書き出しは描き始めた時点の音を使い、試聴には現在の編集内容と一致する結果だけを残す。
   */
  private async renderMix(scope: "mix" | "selection" = "mix"): Promise<{ rendered: AudioBuffer; ms: number; dur: number }> {
    /* 待ちの文で書き出しの進捗の文を上書きするので、待った後に戻す。 */
    const shown = this.message;
    const waited = await this.patternsSettled();
    if (waited !== null) this.report(shown);
    const range = scope === "selection" ? this.loop : null;
    if (scope === "selection" && !range) throw new Error("選択範囲がなくなりました。");
    const dur = this.total();
    if (!dur) throw new Error("書き出すトラックがありません。");
    const revision = this.mixRevision;
    const ctx = this.audio();
    const { rendered, ms } = await renderMix(ctx, this.tracks, this.masterVol, this.busVol, dur);
    let output = rendered;
    if (range) {
      const sr = rendered.sampleRate;
      const start = Math.round(range.start * sr);
      const end = Math.round(range.end * sr);
      output = ctx.createBuffer(rendered.numberOfChannels, end - start, sr);
      for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
        output.getChannelData(ch).set(rendered.getChannelData(ch).subarray(start, end));
      }
    }
    const wait = waited === null ? "" : `（作り直し待ち ${waited.toFixed(0)} ms は別）`;
    this.telemetry = { ...this.telemetry, offline: `${ms.toFixed(0)} ms${wait}`, offlineOk: true };
    if (revision === this.mixRevision) this.lastRender = output;
    /* `dur` は描いた全長（選択の書き出しでも全体を描いてから切り出す）。倍速はこれで数える。 */
    return { rendered: output, ms, dur };
  }

  /**
   * ドラム / 打ち込みの作り直し（テンポの #214・テンポトラックや位置の #216・拍子の #219・
   * 格子の編集）が全部載るまで待つ（#270）。オフラインでミックスを描く入口
   * （`renderMix` と Mix API の試聴）は、描く前に必ずここを通す。
   *
   * 待たずに描くと、クリップの位置と全長は新しいテンポのもの（`lengthOf` が先読みする）
   * なのに中身は古いテンポのパターン、という音が黙って書き出される。
   *
   * 待っている間に積まれた作り直し（テンポを変え直した等）も、片付くまで待ち続ける。
   * どの番も有限の時間で終わる（失敗も `queuePatternEdit` で受け止めて解決する）ので、
   * 編集が止まれば抜ける。書き出しには取り消しのボタンが無いので、ここも取り消せない。
   *
   * 待ったら待った時間（ms）を、何も待たなければ null を返す（待つものが無ければその場で
   * 解決するので、待ちが無い書き出しの時間は今までと変わらない）。作り直しに失敗して
   * 古いテンポ・拍子の音のままのトラックがあれば、古い音を書き出さないよう例外で止める。
   */
  private async patternsSettled(): Promise<number | null> {
    const t0 = performance.now();
    let waited = false;
    for (;;) {
      const pending = this.tracks.flatMap((t) => this.patternEdits.get(t) ?? []);
      if (!pending.length) break;
      /* 文は待つと決めた時点で 1 回だけ。入口によって await の後に来る（webm は再開を待って
         から、Mix API は外から呼ばれる）ので report()。 */
      if (!waited) this.report("ドラム / 打ち込みを作り直しています …");
      waited = true;
      // oxlint-disable-next-line no-await-in-loop
      await Promise.all(pending);
    }
    /* 失敗したまま（作り直しの続きを積み直していない）でも、テンポを戻すなどして今の
       テンポ・拍子に合っていれば、鳴っているのは画面どおりの音なので止めない。 */
    const stale = this.tracks.find((t) => this.patternFailed.has(t) && !this.patternFresh(t));
    if (stale) {
      throw new Error(`${stale.name} を今のテンポ・拍子で作り直せなかったため止めました（古いテンポの音のまま書き出さないため）。`);
    }
    return waited ? performance.now() - t0 : null;
  }

  /**
   * webm（Opus）の書き出し。オフラインの一括レンダーと違い、レンダー結果を
   * MediaStreamAudioDestinationNode へ等速再生して MediaRecorder で録るので
   * **仕様上、実時間かかる**。スピーカーには出さない（無音で録れる）。
   */
  async bounceWebm(): Promise<void> {
    if (!this.total() || this.exporting) return;
    if (!webmSupported()) {
      this.say("このブラウザは webm (Opus) の録音に対応していません。WAV の書き出しを使ってください。");
      return;
    }
    this.webmBusy = true;
    this.say("webm 書き出しを準備しています …");
    try {
      const ctx = this.audio();
      if (ctx.state === "suspended") await ctx.resume();
      if (!this.total()) {
        this.report("書き出すトラックがありません。");
        return;
      }
      this.report("webm 書き出し: まずミックスをレンダーしています …");
      /* 全長は作り直しを待った後のもの（`renderMix`）。 */
      const { rendered, dur } = await this.renderMix();
      const blob = await recordToWebm(ctx, rendered, (el, total) =>
        this.report(`webm 書き出し中（実時間）… ${el.toFixed(0)}s / ${total.toFixed(0)}s`),
      );
      const size = (blob.size / 1048576).toFixed(1);
      this.telemetry = { ...this.telemetry, webm: `${rendered.duration.toFixed(1)} s（実時間）` };
      const ok = await deliverBlob(blob, "prism-river-mix.webm");
      const saved = ok
          ? `webm を書き出しました: ${dur.toFixed(2)}s / ${size}MB（Opus・実時間の1.0倍。WAV の一括レンダーと違い実時間かかるのは仕様）。`
          : `webm のレンダーは完了（${size}MB）。ただしこのビューではファイル保存が使えません。`;
      this.report(saved);
      await this.appendLoudness(saved, rendered, "エンコード前のミックス");
    } catch (err) {
      this.report(`webm の書き出しに失敗しました: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.webmBusy = false;
      this.emit();
    }
  }

  /**
   * MP3（LAME / WASM）の書き出し（#20）。オフラインの一括レンダー →
   * Worker 内の WASM でエンコード。webm（実時間）と違いどちらも実時間より
   * 速い想定で、**「エンコードを足しても書き出しは数百倍速のままか」を
   * 実測するのがこの機能の目的**。結果はテレメトリと README に残す。
   */
  async bounceMp3(): Promise<void> {
    if (!this.total() || this.exporting) return;
    this.audio();
    this.mp3Busy = true;
    this.say("MP3 書き出し: まずミックスをレンダーしています …");
    try {
      const { rendered, ms: renderMs, dur } = await this.renderMix();
      this.report("MP3 書き出し: WASM（LAME）でエンコード中 …");
      const { bytes, ms: encodeMs } = await encodeMp3InWorker(rendered);
      const blob = new Blob([bytes], { type: "audio/mpeg" });
      const rt = (dur / (encodeMs / 1000)).toFixed(0);
      this.telemetry = { ...this.telemetry, mp3: `${encodeMs.toFixed(0)} ms（約${rt}倍速）` };
      const size = (blob.size / 1048576).toFixed(2);
      const ok = await deliverBlob(blob, "prism-river-mix.mp3");
      const saved = ok
          ? `MP3 を書き出しました: ${dur.toFixed(2)}s / ${size}MB（CBR ${MP3_KBPS}kbps）。レンダー ${renderMs.toFixed(0)}ms + エンコード ${encodeMs.toFixed(0)}ms — エンコードは実時間の約${rt}倍速。`
          : `MP3 のエンコードは完了（${size}MB / 実時間の約${rt}倍速）。ただしこのビューではファイル保存が使えません。`;
      this.report(saved);
      /* エンコードと並べず、済んでから測る: 並べると PCM のコピーが LAME 用と計測用で
         同時に 2 本生き、長尺のピークメモリが 1 本ぶん増える。 */
      await this.appendLoudness(saved, rendered, "エンコード前のミックス");
    } catch (err) {
      this.report(`MP3 の書き出しに失敗しました: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.mp3Busy = false;
      this.emit();
    }
  }

  /**
   * 書き出しの完了の文に、ラウドネスを添えて出し直す（#243）。**保存が済んでから呼ぶ**:
   * 計測は Worker 任せなので、先に待つと Worker が黙ったときに保存まで止まる。
   * 計測に失敗・時間切れしても書き出しは済んでいるので、添え書きだけを諦める。
   * `what` は何を測った値か（WAV は 16bit に丸める前、MP3 / webm はエンコード前で、
   * どれも降りてきたファイルそのものの値ではない）。
   */
  private async appendLoudness(saved: string, buf: AudioBuffer, what: string): Promise<void> {
    try {
      const { loudness } = await measureLoudnessInWorker(buf);
      /* 待っている間に別の通知（自動保存の失敗など）が出ていたら、上書きしない。 */
      if (this.message !== saved) return;
      this.report(`${saved} ラウドネス（${what}）: ${formatLoudness(loudness)}。${overshootNote(loudness)}`);
    } catch {
      /* 添え書きなしのまま。 */
    }
  }

  /**
   * 書き出さずにミックスのラウドネスとトゥルーピークだけ測る（#243）。
   * 書き出しと同じオフラインレンダーの結果を測るので、出る値は WAV の書き出しの
   * ログと同じ。レンダーは走らせるので、書き出しと同じ排他（exporting）に入れる。
   */
  async measureLoudness(): Promise<void> {
    const dur = this.total();
    if (!dur || this.exporting) return;
    this.audio();
    this.loudBusy = true;
    this.say("ラウドネスを測っています …");
    try {
      const { rendered, ms: renderMs } = await this.renderMix();
      const { loudness, ms } = await measureLoudnessInWorker(rendered);
      const rt = (rendered.duration / (ms / 1000)).toFixed(0);
      this.report(
        `ミックスのラウドネス: ${formatLoudness(loudness)}（${rendered.duration.toFixed(2)}s を レンダー ${renderMs.toFixed(0)}ms + 計測 ${ms.toFixed(0)}ms — 計測は実時間の約${rt}倍速）。${overshootNote(loudness)}`,
      );
    } catch (err) {
      this.report(`ラウドネスの計測に失敗しました: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.loudBusy = false;
      this.emit();
    }
  }

  private cancelComparison(): void {
    if (this.compare === null) return;
    this.pitchPreview?.abort();
    this.pitchPreview = null;
    this.compareGeneration++;
    this.listeningPlan = null;
    this.comparison?.stop();
    this.comparison = null;
    this.compare = null;
    this.emit();
  }

  stopComparison(): void {
    this.cancelComparison();
  }

  switchComparison(side: CompareSide): void {
    if (!this.comparison) return;
    this.comparison.select(side);
    this.compare = side;
    this.emit();
  }

  sideForPlan(id: string) {
    return this.listeningPlan === id ? this.compare : null;
  }

  private async listenToPlan(id: string, pair: PreparedPair, side: CompareSide): Promise<void> {
    if (this.listeningPlan === id && this.comparison) {
      this.switchComparison(side);
      return;
    }
    this.cancelComparison();
    this.halt();
    this.stopAudition();
    const ctx = this.audio();
    const generation = ++this.compareGeneration;
    this.listeningPlan = id;
    this.compare = "preparing";
    this.emit();
    try {
      if (ctx.state === "suspended") await ctx.resume();
      if (generation !== this.compareGeneration || !this.monitor) return;
      this.comparison = playComparison(ctx, this.monitor, pair);
      this.switchComparison(side);
    } catch (err) {
      if (generation === this.compareGeneration) this.cancelComparison();
      throw err;
    }
  }

  async compareFx(id: string): Promise<void> {
    const range = this.loop;
    if (!range || !this.find(id) || this.exporting) return;
    if (this.listeningPlan !== null) this.cancelComparison();
    if (this.compare) return;
    const ctx = this.audio();
    this.halt();
    this.stopAudition();
    const generation = ++this.compareGeneration;
    this.compare = "preparing";
    this.say("選択範囲のA/Bを準備中 …");
    try {
      if (ctx.state === "suspended") await ctx.resume();
      if (generation !== this.compareGeneration) return;
      const pair = await prepareComparison(ctx, this.tracks, this.masterVol, this.busVol, id, range);
      if (generation !== this.compareGeneration || !this.monitor) return;
      this.comparison = playComparison(ctx, this.monitor, pair);
      this.compare = "A";
      this.report("同音量で比較中（A: 選択トラックのFXなし / B: FXあり）");
    } catch (err) {
      if (generation !== this.compareGeneration) return;
      this.cancelComparison();
      this.report(`A/Bの準備に失敗しました: ${String(err)}`);
    }
  }

  audition(): void {
    if (!this.lastRender || !this.ctx || !this.monitor) return;
    this.cancelComparison();
    if (this.auditionSrc) {
      this.stopAudition();
      this.emit();
      return;
    }
    this.halt(true);
    const s = this.ctx.createBufferSource();
    s.buffer = this.lastRender;
    s.connect(this.monitor);
    s.start();
    s.addEventListener(
      "ended",
      () => {
        if (this.auditionSrc !== s) return;
        this.auditionSrc = null;
        this.emit();
      },
      { once: true },
    );
    this.auditionSrc = s;
    this.say(
      `レンダー結果を再生中（${this.lastRender.duration.toFixed(2)}s / ${this.lastRender.numberOfChannels}ch）。`,
    );
  }

  private stopAudition(): void {
    if (!this.auditionSrc) return;
    try {
      this.auditionSrc.stop();
    } catch {
      /* 既に終わっている */
    }
    this.auditionSrc = null;
  }
}
