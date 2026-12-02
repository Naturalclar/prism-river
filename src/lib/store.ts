/**
 * プロジェクトの保存・復元（#18）。
 *
 * 設定と音声は IndexedDB の別ストアに置き、同じトランザクションで保存する。
 *
 * デコード済み PCM ではなく元ファイルを保存するのは、mp3 等なら 1/10 程度の
 * サイズで済み、復元が既存のデコード経路をそのまま通る（＝デコード時間の
 * テレメトリも自然に再計測される）ため。
 *
 * Engine はここに依存しない。Engine が出す/受けるのはシリアライズ可能な
 * `ProjectMeta` + `Blob[]` だけで、ストレージの都合はこのモジュールに閉じる。
 */

import { isTimeDisplay, type TimeDisplay } from "./bars";
import { defaultFxChain, fxChainFromLegacy, isLegacyFx, readFxChain, type FxItem } from "./fx";
import { isTimeSig, normalizeBpm, normalizeTimeSig, type TimeSig } from "./grid";
import { DEFAULT_METRONOME_VOL, normalizeMetronomeVol } from "./metronome";
import { isSingle, normalizeTempoMap, type TempoPoint } from "./tempomap";

/**
 * 保存形式のバージョン（v2: fx を追加 / v3: テイクを追加・#163 / v4: コンプの makeup・#247 /
 * v5: ソースとクリップを分ける・#255）。
 *
 * v3 で上げたのは、**古いアプリに読ませないため**。v2 までのコードは音声を
 * 「トラック1本につき1つ」と数えるので、テイクを重ねた保存を読むと音声の対応が
 * ずれ、別のテイクの音が別のトラックに載る。読めずに止まるほうがよい。
 *
 * v4 も同じ理由（`lib/fx.ts` の「保存を読むときの方針」）。v3 のコードは知らない
 * パラメータを落とすので、コンプのメイクアップ（最大 +24dB）を付けた保存を読むと
 * 黙って音量が下がり、そこで保存し直すとメイクアップが消える。v3 の保存は v4 で
 * そのまま読める（無い makeup / knee は既定値で補う）。
 *
 * v5 も同じ理由: v4 までのコードはトラック直下の `srcName` / `offset` を読むので、
 * v5 の保存は読めない（読めない保存として止まり、上書きしない・#273）。v4 までの保存は
 * v5 で「テイクの数だけのソース・クリップ 1 つ」として読める（`layoutFromLegacy`）。
 */
export const PROJECT_VERSION = 5;

/**
 * トラックエフェクトの保存の形（#260）。直列のエフェクトは `chain`（`lib/fx.ts` の
 * 配列）に並びごと持つ。`room` は並列の枝なので配列には入れず、別に持つ（#250 で
 * Send A に寄せるまで）。
 *
 * 配列になる前の保存は `{ room?, eq: { low, mid, high }, comp: { on, … } }` で、
 * `decodeMeta` が既定の並び（EQ → Comp）の 2 要素として読む。書くのは常に新しい形。
 */
export type FxMeta = {
  room?: number;
  chain: FxItem[];
};

/** v1 の保存データ（fx 無し）を読むときの補完値。engine の既定と同じ。 */
export const defaultFxMeta = (): FxMeta => ({ chain: defaultFxChain() });

/**
 * グループバスの3系統（HANDOFF「命名と構造」）。中身はどれも音量フェーダー1本の
 * 汎用サブミックスなので、画面に出す名前はユーザーが付ける（#209）。
 * `BusId` は保存データと `data-testid` の互換のための内部の識別子で、画面には出さない
 * （値が楽器名なのは、楽器名で呼んでいた頃の保存を読み続けるため）。
 * Engine もこの型を使う（store は React にも Engine にも依存しないのでここが置き場所）。
 */
export type BusId = "strings" | "winds" | "keys";
export const BUS_IDS: readonly BusId[] = ["strings", "winds", "keys"];

export type BusVols = Record<BusId, number>;
/** バスの表示名（#209）。 */
export type BusNames = Record<BusId, string>;

/**
 * バス名の長さの上限（見た目の文字数＝書記素クラスタ）。入力欄・保存の読み込みの
 * どちらも `limitBusName` で数えるので、入口によって上限が変わらない（#209）。
 * Deck を1段に収める（#195）ため、表示は更に省略することがある。
 */
export const BUS_NAME_MAX = 12;

/** 既定のバス名。名前の無い保存（#209 より前）もこれで読む。 */
export const defaultBusNames = (): BusNames => ({ strings: "バス 1", winds: "バス 2", keys: "バス 3" });

/* 書記素で数える。UTF-16 の単位（maxLength）だと絵文字が半分しか入らず、コードポイントだと
   ZWJ でつないだ絵文字（👨‍👩‍👧‍👦 は 7 コードポイント）の途中で切れる。Intl.Segmenter の無い
   環境ではコードポイントに倒す（サロゲートペアは割らない）。トラック名（lib/naming.ts・#253）も
   同じ数え方をするので外へ出している。 */
