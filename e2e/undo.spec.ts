import {
  expect,
  load,
  makeTone,
  menu,
  menuItem,
  closeMenu,
  openMenu,
  savedProject,
  setRange,
  setTempo,
  setTimeSig,
  stallRenders,
  test,
  type Page,
} from "./helpers";

/**
 * #251: Undo / Redo を編集全般に効かせる。Ctrl+Z で直前の編集を戻し、
 * Shift+Ctrl+Z（と Ctrl+Y）でやり直す。スライダーやドラッグは離したときに 1 件。
 */

const undo = (page: Page) => page.keyboard.press("Control+z");
const redo = (page: Page) => page.keyboard.press("Control+Shift+z");
const heads = (page: Page) => page.getByTestId("track-head");
const log = (page: Page) => page.getByTestId("log");

/** 保存されたトラックの値（自動保存を待って読む）。 */
const saved = async (page: Page, i = 0) => (await savedProject(page))?.tracks[i];

/** スライダーのつまみを、今の位置から `dx` ピクセルぶん、実際のポインタで引く。 */
async function dragSlider(page: Page, label: string, dx: number) {
  const el = page.getByLabel(label);
  const box = await el.boundingBox();
  if (!box) throw new Error(`${label} not found`);
  const { value, min, max } = await el.evaluate((e) => {
    const i = e as HTMLInputElement;
    return { value: i.valueAsNumber, min: Number(i.min), max: Number(i.max) };
  });
  const x = box.x + ((value - min) / (max - min)) * box.width;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 8 });
  await page.mouse.up();
}

test("音量を動かして Ctrl+Z で元の値に戻り、Shift+Ctrl+Z でもう一度動かした値になる", async ({ page }) => {
  await load(page, [makeTone("volA.wav", 440)]);
  const vol = page.getByLabel("volA の音量");
  const before = await vol.inputValue();
  await setRange(page, '[aria-label="volA の音量"]', 0.5);
  await expect(vol).toHaveValue("0.5");

  /* メニューには、次に戻るものの名前が出る。やり直すものはまだ無い。 */
  await expect(await menuItem(page, "プロジェクト", "元に戻す: 音量（volA）")).toBeEnabled();
  await expect(page.getByTestId("redo")).toBeDisabled();
  await closeMenu(page);

  await undo(page);
  await expect(vol).toHaveValue(before);
  await expect(log(page)).toContainText("元に戻しました: 音量（volA）");
  await redo(page);
  await expect(vol).toHaveValue("0.5");
  await expect(log(page)).toContainText("やり直しました: 音量（volA）");

  /* Ctrl+Y でもやり直せる。メニューからも同じ 1 件が戻る / やり直せる。 */
  await undo(page);
  await expect(vol).toHaveValue(before);
  await page.keyboard.press("Control+y");
  await expect(vol).toHaveValue("0.5");
  await menu(page, "プロジェクト", "元に戻す: 音量（volA）");
  await expect(vol).toHaveValue(before);
  await menu(page, "プロジェクト", "やり直す: 音量（volA）");
  await expect(vol).toHaveValue("0.5");

  /* 戻した値は自動保存にも乗る。 */
  await undo(page);
  /* スライダーの値はつまみの位置（#241）なので、保存の倍率は既定の 0.85 で見る。 */
  await expect.poll(async () => (await saved(page))?.vol).toBe(0.85);

  /* 戻すものが無くなったら、押しても何も起きない。 */
  await undo(page);
  await expect(vol).toHaveValue(before);
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("undo")).toBeDisabled();
  await expect(page.getByTestId("undo")).toHaveText("元に戻す");
});

