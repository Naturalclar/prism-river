import { readFileSync } from "node:fs";
import { expect, makeTone, menu, savedProject, test, wavWindowHz, type Page } from "./helpers";
import { putBytes, putCopy } from "./fixture";
import { threeTakes, track } from "./take-fixture";
import { unpackProject } from "../src/lib/projectfile";
import { PROJECT_VERSION } from "../src/lib/store";

/**
 * 録音テイク（#162）の保存と復元（#163）。1本のトラックが音声をいくつも持ち、
 * 鳴るのはそのうち1つ。使っていないテイクも、保存・再読み込み・プロジェクト
 * ファイルの往復で消えないことを見る。
 */

async function exportWav(page: Page): Promise<string> {
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 30_000 });
  const p = await (await download).path();
  if (!p) throw new Error("download path unavailable");
  return p;
}

async function exportPrism(page: Page, name: string): Promise<string> {
  const download = page.waitForEvent("download");
  await menu(page, "プロジェクト", "ファイルに書き出す（.prism）");
  const tmp = await (await download).path();
  if (!tmp) throw new Error("download path unavailable");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを書き出しました");
  return putCopy(name, tmp);
}

test("3テイクのトラックは、自動保存 → リロードでも全テイクが残り、選んでいたテイクが鳴る", async ({ page }) => {
  const { path, sources } = await threeTakes("three-takes.prism");
  await page.setInputFiles("[data-testid=picker]", path);
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  /* 鳴るのは使っているテイク（2つ目・550Hz・3秒）だけ。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:03.00");
  const before = wavWindowHz(await exportWav(page), 0.5, 1.5);
  expect(before).toBeGreaterThan(540);
  expect(before).toBeLessThan(560);

  /* 自動保存のメタに、3つの枠と「2つ目を使っている」が載る。 */
  await expect.poll(async () => (await savedProject(page))?.tracks[0].takes?.length).toBe(3);
  const saved = await savedProject(page);
  expect(saved?.tracks[0].takes?.map((k) => k?.srcName ?? null)).toEqual(["take1.wav", null, "take3.wav"]);
  expect(saved?.tracks[0].srcName).toBe("take2.wav");

  await page.reload();
  await expect(page.getByTestId("log")).toContainText("前回の続きから開きました", { timeout: 15_000 });
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await expect(page.locator(".clock i")).toHaveText("/ 00:03.00");
  const after = wavWindowHz(await exportWav(page), 0.5, 1.5);
  expect(after).toBeGreaterThan(540);
  expect(after).toBeLessThan(560);

  /* 使っていないテイクの音声も、端末内の保存から元のまま戻っている。 */
  const r = unpackProject(new Uint8Array(readFileSync(await exportPrism(page, "three-takes-reloaded.prism"))));
  if ("error" in r) throw new Error(r.error);
  const got = await Promise.all(r.blobs.map(async (b) => Buffer.from(await b.arrayBuffer())));
  expect(got.map((b, i) => b.equals(sources[i]))).toEqual([true, true, true, true]);
});

test("プロジェクトファイルの往復で、全テイクの音声と後ろのトラックの音声が元のまま戻る", async ({ page }) => {
  const { path, sources } = await threeTakes("three-takes-file.prism");
  await page.setInputFiles("[data-testid=picker]", path);
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });

  const out = await exportPrism(page, "three-takes-out.prism");
  const r = unpackProject(new Uint8Array(readFileSync(out)));
  if ("error" in r) throw new Error(r.error);
  /* v4（#255）: テイクはソースの一覧、使っているテイクはクリップが番号で指す。 */
  expect(r.meta.tracks[0].sources.map((k) => k.srcName)).toEqual(["take1.wav", "take2.wav", "take3.wav"]);
  expect(r.meta.tracks[0].clips.map((c) => c.source)).toEqual([1]);
  expect(r.meta.tracks[0].sources[2].home.trimEnd).toBe(4);
  expect(r.meta.tracks[1].sources).toHaveLength(1);
  /* 音声は4つ。録り直したトラックの後ろに居るトラックの音声が、テイクの数だけ
     ずれずに自分のものであること（v2 までの数え方だと take2 が入る）。 */
  expect(r.blobs).toHaveLength(4);
  const got = await Promise.all(r.blobs.map(async (b) => Buffer.from(await b.arrayBuffer())));
  for (let i = 0; i < sources.length; i++) expect(got[i].equals(sources[i])).toBe(true);
});

/* v2 までの保存には takes が無い。テイクが1つだけのトラックとして開ける。 */
test("v2 のプロジェクトファイルは、これまでどおり開ける", async ({ page }) => {
  const src = readFileSync(makeTone("old.wav", 440, 2));
  const meta = {
    version: 2,
    savedAt: 1756200000000,
    masterVol: 0.9,
    pxPerSec: 70,
    tracks: [track("old", "old.wav", { trimEnd: 2 })],
  };
  const { buildZip } = await import("../src/lib/zip");
  const zip = buildZip([
    { name: "project.json", data: new TextEncoder().encode(JSON.stringify(meta)) },
    { name: "audio/0.wav", data: new Uint8Array(src) },
  ]);
  await page.setInputFiles("[data-testid=picker]", putBytes("v2.prism", zip));
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("log")).toContainText("v2.prism を開きました");
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");
  await expect.poll(async () => (await savedProject(page))?.version).toBe(PROJECT_VERSION);
});