export const graphemes: ((s: string) => string[]) | null =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? (() => {
        const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
        return (s: string) => Array.from(seg.segment(s), (x) => x.segment);
      })()
    : null;

/** 上限の文字数で切る（それ以外は変えない）。入力欄では打つたびにこれを通す。 */
export function limitBusName(raw: string): string {
  const parts = graphemes ? graphemes(raw) : Array.from(raw);
  return parts.length <= BUS_NAME_MAX ? raw : parts.slice(0, BUS_NAME_MAX).join("");
}

/**
 * 入力されたバス名を保存できる形に整える（#209）。前後の空白を落とし、改行・タブは
 * 空白1つに寄せ、上限の文字数で切る。見える文字が残らなければ既定名に戻す——
 * 名前の無いバスは画面で指せなくなるため。ゼロ幅スペース・ZWJ・ソフトハイフンなどの
 * 書式文字（\p{Cf}）は `\s` に入らないので、それだけの名前も空として扱う。ただし
 * 文字列からは消さない（ZWJ は絵文字の結合に使う）。
 */
export function normalizeBusName(raw: string, bus: BusId): string {
  const s = limitBusName(raw.replace(/\s+/g, " ").trim()).trim();
  return s.replace(/[\s\p{Cf}]/gu, "") === "" ? defaultBusNames()[bus] : s;
}

/**
 * v4 までの、使っていないテイク（#163）。トリム・フェードは等倍（ストレッチ前）の秒数。
 * 読むときに v5 の形（`SourceMeta`）へ移す（`layoutFromLegacy`）。
 */
export type TakeMeta = {
  srcName: string;
  offset: number;
  trimStart: number;
  trimEnd: number;
  fadeIn: number;
  fadeOut: number;
};

/** クリップの置き方の保存（#255）。`lib/clips.ts` の `ClipPlace` と同じ 5 つの値。 */
export type PlaceMeta = {
  offset: number;
  trimStart: number;
  trimEnd: number;
  fadeIn: number;
  fadeOut: number;
};

/**
 * 音声（ソース・#255）の保存。テイク（#162）はこれそのもの。
 *
 * `origin`（録った位置）と `home`（丸ごと使うときの置き方）のバッファの中の秒は
 * **等倍（ストレッチ前）の秒数**。使っていないソースにはストレッチを掛けずに復元し、
 * 次に使うときに掛ける——全テイクを起動時に掛け直すと、聴かないテイクの数だけ
 * 復元が遅くなる。
 */
export type SourceMeta = {
  /** 元ファイル名（拡張子つき）。音声の並び（`blobSrcNames`）と復元の経路の選び分けに使う。 */
  srcName: string;
  origin: { offset: number; trimStart: number };
  home: PlaceMeta;
  /**
   * v4 までの保存から移したとき、使っていたテイクだけに付く印（書くことはない）。
   * そのテイクの値はトラック直下にあった「ストレッチ後の秒数」なので、`origin` と
   * `home` のバッファの中の秒も等倍ではない。復元側がバッファの長さの比で等倍へ直す。
   */
  used?: true;
};

/**
 * クリップの保存（#255）。`source` はそのトラックの `sources` の番号。トリム・フェードは
 * **ストレッチ後の秒数**（クリップが指すソースには必ずトラックのストレッチが掛かって
 * いる）——復元ではストレッチを先にかけてからトリムを入れる。
 */
export type ClipMeta = PlaceMeta & { source: number };

/**
 * トラックの保存（v5・#255）。音声は「ソースの一覧」、置き方は「クリップの並び」で持つ。
 * ソースはクリップから番号で指すので、分割しても音声は増えない。クリップは空でもよい
 * （最後のクリップを消しても空のトラックは残す）。ソースは 1 つ以上。
 */
export type TrackMeta = {
  id?: string;
  name: string;
  vol: number;
  panv: number;
  mute: boolean;
  solo: boolean;
  fx: FxMeta;
  color: string;
  /** 割り当てバス。無印（バス導入前の保存）と null は Master 直結。 */
  bus?: BusId | null;
  /** MIDI 由来トラックの元チャンネル（#46）。復元時に同じチャンネルだけ鳴らし直す。 */
  midiChannel?: number;
  /** タイムストレッチ / ピッチシフト（#25）。無印（導入前の保存）と null は等倍。テイク間で共通。 */
  stretch?: { tempo: number; semitones: number } | null;
  sources: SourceMeta[];
  clips: ClipMeta[];
};

/**
 * v4 までのトラックの保存。使っているテイクの中身がトラック直下（`srcName` / `offset` /
 * トリム / フェード）にあり、使っていないテイクが `takes` に並ぶ（使っている枠は `null`）。
 * 読むときに「テイクの数だけのソース・クリップ 1 つ」へ移す（#255 の決定 6）。
 */
export type LegacyTrackMeta = Omit<TrackMeta, "sources" | "clips"> & {
  srcName: string;
  offset: number;
  trimStart: number;
  trimEnd: number;
  fadeIn: number;
  fadeOut: number;
  takes?: (TakeMeta | null)[];
};

