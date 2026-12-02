import type { TimeDisplay } from "../lib/bars";
import type { TimeSig } from "../lib/grid";
import type { LoopRange } from "../lib/loop";
import { rescaleSeconds } from "../lib/stretch";
import { PROJECT_VERSION, type BusNames, type BusVols, type ProjectMeta, type TakeMeta } from "../lib/store";
import { eachTake } from "../lib/takes";
import type { Take, Track } from "./types";

/**
 * 使っていないテイクの保存値（#163）。秒数は等倍（ストレッチ前）に直して書く。
 * 退避中のテイクは、ストレッチが掛かったままのもの（設定が変わっていない間）と
 * 等倍へ戻したものが混ざる。復元側は掛けずに読むので、書く側で揃えておく。
 */
function takeMetaOf(k: Take): TakeMeta {
  const from = k.buf.duration;
  const to = k.rawBuf.duration;
  const raw = (sec: number) => (k.buf === k.rawBuf ? sec : rescaleSeconds(sec, from, to));
  return {
    srcName: k.srcName,
    offset: k.offset,
    trimStart: raw(k.trimStart),
    trimEnd: raw(k.trimEnd),
    fadeIn: raw(k.fadeIn),
    fadeOut: raw(k.fadeOut),
  };
}

/**
 * 保存する音声の並び。「トラック順、その中でテイク順」で、読む側は
 * `lib/store.ts` の `blobSrcNames()` / `takeBlobRanges()` で同じ順を見る。
 */
export function projectBlobsOf(tracks: Track[]): Blob[] {
  return tracks.flatMap((t) => eachTake<Take>(t).map((k) => k.srcBytes));
}

/**
 * シリアライズ可能な現在状態を組む（保存 #18 の出力側）。ストレージの都合は
 * lib/store 側、復元（デコードとノードの組み直し）は Engine 側に置く。
 */
export function projectMetaOf(
  tracks: Track[],
  masterVol: number,
  pxPerSec: number,
  busVol: BusVols,
  busNames: BusNames,
  loop: LoopRange | null,
  bpm: number,
  timeDisplay: TimeDisplay,
  timeSig: TimeSig,
): ProjectMeta {
  /* テンポを変えた直後、ドラム / 打ち込みの作り直しが終わるまでは、トラックの
     トリムとフェードが「前のテンポの秒数」のまま残っている（#214）。そのまま書くと
     「新しいテンポ＋古い秒数」という食い違った保存になり、読み戻すとクリップが
     途中で切れる（読んだ側には、秒数が古いと知る手がかりが無い）。作り直しが
     掛ける比率（尺は BPM に反比例）を先に掛けて、いつ書いても辻褄の合う値にする。 */
  const sec = (t: Track, v: number) =>
    t.patternBpm === null || t.patternBpm === bpm ? v : rescaleSeconds(v, bpm, t.patternBpm);
  return {
    version: PROJECT_VERSION,
    savedAt: Date.now(),
    masterVol,
    pxPerSec,
    busVol: { ...busVol },
    busNames: { ...busNames },
    loop: loop ? { ...loop } : null,
    bpm,
    timeDisplay,
    timeSig: { ...timeSig },
    tracks: tracks.map((t) => ({
      id: t.id,
      name: t.name,
      srcName: t.srcName,
      vol: t.vol,
      panv: t.panv,
      mute: t.mute,
      solo: t.solo,
      offset: t.offset,
      trimStart: sec(t, t.trimStart),
      trimEnd: sec(t, t.trimEnd),
      fadeIn: sec(t, t.fadeIn),
      fadeOut: sec(t, t.fadeOut),
      fx: { room: t.fx.room, eq: { ...t.fx.eq }, comp: { ...t.fx.comp } },
      color: t.color,
      bus: t.bus,
      ...(t.midiChannel === null ? {} : { midiChannel: t.midiChannel }),
      ...(t.stretch === null ? {} : { stretch: { ...t.stretch } }),
      /* 録り直していないトラックには書かない（v2 までと同じ形のまま）。 */
      ...(t.takes.length > 1 ? { takes: t.takes.map((k) => (k ? takeMetaOf(k) : null)) } : {}),
    })),
  };
}
