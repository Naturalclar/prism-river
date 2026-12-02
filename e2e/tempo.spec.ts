import { readFileSync } from "node:fs";
import { formatBars, meterOf } from "../src/lib/bars";
import { expect, load, makeTone, menu, savedProject, stallRenders, test, wavWindowHz, wavWindowPeak, type Page } from "./helpers";
import { putCopy } from "./fixture";

/**
 * #210: プロジェクト全体のテンポ（BPM）。Deck の LCD で表示・変更でき、保存と
 * プロジェクトファイルで往復する。
 *
 * #215: テンポを変えると、クリップの開始位置・ループ範囲・再生位置は拍に付いて動く。
 * 読み込んだ音声の中身と長さは変わらない（ドラム / 打ち込みが長さごとテンポに付いて
 * くるのは #214 で、`drums.spec.ts` / `pianoroll.spec.ts`）。
 */

const bpm = (page: Page) => page.getByTestId("bpm");

/** 数字を打って Enter で確定する。 */
async function typeBpm(page: Page, text: string) {
  await bpm(page).click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

async function waitSavedBpm(page: Page, value: number) {
  await expect.poll(async () => (await savedProject(page))?.bpm, { timeout: 15_000 }).toBe(value);
}

async function exportWav(page: Page): Promise<Buffer> {
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 30_000 });
  const p = await (await download).path();
  if (!p) throw new Error("download path unavailable");
  return readFileSync(p);
}

test("既定は 120 で、打って Enter で変わり、欄を出る", async ({ page }) => {
  await expect(bpm(page)).toHaveValue("120");
  await expect(page.getByRole("spinbutton", { name: "テンポ（BPM）" })).toHaveCount(1);

  await typeBpm(page, "96");
  await expect(bpm(page)).toHaveValue("96");
  /* 確定したら欄を出る。入ったままだと Space が再生にならない（#151）。 */
  await expect(bpm(page)).not.toBeFocused();

  /* 打っている途中の値では確定しない（「9」で 40 に丸めない）。Escape で取り消し。 */
  await bpm(page).click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("9");
  await expect(bpm(page)).toHaveValue("9");
  await page.keyboard.press("Escape");
  await expect(bpm(page)).toHaveValue("96");
  await expect(bpm(page)).not.toBeFocused();

  /* 欄の外を押しても確定する。 */
  await bpm(page).click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("100");
  await page.getByTestId("log").click();
  await expect(bpm(page)).toHaveValue("100");
});

test("クリックすると全選択になり、そのまま打てば置き換わる", async ({ page }) => {
  await bpm(page).click();
  await page.keyboard.type("96");
  await page.keyboard.press("Enter");
  await expect(bpm(page)).toHaveValue("96");
});

test("数字を打っている途中のドラッグでは値が動かず、打ちかけも確定されない", async ({ page }) => {
  await load(page, [makeTone("tempo-draft.wav", 440, 1)]);
  await bpm(page).click();
  await page.keyboard.type("200");
  const box = await bpm(page).boundingBox();
  if (!box) throw new Error("bpm not visible");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 9, { steps: 3 });
  /* 打ちかけの 200 のまま。 */
  await expect(bpm(page)).toHaveValue("200");
  await page.mouse.up();
  await page.keyboard.press("Escape");
  await expect(bpm(page)).toHaveValue("120");
});

test("小数のテンポ: 打てて、↑↓ は隣の整数へ、動かして戻したドラッグでは変わらない", async ({ page }) => {
  await typeBpm(page, "92.5");
  await expect(bpm(page)).toHaveValue("92.5");
  expect(await bpm(page).evaluate((el: HTMLInputElement) => el.validity.valid)).toBe(true);

  const box = await bpm(page).boundingBox();
  if (!box) throw new Error("bpm not visible");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 6, { steps: 3 });
  /* ドラッグは整数刻み: 92.5 を丸めた 93 から +2。 */
  await expect(bpm(page)).toHaveValue("95");
  await page.mouse.move(x, y, { steps: 3 });
  await page.mouse.up();
  await expect(bpm(page)).toHaveValue("92.5");

  await bpm(page).focus();
  await page.keyboard.press("ArrowUp");
  await expect(bpm(page)).toHaveValue("93");
  await typeBpm(page, "92.5");
  await bpm(page).focus();
  await page.keyboard.press("ArrowDown");
  await expect(bpm(page)).toHaveValue("92");

  /* 桁の多い小数も欄からはみ出さない。 */
  await typeBpm(page, "133.33");
  await expect(bpm(page)).toHaveValue("133.33");
  const fits = await bpm(page).evaluate((el: HTMLInputElement) => el.scrollWidth <= el.clientWidth);
  expect(fits).toBe(true);
});

