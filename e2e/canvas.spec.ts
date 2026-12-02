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

const SIX = EIGHT.slice(0, 6);

/* 最下段のヘッダの3つ目のバスのボタン（bus-keys）に scrollIntoView({block:"center"}) を当てる（Tab での
   フォーカスや Playwright の click() が見える位置へ送るのと同じ動き）。返すのは、
   その直後（同期前）の .rack-list.scrollTop と .reel の最大 scrollTop、ボタンの top の
   直後と同期が落ち着いた後の値。 */
async function bottomBusIntoView(page: Page) {
  return page.evaluate(async () => {
    const list = document.querySelector<HTMLElement>(".rack-list")!;
    const reel = document.querySelector<HTMLElement>("[data-testid=reel]")!;
    const buttons = document.querySelectorAll<HTMLElement>("[data-testid=bus-keys]");
    const button = buttons[buttons.length - 1];
    /* page.evaluate の中はブラウザで動くので、外のスコープには出せない。 */
    // oxlint-disable-next-line consistent-function-scoping
    const frames = async (n: number) => {
      for (let i = 0; i < n; i++) {
        /* 1フレームずつ順に待つのが目的なので、並列にはできない。 */
        // oxlint-disable-next-line no-await-in-loop
        await new Promise((r) => requestAnimationFrame(r));
      }
    };
    /* 直前の操作（click の自動スクロールなど）で積まれた scroll イベントを先に流しておく。
       残っていると scrollIntoView の後に古い .reel の値でヘッダ列が書き戻される。 */
    await frames(3);
    button.scrollIntoView({ block: "center" });
    const listTop = list.scrollTop;
    const reelMax = reel.scrollHeight - reel.clientHeight;
    const before = button.getBoundingClientRect().top;
    /* scroll イベント → 同期の往復が済むまで数フレーム待つ。 */
    await frames(10);
    const after = button.getBoundingClientRect().top;
    return { listTop, reelMax, jump: Math.abs(after - before), reelTop: reel.scrollTop, settled: list.scrollTop };
  });
}

/* ヘッダ列の末尾余白が固定 140px だと、仮レーンが無いときにヘッダ列だけが .reel より
   深く送れ、下のヘッダの部品へ送ったとたん同期で引き戻されて百数十 px 跳ぶ回帰（#207）。 */
test("下のヘッダの部品へ送っても、ヘッダ列が .reel より深く送られず部品が跳ばない", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await load(page, SIX.map((n, i) => makeTone(`${n}.wav`, 220 + i * 55, 1)));
  const reel = page.getByTestId("reel");

  const check = async (label: string) => {
    await reel.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect.poll(() => rowDrift(page)).toEqual(Array(6).fill(0));
    const r = await bottomBusIntoView(page);
    /* 前提: 一番下まで送らないと見えない（送りが要る）。 */
    expect(r.reelMax, `${label}: .reel が縦に送れる`).toBeGreaterThan(0);
    expect(r.listTop, `${label}: ヘッダ列が .reel の最大を超えない`).toBeLessThanOrEqual(r.reelMax + 1);
    expect(r.jump, `${label}: 同期の後に部品が動かない`).toBeLessThanOrEqual(1);
    expect(Math.abs(r.reelTop - r.settled), `${label}: 同期後に揃っている`).toBeLessThanOrEqual(1);
    await expect.poll(() => rowDrift(page)).toEqual(Array(6).fill(0));
  };

  await check("パネル無し");

  /* ドック（#206）にパネルを開くとタイムラインが低くなり、送りが増える。 */
  await page.getByRole("button", { name: "vocal のエフェクト", exact: true }).click();
  await expect(page.getByTestId("fxpanel")).toBeVisible();
  await check("FX を開いた状態");
  await page.getByRole("button", { name: "vocal のエフェクト", exact: true }).click();
  await expect(page.getByTestId("fxpanel")).toHaveCount(0);

  /* 録音中はヘッダの無い仮レーンのぶん .reel が深くなる。余白もそのぶん伸びる。 */
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("rec-lane")).toBeVisible();
  await check("録音中");
  /* 一番下まで送れば、仮レーンまで見える（余白が足りている）。 */
  await reel.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect
    .poll(() => reel.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
    .toBeLessThanOrEqual(1);
  await expect(page.getByTestId("rec-lane")).toBeInViewport({ ratio: 1 });
  await expect.poll(() => rowDrift(page)).toEqual(Array(6).fill(0));
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(7, { timeout: 10_000 });
});
