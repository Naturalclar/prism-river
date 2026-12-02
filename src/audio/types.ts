import type { connectRoom, FxUnit, FxWiring } from "./graph";
import { defaultFxChain, type FxItem } from "../lib/fx";
import type { Peaks } from "../lib/peaks";
import type { DrumPattern } from "../lib/drums";
import type { RollPattern } from "../lib/pianoroll";
import type { BusId, BusNames, BusVols } from "../lib/store";
import type { LoopRange } from "../lib/loop";
import type { TimeDisplay } from "../lib/bars";
import type { TimeSig } from "../lib/grid";
import type { StretchParams } from "../lib/stretch";
import type { TempoMap, LocalTempo } from "../lib/tempomap";
import type { Anchor, ClipPlace } from "../lib/clips";

/* 先頭3色は騒霊三姉妹の色（HANDOFF「命名と構造」）。グループバス3本の色にも使う。
   4本目以降は同系統から外して、隣り合うトラックが混ざらないようにする。 */
export const HUE = ["#6E8FD4", "#E8735A", "#A585D6", "#E0A93B", "#63BE8C", "#D66FA0"];

export const LANE_H = 110;
export const CLIP_PAD = 6;

/**
 * バスの色。HUE の先頭3色＝三姉妹の色をそのまま使う。名前はユーザーが付けるので
 * ここには持たず、Engine の状態（Snapshot.busNames）にある（#209）。
 */
export const BUS_COLOR: Record<BusId, string> = { strings: HUE[0], winds: HUE[1], keys: HUE[2] };

/**
 * トラックエフェクトのパラメータ。プレーンなデータで、ノードとは分離。
 * 直列のエフェクトは `chain` に並び順で持つ（#260・`lib/fx.ts`）。`room` は並列の
 * 枝なので配列の外（#250 で Send A に寄せる）。
 */
export type TrackFx = {
  room: number;
  chain: FxItem[];
};

export const defaultFx = (): TrackFx => ({ room: 0, chain: defaultFxChain() });

/**
 * どの FX の配列を編集するか（#260）。今はトラックだけ。バス（#244）・マスター
 * （#245）・リターン（#250）は、ここに種類を足して `Engine` の `fxHost` に対応を書く。
 */
export type FxTarget = { kind: "track"; id: string };

/**
 * 音声（ソース・#255）。テイク（#162）はこれそのもの。1 本のトラックはソースをいくつも
 * 持ち、どれをどこで鳴らすかはクリップ（`Clip`）が決める。ソースはクリップ間で参照を
 * 共有するので、分割しても PCM は増えず、保存する音声ファイルも増えない。
 *
 * 録音中の仮クリップ（`lib/rectake.ts` の `RecTake`）とは別物。
 */
export type Source = {
  /** トラックの中で一意。クリップがどのソースを指すかの保存（番号）とは別に、画面の鍵に使う。 */
  id: string;
  /** 元ファイル名（拡張子つき）と、その中身。保存（#18）でそのまま書く。 */
  srcName: string;
  srcBytes: Blob;
  buf: AudioBuffer;
  /**
   * ストレッチ前の元バッファ（#25）。等倍のあいだは `buf` と同じ実体を指すので
   * メモリは増えない。比率を変えるときは必ずここからかけ直す——かかった音に
   * 重ねがけすると戻せなくなるうえ、回数ぶん音が痩せる。
   *
   * どのクリップからも指されていないソースは、トラックの `stretch` が変わると等倍
   * （`buf === rawBuf`）へ戻しておき、次に使うときに掛け直す（`Engine.stretchSource`）。
   */
  rawBuf: AudioBuffer;
  decodeMs: number;
  /**
   * 録った位置（#255）。テイクをクリップ単位で差し替えるときの基準。タイムラインの秒は
   * テンポで拍に付いて動く（#215）。**バッファの中の秒は等倍（`rawBuf`）の秒**——
   * 使っていないソースはストレッチを掛けずに置くので、その単位に揃えておく。
   */
  origin: Anchor;
  /**
   * このテイクを丸ごと使うときの置き方（#162 の動き）。クリップが 1 つのトラックで
   * テイクを切り替えると、今の置き方をこちらへ控え、差し替え先のこれを使う——
   * 戻したときにトリムやフェードが残っている。バッファの中の秒は等倍の秒。
   */
  home: ClipPlace;
};