const placeOfMeta = (p: PlaceMeta): PlaceMeta => ({
  offset: p.offset,
  trimStart: p.trimStart,
  trimEnd: p.trimEnd,
  fadeIn: p.fadeIn,
  fadeOut: p.fadeOut,
});

/**
 * v4 までのトラックを v5 の形へ移す（#255）。テイクの数だけソースを作り、使っていた
 * テイクを指すクリップを 1 つ置く。テイクの並び＝ソースの並びなので、音声の並び
 * （`blobSrcNames`）は前の版と同じ。録った位置は分からないので、各テイクの置き方
 * （位置とトリムの頭）を録った位置とみなす。
 */
export function layoutFromLegacy(t: LegacyTrackMeta): Pick<TrackMeta, "sources" | "clips"> {
  const slots = t.takes ?? [null];
  const sources: SourceMeta[] = slots.map((k) =>
    k
      ? { srcName: k.srcName, origin: { offset: k.offset, trimStart: k.trimStart }, home: placeOfMeta(k) }
      : { srcName: t.srcName, origin: { offset: t.offset, trimStart: t.trimStart }, home: placeOfMeta(t), used: true },
  );
  return { sources, clips: [{ source: Math.max(0, slots.indexOf(null)), ...placeOfMeta(t) }] };
}

/**
 * 音声（Blob）の並びに対応する元ファイル名。並びは「トラック順、その中でソース
 * （テイク）順」。保存する側（`Engine.exportProject`）と読む側（ここと
 * `projectfile.ts`）が、この1つの関数で同じ順を見る。
 */
export function blobSrcNames(meta: ProjectMeta): string[] {
  return meta.tracks.flatMap((t) => t.sources.map((k) => k.srcName));
}

/**
 * 音声の並びの中で、各トラックのソースがどこから始まるか。復元側が
 * `blobs.slice(start, start + count)` で自分のぶんを取るのに使う。
 */
export function takeBlobRanges(meta: ProjectMeta): { start: number; count: number }[] {
  let start = 0;
  return meta.tracks.map((t) => {
    const count = t.sources.length;
    const range = { start, count };
    start += count;
    return range;
  });
}

export type ProjectMeta = {
  version: number;
  savedAt: number;
  masterVol: number;
  pxPerSec: number;
  /** バス音量。無印（バス導入前の保存）は全バス 1.0 扱い。 */
  busVol?: BusVols;
  /** バスの表示名（#209）。無印（改名できるようになる前の保存）は既定名で読む。 */
  busNames?: BusNames;
  /** ループ区間（#88）。無印（区間導入前の保存）と null は全体ループ。 */
  loop?: { start: number; end: number } | null;
  /** プロジェクトのテンポ（#210）。無印（テンポ導入前の保存）は 120。 */
  bpm?: number;
  /** ルーラーと時計の表示（#211）。無印（小節表示の導入前の保存）は時間表示。 */
  timeDisplay?: TimeDisplay;
  /** プロジェクトの拍子（#219）。無印（拍子を選べるようになる前の保存）は 4/4。 */
  timeSig?: TimeSig;
  /**
   * テンポトラック（#216）。位置（拍）と BPM の点の並び。点が 1 つ（曲全体で 1 つの
   * テンポ）のときは書かず、`bpm` だけの今までの形のまま。書くときも `bpm` は先頭の点の
   * テンポにそろえる（この項目を知らない古いビルドは、`bpm` だけの曲として読む）。
   */
  tempoMap?: TempoPoint[];
  tracks: TrackMeta[];
};

/* ── メタの符号化（純粋関数・単体テスト対象） ─────────────────────────── */

