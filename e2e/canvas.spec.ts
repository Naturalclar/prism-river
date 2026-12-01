import { expect, load, makeTone, type Page, setRange, test, tilePixelSum } from "./helpers";

/** 波形とルーラーの canvas 描画（タイル分割・テーマ追従）。 */

/* 全幅 1 枚の canvas は一辺上限（Chromium 65535 デバイス px）を超えると
   黙って白紙になる回帰。170秒 × 400px/s = 68,000px で上限を踏む。 */
test("長尺トラックを高ズームにしても波形が消えない", async ({ page }) => {
  await load(page, [makeTone("long.wav", 440, 170)]);
  await setRange(page, "#zoom", 400);

  /* クリップはタイルに割られ、各タイルは上限に収まる幅（8192px 以下）。 */
  const widths = await page
    .locator("[data-testid=clip] canvas")
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
  expect(widths.length).toBeGreaterThan(1);
  expect(Math.max(...widths)).toBeLessThanOrEqual(8192);
  /* タイルを合わせるとクリップ全幅（約 170s × 400px/s。デコード時の
     リサンプルで数 px ずれることがある）を隙間なく覆っている。 */
  const clipW = await page
    .getByTestId("clip")
    .evaluate((el) => el.getBoundingClientRect().width);
  expect(Math.round(widths.reduce((a, b) => a + b, 0))).toBe(Math.round(clipW));
  expect(clipW).toBeGreaterThan(65535);

  /* 見えている先頭タイルに波形が描かれる。 */
  await expect.poll(() => tilePixelSum(page, 0), { timeout: 5000 }).toBeGreaterThan(0);

  /* スクロールで入ってきたタイルも描かれる。 */
  await page.getByTestId("reel").evaluate((el) => {
    el.scrollLeft = 40000;
  });
  const mid = Math.floor(40100 / 8192);
  await expect.poll(() => tilePixelSum(page, mid), { timeout: 5000 }).toBeGreaterThan(0);
});

/* テーマ切り替えでルーラーの目盛り色が旧テーマのまま残る回帰。 */
test("テーマを切り替えるとルーラーが描き直される", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const tile = page.locator("[data-testid=ruler] canvas").first();
  const shot = () => tile.evaluate((el) => (el as HTMLCanvasElement).toDataURL());
  /* 初回描画（未描画タイルは width=0 で "data:," になる）を待つ。 */
  await expect.poll(shot, { timeout: 5000 }).not.toBe("data:,");
  const dark = await shot();
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(shot, { timeout: 5000 }).not.toBe(dark);
});

/* 各行の「ヘッダの top − レーンの top」。全行 0 ならヘッダ列とレーンが揃っている（#149）。 */
async function rowDrift(page: Page): Promise<number[]> {
  const { heads, lanes } = await page.evaluate(() => {
    const [h, l] = ["track-head", "lane"].map((id) =>
      [...document.querySelectorAll(`[data-testid=${id}]`)].map((el) =>
        Math.round(el.getBoundingClientRect().top),
      ),
    );
    return { heads: h, lanes: l };
  });
  return heads.map((h, i) => h - (lanes[i] ?? Number.NaN));
}

const EIGHT = ["vocal", "bass", "guitar", "keys", "pad", "perc", "strings", "brass"];

/* トラックが画面に収まらないと、レーンだけが縦にスクロールしてヘッダ列が
   取り残され、下のトラックのヘッダに届かなくなる回帰（#149）。 */
test("縦スクロールしてもトラックヘッダとレーンの行がずれない", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await load(page, EIGHT.map((n, i) => makeTone(`${n}.wav`, 220 + i * 55, 1)));
  const reel = page.getByTestId("reel");
  const aligned = Array(8).fill(0);

  /* 前提: 8本は縦に収まらず、レーンがスクロールできる。 */
  const overflow = await reel.evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(overflow).toBeGreaterThan(0);

  /* レーンを一番下まで送る。同期はスクロールイベント経由なので、全行のずれが 0 になるのを待つ。 */
  await reel.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect.poll(() => rowDrift(page)).toEqual(aligned);
  /* 最後のトラックのヘッダが画面内にある（辿り着ける）。 */
  await expect(page.getByTestId("track-head").last()).toBeInViewport();

  /* 一番上に戻してから、ヘッダ列の上でホイールを回してもスクロールする。 */
  await reel.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect.poll(() => rowDrift(page)).toEqual(aligned);
  const head = page.getByTestId("track-head").first();
  const box = await head.boundingBox();
  if (!box) throw new Error("track-head has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => reel.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect.poll(() => rowDrift(page)).toEqual(aligned);
});

/* 録音中はヘッダの無い仮レーン（#63）が1本増え、.reel だけが LANE_H ぶん深くなる。
   ヘッダ列の末尾余白（.rack-list::after）が足りないと、一番下で行がずれる（#149）。 */
test("録音中の仮レーンが出ていても、一番下までスクロールして行がずれない", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await load(page, EIGHT.map((n, i) => makeTone(`${n}.wav`, 220 + i * 55, 1)));
  const reel = page.getByTestId("reel");

  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("rec-lane")).toBeVisible();

  await reel.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  /* 本当に一番下まで送れている。余白が足りないと、頭打ちになったヘッダ列の
     scroll 同期で .reel が LANE_H ぶん引き戻され、仮レーンが画面外に残る。 */
  await expect
    .poll(() => reel.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
    .toBeLessThanOrEqual(1);
  await expect(page.getByTestId("rec-lane")).toBeInViewport({ ratio: 1 });
  await expect.poll(() => rowDrift(page)).toEqual(Array(8).fill(0));

  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(9, { timeout: 10_000 });
});
