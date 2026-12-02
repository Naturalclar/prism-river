import { readFileSync } from "node:fs";
import type { Locator } from "@playwright/test";
import { packProject } from "../src/lib/projectfile";
import { PROJECT_VERSION, type ProjectMeta } from "../src/lib/store";
import { putBytes } from "./fixture";
import { captureSpeakers, capturedSamples, closeMenu, expect, load, makeTone, menu, openMenu, savedProject, setRange, test, wavWindowPeak, type Page } from "./helpers";
import { track } from "./take-fixture";

/**
 * フェーダーの dB 表示と操作、フェーダーの位置（#241）。
 *
 * - 数字は `+1.5 dB` / `-∞` の形。ダブルクリック / Alt + クリックで 0dB、数字を押して dB を打てる
 * - 保存は線形倍率のまま。古い保存はそのまま読め、書き出しも変わらない
 * - 並びは `source → fade → FX → 音量 → pan`。コンプを強く掛けたトラックでフェーダーを下げると、
 *   出力はちょうどフェーダーの dB だけ下がる（フェーダーが FX の前にあった頃は、コンプへの入力が
 *   下がって掛かり方が変わり、出力はほとんど下がらなかった）
 */

/** 強いコンプ（しきい値 -50dB・レシオ 20・アタック最短）と Room を掛ける。 */
async function heavyComp(page: Page, name: string, room: number) {
  await page.getByRole("button", { name: `${name} のエフェクト`, exact: true }).click();
  await expect(page.getByTestId("fxpanel")).toBeVisible();
  await page.getByTestId("fx-comp").click();
  await expect(page.getByTestId("fx-comp")).toHaveAttribute("aria-pressed", "true");
  await setRange(page, "[data-testid=fx-threshold]", -50);
  await setRange(page, "[data-testid=fx-ratio]", 20);
  /* アタックは最短に。コンプの自動メイクアップで持ち上がった音の頭が WAV で振り切れると、
     比が測れない（下で振り切れていないことも確かめる）。 */
  await setRange(page, "[data-testid=fx-attack]", 0.001);
  await setRange(page, "[data-testid=fx-room]", room);
}

async function exportWav(page: Page): Promise<string> {
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  const file = await (await download).path();
  if (!file) throw new Error("download path unavailable");
  return file;
}

/** 数字の欄に dB を打って Enter で確定する。 */
async function typeDb(page: Page, label: string, text: string) {
  const field = page.getByLabel(label);
  await field.click();
  /* 押して入ると今の値が全選択になっていて、打った文字で置き換わる。 */
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await expect(field).not.toBeFocused();
}

test("フェーダーを動かすと dB の表示が変わり、ダブルクリック / Alt + クリックで 0.0 dB に戻る", async ({ page }) => {
  await load(page, [makeTone("fdr.wav", 440, 1)]);
  const slider = page.getByRole("slider", { name: "fdr の音量" });
  const field = page.getByLabel("fdr のフェーダー（dB）");
  /* 既定の音量 0.85 は -1.4dB。 */
  await expect(field).toHaveValue("-1.4 dB");
  await expect(slider).toHaveAttribute("aria-valuetext", "-1.4 dB");

  /* つまみの 4 分の 1 の位置を押すと、大きく下がる（カーブで約 -30dB）。 */
  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.click(box.x + 6.5 + (box.width - 13) * 0.25, y);
  await expect(field).toHaveValue(/^-(2\d|3\d)\.\d dB$/);
  await expect.poll(async () => (await savedProject(page))?.tracks[0].vol ?? 1).toBeLessThan(0.1);

  await slider.dblclick();
  await expect(field).toHaveValue("0.0 dB");
  await expect.poll(async () => (await savedProject(page))?.tracks[0].vol).toBe(1);

  /* 左端を押すと -∞（無音）。 */
  await page.mouse.click(box.x + 1, y);
  await expect(field).toHaveValue("-∞");
  await expect.poll(async () => (await savedProject(page))?.tracks[0].vol).toBe(0);

  /* Alt + クリックでも 0dB。押した位置（左寄り）へつまみは跳ばない。 */
  await page.keyboard.down("Alt");
  await page.mouse.click(box.x + box.width * 0.2, y);
  await page.keyboard.up("Alt");
  await expect(field).toHaveValue("0.0 dB");
  await expect.poll(async () => (await savedProject(page))?.tracks[0].vol).toBe(1);

  /* 右端は +6dB。 */
  await setRange(page, "[aria-label='fdr の音量']", 1);
  await expect(field).toHaveValue("+6.0 dB");

  /* マスター: 数字はメーターの上。ダブルクリックで 0dB。 */
  const master = page.getByTestId("master-db");
  await expect(master).toHaveValue("-0.9 dB");
  await page.locator("#mVol").dblclick();
  await expect(master).toHaveValue("0.0 dB");
  await expect.poll(async () => (await savedProject(page))?.masterVol).toBe(1);

  /* バス: 数字はフェーダーに触れている間だけ下に出る。打って確定できる。 */
  const bus = page.getByTestId("busdb-strings");
  await expect(bus).toBeHidden();
  await page.locator("#busvol-strings").hover();
  await expect(bus).toBeVisible();
  await expect(bus).toHaveValue("0.0 dB");
  await bus.click();
  await page.keyboard.type("-3");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await savedProject(page))?.busVol?.strings).toBeCloseTo(0.708, 3);
  await expect(page.locator("#busvol-strings")).toHaveAttribute("aria-valuetext", "-3.0 dB");
});