test("範囲外は 40〜240 に丸め、空欄や数でない入力は今の値に戻す", async ({ page }) => {
  await typeBpm(page, "5");
  await expect(bpm(page)).toHaveValue("40");
  await typeBpm(page, "990");
  await expect(bpm(page)).toHaveValue("240");

  await bpm(page).click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Enter");
  await expect(bpm(page)).toHaveValue("240");
});

test("↑↓ で ±1、Shift で ±10", async ({ page }) => {
  await bpm(page).focus();
  await page.keyboard.press("ArrowUp");
  await expect(bpm(page)).toHaveValue("121");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(bpm(page)).toHaveValue("119");
  await page.keyboard.press("Shift+ArrowUp");
  await expect(bpm(page)).toHaveValue("129");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(bpm(page)).toHaveValue("119");
});

test("上下ドラッグで増減し、離すまで確定しない", async ({ page }) => {
  await load(page, [makeTone("tempo-drag.wav", 440, 1)]);
  await waitSavedBpm(page, 120);
  const box = await bpm(page).boundingBox();
  if (!box) throw new Error("bpm not visible");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;

  /* 上へ 30px（3px で 1 BPM）＝ +10。 */
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 15, { steps: 3 });
  await page.mouse.move(x, y - 30, { steps: 3 });
  await expect(bpm(page)).toHaveValue("130");
  /* ドラッグ中に別の理由で描き直しが入っても、表示は確定前の値に戻らない。 */
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  await expect(bpm(page)).toHaveValue("130");
  /* 離す前は Engine に渡っていない＝保存もされない。自動保存は編集が止まってから
     1.2 秒後に書くので、それより長く待ってから見る。 */
  await page.waitForTimeout(1800);
  expect((await savedProject(page))?.bpm).toBe(120);
  await page.mouse.up();
  await expect(bpm(page)).toHaveValue("130");
  await waitSavedBpm(page, 130);
  /* ドラッグのあとに欄へ入ったままにならない（Space が再生のまま）。 */
  await expect(bpm(page)).not.toBeFocused();

  /* 下へ大きく引いても 40 で止まる。 */
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 200, { steps: 4 });
  await page.mouse.move(x, y + 400, { steps: 4 });
  await page.mouse.up();
  await expect(bpm(page)).toHaveValue("40");
});

test("テンポはリロード後も残り、新規プロジェクトで 120 に戻る", async ({ page }) => {
  await load(page, [makeTone("tempo-keep.wav", 440, 1)]);
  await typeBpm(page, "96");
  /* 「プロジェクトを保存（この端末）」は押していない。テンポの変更だけで自動保存が走る。 */
  await waitSavedBpm(page, 96);

  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });
  await expect(bpm(page)).toHaveValue("96");

  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await expect(bpm(page)).toHaveValue("120");
});

test("プロジェクトファイル（.prism）に書き出して読み込んでもテンポが戻る", async ({ page }) => {
  await load(page, [makeTone("tempo-file.wav", 440, 1)]);
  await typeBpm(page, "96");

  const download = page.waitForEvent("download");
  await menu(page, "プロジェクト", "ファイルに書き出す（.prism）");
  const tmp = await (await download).path();
  if (!tmp) throw new Error("download path unavailable");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを書き出しました");
  const prism = putCopy("tempo.prism", tmp);

  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await expect(bpm(page)).toHaveValue("120");

  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(bpm(page)).toHaveValue("96");
});