export function encodeMeta(meta: ProjectMeta): string {
  return JSON.stringify(meta);
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const str = (v: unknown): v is string => typeof v === "string";
const bool = (v: unknown): v is boolean => typeof v === "boolean";

/** 保存の fx を読む。新しい形（配列）も、配列になる前の形も受ける。壊れていれば null。 */
function readFxMeta(v: unknown): FxMeta | null {
  if (typeof v !== "object" || v === null) return null;
  const f = v as { room?: unknown; chain?: unknown };
  if (f.room !== undefined && !num(f.room)) return null;
  const room = f.room === undefined ? {} : { room: f.room };
  if (f.chain !== undefined) {
    /* 欠けたパラメータは既定値で補われ、知らない種類は null になる（方針は lib/fx.ts）。 */
    const chain = readFxChain(f.chain);
    return chain ? { ...room, chain } : null;
  }
  return isLegacyFx(v) ? { ...room, chain: fxChainFromLegacy(v) } : null;
}

/** トラックの共通フィールド（音声と置き方を除く。どの版でも同じ部分）。 */
function isTrackCommon(t: Record<string, unknown>): boolean {
  return (
    str(t.name) &&
    str(t.color) &&
    bool(t.mute) &&
    bool(t.solo) &&
    num(t.vol) &&
    num(t.panv) &&
    /* バス導入前の保存には無いフィールドなので、欠けていてもよい。 */
    (t.bus === undefined || t.bus === null || BUS_IDS.includes(t.bus as BusId)) &&
    /* MIDI 導入前の保存にも無い。 */
    (t.midiChannel === undefined || num(t.midiChannel)) &&
    /* ストレッチ導入前の保存にも無い。null（＝等倍）も正当な値。 */
    (t.stretch === undefined || t.stretch === null || isStretchMeta(t.stretch))
  );
}

function isPlace(v: unknown): v is PlaceMeta {
  if (typeof v !== "object" || v === null) return false;
  const k = v as Record<string, unknown>;
  return num(k.offset) && num(k.trimStart) && num(k.trimEnd) && num(k.fadeIn) && num(k.fadeOut);
}

/** v4 までのトラック（fx を除く。fx の有無は版で決まる）。 */
function isLegacyTrack(v: unknown): v is Omit<LegacyTrackMeta, "fx"> & { fx?: unknown } {
  if (typeof v !== "object" || v === null) return false;
  const t = v as Record<string, unknown>;
  return (
    isTrackCommon(t) &&
    str(t.srcName) &&
    isPlace(v) &&
    /* テイク導入前の保存にも無い（#163）。 */
    (t.takes === undefined || isTakeSlots(t.takes))
  );
}

function isSourceMeta(v: unknown): v is SourceMeta {
  if (typeof v !== "object" || v === null) return false;
  const k = v as Record<string, unknown>;
  const o = k.origin as Record<string, unknown> | null;
  return str(k.srcName) && typeof o === "object" && o !== null && num(o.offset) && num(o.trimStart) && isPlace(k.home);
}

/** v5 のトラック（#255）。ソースは 1 つ以上、クリップは今あるソースの番号を指す。 */
function isTrackV4(v: unknown): v is Omit<TrackMeta, "fx"> & { fx?: unknown } {
  if (typeof v !== "object" || v === null) return false;
  const t = v as Record<string, unknown>;
  if (!isTrackCommon(t) || !Array.isArray(t.sources) || !Array.isArray(t.clips)) return false;
  const n = t.sources.length;
  return (
    n > 0 &&
    t.sources.every(isSourceMeta) &&
    t.clips.every((c) => isPlace(c) && Number.isInteger((c as { source?: unknown }).source) && (c as ClipMeta).source >= 0 && (c as ClipMeta).source < n)
  );
}

function isTakeMeta(v: unknown): v is TakeMeta {
  if (typeof v !== "object" || v === null) return false;
  return str((v as Record<string, unknown>).srcName) && isPlace(v);
}

/**
 * テイクの枠。`null`（＝使っているテイク）がちょうど1つ要る。0 個だと使う
 * テイクが決まらず、2 個以上だと音声の数が合わなくなる。
 */
function isTakeSlots(v: unknown): v is (TakeMeta | null)[] {
  if (!Array.isArray(v)) return false;
  return v.filter((k) => k === null).length === 1 && v.every((k) => k === null || isTakeMeta(k));
}

function isStretchMeta(v: unknown): v is { tempo: number; semitones: number } {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return num(r.tempo) && num(r.semitones);
}

function isLoop(v: unknown): v is { start: number; end: number } {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return num(r.start) && num(r.end);
}

function isBusVols(v: unknown): v is BusVols {
  if (typeof v !== "object" || v === null) return false;
  const b = v as Record<string, unknown>;
  return BUS_IDS.every((id) => num(b[id]));
}

/** 3本とも normalizeBusName に通した名前。余分なキーは落とす。 */
function busNamesOf(names: BusNames): BusNames {
  const out = defaultBusNames();
  for (const id of BUS_IDS) out[id] = normalizeBusName(names[id], id);
  return out;
}

function isBusNames(v: unknown): v is BusNames {
  if (typeof v !== "object" || v === null) return false;
  const b = v as Record<string, unknown>;
  return BUS_IDS.every((id) => str(b[id]));
}

/**
 * 検証済みのトラックを、今の形（v5）の `TrackMeta` にして返す。v4 までは
 * `layoutFromLegacy` で移す。トラック直下の古いフィールドは落とす（同じ値を 2 か所に
 * 持たない）。
 */
function trackOf(t: Record<string, unknown> & { fx?: unknown }, legacy: boolean): TrackMeta {
  const layout = legacy
    ? layoutFromLegacy(t as unknown as LegacyTrackMeta)
    : {
        sources: (t.sources as SourceMeta[]).map((k) => ({ srcName: k.srcName, origin: { offset: k.origin.offset, trimStart: k.origin.trimStart }, home: placeOfMeta(k.home) })),
        clips: (t.clips as ClipMeta[]).map((c) => Object.assign(placeOfMeta(c), { source: c.source })),
      };
  const out: TrackMeta = {
    name: t.name as string,
    vol: t.vol as number,
    panv: t.panv as number,
    mute: t.mute as boolean,
    solo: t.solo as boolean,
    fx: readFxMeta(t.fx) ?? defaultFxMeta(),
    color: t.color as string,
    ...layout,
  };
  if (t.id !== undefined) out.id = t.id as string;
  if (t.bus !== undefined) out.bus = t.bus as BusId | null;
  if (t.midiChannel !== undefined) out.midiChannel = t.midiChannel as number;
  if (t.stretch !== undefined) out.stretch = t.stretch as TrackMeta["stretch"];
  return out;
}

/**
 * 保存されていた JSON を検証して返す。壊れている・版が合わない場合は null。
 * v1（fx 無し）は fx を既定値で補って読む（既存の保存データを壊さない）。
 * v4 までのトラックは「ソースがテイクの数だけ・クリップ 1 つ」として読む（#255）。
 * 例外は投げない（起動時に毎回通る道なので）。null は「保存なし」ではない——
 * 記録があるのに null なら、`loadProject` が `UnreadableSaveError` にして分ける（#273）。
 */
export function decodeMeta(json: string | null): ProjectMeta | null {
  if (!json) return null;
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const m = v as Record<string, unknown>;
  if (m.version !== 1 && m.version !== 2 && m.version !== 3 && m.version !== 4 && m.version !== PROJECT_VERSION) return null;
  if (!num(m.savedAt) || !num(m.masterVol) || !num(m.pxPerSec)) return null;
  if (m.busVol !== undefined && !isBusVols(m.busVol)) return null;
  /* 改名（#209）より前の保存には無い。 */
  if (m.busNames !== undefined && !isBusNames(m.busNames)) return null;
  /* 区間導入前の保存には無い。null（＝全体ループ）も正当な値。 */
  if (m.loop !== undefined && m.loop !== null && !isLoop(m.loop)) return null;
  /* テンポ導入前の保存には無い（#210）。あるのに数でない保存は信用しない。 */
  if (m.bpm !== undefined && !num(m.bpm)) return null;
  if (!Array.isArray(m.tracks)) return null;
  /* v5（#255）はソースとクリップ、v4 まではトラック直下に使っているテイク。 */
  const legacy = m.version !== PROJECT_VERSION;
  if (!m.tracks.every(legacy ? isLegacyTrack : isTrackV4)) return null;
  const tracks = m.tracks as (Record<string, unknown> & { fx?: unknown })[];
  if (m.version !== 1 && !tracks.every((t) => readFxMeta(t.fx))) return null;
  /* テイクは v3 から。それより前の版に付いていたら、その保存は信用しない。 */
  if ((m.version === 1 || m.version === 2) && tracks.some((t) => t.takes !== undefined)) return null;
  return {
    version: PROJECT_VERSION,
    savedAt: m.savedAt,
    masterVol: m.masterVol,
    pxPerSec: m.pxPerSec,
    ...(m.busVol !== undefined ? { busVol: m.busVol as BusVols } : {}),
    /* 手で書き換えた長すぎる名前・空の名前も、画面から付けたときと同じ形に揃えて読む。 */
    ...(isBusNames(m.busNames) ? { busNames: busNamesOf(m.busNames) } : {}),
    ...(isLoop(m.loop) ? { loop: m.loop } : {}),
    /* 範囲外の値は読むときに 40〜240 へ丸める。無い保存は 120。テンポトラックがあれば
       その先頭の点（下の `tempoMapOf` がそろえる）。 */
    bpm: normalizeBpm(m.bpm),
    /* 小節表示の導入前の保存には無い（#211）。知らない値も捨てて既定（時間表示）で読む:
       見え方だけの設定なので、あとの版が増やした値のせいで古い版がプロジェクトごと
       読めなくなるのは釣り合わない。 */
    ...(isTimeDisplay(m.timeDisplay) ? { timeDisplay: m.timeDisplay } : {}),
    /* 拍子を選べるようになる前の保存には無い（#219）。選べない値（分子 0、分母 3 など）も
       捨てて 4/4 で読む: 小節線の位置が変わるだけで音は同じなので、プロジェクトごと
       読めなくするのは釣り合わない。 */
    ...(isTimeSig(m.timeSig) ? { timeSig: normalizeTimeSig(m.timeSig) } : {}),
    /* テンポトラック（#216）は無い保存が普通（点が 1 つ）。崩れた並び（並びが乱れている・
       数でない・範囲外・空）も、プロジェクトごと読めなくはせず、直せるものは直し、
       直せなければ `bpm` だけのテンポで読む。点が 1 つに落ちたら書かない形にそろえる。 */
    ...tempoMapOf(m.tempoMap, normalizeBpm(m.bpm)),
    tracks: tracks.map((t) => trackOf(t, legacy)),
  };
}

function tempoMapOf(v: unknown, bpm: number): { bpm?: number; tempoMap?: TempoPoint[] } {
  if (v === undefined) return {};
  const map = normalizeTempoMap(v, bpm);
  /* 点が 1 つに落ちた並びも、その点のテンポを `bpm` にする（0 拍の点が `bpm` と違う値の保存）。 */
  return isSingle(map) ? { bpm: map[0].bpm } : { bpm: map[0].bpm, tempoMap: map.map((p) => ({ ...p })) };
}

/**
 * 保存されていたメタが読めない理由（#273）。`decodeMeta` が null を返したときに、
 * 版が新しいのか、それ以外の破損なのかを分けて伝える——新しい版なら「直ったビルド
 * （新しい版）で開ける」ので、捨てずに書き出しておく意味がある。
 */
export function unreadableMetaReason(json: string | null): string {
  let version: unknown;
  try {
    version = json ? (JSON.parse(json) as { version?: unknown } | null)?.version : undefined;
  } catch {
    version = undefined;
  }
  if (typeof version === "number" && version > PROJECT_VERSION) {
    return `保存された設定は新しい版（v${version}）で書かれています。このアプリが読めるのは v${PROJECT_VERSION} までです`;
  }
  return "保存された設定（project.json）が壊れています";
}

/**
 * 端末内に保存は**ある**のに読めない（#273）。保存が無い（初回）とは分けて投げる——
 * 無いなら自動保存してよいが、読めないものの上に自動保存すると元の音声ごと消える。
 */
export class UnreadableSaveError extends Error {
  /** メタも音声も揃っていたのにデコードで失敗した保存（#189）の保存日時。 */
  readonly decodedAt?: number;
  constructor(message: string, decodedAt?: number) {
    super(message);
    this.name = "UnreadableSaveError";
    if (decodedAt !== undefined) this.decodedAt = decodedAt;
  }
}

/**
 * 自動保存を止めている理由（#273）。
 * - `content`: 保存はあるが中身が読めない（メタが壊れている・新しい版・音声の欠け・
 *   デコード失敗）。書き出す / 捨てるを選べる
 * - `access`: 保存を読み取る途中で失敗した（一時的なことがある）。再読み込みを勧める
 * - `nostore`: この環境では IndexedDB そのものが使えない。選べることは無い
 * `decodedAt` は、メタも音声も揃っていたのにデコードで失敗した保存（#189）の保存日時。
 * 「捨てる」の前の読み直しで同じ保存か見分けるのに使う。
 */
export type SaveBlock = {
  kind: "content" | "access" | "nostore";
  reason: string;
  decodedAt?: number;
};

/**
 * この環境では IndexedDB そのものが使えない（#273）。プライベートブラウズなどで
 * `indexedDB` が無い・開こうとすると InvalidStateError / SecurityError になる場合。
 * 「保存が読めない」とは分ける——保存があるかどうかも分からず、書き出しも捨てるも
 * できないので、利用者に出す選択肢が違う。
 */
export class StoreUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreUnavailableError";
  }
}

