import { readFileSync } from "node:fs";
import { putBytes } from "./fixture";
import { closeMenu, expect, load, makeTone, menu, menuItem, peakMeter, savedProject, setRange, test, wavWindowPeak, type Page } from "./helpers";
import { EQ_FREQ_RANGE, FX_RANGES, logKnobPos } from "../src/lib/fx";
import { buildZip, readZip } from "../src/lib/zip";

/** EQ のバンド（#246）: 周波数・Q・ハイパス / ローパス、合成の特性のグラフ、古い 3 バンドの保存。 */

async function exportWav(page: Page): Promise<string> {
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  const path = await (await download).path();
  if (!path) throw new Error("download path unavailable");
  return path;
}

/**
 * 書き出しの振幅（int16 のピーク）を、テスト音源のアタックを避けた区間で測る。テスト音源
 * （`makeTone`）は 0.5 秒ごとに包絡が 1 に戻る（そこで波形が段になる）ので、そのすぐ後は
 * フィルタの過渡応答（ハイパスの行き過ぎなど）がピークに乗る。0.55〜0.95 秒は 1 回目の
 * アタックから 50ms 後で、過渡応答は消え（どのバンドも数 ms で減衰する）、定常の倍率だけが見える。
 */
const steadyPeak = (path: string) => wavWindowPeak(path, 0.55, 0.95);

/** そのトラックの FX パネルを開く（もう開いていれば何もしない。ボタンは開閉の切り替え）。 */
async function openFx(page: Page, name?: string) {
  const button = name
    ? page.getByRole("button", { name: `${name} のエフェクト`, exact: true })
    : page.getByRole("button", { name: /のエフェクト$/ });
  if ((await button.getAttribute("aria-pressed")) !== "true") await button.click();
  await expect(page.getByTestId("fxpanel")).toBeVisible();
  if (name) await expect(page.getByTestId("fxpanel").locator(".fx-top b").first()).toHaveText(name);
}

/** 周波数のつまみを Hz で動かす（つまみは対数の位置で持つ）。 */
const setFreq = (page: Page, hz: number) => setRange(page, "[data-testid=fx-freq]", logKnobPos(hz, EQ_FREQ_RANGE));

async function bandOn(page: Page, band: string) {
  await page.getByTestId(`fx-band-${band}`).click();
  await expect(page.getByTestId(`fx-band-${band}`)).toHaveAttribute("aria-selected", "true");
  const on = page.getByTestId("fx-band-on");
  if ((await on.getAttribute("aria-pressed")) !== "true") await on.click();
  await expect(on).toHaveAttribute("aria-pressed", "true");
}

/* ハイパス 200Hz（12dB/oct）は、1 オクターブ下の 100Hz を約 -12dB（1/4）に下げ、
   2 オクターブ半上の 1kHz にはほとんど触らない（-0.01dB）。 */
for (const [hz, check] of [
  [100, (ratio: number) => expect(ratio).toBeLessThan(0.35)],
  [1000, (ratio: number) => expect(Math.abs(ratio - 1)).toBeLessThan(0.02)],
] as const) {
  test(`ハイパスを 200Hz で ON にすると、${hz}Hz の正弦波の書き出しが${hz === 100 ? "大きく下がる" : "変わらない"}（#246）`, async ({ page }) => {
    await load(page, [makeTone(`hp${hz}.wav`, hz, 2)]);
    const plain = await exportWav(page);
    await openFx(page);
    await bandOn(page, "hp");
    await setFreq(page, 200);
    await expect(page.getByTestId("fxpanel")).toContainText("200 Hz");
    const cut = await exportWav(page);
    const before = steadyPeak(plain);
    expect(before).toBeGreaterThan(3000);
    check(steadyPeak(cut) / before);
  });
}