test("スライダーを 1 回ドラッグすると、途中の値が何個あっても Undo 1 回で開始時の値に戻る", async ({ page }) => {
  await load(page, [makeTone("dragA.wav", 440)]);
  const vol = page.getByLabel("dragA の音量");
  const start = await vol.inputValue();

  /* 途中の値がいくつも通ったことを確かめるため、音量が書かれた回数を数える。 */
  await vol.evaluate((el) => {
    let n = 0;
    el.addEventListener("input", () => (document.documentElement.dataset.inputs = String(++n)));
  });
  await dragSlider(page, "dragA の音量", -40);
  const first = await vol.inputValue();
  expect(Number(first)).toBeLessThan(Number(start));
  expect(Number(await page.locator("html").getAttribute("data-inputs"))).toBeGreaterThan(2);

  /* もう 1 回ドラッグすると、別の 1 件になる。 */
  await dragSlider(page, "dragA の音量", -20);
  const second = await vol.inputValue();
  expect(Number(second)).toBeLessThan(Number(first));

  await undo(page);
  await expect(vol).toHaveValue(first);
  await undo(page);
  await expect(vol).toHaveValue(start);
  await redo(page);
  await expect(vol).toHaveValue(first);
  await redo(page);
  await expect(vol).toHaveValue(second);

  /* キーボードで動かしたときは、押して離すまでが 1 件（押すたびに 1 件）。キーは dB で
     刻む（#241。→ で次の整数の dB へ +1dB）ので、値は dB の欄で見る。 */
  const db = page.getByLabel("dragA のフェーダー（dB）");
  const secondDb = await db.inputValue();
  await vol.focus();
  await page.keyboard.press("ArrowRight");
  const oneDb = await db.inputValue();
  await page.keyboard.press("ArrowRight");
  const twoDb = await db.inputValue();
  expect(new Set([secondDb, oneDb, twoDb]).size).toBe(3);
  await undo(page);
  await expect(db).toHaveValue(oneDb);
  await undo(page);
  await expect(db).toHaveValue(secondDb);
  await expect(vol).toHaveValue(second);
});

test("クリップを移動 → トリム → フェードの順に編集し、3 回 Undo すると順に戻る", async ({ page }) => {
  /* 拍の格子に吸着すると値が読みにくいので、Shift で吸着を切って動かす。 */
  await load(page, [makeTone("clipA.wav", 440, 4)]);
  const clip = page.getByTestId("clip");
  const box = async () => {
    const b = await clip.boundingBox();
    if (!b) throw new Error("clip not found");
    return b;
  };
  await page.keyboard.down("Shift");

  /* 移動: 70px（既定ズームで 1 秒）右へ。 */
  let b = await box();
  let y = b.y + b.height / 2;
  await page.mouse.move(b.x + b.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 70, y, { steps: 5 });
  await page.mouse.up();
  await expect(log(page)).toContainText("clipA の開始位置: 1.00s");

  /* トリム: 右端を 70px 左へ。 */
  b = await box();
  y = b.y + b.height / 2;
  await page.mouse.move(b.x + b.width - 4, y);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width - 4 - 70, y, { steps: 5 });
  await page.mouse.up();
  await expect(log(page)).toContainText("clipA をトリム: 実効 3.00s");
  await page.keyboard.up("Shift");

  /* フェードイン: 左上のハンドルを 35px 右へ（0.5 秒）。 */
  const h = await page.getByTestId("fade-l").boundingBox();
  if (!h) throw new Error("fade-l not found");
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 + 35, h.y + h.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(log(page)).toContainText("clipA のフェード: イン 0.50s");

  const shape = async () => {
    const t = await saved(page);
    return t ? [t.offset, t.trimEnd - t.trimStart, t.fadeIn].map((v) => Math.round(v * 100) / 100) : null;
  };
  await expect.poll(shape).toEqual([1, 3, 0.5]);

  await undo(page);
  await expect(log(page)).toContainText("元に戻しました: フェード（clipA）");
  await expect.poll(shape).toEqual([1, 3, 0]);
  await undo(page);
  await expect(log(page)).toContainText("元に戻しました: トリム（clipA）");
  await expect.poll(shape).toEqual([1, 4, 0]);
  await expect(page.locator(".clock i")).toHaveText("/ 00:05.00");
  await undo(page);
  await expect(log(page)).toContainText("元に戻しました: クリップの移動（clipA）");
  await expect.poll(shape).toEqual([0, 4, 0]);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  /* クリップの見た目も元の位置・幅に戻る。 */
  expect(Math.round((await box()).width)).toBe(280);

  /* 3 回やり直すと、編集した順に戻ってくる。 */
  await redo(page);
  await expect.poll(shape).toEqual([1, 4, 0]);
  await redo(page);
  await expect.poll(shape).toEqual([1, 3, 0]);
  await redo(page);
  await expect.poll(shape).toEqual([1, 3, 0.5]);
});

