import { readFileSync } from "node:fs";
import { encodeWavBytes } from "../src/lib/wav";
import { captureSpeakers, capturedSamples, expect, load, makeTone, menu, peakMeter, savedProject, setRange, test, wavWindowPeak } from "./helpers";

/** トラックエフェクト（EQ / コンプ）。 */

/* EQ が書き出しの信号経路に入っている回帰。200Hz の低棚を -12dB にして、
   その下の 150Hz トーンが素の書き出しより小さくなることで確かめる。 */
test("EQ の低シェルフが書き出しに効く", async ({ page }) => {
  await load(page, [makeTone("eq.wav", 150, 2)]);

  const d1 = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  const plain = await (await d1).path();
  if (!plain) throw new Error("download path unavailable");

  await page.getByRole("button", { name: /のエフェクト$/ }).click();
  await expect(page.getByTestId("fxpanel")).toBeVisible();
  await setRange(page, "[data-testid=fx-gain]", -12);
  await expect(page.getByTestId("fxpanel")).toContainText("-12 dB");

  const d2 = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  const cut = await (await d2).path();
  if (!cut) throw new Error("download path unavailable");

  const before = wavWindowPeak(plain, 0.4, 0.7);
  const after = wavWindowPeak(cut, 0.4, 0.7);
  expect(before).toBeGreaterThan(3000);
  expect(after).toBeLessThan(before * 0.6);
});

test("FX を開いたまま選択を変えると、パネルもそのトラックに切り替わる（#79）", async ({ page }) => {
  await load(page, [makeTone("a.wav", 150, 1), makeTone("b.wav", 300, 1)]);
  const heads = page.getByTestId("track-head");
  const title = page.getByTestId("fxpanel").locator(".fx-top b").first();

  /* 1本目の FX を開くと、そのトラックが選択になる。 */
  await heads.nth(0).getByRole("button", { name: /のエフェクト$/ }).click();
  await expect(title).toHaveText("a");
  await expect(heads.nth(0)).toHaveClass(/selected/);
  await setRange(page, "[data-testid=fx-gain]", -12);
  await expect(page.getByTestId("fxpanel")).toContainText("-12 dB");

  /* ラックで2本目を選ぶと、パネルは2本目（EQ は素のまま）になる。 */
  await heads.nth(1).locator(".head-name").click();
  await expect(title).toHaveText("b");
  await expect(page.getByTestId("fx-gain")).toHaveValue("0");

  /* 戻すと、さっき下げた LOW が残っている。 */
  await heads.nth(0).locator(".head-name").click();
  await expect(title).toHaveText("a");
  await expect(page.getByTestId("fx-gain")).toHaveValue("-12");
});

test("roomの末尾、バス、再読み込み後のPCMが一致する", async ({ page }) => {
  await captureSpeakers(page);
  const sr = 44100;
  const impulse = new Float32Array(sr);
  impulse[sr - Math.round(0.008 * sr)] = 0.9;
  const bytes = encodeWavBytes({ sampleRate: sr, length: sr, numberOfChannels: 1, getChannelData: () => impulse });
  await page.getByTestId("picker").setInputFiles({ name: "pulse.wav", mimeType: "audio/wav", buffer: Buffer.from(bytes) });
  const fx = page.getByRole("button", { name: /のエフェクト$/ });
  await fx.click();
  const mix = async () => {
    const download = page.waitForEvent("download");
    await menu(page, "書き出し", "WAV で書き出す");
    return (await (await download).path())!;
  };
  expect(wavWindowPeak(await mix(), 1, 1.1)).toBe(0);
  await page.getByTestId("bus-strings").click();
  await setRange(page, "[data-testid=fx-room]", 1);
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("再生を終了");
  // Allow the live tail and the audio callback to drain after transport reaches the end.
  await page.waitForTimeout(350);
  const live = await capturedSamples(page);
  const onset = live.findIndex((sample) => Math.abs(sample) > 0.1);
  expect(onset).toBeGreaterThan(0);
  // The fixture contains exactly one dry impulse. Secondary arrivals must be room output.
  expect(live.slice(onset + 300, onset + 3500).some((sample) => Math.abs(sample) > 0.03)).toBe(true);
  const wet = await mix();
  expect(wavWindowPeak(wet, 1.01, 1.05)).toBeGreaterThan(1000);
  expect(wavWindowPeak(wet, 1.11, 1.2)).toBeGreaterThan(1);
  await setRange(page, "#busvol-strings", 0);
  expect(wavWindowPeak(await mix(), 0, 1.5)).toBe(0);
  await setRange(page, "#busvol-strings", 1);
  await expect.poll(async () => (await savedProject(page))?.tracks[0]?.fx.room).toBe(1);
  await page.reload();
  await fx.click();
  await expect(page.getByTestId("fx-room")).toHaveValue("1");
  expect(readFileSync(await mix()).equals(readFileSync(wet))).toBe(true);
});

