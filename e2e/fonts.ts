/**
 * E2E と OGP 生成で、Web フォントを手元のファイル（e2e/fonts/）に固定する（#205）。
 *
 * アプリは Google Fonts から IBM Plex を読む（index.html。これは変えない＝案 A）。
 * テストでは Google Fonts への要求を `route` で横取りし、同じ名前のフォントを
 * e2e/fonts/ の woff2 から返す。プロキシの奥で Google Fonts の応答が固まって goto が
 * タイムアウトする問題（以前はフォント取得を遮断して避けていた）も起きないうえ、
 * 手元と CI で字幅が同じになる。
 *
 * このファイルは `pnpm ogp`（scripts/ogp/generate.mjs）からも Node の型除去で直接
 * 読むので、型だけの import 以外は node: の組み込みしか使わない。
 */
import { readFileSync } from "node:fs";
import type { BrowserContext, Page, Route } from "@playwright/test";

/** 横取りした応答の中だけで使う URL。実在しないパスなので本物の gstatic と混ざらない。 */
const BASE = "https://fonts.gstatic.com/prism-river-e2e/";
const DIR = new URL("./fonts/", import.meta.url);

/* Google Fonts（と fontsource）の latin サブセットの範囲。本番の CSS と同じ範囲で
   Plex を当てるので、この範囲外の文字（→ や ● など）は本番と同じく次のフォントへ落ちる。
   テストでは、その先も固定したフォント（下の日本語・記号の面）で受けるが、どれにも字形が無い
   文字はテストでも端末のフォントで描かれ、手元と CI で幅が揺れうる。今の UI だと → ↔ ≈ ≤ ≥ ♪ ♯ ─
   など（ほぼログの文言）と、latin-ext に当たる U+0100〜1FFF の文字（Plex の latin-ext は置いて
   いないうえ、Noto Sans JP の japanese サブセットにも無い）。幅を決めるラベルには使わないこと。 */
const LATIN =
  "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
/* 記号（矢印・図形・ディングバット）の範囲。Deck のメニューの ▾ やパネルを閉じる ✕ は
   Plex にも Noto Sans JP にも無く、このままだと端末の記号フォントで描かれて幅が揺れる。 */
const SYMBOLS = "U+2000-2BFF";
/* 日本語の面は ASCII と記号の範囲に掛けない。ASCII に掛けると `document.fonts.check('12px "IBM Plex Sans"')`
   が日本語の面の読み込みまで待つことになり、Plex だけの確認にならない。記号の範囲は Plex の
   latin（2000〜206F など）と重なるが、同じ family の面は後に宣言したものから当たるので、
   Plex を最後に宣言して、Plex に字形がある字は Plex で描く。 */
const JAPANESE = "U+0100-1FFF,U+2C00-10FFFF";

type Face = { family: string; weight: string; file: string; range: string };

/** index.html が Google Fonts に頼んでいる太さ（Plex）と、日本語が実際に使う太さ（400 / 500 / 600）。 */
const PLEX: [family: string, slug: string, weights: number[]][] = [
  ["IBM Plex Sans", "ibm-plex-sans", [400, 500, 600]],
  ["IBM Plex Sans Condensed", "ibm-plex-sans-condensed", [600, 700]],
  ["IBM Plex Mono", "ibm-plex-mono", [400, 500]],
];
const JP_WEIGHTS = [400, 500, 600];

/*
 * 日本語（Noto Sans JP）と記号（Noto Sans Symbols 2）は、次の family 名すべてに足す。
 * - IBM Plex 3書体: Plex の面は latin の範囲だけなので、日本語の文字は同じ family の
 *   Noto の面で描かれる。Condensed / Mono のスタック（`"IBM Plex Sans Condensed",sans-serif`
 *   など）には日本語フォントの名前が無く、そのままだと日本語は総称 sans-serif、つまり
 *   OS 任せになるため、Plex の名前に足しておくのがいちばん確実。
 * - "Hiragino Sans": 本文のスタックは Plex の次に Hiragino Sans を挙げる。Mac で走らせると
 *   Plex に無い文字（→ など）を端末の Hiragino が拾ってしまうので、同じ名前の @font-face で
 *   端末のフォントを覆い隠す（@font-face は同名のローカルフォントより優先される）。
 * - "Noto Sans JP": スタックに名前があるので、端末に入っている Noto ではなくこのファイルにする。
 *
 * Chromium は、まず太さ（と字形）で family の中の「同じ記述子の面の組」を1つ選び、その組の中で
 * unicode-range によって文字ごとに面を使い分ける。そのため:
 * - 日本語と記号の面は、Plex の太さとまったく同じ太さで宣言する。Plex に無い太さ（Condensed の
 *   400 など）を足すと、その太さを頼んだ要素の英字が Plex の 600 ではなく総称フォントに落ちる。
 *   日本語の太さが無い所（Condensed の 700）は、いちばん近い 600 のファイルを当てる。
 * - `font-weight:100 900` のような範囲で1つにまとめた面は、どの太さの組にも入らず使われない。
 */