/* ── #215: テンポを変えると、クリップの開始位置とループ範囲は拍に付いて動く ───── */

/** 既定のズーム（px/秒）。 */
const PPS = 70;

/** 自動保存されたプロジェクトから n 本目のトラックの開始位置を読む。 */
const offset = (page: Page, nth: number) => async () => (await savedProject(page))?.tracks[nth]?.offset ?? null;
const savedLoop = (page: Page) => async () => (await savedProject(page))?.loop ?? null;

/** n 本目のクリップの真ん中を掴んで dx px 動かす。 */
async function moveClip(page: Page, nth: number, dx: number) {
  const b = await page.getByTestId("clip").nth(nth).boundingBox();
  if (!b) throw new Error("clip not found");
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 6 });
  await page.mouse.up();
}

/** ルーラーを fromSec から toSec までドラッグしてループ範囲にする。 */
async function dragLoop(page: Page, fromSec: number, toSec: number) {
  const r = await page.getByTestId("ruler").boundingBox();
  if (!r) throw new Error("ruler not found");
  const y = r.y + r.height / 2;
  await page.mouse.move(r.x + fromSec * PPS, y);
  await page.mouse.down();
  await page.mouse.move(r.x + toSec * PPS, y, { steps: 8 });
  await page.mouse.up();
}

/** WAV の長さ（秒）。 */
function wavSeconds(wav: Buffer): number {
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  return (wav.byteLength - 44) / 2 / v.getUint16(22, true) / v.getUint32(24, true);
}

async function exportWavFile(page: Page): Promise<string> {
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 30_000 });
  const p = await (await download).path();
  if (!p) throw new Error("download path unavailable");
  return p;
}

test("0 秒のクリップはテンポを変えても動かず、書き出した WAV も変わらない", async ({ page }) => {
  await load(page, [makeTone("tempo-still.wav", 440, 2)]);
  const clip = page.getByTestId("clip").first();
  const before = await clip.boundingBox();
  const wavBefore = await exportWav(page);

  await typeBpm(page, "60");
  await expect(bpm(page)).toHaveValue("60");
  await waitSavedBpm(page, 60);
  expect(await offset(page, 0)()).toBe(0);
  /* 音声は伸びない。長さも中身もそのまま。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");
  expect(await clip.boundingBox()).toEqual(before);
  const wavAfter = await exportWav(page);
  expect(wavAfter.equals(wavBefore)).toBe(true);
});

test("小節の頭に置いたクリップは、テンポを変えても同じ小節の頭にあり、音の長さと高さは変わらない（#215）", async ({ page }) => {
  await load(page, [makeTone("tempo-bar3.wav", 440, 1)]);
  const clip = page.getByTestId("clip").first();
  /* 280px = 4.0 秒 = 120BPM の 3 小節目の頭。 */
  await moveClip(page, 0, 4 * PPS);
  await expect.poll(offset(page, 0), { timeout: 15_000 }).toBe(4);
  expect(formatBars(4, meterOf(120))).toBe("3.1.1");
  const at120 = await clip.boundingBox();
  if (!at120) throw new Error("clip not found");
  const wav120 = await exportWav(page);

  /* 120 → 100: 4.0 秒 → 4.8 秒。100BPM の 3 小節目の頭。 */
  await typeBpm(page, "100");
  await expect.poll(offset(page, 0), { timeout: 15_000 }).toBeCloseTo(4.8, 9);
  expect(formatBars((await offset(page, 0)()) ?? 0, meterOf(100))).toBe("3.1.1");
  const at100 = await clip.boundingBox();
  if (!at100) throw new Error("clip not found");
  /* 画面のクリップも 0.8 秒ぶん右へ。幅（＝音の長さ）は変わらない。 */
  expect(at100.x - at120.x).toBeCloseTo(0.8 * PPS, 0);
  expect(at100.width).toBeCloseTo(at120.width, 1);
  await expect(page.locator(".clock i")).toHaveText("/ 00:05.80");

  /* 書き出した音: 4.8 秒から 1 秒間、440Hz のまま（速さも高さも変わっていない）。 */
  const file = await exportWavFile(page);
  /* 全長は 5.8 秒（書き出しは末尾に少しだけ余白を足す）。音は 5.8 秒で終わっている。 */
  const seconds = wavSeconds(readFileSync(file));
  expect(seconds).toBeGreaterThan(5.79);
  expect(seconds).toBeLessThan(6);
  expect(wavWindowPeak(file, 5.82, seconds)).toBeLessThan(50);
  expect(wavWindowPeak(file, 0, 4.75)).toBeLessThan(50);
  expect(wavWindowPeak(file, 4.85, 5.75)).toBeGreaterThan(3000);
  expect(Math.abs(wavWindowHz(file, 4.85, 5.75) - 440)).toBeLessThan(3);

  /* 往復: 元のテンポへ戻すと、位置は元の値にちょうど戻る（WAV もバイト単位で同じ）。 */
  await typeBpm(page, "120");
  await expect.poll(offset(page, 0), { timeout: 15_000 }).toBe(4);
  expect((await clip.boundingBox())?.x).toBeCloseTo(at120.x, 1);
  expect((await exportWav(page)).equals(wav120)).toBe(true);
});

