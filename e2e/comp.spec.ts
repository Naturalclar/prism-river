import { readFileSync } from "node:fs";
import { putBytes } from "./fixture";
import { expect, load, makeTone, menu, savedProject, setRange, test, wavWindowPeak, type Page } from "./helpers";
import { buildZip, readZip } from "../src/lib/zip";

/** コンプのゲインリダクション表示とメイクアップ・KNEE（#247）。 */

/** GR の数字（`-4.2 dB`）を ms 間読み、いちばん深かった値（dB・0 以下）を返す。 */
async function deepestGr(page: Page, ms: number): Promise<number> {
  const until = Date.now() + ms;
  let deepest = 0;
  while (Date.now() < until) {
    /* 時間軸のサンプリングなので、並列化するとサンプルにならない。 */
    // oxlint-disable-next-line no-await-in-loop
    const text = await page.getByTestId("fx-gr-value").textContent();
    deepest = Math.min(deepest, Number.parseFloat(text ?? "0"));
    // oxlint-disable-next-line no-await-in-loop
    await page.waitForTimeout(40);
  }
  return deepest;
}

async function exportWav(page: Page): Promise<string> {
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  const path = await (await download).path();
  if (!path) throw new Error("download path unavailable");
  return path;
}

test("スレッショルドを下げるとゲインリダクションの表示が深くなり、OFF・停止中は 0（#247）", async ({ page }) => {
  await load(page, [makeTone("gr.wav", 150, 12)]);
  const fxButton = page.getByRole("button", { name: /のエフェクト$/ });
  await fxButton.click();
  const value = page.getByTestId("fx-gr-value");
  const meter = page.getByTestId("fx-gr");
  await expect(meter).toHaveAccessibleName("gr のコンプのゲインリダクション");

  /* 停止中・コンプ OFF は 0。 */
  await expect(value).toHaveText("0.0 dB");
  const comp = page.getByTestId("fx-comp");
  await comp.click();
  await expect(comp).toHaveAttribute("aria-pressed", "true");
  await expect(value).toHaveText("0.0 dB");
  await expect(fxButton).not.toHaveAttribute("data-comp-active");

  /* ニーを 0 にして、スレッショルドの上下で掛かり方がはっきり分かれるようにする
     （既定の 30dB のソフトニーだと、スレッショルドのかなり手前から掛かり始める）。 */
  await setRange(page, "[data-testid=fx-knee]", 0);
  await setRange(page, "[data-testid=fx-threshold]", -12);
  await page.getByRole("button", { name: "再生", exact: true }).click();
  const shallow = await deepestGr(page, 800);
  expect(shallow).toBeLessThan(-0.5);

  await setRange(page, "[data-testid=fx-threshold]", -50);
  await expect.poll(() => deepestGr(page, 300)).toBeLessThan(shallow - 5);
  const deep = await deepestGr(page, 800);
  expect(deep).toBeLessThan(-10);
  expect(deep).toBeLessThan(shallow - 5);
  /* メーターの振れと aria-valuenow も同じ値から書かれている。 */
  expect(Number(await meter.getAttribute("aria-valuenow"))).toBeLessThan(-5);
  expect(await meter.locator("i").evaluate((el) => Number.parseFloat((el as HTMLElement).style.width))).toBeGreaterThan(25);
  /* トラックヘッダの FX ボタンにも、効いている間だけ印が点く（枠の色が変わる）。 */
  await expect(fxButton).toHaveAttribute("data-comp-active", "");
  const lit = await fxButton.evaluate((el) => getComputedStyle(el).borderTopColor);
  /* 色だけに頼らない（PR #287 のレビュー指摘 1）。パネルを開いている＝押下中（--accent の塗り）
     でも、右上の点（::after）と、枠の内側の --bg の輪で見分けられる。支援技術には
     aria-description で伝える（状態が少し続いてから書く）。 */
  await expect(fxButton).toHaveAttribute("aria-pressed", "true");
  const cue = await fxButton.evaluate((el) => {
    const dot = getComputedStyle(el, "::after");
    const bg = getComputedStyle(document.body).getPropertyValue("--bg").trim();
    return { dot: dot.content, dotW: dot.width, shadow: getComputedStyle(el).boxShadow, bg };
  });
  expect(cue.dot).toBe('""');
  expect(cue.dotW).toBe("6px");
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(cue.bg.slice(i, i + 2), 16));
  expect(cue.shadow).toContain(`rgb(${r}, ${g}, ${b})`);
  await expect(fxButton).toHaveAttribute("aria-description", "コンプが効いています");
  /* 名前は変えない（ほかの spec が「… のエフェクト」で引いている）。 */
  await expect(fxButton).toHaveAccessibleName("gr のエフェクト");

  /* 再生中でもコンプを OFF にすると 0 に戻り、ヘッダの印も消える。 */
  await comp.click();
  await expect(value).toHaveText("0.0 dB");
  await expect(fxButton).not.toHaveAttribute("data-comp-active");
  expect(await fxButton.evaluate((el) => getComputedStyle(el).borderTopColor)).not.toBe(lit);
  await comp.click();
  await expect(fxButton).toHaveAttribute("data-comp-active", "");

  /* 停止すると 0。 */
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(value).toHaveText("0.0 dB");
  await expect(meter).toHaveAttribute("aria-valuenow", "0.0");
  await expect(fxButton).not.toHaveAttribute("data-comp-active");
  /* 停止すると onFrame は来なくなるが、読み上げの文言も消える。 */
  await expect(fxButton).not.toHaveAttribute("aria-description");
  expect(await fxButton.evaluate((el) => getComputedStyle(el, "::after").content)).toBe("none");
});

