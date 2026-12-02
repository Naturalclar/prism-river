import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, load, makeTone, menu, savedProject, setGain, setRange, setTempo, test, type Page } from "./helpers";
import { makeGarbage, putCopy } from "./fixture";
import { buildZip, readZip } from "../src/lib/zip";

/**
 * #81: プロジェクトを1ファイル（.prism・無圧縮 ZIP）に書き出す / 読み込む。
 * 端末内の保存データを消してから読み戻すことで、「ブラウザの外に持ち出せる」
 * ことを確かめる。
 */

/** 書き出し → ダウンロード → fixture に .prism として置き直す。 */
async function exportPrism(page: Page, name: string): Promise<string> {
  const download = page.waitForEvent("download");
  await menu(page, "プロジェクト", "ファイルに書き出す（.prism）");
  const d = await download;
  expect(d.suggestedFilename()).toBe("prism-river-project.prism");
  const tmp = await d.path();
  if (!tmp) throw new Error("download path unavailable");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを書き出しました");
  return putCopy(name, tmp);
}

/** 端末内の保存を消してリロードし、まっさらから始める。 */
async function wipeAndReload(page: Page) {
  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを保存しました");
  await menu(page, "プロジェクト", "保存データを消す");
  await expect(page.getByTestId("log")).toContainText("保存データを削除しました");
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(0);
}

test("書き出した .prism を読み込むとトラックと設定が戻り、書き出しも通る", async ({ page }) => {
  await load(page, [makeTone("pf1.wav", 440), makeTone("pf2.wav", 330, 3)]);
  await setGain(page, '[aria-label="pf1 の音量"]', 0.5);
  await expect(page.getByLabel("pf1 のフェーダー（dB）")).toHaveValue("-6.0 dB");
  await page.getByTestId("track-head").nth(1).getByTestId("bus-strings").click();

  await page.getByRole("button", { name: /pf1 のエフェクト$/ }).click();
  await setRange(page, "[data-testid=fx-room]", 0.38);
  const prism = await exportPrism(page, "roundtrip.prism");
  /* 他のツールでも開ける普通の ZIP（PK\x03\x04 で始まる）。 */
  const head = readFileSync(prism).subarray(0, 4);
  expect([...head]).toEqual([0x50, 0x4b, 0x03, 0x04]);

  await wipeAndReload(page);

  /* 音声と同じ入口（ピッカー）から読み込む。0本なので確認ダイアログは出ない。 */
  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  await expect(page.getByTestId("log")).toContainText("roundtrip.prism を開きました");
  await expect(page.getByTestId("track-head").first()).toContainText("pf1");
  await expect(page.getByLabel("pf1 のフェーダー（dB）")).toHaveValue("-6.0 dB");
  await expect(page.getByTestId("track-head").nth(1)).toContainText("pf2");
  await expect(
    page.getByTestId("track-head").nth(1).getByTestId("bus-strings"),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".clock i")).toHaveText("/ 00:03.00");

  await page.getByRole("button", { name: /pf1 のエフェクト$/ }).click();
  await expect(page.getByTestId("fx-room")).toHaveValue("0.38");

  /* 戻したプロジェクトからミックスが書き出せる。 */
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 15_000 });
  expect((await download).suggestedFilename()).toBe("prism-river-mix.wav");
});

/* 生成トラックは元ファイルが無く、パターンの JSON が音の正本。ここが往復すれば方式が正しい。 */
test("ドラムを含むプロジェクトが格子の中身ごと往復する", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect(page.getByTestId("drumpanel")).toBeVisible();
  await page.getByTestId("drum-kick-0").click();
  await expect(page.getByTestId("drum-kick-0")).toHaveAttribute("aria-pressed", "false");

  const prism = await exportPrism(page, "drums.prism");
  await wipeAndReload(page);

  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("track-head")).toContainText("ドラム 1");
  await page.getByRole("button", { name: "ドラム 1 のドラム", exact: true }).click();
  await expect(page.getByTestId("drum-kick-0")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("drum-kick-4")).toHaveAttribute("aria-pressed", "true");
});

/** .prism の中身を取り出す。パターンの JSON（audio/N.json）は文字列で読む。 */
function prismEntries(path: string) {
  const bytes = readFileSync(path);
  return readZip(new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)));
}

const text = (data: Uint8Array) => new TextDecoder().decode(data);

/* #214: パターンは自分の BPM を持たない。テンポは project.json の 1 か所だけ。 */
test("90BPM のドラムと打ち込みが、テンポごと往復する。パターンには bpm を書かない", async ({ page }) => {
  await setTempo(page, 90);
  await menu(page, "追加", "ドラムを追加");
  await menu(page, "追加", "打ち込みを追加");
  await expect(page.locator(".clock i")).toHaveText("/ 00:05.33");

  const prism = await exportPrism(page, "tempo90.prism");
  const entries = prismEntries(prism);
  const patterns = entries.filter((e) => e.name.startsWith("audio/")).map((e) => JSON.parse(text(e.data)));
  expect(patterns).toHaveLength(2);
  for (const p of patterns) expect(p).not.toHaveProperty("bpm");
  expect(JSON.parse(text(entries.find((e) => e.name === "project.json")!.data)).bpm).toBe(90);

  await wipeAndReload(page);
  await expect(page.getByTestId("bpm")).toHaveValue("120");
  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  await expect(page.getByTestId("bpm")).toHaveValue("90");
  await expect(page.locator(".clock i")).toHaveText("/ 00:05.33");
});