test("↑↓ で何度テンポを動かしても、元のテンポへ戻せばクリップは元の位置にちょうど戻る（#215）", async ({ page }) => {
  await load(page, [makeTone("tempo-nudge.wav", 440, 1)]);
  /* 拍に乗らない位置（Shift でスナップを切って 1.3 秒）。 */
  await page.keyboard.down("Shift");
  await moveClip(page, 0, 91);
  await page.keyboard.up("Shift");
  await expect.poll(offset(page, 0), { timeout: 15_000 }).toBeCloseTo(1.3, 2);
  const start = await offset(page, 0)();

  await bpm(page).focus();
  /* 1 回ずつ順に押す。 */
  // oxlint-disable-next-line no-await-in-loop
  for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowUp");
  await expect(bpm(page)).toHaveValue("132");
  await expect.poll(offset(page, 0), { timeout: 15_000 }).toBeCloseTo(((start ?? 0) * 120) / 132, 9);
  // oxlint-disable-next-line no-await-in-loop
  for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowDown");
  await expect(bpm(page)).toHaveValue("120");
  await waitSavedBpm(page, 120);
  await expect.poll(offset(page, 0), { timeout: 15_000 }).toBe(start);
});

test("ループ範囲もテンポに付いて動き、全長の外に出たぶんは今までどおり切り詰める（#215）", async ({ page }) => {
  await load(page, [makeTone("tempo-loop.wav", 440, 8)]);
  /* 2〜4 秒（120BPM の 2 小節目）。拍の格子に吸着するので、ちょうどの値になる。 */
  await dragLoop(page, 2, 4);
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 2, end: 4 });
  const band = page.getByTestId("loop-band");
  const wide = (await band.boundingBox())?.width ?? 0;

  /* 速くすると手前へ詰まる。両端が同じ比で動く。 */
  await typeBpm(page, "240");
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 1, end: 2 });
  expect((await band.boundingBox())?.width).toBeCloseTo(wide / 2, 0);
  /* 戻せば元の区間。 */
  await typeBpm(page, "120");
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 2, end: 4 });
  /* 遅くすると後ろへ。4〜8 秒は 8 秒の音声にちょうど収まる。 */
  await typeBpm(page, "60");
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 4, end: 8 });
  await typeBpm(page, "120");
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 2, end: 4 });

  /* 音声は伸びないので、40BPM では 6〜12 秒が全長（8 秒）の外にはみ出す。
     はみ出したぶんは今までどおり切り詰める（到達しない終端を待ち続けない）。 */
  await typeBpm(page, "40");
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 6, end: 8 });
  /* 切り詰めたのはこのテンポでの見え方だけ。戻せば元の区間が戻る。 */
  await typeBpm(page, "120");
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 2, end: 4 });
});

/* レビュー指摘: 曲の終わりで切り詰められた区間を、切り詰めた値のまま次の変更で動かすと、
   ↓↑ のたびに縮み、収まらずに消えた区間は戻らなかった。 */