/* その環境で IndexedDB が使えないことを表す例外か。一時的な失敗（読み取り中の例外、
   AbortError など）はここに入れない——再読み込みで直ることがあるため。 */
function unavailable(err: unknown): boolean {
  return err instanceof DOMException && (err.name === "InvalidStateError" || err.name === "SecurityError");
}

/* ── ストレージ本体 ───────────────────────────────────────────────────── */

const META_KEY = "prism-river.project";
const AUTO_KEY = "prism-river.autosave";
const GRID_SNAP_KEY = "prism-river.gridsnap";
const TEMPO_LANE_KEY = "prism-river.tempolane";
const RACK_KEY = "prism-river.rack";
const DB_NAME = "prism-river";
const DB_STORE = "audio";
const PROJECT_STORE = "project";

/**
 * 自動保存（#80）を使うか。既定は ON。
 *
 * 切れるようにしてあるのは、**保存が痕跡になる場面があるから**——共用の端末で
 * 触るときなど。「保存データを消す」だけでは、次に何か触った瞬間また書かれる。
 */
export function autoSaveOn(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) !== "off";
  } catch {
    /* localStorage が使えない環境では、そもそも保存できないので OFF 扱い。 */
    return false;
  }
}

export function setAutoSaveOn(on: boolean): void {
  try {
    localStorage.setItem(AUTO_KEY, on ? "on" : "off");
  } catch {
    /* 保存できないだけなので、この設定も諦めてよい。 */
  }
}