test("メイクアップ +6dB で書き出しの振幅が約 2 倍になり、コンプ OFF では変わらない（#247）", async ({ page }) => {
  await load(page, [makeTone("makeup.wav", 150, 2)]);
  /* 2 倍にしても int16 で頭打ちにならないよう、素材の音量を下げておく
     （Chromium のコンプは中で自動の持ち上げを掛けるので、素のピーク 0.7 のままだと振り切る）。 */
  await setRange(page, '[aria-label="makeup の音量"]', 0.2);
  const plain = await exportWav(page);

  await page.getByRole("button", { name: /のエフェクト$/ }).click();
  const comp = page.getByTestId("fx-comp");
  await comp.click();
  await expect(comp).toHaveAttribute("aria-pressed", "true");
  const flat = await exportWav(page);

  await setRange(page, "[data-testid=fx-makeup]", 6);
  await expect(page.getByTestId("fxpanel")).toContainText("+6 dB");
  const lifted = await exportWav(page);

  const before = wavWindowPeak(flat, 0.2, 1.8);
  const after = wavWindowPeak(lifted, 0.2, 1.8);
  expect(before).toBeGreaterThan(2000);
  /* 振り切って頭打ちになっていないこと（2 倍しても int16 に収まる）も見る。 */
  expect(after).toBeLessThan(32000);
  expect(after / before).toBeGreaterThan(1.9);
  expect(after / before).toBeLessThan(2.1);

  /* コンプを OFF にすると、メイクアップを +6dB にしたままでも素の書き出しとバイト単位で同じ。 */
  await comp.click();
  await expect(comp).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("fx-makeup")).toBeDisabled();
  expect(readFileSync(await exportWav(page)).equals(readFileSync(plain))).toBe(true);
});

/* knee / makeup より前（v3）の保存。書き出した .prism の project.json からコンプの knee と
   makeup を消して v3 に戻し、開き直して同じ音で鳴ること（足す前の既定 30 / 0 で補う）と、
   新しい値が自動保存を通ってリロード後も残ることを見る。 */
test("knee / makeup の無い古い保存を読んでも音が変わらず、新しい値はリロード後も残る（#247）", async ({ page }) => {
  await load(page, [makeTone("oldcomp.wav", 150, 2)]);
  await page.getByRole("button", { name: /のエフェクト$/ }).click();
  await page.getByTestId("fx-comp").click();
  await setRange(page, "[data-testid=fx-threshold]", -30);
  await expect(page.getByTestId("fxpanel")).toContainText("-30 dB");
  const before = await exportWav(page);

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
      tracks: (Record<string, unknown> & {
        fx: { chain: { type: string; params: Record<string, number> }[] };
        sources?: { srcName: string }[];
        clips?: (Record<string, number> & { source: number })[];
      })[];
    };
    const comp = meta.tracks[0].fx.chain.find((x) => x.type === "comp")!;
    expect(comp.params).toMatchObject({ threshold: -30, knee: 30, makeup: 0 });
    delete comp.params.knee;
    delete comp.params.makeup;
    meta.version = 3;
    /* v3 の形（使っているテイクがトラック直下）に戻す。v5（#255）はソースとクリップを分けて持つ。 */
    for (const t of meta.tracks) {
      const { source, ...place } = t.clips?.[0] ?? { source: 0 };
      Object.assign(t, { srcName: t.sources?.[source]?.srcName, ...place });
      delete t.sources;
      delete t.clips;
    }
    return { name: e.name, data: new TextEncoder().encode(JSON.stringify(meta)) };
  });
  const old = putBytes("old-comp.prism", buildZip(legacy));

  page.once("dialog", (d) => void d.accept());
  await page.setInputFiles("[data-testid=picker]", old);
  await expect(page.getByTestId("log")).toContainText("old-comp.prism を開きました", { timeout: 10_000 });
  await page.getByRole("button", { name: /のエフェクト$/ }).click();
  await expect(page.getByTestId("fx-comp")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("fx-knee")).toHaveValue("30");
  await expect(page.getByTestId("fx-makeup")).toHaveValue("0");
  expect(readFileSync(await exportWav(page)).equals(readFileSync(before))).toBe(true);

  /* 新しい値は自動保存を通ってリロード後も残る。 */
  await setRange(page, "[data-testid=fx-makeup]", 6);
  await setRange(page, "[data-testid=fx-knee]", 12);
  await expect
    .poll(async () => (await savedProject(page))?.tracks[0]?.fx.chain.find((x) => x.type === "comp")?.params)
    .toMatchObject({ threshold: -30, knee: 12, makeup: 6 });
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await page.getByRole("button", { name: /のエフェクト$/ }).click();
  await expect(page.getByTestId("fx-makeup")).toHaveValue("6");
  await expect(page.getByTestId("fx-knee")).toHaveValue("12");
  await expect(page.getByTestId("fxpanel")).toContainText("+6 dB");
});

/* つまみは既存のコンプのつまみと同じ作り（ラベル・aria-label・矢印キーで step ずつ動く）。 */
test("MAKEUP / KNEE のつまみは既存のつまみと同じくキーボードで動かせる（#247）", async ({ page }) => {
  await load(page, [makeTone("keys.wav", 150, 1)]);
  await page.getByRole("button", { name: /のエフェクト$/ }).click();
  await page.getByTestId("fx-comp").click();
  const makeup = page.getByRole("slider", { name: "keys のコンプ MAKEUP" });
  const knee = page.getByRole("slider", { name: "keys のコンプ KNEE" });
  await makeup.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(makeup).toHaveValue("1");
  await page.keyboard.press("End");
  await expect(makeup).toHaveValue("24");
  await expect(page.getByTestId("fxpanel")).toContainText("+24 dB");
  await knee.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(knee).toHaveValue("29");
  await page.keyboard.press("Home");
  await expect(knee).toHaveValue("0");
});