test("曲の終わりにあるループ範囲は、テンポを動かして戻しても縮まず、消えても戻る（#215）", async ({ page }) => {
  await load(page, [makeTone("tempo-loop-end.wav", 440, 8)]);
  /* 6〜8 秒（4 小節目）。8 秒は曲の終わり。 */
  await dragLoop(page, 6, 8);
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 6, end: 8 });

  /* 119 では 6.05〜8.07 秒。8 秒で切り詰められるが、戻せば 6〜8 秒ちょうど。何度でも。 */
  await bpm(page).focus();
  for (let i = 0; i < 3; i++) {
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press("ArrowDown");
    // oxlint-disable-next-line no-await-in-loop
    await expect.poll(async () => (await savedLoop(page)())?.start, { timeout: 15_000 }).toBeCloseTo((6 * 120) / 119, 9);
    // oxlint-disable-next-line no-await-in-loop
    expect((await savedLoop(page)())?.end).toBe(8);
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press("ArrowUp");
    // oxlint-disable-next-line no-await-in-loop
    await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 6, end: 8 });
  }
  /* 切り詰められたまま、さらにテンポを動かしても同じ（119 → 118 → 120）。 */
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(bpm(page)).toHaveValue("118");
  await expect.poll(async () => (await savedLoop(page)())?.start, { timeout: 15_000 }).toBeCloseTo((6 * 120) / 118, 9);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 6, end: 8 });
  await page.keyboard.press("Escape");

  /* 80 では 9〜12 秒で、曲（8 秒）に収まらず区間は消える。戻せば元の区間が戻る。 */
  await typeBpm(page, "80");
  await waitSavedBpm(page, 80);
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toBeNull();
  await expect(page.getByTestId("loop-band")).toBeHidden();
  await typeBpm(page, "120");
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 6, end: 8 });
  await expect(page.getByTestId("loop-band")).toBeVisible();

  /* 消えている間に区間を引き直したら、そちらが正。前の区間は戻さない。 */
  await typeBpm(page, "80");
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toBeNull();
  await dragLoop(page, 1.5, 3);
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 1.5, end: 3 });
  await typeBpm(page, "120");
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 1, end: 2 });
});

/* レビュー指摘（ブロッカー）: 区間をループ再生している最中にテンポを下げ、区間が曲の
   終わりより先へ出ると、切り詰める前に鳴らし直して「折り返し → 鳴らし直し」が止まらず、
   スタックがあふれていた（テンポだけ変わり、区間は切り詰められず、保存もされない）。 */
for (const withDrums of [false, true]) {
  test(`曲の終わりの区間をループ再生中にテンポを下げても固まらず、戻せば区間も戻る${withDrums ? "（ドラムあり）" : ""}（#215）`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await load(page, [makeTone("tempo-loop-play.wav", 440, 8)]);
    if (withDrums) {
      await menu(page, "追加", "ドラムを追加");
      await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
    }
    /* 6〜8 秒（曲の最後の小節）をループにして、その中から再生する。 */
    await dragLoop(page, 6, 8);
    await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 6, end: 8 });
    const ruler = await page.getByTestId("ruler").boundingBox();
    if (!ruler) throw new Error("ruler not found");
    await page.mouse.click(ruler.x + 6.2 * PPS, ruler.y + ruler.height / 2);
    await page.keyboard.press("Space");
    await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
    await page.waitForTimeout(300);

    /* 120 → 80: 区間は 9〜12 秒で、曲（8 秒）の外。区間は消え、全体のループになる。 */
    await typeBpm(page, "80");
    await expect(bpm(page)).toHaveValue("80");
    await waitSavedBpm(page, 80);
    await expect.poll(savedLoop(page), { timeout: 15_000 }).toBeNull();
    await expect(page.getByTestId("loop-band")).toBeHidden();
    /* 再生は続いていて、位置は曲の中を進んでいる。 */
    await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
    const read = async () => {
      const [m, sec] = ((await page.getByTestId("clock-pos").textContent()) ?? "00:00.00").split(":");
      return Number(m) * 60 + Number(sec);
    };
    const a = await read();
    await expect.poll(async () => (await read()) !== a, { timeout: 5_000 }).toBe(true);
    expect(await read()).toBeLessThanOrEqual(8);
    expect(errors).toEqual([]);

    /* 戻せば、区間は 6〜8 秒に戻る。 */
    await typeBpm(page, "120");
    await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 6, end: 8 });
    await expect(page.getByTestId("loop-band")).toBeVisible();
    await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
    await page.waitForTimeout(500);
    expect(errors).toEqual([]);
  });
}

