import type { TimeDisplay } from "../lib/bars";
import { patternSteps, reshapedSteps } from "../lib/drums";
import { stepsPerBarOf, type TimeSig } from "../lib/grid";
import { reshapedRollSteps, rollSteps } from "../lib/pianoroll";
import { keepTrimOnResize, retimeTrim, type TrimFade } from "../lib/trim";
import { constantBpm, isSingle, localSec, sameLocalTempo, type LocalTempo, type TempoMap } from "../lib/tempomap";
import { cloneFxChain } from "../lib/fx";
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
 * ドラム / 打ち込みのトリムとフェードの、**作り直しが載った後の値**（#214 / #219）。
 *
 * テンポや拍子を変えた直後、作り直しのレンダーが載るまでは、トラックのトリムと
 * フェードが「前のテンポの秒数・前の拍子の長さ」のまま残っている。その間も、全長
 * （`Engine.total()`）・ループ区間の切り詰め・途中の保存（`projectMetaOf`）は載った後の
 * 値で数えないと食い違う（新しいテンポ＋古い秒数の保存、まだ伸びていない全長で
 * 切り詰められて戻らないループ区間）。先読みはここ 1 か所で行い、両方が同じ値を使う。
 *
 * - テンポだけが変わる: 尺は BPM に反比例。作り直しが掛けるのと同じ比率を掛ける
 * - 拍子で格子の長さも変わる: 載せるときと同じ `keepTrimOnResize`（秒のまま保ち、右端まで
 *   使っていたクリップは新しい右端まで）
 * - テンポトラック（#216）で変わり目をまたぐ: 切ってある場所をステップで保つ（`retimeTrim`）
 * 待っている編集（格子を押した・小節数を変えた）までは先読みしない。作り直しを
 * 待っていないトラックと、読み込んだ音声・録音は今の値のまま。
 *
 * `need` は今の位置とテンポで作り直すときの時計（Engine の `neededTempo`）。数は 1 つの
 * テンポ。ドラム / 打ち込み以外は null でよい。
 */
export function settledTrim(t: Track, need: number | LocalTempo | null, timeSig: TimeSig): TrimFade {
  const now = { trimStart: t.trimStart, trimEnd: t.trimEnd, fadeIn: t.fadeIn, fadeOut: t.fadeOut };
  const rendered = t.patternTempo;
  if (rendered === null || need === null) return now;
  const per = stepsPerBarOf(timeSig);
  const from = t.drums ? patternSteps(t.drums) : t.roll ? rollSteps(t.roll) : 0;
  const to = t.drums ? reshapedSteps(t.drums, per) : t.roll ? reshapedRollSteps(t.roll, per) : 0;
  const was = constantBpm(rendered);
  const bpm = typeof need === "number" ? need : constantBpm(need);
  if (was !== null && bpm !== null) {
    const scale = was / bpm;
    if (from === to || from === 0) {
      if (was === bpm) return now;
      const sec = (v: number) => rescaleSeconds(v, bpm, was);
      return { trimStart: sec(now.trimStart), trimEnd: sec(now.trimEnd), fadeIn: sec(now.fadeIn), fadeOut: sec(now.fadeOut) };
    }
    /* 今のバッファの長さ（ストレッチ込み）に、テンポの比とステップ数の比を掛けたものが載る。 */
    const duration = t.buf.duration;
    return keepTrimOnResize(now, duration, (duration * scale * to) / from, scale);
  }
  /* テンポの変わり目をまたぐ（またいでいた）パターン（#216）。切ってある場所をステップで
     保って新しい時計の秒へ読み替える（`retimeTrim`）。 */
  const next: LocalTempo = typeof need === "number" ? [{ step: 0, bpm: need }] : need;
  if (from === to && sameLocalTempo(rendered, next)) return now;
  if (from === 0) return now;
  const ratio = t.buf.duration / localSec(rendered, from);
  return retimeTrim(now, rendered, next, ratio, t.buf.duration, localSec(next, to) * ratio);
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
  tempo: TempoMap,
  timeDisplay: TimeDisplay,
  timeSig: TimeSig,
  /** そのトラックを今作り直すときの時計（`settledTrim` の `need`）。 */
  need: (t: Track) => LocalTempo | null,
  /** 作り直しに失敗して古いテンポ・拍子の音のままのトラックか（Engine の `patternStale`・#271）。 */
  stale: (t: Track) => boolean = () => false,
): ProjectMeta {
  /* テンポや拍子を変えた直後、ドラム / 打ち込みの作り直しが終わるまでは、トラックの
     トリムとフェードが前の値のまま残っている（#214 / #219）。そのまま書くと「新しい
     テンポ・拍子＋古い秒数」という食い違った保存になり、読み戻すとクリップが途中で
     切れる。載った後の値（`settledTrim`）を書いて、いつ書いても辻褄の合う保存にする。 */
  /* 作り直せていないトラック（#271）は先読みせず、鳴っている音のトリムを書く。その音を
     作った時計（`patternClock`）も添えて、読み込みで同じ音を作れるようにする。 */
  const settled = new Map(tracks.map((t) => [t, settledTrim(t, stale(t) ? null : need(t), timeSig)]));
  const sec = (t: Track, key: keyof TrimFade) => settled.get(t)?.[key] ?? t[key];
  return {
    version: PROJECT_VERSION,
    savedAt: Date.now(),
    masterVol,
    pxPerSec,
    busVol: { ...busVol },
    busNames: { ...busNames },
    loop: loop ? { ...loop } : null,
    /* 先頭の点のテンポ。点が 1 つなら今までと同じ保存で、`tempoMap` は書かない（#216）。
       点が 2 つ以上の保存を古いビルドで開くと、`bpm`（先頭のテンポ）だけの曲として読まれる。 */
    bpm: tempo[0].bpm,
    ...(isSingle(tempo) ? {} : { tempoMap: tempo.map((p) => ({ beat: p.beat, bpm: p.bpm })) }),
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
      trimStart: sec(t, "trimStart"),
      trimEnd: sec(t, "trimEnd"),
      fadeIn: sec(t, "fadeIn"),
      fadeOut: sec(t, "fadeOut"),
      fx: { room: t.fx.room, chain: cloneFxChain(t.fx.chain) },
      color: t.color,
      bus: t.bus,
      ...(t.midiChannel === null ? {} : { midiChannel: t.midiChannel }),
      ...(t.stretch === null ? {} : { stretch: { ...t.stretch } }),
      /* 録り直していないトラックには書かない（v2 までと同じ形のまま）。 */
      ...(t.takes.length > 1 ? { takes: t.takes.map((k) => (k ? takeMetaOf(k) : null)) } : {}),
      /* 作り直せていないトラックだけ（#271）。ふつうは書かない（今までと同じ形のまま）。 */
      ...(t.patternTempo && stale(t) ? { patternClock: t.patternTempo.map((p) => ({ step: p.step, bpm: p.bpm })) } : {}),
    })),
  };
}