test("数字に -6 と打って確定すると、書き出した WAV の振幅が約半分になる", async ({ page }) => {
  await load(page, [makeTone("db6.wav", 440, 1)]);
  const label = "db6 のフェーダー（dB）";
  await typeDb(page, label, "0");
  await expect(page.getByLabel(label)).toHaveValue("0.0 dB");
  const unity = wavWindowPeak(await exportWav(page), 0, 0.9);
  expect(unity).toBeGreaterThan(10_000);

  await typeDb(page, label, "-6");
  await expect(page.getByLabel(label)).toHaveValue("-6.0 dB");
  const half = wavWindowPeak(await exportWav(page), 0, 0.9);
  /* -6dB は 0.501 倍。WAV の量子化（int16）のぶんだけ幅を見る。 */
  expect(half / unity).toBeGreaterThan(0.495);
  expect(half / unity).toBeLessThan(0.507);

  /* 読めない文字列は捨てて元の値に戻す。Escape は打ちかけを取り消す。 */
  await typeDb(page, label, "abc");
  await expect(page.getByLabel(label)).toHaveValue("-6.0 dB");
  await page.getByLabel(label).click();
  await page.keyboard.type("-20");
  await page.keyboard.press("Escape");
  await expect(page.getByLabel(label)).toHaveValue("-6.0 dB");
  /* 上限は +6dB。 */
  await typeDb(page, label, "+12");
  await expect(page.getByLabel(label)).toHaveValue("+6.0 dB");
  /* -inf で無音。 */
  await typeDb(page, label, "-inf");
  await expect(page.getByLabel(label)).toHaveValue("-∞");
});

test("コンプを使っていない古い保存（線形倍率）を読んでも、音量も書き出しも変わらない", async ({ page }) => {
  const src = makeTone("legacy-vol.wav", 440, 1);
  /* 前の上限（1.4）の値も混ぜる。 */
  const meta: ProjectMeta = {
    version: PROJECT_VERSION,
    savedAt: 1756200000000,
    masterVol: 1.4,
    busVol: { strings: 0.7, winds: 1, keys: 1 },
    pxPerSec: 70,
    tracks: [track("legacy", "legacy-vol.wav", { vol: 0.5, trimEnd: 1, bus: "strings" })],
  };
  const file = await packProject(meta, [new Blob([new Uint8Array(readFileSync(src))])]);
  const prism = putBytes("legacy-vol.prism", new Uint8Array(await file.arrayBuffer()));
  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });

  /* 表示は線形倍率の dB。 */
  await expect(page.getByLabel("legacy のフェーダー（dB）")).toHaveValue("-6.0 dB");
  await expect(page.getByTestId("master-db")).toHaveValue("+2.9 dB");
  await expect(page.locator("#busvol-strings")).toHaveAttribute("aria-valuetext", "-3.1 dB");

  /* 書き出しは 0.5 × 0.7 × 1.4 = 0.49 倍（フェーダーの位置を変える前と同じ線形の積）。 */
  const ratio = wavWindowPeak(await exportWav(page), 0, 0.9) / wavWindowPeak(src, 0, 0.9);
  expect(ratio).toBeGreaterThan(0.487);
  expect(ratio).toBeLessThan(0.493);

  /* 保存し直しても値は線形倍率のまま（カーブや dB の丸めを通らない）。 */
  await setRange(page, "[aria-label='legacy のパン']", 0.2);
  await expect.poll(async () => (await savedProject(page))?.tracks[0].panv).toBe(0.2);
  const saved = (await savedProject(page))!;
  expect(saved.tracks[0].vol).toBe(0.5);
  expect(saved.masterVol).toBe(1.4);
  expect(saved.busVol?.strings).toBe(0.7);
});