test("動いた位置は、リロードしてもプロジェクトファイル（.prism）で往復しても残る（#215）", async ({ page }) => {
  await load(page, [makeTone("tempo-keep-pos.wav", 440, 1), makeTone("tempo-keep-long.wav", 330, 8)]);
  await moveClip(page, 0, 4 * PPS);
  await expect.poll(offset(page, 0), { timeout: 15_000 }).toBe(4);
  await dragLoop(page, 2, 4);
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 2, end: 4 });

  await typeBpm(page, "100");
  await waitSavedBpm(page, 100);
  await expect.poll(offset(page, 0), { timeout: 15_000 }).toBeCloseTo(4.8, 9);
  const x = (await page.getByTestId("clip").first().boundingBox())?.x ?? 0;

  const expectKept = async () => {
    await expect(bpm(page)).toHaveValue("100");
    await expect.poll(offset(page, 0), { timeout: 15_000 }).toBeCloseTo(4.8, 9);
    expect(await offset(page, 1)()).toBe(0);
    const loop = await savedLoop(page)();
    expect(loop?.start).toBeCloseTo(2.4, 9);
    expect(loop?.end).toBeCloseTo(4.8, 9);
    expect((await page.getByTestId("clip").first().boundingBox())?.x).toBeCloseTo(x, 1);
  };

  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 15_000 });
  await expectKept();

  const download = page.waitForEvent("download");
  await menu(page, "プロジェクト", "ファイルに書き出す（.prism）");
  const tmp = await (await download).path();
  if (!tmp) throw new Error("download path unavailable");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを書き出しました");
  const prism = putCopy("tempo-pos.prism", tmp);

  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  await expectKept();
});

test("3 小節目に置いたドラムは、テンポを変えても 3 小節目から、新しいテンポで鳴る（#215）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await page.getByTestId("drum-preset-empty").click();
  /* 各小節の 3 拍目にキック（2 小節で 2 発）。120BPM ならクリップの頭から 1.0 秒と 3.0 秒。 */
  await page.getByTestId("drum-kick-8").click();
  await expect(page.getByTestId("log")).toContainText("2発", { timeout: 10_000 });
  await moveClip(page, 0, 4 * PPS);
  await expect.poll(offset(page, 0), { timeout: 15_000 }).toBe(4);
  /* 区間は 3 小節目の 3〜4 拍目（5〜6 秒）。 */
  await dragLoop(page, 5, 6);
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 5, end: 6 });

  /* 120 → 60。ドラムは作り直されて長さが倍（4 → 8 秒）、頭は 3 小節目（8 秒）のまま。 */
  await typeBpm(page, "60");
  await expect(page.getByTestId("log")).toContainText("60BPM / 2小節", { timeout: 15_000 });
  await expect.poll(offset(page, 0), { timeout: 15_000 }).toBe(8);
  await expect(page.locator(".clock i")).toHaveText("/ 00:16.00");
  /* ループ区間は、作り直しが載る前の全長（8 秒）で切り詰められずに 10〜12 秒へ動く。 */
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 10, end: 12 });

  /* キックは 3・4 小節目の 3 拍目＝8 + 2 = 10 秒と 14 秒。120BPM のときの位置（5 秒・7 秒）にも、
     位置だけ動いて古いテンポのまま鳴った場合の位置（9 秒・11 秒）にも居ない。 */
  const file = await exportWavFile(page);
  const hit = wavWindowPeak(file, 10, 10.1);
  expect(hit).toBeGreaterThan(3000);
  expect(wavWindowPeak(file, 14, 14.1)).toBeGreaterThan(3000);
  expect(wavWindowPeak(file, 0, 9.9)).toBeLessThan(hit / 10);
  expect(wavWindowPeak(file, 10.6, 13.9)).toBeLessThan(hit / 10);

  /* 戻すと、位置も区間も元どおり。 */
  await typeBpm(page, "120");
  await expect(page.getByTestId("log")).toContainText("120BPM / 2小節", { timeout: 15_000 });
  await expect.poll(offset(page, 0), { timeout: 15_000 }).toBe(4);
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 5, end: 6 });
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00");
});