test("トラックを削除 → 別のトラックの音量を変更 → Undo 2 回で、削除したトラックが元の位置に戻る", async ({ page }) => {
  await load(page, [makeTone("delA.wav", 440), makeTone("delB.wav", 550), makeTone("delC.wav", 660)]);
  await page.getByRole("button", { name: "delB を削除", exact: true }).click();
  await expect(heads(page)).toHaveCount(2);
  const undoButton = page.getByRole("button", { name: "delB の削除を元に戻す" });
  await expect(undoButton).toBeVisible();

  await setRange(page, '[aria-label="delC の音量"]', 0.3);
  /* 次に戻るのは音量。ログの「元に戻す」（削除を戻すボタン）は引っ込む。 */
  await expect(undoButton).toHaveCount(0);

  await undo(page);
  await expect(page.getByLabel("delC の音量")).not.toHaveValue("0.3");
  await expect(heads(page)).toHaveCount(2);
  /* 次に戻るのが削除になったので、ボタンがまた出る。 */
  await expect(undoButton).toBeVisible();

  await undo(page);
  await expect(heads(page)).toHaveCount(3);
  await expect(heads(page).nth(0)).toContainText("delA");
  await expect(heads(page).nth(1)).toContainText("delB");
  await expect(heads(page).nth(2)).toContainText("delC");
  await expect(log(page)).toContainText("delB を元に戻しました");

  /* やり直すと、また消えて、音量も動かした値になる。 */
  await redo(page);
  await expect(heads(page)).toHaveCount(2);
  await expect(log(page)).toContainText("delB を削除しました");
  await redo(page);
  await expect(page.getByLabel("delC の音量")).toHaveValue("0.3");
  await undo(page);
  await undo(page);
  await expect(heads(page)).toHaveCount(3);
  await expect(heads(page).nth(1)).toContainText("delB");
});

test("再生中に Undo しても再生位置がずれない", async ({ page }) => {
  await load(page, [makeTone("liveA.wav", 440, 20)]);
  const sec = async () => {
    const [m, s] = ((await page.getByTestId("clock-pos").textContent()) ?? "").split(":");
    return Number(m) * 60 + Number(s);
  };
  await setRange(page, '[aria-label="liveA の音量"]', 0.4);
  await page.getByRole("button", { name: "liveA をミュート" }).click();

  await page.keyboard.press("Space");
  await expect.poll(sec).toBeGreaterThan(0.5);
  const t0 = Date.now();
  const at0 = await sec();
  await undo(page);
  await undo(page);
  await expect(page.getByLabel("liveA の音量")).not.toHaveValue("0.4");
  await redo(page);
  await page.waitForTimeout(600);
  const at1 = await sec();
  const wall = (Date.now() - t0) / 1000;
  /* 頭に戻っても止まってもいない: 進んだ分は、壁時計で経った分とほぼ同じ。 */
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  expect(at1 - at0).toBeGreaterThan(wall - 0.35);
  expect(at1 - at0).toBeLessThan(wall + 0.35);
});

/* レビュー指摘: 音量・ミュートは再生を組み直さない。組み直す編集（トラックの削除、
   ドラムがあるときのテンポ）を戻しても、止まらず、頭に戻らないこと。 */