/**
 * クリップ（#255）。どのソースの / どこからどこまでを（トリム）/ タイムラインのどこに
 * （`offset`）/ どんなフェードで鳴らすか。トリムとフェードは `source.buf` の中の秒
 * （ストレッチが掛かっていれば掛かった後の秒）。クリップが指すソースには必ずトラックの
 * ストレッチが掛かっている。
 */
export type Clip = ClipPlace & {
  id: string;
  source: Source;
  /** 再生セッションごとに作る。停止時に外す。 */
  src: AudioBufferSourceNode | null;
  /** 再生セッションごとに作るフェード用 GainNode。停止時に外す。 */
  fade: GainNode | null;
  /** 波形のキャッシュ（トリム範囲だけを畳んだもの）。 */
  peaks: Peaks | null;
};

export type Track = {
  id: string;
  name: string;
  /**
   * ソースの一覧（#255）。並びはテイクの番号で、保存する音声の並びでもある。
   * 1 つ以上ある（最後のクリップを消してもソースは残る）。
   */
  sources: Source[];
  /**
   * クリップの並び（#255）。空のこともある（最後のクリップを消しても空のトラックは残す）。
   * ドラム / 打ち込みはいつもちょうど 1 つ（分割の対象外）。
   */
  clips: Clip[];
  /** MIDI 由来なら元のチャンネル、そうでなければ null（#46）。 */
  midiChannel: number | null;
  /** アプリ内で作ったドラムパターン（#54）。生成トラックはこれが音の正本。 */
  drums: DrumPattern | null;
  /** ピアノロールで打ち込んだノート（#55）。同じく生成トラックの正本。 */
  roll: RollPattern | null;
  /**
   * 今の `rawBuf` をレンダーしたときの時計（#214 / #216）。ドラム / 打ち込み以外は null。
   * パターンは自分のテンポを持たないので、「この音がどのテンポで作られたか」はここで
   * しか分からない。テンポトラックの、パターンの頭から見た形（`LocalTempo`）で持つ:
   * 変わり目をまたがなければテンポ 1 つ（`[{ step: 0, bpm }]`）。テンポトラックか
   * クリップの位置が変わって、今作り直すときの時計（Engine の `neededTempo`）と違えば作り直す。
   */
  patternTempo: LocalTempo | null;
  /** タイムストレッチ / ピッチシフトの設定（#25）。null は等倍。テイク間で共通。 */
  stretch: StretchParams | null;
  gain: GainNode;
  pan: StereoPannerNode;
  vol: number;
  panv: number;
  mute: boolean;
  solo: boolean;
  /** 割り当てバス。null は Master 直結（既定）。 */
  bus: BusId | null;
  fx: TrackFx;
  /** リアルタイム側のエフェクトノード（`fx.chain` の要素 id → ノード）。パラメータはライブで触る。 */
  fxUnits: Map<string, FxUnit>;
  /** gain と pan の間に今張ってある配線。ミックスから外している間は null。 */
  fxWire: FxWiring | null;
  roomSend: ReturnType<typeof connectRoom> | null;
  color: string;
};

/** クリップの読み取り専用の姿（#255）。 */
export type ClipView = {
  id: string;
  offset: number;
  /** トリム後の実効長（秒）。 */
  duration: number;
  /** バッファ内のトリム開始（秒）。端ドラッグの基準値。 */
  trimStart: number;
  /** フェードの長さ（秒）。 */
  fadeIn: number;
  fadeOut: number;
  /** 波形のクリックで選択中（#255。トラックの選択の内側の 2 段目）。 */
  selected: boolean;
  /** 指しているソースの番号（＝テイクの番号・0 始まり）。 */
  takeIndex: number;
  /**
   * 指しているソースの id。テイクを切り替えても長さが変わらないとクリップの幅も
   * 変わらないので、波形の描き直しはこれで起こす（#165）。
   */
  sourceId: string;
  /**
   * テイクごとに、このクリップで選べるか（#255）。分割したクリップでは、差し替え先が
   * その区間を録っていなければ選べない。クリップが 1 つのトラックでは全部選べる。
   */
  takeOk: boolean[];
};

