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
  addTake,
  dropTake,
  eachTake,
  insertTake,
  keepOnlyActive,
  swapTake,
  takeAfterDrop,
} from "../lib/takes";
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
import { decodeMidiRec, encodeMidiRec, placeTake, type ClockMark } from "../lib/midirec";
import { openMidiIn, type MidiInSession } from "./midiin";
import { projectBlobsOf, projectMetaOf, settledTrim } from "./project";
import { collectRecording, openMic, releaseRecording, type RecSession } from "./recorder";
import {
  defaultFx,
  HUE,
  TAKE_KEYS,
  type FxTarget,
  type Snapshot,
  type Take,
  type Telemetry,
  type Track,
} from "./types";

/* 型と定数は types.ts が正本。コンポーネントは従来どおりここから import できる。 */
export { BUS_COLOR, CLIP_PAD, HUE, LANE_H } from "./types";
export { BUS_IDS, BUS_NAME_MAX, limitBusName, type BusId } from "../lib/store";
export type { FxTarget, Snapshot, Take, Telemetry, Track, TrackFx, TrackView } from "./types";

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
      /** 消したテイクと元の番号。番号の小さい順。 */
      items: { take: Take; index: number }[];
      /** 使っていたテイクを消したか（戻すときに、また使う状態へ戻す）。 */
      wasActive: boolean;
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
 * クリップの形（移動・トリム・フェードで変わるもの）。ドラッグの前後を控える（#251）。
 *
 * `len` は控えたときのバッファの全長。トリムとフェードはバッファの中の秒数なので、
 * 音が作り直されて長さが変わる（ストレッチ・テンポ変更でのパターンの作り直し）と、
 * 同じ秒数が別の場所を指す。書き戻すときは今の全長との比で伸縮する（`fitBuffer` が
 * 作り直しのときにしているのと同じ規則）。
 */
type ClipShape = {
  offset: number;
  trimStart: number;
  trimEnd: number;
  fadeIn: number;
  fadeOut: number;
  len: number;
};

/** 履歴の表示名に使う、エフェクトの呼び名（「EQ（ボーカル）」）。 */
function fxLabel(item: FxItem): string {
  return item.type === "comp" ? "コンプ" : "EQ";
}

function clipShape(t: Track): ClipShape {
  return {
    offset: t.offset,
    trimStart: t.trimStart,
    trimEnd: t.trimEnd,
    fadeIn: t.fadeIn,
    fadeOut: t.fadeOut,
    len: t.buf.duration,
  };
}

/**
 * テイクのバッファを差し替える（ストレッチの掛け直し・解除）。
 *
 * `rescale` はトリム・フェードを新しい尺に比例させるかどうか。ユーザー操作
 * では要る（0.5倍速にした瞬間に「後半を捨てるトリム」が曲の真ん中を指す、
 * という音では気づけないズレになる）が、保存の復元では**保存済みの値が
 * すでにストレッチ後の秒数**なので比例させてはいけない。
 */
function fitBuffer(k: Take, buf: AudioBuffer, rescale: boolean): void {
  const from = k.buf.duration;
  const to = buf.duration;
  k.buf = buf;
  k.peaks = null;
  if (!rescale) return;
  k.trimStart = clamp(rescaleSeconds(k.trimStart, from, to), 0, to);
  k.trimEnd = clamp(rescaleSeconds(k.trimEnd, from, to), k.trimStart, to);
  const eff = k.trimEnd - k.trimStart;
  k.fadeIn = clamp(rescaleSeconds(k.fadeIn, from, to), 0, eff);
  k.fadeOut = clamp(rescaleSeconds(k.fadeOut, from, to), 0, Math.max(0, eff - k.fadeIn));
}

/**
 * オーディオ側の状態を全部持つ素のクラス。React の外に置いてあるのは意図的で、
 * プレイヘッドとレベルメーターは毎フレーム動くので仮想 DOM を挟まない。
 * 構造が変わったとき（トラックの増減など）だけ `emit()` で React に知らせる。
 */
const DEFAULT_MASTER_VOL = 0.9;
const DEFAULT_PX_PER_SEC = 70;
/* 裏のタブで `tick()` を回す間隔の上限と下限（ms・#237）。上限は終わりが遠いときの見回り
   （位置が変わるのはシーク・編集ぐらいで、その経路は自分で組み直す）。下限は、オーディオ
   時計が進まない（コンテキストが止まっている）ときに空回りしないため。 */
