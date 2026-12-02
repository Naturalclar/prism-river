import { closeMenu, expect, load, makeTone, openMenu, savedProject, test, type Page } from "./helpers";

/**
 * #212: クリップの移動・トリム・ループ範囲を拍の格子にスナップさせる。
 *
 * 既定は 120BPM・70px/s。このズームでルーラー（小節表示）に見える一番細かい線は拍
 * （0.5 秒 = 35px）で、それが格子になる。しきい値は今までのスナップと同じ 8px。
 * クリップの端との区別が付くよう、素材の長さは拍に乗らない値にしてある。
 */
const PPS = 70;

const bpm = (page: Page) => page.getByTestId("bpm");

async function typeBpm(page: Page, text: string) {
  await bpm(page).click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

type Grab = "move" | "left" | "right";

/** n 本目のクリップを掴んで dx px ドラッグする。left / right は端のトリム。 */
async function dragClip(page: Page, nth: number, grab: Grab, dx: number, opts: { shift?: boolean } = {}) {
  const clip = page.getByTestId("clip").nth(nth);
  const b = await clip.boundingBox();
  if (!b) throw new Error("clip not found");
  const x = grab === "move" ? b.x + b.width / 2 : grab === "left" ? b.x + 4 : b.x + b.width - 4;
  const y = b.y + b.height / 2;
  if (opts.shift) await page.keyboard.down("Shift");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 6 });
  const snapped = await clip.evaluate((el) => el.classList.contains("snapped"));
  await page.mouse.up();
  if (opts.shift) await page.keyboard.up("Shift");
  return snapped;
}

/** ルーラーを fromPx から toPx（ルーラー左端からの px）までドラッグする。 */
async function dragRuler(page: Page, fromPx: number, toPx: number, opts: { shift?: boolean } = {}) {
  const r = await page.getByTestId("ruler").boundingBox();
  if (!r) throw new Error("ruler not found");
  const y = r.y + r.height / 2;
  if (opts.shift) await page.keyboard.down("Shift");
  await page.mouse.move(r.x + fromPx, y);
  await page.mouse.down();
  await page.mouse.move(r.x + toPx, y, { steps: 8 });
  await page.mouse.up();
  if (opts.shift) await page.keyboard.up("Shift");
}

/** 自動保存されたプロジェクトから n 本目のトラックを読む（値が期待どおりになるまで待つ）。 */
const track = (page: Page, nth: number) => async () => {
  const t = (await savedProject(page))?.tracks[nth];
  return t ? { offset: t.offset, trimStart: t.trimStart, duration: t.trimEnd - t.trimStart } : null;
};
const offset = (page: Page, nth: number) => async () => (await track(page, nth)())?.offset ?? null;
const loop = (page: Page) => async () => (await savedProject(page))?.loop ?? null;

/** プロジェクトメニューの「拍にスナップ」を押して、押した後の状態を確かめる。 */
async function toggleGridSnap(page: Page, expectOn: boolean) {
  await openMenu(page, "プロジェクト");
  await page.getByTestId("gridsnap").click();
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("gridsnap")).toHaveAttribute("aria-checked", String(expectOn));
  await closeMenu(page);
}

test("クリップを小節線の近くまでドラッグして離すと、offset が小節の頭ちょうどになる", async ({ page }) => {
  await load(page, [makeTone("bar.wav", 440, 1.2)]);

  /* +136px（1.943 秒）。2 小節目の頭（2.0 秒）まで 4px なので吸着し、枠色が変わる。 */
  expect(await dragClip(page, 0, "move", 136)).toBe(true);
  await expect(page.getByTestId("log")).toContainText("bar の開始位置: 2.00s");
  await expect.poll(offset(page, 0)).toBe(2);

  /* しきい値の外は吸着しない: さらに +10px。左端は 2.0 秒の線から 10px。 */
  expect(await dragClip(page, 0, "move", 10)).toBe(false);
  await expect.poll(offset(page, 0)).toBeCloseTo(2 + 10 / PPS, 6);

  /* 格子に合わせるのは左端だけ: さらに +8px で右端（3.457 秒）が 3.5 秒の線の 3px 手前に
     来るが、左端（2.257 秒）はどの線からも遠いので動かした位置のまま。 */
  expect(await dragClip(page, 0, "move", 8)).toBe(false);
  await expect.poll(offset(page, 0)).toBeCloseTo(2 + 18 / PPS, 6);
});