test("パターンに bpm が残っている古い保存も読める。bpm は捨てて、プロジェクトのテンポで鳴らす（#214）", async ({ page }) => {
  /* ロールを開いてもラックのヘッドを押せるよう、縦を広げておく。 */
  await page.setViewportSize({ width: 1280, height: 1100 });
  await menu(page, "追加", "ドラムを追加");
  await menu(page, "追加", "打ち込みを追加");
  await page.getByTestId("roll-60-8").click();
  await expect(page.getByTestId("roll-60-8")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("log")).toContainText("1音", { timeout: 10_000 });
  const prism = await exportPrism(page, "fresh.prism");

  /* #214 より前の形に書き直す: パターンごとに bpm（ここでは 60）を持ち、
     プロジェクトのテンポ（#210）はまだ無い。 */
  const old = prismEntries(prism).map((e) => {
    if (e.name === "project.json") {
      const { bpm: _bpm, ...meta } = JSON.parse(text(e.data));
      return { name: e.name, data: new TextEncoder().encode(JSON.stringify(meta)) };
    }
    if (e.name.startsWith("audio/")) {
      return { name: e.name, data: new TextEncoder().encode(JSON.stringify({ bpm: 60, ...JSON.parse(text(e.data)) })) };
    }
    return e;
  });
  const dir = mkdtempSync(join(tmpdir(), "prism-"));
  const file = join(dir, "old-bpm.prism");
  writeFileSync(file, buildZip(old));

  await wipeAndReload(page);
  await setTempo(page, 96);
  await page.setInputFiles("[data-testid=picker]", putCopy("old-bpm.prism", file));
  await expect(page.getByTestId("log")).toContainText("old-bpm.prism を開きました", { timeout: 10_000 });
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  /* テンポの無い保存は 120。パターンの 60 は使わない（使えば 8 秒になる）。 */
  await expect(page.getByTestId("bpm")).toHaveValue("120");
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  await expect(page.getByTestId("log")).not.toContainText("失敗");

  /* 中身は残っている。そのまま書き出しても、bpm はもう書かれない。 */
  await page.getByRole("button", { name: "打ち込み 1 のロール", exact: true }).click();
  await expect(page.getByTestId("roll-60-8")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "ドラム 1 のドラム", exact: true }).click();
  await expect(page.getByTestId("drum-kick-4")).toHaveAttribute("aria-pressed", "true");
  const again = await exportPrism(page, "rewritten.prism");
  for (const e of prismEntries(again).filter((x) => x.name.startsWith("audio/"))) {
    expect(JSON.parse(text(e.data))).not.toHaveProperty("bpm");
  }
});

test("壊れたファイル・新しい版のファイルは理由の分かる文言で断る", async ({ page }) => {
  await page.setInputFiles("[data-testid=picker]", makeGarbage("junk.prism"));
  await expect(page.getByTestId("log")).toContainText("junk.prism: プロジェクトファイルとして読めません");
  await expect(page.getByTestId("track-head")).toHaveCount(0);

  /* 将来の版で保存されたファイル。ZIP としては正しいので、版の文言で断る。 */
  const dir = mkdtempSync(join(tmpdir(), "prism-"));
  const future = join(dir, "future.prism");
  writeFileSync(
    future,
    buildZip([
      {
        name: "project.json",
        data: new TextEncoder().encode(JSON.stringify({ version: 99, tracks: [] })),
      },
    ]),
  );
  await page.setInputFiles("[data-testid=picker]", putCopy("future.prism", future));
  await expect(page.getByTestId("log")).toContainText("新しい版（v99）で保存されています");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
});

test("トラックがあるときの読み込みは確認し、やめれば今の内容が残る", async ({ page }) => {
  await load(page, [makeTone("keep.wav", 440)]);
  const prism = await exportPrism(page, "one.prism");
  await page.setInputFiles("[data-testid=picker]", makeTone("extra.wav", 550));
  await expect(page.getByTestId("track-head")).toHaveCount(2);

  /* やめる → 2本のまま。 */
  page.once("dialog", (d) => void d.dismiss());
  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(page.getByTestId("log")).toContainText("読み込みをやめました");
  await expect(page.getByTestId("track-head")).toHaveCount(2);

  /* 続ける → ファイルの1本に置き換わる。 */
  page.once("dialog", (d) => void d.accept());
  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(page.getByTestId("log")).toContainText("one.prism を開きました", { timeout: 10_000 });
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await expect(page.getByTestId("track-head")).toContainText("keep");
});

test(".prism の2本目が読めなくても現在のプロジェクトと保存済み音声が残る", async ({ page }) => {
  await load(page, [makeTone("incoming1.wav", 440), makeTone("incoming2.wav", 660)]);
  const prism = await exportPrism(page, "replace.prism");
  await wipeAndReload(page);
  await load(page, [makeTone("original.wav", 330)]);
  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを保存しました");
  await page.evaluate(() => {
    const decode = AudioContext.prototype.decodeAudioData;
    let count = 0;
    AudioContext.prototype.decodeAudioData = async function (bytes) {
      if (++count === 2) throw new Error("bad second track");
      return decode.call(this, bytes);
    };
  });
  page.once("dialog", (d) => void d.accept());
  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(page.getByTestId("log")).toContainText("bad second track");
  await expect(page.getByTestId("track-head")).toHaveText(/original/);
  await page.waitForTimeout(1800);
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveText(/original/);

  page.once("dialog", (d) => void d.accept());
  await page.setInputFiles("[data-testid=picker]", prism);
  await expect.poll(async () => (await savedProject(page))?.tracks.length).toBe(2);
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveText([/incoming1/, /incoming2/]);
});