/*
 * メトロノーム（#213）の ON / OFF と音量。プロジェクトではなく**端末の設定**として
 * 自動保存のスイッチと同じ場所に置く。自動保存はトラックが 0 本のあいだ書かない
 * ので、`ProjectMeta` に載せると、いちばん要る場面（何も無い所から最初の 1 本を
 * 録る）で覚えてくれない。新規プロジェクトでも消さない。
 */
const METRONOME_KEY = "prism-river.metronome";
const METRONOME_VOL_KEY = "prism-river.metronome-vol";

/** 既定は OFF。 */
export function metronomeOn(): boolean {
  try {
    return localStorage.getItem(METRONOME_KEY) === "on";
  } catch {
    return false;
  }
}

export function setMetronomeOn(on: boolean): void {
  try {
    localStorage.setItem(METRONOME_KEY, on ? "on" : "off");
  } catch {
    /* 覚えられないだけで、この場では切り替わる。 */
  }
}

export function metronomeVol(): number {
  try {
    const raw = localStorage.getItem(METRONOME_VOL_KEY);
    /* 未保存（null）を Number() に通すと 0＝無音になるので、先に分ける。 */
    return normalizeMetronomeVol(raw === null || raw.trim() === "" ? undefined : Number(raw));
  } catch {
    return DEFAULT_METRONOME_VOL;
  }
}