/** React に渡す読み取り専用の姿。AudioNode は含めない。 */
export type TrackView = {
  id: string;
  name: string;
  color: string;
  vol: number;
  panv: number;
  mute: boolean;
  solo: boolean;
  /** クリップの並び（#255）。空のこともある。 */
  clips: ClipView[];
  bus: BusId | null;
  fx: TrackFx;
  /** ミュート、または他がソロ中で自分はソロでない。 */
  dimmed: boolean;
  /**
   * 選択中（ヘッダのクリック、または波形のクリック）。クリップが選ばれていなければ、
   * Delete キーはトラックを消す。
   */
  selected: boolean;
  /** タイムストレッチの設定（#25）。null は等倍で、パネルの表示元。 */
  stretch: StretchParams | null;
  /** ストレッチを計算中（#25）。パネルとヘッダの表示を止めるために要る。 */
  stretching: boolean;
  /** ドラムトラックならそのパターン。格子 UI の表示元（#54）。 */
  drums: DrumPattern | null;
  /** 打ち込みトラックならそのノート列。ピアノロールの表示元（#55）。 */
  roll: RollPattern | null;
  /** テイク（ソース）の数（#162）。録り直していないトラックは 1。 */
  takeCount: number;
  /**
   * 全テイクの一覧（#165）。切り替えメニューに出す。`duration` は丸ごと使ったときの
   * 実効長（秒）——ストレッチ待ちのテイクも、掛かった後の長さで出す。
   */
  takes: { duration: number; offset: number }[];
  /** クリップを再生ヘッドで分割できるトラックか（#255。ドラム / 打ち込みは対象外）。 */
  splittable: boolean;
};

export type Telemetry = {
  sampleRate: string;
  latency: string;
  decoded: string;
  ram: string;
  offline: string;
  offlineOk: boolean;
  webm: string;
  /** MP3（LAME / WASM）のエンコード時間と倍率。#20 の計測対象。 */
  mp3: string;
  /** MIDI の内蔵シンセレンダー（音数 / ms / 倍率）。#46 の計測対象。 */
  midi: string;
  /** タイムストレッチ（Rubber Band / WASM）の処理時間と倍率。#25 の計測対象。 */
  stretch: string;
};

