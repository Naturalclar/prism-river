import type { Page } from "@playwright/test";
import { expect, load, makeTone, setRange, test } from "./helpers";

/** 再生位置への追従（#154）。Zoom 最大（400px/秒）で再生しても、プレイヘッドが表示範囲から出ない。 */

/* Issue の計測と同じ画面サイズ。 */
test.use({ viewport: { width: 1440, height: 900 } });

const PPS = 70;

type Sample = { x: number; w: number; left: number; t: number };

/**
 * ms ミリ秒のあいだ毎フレーム、プレイヘッドの見た目の位置（.reel の表示領域の
 * 左端からの px）と表示幅・scrollLeft・時計を取る。transform の値ではなく
 * getBoundingClientRect で見るので、「描いた位置」と「見えている位置」のずれも拾う。
 */
async function sample(page: Page, ms: number): Promise<Sample[]> {
  return page.evaluate(
    (span) =>
      new Promise<Sample[]>((resolve) => {
        const reel = document.querySelector<HTMLElement>("[data-testid=reel]");
        const needle = document.querySelector<HTMLElement>("[data-testid=needle]");
        const clock = document.querySelector<HTMLElement>("[data-testid=clock-pos]");
        if (!reel || !needle || !clock) throw new Error("reel / needle not found");
        const out: Sample[] = [];
        const t0 = performance.now();
        const step = () => {
          const r = reel.getBoundingClientRect();
          const n = needle.getBoundingClientRect();
          const [m, s] = (clock.textContent ?? "00:00.00").split(":");
          out.push({ x: n.left - r.left - reel.clientLeft, w: reel.clientWidth, left: reel.scrollLeft, t: Number(m) * 60 + Number(s) });
          if (performance.now() - t0 < span) requestAnimationFrame(step);
          else resolve(out);
        };
        requestAnimationFrame(step);
      }),
    ms,
  );
}

function expectAllVisible(seen: Sample[]) {
  const out = seen.filter((s) => s.x < 0 || s.x > s.w - 1);
  expect(out, `表示範囲外のフレーム: ${JSON.stringify(out.slice(0, 3))}`).toEqual([]);
}

async function dragRuler(page: Page, from: number, to: number) {
  const r = await page.getByTestId("ruler").boundingBox();
  if (!r) throw new Error("ruler not found");
  const y = r.y + r.height / 2;
  await page.mouse.move(r.x + from * PPS, y);
  await page.mouse.down();
  await page.mouse.move(r.x + to * PPS, y, { steps: 8 });
  await page.mouse.up();
}

test("Zoom 最大で再生しても、プレイヘッドが表示範囲から出ない（ページ送りする）", async ({ page }) => {
  await load(page, [makeTone("f-a.wav", 440, 12), makeTone("f-b.wav", 330, 12), makeTone("f-c.wav", 220, 12)]);
  await setRange(page, "#zoom", 400);
  await page.getByRole("button", { name: "再生", exact: true }).click();

  const seen = await sample(page, 5000);
  /* 5秒 × 400px/秒 = 2000px。1画面（約1200px）を確実に越えている。 */
  expect(Math.max(...seen.map((s) => s.t))).toBeGreaterThan(4);
  expectAllVisible(seen);
  /* 追従はページ送り（Catch）なので、スクロールしたのは数回だけ。毎フレーム中央へ寄せてはいない。 */
  const pages = seen.filter((s, i) => i > 0 && s.left !== seen[i - 1].left).length;
  expect(pages).toBeGreaterThanOrEqual(1);
  expect(pages).toBeLessThanOrEqual(3);
});

test("ループで折り返して表示範囲の左へ飛んでも、プレイヘッドを見える位置へ戻す", async ({ page }) => {
  await load(page, [makeTone("f-loop.wav", 440, 8)]);
  /* 1〜5秒 は 400px/秒 で 1600px。1画面に収まらないので、区間の中でページ送りし、
     折り返しで左へ戻る両方が起きる。 */
  await dragRuler(page, 1, 5);
  await expect(page.getByTestId("log")).toContainText("ループ範囲: 1.00s – 5.00s");
  await setRange(page, "#zoom", 400);
  await page.getByRole("button", { name: "再生", exact: true }).click();

  const seen = await sample(page, 7000);
  const late = seen.findIndex((s) => s.t > 4.5);
  expect(late).toBeGreaterThanOrEqual(0);
  /* 折り返した（区間の頭 1秒 付近へ戻った）。 */
  expect(Math.min(...seen.slice(late).map((s) => s.t))).toBeLessThan(2);
  expectAllVisible(seen);
  /* 折り返しで実際に左へスクロールし直している。 */
  expect(seen.some((s, i) => i > 0 && s.left < seen[i - 1].left)).toBe(true);
});