/* ピーキングを 3kHz・+12dB（Q 1.0）にすると、3kHz は約 4 倍、1 デケード下の 300Hz は 2% 以内。 */
test("ピーキングの周波数を 3kHz に動かして +12dB にすると、3kHz の正弦波だけが上がる（#246）", async ({ page }) => {
  await load(page, [makeTone("pk3k.wav", 3000, 2), makeTone("pk300.wav", 300, 2)]);
  /* 4 倍にしても int16 で頭打ちにならないよう、素材の音量を下げる。 */
  await setRange(page, '[aria-label="pk3k の音量"]', 0.2);
  await setRange(page, '[aria-label="pk300 の音量"]', 0.2);
  /* 2 本を別々に測るため、片方ずつミュートして書き出す。 */
  const mute = (name: string) => page.getByRole("button", { name: `${name} をミュート` }).click();
  const each = async () => {
    await mute("pk300");
    const a = await exportWav(page);
    await mute("pk300");
    await mute("pk3k");
    const b = await exportWav(page);
    await mute("pk3k");
    return { k3: steadyPeak(a), h300: steadyPeak(b) };
  };
  const before = await each();

  for (const name of ["pk3k", "pk300"]) {
    // oxlint-disable-next-line no-await-in-loop
    await openFx(page, name);
    // oxlint-disable-next-line no-await-in-loop
    await page.getByTestId("fx-band-mid1").click();
    // oxlint-disable-next-line no-await-in-loop
    await setFreq(page, 3000);
    // oxlint-disable-next-line no-await-in-loop
    await setRange(page, "[data-testid=fx-gain]", 12);
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.getByTestId("fxpanel")).toContainText("2.99 kHz");
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.getByTestId("fxpanel")).toContainText("12 dB");
  }
  const after = await each();
  expect(before.k3).toBeGreaterThan(1000);
  expect(after.k3).toBeLessThan(32000);
  expect(after.k3 / before.k3).toBeGreaterThan(3.6);
  expect(after.k3 / before.k3).toBeLessThan(4.2);
  expect(Math.abs(after.h300 / before.h300 - 1)).toBeLessThan(0.03);
});

test("再生中に周波数を動かすと、その場で音が変わる（#246）", async ({ page }) => {
  await load(page, [makeTone("live.wav", 150, 20)]);
  await openFx(page);
  await bandOn(page, "hp");
  await setFreq(page, 20);
  await page.getByRole("button", { name: "再生", exact: true }).click();
  const loud = await peakMeter(page, 400);
  expect(loud).toBeGreaterThan(0.05);

  /* 止めずにハイパスを 1kHz へ: 150Hz は約 -33dB。 */
  await setFreq(page, 1000);
  await expect.poll(() => peakMeter(page, 300)).toBeLessThan(loud * 0.2);
  /* 戻すと、また鳴る。 */
  await setFreq(page, 20);
  await expect.poll(() => peakMeter(page, 300)).toBeGreaterThan(loud * 0.7);
  /* バンドの OFF も再生中にその場で効く（1kHz にしてから OFF → 素通し）。 */
  await setFreq(page, 1000);
  await expect.poll(() => peakMeter(page, 300)).toBeLessThan(loud * 0.2);
  await page.getByTestId("fx-band-on").click();
  await expect(page.getByTestId("fx-band-on")).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => peakMeter(page, 300)).toBeGreaterThan(loud * 0.7);
});

test("周波数特性のグラフは、つまみを動かすと描き直される（#246）", async ({ page }) => {
  await load(page, [makeTone("graph.wav", 220, 1)]);
  await openFx(page);
  const graph = page.getByTestId("fx-eq-graph");
  await expect(graph).toHaveAccessibleName("graph の EQ の周波数特性");
  /* 描いた絵の指紋（画素の並びの合計を位置で重み付けしたもの）。 */
  const print = () =>
    graph.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      let sum = 0;
      for (let i = 3; i < d.length; i += 4) sum += d[i] * ((i >> 2) % 997);
      return { w: c.width, sum };
    });
  await expect.poll(async () => (await print()).w).toBeGreaterThan(50);
  const flat = await print();
  await setRange(page, "[data-testid=fx-gain]", 12);
  await expect.poll(async () => (await print()).sum).not.toBe(flat.sum);
  const boosted = await print();
  /* 戻せば元の絵（0dB の平らな線）に戻る。 */
  await setRange(page, "[data-testid=fx-gain]", 0);
  await expect.poll(async () => (await print()).sum).toBe(flat.sum);
  expect(boosted.sum).not.toBe(flat.sum);
});