const JP_FAMILIES: [family: string, weights: number[], plexSlug?: string][] = [
  ...PLEX.map(([family, slug, weights]): [string, number[], string] => [family, weights, slug]),
  ["Hiragino Sans", JP_WEIGHTS],
  ["Noto Sans JP", JP_WEIGHTS],
];
/** その太さに使う日本語のファイル（同じか細い側でいちばん近い太さ）。 */
const jpWeight = (w: number) => Math.max(...JP_WEIGHTS.filter((j) => j <= w), JP_WEIGHTS[0]);

const FACES: Face[] = JP_FAMILIES.flatMap(([family, weights, slug]) =>
  weights.flatMap((w) => [
    /* Symbols 2 は 400 しか無いので、同じファイルを太さごとに宣言する。 */
    { family, weight: String(w), file: "noto-sans-symbols-2-symbols-400-normal.woff2", range: SYMBOLS },
    { family, weight: String(w), file: `noto-sans-jp-japanese-${jpWeight(w)}-normal.woff2`, range: JAPANESE },
    ...(slug ? [{ family, weight: String(w), file: `${slug}-latin-${w}-normal.woff2`, range: LATIN }] : []),
  ]),
);

/** Google Fonts の CSS の代わりに返すスタイルシート。どの family を頼まれても全部入りを返す。 */
export const FONT_CSS = FACES.map(
  (f) => `@font-face{font-family:"${f.family}";font-style:normal;font-weight:${f.weight};font-display:block;src:url(${BASE}${f.file}) format("woff2");unicode-range:${f.range}}`,
).join("\n");

/** 固定した family と、`document.fonts.load` でまとめて読ませるための指定。 */
export const PINNED_FONTS: string[] = [
  ...PLEX.flatMap(([family, , weights]) => weights.map((w) => `${w} 16px "${family}"`)),
  ...JP_WEIGHTS.map((w) => `${w} 16px "Noto Sans JP"`),
];

const cache = new Map<string, Buffer>();
function fontFile(name: string): Buffer | null {
  if (!/^[a-z0-9-]+\.woff2$/.test(name)) return null;
  let buf = cache.get(name);
  if (!buf) {
    try {
      buf = readFileSync(new URL(name, DIR));
    } catch {
      return null;
    }
    cache.set(name, buf);
  }
  return buf;
}

async function handle(route: Route) {
  const url = route.request().url();
  if (url.startsWith("https://fonts.googleapis.com/")) {
    await route.fulfill({ status: 200, contentType: "text/css; charset=utf-8", body: FONT_CSS });
    return;
  }
  const body = url.startsWith(BASE) ? fontFile(url.slice(BASE.length)) : null;
  if (!body) {
    /* 想定外の gstatic への要求は外へ出さない（出すとプロキシで固まりうる）。手元のファイルを
       指しているのに読めないときは、どのファイルかを出してから断る。 */
    if (url.startsWith(BASE)) console.error(`[e2e/fonts] ${url.slice(BASE.length)} を e2e/fonts/ から読めません`);
    await route.abort();
    return;
  }
  /* @font-face の取得は CORS なので、別オリジンから返す体裁に合わせて許可ヘッダを付ける。 */
  await route.fulfill({ status: 200, contentType: "font/woff2", headers: { "access-control-allow-origin": "*" }, body });
}

/** コンテキスト（またはページ）の Google Fonts への要求を、手元のフォントで返すようにする。 */
export async function pinFonts(target: BrowserContext | Page) {
  /* ファイルが欠けていると、ブラウザ側では「NetworkError」としか出ず、全 spec が理由の分からない
     失敗になる。横取りを掛ける前に全部そろっているかを見て、欠けたファイル名で止める。 */
  const missing = [...new Set(FACES.map((f) => f.file))].filter((name) => !fontFile(name));
  if (missing.length) {
    throw new Error(`e2e/fonts/ にフォントがありません: ${missing.join(", ")}（e2e/fonts/README.md を参照）`);
  }
  await target.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, handle);
}

/**
 * 固定したフォントを全部読み終えるまで待つ。読み込み前に測ると代替フォントの字幅になるので、
 * 開いた直後・再読み込みの直後に呼ぶ。後から現れる文字（メニューの中など）の面も先に読む。
 */
export async function fontsReady(page: Page) {
  await page.evaluate(async (fonts) => {
    await Promise.all(fonts.map((f) => document.fonts.load(f, "Aa0あ亜●")));
    await document.fonts.ready;
  }, PINNED_FONTS);
}