test("再生中に、再生を組み直す編集（削除・テンポ）を Undo / Redo しても、止まらず頭に戻らない", async ({ page }) => {
  await load(page, [makeTone("spinA.wav", 440, 30), makeTone("spinB.wav", 550, 30)]);
  await menu(page, "追加", "ドラムを追加");
  await expect(heads(page)).toHaveCount(3);
  const sec = async () => {
    const [m, s] = ((await page.getByTestId("clock-pos").textContent()) ?? "").split(":");
    return Number(m) * 60 + Number(s);
  };

  await page.keyboard.press("Space");
  await expect.poll(sec).toBeGreaterThan(0.5);
  await page.getByRole("button", { name: "spinB を削除", exact: true }).click();
  await setTempo(page, 90);
  await page.getByTestId("bpm").blur();
  await expect(page.locator(".clock i")).toHaveText("/ 00:30.00");

  const t0 = Date.now();
  const at0 = await sec();
  const steps = [undo, undo, redo, redo, undo, undo];
  for (const step of steps) {
    // oxlint-disable-next-line no-await-in-loop
    await step(page);
    // oxlint-disable-next-line no-await-in-loop
    await page.waitForTimeout(150);
  }
  await expect(heads(page)).toHaveCount(3);
  await expect(page.getByTestId("bpm")).toHaveValue("120");
  await page.waitForTimeout(400);
  const at1 = await sec();
  const wall = (Date.now() - t0) / 1000;
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  /* 組み直しのたびに予約ぶん（約 60ms）遅れるのは編集一般と同じ。頭に戻る・止まるとは桁が違う。 */
  expect(at1).toBeGreaterThan(at0);
  expect(at1 - at0).toBeGreaterThan(wall - 1.2);
  expect(at1 - at0).toBeLessThan(wall + 0.35);
});

/* ── #215（テンポで位置が拍に付いて動く）/ #219（拍子）の上での Undo ─────────────── */

test("テンポの Undo / Redo で、拍に付いて動いたクリップの位置とループ範囲も戻る。拍子も戻せる", async ({ page }) => {
  await load(page, [makeTone("beatA.wav", 440, 2)]);
  /* クリップを 1 秒へ（Shift で吸着を切る）、ループを 2〜3 秒に引く。 */
  const b = await page.getByTestId("clip").boundingBox();
  if (!b) throw new Error("clip not found");
  await page.keyboard.down("Shift");
  await page.mouse.move(b.x + 40, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 40 + 70, b.y + b.height / 2, { steps: 4 });
  await page.mouse.up();
  const ruler = await page.getByTestId("ruler").boundingBox();
  if (!ruler) throw new Error("ruler not found");
  await page.mouse.move(ruler.x + 140, ruler.y + 8);
  await page.mouse.down();
  await page.mouse.move(ruler.x + 210, ruler.y + 8, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect.poll(async () => (await savedProject(page))?.loop).toEqual({ start: 2, end: 3 });

  /* 60BPM にすると、クリップは 2 秒へ動き、ループ（4〜6 秒）は全長 4 秒の外に出て消える。 */
  await setTempo(page, 60);
  await page.getByTestId("bpm").blur();
  await expect.poll(async () => (await saved(page))?.offset).toBe(2);
  await expect.poll(async () => (await savedProject(page))?.loop ?? null).toBeNull();

  await undo(page);
  await expect(page.getByTestId("bpm")).toHaveValue("120");
  await expect.poll(async () => (await saved(page))?.offset).toBe(1);
  await expect.poll(async () => (await savedProject(page))?.loop).toEqual({ start: 2, end: 3 });
  await redo(page);
  await expect(page.getByTestId("bpm")).toHaveValue("60");
  await expect.poll(async () => (await saved(page))?.offset).toBe(2);
  await undo(page);
  await expect.poll(async () => (await saved(page))?.offset).toBe(1);

  /* 拍子も履歴に載る。 */
  await setTimeSig(page, 3, 4);
  await expect.poll(async () => (await savedProject(page))?.timeSig).toEqual({ num: 3, den: 4 });
  await page.getByTestId("timesig").blur();
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("undo")).toHaveText("元に戻す: 拍子");
  await closeMenu(page);
  await undo(page);
  await expect(page.getByTestId("timesig")).toHaveText("4/4");
  await redo(page);
  await expect(page.getByTestId("timesig")).toHaveText("3/4");
  /* 拍子を積んだのでテンポのやり直しは消えた。拍子 → ループ範囲 → 移動の順に戻る。 */
  await undo(page);
  await undo(page);
  await expect.poll(async () => (await savedProject(page))?.loop ?? null).toBeNull();
  await undo(page);
  await expect.poll(async () => (await saved(page))?.offset).toBe(0);
});