/* バンドを選ぶと、そのバンドが持つつまみだけが出る（パネルを縦に伸ばさないため）。 */
test("バンドのタブで選んだバンドのつまみだけが出て、ハイパス / ローパスは FREQ だけ（#246）", async ({ page }) => {
  await load(page, [makeTone("tabs.wav", 220, 1)]);
  await openFx(page);
  const tabs = page.getByRole("tablist", { name: "tabs の EQ のバンド" }).getByRole("tab");
  await expect(tabs).toHaveText(["HPF", "LOW", "MID1", "MID2", "HIGH", "LPF"]);
  /* 既定は LOW（#246 より前の EQ の先頭）。 */
  await expect(page.getByTestId("fx-band-low")).toHaveAttribute("aria-selected", "true");
  const shown = async () => ({
    freq: await page.getByTestId("fx-freq").count(),
    gain: await page.getByTestId("fx-gain").count(),
    q: await page.getByTestId("fx-q").count(),
  });
  expect(await shown()).toEqual({ freq: 1, gain: 1, q: 0 });
  await expect(page.getByRole("slider", { name: "tabs の EQ LOW FREQ" })).toHaveAttribute("aria-valuetext", "200 Hz");
  await page.getByTestId("fx-band-mid1").click();
  expect(await shown()).toEqual({ freq: 1, gain: 1, q: 1 });
  await expect(page.getByRole("slider", { name: "tabs の EQ MID1 FREQ" })).toHaveAttribute("aria-valuetext", "1.00 kHz");
  await expect(page.getByRole("slider", { name: "tabs の EQ MID1 Q" })).toHaveAttribute("aria-valuetext", "1.00");
  await page.getByTestId("fx-band-hp").click();
  expect(await shown()).toEqual({ freq: 1, gain: 0, q: 0 });
  await expect(page.getByTestId("fxpanel")).toContainText("12 dB/oct");
  /* ハイパス / ローパスは既定で OFF: タブに打ち消し線、つまみは触れない。 */
  await expect(page.getByTestId("fx-band-hp")).toHaveAttribute("data-off", "");
  await expect(page.getByTestId("fx-freq")).toBeDisabled();
  await page.getByTestId("fx-band-on").click();
  await expect(page.getByTestId("fx-band-hp")).not.toHaveAttribute("data-off");
  await expect(page.getByTestId("fx-freq")).toBeEnabled();

  /* 周波数のつまみは対数で、矢印キーで 1 目盛りずつ動く（丸めで戻されて止まらない）。 */
  const freq = page.getByRole("slider", { name: "tabs の EQ HPF FREQ" });
  await freq.focus();
  await page.keyboard.press("Home");
  await expect(freq).toHaveAttribute("aria-valuetext", "20 Hz");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(freq).toHaveValue("2");
  await page.keyboard.press("End");
  await expect(freq).toHaveAttribute("aria-valuetext", "20.0 kHz");
  await expect.poll(async () => (await savedProject(page))?.tracks[0]?.fx.chain.find((x) => x.type === "eq")?.params)
    .toMatchObject({ hpOn: 1, hpFreq: FX_RANGES.eq.hpFreq[1] });
});

/* Undo / Redo（#251）: 周波数・Q・バンドの ON / OFF も setFxParam の入口で履歴に積まれる。
   スライダーは押してから離すまでが 1 件（key はつまみごと）で、別のつまみは別の 1 件。 */
test("周波数・Q・バンドの ON / OFF も 1 件ずつ戻せて、ドラッグ 1 回は 1 件にまとまる（#246）", async ({ page }) => {
  await load(page, [makeTone("undoeq.wav", 220, 2)]);
  await openFx(page);
  await page.getByTestId("fx-band-mid1").click();
  const freq = page.getByTestId("fx-freq");
  const q = page.getByTestId("fx-q");
  const freq0 = await freq.inputValue();
  const q0 = await q.inputValue();

  /* 実際のポインタで引く（途中で何度も値が変わる）。 */
  const drag = async (testid: string, dx: number) => {
    const box = (await page.getByTestId(testid).boundingBox())!;
    const value = Number(await page.getByTestId(testid).inputValue());
    const x = box.x + (value / 1000) * box.width;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 8 });
    await page.mouse.up();
  };
  await drag("fx-freq", 40);
  await expect(freq).not.toHaveValue(freq0);
  const freq1 = await freq.inputValue();
  await drag("fx-q", -30);
  await expect(q).not.toHaveValue(q0);
  const q1 = await q.inputValue();
  await page.getByTestId("fx-band-on").click();
  await expect(page.getByTestId("fx-band-on")).toHaveAttribute("aria-pressed", "false");

  await expect(await menuItem(page, "プロジェクト", "元に戻す: EQ（undoeq）")).toBeEnabled();
  await closeMenu(page);
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("fx-band-on")).toHaveAttribute("aria-pressed", "true");
  await expect(q).toHaveValue(q1);
  await page.keyboard.press("Control+z");
  await expect(q).toHaveValue(q0);
  await expect(freq).toHaveValue(freq1);
  /* ドラッグ 1 回ぶんの周波数は、1 回で引く前の値まで戻る。 */
  await page.keyboard.press("Control+z");
  await expect(freq).toHaveValue(freq0);
  const saved = async () => (await savedProject(page))?.tracks[0]?.fx.chain.find((x) => x.type === "eq")?.params;
  await expect.poll(saved).toMatchObject({ mid1Freq: 1000, mid1Q: 1, mid1On: 1 });

  /* やり直しも 1 件ずつ。 */
  await page.keyboard.press("Control+Shift+z");
  await expect(freq).toHaveValue(freq1);
  await page.keyboard.press("Control+Shift+z");
  await expect(q).toHaveValue(q1);
  await page.keyboard.press("Control+Shift+z");
  await expect(page.getByTestId("fx-band-on")).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await saved())?.mid1On).toBe(0);
});