test("コンプを強く掛けたトラックでフェーダーを下げると、出力はちょうどフェーダーの dB だけ下がる（Room も）", async ({ page }) => {
  await load(page, [makeTone("comp.wav", 440, 1)]);
  /* Room は並列の枝。フェーダーを通る（ポストフェーダー）ので、残響も同じだけ下がる。 */
  await heavyComp(page, "comp", 1);

  const label = "comp のフェーダー（dB）";
  await typeDb(page, label, "0");
  const loud = await exportWav(page);
  await typeDb(page, label, "-12");
  await expect(page.getByLabel(label)).toHaveValue("-12.0 dB");
  const quiet = await exportWav(page);

  /* -12dB は 0.251 倍。フェーダーがコンプの前にあると、入力が 12dB 下がってもレシオ 20 の
     コンプは出力を 0.6dB ほどしか下げず（0.93 倍ほど）、比はここから大きく外れる。 */
  const loudPeak = wavWindowPeak(loud, 0.05, 0.9);
  expect(loudPeak).toBeGreaterThan(1000);
  expect(loudPeak).toBeLessThan(32_000);
  const dry = wavWindowPeak(quiet, 0.05, 0.9) / loudPeak;
  expect(dry).toBeGreaterThan(0.245);
  expect(dry).toBeLessThan(0.257);
  /* 音源が終わったあと（1 秒〜）は Room の残響だけ。これも同じ比で下がる。 */
  const tailLoud = wavWindowPeak(loud, 1.02, 1.3);
  expect(tailLoud).toBeGreaterThan(200);
  const tail = wavWindowPeak(quiet, 1.02, 1.3) / tailLoud;
  expect(tail).toBeGreaterThan(0.235);
  expect(tail).toBeLessThan(0.267);
});

/* リアルタイム側（`Engine.push` / `wireFx`）も同じ並び。スピーカーへ出る音の実効値で比べる。 */
test("再生でも、コンプを強く掛けたトラックのフェーダーを下げると、出力はちょうどフェーダーの dB だけ下がる", async ({ page }) => {
  await captureSpeakers(page);
  await load(page, [makeTone("comp-live.wav", 440, 1)]);
  await heavyComp(page, "comp-live", 0);
  const label = "comp-live のフェーダー（dB）";
  const play = async () => {
    await page.evaluate(() => ((window as Window & { speakerChunks?: Float32Array[] }).speakerChunks!.length = 0));
    const playButton = page.getByRole("button", { name: "再生", exact: true });
    await playButton.click();
    /* 一時停止のボタンに替わり、末尾まで鳴って再生に戻るまで待つ。 */
    await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
    await expect(playButton).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(300);
    const samples = await capturedSamples(page);
    return Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length) * Math.sqrt(samples.length);
  };
  await typeDb(page, label, "0");
  const loud = await play();
  expect(loud).toBeGreaterThan(0);
  await typeDb(page, label, "-12");
  const quiet = await play();
  /* 実効値の総和（√Σx²）で比べる。録れた長さが多少違っても、無音の部分は足されない。 */
  expect(quiet / loud).toBeGreaterThan(0.24);
  expect(quiet / loud).toBeLessThan(0.262);
});

/* レビュー（#290）: 欄を押して何も打たずに Enter を押しても、表示用に丸めた「-1.4 dB」を
   読み直して書かない。書くと 0.85 が 0.8511… に変わり、レンダー結果も捨てられていた。 */
