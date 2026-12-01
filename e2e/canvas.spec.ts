import { expect, load, makeTone, setRange, test, tilePixelSum } from "./helpers";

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

/* トラックが画面に収まらないと、レーンだけが縦にスクロールしてヘッダ列が
   取り残され、下のトラックのヘッダに届かなくなる回帰（#149）。 */
test("縦スクロールしてもトラックヘッダとレーンの行がずれない", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const names = ["vocal", "bass", "guitar", "keys", "pad", "perc", "strings", "brass"];
  await load(page, names.map((n, i) => makeTone(`${n}.wav`, 220 + i * 55, 1)));
  const reel = page.getByTestId("reel");

  /* 各行の top を [ヘッダ, レーン] で並べる。 */
  const rows = () =>
    page.evaluate(() => {
      const [heads, lanes] = ["track-head", "lane"].map((id) =>
        [...document.querySelectorAll(`[data-testid=${id}]`)].map((el) =>
          Math.round(el.getBoundingClientRect().top),
        ),
      );
      return { heads, lanes };
    });

  /* 前提: 8本は縦に収まらず、レーンがスクロールできる。 */
  const overflow = await reel.evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(overflow).toBeGreaterThan(0);

  /* レーンを一番下まで送る。全行でヘッダとレーンの top が一致する。 */
  await reel.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  /* 同期はスクロールイベント経由なので、ずれ（ヘッダ − レーン）が全行 0 になるのを待つ。 */
  const drift = async () => {
    const r = await rows();
    return r.heads.map((h, i) => h - (r.lanes[i] ?? Number.NaN));
  };
  await expect.poll(drift).toEqual(Array(8).fill(0));
  const bottom = await rows();
  expect(bottom.heads).toHaveLength(8);
  expect(bottom.heads).toEqual(bottom.lanes);
  /* 最後のトラックのヘッダが画面内にある（辿り着ける）。 */
  await expect(page.getByTestId("track-head").last()).toBeInViewport();

  /* 一番上に戻してから、ヘッダ列の上でホイールを回してもスクロールする。 */
  await reel.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect.poll(drift).toEqual(Array(8).fill(0));
  const head = page.getByTestId("track-head").first();
  const box = await head.boundingBox();
  if (!box) throw new Error("track-head has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => reel.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect.poll(drift).toEqual(Array(8).fill(0));
});