/* #246 より前の保存（3 バンド固定の eq3・v4）。書き出した .prism の project.json の EQ を
   eq3 に戻して開き直し、同じ特性の新しい EQ として読まれること、書き出しが同じ設定を
   新しい EQ で作ったものとバイト単位で一致することを見る（2 本まで。3 本以上の合流は
   ±1 LSB 揺れる・#274）。ゲインが 0 のバンド（2 本目の LOW / HIGH）も混ぜる——古い EQ は
   0dB のバンドもノードを挟んでいたが、新しい EQ の書き出しは素通しのバンドを省く。 */
test("古い 3 バンドの EQ の保存は同じ特性の EQ として読め、書き出しがバイト単位で一致する（#246）", async ({ page }) => {
  await load(page, [makeTone("old1.wav", 150, 2), makeTone("old2.wav", 2500, 2)]);
  const gains: [string, { low: number; mid: number; high: number }][] = [
    ["old1", { low: -6, mid: 3, high: 4.5 }],
    ["old2", { low: 0, mid: -4, high: 0 }],
  ];
  for (const [name, g] of gains) {
    // oxlint-disable-next-line no-await-in-loop
    await openFx(page, name);
    for (const [band, v] of [["low", g.low], ["mid1", g.mid], ["high", g.high]] as const) {
      // oxlint-disable-next-line no-await-in-loop
      await page.getByTestId(`fx-band-${band}`).click();
      // oxlint-disable-next-line no-await-in-loop
      await setRange(page, "[data-testid=fx-gain]", v);
    }
  }
  await expect
    .poll(async () => (await savedProject(page))?.tracks.map((t) => t.fx.chain.find((x) => x.type === "eq")?.params))
    .toEqual([expect.objectContaining({ lowGain: -6, mid1Gain: 3, highGain: 4.5 }), expect.objectContaining({ lowGain: 0, mid1Gain: -4, highGain: 0 })]);
  const fresh = await exportWav(page);

  const download = page.waitForEvent("download");
  await menu(page, "プロジェクト", "ファイルに書き出す（.prism）");
  const prism = await (await download).path();
  if (!prism) throw new Error("download path unavailable");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを書き出しました");

  const entries = readZip(new Uint8Array(readFileSync(prism)));
  const legacy = entries.map((e) => {
    if (e.name !== "project.json") return e;
    const meta = JSON.parse(new TextDecoder().decode(e.data)) as {
      version: number;
      tracks: { fx: { chain: { id: string; type: string; on: boolean; params: Record<string, number> }[] } }[];
    };
    expect(meta.version).toBe(5);
    meta.tracks.forEach((t, i) => {
      t.fx.chain = t.fx.chain.map((x) => (x.type === "eq" ? { id: "eq3", type: "eq3", on: true, params: gains[i][1] } : x));
    });
    meta.version = 4;
    return { name: e.name, data: new TextEncoder().encode(JSON.stringify(meta)) };
  });
  const old = putBytes("old-eq3.prism", buildZip(legacy));

  page.once("dialog", (d) => void d.accept());
  await page.setInputFiles("[data-testid=picker]", old);
  await expect(page.getByTestId("log")).toContainText("old-eq3.prism を開きました", { timeout: 10_000 });

  /* 同じ特性のバンドとして読めている: 低棚 200Hz / ピーキング 1kHz・Q 1.0 / 高棚 4kHz。 */
  await openFx(page, "old1");
  await expect(page.getByTestId("fx-gain")).toHaveValue("-6");
  await expect(page.getByTestId("fx-freq")).toHaveAttribute("aria-valuetext", "200 Hz");
  await page.getByTestId("fx-band-mid1").click();
  await expect(page.getByTestId("fx-gain")).toHaveValue("3");
  await expect(page.getByTestId("fx-freq")).toHaveAttribute("aria-valuetext", "1.00 kHz");
  await expect(page.getByTestId("fx-q")).toHaveAttribute("aria-valuetext", "1.00");
  await page.getByTestId("fx-band-high").click();
  await expect(page.getByTestId("fx-gain")).toHaveValue("4.5");
  await expect(page.getByTestId("fx-freq")).toHaveAttribute("aria-valuetext", "4.00 kHz");

  expect(readFileSync(await exportWav(page)).equals(readFileSync(fresh))).toBe(true);

  /* 次の自動保存で、新しい形（eq・v5）に書き直される。 */
  await page.getByTestId("fx-band-mid2").click();
  await setRange(page, "[data-testid=fx-gain]", 1);
  await expect.poll(async () => (await savedProject(page))?.version).toBe(5);
  const resaved = (await savedProject(page))!;
  expect(resaved.tracks[0].fx.chain.map((x) => x.type)).toEqual(["eq", "comp"]);
  expect(resaved.tracks[1].fx.chain.find((x) => x.type === "eq")?.params).toMatchObject({ lowFreq: 200, mid1Freq: 1000, mid1Gain: -4, highFreq: 4000 });
});
