import type { TimeDisplay } from "../lib/bars";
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
): ProjectMeta {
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
    tracks: tracks.map((t) => ({
      id: t.id,
      name: t.name,
      srcName: t.srcName,
      vol: t.vol,
      panv: t.panv,
      mute: t.mute,
      solo: t.solo,
      offset: t.offset,
      trimStart: t.trimStart,
      trimEnd: t.trimEnd,
      fadeIn: t.fadeIn,
      fadeOut: t.fadeOut,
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