/* #214 からの申し送り: ループ区間を全長で切り詰めるのが、ドラムの作り直しが載る前
   （＝古い長さ）で行われると、遅くした区間が切られたまま戻らなくなる。 */
test("ドラムの上のループ区間は、作り直しが載る前でも切り詰められず、往復で元に戻る（#215）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect.poll(async () => (await savedProject(page))?.tracks[0]?.trimEnd, { timeout: 15_000 }).toBeCloseTo(4, 2);
  /* 1〜4 秒（4 秒はクリップの終わり）。 */
  await dragLoop(page, 1, 4);
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 1, end: 4 });

  /* 作り直しを遅らせる。その間、ドラムの音はまだ 4 秒ぶんしか無い。 */
  await stallRenders(page, 2500);
  await typeBpm(page, "60");
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 2, end: 8 });
  await expect(page.getByTestId("log")).toContainText("60BPM / 2小節", { timeout: 15_000 });
  await stallRenders(page, 0);
  /* 載った後も同じ。 */
  await page.waitForTimeout(1500);
  expect(await savedLoop(page)()).toEqual({ start: 2, end: 8 });

  /* 速くして戻しても、元の区間に戻る（1〜2 秒に切られたままにならない）。 */
  await typeBpm(page, "240");
  await expect(page.getByTestId("log")).toContainText("240BPM / 2小節", { timeout: 15_000 });
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 0.5, end: 2 });
  await typeBpm(page, "120");
  await expect(page.getByTestId("log")).toContainText("120BPM / 2小節", { timeout: 15_000 });
  await expect.poll(savedLoop(page), { timeout: 15_000 }).toEqual({ start: 1, end: 4 });
  await page.waitForTimeout(1500);
  expect(await savedLoop(page)()).toEqual({ start: 1, end: 4 });
});

test("止めた位置も拍に付いて動き、再生中にテンポを変えると同じ拍から鳴らし直す（#215）", async ({ page }) => {
  /* スピーカー側（オフラインでない AudioContext）で鳴らし始めた音を全部控える。 */
  await page.addInitScript(() => {
    const starts: { when: number; offset: number }[] = [];
    Object.assign(window, { liveStarts: starts });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.context instanceof AudioContext && this.buffer) starts.push({ when: args[0] ?? 0, offset: args[1] ?? 0 });
      return start.apply(this, args);
    };
  });
  await page.reload();
  const liveStarts = () =>
    page.evaluate(() => (window as Window & { liveStarts?: { when: number; offset: number }[] }).liveStarts ?? []);

  await load(page, [makeTone("tempo-play.wav", 440, 8)]);
  /* クリップは 2 秒（2 小節目の頭）から。 */
  await moveClip(page, 0, 2 * PPS);
  await expect.poll(offset(page, 0), { timeout: 15_000 }).toBe(2);

  /* 止めたまま: 3 秒（2 小節目の 3 拍目）に置いた再生位置は、240BPM では 1.5 秒。 */
  const ruler = await page.getByTestId("ruler").boundingBox();
  if (!ruler) throw new Error("ruler not found");
  await page.mouse.click(ruler.x + 3 * PPS, ruler.y + ruler.height / 2);
  await expect(page.getByTestId("clock-pos")).toHaveText("00:03.00");
  await typeBpm(page, "240");
  await expect(page.getByTestId("clock-pos")).toHaveText("00:01.50");
  await typeBpm(page, "120");
  await expect(page.getByTestId("clock-pos")).toHaveText("00:03.00");

  /* 再生中: 3 秒から鳴らす。クリップの中では 1 秒の所から。 */
  await page.keyboard.press("Space");
  await expect.poll(async () => (await liveStarts()).length).toBe(1);
  const first = (await liveStarts())[0];
  expect(first.offset).toBeCloseTo(1, 3);
  await page.waitForTimeout(1500);

  await typeBpm(page, "240");
  /* 組み直しは 1 回。 */
  await expect.poll(async () => (await liveStarts()).length).toBe(2);
  await page.waitForTimeout(500);
  const starts = await liveStarts();
  expect(starts).toHaveLength(2);
  const second = starts[1];
  /* 変えた瞬間の位置 p（120BPM の秒）は、鳴らし始めた時刻の差から分かる（組み直しは
     60ms 先に予約する）。240BPM では p / 2 秒で、クリップは 1 秒から＝中では p / 2 - 1 秒。 */
  const p = 3 + (second.when - 0.06 - first.when);
  expect(p).toBeGreaterThan(4);
  expect(second.offset).toBeCloseTo(p / 2 - 1, 1);
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
});