const BG_TICK_MS = 250;
const BG_TICK_MIN_MS = 10;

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
  /**
   * MIDI 実機入力の録音（#56）。マイク録音とは独立に持つ。
   * - `skew`: 受信時刻（`session` の秒・performance.now() の時間軸）に足すと、
   *   オーディオ時計の秒になる差。録り始めたときに 1 回だけ両方の時計を読んで決める。
   * - `marks`: 録っている間のトランスポートの時計の区切り（オーディオ時計の秒）。
   *   ノートはこれで「弾いたときに指していた位置」へ置く（#233・`placeTake`）。
   */
  private midiRec: { session: MidiInSession; skew: number; marks: ClockMark[] } | null = null;
  private openingMidi = false;
  /** 許可待ちの間に 停止 が押された（マイクの `micCancelled` と同じ）。 */
  private midiCancelled = false;
  /** 止めてからトラックになるまでのレンダーの数。その間もテンポは変えない（`tempoLocked`）。 */
  private midiLanding = 0;
  private midiRaf = 0;
  private pxPerSec = DEFAULT_PX_PER_SEC;
  private playing = false;
  private looping = false;
  /** ループ区間（#88）。null なら従来どおりミックス全体を繰り返す。 */
  private loop: LoopRange | null = null;
  private seekAt = 0;
  private startedAt = 0;
  private raf = 0;
  /** 裏のタブで `tick()` を回すタイマー（#237）。`raf` と同時には持たない（`nextTick`）。 */
  private tickTimer: ReturnType<typeof setTimeout> | null = null;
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

  constructor() {
    /* 裏へ回った・戻ったら、`tick()` の回し方（rAF / タイマー）を切り替える（#237）。 */
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.onVisibility);
  }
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
      /* 待ちの文は、待ち終えたら前の文に戻す（`renderMix` と同じ）。 */
      const shown = this.message;
      try {
        if ((await this.audioEditsSettled()) !== null) this.report(shown);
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
  private fxId: string | null = null;
  private drumsId: string | null = null;
  private rollId: string | null = null;
  private stretchId: string | null = null;
  /** ストレッチを計算中のトラック（#25）。連打で古い結果を後から被せないための世代も持つ。 */
  private stretching = new Set<string>();
  private stretchGen = new Map<string, number>();
  /** 掛け直しだけを待つ。ストレッチを使った試聴・未選択テイクの準備は含めない。 */
  private trackStretches = new WeakMap<Track, Promise<void>>();
  private trackStretchErrors = new WeakMap<Track, string>();
  /** 同じトラックのパターン編集とTSを入力順に適用する。 */
  private patternEdits = new WeakMap<Track, Promise<void>>();
  /**
   * 最後のパターン編集（作り直しを含む）が、やり直しても失敗したトラック。次に成功すれば外す。
   * 書き出しの前（`audioEditsSettled`）に、古いテンポ・拍子の音のまま残っていないかを見る（#270）。
   * 失敗したうえで今のテンポ・拍子に合っていないものが「作り直せていない」トラック
   * （`patternStale`・#271）。
   */
  private patternFailed = new WeakSet<Track>();
  /** 作り直しと同じ番にまとまっていた格子の編集が、失敗で捨てられたトラック（失敗の文に添える・#271）。 */
  private droppedEdit = new WeakSet<Track>();
  private pendingRollChanges = new WeakMap<Track, Array<(roll: RollPattern) => RollPattern>>();
  private pendingDrumChanges = new WeakMap<Track, Array<(pattern: DrumPattern) => DrumPattern>>();
  /**
   * 格子の編集のレンダーが載った回数（#238）。複製が「元の、複製の時点までの編集が
   * 音に載ったか」を見分けるのに使う。テンポ・拍子だけの作り直しでは増えない。
   */
  private patternGen = new WeakMap<Track, number>();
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
  private grabbed: { track: Track; shape: ClipShape } | null = null;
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
        offset: t.offset,
        duration: t.trimEnd - t.trimStart,
        trimStart: t.trimStart,
        fadeIn: t.fadeIn,
        fadeOut: t.fadeOut,
        bus: t.bus,
        fx: { room: t.fx.room, chain: cloneFxChain(t.fx.chain) },
        dimmed: t.mute || (solo && !t.solo),
        selected: t.id === this.selectedId,
        stretch: t.stretch ? { ...t.stretch } : null,
        stretching: this.stretching.has(t.id),
        stale: this.patternStale(t),
        drums: t.drums ? { ...t.drums, hits: { ...t.drums.hits } } : null,
        roll: t.roll ? { ...t.roll, notes: [...t.roll.notes] } : null,
        takeCount: t.takes.length,
        takeIndex: t.takeIndex,
        takes: eachTake<Take>(t).map((k) => ({
          /* 退避中でストレッチ待ち（等倍のまま）のテイクは、使えば設定ぶん伸縮する。 */
          duration:
            (k.trimEnd - k.trimStart) * (t.stretch && k !== t && k.buf === k.rawBuf ? timeRatio(t.stretch) : 1),
          offset: k.offset,
        })),
        takeRev: t.takeRev,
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
      midiRecording: this.midiRec !== null,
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

  private push(name: string, srcName: string, srcBytes: Blob, buf: AudioBuffer, ms: number): Track {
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
    const t: Track = {
      id: `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
      name,
      srcName,
      srcBytes,
      midiChannel: null,
      drums: null,
      roll: null,
      patternTempo: null,
      buf,
      /* 等倍のうちは同じ実体。ストレッチをかけたときだけ2本になる（#25）。 */
      rawBuf: buf,
      stretch: null,
      gain,
      pan,
      src: null,
      vol: 0.85,
      panv: 0,
      mute: false,
      solo: false,
      offset: 0,
      trimStart: 0,
      trimEnd: buf.duration,
      fadeIn: 0,
      fadeOut: 0,
      fade: null,
      bus: null,
      fx,
      fxUnits,
      fxWire,
      roomSend: null,
      color: HUE[this.nextHue++ % HUE.length],
      decodeMs: ms,
      peaks: null,
      takes: [null],
      takeIndex: 0,
      takeRev: 0,
    };
    gain.gain.value = t.vol;
    this.tracks.push(t);
    this.balance();
    /* トラックが増えた時点で、既存のレンダー結果は今のミックスではない。 */
    this.invalidateRender();
    return t;
  }

  /** クリックでの選択。`null` で解除。トグルは呼び出し側が行う。 */
  select(id: string | null): void {
    if (this.selectedId === id) return;
    this.cancelComparison();
    this.selectedId = id;
    this.followSelection();
    this.emit();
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

  /** Delete キーから。選択が無ければ何もしない。 */
  removeSelected(): void {
    if (this.selectedId) this.remove(this.selectedId);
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
    if (this.rec !== null || this.take !== null || this.midiRec !== null) this.emit();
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
   * 共有のぶん、テレメトリの RAM 表示（トラックごとの合計）は実メモリより
   * 大きく出るが、表示は現状のままにしてある。
   */
  duplicate(id: string): void {
    const src = this.find(id);
    if (!src) return;
    /* 複製はまだ履歴に積めない（#251 の段 2）。 */
    this.endUndo();
    const t = this.push(`${src.name} のコピー`, src.srcName, src.srcBytes, src.buf, 0);
    /* push は末尾に足すので、元の直後へ並べ直す。 */
    this.tracks.splice(this.tracks.indexOf(t), 1);
    this.tracks.splice(this.tracks.indexOf(src) + 1, 0, t);
    t.rawBuf = src.rawBuf;
    t.stretch = src.stretch ? { ...src.stretch } : null;
    t.vol = src.vol;
    t.panv = src.panv;
    t.pan.pan.value = src.panv;
    t.mute = src.mute;
    /* solo は写さない（複製した瞬間に2本ソロになるのは紛らわしい）。 */
    t.offset = src.offset;
    t.trimStart = src.trimStart;
    t.trimEnd = src.trimEnd;
    t.fadeIn = src.fadeIn;
    t.fadeOut = src.fadeOut;
    /* 使っていないテイクも連れていく（#162）。バッファと元ファイルは本体と同じく
       参照の共有。波形のキャッシュだけは持ち越さない（片方のトリムで描き直した
       ピークを、もう片方が自分のものとして読まないように）。 */
    t.takes = src.takes.map((k) => (k ? { ...k, peaks: null } : null));
    t.takeIndex = src.takeIndex;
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
    /* 元がまだ音に載せていない格子の編集も写し、複製側もレンダーし直す（#238）。 */
    this.followPendingPattern(src, t);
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
    if (this.selectedId === id) this.selectedId = null;
    if (this.fxId === id) this.fxId = null;
    if (this.drumsId === id) this.drumsId = null;
    if (this.rollId === id) this.rollId = null;
    if (this.stretchId === id) this.stretchId = null;
    this.stretching.delete(id);
    this.stretchGen.delete(id);
    this.trackStretches.delete(t);
    this.trackStretchErrors.delete(t);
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

  /* ── テイク（#162） ────────────────────────────────────────────────── */

  /**
   * テイクを重ねられるトラックか。ドラム / 打ち込みはパターンが音の正本で、
   * 編集のたびに `srcBytes` と音を丸ごと作り直す——別の音声を並べて持つ余地が無い。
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

  /** このテイクを使う前に、ストレッチを掛ける待ちが入るか（`stretchTake` が実際に計算する条件）。 */
  private awaitsStretch(t: Track, take: Take): boolean {
    return t.stretch !== null && take.buf === take.rawBuf;
  }

  private takeChanged(t: Track, message: string): void {
    t.takeRev++;
    this.refreshTelemetry();
    this.rebuildIfPlaying();
    this.report(message);
    this.touched();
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
    return this.attachTake(t, [
      {
        srcName: file.name,
        srcBytes: file,
        buf: raw,
        rawBuf: raw,
        offset: t.offset,
        trimStart: 0,
        trimEnd: raw.duration,
        fadeIn: 0,
        fadeOut: 0,
        decodeMs: ms,
        peaks: null,
      },
    ]);
  }

  /**
   * デコード済みの音をテイクとして載せる。まとめて何テイクでも足せて（サイクル
   * 録音・#166）、そのうち `use` 番目を使う。どれも等倍（`buf === rawBuf`）で
   * 渡すこと。トラックにストレッチが掛かっていれば、使うテイクには載せる前に
   * 同じ設定を掛ける——掛けずに載せると、切り替えた瞬間だけ元の速さ・高さで鳴る。
   * 使わないテイクは等倍のまま退避し、次に使うときに掛かる。
   */
  private async attachTake(t: Track, takes: Take[], use = 0, onAttach?: () => void): Promise<boolean> {
    /* デコードを待つ間にストレッチが走り出していたら載せない。その結果は
       「計算を始めたときに使っていたテイク」のものなので、ここで使うテイクを
       入れ替えると、新しいテイクの上に別のテイクの音が載る。 */
    if (this.takeBusy(t)) return false;
    const chosen = takes[use];
    if (!chosen) return false;
    try {
      if (!(await this.stretchTake(t, chosen))) return false;
    } catch (err) {
      this.report(`${t.name} のテイクを足せませんでした（${err instanceof Error ? err.message : String(err)}）`);
      return false;
    }
    if (!this.tracks.includes(t) || !this.takesAllowed(t)) return false;
    this.decodeTotal += takes.reduce((n, k) => n + k.decodeMs, 0);
    onAttach?.();
    const base = t.takes.length;
    for (const k of takes) addTake<Take>(t, k, TAKE_KEYS);
    /* 足した順に並べたうえで、使うテイクへ戻す（最後に足したものなら何もしない）。 */
    swapTake<Take>(t, base + use, TAKE_KEYS);
    this.takeChanged(
      t,
      takes.length > 1
        ? `${t.name} — テイク ${base + 1}〜${base + takes.length} を足しました（使うのはテイク ${t.takeIndex + 1}）。`
        : `${t.name} — テイク ${t.takeIndex + 1} を足しました（${(chosen.trimEnd - chosen.trimStart).toFixed(2)}s）。`,
    );
    return true;
  }

  /**
   * 使うテイクを切り替える。再生中ならその場で音も切り替わる。
   * `index` は 0 始まり。範囲外・いま使っているテイクなら何もしない。
   */
  selectTake(id: string, index: number): Promise<boolean> {
    return this.switchTake(id, index, true);
  }

  /**
   * `selectTake` の中身。`record` が true なら、切り替えを履歴に 1 件積む（#251）。
   * 戻す / やり直すときは false で呼ぶ——切り替えは await を挟むことがあり、
   * `History` の「戻している最中は積まない」が届かない。
   */
  private async switchTake(id: string, index: number, record: boolean): Promise<boolean> {
    const t = this.find(id);
    const take = t?.takes[index];
    if (!t || !take) return false;
    if (this.takeLocked(t)) return false;
    try {
      if (!(await this.stretchTake(t, take))) return false;
    } catch (err) {
      this.report(`${t.name} のテイクを切り替えられませんでした（${err instanceof Error ? err.message : String(err)}）`);
      return false;
    }
    /* 待っている間に他のテイクが消えて番号がずれていても、同じテイクへ切り替える。 */
    const from = t.takeIndex;
    if (!this.tracks.includes(t) || !swapTake<Take>(t, t.takes.indexOf(take), TAKE_KEYS)) return false;
    if (record) {
      const to = t.takeIndex;
      /* 番号で控える。切り替えは並びを変えず、並びを変える削除は履歴の上で必ず
         先に戻る。録音の着地は末尾に足すだけなので、前の番号はずれない。 */
      const go = (at: number) => {
        const next = t.takes[at];
        if (!this.tracks.includes(t) || !next) return false;
        this.needTakeFree(t);
        if (this.awaitsStretch(t, next)) {
          this.settle(this.switchTake(t.id, at, false));
          return true;
        }
        /* 待つものが無ければその場で切り替える。同じタスクの中で次の 1 件が続けて
           戻されても、使うテイクはもう替わっている。 */
        if (!swapTake<Take>(t, at, TAKE_KEYS)) return false;
        this.takeChanged(t, `${t.name} — テイク ${t.takeIndex + 1} / ${t.takes.length} に切り替えました。`);
        return true;
      };
      this.grabbed = null;
      this.history.push({
        label: `テイクの切り替え（${t.name}）`,
        says: true,
        undo: () => go(from),
        redo: () => go(to),
      });
    }
    this.takeChanged(t, `${t.name} — テイク ${t.takeIndex + 1} / ${t.takes.length} に切り替えました。`);
    return true;
  }

  /**
   * テイクを消す。最後の1つは消せない（それはトラックの削除）。使っている
   * テイクを消したら、直前のテイクに切り替わる。消したテイクは履歴の 1 件として
   * 取っておき、ログの「元に戻す」か Ctrl+Z / Cmd+Z で戻せる（#188。トラックの
   * 削除と同じ仕組み・#159 / #251）。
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
    if (!t || t.takes.length <= 1) return false;
    if (!Number.isInteger(index) || index < 0 || index >= t.takes.length) return false;
    if (this.takeLocked(t)) return false;
    const wasActive = index === t.takeIndex;
    if (wasActive) {
      /* 切り替え先がストレッチ待ちなら、消す前に掛けておく。 */
      const next = t.takes[takeAfterDrop(index)];
      try {
        /* 待つものが無いときは await を挟まない（履歴からのやり直しが、呼び出しの中で
           消し終わるように。`step` の `settling`）。 */
        if (!next || (this.awaitsStretch(t, next) && !(await this.stretchTake(t, next)))) return false;
      } catch (err) {
        this.report(`${t.name} のテイクを消せませんでした（${err instanceof Error ? err.message : String(err)}）`);
        return false;
      }
      /* 待っている間に並びが変わったら、消す相手が違うのでやめる。 */
      if (!this.tracks.includes(t) || t.takeIndex !== index || t.takes[takeAfterDrop(index)] !== next) {
        return false;
      }
    }
    const take = dropTake<Take>(t, index, TAKE_KEYS);
    if (!take) return false;
    const label = `${t.name} のテイク ${index + 1}`;
    const edit: Edit = again ?? {
      label: `${label} の削除`,
      says: true,
      undo: () => this.restoreTakes(edit),
      redo: () => {
        if (!this.tracks.includes(t) || t.takes.length <= 1 || index >= t.takes.length) return false;
        this.needTakeFree(t);
        /* 消し直しは await を挟むことがある。済むまでは控えを空にしておき、その間に
           （または消し直せずに）戻されても、居るテイクを二重に差し込まない。 */
        if (edit.trash?.kind === "takes") edit.trash.items = [];
        /* 切り替え先にストレッチを掛ける待ちが無ければ、この呼び出しの中で消し終わる。 */
        const next = index === t.takeIndex ? t.takes[takeAfterDrop(index)] : null;
        const work = this.dropTakeAt(t.id, index, edit);
        if (next && this.awaitsStretch(t, next)) this.settle(work);
        else void work;
        return true;
      },
    };
    this.trashTakes(edit, t, [{ take, index }], wasActive, label, `${label} を削除しました。`);
    if (wasActive) {
      t.takeRev++;
      this.rebuildIfPlaying();
    }
    this.refreshTelemetry();
    this.touched();
    return true;
  }

  /**
   * 使っているテイク以外を全部消す（採用テイクが決まったあとの片付け）。
   * 鳴っている音は変わらない。まとめて「元に戻す」で戻せる（#188）。
   */
  removeOtherTakes(id: string): boolean {
    const t = this.find(id);
    if (!t || t.takes.length <= 1) return false;
    if (this.takeLocked(t)) return false;
    const edit: Edit = {
      label: "",
      says: true,
      undo: () => this.restoreTakes(edit),
      redo: () => {
        if (!this.tracks.includes(t) || t.takes.length <= 1) return false;
        this.needTakeFree(t);
        this.dropOtherTakes(t, edit);
        return true;
      },
    };
    this.dropOtherTakes(t, edit);
    return true;
  }

  private dropOtherTakes(t: Track, edit: Edit): void {
    const items = keepOnlyActive<Take>(t);
    const label = `${t.name} の使っていないテイク ${items.length} つ`;
    edit.label = `${label} の削除`;
    this.trashTakes(edit, t, items, false, label, `${label} を削除しました。`);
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
    items: { take: Take; index: number }[],
    wasActive: boolean,
    label: string,
    message: string,
  ): void {
    const again = edit.trash !== undefined;
    edit.trash = {
      kind: "takes",
      track: t,
      items,
      wasActive,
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
   * 消したテイクを、元の番号へ戻す（#188）。位置・トリム・フェードはテイクが
   * 持っているのでそのまま。使っていたテイクを消していたなら、また使う状態へ戻す。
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
    let first = -1;
    for (const { take, index } of s.items) {
      if (!same && take.buf !== take.rawBuf) fitBuffer(take, take.rawBuf, true);
      const at = insertTake<Take>(t, index, take);
      if (first < 0) first = at;
    }
    /* 計算中のストレッチは、いま使っているテイクへ結果を載せる。その間は使う
       テイクを入れ替えない（番号だけ戻す）。 */
    const reuse = s.wasActive && same && !this.stretching.has(t.id) && swapTake<Take>(t, first, TAKE_KEYS);
    if (reuse) {
      t.takeRev++;
      this.rebuildIfPlaying();
    }
    this.refreshTelemetry();
    this.message = `${s.label} を元に戻しました。`;
    /* 音に効く変更なので touched() で締める＝自動保存（#80）にも乗る。 */
    this.touched();
    return true;
  }

  /**
   * 選択中のトラックのテイクを前後に送る（キーボード用）。`step` は -1 / +1。
   * 端では止まる（回り込むと、最後のテイクから不意に最初へ飛ぶ）。
   */
  stepTakeOfSelected(step: -1 | 1): void {
    const t = this.selectedId ? this.find(this.selectedId) : undefined;
    if (!t || t.takes.length <= 1) return;
    const next = t.takeIndex + step;
    if (next < 0 || next >= t.takes.length) return;
    void this.selectTake(t.id, next);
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
      for (const k of eachTake<Take>(t)) names.push(k.srcName);
    }
    return nextNumber(names, prefix);
  }

  /** 波形描画用。React には流さず、Clip から直に読む。トリム範囲だけ畳む。 */
  peaksFor(id: string, cols: number): Peaks | null {
    const t = this.find(id);
    if (!t) return null;
    if (!t.peaks || t.peaks.cols !== cols) {
      const data = t.buf.getChannelData(0);
      const a = Math.floor(t.trimStart * t.buf.sampleRate);
      const b = Math.min(data.length, Math.ceil(t.trimEnd * t.buf.sampleRate));
      t.peaks = computePeaks(data.subarray(a, b), cols);
    }
    return t.peaks;
  }

  private refreshTelemetry(): void {
    /* 使っていないテイクの PCM もメモリには乗っている（#162）。 */
    const ram = this.tracks.reduce(
      (n, t) => n + eachTake<Take>(t).reduce((m, k) => m + k.buf.length * k.buf.numberOfChannels * 4, 0),
      0,
    );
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
      meta: projectMetaOf(this.tracks, this.masterVol, this.pxPerSec, this.busVol, this.busNames, this.loop, this.tempo, this.timeDisplay, this.timeSig, (t) => t.patternTempo && this.neededTempo(t), (t) => this.patternStale(t)),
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
      place?: {
        offset: number; trimStart: number; stretch: StretchParams | null;
        /** 作り直せていないまま保存されたトラックの、その音を作った時計（#271）。 */
        clock?: LocalTempo;
      },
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
      /* 作り直せていないまま保存されたもの（#271）は、保存されたトリムが古い時計の音の秒数。
         その時計で鳴らして保存した時と同じ音に戻し、作り直しは読み終えてから積む（下の
         `retimePatterns`）。 */
      const lt = (drums || roll) && place?.clock
        ? place.clock
        : drums || roll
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
      const slots = m.takes ?? [null];
      const mine = blobs.slice(ranges[i].start, ranges[i].start + ranges[i].count);
      if (mine.length !== slots.length || mine.some((b) => !(b instanceof Blob))) {
        throw new Error(`${m.name} の音声が足りません`);
      }
      /* ingest と同じく1つずつ。並列に読むと PCM が一度にメモリへ乗る。
         テイクは全部ここでデコードする（#163）。使うときまで遅らせると、
         切り替えのたびにデコード待ちが入り、失敗もそこで初めて分かる。 */
      const at = slots.indexOf(null);
      const stretch = normalizeStretch(m.stretch);
      // oxlint-disable-next-line no-await-in-loop
      const active = await decode(m.srcName, mine[at], m.midiChannel, {
        offset: m.offset,
        trimStart: m.trimStart,
        stretch: isIdentity(stretch) ? null : stretch,
        ...(m.patternClock ? { clock: m.patternClock } : {}),
      });
      // oxlint-disable-next-line no-await-in-loop
      const stretched = isIdentity(stretch) ? null : await stretchInWorker(ctx, active.buf, stretch);
      const parked: (Take | null)[] = [];
      for (let j = 0; j < slots.length; j++) {
        const k = slots[j];
        if (!k) {
          parked.push(null);
          continue;
        }
        // oxlint-disable-next-line no-await-in-loop
        const d = await decode(k.srcName, mine[j], m.midiChannel);
        /* 使っていないテイクは等倍のまま置く。保存値も等倍の秒数（`TakeMeta`）。
           ストレッチは次に使うときに掛かる（`stretchTake`）。 */
        const trimEnd = clamp(k.trimEnd, 0, d.buf.duration);
        const trimStart = clamp(k.trimStart, 0, trimEnd);
        const eff = trimEnd - trimStart;
        const fadeIn = clamp(k.fadeIn, 0, eff);
        parked.push({
          srcName: k.srcName,
          srcBytes: d.blob,
          buf: d.buf,
          rawBuf: d.buf,
          offset: Math.max(0, k.offset),
          trimStart,
          trimEnd,
          fadeIn,
          fadeOut: clamp(k.fadeOut, 0, Math.max(0, eff - fadeIn)),
          decodeMs: d.ms,
          peaks: null,
        });
      }
      prepared.push({ m, ...active, stretch, stretched, parked });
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
    for (const { m, blob, buf, ms, drums, roll, resizedFrom, lt, stretch, stretched, parked } of prepared) {
      this.decodeTotal += ms + parked.reduce((n, k) => n + (k?.decodeMs ?? 0), 0);
      const t = this.push(m.name, m.srcName, blob, buf, ms);
      if (typeof m.id === "string" && /^t[a-z0-9]+$/.test(m.id) && !this.find(m.id)) t.id = m.id;
      t.midiChannel = m.midiChannel ?? null;
      t.drums = drums;
      t.roll = roll;
      t.patternTempo = drums || roll ? lt : null;
      /* ストレッチはトリムより先にかける（#25）。保存されているトリム・フェードは
         ストレッチ後の秒数なので、順序を逆にすると二重に伸縮する。 */
      if (stretched) this.putStretched(t, stretched.buf, stretch, false);
      t.vol = clamp(m.vol, 0, 1.4);
      t.panv = clamp(m.panv, -1, 1);
      t.pan.pan.value = t.panv;
      t.mute = m.mute;
      t.solo = m.solo;
      t.offset = Math.max(0, m.offset);
      t.trimEnd = clamp(m.trimEnd, 0, t.buf.duration);
      t.trimStart = clamp(m.trimStart, 0, t.trimEnd);
      const eff = t.trimEnd - t.trimStart;
      t.fadeIn = clamp(m.fadeIn, 0, eff);
      t.fadeOut = clamp(m.fadeOut, 0, Math.max(0, eff - t.fadeIn));
      /* 拍子を変えた直後、格子の組み直しが載る前に保存されたプロジェクト（#219）。保存された
         トリムは組み直す前の長さのものなので、拍子を変えたときと同じ持ち越し方をする
         （右端まで使っていたクリップは、伸びた格子の右端まで）。保存の秒数はストレッチ後。 */
      if (resizedFrom !== null) {
        const from = resizedFrom * (stretched ? timeRatio(stretch) : 1);
        Object.assign(t, keepTrimOnResize({ trimStart: t.trimStart, trimEnd: Math.min(m.trimEnd, from), fadeIn: t.fadeIn, fadeOut: t.fadeOut }, from, t.buf.duration));
      }
      /* パターンが音の正本のトラックにはテイクを重ねられない（`takesAllowed`）。
         手で書き換えた保存にあっても、載せずに捨てる。 */
      if (parked.length > 1 && this.takesAllowed(t)) {
        t.takes = parked;
        t.takeIndex = parked.indexOf(null);
      }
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
    /* 作り直せていないまま保存されたトラック（#271・`patternClock`）を、読み込んだテンポ・
       拍子で作り直す。ふつうの保存は全部合っているので何も積まない。失敗すればまた
       「作り直せていない」印が付き、保存した時と同じ音・同じ長さのまま残る。 */
    this.retimePatterns();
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
    t.srcBytes = bytes;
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
    const next: Promise<void> = previous.then(async () => {
      onTurn?.();
      if (this.tracks.includes(t)) await edit();
      return null;
    }).catch((err: unknown) => err ?? new Error("不明なエラー")).then((err) => {
      /* 待ちから外してから印を見る。待っている間は「作り直せていない」とはみなさない
         （`patternStale`）ので、外す前に描くと印もヘッダの表示も出ない。 */
      if (this.patternEdits.get(t) === next) this.patternEdits.delete(t);
      const dropped = this.droppedEdit.delete(t);
      if (err === null) {
        this.patternFailed.delete(t);
        return;
      }
      this.patternFailed.add(t);
      if (!this.tracks.includes(t)) return;
      const why = err instanceof Error ? err.message : String(err);
      if (!this.patternStale(t)) {
        this.report(`${t.name} の編集に失敗しました（${why}）`);
        return;
      }
      /* 作り直せていない（#271）。全長と保存は、ここから実際の音の長さで数える（`lengthOf`）。
         クリップの居場所が変わるので touched() で締める（ループ区間の切り詰めと自動保存）。 */
      const lost = dropped ? "同じときの格子の編集も載っていないので、作り直した後でもう一度入力してください。" : "";
      this.report(`${t.name} を今のテンポ・拍子で作り直せませんでした（${why}）。今のテンポ・拍子に合わない音のままです。トラックの「⚠」（作り直す）でもう一度試せます。${lost}`);
      this.touched();
    });
    this.patternEdits.set(t, next);
    return next;
  }

  /**
   * 作り直しに（やり直しても）失敗して、古いテンポ・拍子の音のまま残っているトラックか（#271）。
   * 作り直しを待っている・走っている間は false（載れば合うので、全長も保存も載った後の値で
   * 数え続ける）。テンポを戻すなどして今のテンポ・拍子に合えば、失敗の印が残っていても false。
   *
   * true の間は、全長（`lengthOf`）と保存（`projectMetaOf`）が作り直し後を先読みせず、
   * 実際の音の長さを使う。先読みのままだと、時計の全長・書き出しの長さ・保存のトリムが、
   * 鳴っている音（古いテンポの長さ）と食い違ったまま残る。
   */
  private patternStale(t: Track): boolean {
    return this.patternFailed.has(t) && !this.patternEdits.has(t) && !this.patternFresh(t);
  }

  /**
   * 作り直せていないトラック（`patternStale`）を、今のテンポ・拍子でもう一度作り直す
   * （ヘッダの「作り直す」・#271）。テンポを変えたときと同じ列に積むので、順番の決まりは
   * 変わらない。成功すれば印は外れる（`queuePatternEdit`）。
   */
  retryPattern(id: string): void {
    const t = this.find(id);
    if (!t || !this.patternStale(t)) return;
    if (!this.retimeTrack(t)) return;
    this.say(`${t.name} を作り直しています …`);
    /* 待ちに入ったので、全長はまた作り直し後の長さで数える。 */
    this.touched();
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
        const next = changes.reduce<P>((p, change) => change(p), fit(base));
        try {
          await render(next, edited);
        } catch (err) {
          /* 作り直し（テンポ・拍子に合わせる）の失敗は、同じ番の中で 1 回だけやり直す（#271）。
             稀で一時的なこと（メモリ不足など）が多く、放っておくと次にテンポを変えるまで
             古いテンポの音が残る。番を譲らないので、後に積まれた編集との順番は変わらない。
             テンポはやり直しの頭で読み直すので、待っている間に変わっていればそのテンポで作る。
             それでも失敗したら、印を付けるのは `queuePatternEdit`。
             今の音がテンポ・拍子に合っている（格子の編集だけが失敗した）ときはやり直さない:
             古い音は残らず、編集が載らなかったことはログで分かり、押し直せば済む。 */
          if (!this.tracks.includes(t) || this.patternFresh(t)) throw err;
          this.report(`${t.name} の作り直しに失敗したので、もう一度試しています …（${err instanceof Error ? err.message : String(err)}）`);
          try {
            await render(next, edited);
          } catch (again) {
            /* 同じ番に格子の編集もまとまっていたら、それも載らずに捨てられる。失敗の文で伝える。 */
            if (edited) this.droppedEdit.add(t);
            throw again;
          }
        }
      },
      () => {
        if (batches.get(t) === changes) batches.delete(t);
      },
    );
  }

  /**
   * 複製した側を、元のトラックのまだ音に載っていない格子の編集に追い付かせる（#238）。
   *
   * 複製は「いま載っている音と格子」を写すので、格子を押した直後（レンダーが終わる前）に
   * 複製すると、その編集は元にしか届かない。編集を複製側で当て直すと、プリセット
   * （`applyPreset`）のように順番が来た時点の拍子を読む編集が、元と複製で違う結果に
   * なりうる。そこで当て直さず、元の列で複製の時点までの番が終わるのを複製側の列で
   * 待ち、元に載った格子をそのまま写してレンダーする。元のレンダーが失敗した・元が
   * 消された、で載らなかったときは複製も載せない。どの場合も両方が同じ格子になる。
   *
   * 複製の後で元に積む編集は写さない。そのために元のまとめ待ちをここで締める（次の編集は
   * 新しいまとまりになる。TS の `setStretch` と同じ）。待っている間に複製側へ積まれた
   * 編集・テンポや拍子の作り直し（`retimePatterns`）は、この後ろに並ぶ。
   */
  private followPendingPattern(src: Track, t: Track): void {
    const tail = this.patternEdits.get(src);
    if (!tail || (!t.drums && !t.roll)) return;
    this.pendingDrumChanges.delete(src);
    this.pendingRollChanges.delete(src);
    const gen = this.patternGen.get(src) ?? 0;
    void this.queuePatternEdit(t, async () => {
      await tail;
      /* 格子の編集が 1 回も載っていなければ（テンポ・拍子の作り直しだけ・失敗した）、
         複製は今のままでよい。作り直しは複製側にも別に積まれている。 */
      if ((this.patternGen.get(src) ?? 0) === gen) return;
      /* `tail` の直後に同期で読む。元の次の番のレンダーは音の計算（マクロタスク）を
         挟むので、ここまでに元の格子が先へ進むことはない。 */
      if (src.drums && t.drums) await this.renderDrumsInto(t, structuredClone(src.drums), true);
      else if (src.roll && t.roll) await this.renderRollInto(t, structuredClone(src.roll), true);
    });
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
    const trimSec = edited ? 0 : t.trimStart / ratio;
    return localTempo(this.tempo, patternAnchor(this.tempo, t.offset, trimSec, t.patternTempo), n);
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
    const before = {
      trimStart: t.trimStart, trimEnd: t.trimEnd, fadeIn: t.fadeIn, fadeOut: t.fadeOut,
      duration: t.buf.duration, tempo: t.patternTempo ?? tempo,
    };
    t.rawBuf = raw;
    t.patternTempo = tempo;
    const was = constantBpm(before.tempo);
    const bpm = constantBpm(tempo);
    if (was === null || bpm === null) {
      /* テンポの変わり目をまたぐ（またいでいた）パターン（#216）。尺の比を一律に掛けると
         変わり目の前後で切る場所がずれるので、切ってある場所をステップで保つ。 */
      this.putStretched(t, buf, t.stretch, false);
      if (!edited) {
        const ratio = t.stretch ? timeRatio(t.stretch) : 1;
        Object.assign(t, retimeTrim(before, before.tempo, tempo, ratio, before.duration, buf.duration));
      }
    } else {
      /* テンポだけが変わったときは、トリムとフェードを尺の比率で保つ（#214）。
         中身は同じなので、切ってあった場所は新しいテンポでも同じ拍に当たる。 */
      this.putStretched(t, buf, t.stretch, !edited && !resized);
      /* 拍子の変更で長さが変わったときは、尺の比率では保てない（伸びたのは尻の無音で、
         打点の秒は変わっていない）。秒のまま保ち、テンポも同時に変わっていればその
         比率だけ掛ける（#219）。 */
      if (resized) Object.assign(t, keepTrimOnResize(before, before.duration, buf.duration, was / bpm));
    }
    if (!edited) return;
    this.patternGen.set(t, (this.patternGen.get(t) ?? 0) + 1);
    // パターンの編集後は新しい尺全体を使う。
    t.trimStart = 0;
    t.trimEnd = buf.duration;
    t.fadeIn = 0;
    t.fadeOut = 0;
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
    for (const t of this.tracks) if (this.retimeTrack(t)) n++;
    return n;
  }

  /** `retimePatterns` の 1 本ぶん。積んだら true。 */
  private retimeTrack(t: Track): boolean {
    if (t.patternTempo === null) return false;
    /* 成功しても失敗しても、番が終わったら再生の組み直しを見る（`rebuildAfterRetime`）。 */
    const settle = (render: Promise<void>) => render.finally(() => this.rebuildAfterRetime(t));
    /* 今の音がこのテンポで作られていても、レンダーが走っている・待っている間は
       積む。120 → 60 のレンダー中に 120 へ戻すと、`patternBpm` はまだ 120 なので
       「合っている」ように見えるが、その後で 60 の結果が載ってしまう。次の番で
       本当に合っていれば、レンダーは何もせずに終わる（`renderDrumsInto` の頭）。 */
    if (this.patternFresh(t) && !this.patternEdits.has(t)) return false;
    if (t.drums) {
      this.schedulePatternChanges(t, this.pendingDrumChanges, () => t.drums, this.fitDrums, this.retime<DrumPattern>, (p, edited) => settle(this.renderDrumsInto(t, p, edited)));
      return true;
    }
    if (t.roll) {
      this.schedulePatternChanges(t, this.pendingRollChanges, () => t.roll, this.fitRoll, this.retime<RollPattern>, (p, edited) => settle(this.renderRollInto(t, p, edited)));
      return true;
    }
    return false;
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
    t.srcBytes = bytes;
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
      /* ♪ がまだ録っているなら、再生は止めずにそちらの録音を続ける。再生を止めるのは
         最後の録音を止めたとき（#233）。 */
      if (!this.midiRec) this.haltWithRecording();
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
    /* 録音だけが進んでいた（#232）なら、プレイヘッドは録り始める前の位置へ戻る
       （`seekAt` は録音中に動かさない）。emit() がその場で描き直す。 */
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
    cancelAnimationFrame(this.midiRaf);
    this.midiRec?.session.close();
    this.midiRec = null;
    this.openingMidi = false;
    this.midiCancelled = false;
    this.midiLanding = 0;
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
    /* ♪ が先に録っていれば（#233）、トランスポートはもう進んでいる（曲の終わりを
       越えて録音だけが進んでいることもある）。再生を頭から始め直さず、その時計の
       上に重ねて録る。`clock()` は読まない——`rec` はもうこの録音で、`take` はまだ
       前の録音の仮クリップ（デコード待ち）のことがあり、前の録音の時計を指す。 */
    const rolling = () => (this.playing ? { at: this.startedAt, pos: this.seekAt } : this.midiClock());
    if (!rolling() && this.seekAt < this.total() - 0.001) this.play();
    /* 録れている範囲をその場で見せる（#63）。位置は録り始めた所＝本物と同じ。
       play() は音を少し先の時刻に予約するので、鳴り出すまでの間、再生位置は
       seekAt より手前を指す。その間に回り始めた録音の頭は、まだ何も聴こえて
       いない余分なので lead として分け、クリップは鳴り出す位置に置く。 */
    const c = rolling();
    const ran = c ? c.pos + (t0 - c.at) : this.seekAt;
    const now = this.playing ? Math.min(this.total(), ran) : ran;
    const at = c ? Math.max(now, c.pos) : now;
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
    return this.takesAllowed(t) && REC_SRC.test(t.srcName);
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
  private cutPasses(buf: AudioBuffer, name: string, spans: ReturnType<typeof passSpans>, ms: number): Take[] {
    const ctx = this.audio();
    return spans.map((span, i) => {
      const cut = slicePhrase(ctx, buf, span.from, span.to - span.from);
      return {
        srcName: `${name}-${i + 1}.wav`,
        srcBytes: encodeWav(cut),
        buf: cut,
        rawBuf: cut,
        offset: span.offset,
        trimStart: 0,
        trimEnd: cut.duration,
        fadeIn: 0,
        fadeOut: 0,
        /* デコードは録音全体で1回。先頭のテイクに載せて、合計を合わせる。 */
        decodeMs: i === 0 ? ms : 0,
        peaks: null,
      };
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
  ): Take {
    /* 保存（#18）用に、エンコード済みの録音チャンクを元ファイルとして持たせる。 */
    const ext = blob.type.includes("ogg") ? "ogg" : blob.type.includes("mp4") ? "m4a" : "webm";
    /* 短すぎて周が1つも残らなかったときも、長さ 0 のクリップにはしない
       （`takeSpan` が最短の実効長を残す）。 */
    const whole = takeSpan(emptyTake(passes[0]?.at ?? 0, passes[0]?.from ?? 0), buf.duration, MIN_CLIP);
    const span = spans[0] ?? { offset: whole.offset, from: whole.trimStart, to: buf.duration };
    return {
      srcName: `${name}.${ext}`,
      srcBytes: blob,
      buf,
      rawBuf: buf,
      offset: span.offset,
      trimStart: span.from,
      trimEnd: span.to,
      fadeIn: 0,
      fadeOut: 0,
      decodeMs: ms,
      peaks: null,
    };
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
        `${buf.numberOfChannels}ch / ${buf.sampleRate}Hz / 位置 ${takes[use].offset.toFixed(2)}s / デコード ${ms.toFixed(0)}ms`;
      /** ログの書き出し。`retake` は録り直し（既にあるトラックへ足した）かどうか。 */
      const landed = (t: Track, retake: boolean) =>
        takes.length > 1
          ? `${t.name} — ${takes.length} 周を ${takes.length} テイクに分けました（使うのはテイク ${t.takeIndex + 1}）/ ${where}`
          : `${t.name} — ${retake ? `テイク ${t.takeIndex + 1} / ` : ""}${(first.trimEnd - first.trimStart).toFixed(2)}s / ${where}`;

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
      for (const k of takes) if (k.buf !== k.rawBuf) fitBuffer(k, k.rawBuf, true);
      this.decodeTotal += ms;
      dropProvisional();
      const t = this.push(name, first.srcName, first.srcBytes, first.buf, ms);
      /* 組み直しの前に入れること。 */
      t.offset = first.offset;
      t.trimStart = first.trimStart;
      t.trimEnd = first.trimEnd;
      for (const k of takes.slice(1)) addTake<Take>(t, k, TAKE_KEYS);
      swapTake<Take>(t, use, TAKE_KEYS);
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
   *
   * ♪ もマイクの ● と同じく再生と一緒に動く（#233・#147 と同じ動き）。停止中に
   * 押せば現在位置から再生も始まり、止めれば再生も止まる（位置は止めた所に残す）。
   * 鳴らすものが無い（トラックが 0 本・位置が末尾）ときは録音だけが進み、
   * プレイヘッド・時計・メトロノームは録音の時計で進む（#232 と同じ 1 つの時計）。
   */
  toggleMidiRecord(): void {
    if (this.stopMidiRecord()) {
      /* ● がまだ録っているなら、再生は止めずにそちらの録音を続ける（`toggleRecord`）。 */
      if (!this.recRolling()) this.haltWithRecording();
      return;
    }
    void this.startMidiRecord();
  }

  private async startMidiRecord(): Promise<void> {
    if (this.midiRec || this.openingMidi) return;
    const generation = this.projectGeneration;
    this.openingMidi = true;
    this.midiCancelled = false;
    /* マイク録音と同じ（#251 の段 2）。 */
    this.endUndo();
    this.say("MIDI 入力を準備しています …");
    const res = await openMidiIn((e) => {
      /* 無反応のまま録れていない、が一番困るので受けた音数を都度出す。 */
      if (e.kind !== "on" || !this.midiRec) return;
      const n = this.midiRec.session.events.filter((x) => x.kind === "on").length;
      this.report(`MIDI 録音中 … 受信 ${n}音。もう一度 ♪ を押すと、録音と再生を止めてトラックになります。`);
    }).catch((err: unknown) => ({
      error: `MIDI 入力を準備できませんでした: ${err instanceof Error ? err.message : String(err)}`,
    }));
    if (generation !== this.projectGeneration) {
      if ("midi" in res) res.midi.close();
      return;
    }
    if ("error" in res) {
      this.openingMidi = false;
      this.report(res.error);
      return;
    }
    /* 時計を進めるには AudioContext が回っている必要がある（トラックが 0 本だと
       play() が resume しない）。マイクの openMic と同じく、録り始める前に待つ。 */
    const ctx = this.audio();
    if (ctx.state === "suspended") await ctx.resume().catch(() => undefined);
    if (generation !== this.projectGeneration) {
      res.midi.close();
      return;
    }
    this.openingMidi = false;
    /* 許可待ちの間に 停止 が押されていたら、録音も再生も始めない（● と同じ・#147）。 */
    if (this.midiCancelled) {
      res.midi.close();
      this.report("MIDI 録音を取り消しました。");
      this.emit();
      return;
    }
    /* 受信時刻（performance.now() の時間軸）とオーディオ時計の対応を、ここで 1 回だけ
       取る。トランスポートの時計はオーディオ時計なので、ノートの位置はこれを通して
       出す。midiin.ts が受信時刻をオーディオ時計で取らないのは suspend / resume で
       ずれるからで、録っている間は再生かメトロノームのために回り続けている。 */
    const t0 = ctx.currentTime;
    const skew = t0 - (performance.now() - res.midi.t0) / 1000;
    this.midiRec = { session: res.midi, skew, marks: [] };
    /* 停止中に押された ♪ は、録音と同時に現在位置から再生も始める（● と同じ）。
       ● が先に録っていればトランスポートはもう進んでいるので、始め直さない。
       play() は再生の時計の区切りを `marks` に足す（`markMidiClock`）。 */
    if (!this.isRolling() && this.seekAt < this.total() - 0.001) this.play();
    if (!this.midiRec.marks.length) {
      /* 再生していない（鳴らすものが無い）か、もう進んでいた。進んでいた時計が
         あればその上に、無ければ今の位置から録音の時計を始める。 */
      const c = this.clock();
      this.midiRec.marks.push(
        c
          ? { from: t0, at: Math.max(t0, c.at), pos: c.pos + Math.max(0, t0 - c.at) }
          : { from: t0, at: t0, pos: this.seekAt },
      );
    }
    this.midiTick();
    const names = res.midi.inputs.map((i) => i.name || "不明なデバイス").join(" / ");
    this.report(
      `MIDI 録音中（入力: ${names}）… 弾いてください。もう一度 ♪ を押すと、録音と再生を止めてトラックになります。`,
    );
  }

  /**
   * 再生を（始め直して）予約したときに、MIDI 録音の時計に区切りを足す。ループの
   * 折り返し・シーク・組み直しは全部 play() を通るので、ここで拾えば漏れない。
   * 再生が曲の終わりで止まった後は、最後の区切りの直線のまま録音の時計で進む。
   */
  private markMidiClock(now: number): void {
    this.midiRec?.marks.push({ from: now, at: this.startedAt, pos: this.seekAt });
  }

  /** MIDI 録音だけが進んでいる間も、プレイヘッドを動かす（マイクの `recTick` と同じ）。 */
  private midiTick = (): void => {
    if (!this.midiRec) return;
    /* 再生中は tick()、マイク録音中は recTick() がフレームを流すので、二重に呼ばない。 */
    if (!this.playing && !this.rec) this.emitFrame();
    this.midiRaf = requestAnimationFrame(this.midiTick);
  };

  /**
   * ユーザーの操作（♪ / Space / 停止）から呼ぶ。MIDI 録音を止めたら true。
   * 再生は呼び出し側が扱う。トラックにするのは裏で続ける（`landMidiTake`）。
   */
  private stopMidiRecord(): boolean {
    const rec = this.midiRec;
    if (!rec) return false;
    /* ♪ で止めた＝ユーザーの操作。レンダー中・完了の文は report()（#192）。 */
    this.endUndo();
    this.midiRec = null;
    cancelAnimationFrame(this.midiRaf);
    rec.session.close();
    /* 停止時刻は開始と同じ performance.now() の時間軸で取る（midiin.ts 参照）。 */
    const endSec = Math.max(0, (performance.now() - rec.session.t0) / 1000);
    void this.landMidiTake(rec, endSec);
    return true;
  }

  /** ノート化 → 置く位置を決める → 内蔵シンセでレンダー → トラック化。 */
  private async landMidiTake(
    rec: { session: MidiInSession; skew: number; marks: ClockMark[] },
    endSec: number,
  ): Promise<void> {
    const generation = this.projectGeneration;
    /* 受信時刻をオーディオ時計の秒に直してから、時計の区切りで位置に置く。 */
    const events = rec.session.events.map((e) => ({ ...e, atSec: e.atSec + rec.skew }));
    const placed = placeTake(events, endSec + rec.skew, rec.marks);
    if (!placed) {
      this.say("MIDI 録音を停止しました。ノートを受信していないので、トラックは作りません。");
      return;
    }
    const { offset, song } = placed;
    /* 置く位置は秒で決めた。トラックになる前にテンポや拍子が変わると、ほかの
       クリップだけが拍に付いて動き、この録音だけが元の秒に落ちる。載るまで変えない。 */
    this.midiLanding++;
    this.emit();
    let unlocked = false;
    const unlock = () => {
      /* プロジェクトが切り替わっていたら、数は `resetRecordingForProject` が 0 に戻している。 */
      if (unlocked || generation !== this.projectGeneration) return;
      unlocked = true;
      this.midiLanding = Math.max(0, this.midiLanding - 1);
    };
    try {
      const ctx = this.audio();
      this.report(`MIDI 録音をレンダー中（${song.notes.length}音）…`);
      const r = await renderMidi(song, ctx.sampleRate);
      if (generation !== this.projectGeneration) return;
      this.decodeTotal += r.ms;
      const name = `MIDI 録音 ${this.nextNumbered("MIDI 録音")}`;
      /* 元ファイルが無い生成トラックなので、srcBytes はノート列の JSON
         （ドラム / ピアノロールと同じ形）。保存（#18）はこれをそのまま書く。 */
      const t = this.push(
        name,
        `${name}.midirec.json`,
        new Blob([encodeMidiRec(song)], { type: "application/json" }),
        r.buf,
        r.ms,
      );
      /* 録り始めた位置に置く（#233。組み直しの前に入れること）。ノートの時刻は
         この位置から数えてある。 */
      t.offset = offset;
      unlock();
      this.rebuildIfPlaying();
      this.refreshTelemetry();
      this.report(
        `${name} — ${song.notes.length}音 / ${song.durationSec.toFixed(2)}s / 位置 ${offset.toFixed(2)}s / 内蔵シンセで ${r.ms.toFixed(0)}ms でレンダー` +
          (r.skipped
            ? `。うち ${r.skipped}音は対応する音色が無いので鳴らしていません（タム・シンバル類）`
            : ""),
      );
      /* マイク録音と同じく、トラックが増えたので touched() で締める（#80）。 */
      this.touched();
    } catch (err) {
      /* 呼び出し元は待たない（`void`）ので、ここで受けないと捨てられた Promise の
         エラーになり、ログは「レンダー中 …」のまま残る。録ったノートは戻せないが、
         録音の状態はもう片付いている（`stopMidiRecord`）ので、次の ♪ はそのまま押せる。 */
      if (generation !== this.projectGeneration) return;
      this.report(`MIDI 録音をレンダーできませんでした: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      /* 載せられなかった（レンダーの失敗）ときも、テンポの鍵は外して画面に返す。 */
      if (!unlocked) {
        unlock();
        this.emit();
      }
    }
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
   * 叩き終わり（最後のタップから 2〜4 秒後・#235）なので、再生中はその間に変わり目を越えうる。
   * 確定の時点の区間を変えると、触っていない区間のテンポが変わり、後ろのクリップが動く。
   */
  tempoTarget(): TempoTarget {
    const index = isSingle(this.tempo) ? 0 : segmentAtSec(this.tempo, this.now());
    return { index, beat: this.tempo[index].beat };
  }

  /**
   * `target` の区間のテンポを変える（`tempoTarget` で控えたもの）。操作の間にその点が
   * 動いた・消えた（レーンで編集した）ときは、どの区間か分からないので変えずに伝える。
   *
   * `note` は変えたあとにログへ出す一言。タップテンポが範囲の端（40 / 240）に丸めた
   * ことを伝えるのに使う（#235）。値が前と同じ（もう 40 だった）でも出す: 叩いた速さが
   * 範囲の外だったことは、値が変わったかどうかに関係なく伝えたい。
   */
  setBpmAt(target: TempoTarget, v: number, note?: string): void {
    if (!Number.isFinite(v)) return;
    const p = this.tempo[target.index];
    if (!p || p.beat !== target.beat) {
      /* 何も変えていないので、直前の削除の取り消しは終えない。 */
      this.report("操作の途中でテンポの点が動いたか消えたため、テンポは変えていません。");
      return;
    }
    this.setTempoMap(withPointBpm(this.tempo, target.index, v));
    /* 録音中は setTempoMap が断ってその旨を書いているので、上書きしない。叩き終わりの
       確定はタイマーからだが、await を挟まない叩く操作の締めなので say()。 */
    if (note && !this.tempoLocked()) this.say(note);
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
    for (const t of this.tracks) for (const k of eachTake<Take>(t)) k.offset = shift(k.offset);
    /* 前の変更で切り詰められた区間は、切り詰める前の値のほうを動かす（`loopWanted`）。 */
    const held = this.loopWanted;
    const from = held && held.tempo === this.tempo && sameLoop(this.loop, held.got) ? held.want : this.loop;
    const want = from ? { start: shift(from.start), end: shift(from.end) } : null;
    this.loop = want;
    /* 消して履歴に取ってあるものも一緒に動かす。戻したときに、消したときの拍の位置へ
       戻る（#159）。音には効かないので `moved` には数えない。やり直し側の 1 件が持つ
       トラック / テイクは今のトラックの中に戻っていることがあるので、二重に動かさない。 */
    const seen = new Set<Take>(this.tracks.flatMap((t) => eachTake<Take>(t)));
    const park = (k: Take) => {
      if (seen.has(k)) return;
      seen.add(k);
      k.offset = mover.move(k.offset);
    };
    for (const { trash } of this.history.entries()) {
      if (trash?.kind === "track") eachTake<Take>(trash.track).forEach(park);
      else if (trash) for (const { take } of trash.items) park(take);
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
    /* ♪ の録音も同じ（#233）。ノートは弾いたときの秒で置くので、途中でテンポや拍子が
       変わると、聴いていた拍と置かれる拍が食い違う。 */
    return this.rec !== null || this.take !== null || this.midiRec !== null || this.midiLanding > 0;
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
    if (!this.playing && !this.rec && !this.midiRec) {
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
   * クリックを積む時計。トランスポートの時計（`clock()`）そのもので、鳴らさないとき
   * （OFF・再生も録音もしていない）は null。
   *
   * ループの折り返しやシークは `halt` → `play` で予約し直すので時計の値が変わり、
   * それを見てクリックも積み直される。再生から録り始めた録音が曲の終わりを越えると
   * 録音の時計に替わるが、値は同じなので積み直しは起きない（`clock()` のコメント）。
   * 録ったテイクは録音の時計の位置に置かれるので、クリックは小節線の上に録れる。
   */
  private clickClock(): ClickClock | null {
    const ctx = this.ctx;
    if (!this.metroOn || !ctx) return null;
    const c = this.clock();
    if (!c) return null;
    /* 拍の数え方は小節・拍の表示（#211）と同じ所から取る。拍は拍子の分母の音符（#219）。 */
    const { beatsPerBar, stepsPerBeat } = this.meter();
    /* テンポトラック（#216）は並びのまま渡す（同じ並びのあいだは同じ配列なので、予約を
       積み直すかどうかの比べ方は数と同じ）。点が 1 つなら今までどおり数。 */
    const bpm = isSingle(this.tempo) ? this.tempo[0].bpm : this.tempo;
    /* 終わり: 録音は曲の終わりを越えても同じ時計で続く（#147）ので、録音中は切らない。
       ループ中は区間の終わりまで——その先は次の周の頭として積み直す。 */
    const end = !this.playing
      ? Number.POSITIVE_INFINITY
      : this.looping
        ? loopEnd(this.loop, this.total())
        : this.recRolling() || this.midiRec
          ? Number.POSITIVE_INFINITY
          : this.total();
    return { ctx, bpm, beatsPerBar, stepsPerBeat, at: c.at, pos: c.pos, end };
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
    for (const t of this.tracks) t.peaks = null;
    this.emit();
  }

  /* ── クリップの移動 ────────────────────────────────────────────────── */

  /** ドラッグの最初の 1 回の前に、掴む前の形を控える（#251。`grabbed` のコメント）。 */
  private grab(t: Track): void {
    if (this.grabbed?.track !== t) this.grabbed = { track: t, shape: clipShape(t) };
  }

  /**
   * ドラッグを離したとき（`commitOffset` / `commitTrim` / `commitFade`）に、掴む前の
   * 形 → 離した形を履歴に 1 件積む（#251）。途中の値は積まない。移動もトリムも
   * フェードも同じ 5 つの値の組なので、戻し方は 1 通りで済む（左端のトリムは
   * 開始位置も一緒に動く）。
   */
  private recordClip(t: Track, label: string): void {
    const before = this.grabbed?.track === t ? this.grabbed.shape : null;
    this.grabbed = null;
    if (!before) return;
    const after = clipShape(t);
    if ((Object.keys(after) as (keyof ClipShape)[]).every((k) => after[k] === before[k])) return;
    /* 値はテイクごとのもの。録音の着地で使うテイクが替わっていたら、別のテイクへは書かない
       （その 1 件は捨てる）。履歴からのテイクの切り替えが載る途中なら `step` が先に止める。 */
    const take = t.takeIndex;
    const put = (s: ClipShape): boolean => {
      if (!this.tracks.includes(t) || t.takeIndex !== take) return false;
      /* 控えた後に音が作り直されて全長が変わっていたら、今の全長との比で伸縮して
         から書く（`ClipShape.len`）。作り直しが「予約されただけでまだ載っていない」
         ときもこれで合う: 今の（古い）全長に合わせて書いた値を、後から載る作り直しが
         `fitBuffer` で同じ比だけ伸縮し直す。開始位置はタイムライン上の秒なので動かさない。 */
      const len = t.buf.duration;
      const fit = (v: number) => rescaleSeconds(v, s.len, len);
      t.offset = Math.max(0, s.offset);
      t.trimStart = clamp(fit(s.trimStart), 0, Math.max(0, len - MIN_CLIP));
      t.trimEnd = clamp(fit(s.trimEnd), Math.min(len, t.trimStart + MIN_CLIP), len);
      const eff = t.trimEnd - t.trimStart;
      t.fadeIn = clamp(fit(s.fadeIn), 0, eff);
      t.fadeOut = clamp(fit(s.fadeOut), 0, Math.max(0, eff - t.fadeIn));
      t.peaks = null;
      /* 置き場所でテンポが変わるドラム / 打ち込み（#216）は、戻した位置のテンポで作り直す
         （`commitOffset` と同じ）。動かした先のテンポの音のまま残さない。 */
      this.retimePatterns();
      this.rebuildIfPlaying();
      this.touched();
      return true;
    };
    this.history.push({ label, undo: () => put(before), redo: () => put(after) });
  }

  /**
   * ドラッグ中に呼ぶ。スナップ後の値を返すので、呼び出し側はそれで DOM を
   * 直に動かす（trimTo と同じ形。再描画はしない）。`snap: false`
   * （Shift ドラッグ）で素通しになる。
   */
  nudgeOffset(id: string, offset: number, snap = true): { offset: number; snapped: boolean } | null {
    const t = this.find(id);
    if (!t) return null;
    this.grab(t);
    const raw = Math.max(0, offset);
    if (!snap) {
      t.offset = raw;
      return { offset: raw, snapped: false };
    }
    /* しきい値はピクセルで持つ。ズームインするほど精密になる。 */
    /* 他クリップの端と 0 秒には左右どちらの端も、拍の格子には左端だけを合わせる
       （理由は snapMove）。 */
    const r = snapMove(
      raw,
      t.trimEnd - t.trimStart,
      this.snapTargets(t),
      this.gridTargets(raw),
      SNAP_PX / this.pxPerSec,
    );
    t.offset = r.offset;
    return { offset: r.offset, snapped: r.snapped !== null };
  }

  /**
   * スナップ点: 0 秒と、自分以外のクリップの開始・終端（実効長）。
   * 移動・トリム・ループ区間（#88）で共有する。`self` が null なら全クリップ。
   */
  private snapTargets(self: Track | null): number[] {
    const targets = [0];
    for (const x of this.tracks) {
      if (x === self) continue;
      targets.push(x.offset, x.offset + (x.trimEnd - x.trimStart));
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
  commitOffset(id: string): void {
    const t = this.find(id);
    if (!t) return;
    this.recordClip(t, `クリップの移動（${t.name}）`);
    this.say(`${t.name} の開始位置: ${t.offset.toFixed(2)}s`);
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
    edge: "start" | "end",
    sec: number,
    snap = true,
  ): { offset: number; trimStart: number; duration: number; snapped: boolean } | null {
    const t = this.find(id);
    if (!t) return null;
    this.grab(t);
    const span = { offset: t.offset, trimStart: t.trimStart, trimEnd: t.trimEnd };

    /* `sec` はバッファ内の時刻、スナップ点はタイムライン上の時刻なので変換する。
       `timeline = offset + (sec - trimStart)` は、左端（offset が連動して動く）でも
       右端でも同じ形になる。 */
    const toTimeline = (v: number) => span.offset + (v - span.trimStart);
    let want = sec;
    let point: number | null = null;
    if (snap) {
      const at = toTimeline(sec);
      const targets = [...this.snapTargets(t), ...this.gridTargets(at)];
      const r = snapEdge(at, targets, SNAP_PX / this.pxPerSec);
      point = r.snapped;
      if (point !== null) want = sec + (r.at - toTimeline(sec));
    }

    const next = edge === "start" ? trimStartTo(span, want) : trimEndTo(span, t.buf.duration, want);
    if (next.trimStart !== t.trimStart || next.trimEnd !== t.trimEnd || next.offset !== t.offset) {
      t.trimStart = next.trimStart;
      t.trimEnd = next.trimEnd;
      t.offset = next.offset;
      t.peaks = null;
    }

    /* 最短長（MIN_CLIP）やバッファ全長に阻まれてスナップ点まで届かないことがある。
       届いていないのに枠を光らせると嘘になるので、クランプ後の実際の端で判定する。 */
    const landed =
      edge === "start" ? t.offset : t.offset + (t.trimEnd - t.trimStart);
    const snapped = point !== null && Math.abs(landed - point) < 1e-6;

    return {
      offset: t.offset,
      trimStart: t.trimStart,
      duration: t.trimEnd - t.trimStart,
      snapped,
    };
  }

  /** トリムのドラッグを離したときに呼ぶ。 */
  commitTrim(id: string): void {
    const t = this.find(id);
    if (!t) return;
    this.recordClip(t, `トリム（${t.name}）`);
    this.say(
      `${t.name} をトリム: 実効 ${(t.trimEnd - t.trimStart).toFixed(2)}s（頭 ${t.trimStart.toFixed(2)}s）`,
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

  copyPitchPhrase(id: string) {
    const t = this.find(id);
    if (!t || !this.loop) return null;
    const start = Math.max(this.loop.start, t.offset);
    const end = Math.min(this.loop.end, start + MAX_PITCH_SECONDS, t.offset + t.trimEnd - t.trimStart);
    if (end <= start) return null;
    const sampleRate = t.buf.sampleRate;
    const first = Math.round((start - t.offset + t.trimStart) * sampleRate);
    const last = Math.round((end - t.offset + t.trimStart) * sampleRate);
    // A phase-inverted stereo recording can cancel if summed. Analyze its strongest channel.
    let strongest = 0, bestEnergy = -1;
    for (let ch = 0; ch < t.buf.numberOfChannels; ch++) {
      const data = t.buf.getChannelData(ch);
      let energy = 0;
      for (let i = first; i < Math.min(last, data.length); i += 8) energy += data[i] ** 2;
      if (energy > bestEnergy) { strongest = ch; bestEnergy = energy; }
    }
    return { pcm: t.buf.getChannelData(strongest).slice(first, last), sampleRate, start };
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
  fadeTo(id: string, edge: "in" | "out", sec: number): { fadeIn: number; fadeOut: number } | null {
    const t = this.find(id);
    if (!t) return null;
    this.grab(t);
    const eff = t.trimEnd - t.trimStart;
    if (edge === "in") t.fadeIn = clamp(sec, 0, Math.max(0, eff - t.fadeOut));
    else t.fadeOut = clamp(sec, 0, Math.max(0, eff - t.fadeIn));
    return { fadeIn: t.fadeIn, fadeOut: t.fadeOut };
  }

  /** フェードのドラッグを離したときに呼ぶ。 */
  commitFade(id: string): void {
    const t = this.find(id);
    if (!t) return;
    this.recordClip(t, `フェード（${t.name}）`);
    this.say(
      `${t.name} のフェード: イン ${t.fadeIn.toFixed(2)}s / アウト ${t.fadeOut.toFixed(2)}s`,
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
   * ストレッチ結果をトラック（＝使っているテイク）に載せる。`rescale` の意味は
   * `fitBuffer` を参照。
   */
  private putStretched(
    t: Track,
    buf: AudioBuffer,
    params: StretchParams | null,
    rescale: boolean,
  ): void {
    /* 設定はテイク間で共通（#162）。変わったら、使っていないテイクに掛かっている
       古い設定のぶんは捨てて等倍へ戻す。掛け直しは次に使うときでよい——
       聴かないテイクまで毎回計算すると、テイクの数だけ待たされる。 */
    const cur = t.stretch;
    if (cur?.tempo !== params?.tempo || cur?.semitones !== params?.semitones) {
      for (const k of t.takes) if (k && k.buf !== k.rawBuf) fitBuffer(k, k.rawBuf, true);
    }
    fitBuffer(t, buf, rescale);
    t.stretch = params;
  }

  /**
   * 使っていない・これから足すテイクを、トラックのストレッチ設定に合わせる（#162）。
   * 等倍のトラックと、もう掛かっているテイクは何もしない。待っている間に設定が
   * 変わった・トラックが消えたときは false（古い設定の音を載せない）。
   */
  private async stretchTake(t: Track, take: Take): Promise<boolean> {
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
      fitBuffer(take, buf, true);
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
    const endOfClip = track.offset + track.trimEnd - track.trimStart;
    const cursor = this.now();
    const start = Math.max(track.offset, this.loop?.start ?? (cursor < endOfClip ? cursor : track.offset));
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
      const local = track.trimStart + start - track.offset;
      const original = slicePhrase(ctx, track.buf, local, end - start);
      const params = normalizeStretch({ tempo: track.stretch?.tempo ?? 1, semitones });
      const raw = slicePhrase(ctx, track.rawBuf, local * params.tempo, (end - start) * params.tempo);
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
      for (const { track, buf, raw, stretch } of states) {
        track.rawBuf = raw;
        this.putStretched(track, buf, stretch, false);
      }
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
    this.trackStretchErrors.delete(t);
    if (t.roll || t.drums) {
      this.pendingRollChanges.delete(t);
      this.pendingDrumChanges.delete(t);
      return this.queuePatternEdit(t, () => this.stretchTrack(t, params));
    }
    const edit = this.stretchTrack(t, params);
    this.trackStretches.set(t, edit);
    try {
      await edit;
    } finally {
      if (this.trackStretches.get(t) === edit) this.trackStretches.delete(t);
    }
  }

  private async stretchTrack(t: Track, params: StretchParams): Promise<void> {
    const id = t.id;
    const next = normalizeStretch(params);
    const cur = t.stretch ?? { tempo: 1, semitones: 0 };
    this.trackStretchErrors.delete(t);
    if (next.tempo === cur.tempo && next.semitones === cur.semitones) {
      if (this.trackStretches.has(t)) {
        this.stretchGen.set(id, (this.stretchGen.get(id) ?? 0) + 1);
        this.stretching.delete(id);
        this.emit();
      }
      return;
    }

    /* 連打されると古い結果が後から返ることがあるので、最後の1回だけ採る。 */
    const gen = (this.stretchGen.get(id) ?? 0) + 1;
    this.stretchGen.set(id, gen);

    if (isIdentity(next)) {
      /* 進行中の計算（別の比率・テイクの掛け直し）は上で世代を進めたので結果を
         捨てる。その後始末は世代が合わず走らないため、表示はここで消す——
         消さないと「計算中」のまま残り、テイクの操作も塞がる（#162）。 */
      this.stretching.delete(id);
      this.putStretched(t, t.rawBuf, null, true);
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
      const { buf, ms } = await stretchInWorker(ctx, t.rawBuf, next);
      /* 古い世代・消えたトラックの結果は捨てる（表示中の音を勝手に差し替えない）。 */
      if (gen !== this.stretchGen.get(id) || !this.tracks.includes(t)) return;
      this.putStretched(t, buf, next, true);
      const rate = ms > 0 ? t.rawBuf.duration / (ms / 1000) : 0;
      this.telemetry.stretch = `${this.stretchLabel(next)} / ${t.rawBuf.duration.toFixed(1)}s → ${ms.toFixed(0)}ms（実時間の約${Math.round(rate)}倍速）`;
      this.report(
        `${t.name} — ${this.stretchLabel(next)} / ${buf.duration.toFixed(2)}s（ストレッチ ${ms.toFixed(0)}ms）`,
      );
      this.rebuildIfPlaying();
      this.touched();
    } catch (err) {
      if (gen !== this.stretchGen.get(id) || !this.tracks.includes(t)) return;
      const error = err instanceof Error ? err.message : String(err);
      this.trackStretchErrors.set(t, error);
      this.report(`${t.name} のストレッチに失敗しました（${error}）`);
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
    return this.tracks.reduce((m, t) => Math.max(m, t.offset + this.lengthOf(t)), 0);
  }

  /**
   * クリップの長さ（秒）。テンポや拍子を変えた直後、ドラム / 打ち込みの作り直しが載る
   * までは、トリムが前の値のまま残っている（#214 / #219）。位置とループ区間はもう
   * 新しいテンポの秒へ動いている（#215）ので、長さも載った後の値で数える。古い長さの
   * まま全長を出すと、動かしたばかりのループ区間や再生位置が「全長の外」として
   * 切り詰められ、戻らなくなる。先読みは保存（`projectMetaOf`）と同じ `settledTrim`。
   */
  private lengthOf(t: Track): number {
    /* 作り直せていないトラック（#271）は先読みしない。鳴っているのは古いテンポの長さの音。 */
    const s = settledTrim(t, t.patternTempo && !this.patternStale(t) ? this.neededTempo(t) : null, this.timeSig);
    return s.trimEnd - s.trimStart;
  }

  /**
   * いまマイク録音が回っているか。止める操作をしてから停止イベントが届くまでの間
   * （`rec` はまだ残っている）は、もう録っていないものとして扱う——`stop()` を呼んだ
   * 時点で recorder は inactive になる。
   */
  private recRolling(): boolean {
    return this.rec !== null && this.take !== null && this.rec.recorder.state === "recording";
  }

  /**
   * トランスポートの時計: オーディオ時計の `at` にタイムラインの `pos` を通る。
   * （MIDI 録音（♪）の時計も同じ扱い・#233。下の 3 つ目。）
   * 止まっているときは null。プレイヘッド・時計（`now()`）とメトロノーム
   * （`clickClock()`）は、どちらもこれを読む（時計は 1 つ・#232）。
   *
   * - 再生中は、聴いている音と同じ時計（`play()` が予約した `startedAt` と `seekAt`）。
   * - 再生していない録音（トラックが 0 本・再生位置が末尾・曲の終わりを越えた）は、
   *   `play()` が何も始めないので再生の時計が無い。このときは録音の時計を使う:
   *   仮クリップを置く位置 `take.at` と、そこに着く時刻 `recT0`。録ったテイクは
   *   この位置に置かれるので、プレイヘッドは「いま録っている所」を指す。
   *   再生から録り始めた録音では、この 2 つは再生の時計と同じ値になる
   *   （`startRecording` の lead、`markRecPass`）——曲の終わりで再生が止まっても、
   *   位置は飛ばずにそのまま進む。
   * - ♪ だけが録っている（再生していない）ときは、MIDI 録音の時計の最後の区切り
   *   （`markMidiClock`）。再生から録り始めていれば最後の再生と同じ直線なので、
   *   曲の終わりで再生が止まってもそのまま進む。● と ♪ が両方録っているときは、
   *   後から始めたほうが先の時計の上に載せてあるので、どちらを読んでも同じ。
   */
  private clock(): { at: number; pos: number } | null {
    if (this.playing) return { at: this.startedAt, pos: this.seekAt };
    if (this.take && this.recRolling()) return { at: this.recT0, pos: this.take.at };
    return this.midiClock();
  }

  /** MIDI 録音の時計（最後の区切り）。♪ で録っていなければ null。 */
  private midiClock(): { at: number; pos: number } | null {
    const marks = this.midiRec?.marks;
    const m = marks?.[marks.length - 1];
    return m ? { at: m.at, pos: m.pos } : null;
  }

  now(): number {
    const c = this.ctx ? this.clock() : null;
    if (!c || !this.ctx) return this.seekAt;
    /* play() は音を少し先（startedAt）に予約するので、鳴り出すまでの間は
       currentTime - startedAt が負になる。そのまま返すとプレイヘッドが seekAt より
       手前（ズーム最大で十数 px 左、0 秒からなら表示範囲の外）に描かれ、追従（#154）
       が見ている位置もぶれる。鳴り出すまでは seekAt に留める。 */
    const at = c.pos + Math.max(0, this.ctx.currentTime - c.at);
    /* 録音だけが進んでいるあいだは全長で切らない。曲（トラック）の終わりを越えて
       録っている所まで進む。全長（`total()`）は録音中も曲の長さのまま——シーク・
       ループ区間・書き出し・`tick()` の終端がそれを見ている（#232）。 */
    return this.playing ? Math.min(this.total(), at) : at;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  /**
   * トランスポートが進んでいるか（再生中か、録音だけが進んでいる）。プレイヘッドへの
   * 追従（#154）はこちらを見る。再生ボタンの表示は `isPlaying()`（＝`playing`）のまま。
   */
  isRolling(): boolean {
    return this.clock() !== null;
  }

  private stopSrc(t: Track): void {
    if (t.fade) {
      try {
        t.fade.disconnect();
      } catch {
        /* 既に切れている */
      }
      t.fade = null;
    }
    if (!t.src) return;
    try {
      t.src.stop();
    } catch {
      /* 既に止まっている */
    }
    t.src = null;
  }

  play(): void {
    this.cancelComparison();
    this.stopAudition();
    if (!this.tracks.length) return;
    const ctx = this.audio();
    if (ctx.state === "suspended") void ctx.resume();
    const at = ctx.currentTime + 0.06;
    this.startedAt = at;
    /* ♪ の録音中なら、ここから先に弾いた音はこの再生の位置に置く（#233）。 */
    this.markMidiClock(ctx.currentTime);
    for (const t of this.tracks) {
      this.stopSrc(t);
      this.clearRoom(t);
      /* 録り直しの録音先は、録音が終わるまで鳴らさない（#164）。 */
      if (t === this.recTarget) continue;
      this.syncRoom(t);
      const eff = t.trimEnd - t.trimStart;
      const local = this.seekAt - t.offset;
      if (local >= eff) continue;
      const s = ctx.createBufferSource();
      s.buffer = t.buf;
      /* フェードは音量ミキサー（t.gain）とは別の GainNode に張る。 */
      if (t.fadeIn > 0 || t.fadeOut > 0) {
        const f = ctx.createGain();
        scheduleFades(f.gain, at - local, eff, t.fadeIn, t.fadeOut);
        s.connect(f);
        f.connect(t.gain);
        t.fade = f;
      } else {
        s.connect(t.gain);
      }
      /* トリムは非破壊なので、start の第2・第3引数でバッファ内の範囲を切る。 */
      if (local >= 0) s.start(at, t.trimStart + local, eff - local);
      else s.start(at - local, t.trimStart, eff);
      t.src = s;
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
    this.cancelTick();
    this.emit();
    if (!quiet) this.emitFrame();
  }

  toggle(): void {
    /* 録音中の 再生/一時停止 は、録音ごと止める（#147）。再生が先に終わって
       録音だけ続いているときも、ここで再生を始めずに録音を止める。● と ♪ は
       両方とも止める（#233）。 */
    const mic = this.stopRecording();
    const midi = this.stopMidiRecord();
    if (mic || midi) {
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
    this.stopMidiRecord();
    if (this.openingMic) this.micCancelled = true;
    if (this.openingMidi) this.midiCancelled = true;
    this.cancelComparison();
    this.stopAudition();
    this.halt(true);
    this.seekAt = 0;
    this.emitFrame();
  }

  /*
   * 録音中のシークは録音を区切らない。テイクは録り始めた位置（`take.at`）から切れ目なく
   * 置かれる。再生しながらの録音では、再生だけがシーク先へ飛ぶ（今までどおり）。
   * 録音だけが進んでいるあいだ（#232）は、プレイヘッドは録音の時計のまま「いま録っている
   * 所」を指し続け、シーク先は `seekAt` に入るだけ——録音を止めると、そこへ戻る。
   */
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
      /* 録音中なら、ここから先の位置は録音の時計で進む（`clock()`・#232）。再生の時計と
         同じ値なので、プレイヘッドと時計は飛ばずに曲の終わりを越えていく。`seekAt` は
         録音を止めたときに戻る位置（今までどおり頭・#147）。 */
      this.halt(false, true);
      this.seekAt = 0;
      this.emitFrame();
      /* 録音は曲の終わりを越えて続く（#147）。止め方が分かるように残す。 */
      this.report(
        this.rec
          ? "再生を終了しました。録音は続いています … ● を押すと停止してトラックになります。"
          : this.midiRec
            ? "再生を終了しました。MIDI 録音は続いています … ♪ を押すと停止してトラックになります。"
            : "再生を終了しました。",
      );
      return;
    }
    /* 裏のタブでは、終わり（折り返し）に着く時刻に合わせて起こす。間引かれていなければ
       その時刻ちょうどに来る。 */
    this.nextTick(Math.min(BG_TICK_MS, Math.max(BG_TICK_MIN_MS, (end - t) * 1000)));
  };

  /*
   * `tick()` の回し方（#237）。折り返しと曲の終わりの判定は `tick()` にあるので、これが
   * 止まるとループが折り返さず、曲が終わっても「再生中」のまま残る。rAF は裏のタブでは
   * 止まるので、見えていないあいだはタイマーで回す。
   *
   * 遅れ: Chrome は音が聞こえているタブのタイマーを間引かないので、ふつうは遅れない。
   * 間引かれると遅れる——1 秒に 1 回の間引きで最大約 1 秒、さらに裏に 5 分以上いて
   * 30 秒以上音が出ていない（無音の区間をループしている・マスターが 0・全トラック
   * ミュート。無音の再生は「音が出ている」に数えられない）と、連鎖したタイマーは
   * 1 分に 1 回まで間引かれ、最大約 1 分遅れる（Chrome 88 の intensive throttling）。
   * その間、伴奏のソースは区間の終わりを越えて鳴り続けるが、メトロノームは区間の
   * 終わり（`clickClock()` の end）で止まる——揃って遅れるわけではない。周の区切り
   * （`markRecPass`）は折り返した時点なので、テイクは聴いていた伴奏どおりに区切られる。
   * 本当の直し方は、折り返しを前もってオーディオ時計で予約する形（メトロノームと同じ
   * 先読み・#324）。再生の組み方を作り直すことになるので、ここではそこまでやらない。
   *
   * 予約は常に 1 つだけ持つ（両方を同時に持つと、戻ってきた瞬間に 2 回折り返す）。
   */

  /** 次の `tick()` を 1 つだけ予約する。`wait` はタイマーで回すときの待ち（ms）。 */
  private nextTick(wait = BG_TICK_MS): void {
    this.cancelTick();
    if (typeof document !== "undefined" && document.hidden) this.tickTimer = setTimeout(this.tick, wait);
    else this.raf = requestAnimationFrame(this.tick);
  }

  private cancelTick(): void {
    cancelAnimationFrame(this.raf);
    if (this.tickTimer !== null) clearTimeout(this.tickTimer);
    this.tickTimer = null;
  }

  /* 裏へ回ったときは、止まる rAF を待たずにその場で回し直す。戻ったときも同じで、
     裏にいたあいだの遅れ（間引かれたタイマーの待ち）をその場で取り返す。 */
  private onVisibility = (): void => {
    if (this.playing) this.tick();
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
   * 同じ待ち（`audioEditsSettled`）を通す。
   *
   * 描く前に、ドラム / 打ち込みとストレッチの作り直しが全部載るのを待つ（`audioEditsSettled`）。
   * 全長・選択範囲・編集の番号は待った後に読む: 待っている間にテンポを変え直されても、
   * 実際に描く時点の状態で書き出す。返す `ms` は描画だけの時間で、待ちは含めない
   * （テレメトリの倍速が待ちで崩れないように。待った時間は別に添える）。
   *
   * 書き出しは描き始めた時点の音を使い、試聴には現在の編集内容と一致する結果だけを残す。
   */
  private async renderMix(scope: "mix" | "selection" = "mix"): Promise<{ rendered: AudioBuffer; ms: number; dur: number }> {
    /* 待ちの文で書き出しの進捗の文を上書きするので、待った後に戻す。 */
    const shown = this.message;
    const waited = await this.audioEditsSettled();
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
   * 格子の編集）とストレッチの掛け直しが全部載るまで待つ。オフラインでミックスを描く入口
   * （`renderMix` と Mix API の試聴）は、描く前に必ずここを通す。
   *
   * 待たずに描くと、クリップの位置と全長は新しいテンポのもの（`lengthOf` が先読みする）
   * なのに中身は古いテンポのパターン、という音が黙って書き出される。
   *
   * 待っている間に積まれた作り直し（テンポを変え直した等）も、片付くまで待ち続ける。
   * 各処理の完了・失敗を待つので、
   * 編集が止まれば抜ける。書き出しには取り消しのボタンが無いので、ここも取り消せない。
   *
   * 待ったら待った時間（ms）を、何も待たなければ null を返す（待つものが無ければその場で
   * 解決するので、待ちが無い書き出しの時間は今までと変わらない）。作り直しに失敗して
   * 古いテンポ・拍子の音やストレッチ前の音をそのまま書き出さないよう例外で止める。
   */
  private async audioEditsSettled(): Promise<number | null> {
    const t0 = performance.now();
    let waited = false;
    for (;;) {
      const patterns = this.tracks.flatMap((t) => this.patternEdits.get(t) ?? []);
      const stretches = this.tracks.flatMap((t) => this.trackStretches.get(t) ?? []);
      const pending = [...patterns, ...stretches];
      if (!pending.length) break;
      /* 文は待つと決めた時点で 1 回だけ。入口によって await の後に来る（webm は再開を待って
         から、Mix API は外から呼ばれる）ので report()。 */
      if (!waited) this.report(stretches.length ? "ストレッチの計算を待っています …" : "ドラム / 打ち込みを作り直しています …");
      waited = true;
      // oxlint-disable-next-line no-await-in-loop
      await Promise.all(pending);
    }
    /* 失敗したまま（作り直しの続きを積み直していない）でも、テンポを戻すなどして今の
       テンポ・拍子に合っていれば、鳴っているのは画面どおりの音なので止めない。 */
    const stale = this.tracks.find((t) => this.patternStale(t));
    if (stale) {
      /* 直す手段はトラックの「⚠」（作り直す・#271）。テンポを動かし直さなくても済むことを伝える。 */
      throw new Error(`${stale.name} を今のテンポ・拍子で作り直せなかったため止めました（今のテンポ・拍子に合わない音のまま書き出さないため）。${stale.name} の「⚠」（作り直す。ヘッダ、畳んでいるときは左の帯にあります）を押してから、もう一度書き出してください。`);
    }
    const failedStretch = this.tracks.find((t) => this.trackStretchErrors.has(t));
    if (failedStretch) {
      throw new Error(`${failedStretch.name} のストレッチに失敗したため止めました（${this.trackStretchErrors.get(failedStretch)}）。移調・テンポの設定を適用し直してください。`);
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
