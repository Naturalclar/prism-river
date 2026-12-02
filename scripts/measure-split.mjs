/**
 * クリップの分割（#255）の実測。1 トラックを 100 個のクリップに分けたとき、
 *
 * - 再生を始めるときの遅れ（`play()` がクリップの数だけ AudioBufferSourceNode を組む同期の時間）
 * - オフラインレンダー（WAV の書き出し）の倍率
 *
 * が 1 クリップのときからどれだけ変わるかを測る。結果は README の計測節に載せる。
 *
 *   pnpm build && pnpm preview --port 4173 --strictPort --host 127.0.0.1 &
 *   node scripts/measure-split.mjs
 *
 * `MEASURE_SECONDS`（音の長さ・既定 60）と `MEASURE_CLIPS`（分割後のクリップ数・既定 100）で
 * 上書きできる。ブラウザは Playwright のもの。別の Chromium を使うなら CHROMIUM_PATH で指す。
 */

/* 計測なので直列実行が要件（並べると、測りたい 1 回ぶんの時間に他の仕事が混ざる）。 */
// oxlint-disable no-await-in-loop
import { chromium } from "@playwright/test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const BASE = process.env.MEASURE_URL ?? "http://127.0.0.1:4173/";
const DIR = join(process.cwd(), "test-results", "split");
const SR = 44100;
const SECONDS = Number(process.env.MEASURE_SECONDS ?? 60);
const CLIPS = Number(process.env.MEASURE_CLIPS ?? 100);
/** 再生開始・書き出しを何回測って中央値を取るか。 */
const RUNS = 7;
/** 全長が画面に収まるズーム（px / 秒）。ルーラーのクリックで再生ヘッドを置くため。 */
const PPS = 20;

/** 減衰トーンの WAV（int16 ステレオ）。中身は scripts/measure-long.mjs と同じ作り方。 */
function writeTone(path, hz, seconds) {
  const n = seconds * SR;
  const header = Buffer.alloc(44);
  const dataBytes = n * 2 * 2;
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(SR, 24);
  header.writeUInt32LE(SR * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataBytes, 40);
  const body = Buffer.alloc(dataBytes);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const v = Math.sin(2 * Math.PI * hz * t) * Math.exp(-6 * (t % 0.5)) * 0.7;
    body.writeInt16LE(Math.round(v * 32767), i * 4);
    body.writeInt16LE(Math.round(v * 0.6 * 32767), i * 4 + 2);
  }
  writeFileSync(path, Buffer.concat([header, body]));
  return path;
}

const median = (xs) => {
  const s = xs.toSorted((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/**
 * 再生を始めるキー（Space）の処理にかかる同期の時間（ms）。`play()` はクリップごとに
 * ノードを作って予約するので、その時間がそのまま「押してから鳴り出しの予約が済むまで」
 * の遅れになる（鳴り出す時刻は、予約した時刻の 60ms 先で固定）。
 */
async function playStartMs(page) {
  const out = [];
  for (let i = 0; i < RUNS; i++) {
    const ms = await page.evaluate(() => {
      const init = { key: " ", code: "Space", bubbles: true };
      const t0 = performance.now();
      window.dispatchEvent(new KeyboardEvent("keydown", init));
      const t1 = performance.now();
      window.dispatchEvent(new KeyboardEvent("keydown", init));
      return t1 - t0;
    });
    out.push(ms);
    await page.waitForTimeout(200);
  }
  return median(out);
}

/** WAV の書き出しのオフラインレンダーの時間（ms・下段の計測値）。 */
async function renderMs(page) {
  const out = [];
  for (let i = 0; i < RUNS; i++) {
    const download = page.waitForEvent("download");
    await page.getByTestId("menu-export").click();
    await page.getByRole("menuitem", { name: "WAV で書き出す", exact: true }).click();
    /* 計測値（下段）はレンダーが終わった時点で書かれ、保存（ダウンロード）はその後。 */
    await download;
    out.push(Number.parseFloat((await page.getByTestId("probe-off").textContent()) ?? "0"));
    /* ラウドネスの計測が済むまで待つ（次の書き出しは同時に 1 つだけ）。 */
    await page.getByTestId("log").filter({ hasText: /LUFS|書き出しました/ }).waitFor({ timeout: 120_000 });
    await page.waitForTimeout(500);
  }
  return median(out);
}

mkdirSync(DIR, { recursive: true });
const file = writeTone(join(DIR, "split-measure.wav"), 330, SECONDS);
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ["--autoplay-policy=no-user-gesture-required"],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
page.on("pageerror", (e) => console.error(`pageerror: ${e.message}`));
await page.goto(BASE);
await page.setInputFiles("[data-testid=picker]", file);
await page.getByTestId("track-head").first().waitFor();
await page.locator("#zoom").evaluate((el, v) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  set?.call(el, String(v));
  el.dispatchEvent(new Event("input", { bubbles: true }));
}, PPS);

const rows = [];
const measure = async (clips) => {
  const play = await playStartMs(page);
  const render = await renderMs(page);
  const row = { clips, play, render, x: Math.round(SECONDS / (render / 1000)) };
  rows.push(row);
  console.log(`クリップ ${clips} 個: 再生開始 ${play.toFixed(2)}ms / レンダー ${render}ms（約${row.x}倍速）`);
};

await measure(1);

/* 再生ヘッドを置いて S で分ける。分けた後半が選ばれるので、頭から順に切っていける。 */
const ruler = await page.getByTestId("ruler").boundingBox();
if (!ruler) throw new Error("ruler not found");
await page.getByTestId("clip").first().click();
const step = SECONDS / CLIPS;
for (let i = 1; i < CLIPS; i++) {
  await page.mouse.click(ruler.x + i * step * PPS, ruler.y + ruler.height / 2);
  await page.keyboard.press("s");
}
const n = await page.getByTestId("clip").count();
if (n !== CLIPS) throw new Error(`クリップが ${n} 個（${CLIPS} 個のはず）`);
console.log(`PCM メモリ: ${await page.getByTestId("probe-ram").textContent()}`);
await measure(CLIPS);

await browser.close();
rmSync(file, { force: true });
console.log("\n=== まとめ（Markdown） ===");
console.log("| クリップの数 | 再生開始（同期の処理） | オフラインレンダー |");
console.log("| --- | --- | --- |");
for (const r of rows) {
  console.log(`| ${r.clips} | ${r.play.toFixed(2)} ms | ${SECONDS}秒を ${r.render} ms＝約${r.x}倍速 |`);
}