test("ルーラーが時間表示のままでも効き、格子はテンポに付いてくる", async ({ page }) => {
  /* 1 秒の素材。100BPM の拍（0.6 秒）には乗らない長さなので、合うのは左端だけ。 */
  await load(page, [makeTone("tempo.wav", 440, 1)]);
  /* 100BPM: 拍は 0.6 秒（42px）。5 拍目 = 2.4 秒（168px）の 5px 手前まで動かす。
     120BPM の格子のままなら、近い線は 2.5 秒（12px 先）で吸着しない。 */
  await typeBpm(page, "100");
  expect(await dragClip(page, 0, "move", 163)).toBe(true);
  await expect.poll(offset(page, 0)).toBeCloseTo(2.4, 9);
});

test("ルーラーをドラッグして作ったループ範囲の長さが、拍の整数倍になる", async ({ page }) => {
  /* 6.3 秒。クリップの端（0 / 6.3 秒）は遠いので、吸着する相手は格子だけ。 */
  await load(page, [makeTone("loopgrid.wav", 440, 6.3)]);

  /* 1 秒の 4px 先から、3 秒の 4px 手前まで。両端が拍の線に寄る。 */
  await dragRuler(page, 74, 206);
  await expect(page.getByTestId("log")).toContainText("ループ範囲: 1.00s – 3.00s");
  await expect.poll(loop(page)).toEqual({ start: 1, end: 3 });
  const l = await loop(page)();
  if (!l) throw new Error("loop not saved");
  /* 120BPM の 1 拍は 0.5 秒。2 秒 = 4 拍ちょうど。 */
  expect((l.end - l.start) / 0.5).toBe(4);

  /* 帯も線の上に乗っている。 */
  const band = await page.getByTestId("loop-band").boundingBox();
  const ruler = await page.getByTestId("ruler").boundingBox();
  if (!band || !ruler) throw new Error("band not found");
  expect(band.x - ruler.x).toBeCloseTo(70, 0);
  expect(band.width).toBeCloseTo(140, 0);

  /* しきい値の外で離した端はそのまま（常に格子へ丸めるわけではない）。
     始点 1.5 秒（線の上）、終点は 2.5 秒の線から 12px 先。 */
  await dragRuler(page, 105, 187);
  await expect.poll(async () => (await loop(page)())?.start).toBe(1.5);
  expect((await loop(page)())?.end).toBeCloseTo(187 / PPS, 6);
});

test("ループ範囲は全長より先の線には吸着せず、全長で止まる", async ({ page }) => {
  /* 全長 3.45 秒（241.5px）。3.5 秒の線（245px）がそのすぐ先にある。 */
  await load(page, [makeTone("tail.wav", 440, 3.45)]);
  /* 終点は線の 1px 手前。端は全長までしか動かず、全長（クリップの終端）の方が線より近い。 */
  await dragRuler(page, 74, 244);
  await expect.poll(async () => (await loop(page)())?.start).toBe(1);
  expect((await loop(page)())?.end).toBeCloseTo(3.45, 3);
  const band = await page.getByTestId("loop-band").boundingBox();
  const ruler = await page.getByTestId("ruler").boundingBox();
  if (!band || !ruler) throw new Error("band not found");
  expect(band.x + band.width - ruler.x).toBeLessThan(242.5);
});

test("ルーラーのクリック（シーク）は格子に吸着しない", async ({ page }) => {
  await load(page, [makeTone("seekgrid.wav", 440, 6.3)]);
  const r = await page.getByTestId("ruler").boundingBox();
  if (!r) throw new Error("ruler not found");
  /* 2 秒の線の 4px 手前。ドラッグなら吸着する距離。 */
  await page.mouse.click(r.x + 136, r.y + r.height / 2);
  await expect(page.getByTestId("clock-pos")).toHaveText("00:01.94");
});

test("トリムの端が拍に吸着する（右端・左端）", async ({ page }) => {
  /* 3.3 秒（右端は 231px）。 */
  await load(page, [makeTone("trimgrid.wav", 440, 3.3)]);

  /* 右端を 17px 左へ → 3.057 秒。3 秒の線まで 4px なので、長さが 3 秒ちょうどになる。 */
  expect(await dragClip(page, 0, "right", -17)).toBe(true);
  await expect.poll(track(page, 0)).toEqual({ offset: 0, trimStart: 0, duration: 3 });

  /* 左端を 32px 右へ → 0.457 秒。0.5 秒の線まで 3px なので、頭が 0.5 秒ちょうどになる。 */
  expect(await dragClip(page, 0, "left", 32)).toBe(true);
  await expect.poll(track(page, 0)).toEqual({ offset: 0.5, trimStart: 0.5, duration: 2.5 });
});