export type Snapshot = {
  tracks: TrackView[];
  pxPerSec: number;
  playing: boolean;
  looping: boolean;
  /** ループ区間（#88）。null なら従来どおりミックス全体を繰り返す。 */
  loop: LoopRange | null;
  duration: number;
  /**
   * プロジェクトのテンポ（BPM・#210）。正本は Engine で、ここは表示用の写し。
   * テンポトラック（#216）に点が 2 つ以上あるときは先頭の点のテンポで、再生位置の
   * テンポは時計（`Tempo`）が毎フレーム Engine から読む。
   */
  bpm: number;
  /**
   * テンポトラック（#216）。位置（拍）と BPM の点の並びで、先頭は 0 拍。点が 1 つなら
   * `bpm` と同じ。変わるたびに新しい配列になる。
   */
  tempoMap: TempoMap;
  /** テンポのレーン（ルーラーの下）を開いているか。端末の表示設定で、プロジェクトには載らない。 */
  tempoLane: boolean;
  /** プロジェクトの拍子（#219）。正本は Engine。変わるたびに新しいオブジェクトになる。 */
  timeSig: TimeSig;
  /** メトロノーム（#213）が ON か。端末の設定で、プロジェクトには載らない。 */
  metronome: boolean;
  /** メトロノームだけの音量（0〜1）。 */
  metronomeVol: number;
  /** ルーラーと時計の表示（小節・拍 / 時間・#211）。 */
  timeDisplay: TimeDisplay;
  /** 拍の格子へのスナップ（#212）が ON か。端末の設定で、プロジェクトには保存しない。 */
  gridSnap: boolean;
  masterVol: number;
  busVol: BusVols;
  /** バスの表示名（#209）。画面のバス名はすべてここから引く。 */
  busNames: BusNames;
  /** プロジェクトを置き換えた回数。変わったら開いている改名の入力欄を閉じる（#209）。 */
  projectGen: number;
  /** FX パネルを開いているトラック。無ければ null。 */
  fxId: string | null;
  /** ドラム格子を開いているトラック。無ければ null（#54）。 */
  drumsId: string | null;
  /** ピアノロールを開いているトラック。無ければ null（#55）。 */
  rollId: string | null;
  /** ストレッチのパネルを開いているトラック。無ければ null（#25）。 */
  stretchId: string | null;
  telemetry: Telemetry;
  message: string;
  /**
   * 次に元に戻すのが削除のとき、ログに「元に戻す」を添えるための、消したものの呼び名。トラックなら
   * その名前（#159）、テイクなら「録音 1 のテイク 2」のような形（#188）。
   */
  restorable: string | null;
  /**
   * 削除のあとに裏の処理の通知（進捗・完了）がログを書き替えたときの、削除の
   * 通知文。ログの文の脇に「元に戻す」と一緒に残す——文だけ替わってボタンが
   * 残ると、何を戻すボタンなのか分からない（#192）。削除の通知がそのまま
   * 出ているとき・取り消せないときは null。
   */
  undoNote: string | null;
  /** 次に元に戻す編集の名前（「音量（ボーカル）」など・#251）。無ければ null。 */
  undoLabel: string | null;
  /** 次にやり直す編集の名前（#251）。無ければ null。 */
  redoLabel: string | null;
  hasRender: boolean;
  auditioning: boolean;
  fxComparison: "preparing" | "A" | "B" | null;
  bouncing: boolean;
  /** WAV / webm / MP3 のどれかが走っている。書き出しは同時に1つだけ（#51）。 */
  exporting: boolean;
  recording: boolean;
  /**
   * テンポを変えられない間（#215）。マイク録音中と、止めてからテイクが載るまで。
   * テンポの欄と TAP を押せなくする（理由は `Engine.setBpm`）。
   */
  tempoLocked: boolean;
  openingMic: boolean;
  /**
   * 仮クリップの番号（録音の通し番号と、その中の周）。次の録音や、サイクル
   * 録音の次の周（#166）に切り替わったらキャンバスも作り直す。
   * 幅と振幅は DOM へ直接描く。停止後はデコード完了まで同じ番号を保つ。
   */
  recTakeId: string | null;
  /**
   * 仮クリップを出すレーンのトラック（#164）。録り直しならその録音先、
   * 新しいトラックに録っているなら null（末尾に仮のレーンを出す）。
   */
  recTrackId: string | null;
  /**
   * 録り直しの録音先の名前（#164）。録音中はいま録っている先、止まっている間は
   * ● を押したら録り直しになるトラック。null は「新しいトラックを作る」。
   */
  recInto: string | null;
  /** MIDI 実機入力の録音中（#56）。マイク録音とは独立。 */
  midiRecording: boolean;
  openingMidi: boolean;
  /** webm の実時間書き出し中。 */
  webmBusy: boolean;
  /** MP3（WASM）の書き出し中。 */
  mp3Busy: boolean;
  /** 書き出さずにラウドネスだけ測っている最中（#243）。 */
  loudBusy: boolean;
  /** .prism（プロジェクトファイル）を書き出し中。閉じたメニューにも出す（#160）。 */
  projectBusy: boolean;
};

export type Downloads = { save(o: { filename: string; data: Blob }): Promise<void> };

declare global {
  interface Window {
    webkitAudioContext?: typeof AudioContext;
    claude?: { use(name: "downloads"): Promise<Downloads> };
  }
}