test("手で横スクロールした先からは引き戻さず、再生し直すとプレイヘッドへ戻る", async ({ page }) => {
  await load(page, [makeTone("f-hand.wav", 440, 12)]);
  await setRange(page, "#zoom", 400);
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect.poll(async () => page.getByTestId("clock-pos").textContent()).not.toBe("00:00.00");

  /* プレイヘッド（1秒前後 = 400px 付近）よりずっと先を見に行く。 */
  const reel = page.getByTestId("reel");
  await reel.evaluate((el) => {
    el.scrollLeft = 3200;
  });
  const seen = await sample(page, 1000);
  expect(seen.every((s) => s.left === 3200)).toBe(true);

  /* 一時停止 → 再生で追従が戻り、プレイヘッドが見える位置まで戻る。 */
  await page.getByRole("button", { name: "一時停止", exact: true }).click();
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect.poll(async () => reel.evaluate((el) => el.scrollLeft)).toBeLessThan(3200);
  expectAllVisible(await sample(page, 500));
});

/* PR #180 のレビュー: 再生中の ■ は halt(true) が古い位置のままフレームを出してから
   頭へ戻すので、「位置が飛んだ」と判定されず、表示がページ送りした先に残っていた。 */
test("ページ送りした後に再生中の ■ を押すと、頭へ戻ったプレイヘッドが表示範囲に入る", async ({ page }) => {
  await load(page, [makeTone("f-s-a.wav", 440, 12), makeTone("f-s-b.wav", 330, 12), makeTone("f-s-c.wav", 220, 12)]);
  await setRange(page, "#zoom", 400);
  await page.getByRole("button", { name: "再生", exact: true }).click();
  const reel = page.getByTestId("reel");
  /* 1回ページ送りされるまで待つ（約3秒）。 */
  await expect.poll(async () => reel.evaluate((el) => el.scrollLeft), { timeout: 8000 }).toBeGreaterThan(0);

  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(page.getByTestId("clock-pos")).toHaveText("00:00.00");
  await expect.poll(async () => reel.evaluate((el) => el.scrollLeft)).toBe(0);
  expectAllVisible(await sample(page, 300));
});

test("手で先を見ている間に一時停止しても、プレイヘッドへ引き戻さない", async ({ page }) => {
  await load(page, [makeTone("f-p.wav", 440, 12)]);
  await setRange(page, "#zoom", 400);
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect.poll(async () => page.getByTestId("clock-pos").textContent()).not.toBe("00:00.00");
  const reel = page.getByTestId("reel");
  await reel.evaluate((el) => {
    el.scrollLeft = 3200;
  });
  await page.getByRole("button", { name: "一時停止", exact: true }).click();
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
  const seen = await sample(page, 500);
  expect(seen.every((s) => s.left === 3200)).toBe(true);
});

/* #232: トラックが 0 本の録音は再生ではないので、追従が止まっていた。録音だけの
   あいだもプレイヘッドは録っている所を指し、表示範囲から出ない。 */
test("トラックが 0 本の録音中も、プレイヘッドを追ってページ送りする", async ({ page }) => {
  await setRange(page, "#zoom", 400);
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");

  const seen = await sample(page, 5000);
  expect(Math.max(...seen.map((s) => s.t))).toBeGreaterThan(4);
  expectAllVisible(seen);
  expect(seen.some((s) => s.left > 0)).toBe(true);

  /* 止めると、録り始めた位置（頭）を見せに戻る。 */
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("clock-pos")).toHaveText("00:00.00");
  await expect.poll(async () => page.getByTestId("reel").evaluate((el) => el.scrollLeft)).toBe(0);
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
});
