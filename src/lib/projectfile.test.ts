import { describe, expect, it } from "vitest";
import { defaultFxMeta, PROJECT_VERSION, type ProjectMeta } from "./store";
import { buildZip } from "./zip";
import { audioEntryName, packProject, unpackProject } from "./projectfile";

const meta: ProjectMeta = {
  version: PROJECT_VERSION,
  savedAt: 1756200000000,
  masterVol: 0.9,
  pxPerSec: 70,
  bpm: 96,
  busVol: { strings: 1, winds: 0.5, keys: 1 },
  tracks: [
    {
      name: "a",
      srcName: "a.mp3",
      vol: 0.5,
      panv: 0,
      mute: false,
      solo: false,
      offset: 1,
      trimStart: 0,
      trimEnd: 2,
      fadeIn: 0,
      fadeOut: 0,
      fx: defaultFxMeta(),
      color: "#6E8FD4",
      bus: "strings",
    },
    {
      name: "ドラム 1",
      srcName: "ドラム 1.drums.json",
      vol: 0.85,
      panv: 0,
      mute: false,
      solo: false,
      offset: 0,
      trimStart: 0,
      trimEnd: 2,
      fadeIn: 0,
      fadeOut: 0,
      fx: defaultFxMeta(),
      color: "#E8735A",
    },
  ],
};

const take = (srcName: string) => ({ srcName, offset: 0, trimStart: 0, trimEnd: 1, fadeIn: 0, fadeOut: 0 });

const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

describe("packProject / unpackProject", () => {
  it("往復でメタと音声が戻る", async () => {
    const blobs = [new Blob([new Uint8Array([1, 2, 3])]), new Blob(['{"bpm":120}'])];
    const file = await packProject(meta, blobs);
    const r = unpackProject(await bytes(file));
    if ("error" in r) throw new Error(r.error);
    expect(r.meta).toEqual(meta);
    expect(await bytes(r.blobs[0])).toEqual(new Uint8Array([1, 2, 3]));
    expect(await r.blobs[1].text()).toBe('{"bpm":120}');
  });

  it("音声の項目名は元ファイルの拡張子を残す（復元側が拡張子で経路を選ぶ）", () => {
    expect(audioEntryName(0, "a.mp3")).toBe("audio/0.mp3");
    expect(audioEntryName(3, "ドラム 1.drums.json")).toBe("audio/3.json");
    expect(audioEntryName(1, "noext")).toBe("audio/1.bin");
  });

  /* テイク（#163）: 音声はテイクの数だけ入り、拡張子はテイクごとの元ファイルから。 */
  const withTakes: ProjectMeta = {
    ...meta,
    tracks: [{ ...meta.tracks[0], takes: [take("t1.webm"), null, take("t3.ogg")] }, meta.tracks[1]],
  };

  it("テイクを重ねたトラックは、全テイクの音声ごと往復する", async () => {
    const blobs = ["one", "two", "three", '{"bpm":120}'].map((s) => new Blob([s]));
    const file = await packProject(withTakes, blobs);
    const r = unpackProject(await bytes(file));
    if ("error" in r) throw new Error(r.error);
    expect(r.meta).toEqual(withTakes);
    expect(await Promise.all(r.blobs.map((b) => b.text()))).toEqual(["one", "two", "three", '{"bpm":120}']);
  });

  it("テイクの音声が欠けていたら、どの項目が無いか伝える", async () => {
    /* 4つ要るところへ2つだけ（v2 までの数え方＝トラックの本数ぶん）。 */
    const file = await packProject(withTakes, [new Blob(["one"]), new Blob(["two"])]);
    const r = unpackProject(await bytes(file));
    expect("error" in r && r.error).toMatch(/audio\/2\.ogg/);
  });

  it("ZIP でないものは理由つきで断る", () => {
    const r = unpackProject(new TextEncoder().encode("garbage"));
    expect("error" in r && r.error).toMatch(/プロジェクトファイルとして読めません/);
  });

  it("project.json が無い ZIP は断る", () => {
    const z = buildZip([{ name: "readme.txt", data: new Uint8Array([1]) }]);
    const r = unpackProject(z);
    expect("error" in r && r.error).toMatch(/project\.json/);
  });

  it("新しい版のファイルは「新しい版」だと伝える", () => {
    const z = buildZip([
      {
        name: "project.json",
        data: new TextEncoder().encode(JSON.stringify({ ...meta, version: PROJECT_VERSION + 1 })),
      },
    ]);
    const r = unpackProject(z);
    expect("error" in r && r.error).toMatch(/新しい版/);
  });

  it("壊れた project.json は破損だと伝える", () => {
    const z = buildZip([{ name: "project.json", data: new TextEncoder().encode("{oops") }]);
    const r = unpackProject(z);
    expect("error" in r && r.error).toMatch(/壊れています/);
  });

  it("音声が欠けていたら、どの項目が無いか伝える", async () => {
    const file = await packProject(meta, [new Blob([new Uint8Array([1])])]);
    const r = unpackProject(await bytes(file));
    expect("error" in r && r.error).toMatch(/audio\/1\.json/);
  });
});
