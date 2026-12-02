import { readFileSync } from "node:fs";
import { makeTone, putBytes } from "./fixture";
import { audioEntryName } from "../src/lib/projectfile";
import { buildZip } from "../src/lib/zip";
import { defaultFxMeta, type LegacyTrackMeta, type ProjectMeta } from "../src/lib/store";

/**
 * テイク（#162）を持つプロジェクトを、UI を通さずに組むための土台。v3 の形（使っている
 * テイクがトラック直下、残りが `takes`）で書く——#255 の後は読み込みで v4 の形
 * （ソースとクリップ）へ移すので、移す道筋もこれで通る。
 */
type V3Meta = Omit<ProjectMeta, "tracks"> & { tracks: LegacyTrackMeta[] };

/** v3 の形のまま `.prism` に詰める。音声の並びは v3 の数え方（トラック順、その中でテイク順）。 */
async function packV3(meta: V3Meta, blobs: Blob[]): Promise<Blob> {
  const names = meta.tracks.flatMap((t) => (t.takes ? t.takes.map((k) => k?.srcName ?? t.srcName) : [t.srcName]));
  const entries = [{ name: "project.json", data: new TextEncoder().encode(JSON.stringify(meta)) }];
  for (let i = 0; i < blobs.length; i++) {
    // oxlint-disable-next-line no-await-in-loop
    entries.push({ name: audioEntryName(i, names[i] ?? ""), data: new Uint8Array(await blobs[i].arrayBuffer()) });
  }
  return new Blob([buildZip(entries)], { type: "application/zip" });
}

export const track = (name: string, srcName: string, extra: Partial<LegacyTrackMeta> = {}): LegacyTrackMeta => ({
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
  const meta: V3Meta = {
    version: 3,
    savedAt: 1756200000000,
    masterVol: 0.9,
    pxPerSec: 70,
    tracks: [
      track("録音 1", "take2.wav", { takes: [take("take1.wav", 2), null, take("take3.wav", 4)] }),
      track("backing", "backing.wav", { mute: true }),
    ],
  };
  const file = await packV3(meta, sources.map((b) => new Blob([new Uint8Array(b)])));
  return { path: putBytes(name, new Uint8Array(await file.arrayBuffer())), sources };
}


/**
 * ごく短いテイクを3つ持つトラック（各 0.3秒＝既定ズームで 21px）。サイクル録音で
 * 短い区間を回したときの形で、クリップがテイクの表示より狭くなる（#187）。
 */
export async function shortTakes(name: string): Promise<string> {
  const sources = [330, 550, 770].map((hz, i) => readFileSync(makeTone(`short${i + 1}.wav`, hz, 0.3)));
  const meta: V3Meta = {
    version: 3,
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
  const file = await packV3(meta, sources.map((b) => new Blob([new Uint8Array(b)])));
  return putBytes(name, new Uint8Array(await file.arrayBuffer()));
}