/* FX パネルの A/B 比較・音程表示のボタンが素の文字にならないこと（#153）。
   無効は薄く not-allowed、押下中の側（aria-pressed="true"）だけ塗りが変わる。 */
test("FX パネルのボタンは無効・有効と、比較中の A / B を見分けられる（#153）", async ({ page }) => {
  await load(page, [makeTone("ab.wav", 220, 4)]);
  await page.getByRole("button", { name: /のエフェクト$/ }).click();
  const panel = page.getByTestId("fxpanel");
  const style = (name: string | RegExp) => panel.getByRole("button", { name }).evaluate((el) => {
    const s = getComputedStyle(el);
    return { opacity: Number(s.opacity), cursor: s.cursor, background: s.backgroundColor, border: s.borderTopStyle };
  });

  const looksDisabled = async (name: RegExp) => {
    await expect(panel.getByRole("button", { name })).toBeDisabled();
    const s = await style(name);
    expect(s.opacity).toBeLessThan(0.6);
    expect(s.cursor).toBe("not-allowed");
    expect(s.border).not.toBe("none");
  };
  const looksEnabled = async (name: RegExp) => {
    await expect(panel.getByRole("button", { name })).toBeEnabled();
    const s = await style(name);
    expect(s.opacity).toBe(1);
    expect(s.cursor).toBe("pointer");
  };

  /* 範囲が無いうちは2つとも無効で、見た目にも無効と分かる。 */
  await looksDisabled(/A.B比較には/);
  await looksDisabled(/選択トラックの音程を表示/);

  /* ルーラーで 1〜3 秒を選ぶと有効になり、見た目も戻る。 */
  const ruler = await page.getByTestId("ruler").boundingBox();
  if (!ruler) throw new Error("ruler not found");
  await page.mouse.move(ruler.x + 70, ruler.y + ruler.height / 2);
  await page.mouse.down();
  await page.mouse.move(ruler.x + 210, ruler.y + ruler.height / 2, { steps: 8 });
  await page.mouse.up();
  await looksEnabled(/FXをA.B比較/);
  await looksEnabled(/選択トラックの音程を表示/);

  /* 比較中は、押下中の A だけ背景が変わる。B に切り替えると入れ替わる。 */
  await panel.getByRole("button", { name: /FXをA.B比較/ }).click();
  const a = panel.getByRole("button", { name: "A: FXなし" });
  const b = panel.getByRole("button", { name: "B: FXあり" });
  await expect(a).toHaveAttribute("aria-pressed", "true");
  await expect(a).toBeEnabled();
  const pressedA = (await style("A: FXなし")).background;
  const idleB = (await style("B: FXあり")).background;
  expect(pressedA).not.toBe(idleB);
  await b.click();
  await expect(b).toHaveAttribute("aria-pressed", "true");
  expect((await style("B: FXあり")).background).toBe(pressedA);
  expect((await style("A: FXなし")).background).toBe(idleB);
  expect((await style("比較を停止")).border).not.toBe("none");

  /* 同じ取りこぼしを防ぐため、パネル内に class の無いボタンが無いことも見る。 */
  expect(await panel.locator("button:not([class])").count()).toBe(0);
  await panel.getByRole("button", { name: "比較を停止" }).click();
});

/* #260: FX は「エフェクトの配列」から配線する。パラメータを動かすだけなら、ノードも
   配線も作り直さない（再生中に繋ぎ直すとプチっと言う）。繋ぎ直すのは ON / OFF の
   ときだけで、そのときもノードは使い回す。リアルタイム側の AudioContext で
   ノードの生成と connect / disconnect の回数を数えて確かめる。 */
