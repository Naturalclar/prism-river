import { closeMenu, expect, load, makeTone, menu, menuItem, openMenu, setRange, test, type Page } from "./helpers";

/** #243: 書き出したミックスのラウドネス（Integrated LUFS）とトゥルーピークの計測。 */

/** ログの `-14.2 LUFS / TP -0.8 dBTP` を数値で取り出す。 */
async function readLoudness(page: Page, prefix: string): Promise<{ lufs: number; tp: number }> {
  const log = page.getByTestId("log");
  await expect(log).toContainText(new RegExp(`${prefix}.*-?[\\d.]+ LUFS / TP -?[\\d.]+ dBTP`), { timeout: 15_000 });
  const m = /(-?[\d.]+) LUFS \/ TP (-?[\d.]+) dBTP/.exec((await log.textContent()) ?? "");
  if (!m) throw new Error("loudness not found in log");
  return { lufs: Number(m[1]), tp: Number(m[2]) };
}

async function measure(page: Page) {
  await menu(page, "書き出し", "ラウドネスを測る");
  return readLoudness(page, "ミックスのラウドネス");
}

test("マスターを 6dB 下げて測ると LUFS もトゥルーピークも約 6 下がる", async ({ page }) => {
  await load(page, [makeTone("loud.wav", 440, 3)]);
  await setRange(page, "#mVol", 1);
  const full = await measure(page);

  /* テスト音源は振幅 0.7 の減衰する正弦波（L）。既定のトラック音量ぶんを見込んでも
     ピークは 0dBTP より下で、-3.1dBTP（＝0.7）を大きくは超えない。 */
  expect(full.tp).toBeLessThan(-3);
  expect(full.tp).toBeGreaterThan(-12);
  /* 正弦波の LUFS はピークより下に出る（減衰しているぶんさらに下）。 */
  expect(full.lufs).toBeLessThan(full.tp);
  expect(full.lufs).toBeGreaterThan(-40);

  /* 0.5 倍 = -6.02dB。ログは小数 1 桁なので、丸めの分だけ幅を見る。 */
  await setRange(page, "#mVol", 0.5);
  const half = await measure(page);
  expect(full.lufs - half.lufs).toBeGreaterThan(5.85);
  expect(full.lufs - half.lufs).toBeLessThan(6.2);
  expect(full.tp - half.tp).toBeGreaterThan(5.85);
  expect(full.tp - half.tp).toBeLessThan(6.2);

  /* 測るだけなのでファイルは降りてこないが、測った結果は試聴できる。 */
  await openMenu(page, "書き出し");
  await expect(page.getByRole("menuitem", { name: /レンダーを試聴/ })).toBeEnabled();
});

test("WAV の書き出しのログに、測るだけのときと同じ値が出る", async ({ page }) => {
  await load(page, [makeTone("loud1.wav", 440, 2), makeTone("loud2.wav", 550, 2)]);
  const alone = await measure(page);

  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  const exported = await readLoudness(page, "書き出しました");
  await download;
  expect(exported).toEqual(alone);
});

test("MP3 の書き出しのログにもエンコード前のラウドネスが出る", async ({ page }) => {
  await load(page, [makeTone("loud3.wav", 440, 2)]);
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "MP3 で書き出す");
  const exported = await readLoudness(page, "MP3 を書き出しました.*ラウドネス（エンコード前）");
  await download;
  expect(exported.lufs).toBeLessThan(0);
});

test("トラックが無いときは測れず、測定中は書き出しを始められない", async ({ page }) => {
  await expect(await menuItem(page, "書き出し", "ラウドネスを測る")).toBeDisabled();
  await closeMenu(page);

  await load(page, [makeTone("loud4.wav", 440, 1)]);
  /* レンダーの完了を 1 回だけ手で止めて、測定中の状態を作る。 */
  await page.evaluate(() => {
    const render = OfflineAudioContext.prototype.startRendering;
    OfflineAudioContext.prototype.startRendering = async function (this: OfflineAudioContext) {
      OfflineAudioContext.prototype.startRendering = render;
      const buf = await render.call(this);
      await new Promise<void>((resolve) => {
        (window as Window & { releaseRender?: () => void }).releaseRender = resolve;
      });
      return buf;
    };
  });
  await menu(page, "書き出し", "ラウドネスを測る");
  await openMenu(page, "書き出し");
  await expect(page.getByRole("menuitem", { name: "ラウドネスを測定中 …" })).toBeDisabled();
  await expect(page.getByRole("menuitem", { name: "WAV で書き出す", exact: true })).toBeDisabled();
  await expect(page.getByRole("menuitem", { name: /MP3/ })).toBeDisabled();

  await page.evaluate(() => (window as Window & { releaseRender?: () => void }).releaseRender?.());
  await expect(page.getByTestId("log")).toContainText("ミックスのラウドネス", { timeout: 15_000 });
  await expect(page.getByRole("menuitem", { name: "ラウドネスを測る", exact: true })).toBeEnabled();
  await expect(page.getByRole("menuitem", { name: "WAV で書き出す", exact: true })).toBeEnabled();
});