/* ── レビュー（1 回目）: 控えた後に音が作り直されても、トリムが元の場所へ戻る ─────── */

/** 保存されたクリップの形（小数 2 桁）。 */
const savedShape = async (page: Page) => {
  const t = await saved(page);
  return t ? [t.offset, t.trimStart, t.trimEnd].map((v) => Math.round(v * 100) / 100) : null;
};

test("テンポを戻した直後（作り直しが載る前）にトリムを戻しても、クリップは元の長さに戻る", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  await page.getByRole("button", { name: "ドラム 1 の移調・テンポ" }).click();
  await page.getByTestId("stretch-tempo-0.5").click();
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00", { timeout: 20_000 });

  /* 右端を 0.5 秒トリム（8 → 7.5 秒）。 */
  const trimRight = async (px: number) => {
    const b = await page.getByTestId("clip").boundingBox();
    if (!b) throw new Error("clip not found");
    const y = b.y + b.height / 2;
    await page.keyboard.down("Shift");
    await page.mouse.move(b.x + b.width - 4, y);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width - 4 - px, y, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
  };
  await trimRight(35);
  await expect(page.locator(".clock i")).toHaveText("/ 00:07.50");
  await setTempo(page, 60);
  await page.getByTestId("bpm").blur();
  await expect(page.locator(".clock i")).toHaveText("/ 00:15.00", { timeout: 20_000 });

  /* 作り直しを遅らせ、テンポの Undo が「予約しただけ」の間にトリムも戻す。 */
  await stallRenders(page, 1200);
  await undo(page);
  await expect(page.getByTestId("bpm")).toHaveValue("120");
  await undo(page);
  await expect(log(page)).toContainText("元に戻しました: トリム（ドラム 1）");
  /* 作り直しが載ると、120BPM の 8 秒（トリムなし）。以前は 4 秒になっていた
     （全長の表示は、作り直しが載る前から載った後の長さで出る・#215）。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00", { timeout: 20_000 });
  await expect.poll(() => savedShape(page)).toEqual([0, 0, 8]);

  /* やり直しの向き: トリム → テンポを間を空けずにやり直しても、60BPM で 15 秒。 */
  await redo(page);
  await redo(page);
  await expect(page.getByTestId("bpm")).toHaveValue("60");
  await expect(page.locator(".clock i")).toHaveText("/ 00:15.00", { timeout: 20_000 });
  await expect.poll(() => savedShape(page)).toEqual([0, 0, 15]);

  /* テンポ → トリムの順に積んだもの: 60BPM で左端を 1 秒トリムして 2 つ戻し、
     テンポのやり直しが載る前にトリムもやり直す。 */
  await stallRenders(page, 0);
  const g = await page.getByTestId("grip-l").boundingBox();
  if (!g) throw new Error("grip-l not found");
  await page.keyboard.down("Shift");
  await page.mouse.move(g.x + 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + 2 + 70, g.y + g.height / 2, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  /* テンポの欄で文字を選んだ後の Shift+クリックは、ブラウザが選択範囲を伸ばそうとして
     欄へフォーカスを戻す。欄の中の Ctrl+Z はブラウザのものなので、外へ出しておく。 */
  await page.getByTestId("bpm").blur();
  await expect.poll(() => savedShape(page)).toEqual([1, 1, 15]);
  await undo(page);
  await undo(page);
  await expect(page.getByTestId("bpm")).toHaveValue("120");
  await expect.poll(() => savedShape(page), { timeout: 20_000 }).toEqual([0, 0, 7.5]);
  await stallRenders(page, 1200);
  await redo(page);
  await expect(page.getByTestId("bpm")).toHaveValue("60");
  await redo(page);
  await expect(log(page)).toContainText("やり直しました: トリム（ドラム 1）");
  await expect.poll(() => savedShape(page), { timeout: 20_000 }).toEqual([1, 1, 15]);
  await expect(page.locator(".clock i")).toHaveText("/ 00:15.00");
});

