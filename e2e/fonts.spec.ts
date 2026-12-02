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

  /* 字幅も Plex のもの。「W」は Plex Sans だけ幅が離れている字で、1000px の「W」10 字は
     Plex Sans で 8955px、代替になりうる書体は 8260px（Fira Sans）〜 9888px（DejaVu Sans）、
     Liberation Sans / Arial / Helvetica は 9438px と 5% 以上離れている。CI の Chromium は字の
     送りを整数 px に丸め（10 字で数 px）、Chromium の更新でも字幅が少し動きうるので、±2% を許す。
     代替フォントの幅がこの窓に入らないことも確かめ、検査が効いていることを保つ。 */
  const PLEX_W = 8955;
  const near = (w: number) => Math.abs(w - PLEX_W) <= PLEX_W * 0.02;
  const [plex, fallback] = await page.evaluate(() => {
    const s = document.createElement("span");
    s.style.cssText = 'position:absolute; white-space:nowrap; font:400 1000px "IBM Plex Sans"';
    s.textContent = "WWWWWWWWWW";
    document.body.append(s);
    const a = s.getBoundingClientRect().width;
    s.style.fontFamily = "sans-serif";
    const b = s.getBoundingClientRect().width;
    s.remove();
    return [a, b];
  });
  expect(near(plex), `Plex Sans の「W」10 字の幅 ${plex}px（期待 ${PLEX_W}px ±2%）`).toBe(true);
  expect(near(fallback), `代替フォント（sans-serif）の幅 ${fallback}px が Plex の窓に入っている`).toBe(false);
});