export function setMetronomeVol(vol: number): void {
  try {
    localStorage.setItem(METRONOME_VOL_KEY, String(normalizeMetronomeVol(vol)));
  } catch {
    /* 同上。 */
  }
}

/**
 * テンポのレーン（ルーラーの下・#216）を開いておくか。既定は閉じる（今までの画面の
 * まま）。スナップと同じく端末の表示の好みで、プロジェクトには載せない。
 */
export function tempoLaneOn(): boolean {
  try {
    return localStorage.getItem(TEMPO_LANE_KEY) === "open";
  } catch {
    return false;
  }
}

export function setTempoLaneOn(on: boolean): void {
  try {
    localStorage.setItem(TEMPO_LANE_KEY, on ? "open" : "closed");
  } catch {
    /* 保存できなくても、開いている間はそのまま使える。 */
  }
}

/**
 * 拍の格子へのスナップ（#212）を使うか。既定は ON。
 *
 * プロジェクトではなく端末の設定にしてある（自動保存の切り替えと同じ置き場所）。
 * 「格子に合わせて並べたいか」は曲ではなく作業のしかたの好みで、プロジェクトを
 * 開き直すたびに戻るものではない。localStorage が使えなくても既定の ON で動く。
 */
export function gridSnapOn(): boolean {
  try {
    return localStorage.getItem(GRID_SNAP_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setGridSnapOn(on: boolean): void {
  try {
    localStorage.setItem(GRID_SNAP_KEY, on ? "on" : "off");
  } catch {
    /* 覚えておけないだけで、このセッションの切り替えは効く。 */
  }
}

/**
 * ヘッダ列（.rack）を開いておくか（#225）。この端末の表示の好みで、プロジェクトの
 * 中身ではないので Engine のスナップショットにも保存データにも入れない。
 * 自分で開け閉めしたことが無ければ null（画面の幅で決める）。
 */
export function rackOpenSaved(): boolean | null {
  try {
    const v = localStorage.getItem(RACK_KEY);
    return v === "open" ? true : v === "closed" ? false : null;
  } catch {
    /* localStorage が使えない環境（プライベートモード等）では、毎回幅で決める。 */
    return null;
  }
}

export function setRackOpenSaved(open: boolean): void {
  try {
    localStorage.setItem(RACK_KEY, open ? "open" : "closed");
  } catch {
    /* 覚えられないだけで、いまの開け閉めは効いている。 */
  }
}

/**
 * 音声（Blob）の顔ぶれが前回の保存と同じか。**同一性で見る**——中身の比較は
 * しない。`Blob` は差し替えなければ同じオブジェクトのままなので、トラックの
 * 増減と生成トラックの再レンダー（新しい Blob になる）だけが false になる。
 *
 * 自動保存が「メタだけ書けばよいか / 音声も書き直すか」をこれで決める。
 * 呼び出し漏れの起きる版番号方式ではなく実物を見るので、`srcBytes` を
 * 差し替える経路が将来増えても勝手に効く。
 */
export function sameBlobs(now: Blob[], saved: Blob[] | null): boolean {
  if (!saved || now.length !== saved.length) return false;
  return now.every((b, i) => b === saved[i]);
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      if (typeof indexedDB === "undefined") throw new StoreUnavailableError("この環境では IndexedDB が使えません");
      req = indexedDB.open(DB_NAME, 2);
    } catch (err) {
      reject(unavailable(err) ? new StoreUnavailableError(`この環境では IndexedDB が使えません（${(err as Error).name}）`) : err);
      return;
    }
    let migrated = false;
    req.addEventListener("upgradeneeded", (event) => {
      if (!req.result.objectStoreNames.contains(DB_STORE)) req.result.createObjectStore(DB_STORE);
      const project = req.result.createObjectStore(PROJECT_STORE);
      if (event.oldVersion === 1) {
        const json = localStorage.getItem(META_KEY);
        if (json) {
          project.put({ json, audioId: "legacy" }, "current");
          migrated = true;
        }
      }
    });
    req.addEventListener("success", () => {
      // 旧メタは移行トランザクション成功後にだけ片付ける。
      if (migrated) {
        try { localStorage.removeItem(META_KEY); } catch { /* 移行済み */ }
      }
      req.result.addEventListener("versionchange", () => req.result.close());
      resolve(req.result);
    });
    req.addEventListener("error", () =>
      reject(
        unavailable(req.error)
          ? new StoreUnavailableError(`この環境では IndexedDB が使えません（${req.error?.name}）`)
          : (req.error ?? new Error("IndexedDB を開けませんでした")),
      ),
    );
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.addEventListener("complete", () => resolve());
    tx.addEventListener("error", () =>
      reject(tx.error ?? new Error("IndexedDB への書き込みに失敗しました")),
    );
    tx.addEventListener("abort", () =>
      reject(tx.error ?? new Error("IndexedDB への書き込みが中断されました")),
    );
  });
}

type SavedRecord = { json: string; audioId: string };
let lastAudio: { id: string; blobs: Blob[] } | null = null;

function read<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.addEventListener("success", () => resolve(req.result));
    req.addEventListener("error", () => reject(req.error));
  });
}

