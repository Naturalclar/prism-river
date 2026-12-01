import { expect, load, makeTone, test, type Page } from "./helpers";

/**
 * 補助テキストの読みやすさ（#155）。ラベルや数値（VOL / PAN の値、EQ の dB、BPM、
 * テレメトリの見出し、ルーラーの目盛りなど）は「補足」ではなく読む必要のある文字なので、
 * 両テーマで WCAG 2.1 AA（通常サイズの文字で 4.5:1）を満たし、11px 以上であること。
 */

const MIN_CONTRAST = 4.5;
const MIN_FONT_PX = 11;

/* Issue の表に挙がった要素（と同じ --text-faint / --text-dim で描いている同類）。
   どれも 1 個以上見えていることも確かめる——セレクタが外れて素通りしないように。 */
const TARGETS = [
  ".head.selected .head-pot span", // VOL / PAN（選択中のトラック）
  ".head.selected .head-pot em",
  ".head:not(.selected) .head-pot span", // VOL / PAN（非選択）
  ".head:not(.selected) .head-pot em",
  '.head .tog:not([aria-pressed="true"])', // S / M / FX / 移調（非選択時）
  '.head .bus-seg:not([aria-pressed="true"])',
  ".rack-top", // Tracks
  ".deck .pot > label", // Master / Bus / Zoom
  ".brand small",
  ".clock i", // 時計の全長
  ".fxpanel:not(.stretchpanel) .head-pot span", // EQ / コンプ
  ".fxpanel:not(.stretchpanel) .head-pot em", // EQ の dB
  ".fxpanel .fx-top span", // パネルの見出し
  ".stretchpanel .head-pot span", // TEMPO
  ".stretchpanel .head-pot em",
  ".fx-note", // パネルの注記
  ".drumpanel .fx-top span",
  ".drumpanel .head-pot span", // BPM など
  ".drumpanel .head-pot em",
  ".drum-name", // ドラムの行名
  ".drum-note",
  ".rollpanel .fx-top span",
  ".rollpanel .head-pot span",
  ".rollpanel .head-pot em",
  ".roll-key",
  ".cell dt", // テレメトリの見出し
  ".clip .tag", // クリップ名（地の色を敷いたチップ・#157）
];

type RGBA = [number, number, number, number];
type RulerLog = { rulerText: { font: string; fill: string }[] };

function parseColor(s: string): RGBA {
  const n = s.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0];
  /* color-mix() の計算値は color(srgb r g b / a) で 0〜1。 */
  if (s.startsWith("color(")) return [n[0] * 255, n[1] * 255, n[2] * 255, n[3] ?? 1];
  if (s.startsWith("#")) {
    const h = s.slice(1);
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1) as RGBA;
  }
  return [n[0], n[1], n[2], n[3] ?? 1];
}

function over(fg: RGBA, bg: RGBA): RGBA {
  const a = fg[3];
  return [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a)).concat(1) as RGBA;
}

function channel(v: number) {
  const x = v / 255;
  return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

function luminance(c: RGBA) {
  return 0.2126 * channel(c[0]) + 0.7152 * channel(c[1]) + 0.0722 * channel(c[2]);
}

/** WCAG のコントラスト比。背景は手前から奥への層（最後が不透明）で、奥から重ねる。 */
function contrast(color: string, layers: string[]) {
  let bg: RGBA = [255, 255, 255, 1];
  for (let i = layers.length - 1; i >= 0; i--) bg = over(parseColor(layers[i]), bg);
  const a = luminance(over(parseColor(color), bg));
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** 各要素の文字色・大きさと、不透明な背景に当たるまでの祖先の背景色を集める。 */
function collect(page: Page) {
  return page.evaluate((targets) => {
    const rows: { sel: string; text: string; fontPx: number; color: string; layers: string[] }[] = [];
    for (const sel of targets) {
      for (const el of Array.from(document.querySelectorAll(sel))) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || !el.textContent?.trim()) continue;
        const layers: string[] = [];
        for (let e: Element | null = el; e; e = e.parentElement) {
          const bg = getComputedStyle(e).backgroundColor;
          if (bg === "rgba(0, 0, 0, 0)" || bg === "transparent") continue;
          layers.push(bg);
          /* rgb() は不透明。rgba() / color(... / a) は半透明なので、さらに奥を見る。 */
          if (bg.startsWith("rgb(")) break;
        }
        const cs = getComputedStyle(el);
        rows.push({ sel, text: el.textContent.trim().slice(0, 16), fontPx: parseFloat(cs.fontSize), color: cs.color, layers });
      }
    }
    return rows;
  }, TARGETS);
}

