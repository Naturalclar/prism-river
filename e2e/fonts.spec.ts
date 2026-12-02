import { expect, test, type Page } from "./helpers";

/**
 * #205: E2E のフォントは Google Fonts を横取りして e2e/fonts/ のファイルで返している
 * （e2e/fonts.ts）。これが効いていないと、どの幅の検査も端末の代替フォント次第に戻る。
 * 宣言だけでなく、実際にそのフォントで描かれていることまで見る。
 */

/** 要素の直下の文字を、実際に描いたフォント（Chromium の DevTools が返す名前）。 */
async function renderedFonts(page: Page, selector: string) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
    const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
    return fonts.map((f) => ({ name: f.postScriptName, custom: f.isCustomFont }));
  } finally {
    await cdp.detach();
  }
}

test("IBM Plex / Noto Sans JP / Noto Sans Symbols 2 を手元のファイルから読み、実際にそれで描く", async ({ page }) => {
  /* 宣言した面が読み込み済みであること。`document.fonts.check` は該当する面が1つも無いと
     true を返すので、面があることも別に見る。 */
  const faces = await page.evaluate(() => {
    const families = ["IBM Plex Sans", "IBM Plex Sans Condensed", "IBM Plex Mono", "Noto Sans JP"];
    return families.map((family) => ({
      family,
      loaded: [...document.fonts].some((f) => f.family.replace(/"/g, "") === family && f.status === "loaded"),
      check: document.fonts.check(`16px "${family}"`, family === "Noto Sans JP" ? "書き出し" : "Prism"),
    }));
  });
  for (const f of faces) {
    expect(f.loaded, `${f.family} の面が読み込み済み`).toBe(true);
    expect(f.check, `${f.family} が使える`).toBe(true);
  }

  /* 実際に描いたフォント。Deck のメニューの文言は日本語（Noto Sans JP）、▾ は記号
     （Noto Sans Symbols 2）、時計の数字は Plex Mono、アプリ名は Plex Sans Condensed。
     どれも端末のフォント（isCustomFont: false）が混ざらないこと。 */
  const menu = await renderedFonts(page, "[data-testid=menu-export]");
  expect(menu.every((f) => f.custom), JSON.stringify(menu)).toBe(true);
  expect(menu.map((f) => f.name).some((n) => n.startsWith("NotoSansJP"))).toBe(true);
  const caret = await renderedFonts(page, "[data-testid=menu-export] .caret");
  expect(caret).toEqual([{ name: "NotoSansSymbols2-Regular", custom: true }]);
  const clock = await renderedFonts(page, ".clock");
  expect(clock.every((f) => f.custom), JSON.stringify(clock)).toBe(true);
  expect(clock.map((f) => f.name).some((n) => n.startsWith("IBMPlexMono"))).toBe(true);
  expect(await renderedFonts(page, ".brand h1")).toEqual([{ name: "IBMPlexSansCond-Bold", custom: true }]);

  /* 字幅も Plex のもの。1000px で4種類の文字列を測り、どれも Plex Sans の幅の ±2% に入ること。
     1つの文字列だと似た幅の書体がありうる（「W」10 字は Plex 8955px、ja の総称 sans-serif の
     Noto Sans CJK JP は 8780px で 2% しか違わない）が、4つともそろう書体は無い。手元の書体で
     測ると、Plex 以外はどれもどこかで 8% 以上ずれる（DejaVu / Liberation / FreeSans / Noto Sans /
     Inter / Fira / IPA P ゴシック / 文泉驛正黒 / Noto Sans CJK JP）。±2% は、CI の Chromium が
     字の送りを整数 px に丸める差（10 字で数 px）と、Chromium の更新で字幅が少し動く分の逃げ。
     総称 sans-serif がこの窓に入らないことも確かめ、検査が効いていることを保つ。 */
  const PLEX: Record<string, number> = { WWWWWWWWWW: 8955, "0123456789": 6000, iiiiiiiiii: 2500, mmmmmmmmmm: 8730 };
  const widths = (family: string) =>
    page.evaluate(
      ([fam, texts]) =>
        texts.map((t) => {
          const s = document.createElement("span");
          s.style.cssText = `position:absolute; white-space:nowrap; font:400 1000px ${fam}`;
          s.textContent = t;
          document.body.append(s);
          const w = s.getBoundingClientRect().width;
          s.remove();
          return w;
        }),
      [family, Object.keys(PLEX)] as const,
    );
  /** Plex Sans の幅からのずれ（いちばん大きいもの、割合）。 */
  const deviation = (ws: number[]) => Math.max(...Object.values(PLEX).map((w, i) => Math.abs(ws[i] - w) / w));
  const plex = await widths('"IBM Plex Sans"');
  expect(deviation(plex), `Plex Sans の幅 ${plex.join(" / ")}px`).toBeLessThanOrEqual(0.02);
  const fallback = await widths("sans-serif");
  expect(deviation(fallback), `代替フォント（sans-serif）の幅 ${fallback.join(" / ")}px`).toBeGreaterThan(0.04);
});