test("ストレッチの計算中にしたトリムを、計算が載った後で戻しても、トリム前の全長に戻る", async ({ page }) => {
  /* 30 秒の音に 0.5x を掛けると計算に約 2 秒かかる。その間に左端をトリムする。 */
  await load(page, [makeTone("lateA.wav", 440, 30)]);
  await page.getByRole("button", { name: "lateA の移調・テンポ", exact: true }).click();
  await page.getByTestId("stretch-tempo-0.5").click();
  await expect(log(page)).toContainText("を計算中");

  const g = await page.getByTestId("grip-l").boundingBox();
  if (!g) throw new Error("grip-l not found");
  await page.keyboard.down("Shift");
  await page.mouse.move(g.x + 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + 2 + 70, g.y + g.height / 2, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  /* ログは最後の 1 文だけ。トリムの文が出て、その後に完了の文に替わる＝計算中にトリムできた
     （計算が先に終わっていたら、完了の文はもう出ないのでここで落ちる）。 */
  await expect(log(page)).toContainText("lateA をトリム: 実効 29.00s");
  await expect(log(page)).toContainText(/（ストレッチ \d+ms）/, { timeout: 30_000 });
  /* 着地で、トリムは比率で伸びている（頭 1 → 2 秒、全長 60 秒）。開始位置は動かない。 */
  await expect.poll(() => savedShape(page)).toEqual([1, 2, 60]);

  await undo(page);
  await expect(log(page)).toContainText("元に戻しました: トリム（lateA）");
  /* 以前は 30 秒ぶん（今の音の半分）で切れていた。 */
  await expect.poll(() => savedShape(page)).toEqual([0, 0, 60]);
  await expect(page.locator(".clock i")).toHaveText("/ 01:00.00");
  await redo(page);
  await expect.poll(() => savedShape(page)).toEqual([1, 2, 60]);
});

/* ── レビュー（1 回目）: ドラッグ中の Undo、何も変えなかった 1 件 ───────────────── */

test("クリップを引いている途中の Ctrl+Z は無視され、離した後の Undo でドラッグの前の位置に戻る", async ({ page }) => {
  await load(page, [makeTone("holdA.wav", 440, 2)]);
  await setRange(page, '[aria-label="holdA の音量"]', 0.5);
  const b = await page.getByTestId("clip").boundingBox();
  if (!b) throw new Error("clip not found");
  const y = b.y + b.height / 2;
  await page.keyboard.down("Shift");
  await page.mouse.move(b.x + 40, y);
  await page.mouse.down();
  await page.mouse.move(b.x + 40 + 70, y, { steps: 4 });
  /* 引いたまま Undo / Redo。音量は戻らない。 */
  await page.keyboard.up("Shift");
  await undo(page);
  await redo(page);
  await expect(page.getByLabel("holdA の音量")).toHaveValue("0.5");
  await page.keyboard.down("Shift");
  await page.mouse.move(b.x + 40 + 140, y, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(log(page)).toContainText("holdA の開始位置: 2.00s");

  /* 1 回目で 0 秒へ（途中の 1 秒ではなく）、2 回目で音量。 */
  await undo(page);
  await expect.poll(async () => (await saved(page))?.offset).toBe(0);
  await expect(page.getByLabel("holdA の音量")).toHaveValue("0.5");
  await undo(page);
  await expect(page.getByLabel("holdA の音量")).not.toHaveValue("0.5");
});

test("スライダーを掴んでいる間の Ctrl+Z も無視し、引いて元の値で離したら履歴に残さない", async ({ page }) => {
  await load(page, [makeTone("backA.wav", 440)]);
  await page.getByRole("button", { name: "backA をミュート" }).click();
  const vol = page.getByLabel("backA の音量");
  const start = await vol.inputValue();
  const box = await vol.boundingBox();
  if (!box) throw new Error("slider not found");
  const { min, max } = await vol.evaluate((e) => ({ min: Number((e as HTMLInputElement).min), max: Number((e as HTMLInputElement).max) }));
  const x = box.x + ((Number(start) - min) / (max - min)) * box.width;
  const y = box.y + box.height / 2;

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 40, y, { steps: 6 });
  const mid = await vol.inputValue();
  expect(Number(mid)).toBeLessThan(Number(start));
  /* 掴んだままの Ctrl+Z では、値もミュートも戻らない。 */
  await undo(page);
  await expect(vol).toHaveValue(mid);
  await expect(page.getByRole("button", { name: "backA をミュート" })).toHaveAttribute("aria-pressed", "true");
  /* 元の値になる位置まで戻して離す（つまみの幅のぶん、押した位置と値は少しずれる）。 */
  let back = x - 10;
  await page.mouse.move(back, y, { steps: 6 });
  /* つまみの刻みは 1px より細かい（#241）ので、1/4px ずつ探す。 */
  // oxlint-disable-next-line no-await-in-loop
  while ((await vol.inputValue()) !== start && back < x + 12) {
    back += 0.25;
    // oxlint-disable-next-line no-await-in-loop
    await page.mouse.move(back, y);
  }
  await expect(vol).toHaveValue(start);
  await page.mouse.up();

  /* 音量の 1 件は残っていない: 次に戻るのはミュート。 */
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("undo")).toHaveText("元に戻す: ミュート（backA）");
  await closeMenu(page);
  await undo(page);
  await expect(page.getByRole("button", { name: "backA をミュート" })).toHaveAttribute("aria-pressed", "false");

  /* FX のスライダーも同じ: 動かして元の値に戻した 1 件は残らない。 */
  await page.getByRole("button", { name: "backA のエフェクト" }).click();
  await setRange(page, '[data-testid="fx-low"]', 3);
  await setRange(page, '[data-testid="fx-low"]', 0);
  await page.getByRole("button", { name: "backA をミュート" }).click();
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("undo")).toHaveText("元に戻す: ミュート（backA）");
  await closeMenu(page);
  await undo(page);
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("undo")).toBeDisabled();
});

