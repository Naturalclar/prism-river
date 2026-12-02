import { readFileSync } from "node:fs";
import { expect, load, makeTone, menu, savedProject, test, type Page } from "./helpers";
import { putCopy } from "./fixture";

/**
 * #210: プロジェクト全体のテンポ（BPM）。Deck の LCD で表示・変更でき、保存と
 * プロジェクトファイルで往復する。読み込んだ音声は、テンポを変えても動かない
 * （ドラム / 打ち込みがテンポに付いてくるのは #214 で、`drums.spec.ts` / `pianoroll.spec.ts`）。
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

test("テンポを変えても、クリップの位置と書き出した WAV は変わらない", async ({ page }) => {
  await load(page, [makeTone("tempo-still.wav", 440, 2)]);
  const clip = page.getByTestId("clip").first();
  const before = await clip.boundingBox();
  const wavBefore = await exportWav(page);

  await typeBpm(page, "60");
  await expect(bpm(page)).toHaveValue("60");
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");
  expect(await clip.boundingBox()).toEqual(before);
  const wavAfter = await exportWav(page);
  expect(wavAfter.equals(wavBefore)).toBe(true);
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
