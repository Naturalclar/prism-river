import { blobSrcNames, decodeMeta, encodeMeta, PROJECT_VERSION, type ProjectMeta } from "./store";
import { buildZip, readZip, ZipError, type ZipEntry } from "./zip";

/**
 * プロジェクトを1ファイルに書き出す / 読み込む（#81）。
 *
 * 中身は無圧縮 ZIP: `project.json`（`ProjectMeta` そのまま）＋
 * `audio/<n>.<ext>`（元ファイルのバイト列）。音声はテイクの数だけ入り、
 * 並びは「トラック順、その中でソース（テイク）順」（`blobSrcNames`・#163 / #255）。端末内の保存
 * （store.ts・IndexedDB）と同じ直列化を、ブラウザの外へ
 * 持ち出せる形にしただけで、サーバーには何も送らない。
 */

export const PROJECT_FILE_EXT = ".prism";
export const PROJECT_FILE_NAME = "prism-river-project.prism";
const META_ENTRY = "project.json";

export function isProjectFileName(name: string): boolean {
  return name.toLowerCase().endsWith(PROJECT_FILE_EXT);
}

function extOf(srcName: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(srcName);
  return m ? m[1].toLowerCase() : "bin";
}

/** 音声の項目名。srcName の拡張子を残すのは、復元側が拡張子で経路を選ぶため。 */
export function audioEntryName(index: number, srcName: string): string {
  return `audio/${index}.${extOf(srcName)}`;
}

export async function packProject(meta: ProjectMeta, blobs: Blob[]): Promise<Blob> {
  const entries = [{ name: META_ENTRY, data: new TextEncoder().encode(encodeMeta(meta)) }];
  const names = blobSrcNames(meta);
  for (let i = 0; i < blobs.length; i++) {
    entries.push({
      name: audioEntryName(i, names[i] ?? ""),
      // oxlint-disable-next-line no-await-in-loop
      data: new Uint8Array(await blobs[i].arrayBuffer()),
    });
  }
  return new Blob([buildZip(entries)], { type: "application/zip" });
}

export type UnpackResult = { meta: ProjectMeta; blobs: Blob[] } | { error: string };

/**
 * ファイルを開いて検証する。壊れている・版が新しい・音声が欠けている、を
 * それぞれ理由の分かる文言で返す。例外は投げない（#4 と同じ作法）。
 */
export function unpackProject(bytes: Uint8Array<ArrayBuffer>): UnpackResult {
  let entries;
  try {
    entries = readZip(bytes);
  } catch (err) {
    return {
      error: `プロジェクトファイルとして読めません: ${err instanceof ZipError ? err.message : String(err)}`,
    };
  }
  const metaEntry = entries.find((e) => e.name === META_ENTRY);
  if (!metaEntry) {
    return { error: `プロジェクトファイルとして読めません（${META_ENTRY} が入っていません）。` };
  }
  const json = new TextDecoder().decode(metaEntry.data);
  const meta = decodeMeta(json);
  if (!meta) {
    /* 版違いか、それ以外の破損かを分けて伝える。 */
    let version: unknown;
    try {
      version = (JSON.parse(json) as { version?: unknown }).version;
    } catch {
      version = undefined;
    }
    if (typeof version === "number" && version > PROJECT_VERSION) {
      return {
        error: `このファイルは新しい版（v${version}）で保存されています。このアプリが読めるのは v${PROJECT_VERSION} までです。`,
      };
    }
    return { error: "プロジェクトファイルの中身（project.json）が壊れています。" };
  }
  const blobs: Blob[] = [];
  const names = blobSrcNames(meta);
  for (let i = 0; i < names.length; i++) {
    const name = audioEntryName(i, names[i]);
    const e = entries.find((x) => x.name === name);
    if (!e) return { error: `プロジェクトファイルに音声が欠けています（${name}）。` };
    blobs.push(new Blob([e.data]));
  }
  return { meta, blobs };
}

/** 読めなかった保存（#273）を書き出すときのファイル名。普通の書き出しと取り違えないように分ける。 */
export const UNREADABLE_FILE_NAME = "prism-river-unreadable-save.prism";

/**
 * 検証に通らないメタから、音声の並びに対応する元ファイル名を**分かる範囲で**拾う（#273）。
 * 並びの決まりは `blobSrcNames` と同じ（トラック順、その中でテイク順）。読める保存なら
 * `blobSrcNames` と同じ結果になる。JSON として読めなければ空。分からない所は ""。
 */
function looseName(x: unknown): string {
  const n = (x as { srcName?: unknown } | null)?.srcName;
  return typeof n === "string" ? n : "";
}

export function looseSrcNames(json: string): string[] {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return [];
  }
  const tracks = (v as { tracks?: unknown } | null)?.tracks;
  if (!Array.isArray(tracks)) return [];
  return tracks.flatMap((t: unknown) => {
    /* v4（#255）はソースの一覧。v3 まではテイクの枠（使っている枠はトラック直下）。 */
    const sources = (t as { sources?: unknown } | null)?.sources;
    if (Array.isArray(sources)) return sources.map(looseName);
    const takes = (t as { takes?: unknown } | null)?.takes;
    return Array.isArray(takes) ? takes.map((k) => (k === null ? looseName(t) : looseName(k) || looseName(t))) : [looseName(t)];
  });
}

/**
 * メタが求める音声のうち、IndexedDB に無い番号（#273）。メタから数が拾えなければ空。
 * 書き出した `.prism` から手で取り出すときに、欠けていると分かるようにログへ出す。
 */
export function missingAudio(json: string, keys: IDBValidKey[]): number[] {
  const have = new Set(keys.filter((k): k is number => typeof k === "number"));
  return looseSrcNames(json).flatMap((_, i) => (have.has(i) ? [] : [i]));
}

/**
 * 読めなかった保存を、手を加えずに `.prism` の形へまとめる（#273）。
 * `project.json` は保存されていた文字列そのまま（壊れていても直さない）、音声は
 * IndexedDB のキーを番号にして `audio/<n>.<ext>` に入れる。拡張子はメタから拾えた
 * 元ファイル名のもの、拾えなければ `.bin`。メタと音声の数が合っていない保存でも、
 * あるものは全部入れる——後で直ったビルドで開くか、手で取り出せるように。
 */
export async function packRawSave(json: string, audio: { key: IDBValidKey; blob: Blob }[]): Promise<Blob> {
  const names = looseSrcNames(json);
  const entries: ZipEntry[] = [{ name: META_ENTRY, data: new TextEncoder().encode(json) }];
  for (const { key, blob } of audio) {
    const name =
      typeof key === "number" && Number.isInteger(key) && key >= 0
        ? audioEntryName(key, names[key] ?? "")
        : `audio/${encodeURIComponent(String(key))}.bin`;
    // oxlint-disable-next-line no-await-in-loop
    entries.push({ name, data: new Uint8Array(await blob.arrayBuffer()) });
  }
  return new Blob([buildZip(entries)], { type: "application/zip" });
}
