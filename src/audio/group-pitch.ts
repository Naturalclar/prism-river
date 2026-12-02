import { isIdentity, NO_STRETCH, SEMITONE_MAX, SEMITONE_MIN, type StretchParams } from "../lib/stretch";
import { stretchInWorker } from "./stretch";
import type { Source, Track } from "./types";

/** 移調の採用 / 取り消しで書き戻す状態。クリップが使っているソースごとのバッファ（#255）。 */
export type PitchState = { track: Track; bufs: Map<Source, AudioBuffer>; stretch: StretchParams | null };

/** クリップが使っているソース（重複なし）。使っていないソースは次に使うときに掛かる。 */
const usedSources = (t: Track): Source[] => [...new Set(t.clips.map((c) => c.source))];

export async function prepareGroupPitch(ctx: AudioContext, tracks: Track[], ids: string[], delta: number,
  signal: AbortSignal, check: () => void) {
  if (!Number.isSafeInteger(delta) || delta === 0) throw new Error("0 以外の整数で半音差を指定してください。");
  const targets = tracks.filter(t => ids.includes(t.id));
  if (!targets.length || targets.length !== ids.length) throw new Error("対象トラックを選び直してください。");
  const requested = targets.map(track => {
    const { tempo, semitones } = track.stretch ?? NO_STRETCH;
    return { track, params: { tempo, semitones: semitones + delta } };
  });
  const invalid = requested.filter(({ params }) => params.semitones < SEMITONE_MIN || params.semitones > SEMITONE_MAX);
  if (invalid.length) throw new Error("±12 半音の範囲外: " + invalid.map(({ track }) => track.name).join("、"));

  const before: PitchState[] = targets.map(track => ({
    track,
    bufs: new Map(usedSources(track).map((k) => [k, k.buf])),
    stretch: track.stretch,
  }));
  const after: PitchState[] = [];
  const candidate = tracks.slice();
  // 長尺の素材を複数選んでも、WASM の作業領域は1トラック分に抑える。
  for (const { track, params } of requested) {
    const stretch = isIdentity(params) ? null : params;
    const bufs = new Map<Source, AudioBuffer>();
    for (const k of usedSources(track)) {
      check();
      // oxlint-disable-next-line no-await-in-loop
      bufs.set(k, stretch ? (await stretchInWorker(ctx, k.rawBuf, stretch, signal)).buf : k.rawBuf);
    }
    after.push({ track, bufs, stretch });
    /* 試聴用の写し。書き出し（renderMix）はクリップ → ソースのバッファを読むので、
       ソースだけ差し替えた写しを並べる。本物のトラックには触らない。 */
    const copies = new Map([...bufs].map(([k, buf]) => [k, { ...k, buf }]));
    candidate[candidate.indexOf(track)] = {
      ...track,
      clips: track.clips.map((c) => Object.assign({}, c, { source: copies.get(c.source) ?? c.source })),
    };
  }
  return { candidate, before, after };
}