async function withProject<T>(
  mode: IDBTransactionMode,
  work: (audio: IDBObjectStore, project: IDBObjectStore) => Promise<T>,
): Promise<T> {
  const db = await openDb();
  try {
    const tx = db.transaction([DB_STORE, PROJECT_STORE], mode);
    const finished = done(tx);
    try {
      const result = await work(tx.objectStore(DB_STORE), tx.objectStore(PROJECT_STORE));
      await finished;
      return result;
    } catch (err) {
      try { tx.abort(); } catch { /* 既に終了している */ }
      await finished.catch(() => {});
      throw err;
    }
  } finally {
    db.close();
  }
}

/** メタと音声を一度に確定する。別タブが音声を更新していたら、同じ配列でも書き直す。 */
export async function saveProject(meta: ProjectMeta, blobs: Blob[]): Promise<void> {
  const id = await withProject("readwrite", async (audio, project) => {
    const previous: SavedRecord | undefined = await read(project.get("current"));
    let audioId = previous?.audioId;
    if (!audioId || audioId !== lastAudio?.id || !sameBlobs(blobs, lastAudio.blobs)) {
      requestPersist();
      audioId = crypto.getRandomValues(new Uint32Array(4)).join("-");
      audio.clear();
      blobs.forEach((blob, i) => audio.put(blob, i));
    }
    project.put({ json: encodeMeta(meta), audioId }, "current");
    return audioId;
  });
  lastAudio = { id, blobs };
}

/** 1つの読み取りトランザクションで揃ったメタと音声を読む。 */
export async function loadProject(onMeta?: (meta: ProjectMeta) => void): Promise<{ meta: ProjectMeta; blobs: Blob[] } | null> {
  return withProject("readonly", async (audio, project) => {
    const record: SavedRecord | undefined = await read(project.get("current"));
    if (!record) {
      /* 設定が無いのに音声だけ残っている保存（v1 の DB で localStorage のメタだけを
         失った場合など）も「保存が無い」とは見なさない。見なすと最初の自動保存が
         `audio.clear()` で音声を消す（#273）。 */
      if ((await read(audio.count())) > 0) {
        throw new UnreadableSaveError("保存された設定が見つかりません（音声だけが残っています）");
      }
      return null;
    }
    const meta = decodeMeta(typeof record.json === "string" ? record.json : null);
    if (!meta) throw new UnreadableSaveError(unreadableMetaReason(typeof record.json === "string" ? record.json : null));
    onMeta?.(meta);
    /* 音声はテイクの数だけある（#163）。トラックの本数で数えると、録り直した
       トラックより後ろの音声が読まれない。 */
    const blobs = await Promise.all(blobSrcNames(meta).map(async (_, i) => {
      const blob = await read(audio.get(i));
      if (!(blob instanceof Blob)) throw new UnreadableSaveError("保存された音声データが見つかりません");
      return blob;
    }));
    lastAudio = { id: record.audioId, blobs };
    return { meta, blobs };
  });
}

/**
 * 読めなかった保存の中身（#273）。メタは文字列のまま（記録が無ければ ""）、音声は
 * IndexedDB のキーごと。`skipped` は音声のストアにあったのに Blob でなかった値の数
 * （手で書き換えた保存など。書き出しには入れられないので数だけ伝える）。
 */
export type RawSave = { json: string; audio: { key: IDBValidKey; blob: Blob }[]; skipped: number };

/**
 * 端末内の保存を、**検証せずに**そのまま読む（#273）。読めなかった保存を `.prism` に
 * 書き出すためのもので、`decodeMeta` も音声の数合わせも通さない——どこが壊れて
 * いても、後で直ったビルドで開けるように中身を落とさず持ち出す。保存が無ければ null。
 */
export async function loadRawSave(): Promise<RawSave | null> {
  return withProject("readonly", async (audio, project) => {
    const [record, keys, values] = await Promise.all([
      read<unknown>(project.get("current")),
      read(audio.getAllKeys()),
      read(audio.getAll()),
    ]);
    if (record === undefined && keys.length === 0) return null;
    const r = record as Partial<SavedRecord> | null | undefined;
    let json: string;
    if (record === undefined) json = "";
    else if (typeof r?.json === "string") json = r.json;
    else {
      /* 手で書き換えられて形まで違う記録も、見える形で残す。 */
      try {
        json = JSON.stringify(record) ?? "";
      } catch {
        json = String(record);
      }
    }
    const items = keys.flatMap((key, i) => {
      const blob: unknown = values[i];
      return blob instanceof Blob ? [{ key, blob }] : [];
    });
    return { json, audio: items, skipped: keys.length - items.length };
  });
}

export async function clearProject(): Promise<void> {
  await withProject("readwrite", async (audio, project) => {
    audio.clear();
    project.clear();
  });
  lastAudio = null;
}

/**
 * ブラウザ都合の自動削除を減らすための永続化要求。拒否されても保存自体は
 * 成立する（evictable なだけ）ので、結果は気にしない。
 */
export function requestPersist(): void {
  try {
    void navigator.storage?.persist?.().catch(() => {});
  } catch {
    /* storage API が無いだけ */
  }
}