test("ミュート・ソロ・パン・バス・FX・マスター・テンポ・ループ範囲も順に戻せる", async ({ page }) => {
  await load(page, [makeTone("mixA.wav", 440, 4), makeTone("mixB.wav", 550, 4)]);
  const mute = page.getByRole("button", { name: "mixA をミュート" });
  const solo = page.getByRole("button", { name: "mixB をソロ" });
  const bus = page.getByRole("button", { name: "mixA を「バス 1」へ" });

  await mute.click();
  await solo.click();
  await setRange(page, '[aria-label="mixA のパン"]', -0.5);
  await bus.click();
  await setRange(page, "#mVol", 0.42);
  await setTempo(page, 90);
  /* ループ範囲: ルーラーを 0.5 秒 → 2 秒へ引く。 */
  const ruler = await page.getByTestId("ruler").boundingBox();
  if (!ruler) throw new Error("ruler not found");
  await page.keyboard.down("Shift");
  await page.mouse.move(ruler.x + 35, ruler.y + 8);
  await page.mouse.down();
  await page.mouse.move(ruler.x + 140, ruler.y + 8, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect.poll(async () => (await savedProject(page))?.loop?.end).toBe(2);
  /* FX: EQ とコンプの ON。 */
  await page.getByRole("button", { name: "mixA のエフェクト" }).click();
  await setRange(page, '[data-testid="fx-low"]', 6);
  await page.getByTestId("fx-comp").click();
  await expect(page.getByTestId("fx-threshold")).toBeEnabled();

  await undo(page);
  await expect(log(page)).toContainText("元に戻しました: コンプの ON / OFF（mixA）");
  await expect(page.getByTestId("fx-threshold")).toBeDisabled();
  await undo(page);
  await expect(page.getByTestId("fx-low")).toHaveValue("0");
  await undo(page);
  await expect(log(page)).toContainText("元に戻しました: ループ範囲");
  await expect.poll(async () => (await savedProject(page))?.loop ?? null).toBeNull();
  await undo(page);
  await expect(page.getByTestId("bpm")).toHaveValue("120");
  await undo(page);
  await expect(page.locator("#mVol")).not.toHaveValue("0.42");
  await undo(page);
  await expect(bus).toHaveAttribute("aria-pressed", "false");
  await undo(page);
  await expect(page.getByLabel("mixA のパン")).toHaveValue("0");
  await undo(page);
  await expect(solo).toHaveAttribute("aria-pressed", "false");
  await undo(page);
  await expect(mute).toHaveAttribute("aria-pressed", "false");

  /* 全部やり直すと、編集し終えた状態に戻る。 */
  // oxlint-disable-next-line no-await-in-loop
  for (let i = 0; i < 9; i++) await redo(page);
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await expect(solo).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("mixA のパン")).toHaveValue("-0.5");
  await expect(bus).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#mVol")).toHaveValue("0.42");
  await expect(page.getByTestId("bpm")).toHaveValue("90");
  await expect(page.getByTestId("fx-low")).toHaveValue("6");
  await expect(page.getByTestId("fx-threshold")).toBeEnabled();
  await expect.poll(async () => (await savedProject(page))?.loop).toEqual({ start: 0.5, end: 2 });
  const t = await saved(page);
  const eq = t?.fx.chain.find((x) => x.type === "eq3");
  const comp = t?.fx.chain.find((x) => x.type === "comp");
  expect(eq?.type === "eq3" && eq.params.low).toBe(6);
  expect(comp?.on).toBe(true);
});

