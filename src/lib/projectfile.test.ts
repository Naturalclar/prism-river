import { describe, expect, it } from "vitest";
import { defaultFxMeta, PROJECT_VERSION, type ProjectMeta } from "./store";
import { blobSrcNames } from "./store";
import { buildZip, readZip } from "./zip";
import { audioEntryName, looseSrcNames, missingAudio, packProject, packRawSave, unpackProject } from "./projectfile";

const take = (srcName: string) => ({ srcName, offset: 0, trimStart: 0, trimEnd: 1, fadeIn: 0, fadeOut: 0 });

function source(srcName: string, offset = 0) {
  return { srcName, origin: { offset, trimStart: 0 }, home: { offset, trimStart: 0, trimEnd: 2, fadeIn: 0, fadeOut: 0 } };
}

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
      vol: 0.5,
      panv: 0,
      mute: false,
      solo: false,
      fx: defaultFxMeta(),
      color: "#6E8FD4",
      bus: "strings",
      sources: [source("a.mp3", 1)],
      clips: [{ source: 0, offset: 1, trimStart: 0, trimEnd: 2, fadeIn: 0, fadeOut: 0 }],
    },
    {
      name: "ドラム 1",
      vol: 0.85,
      panv: 0,
      mute: false,
      solo: false,
      fx: defaultFxMeta(),
      color: "#E8735A",
      sources: [source("ドラム 1.drums.json")],
      clips: [{ source: 0, offset: 0, trimStart: 0, trimEnd: 2, fadeIn: 0, fadeOut: 0 }],
    },
  ],
};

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

  /* テイク（#163）: 音声はソース（テイク）の数だけ入り、拡張子はソースごとの元ファイルから。 */
  const withTakes: ProjectMeta = {
    ...meta,
    tracks: [{ ...meta.tracks[0], sources: [source("t1.webm"), source("a.mp3", 1), source("t3.ogg")], clips: [{ ...meta.tracks[0].clips[0], source: 1 }] }, meta.tracks[1]],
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

/* #273: 読めなかった保存を、中身を直さずに持ち出す。 */
describe("packRawSave / looseSrcNames", () => {
  const withTakes: ProjectMeta = {
    ...meta,
    tracks: [{ ...meta.tracks[0], sources: [source("t1.webm"), source("a.mp3", 1), source("t3.ogg")], clips: [{ ...meta.tracks[0].clips[0], source: 1 }] }, meta.tracks[1]],
  };

  it("読める保存なら、元ファイル名の並びは blobSrcNames と同じ", () => {
    expect(looseSrcNames(JSON.stringify(withTakes))).toEqual(blobSrcNames(withTakes));
    expect(looseSrcNames(JSON.stringify(meta))).toEqual(blobSrcNames(meta));
  });

  it("v3 までの保存（テイクの枠）からも同じ並びで拾う", () => {
    const v3 = { version: 3, tracks: [{ srcName: "a.mp3", takes: [take("t1.webm"), null, take("t3.ogg")] }, { srcName: "b.wav" }] };
    expect(looseSrcNames(JSON.stringify(v3))).toEqual(["t1.webm", "a.mp3", "t3.ogg", "b.wav"]);
  });

  it("検証に通らないメタからも、分かる範囲で名前を拾う", () => {
    expect(looseSrcNames('{"version":99,"tracks":[{"srcName":"a.wav"},{"name":"x"},{"srcName":"b.mp3"}]}')).toEqual([
      "a.wav",
      "",
      "b.mp3",
    ]);
    expect(looseSrcNames("{oops")).toEqual([]);
    expect(looseSrcNames("null")).toEqual([]);
    expect(looseSrcNames('{"tracks":"x"}')).toEqual([]);
  });

  it("メタは文字列のまま、音声はキーの番号で全部入る（拾えない名前は .bin）", async () => {
    const json = '{"version":99,"tracks":[{"srcName":"a.wav"}]}';
    const file = await packRawSave(json, [
      { key: 0, blob: new Blob([new Uint8Array([1, 2])]) },
      { key: 1, blob: new Blob([new Uint8Array([3])]) },
      { key: "odd/key", blob: new Blob([new Uint8Array([4])]) },
    ]);
    const entries = readZip(await bytes(file));
    expect(entries.map((e) => e.name)).toEqual(["project.json", "audio/0.wav", "audio/1.bin", "audio/odd%2Fkey.bin"]);
    expect(new TextDecoder().decode(entries[0].data)).toBe(json);
    expect(entries[1].data).toEqual(new Uint8Array([1, 2]));
  });

  it("メタが求める音声のうち、無い番号を返す", () => {
    const json = '{"tracks":[{"srcName":"a.wav"},{"srcName":"b.wav","takes":[null,{"srcName":"c.wav"}]}]}';
    expect(missingAudio(json, [0, 2])).toEqual([1]);
    expect(missingAudio(json, [0, 1, 2, 7])).toEqual([]);
    expect(missingAudio(json, [])).toEqual([0, 1, 2]);
    expect(missingAudio("{oops", [])).toEqual([]);
  });

  it("壊れたメタも、そのまま入る", async () => {
    const file = await packRawSave("{oops", [{ key: 0, blob: new Blob(["x"]) }]);
    const entries = readZip(await bytes(file));
    expect(new TextDecoder().decode(entries[0].data)).toBe("{oops");
    expect(entries[1].name).toBe("audio/0.bin");
  });

  it("読める保存を書き出したものは、普通の .prism として開ける", async () => {
    const blobs = ["one", "two", "three", '{"bpm":120}'].map((s) => new Blob([s]));
    const file = await packRawSave(
      JSON.stringify(withTakes),
      blobs.map((blob, key) => ({ key, blob })),
    );
    const r = unpackProject(await bytes(file));
    if ("error" in r) throw new Error(r.error);
    expect(r.meta).toEqual(withTakes);
    expect(await r.blobs[2].text()).toBe("three");
  });
});
