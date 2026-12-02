import { closeMenu, expect, load, makeTone, menu, menuItem, openMenu, setGain, test, type Page } from "./helpers";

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
  /* ダブルクリックでちょうど 0dB（倍率 1）にする（#241）。 */
  await page.locator("#mVol").dblclick();
  await expect(page.getByTestId("master-db")).toHaveValue("0.0 dB");
  const full = await measure(page);

  /* テスト音源は振幅 0.7 の減衰する正弦波（L）。既定のトラック音量ぶんを見込んでも
     ピークは 0dBTP より下で、-3.1dBTP（＝0.7）を大きくは超えない。 */
  expect(full.tp).toBeLessThan(-3);
  expect(full.tp).toBeGreaterThan(-12);
  /* 正弦波の LUFS はピークより下に出る（減衰しているぶんさらに下）。 */
  expect(full.lufs).toBeLessThan(full.tp);
  expect(full.lufs).toBeGreaterThan(-40);

  /* 0.5 倍 = -6.02dB。ログは小数 1 桁なので、丸めの分だけ幅を見る。 */
  await setGain(page, "#mVol", 0.5);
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
  const exported = await readLoudness(page, "書き出しました.*ラウドネス（16bit に丸める前のミックス）");
  await download;
  expect(exported).toEqual(alone);

  /* 2 本を既定の音量で足すと 0dBFS を超える。ログの値は丸める前のミックスのもので、
     WAV では頭が潰れることを添える（ファイルを測り直すと TP はこれより低い）。 */
  expect(exported.tp).toBeGreaterThan(0);
  await expect(page.getByTestId("log")).toContainText("WAV では 0 dBFS で頭が潰れます");
});

test("MP3 の書き出しのログにもエンコード前のラウドネスが出る", async ({ page }) => {
  await load(page, [makeTone("loud3.wav", 440, 2)]);
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "MP3 で書き出す");
  const exported = await readLoudness(page, "MP3 を書き出しました.*ラウドネス（エンコード前のミックス）");
  await download;
  expect(exported.lufs).toBeLessThan(0);
  /* 1 本だけなら 0dB を超えないので、注意書きは付かない。 */
  expect(exported.tp).toBeLessThan(0);
  await expect(page.getByTestId("log")).not.toContainText("超えています");
});

/* 計測は Worker 任せ。Worker が返事をしなくても、書き出しそのものは済むこと。
   以前は WAV が保存の前に計測を待っていて、Worker が黙るとファイルが降りて来ず、
   書き出しの項目が全部無効のままになった。 */
test("計測の Worker が返事をしなくても書き出しは終わり、時間切れで項目が戻る", async ({ page }) => {
  await page.addInitScript(() => {
    const Real = window.Worker;
    /* ラウドネスの Worker だけ、何も返さないものに差し替える。 */
    window.Worker = class extends Real {
      constructor(url: string | URL, options?: WorkerOptions) {
        if (String(url).includes("loudness")) {
          super(URL.createObjectURL(new Blob([""], { type: "text/javascript" })));
        } else {
          super(url, options);
        }
      }
    };
  });
  await page.goto("/");
  await load(page, [makeTone("mute.wav", 440, 1)]);
  const log = page.getByTestId("log");
  const wav = page.getByRole("menuitem", { name: "WAV で書き出す", exact: true });

  /* WAV: 計測を待たずにファイルが降りてくる（時間切れの 5 秒より前）。 */
  const wavFile = page.waitForEvent("download", { timeout: 3000 });
  await menu(page, "書き出し", "WAV で書き出す");
  expect((await wavFile).suggestedFilename()).toBe("prism-river-mix.wav");
  await expect(log).toContainText("書き出しました");
  /* 時間切れまでは排他を握ったまま。切れたら添え書きなしで戻る。 */
  await openMenu(page, "書き出し");
  await expect(wav).toBeEnabled({ timeout: 15_000 });
  await expect(log).toContainText("書き出しました");
  await expect(log).not.toContainText("LUFS");

  /* MP3 も同じ形（保存してから測る）。 */
  const mp3File = page.waitForEvent("download", { timeout: 5000 });
  await page.getByRole("menuitem", { name: "MP3 で書き出す" }).click();
  expect((await mp3File).suggestedFilename()).toBe("prism-river-mix.mp3");
  await openMenu(page, "書き出し");
  await expect(wav).toBeEnabled({ timeout: 15_000 });
  await expect(log).toContainText("MP3 を書き出しました");

  /* 測るだけのほうは、黙って終わらせず失敗として伝える。 */
  await page.getByRole("menuitem", { name: "ラウドネスを測る", exact: true }).click();
  await expect(log).toContainText("ラウドネスの計測に失敗しました", { timeout: 15_000 });
  await openMenu(page, "書き出し");
  await expect(wav).toBeEnabled();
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