test("Shift を押している間は、移動・トリム・ループ範囲のどれも吸着しない", async ({ page }) => {
  await load(page, [makeTone("shift.wav", 440, 3.3)]);

  /* ループ範囲: 吸着なら 1.00–3.00 になるドラッグ。 */
  await dragRuler(page, 74, 206, { shift: true });
  await expect.poll(async () => (await loop(page)())?.start).toBeCloseTo(74 / PPS, 6);
  expect((await loop(page)())?.end).toBeCloseTo(206 / PPS, 6);
  await page.getByTestId("loop-clear").click();

  /* トリム: 吸着なら長さ 3 秒になるドラッグ。 */
  expect(await dragClip(page, 0, "right", -17, { shift: true })).toBe(false);
  await expect.poll(async () => (await track(page, 0)())?.duration).toBeCloseTo(3.3 - 17 / PPS, 6);

  /* 移動: 吸着なら 2 秒ちょうどになるドラッグ。 */
  expect(await dragClip(page, 0, "move", 136, { shift: true })).toBe(false);
  await expect.poll(offset(page, 0)).toBeCloseTo(136 / PPS, 6);
});

test("メニューで切ると格子には吸着しないが、クリップの端には今までどおり吸着する", async ({ page }) => {
  /* 1 本目は 0〜1.3 秒。終端の 1.3 秒は拍の線（1.0 / 1.5 秒）から 14px 以上離れている。 */
  await load(page, [makeTone("edge.wav", 440, 1.3), makeTone("free.wav", 330, 0.7)]);

  /* ON のうちは、格子とクリップの端の両方が効く。2 本目を 1.3 秒の 4px 手前へ → 端に吸着。 */
  expect(await dragClip(page, 1, "move", 87)).toBe(true);
  await expect.poll(offset(page, 1)).toBeCloseTo(1.3, 9);
  /* そこから 2.0 秒の線の 4px 手前（+45px）へ → 格子に吸着。 */
  expect(await dragClip(page, 1, "move", 45)).toBe(true);
  await expect.poll(offset(page, 1)).toBe(2);

  await toggleGridSnap(page, false);
  await expect(page.getByTestId("log")).toContainText("拍の格子へのスナップを OFF にしました");
  await expect(page.getByTestId("gridsnap")).toHaveCount(0);

  /* OFF: 3.0 秒の線の 4px 手前（+66px）で離しても、そのまま。 */
  expect(await dragClip(page, 1, "move", 66)).toBe(false);
  await expect.poll(offset(page, 1)).toBeCloseTo(2 + 66 / PPS, 6);
  /* ループ範囲も格子には寄らない（1 本目の終端 1.3 秒からも遠い位置）。 */
  await dragRuler(page, 144, 206);
  await expect.poll(async () => (await loop(page)())?.start).toBeCloseTo(144 / PPS, 6);
  expect((await loop(page)())?.end).toBeCloseTo(206 / PPS, 6);

  /* クリップの端への吸着は残る: 2 本目を 1.3 秒の 4px 先まで戻す → 1.3 秒ちょうど。 */
  const now = (await offset(page, 1)()) ?? 0;
  expect(await dragClip(page, 1, "move", Math.round((1.3 - now) * PPS) + 4)).toBe(true);
  await expect.poll(offset(page, 1)).toBeCloseTo(1.3, 9);
  /* 0 秒にも。 */
  expect(await dragClip(page, 1, "move", -87)).toBe(true);
  await expect.poll(offset(page, 1)).toBe(0);

  /* もう一度押せば戻る。 */
  await toggleGridSnap(page, true);
  expect(await dragClip(page, 1, "move", 136)).toBe(true);
  await expect.poll(offset(page, 1)).toBe(2);
});

test("スナップの切り替えはこの端末の設定として、リロードしても残る", async ({ page }) => {
  await load(page, [makeTone("keep.wav", 440, 1.2)]);
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("gridsnap")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("gridsnap")).toHaveText("拍にスナップ ON");
  await closeMenu(page);
  await toggleGridSnap(page, false);
  /* 自動保存を待ってからリロードする（トラックが戻ってこないとドラッグできない）。 */
  await expect.poll(async () => (await savedProject(page))?.tracks.length).toBe(1);

  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("gridsnap")).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("gridsnap")).toHaveText("拍にスナップ OFF");
  await closeMenu(page);

  /* 表示だけでなく、実際に吸着しない。 */
  expect(await dragClip(page, 0, "move", 136)).toBe(false);
  await expect.poll(offset(page, 0)).toBeCloseTo(136 / PPS, 6);
});
