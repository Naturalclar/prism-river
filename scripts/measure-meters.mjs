/**
 * レベルメーターの負荷の実測（#242）。
 *
 * 「トラック 20 本で再生しても、フレーム落ちしない」を測る。メーターは毎フレーム
 * アナライザを読んで DOM を書き換えるので、本数ぶんの仕事が rAF に乗る。
 * 結果は README の計測節に載せる。
 *
 *   pnpm build && pnpm preview --port 4173 --strictPort --host 127.0.0.1 &
 *   node scripts/measure-meters.mjs
 *
 * 同じ本数を「ヘッダ列を開いた状態（トラックのメーターが動く）」と「畳んだ状態
 * （トラックのメーターは無く、アナライザも作られない。マスターとバスだけ動く）」で
 * 再生し、差をメーターのぶんとして読む。
 *
 * 続けて、クリップの取りこぼしを測る。1 サンプルだけ 0dBFS を超えるピークを 0.371 秒おきに
 * 36 個入れた音を再生し、マスターの帯に「いま超えている」が付いた回数を数える。条件は
 * 既定 / コンテキストが 96kHz / CPU を 4 倍遅くしてトラック 21 本、の 3 つ（PR #267 の
 * レビューの再現手順）。メーターはフレームごとにしか読めないので、フレームの間隔が
 * 窓より長くなると、その間のピークは見えない。
 *
 * ブラウザは Playwright のもの。別の Chromium を使うなら CHROMIUM_PATH で指す。
 * 既定はトラック 1 / 20 本。`MEASURE_TRACKS=1,20,40` `MEASURE_SECONDS=10` で上書きできる。
 */

/* 計測なので直列実行が要件。並列にするとフレームの間隔が混ざる。 */
// oxlint-disable no-await-in-loop
import { chromium } from "@playwright/test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const BASE = process.env.MEASURE_URL ?? "http://127.0.0.1:4173/";
const DIR = join(process.cwd(), "test-results", "meters");
const SR = 44100;
const TRACKS = (process.env.MEASURE_TRACKS ?? "1,20").split(",").map(Number);
const SECONDS = Number(process.env.MEASURE_SECONDS ?? 10);
/* 60fps の 1 フレームは 16.7ms。1.5 倍を超えた間隔を「1 フレーム以上落ちた」と数える。 */
const DROP_MS = 25;

/** 減衰トーンの WAV を書く。中身は e2e/fixture.ts と同じ作り方（int16 ステレオ）。 */
function writeTone(path, hz, seconds) {
  const n = seconds * SR;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const env = Math.exp(-6 * (t % 0.5));
    /* 本数を重ねてもマスターが振り切れないよう、1 本は小さめにする。 */
    const v = Math.sin(2 * Math.PI * hz * t) * env * 0.2;
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(v * 0.6 * 32767), 44 + i * 4 + 2);
  }
  writeFileSync(path, buf);
  return path;
}

mkdirSync(DIR, { recursive: true });
/* クリップの計測（下）が、ピークのトラックのほかに 20 本使う。 */
const most = Math.max(20, ...TRACKS);
const files = Array.from({ length: most }, (_, i) =>
  writeTone(join(DIR, `tone-${String(i + 1).padStart(2, "0")}.wav`), 220 + i * 20, SECONDS + 6),
);

const browser = await chromium.launch({
  args: ["--autoplay-policy=no-user-gesture-required"],
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});

const rows = [];
for (const n of TRACKS) {
  for (const open of [true, false]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(BASE);
    await page.setInputFiles("[data-testid=picker]", files.slice(0, n));
    await page.getByTestId("track-head").nth(n - 1).waitFor({ timeout: 120_000 });
    if (!open) await page.getByTestId("rack-fold").click();

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const metrics = async () =>
      Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));

    await page.getByRole("button", { name: "再生", exact: true }).click();
    /* 鳴り出しと、最初のフレームで作られるアナライザのぶんを計測に入れない。 */
    await page.waitForTimeout(1000);

    const before = await metrics();
    const gaps = await page.evaluate(
      (ms) =>
        new Promise((resolve) => {
          const out = [];
          const t0 = performance.now();
          let last = t0;
          const step = (now) => {
            out.push(now - last);
            last = now;
            if (now - t0 < ms) requestAnimationFrame(step);
            else resolve(out.slice(1));
          };
          requestAnimationFrame(step);
        }),
      SECONDS * 1000,
    );
    const after = await metrics();
    /* メーターが実際に動いていたこと（開いているときだけ、本数ぶんの帯がある）。 */
    const moving = await page.evaluate(
      () => [...document.querySelectorAll("[data-testid=meter-track] .lm-rms")].filter((e) => e.style.transform).length,
    );

    const sorted = gaps.toSorted((a, b) => a - b);
    const frames = gaps.length;
    const per = (key) => (((after[key] - before[key]) * 1000) / frames).toFixed(2);
    const row = {
      tracks: n,
      open,
      moving,
      frames,
      fps: (frames / (gaps.reduce((a, b) => a + b, 0) / 1000)).toFixed(1),
      p95: sorted[Math.floor(frames * 0.95)].toFixed(1),
      max: sorted[frames - 1].toFixed(1),
      dropped: gaps.filter((g) => g > DROP_MS).length,
      script: per("ScriptDuration"),
      style: per("RecalcStyleDuration"),
      layout: per("LayoutDuration"),
      task: per("TaskDuration"),
    };
    rows.push(row);
    console.log(JSON.stringify(row));
    await page.close();
  }
}