test("戻したあとに新しい編集をすると、やり直しは消える", async ({ page }) => {
  await load(page, [makeTone("forkA.wav", 440)]);
  await setRange(page, '[aria-label="forkA の音量"]', 0.5);
  await page.getByRole("button", { name: "forkA をミュート" }).click();
  await undo(page);
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("redo")).toHaveText("やり直す: ミュート（forkA）");
  await closeMenu(page);

  await setRange(page, '[aria-label="forkA のパン"]', 0.3);
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("redo")).toBeDisabled();
  await closeMenu(page);
  await redo(page);
  await expect(page.getByRole("button", { name: "forkA をミュート" })).toHaveAttribute("aria-pressed", "false");
});

test("入力欄にフォーカスがある間の Ctrl+Z は、ブラウザの取り消しに任せる", async ({ page }) => {
  await load(page, [makeTone("fieldA.wav", 440)]);
  await setRange(page, '[aria-label="fieldA の音量"]', 0.5);

  /* テンポの欄で打った文字を Ctrl+Z で戻しても、音量は戻らない。 */
  await page.getByTestId("bpm").click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("99");
  await undo(page);
  await expect(page.getByLabel("fieldA の音量")).toHaveValue("0.5");
  await page.keyboard.press("Escape");

  /* 欄の外でなら戻る。 */
  await heads(page).first().click({ position: { x: 6, y: 6 } });
  await undo(page);
  await expect(page.getByLabel("fieldA の音量")).not.toHaveValue("0.5");
});

test("まだ履歴に載らない編集（複製）をすると履歴は空になり、新規プロジェクトでも空になる", async ({ page }) => {
  await load(page, [makeTone("wipeA.wav", 440)]);
  await setRange(page, '[aria-label="wipeA の音量"]', 0.5);
  await heads(page).first().click({ position: { x: 6, y: 6 } });
  await page.keyboard.press("Control+d");
  await expect(heads(page)).toHaveCount(2);
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("undo")).toBeDisabled();
  await closeMenu(page);
  await undo(page);
  await expect(heads(page)).toHaveCount(2);
  await expect(page.getByLabel("wipeA の音量", { exact: true })).toHaveValue("0.5");

  await page.getByRole("button", { name: "wipeA をミュート" }).click();
  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(heads(page)).toHaveCount(0);
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("undo")).toBeDisabled();
  await expect(page.getByTestId("redo")).toBeDisabled();
});
