import { readFileSync } from "node:fs";
import { makeTone, putBytes } from "./fixture";
import { packProject } from "../src/lib/projectfile";
import { defaultFxMeta, PROJECT_VERSION, type ProjectMeta, type TrackMeta } from "../src/lib/store";

/** テイク（#162）を持つプロジェクトを、UI を通さずに組むための土台。 */

export const track = (name: string, srcName: string, extra: Partial<TrackMeta> = {}): TrackMeta => ({
  name,
  srcName,
  vol: 0.85,
  panv: 0,
  mute: false,
  solo: false,
  offset: 0,
  trimStart: 0,
  trimEnd: 3,
  fadeIn: 0,
  fadeOut: 0,
  fx: defaultFxMeta(),
  color: "#6E8FD4",
  ...extra,
});

export const take = (srcName: string, trimEnd: number) => ({
  srcName,
  offset: 0,
  trimStart: 0,
  trimEnd,
  fadeIn: 0,
  fadeOut: 0,
});

/**
 * 3テイクのトラック（使っているのは2つ目）と、その後ろに普通のトラックを1本。
 * 後ろのトラックはミュートして、書き出しに乗るのを録り直したトラックだけにする。
 */
export async function threeTakes(name: string): Promise<{ path: string; sources: Buffer[] }> {
  const sources = [
    makeTone("take1.wav", 330, 2),
    makeTone("take2.wav", 550, 3),
    makeTone("take3.wav", 770, 4),
    makeTone("backing.wav", 220, 3),
  ].map((p) => readFileSync(p));
  const meta: ProjectMeta = {
    version: PROJECT_VERSION,
    savedAt: 1756200000000,
    masterVol: 0.9,
    pxPerSec: 70,
    tracks: [
      track("録音 1", "take2.wav", { takes: [take("take1.wav", 2), null, take("take3.wav", 4)] }),
      track("backing", "backing.wav", { mute: true }),
    ],
  };
  const file = await packProject(meta, sources.map((b) => new Blob([new Uint8Array(b)])));
  return { path: putBytes(name, new Uint8Array(await file.arrayBuffer())), sources };
}


/**
 * ごく短いテイクを3つ持つトラック（各 0.3秒＝既定ズームで 21px）。サイクル録音で
 * 短い区間を回したときの形で、クリップがテイクの表示より狭くなる（#187）。
 */
export async function shortTakes(name: string): Promise<string> {
  const sources = [330, 550, 770].map((hz, i) => readFileSync(makeTone(`short${i + 1}.wav`, hz, 0.3)));
  const meta: ProjectMeta = {
    version: PROJECT_VERSION,
    savedAt: 1756200000000,
    masterVol: 0.9,
    pxPerSec: 70,
    tracks: [
      track("録音 1", "short2.wav", {
        offset: 1,
        trimEnd: 0.3,
        takes: [{ ...take("short1.wav", 0.3), offset: 1 }, null, { ...take("short3.wav", 0.3), offset: 1 }],
      }),
    ],
  };
  const file = await packProject(meta, sources.map((b) => new Blob([new Uint8Array(b)])));
  return putBytes(name, new Uint8Array(await file.arrayBuffer()));
}