test("再生中に EQ・コンプのパラメータを動かしても、ノードを作り直さず繋ぎ直さない（#260）", async ({ page }) => {
  await page.addInitScript(() => {
    const counts = { created: 0, wired: 0 };
    Object.assign(window, { fxCounts: counts });
    /* 書き出し・A/B 比較のオフライン側は毎回組み直すのが正しいので、数えない。 */
    const count = (ctx: BaseAudioContext, key: keyof typeof counts) => {
      if (!(ctx instanceof OfflineAudioContext)) counts[key]++;
    };
    const ctxProto = BaseAudioContext.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const name of ["createBiquadFilter", "createDynamicsCompressor"]) {
      ctxProto[name] = new Proxy(ctxProto[name], {
        apply(target, ctx: BaseAudioContext, args) {
          count(ctx, "created");
          return Reflect.apply(target, ctx, args);
        },
      });
    }
    const nodeProto = AudioNode.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const name of ["connect", "disconnect"]) {
      nodeProto[name] = new Proxy(nodeProto[name], {
        apply(target, from: AudioNode, args) {
          count(from.context, "wired");
          return Reflect.apply(target, from, args);
        },
      });
    }
  });
  await page.reload();
  const counts = () => page.evaluate(() => ({ ...(window as unknown as { fxCounts: { created: number; wired: number } }).fxCounts }));

  await load(page, [makeTone("live.wav", 150, 20)]);
  await page.getByRole("button", { name: /のエフェクト$/ }).click();
  const comp = page.getByTestId("fx-comp");
  await comp.click();
  await expect(comp).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "再生", exact: true }).click();
  const loud = await peakMeter(page, 400);
  expect(loud).toBeGreaterThan(0.05);
  const before = await counts();

  /* EQ のバンドとコンプの6つを全部動かす。数は1つも増えない。EQ は 6 バンド（#246）で、
     周波数・Q・バンドの ON / OFF も値を書くだけ（OFF のバンドは素通しの設定にする）。 */
  await setRange(page, "[data-testid=fx-gain]", -12);
  await page.getByTestId("fx-band-mid1").click();
  await setRange(page, "[data-testid=fx-gain]", 3);
  await setRange(page, "[data-testid=fx-freq]", 600);
  await setRange(page, "[data-testid=fx-q]", 700);
  await page.getByTestId("fx-band-high").click();
  await setRange(page, "[data-testid=fx-gain]", -4);
  await page.getByTestId("fx-band-lp").click();
  await page.getByTestId("fx-band-on").click();
  await expect(page.getByTestId("fx-band-on")).toHaveAttribute("aria-pressed", "true");
  await setRange(page, "[data-testid=fx-freq]", 950);
  await page.getByTestId("fx-band-on").click();
  await expect(page.getByTestId("fx-band-on")).toHaveAttribute("aria-pressed", "false");
  await page.getByTestId("fx-band-low").click();
  await setRange(page, "[data-testid=fx-threshold]", -6);
  await setRange(page, "[data-testid=fx-ratio]", 2);
  await setRange(page, "[data-testid=fx-attack]", 0.02);
  await setRange(page, "[data-testid=fx-release]", 0.5);
  /* #247 で足した KNEE とメイクアップも同じ（メイクアップの GainNode の値を書くだけ）。 */
  await setRange(page, "[data-testid=fx-knee]", 10);
  await setRange(page, "[data-testid=fx-makeup]", 3);
  await expect(page.getByTestId("fxpanel")).toContainText("-12 dB");
  expect(await counts()).toEqual(before);

  /* それでも値は鳴っている音に届いている: 200Hz の低棚を -12dB にしたので、
     150Hz のトーンは止めずに小さくなる。 */
  const cut = await peakMeter(page, 400);
  expect(cut).toBeGreaterThan(0.01);
  expect(cut).toBeLessThan(loud * 0.6);

  /* ON / OFF は繋ぎ直す（数え方が効いていることの確認も兼ねる）。ただしノードは
     取ってあるものを使い回すので、何度切り替えても新しくは作らない。 */
  await comp.click();
  await expect(comp).toHaveAttribute("aria-pressed", "false");
  await comp.click();
  await expect(comp).toHaveAttribute("aria-pressed", "true");
  const after = await counts();
  expect(after.wired).toBeGreaterThan(before.wired);
  expect(after.created).toBe(before.created);
});