test("録音中はテンポの欄も TAP も押せず、T で叩いても見込みが出ない（#215）", async ({ page }) => {
  await load(page, [makeTone("tempo-rec.wav", 440, 8)]);
  const tap = page.getByTestId("tap");
  await expect(bpm(page)).toBeEnabled();
  await expect(tap).toBeEnabled();
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");

  await expect(bpm(page)).toBeDisabled();
  await expect(tap).toBeDisabled();
  await expect(bpm(page)).toHaveAttribute("title", /録音中はテンポを変えられません/);
  await expect(tap).toHaveAttribute("title", /録音中はテンポを変えられません/);
  /* T キーで叩いても、見込みは出ない（出ると、確定の時点で黙って元の値へ戻る）。 */
  for (let i = 0; i < 5; i++) {
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press("t");
    // oxlint-disable-next-line no-await-in-loop
    await page.waitForTimeout(300);
  }
  await expect(bpm(page)).toHaveValue("120");
  await expect(bpm(page)).not.toHaveAttribute("data-tapping", "");

  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 15_000 });
  /* テイクが載れば、また変えられる。録音中に叩いた分が後から確定することもない。 */
  await expect(bpm(page)).toBeEnabled();
  await expect(tap).toBeEnabled();
  await page.waitForTimeout(2300);
  await expect(bpm(page)).toHaveValue("120");
  await typeBpm(page, "90");
  await expect(bpm(page)).toHaveValue("90");
});

test("欄に入っている間の Space / Backspace は欄のもので、出れば再生に戻る", async ({ page }) => {
  await load(page, [makeTone("tempo-keys.wav", 440, 4)]);
  await page.getByTestId("clip").first().click();
  await bpm(page).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Space");
  /* トラックは消えず、再生も始まらない。 */
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(bpm(page)).toHaveValue("40");
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
});

/* タッチでも上下ドラッグが効く（touch-action を切っていないと、ブラウザが縦スクロールと
   して取って pointercancel で終わる）。実際のタッチを CDP で送って確かめる。 */
test.describe("タッチ", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("タッチの上下ドラッグでテンポが変わる", async ({ page }) => {
    await bpm(page).scrollIntoViewIfNeeded();
    const box = await bpm(page).boundingBox();
    if (!box) throw new Error("bpm not visible");
    const x = Math.round(box.x + box.width / 2);
    const y = Math.round(box.y + box.height / 2);
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: string, yy?: number) =>
      cdp.send("Input.dispatchTouchEvent", {
        type: type as "touchStart",
        touchPoints: yy === undefined ? [] : [{ x, y: yy }],
      });
    await touch("touchStart", y);
    for (let i = 1; i <= 10; i++) {
      /* 指の動きを順に送る。 */
      // oxlint-disable-next-line no-await-in-loop
      await touch("touchMove", y - i * 3);
    }
    await expect(bpm(page)).toHaveValue("130");
    await touch("touchEnd");
    await expect(bpm(page)).toHaveValue("130");
  });
});
