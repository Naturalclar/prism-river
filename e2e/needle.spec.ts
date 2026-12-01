import type { Page } from "@playwright/test";
import { expect, load, makeTone, test } from "./helpers";

/**
 * 縦スクロールしてもプレイヘッドが見えているレーンを貫く（#183）。
 * 以前は .needle が .reel のスクロール内容と一緒に上へ流れ、下のレーンには
 * プレイヘッドが描かれなかった。
 */

/* Issue の 確認方法 と同じ画面サイズ。10本でレーンが表示範囲に収まらない。 */
test.use({ viewport: { width: 1440, height: 700 } });

type Span = { top: number; bottom: number; viewTop: number; viewBottom: number; rulerBottom: number; scrollTop: number };

/** プレイヘッドの矩形と、.reel の表示範囲（スクロールバーを除く client 領域）を画面座標で取る。 */
async function spans(page: Page, frames: number): Promise<Span[]> {
  return page.evaluate(
    (n) =>
      new Promise<Span[]>((resolve) => {
        const reel = document.querySelector<HTMLElement>("[data-testid=reel]");
        const needle = document.querySelector<HTMLElement>("[data-testid=needle]");
        const ruler = document.querySelector<HTMLElement>("[data-testid=ruler]");
        if (!reel || !needle || !ruler) throw new Error("reel / needle / ruler not found");
        const out: Span[] = [];
        const step = () => {
          const r = reel.getBoundingClientRect();
          const nd = needle.getBoundingClientRect();
          const viewTop = r.top + reel.clientTop;
          out.push({
            top: nd.top,
            bottom: nd.bottom,
            viewTop,
            viewBottom: viewTop + reel.clientHeight,
            rulerBottom: ruler.getBoundingClientRect().bottom,
            scrollTop: reel.scrollTop,
          });
          if (out.length < n) requestAnimationFrame(step);
          else resolve(out);
        };
        requestAnimationFrame(step);
      }),
    frames,
  );
}

/* 表示範囲の上端（ルーラーの三角マーカーが見える位置）から下端まで重なっている。 */
function expectSpansView(seen: Span[]) {
  const bad = seen.filter((s) => s.top > s.viewTop + 1 || s.bottom < s.viewBottom - 1);
  expect(bad, `表示範囲を覆っていないフレーム: ${JSON.stringify(bad.slice(0, 3))}`).toEqual([]);
  /* マーカーはルーラー（sticky）の中に見えている。 */
  for (const s of seen) expect(s.top).toBeLessThan(s.rulerBottom);
}

async function load10(page: Page) {
  const files = Array.from({ length: 10 }, (_, i) => makeTone(`n-${i}.wav`, 220 + i * 40, 6));
  await load(page, files);
  const reel = page.getByTestId("reel");
  /* 前提: 縦にスクロールできるだけのレーンがある。 */
  const room = await reel.evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(room).toBeGreaterThan(300);
  return reel;
}

test("一番下まで縦スクロールしても、プレイヘッドが表示範囲の上端から下端まで重なる", async ({ page }) => {
  const reel = await load10(page);
  await reel.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect.poll(() => reel.evaluate((el) => el.scrollTop)).toBeGreaterThan(300);
  expectSpansView(await spans(page, 3));
});

test("再生中・縦スクロールの途中でも、プレイヘッドが表示範囲を貫く", async ({ page }) => {
  const reel = await load10(page);
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect(page.getByTestId("clock-pos")).not.toHaveText("00:00.00");
  const max = await reel.evaluate((el) => el.scrollHeight - el.clientHeight);
  /* 縦スクロールの途中（1/3・1/2）と一番下で、再生中の20フレームを見る。 */
  const at = async (top: number) => {
    await reel.evaluate((el, v) => {
      el.scrollTop = v;
    }, top);
    const seen = await spans(page, 20);
    expect(seen.every((s) => Math.abs(s.scrollTop - top) <= 1)).toBe(true);
    expectSpansView(seen);
  };
  await at(Math.round(max / 3));
  await at(Math.round(max / 2));
  await at(max);
  /* 横の位置は再生に合わせて動いたまま（transform は毎フレーム書き換わる）。 */
  const x0 = await page.getByTestId("needle").evaluate((el) => el.getBoundingClientRect().left);
  await page.waitForTimeout(300);
  const x1 = await page.getByTestId("needle").evaluate((el) => el.getBoundingClientRect().left);
  expect(x1).toBeGreaterThan(x0);
});