for (const scheme of ["dark", "light"] as const) {
  test(`補助テキストが 4.5:1 以上・11px 以上で読める（${scheme}・#155）`, async ({ page }) => {
    /* ルーラーは canvas に描くので、fillText の瞬間の font と fillStyle を拾う。 */
    await page.addInitScript(() => {
      const w = window as unknown as RulerLog;
      w.rulerText = [];
      const orig = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (...args) {
        if (this.canvas.closest?.(".ruler")) w.rulerText.push({ font: this.font, fill: String(this.fillStyle) });
        return orig.apply(this, args);
      };
    });
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    await load(page, [makeTone("a.wav", 150, 2), makeTone("b.wav", 300, 2)]);
    await page.getByRole("button", { name: "ドラムを追加", exact: true }).click();
    await expect(page.getByTestId("drumpanel")).toBeVisible();
    await page.getByRole("button", { name: "打ち込みを追加", exact: true }).click();
    await expect(page.locator(".rollpanel")).toBeVisible();
    /* パネル同士が重なるので、ボタンはクリック位置ではなく要素に直接押す。 */
    const press = (name: string) =>
      page.getByRole("button", { name, exact: true }).evaluate((b) => (b as HTMLElement).click());
    await press("b の移調・テンポ");
    await expect(page.getByTestId("stretchpanel")).toBeVisible();
    /* 最後に a の FX を開いて a を選択中にする（選択中ヘッダの背景が一番厳しい）。 */
    await press("a のエフェクト");
    await expect(page.getByTestId("fxpanel")).toBeVisible();
    await expect(page.getByTestId("track-head").first()).toHaveClass(/selected/);

    const rows = await collect(page);
    for (const sel of TARGETS) expect(rows.some((r) => r.sel === sel), `${sel} が見つからない`).toBe(true);
    const bad: string[] = [];
    for (const r of rows) {
      const ratio = contrast(r.color, r.layers);
      if (ratio < MIN_CONTRAST || r.fontPx < MIN_FONT_PX)
        bad.push(`${r.sel} 「${r.text}」 ${r.fontPx}px ${ratio.toFixed(2)}:1`);
    }
    expect([...new Set(bad)], "コントラスト 4.5 未満または 11px 未満の文字").toEqual([]);

    /* ルーラーの目盛り: 塗り色と --panel のコントラスト、フォントの大きさ。 */
    const calls = () => page.evaluate(() => (window as unknown as RulerLog).rulerText);
    await expect.poll(async () => (await calls()).length).toBeGreaterThan(0);
    const panel = await page.evaluate(() => getComputedStyle(document.body).getPropertyValue("--panel").trim());
    for (const c of await calls()) {
      const px = Number(c.font.match(/([\d.]+)px/)?.[1] ?? 0);
      expect(px, `ルーラーの font: ${c.font}`).toBeGreaterThanOrEqual(MIN_FONT_PX);
      expect(contrast(c.fill, [panel]), `ルーラーの色 ${c.fill} on ${panel}`).toBeGreaterThanOrEqual(MIN_CONTRAST);
    }
  });
}

/* 11px にしたことで、長いトラック名のときに新しく折り返さないこと（#155 のレビュー）。
   FX パネルの見出しの注記が3行に折れてパネルが伸びる／クリップ名が2行に折れて波形に載る、の2件。 */
const LONG = "Lead Vocal - Final Take (comped) v3";
/** main（11px 化の前）で同じ名前のときの FX パネルの高さ。これより伸ばさない。 */
const FX_PANEL_MAX_H = 315;

for (const [w, h] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`長いトラック名でも FX パネルの見出しとクリップ名が1行に収まる（${w}×${h}・#155）`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await load(page, [makeTone(`${LONG}.wav`, 220, 3), makeTone("b.wav", 330, 3)]);
    await page
      .getByRole("button", { name: `${LONG} のエフェクト`, exact: true })
      .evaluate((b) => (b as HTMLElement).click());
    const panel = page.getByTestId("fxpanel");
    await expect(panel).toBeVisible();

    /* 1行＝高さが line-height 以下。全部集めてから soft で見て、どれが折れたか一度に分かるようにする。 */
    const boxes = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".fxpanel .fx-top span, .clip .tag")).map((el) => ({
        what: `${el.classList.contains("tag") ? "クリップ名" : "FX 見出し"}「${el.textContent}」`,
        w: el.getBoundingClientRect().width,
        h: el.getBoundingClientRect().height,
        lh: parseFloat(getComputedStyle(el).lineHeight),
      })),
    );
    expect(boxes.filter((b) => b.what.startsWith("クリップ名"))).toHaveLength(2);
    /* クリップ名のチップは名前の長さぶんだけ。left と right を両方決めるとクリップ幅いっぱいに伸びる。 */
    const short = boxes.find((b) => b.what === "クリップ名「b」");
    expect.soft(short?.w ?? Infinity, "短い名前のチップの幅").toBeLessThan(40);
    for (const b of boxes) expect.soft(b.h, `${b.what} が1行（${b.lh}px）を超える`).toBeLessThanOrEqual(b.lh + 1);
    expect.soft((await panel.boundingBox())?.height ?? Infinity, "FX パネルの高さ").toBeLessThanOrEqual(FX_PANEL_MAX_H);
  });
}