test("dB の欄を押して何も打たずに Enter を押しても、倍率は変わらない", async ({ page }) => {
  await load(page, [makeTone("keep-db.wav", 440, 1)]);
  await exportWav(page);
  const audition = page.getByRole("menuitem", { name: /レンダーを試聴/ });
  await openMenu(page, "書き出し");
  await expect(audition).toBeEnabled();
  await closeMenu(page);

  const enterUntyped = async (field: Locator) => {
    await field.click();
    await page.keyboard.press("Enter");
    await expect(field).not.toBeFocused();
    /* 欄の外を押して出ても同じ。 */
    await field.click();
    await page.mouse.click(700, 600);
    await expect(field).not.toBeFocused();
  };
  await enterUntyped(page.getByLabel("keep-db のフェーダー（dB）"));
  await enterUntyped(page.getByTestId("master-db"));
  /* 音は変わっていないので、レンダー結果は捨てられていない。 */
  await openMenu(page, "書き出し");
  await expect(audition).toBeEnabled();
  await closeMenu(page);

  /* 別の編集で保存させて、倍率がそのままなのを見る。 */
  await setRange(page, "[aria-label='keep-db のパン']", 0.2);
  await expect.poll(async () => (await savedProject(page))?.tracks[0].panv).toBe(0.2);
  const saved = (await savedProject(page))!;
  expect(saved.tracks[0].vol).toBe(0.85);
  expect(saved.masterVol).toBe(0.9);
});

/* レビュー（#290）: 欄は type="text" なので日本語入力が掛かる。ON のまま「-6」と打つと「ー６」になる。 */
test("日本語入力のまま打った dB も読め、変換を確定する Enter では確定しない", async ({ page }) => {
  await load(page, [makeTone("ime.wav", 440, 1)]);
  const field = page.getByLabel("ime のフェーダー（dB）");
  await field.click();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "ー６", selectionStart: 2, selectionEnd: 2 });
  /* 変換中の Enter（isComposing）では確定しない。欄に残り、値も変わらない。 */
  await field.evaluate((el) =>
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true })),
  );
  await expect(field).toBeFocused();
  await cdp.send("Input.insertText", { text: "ー６" });
  await expect(field).toHaveValue("ー６");
  await page.keyboard.press("Enter");
  await expect(field).toHaveValue("-6.0 dB");

  /* 確定したあとの全角も読む。 */
  await field.click();
  await cdp.send("Input.insertText", { text: "＋１．５" });
  await page.keyboard.press("Enter");
  await expect(field).toHaveValue("+1.5 dB");
});

test("キーは dB で刻む: ↑↓ で 1dB、Shift で 0.1dB、PageUp / PageDown で 6dB、Home で -∞、End で +6dB、0 で 0dB", async ({ page }) => {
  await load(page, [makeTone("keys.wav", 440, 1)]);
  const slider = page.getByRole("slider", { name: "keys の音量" });
  const field = page.getByLabel("keys のフェーダー（dB）");
  await slider.focus();
  /* 既定の -1.4dB から、格子（整数の dB）へそろえて上がる。 */
  await page.keyboard.press("ArrowUp");
  await expect(field).toHaveValue("-1.0 dB");
  await page.keyboard.press("ArrowRight");
  await expect(field).toHaveValue("0.0 dB");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(field).toHaveValue("-0.1 dB");
  await page.keyboard.press("ArrowLeft");
  await expect(field).toHaveValue("-1.0 dB");
  await page.keyboard.press("PageDown");
  await expect(field).toHaveValue("-6.0 dB");
  await page.keyboard.press("PageUp");
  await page.keyboard.press("PageUp");
  await expect(field).toHaveValue("+6.0 dB");
  await page.keyboard.press("Home");
  await expect(field).toHaveValue("-∞");
  /* -∞ からの ↑ は -60dB。 */
  await page.keyboard.press("ArrowUp");
  await expect(field).toHaveValue("-60.0 dB");
  await page.keyboard.press("ArrowDown");
  await expect(field).toHaveValue("-∞");
  await page.keyboard.press("End");
  await expect(field).toHaveValue("+6.0 dB");
  /* 0 キーで 0dB（ダブルクリックのキーボード版）。 */
  await page.keyboard.press("0");
  await expect(field).toHaveValue("0.0 dB");
  await expect.poll(async () => (await savedProject(page))?.tracks[0].vol).toBe(1);

  /* 数字の欄も、打っていない間は ↑↓ で同じく刻む。 */
  await field.click();
  await page.keyboard.press("ArrowDown");
  await expect(field).toHaveValue("-1.0 dB");
  await page.keyboard.press("Shift+ArrowUp");
  await expect(field).toHaveValue("-0.9 dB");
  /* 欄では 0 は数字の入力（0dB へ戻すキーではない）。↑↓ のあとはキャレットが末尾なので後ろに付く。 */
  await page.keyboard.press("0");
  await expect(field).toHaveValue("-0.9 dB0");
  await page.keyboard.press("Escape");
  await expect(field).toHaveValue("-0.9 dB");
});

