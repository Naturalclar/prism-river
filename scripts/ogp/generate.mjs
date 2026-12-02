/**
 * OGP 画像（public/ogp.png）を作る（#69）。
 *
 *   pnpm ogp
 *
 * scripts/ogp/template.html を 1200x630 で開いてスクリーンショットを撮るだけ。
 * 外部の画像素材は持ち込まず、波形もトラックもテンプレート側の CSS で描く
 * （このリポジトリはドラム音源も合成で作って「増えるバイト数はゼロ」を通している）。
 *
 * 生成物はコミットする。ビルドのたびにブラウザを起動するのは重く、CI に
 * ブラウザ依存を増やすことになるため、再生成は手で叩く運用にしている。
 *
 * ブラウザは Playwright のもの（E2E で既に入っている）。別の Chromium を
 * 使うなら CHROMIUM_PATH で指す。
 *
 * フォントは E2E と同じく、Google Fonts への要求を e2e/fonts/ のファイルで返す（#205）。
 * 外へ取りに行くとプロキシの奥で応答が固まりうるうえ、取れなければ端末の代替フォントで
 * 撮れてしまう。e2e/fonts.ts は Node（22.18 以上）の型除去でそのまま読む。
 */
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/* e2e/fonts.ts は TypeScript のまま読む。型除去が既定で効くのは Node 22.18 から（それより前は
   .ts の import が分かりにくい構文エラーで落ちる）ので、先に版を確かめてから読み込む。 */
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`pnpm ogp には Node 22.18 以上が要ります（今は ${process.versions.node}）。`);
  process.exit(1);
}
const { fontsReady, pinFonts } = await import("../../e2e/fonts.ts");

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");

/** OGP の推奨サイズ。template.html の body と一致させること。 */
const WIDTH = 1200;
const HEIGHT = 630;

const OUT = join(ROOT, "public", "ogp.png");

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
});
try {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
  await pinFonts(page);
  await page.goto(pathToFileURL(join(HERE, "template.html")).href);
  /* Web フォントが乗る前に撮ると、字面が別物になる。 */
  await fontsReady(page);
  /* 固定したフォントで撮れていること。取れていなければ代替フォントの絵をコミットしてしまう。 */
  const ok = await page.evaluate(() =>
    ["IBM Plex Sans", "IBM Plex Sans Condensed", "IBM Plex Mono", "Noto Sans JP"].every((family) =>
      [...document.fonts].some((f) => f.family.replace(/"/g, "") === family && f.status === "loaded"),
    ),
  );
  if (!ok) throw new Error("e2e/fonts/ のフォントを読み込めませんでした");
  mkdirSync(dirname(OUT), { recursive: true });
  await page.screenshot({ path: OUT });
  console.log(`wrote ${OUT} (${WIDTH}x${HEIGHT})`);
} finally {
  await browser.close();
}