/* ── クリップの取りこぼし ─────────────────────────────────────────── */

const SPIKES = 36;
const SPIKE_GAP = 0.371;

/** 1 サンプルだけフルスケールになるピークを並べた WAV（int16 ステレオ）。 */
function writeSpikes(path, sr) {
  const n = Math.ceil((SPIKES * SPIKE_GAP + 1.5) * sr);
  const buf = Buffer.alloc(44 + n * 4);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < SPIKES; i++) {
    const at = Math.round((0.75 + i * SPIKE_GAP) * sr);
    buf.writeInt16LE(32767, 44 + at * 4);
    buf.writeInt16LE(32767, 44 + at * 4 + 2);
  }
  writeFileSync(path, buf);
  return path;
}

/** src/lib/meter.ts の meterWindow() と同じ式（50ms 以上になる最小の 2 の冪）。 */
function windowMs(sr) {
  let n = 32;
  while (n < 32768 && n < sr * 0.05) n *= 2;
  return (n / sr) * 1000;
}

const setRange = (page, selector, value) =>
  page.locator(selector).evaluate((el, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, String(v));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);

const clipRows = [];
for (const cond of [
  { name: "既定（44.1kHz）", sr: 44100, throttle: 1, extra: 0 },
  { name: "コンテキストが 96kHz", sr: 96000, throttle: 1, extra: 0 },
  { name: "CPU 4 倍遅い ＋ トラック 21 本", sr: 44100, throttle: 4, extra: 20 },
]) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript((sr) => {
    const Base = window.AudioContext;
    window.AudioContext = class extends Base {
      constructor(options) {
        super({ ...options, sampleRate: sr });
      }
    };
  }, cond.sr);
  await page.goto(BASE);
  const spikes = writeSpikes(join(DIR, `spikes-${cond.sr}.wav`), cond.sr);
  /* ピークのトラックを先頭に置く（音量のスライダーを名前で引くため）。 */
  await page.setInputFiles("[data-testid=picker]", [spikes, ...files.slice(0, cond.extra)]);
  await page.getByTestId("track-head").nth(cond.extra).waitFor({ timeout: 120_000 });
  /* フルスケール × 1.4 × 1.4 ≈ +5.8dBFS。他のトラック（0.2 の減衰トーン）は鳴らさない——
     足し合わせで超えたのか、ピークを拾ったのかが混ざる。 */
  await setRange(page, `input[aria-label="spikes-${cond.sr} の音量"]`, 1.4);
  await setRange(page, "#mVol", 1.4);
  for (let i = 1; i <= cond.extra; i++) await page.getByTestId("track-head").nth(i).getByTitle("ミュート").click();

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: cond.throttle });
  await page.evaluate(() => {
    const ch = document.querySelector("[data-testid=meter-master] .lm-ch");
    window.overs = 0;
    window.gaps = [];
    let was = false;
    new MutationObserver(() => {
      const now = ch.classList.contains("over");
      if (now && !was) window.overs++;
      was = now;
    }).observe(ch, { attributes: true, attributeFilter: ["class"] });
    let last = 0;
    const step = (now) => {
      if (last) window.gaps.push(now - last);
      last = now;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await page.waitForTimeout((SPIKES * SPIKE_GAP + 1.2) * 1000);
  const { overs, gaps, rate } = await page.evaluate(() => ({
    overs: window.overs,
    gaps: window.gaps,
    rate: document.querySelector("[data-testid=probe-sr]")?.textContent,
  }));
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  const win = windowMs(cond.sr);
  const row = {
    name: cond.name,
    rate,
    win: win.toFixed(1),
    frames: gaps.length,
    longer: gaps.filter((g) => g > win).length,
    max: Math.max(...gaps).toFixed(1),
    overs,
  };
  clipRows.push(row);
  console.log(JSON.stringify(row));
  await page.close();
  rmSync(spikes, { force: true });
}

await browser.close();
for (const f of files) rmSync(f, { force: true });

console.log("\n=== まとめ（Markdown） ===");
console.log(
  "| 本数 | ヘッダ列 | 動いたトラックのメーター | fps | フレーム間隔 p95 / 最大 | 25ms 超のフレーム | JS / フレーム | スタイル＋レイアウト / フレーム | メインスレッド / フレーム |",
);
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const r of rows) {
  console.log(
    `| ${r.tracks} | ${r.open ? "開く" : "畳む"} | ${r.moving} | ${r.fps} | ${r.p95} ms / ${r.max} ms | ${r.dropped} / ${r.frames} | ` +
      `${r.script} ms | ${(Number(r.style) + Number(r.layout)).toFixed(2)} ms | ${r.task} ms |`,
  );
}

console.log("\n| 条件 | 窓 | 窓より長いフレーム間隔 | フレーム間隔の最大 | 拾えたピーク |");
console.log("| --- | --- | --- | --- | --- |");
for (const r of clipRows) {
  console.log(`| ${r.name} | ${r.win} ms | ${r.longer} / ${r.frames} | ${r.max} ms | ${r.overs} / ${SPIKES} |`);
}