test.describe("タッチ端末", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 1024, height: 768 } });
  test("ホバーの無い端末では、バスの dB の数字を常に出す", async ({ page }) => {
    await load(page, [makeTone("touch.wav", 440, 1)]);
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
    await Promise.all(["strings", "winds", "keys"].map((b) => expect(page.getByTestId(`busdb-${b}`)).toBeVisible()));
    await expect(page.getByTestId("busdb-strings")).toHaveValue("0.0 dB");
    /* 数字は列の幅に収まり、フェーダーと重ならない。 */
    const [fader, db] = await Promise.all([
      page.locator("#busvol-strings").boundingBox(),
      page.getByTestId("busdb-strings").boundingBox(),
    ]);
    expect(db!.y).toBeGreaterThanOrEqual(fader!.y + fader!.height - 0.5);
  });
});

/* Undo / Redo（#251）の確定点に乗ること: 矢印キーの押しっぱなしで 1 件、dB の数字の確定で 1 件、
   打たずに Enter では積まない。マスター・バスも同じ部品（`Fader.tsx`）を通る。 */
test("フェーダーの操作は履歴の 1 件ずつに乗る（押しっぱなし・数字の確定・マスターとバス）", async ({ page }) => {
  await load(page, [makeTone("hist.wav", 440, 1)]);
  const field = page.getByLabel("hist のフェーダー（dB）");
  const undoLabel = async () => {
    await openMenu(page, "プロジェクト");
    const text = await page.getByTestId("undo").textContent();
    await closeMenu(page);
    return text;
  };
  await expect.poll(undoLabel).toBe("元に戻す");

  /* ↑ を押しっぱなし（リピート 3 回）で -1.4 → +2.0dB、離すまでが 1 件。 */
  await page.getByRole("slider", { name: "hist の音量" }).focus();
  await page.keyboard.down("ArrowUp");
  await page.keyboard.down("ArrowUp");
  await page.keyboard.down("ArrowUp");
  await page.keyboard.down("ArrowUp");
  await page.keyboard.up("ArrowUp");
  await expect(field).toHaveValue("+2.0 dB");
  expect(await undoLabel()).toBe("元に戻す: 音量（hist）");

  /* 数字を打って確定で 1 件。 */
  await typeDb(page, "hist のフェーダー（dB）", "-12");
  await expect(field).toHaveValue("-12.0 dB");
  /* 打たずに Enter は積まない。 */
  await field.click();
  await page.keyboard.press("Enter");

  await page.keyboard.press("Control+z");
  await expect(field).toHaveValue("+2.0 dB");
  await page.keyboard.press("Control+z");
  await expect(field).toHaveValue("-1.4 dB");
  await expect.poll(async () => (await savedProject(page))?.tracks[0].vol).toBe(0.85);
  expect(await undoLabel()).toBe("元に戻す");
  await page.keyboard.press("Control+Shift+z");
  await expect(field).toHaveValue("+2.0 dB");

  /* マスター: 数字の確定で 1 件。バス: PageDown で 1 件。 */
  await typeDb(page, "Master のフェーダー（dB）", "-3");
  expect(await undoLabel()).toBe("元に戻す: マスター音量");
  await page.locator("#busvol-strings").focus();
  await page.keyboard.press("PageDown");
  await expect(page.locator("#busvol-strings")).toHaveAttribute("aria-valuetext", "-6.0 dB");
  expect(await undoLabel()).toMatch(/^元に戻す: バス音量（/);
  await page.keyboard.press("Control+z");
  await expect(page.locator("#busvol-strings")).toHaveAttribute("aria-valuetext", "0.0 dB");
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("master-db")).toHaveValue("-0.9 dB");
  await expect.poll(async () => (await savedProject(page))?.masterVol).toBe(0.9);
});
