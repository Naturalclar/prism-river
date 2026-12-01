import { expect, load, makeTone, test, type Page } from "./helpers";

/**
 * 下段のログ（#150）。操作結果も失敗もここにしか出ないので、どの幅でも
 * 画面内に収まって全文が読めることを見る。以前はテレメトリ10セル（約1040px）の
 * 右隣に置いていたため、1024px 以下では丸ごと画面外、1440px でも `…` で切れていた。
 */
for (const width of [390, 1024, 1440]) {
  test(`幅 ${width}px でログが画面内に収まり全文が読める`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await load(page, [
      makeTone("logA.wav", 440, 1),
      makeTone("logB.wav", 330, 1),
      makeTone("logC.wav", 220, 1),
    ]);
    await page.getByRole("button", { name: "打ち込みを追加", exact: true }).click();

    const log = page.getByTestId("log");
    await expect(log).toContainText("格子を押すと音が置けます。");

    const m = await log.evaluate((el) => {
      const r = el.getBoundingClientRect();
      /* 開いたピアノロールがログに被さっていないか（中央の点で当たり判定）。 */
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return {
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        vw: document.documentElement.clientWidth,
        vh: window.innerHeight,
        onTop: hit !== null && el.contains(hit),
      };
    });
    expect(m.left).toBeGreaterThanOrEqual(0);
    expect(m.right).toBeLessThanOrEqual(m.vw);
    expect(m.top).toBeGreaterThanOrEqual(0);
    expect(m.bottom).toBeLessThanOrEqual(m.vh);
    /* 短い文なので、横にも縦にもはみ出していない＝切れずに全文が見えている。 */
    expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth);
    expect(m.scrollHeight).toBeLessThanOrEqual(m.clientHeight);
    expect(m.onTop).toBe(true);

    /* スクリーンリーダーにも通知される。TS パネル等も role="status" を持つので、
       getByRole ではなくログ自体の属性を見る。 */
    await expect(log).toHaveAttribute("role", "status");

    /* テレメトリのセルは残っている（HANDOFF の制約）。 */
    await expect(page.getByTestId("probe-trk")).toHaveText("4");
  });
}

/** 下段とタイムラインの高さ。 */
async function heights(page: Page) {
  return page.evaluate(() => ({
    foot: document.querySelector(".foot")!.getBoundingClientRect().height,
    stage: document.querySelector(".stage")!.getBoundingClientRect().height,
  }));
}

/*
 * 対応外ファイルの一覧のように長さに上限がない文でも、下段は3行ぶんで止まり、
 * タイムラインを潰さない。残りはログの中をスクロールして読める（#150）。
 */
for (const [width, height] of [[390, 844], [1280, 720]] as const) {
  test(`幅 ${width}px で長いメッセージでも下段の高さが頭打ちになる`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await load(page, [makeTone("logA.wav", 440, 1)]);
    const before = await heights(page);

    const names = Array.from({ length: 12 }, (_, i) => `とても長い名前の対応外ファイル_${String(i).padStart(2, "0")}_memo.txt`);
    await page.setInputFiles(
      "[data-testid=picker]",
      names.map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from("not audio") })),
    );
    const log = page.getByTestId("log");
    await expect(log).toContainText(names[11]);

    const after = await heights(page);
    /* 3行（11.5px × 1.5 × 3 + 上下 10px + 罫線）＝約 63px。1行時からの伸びはそれ以下。 */
    expect(after.foot - before.foot).toBeLessThanOrEqual(40);
    expect(after.stage).toBeGreaterThanOrEqual(before.stage - 40);

    /* 収まらない分はログの中のスクロールで最後まで読める。 */
    const m = await log.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      const r = el.getBoundingClientRect();
      return {
        overflowY: getComputedStyle(el).overflowY,
        atEnd: Math.abs(el.scrollTop + el.clientHeight - el.scrollHeight) <= 1,
        scrolls: el.scrollHeight > el.clientHeight,
        bottom: r.bottom,
        vh: window.innerHeight,
      };
    });
    expect(m.scrolls).toBe(true);
    expect(m.overflowY).toBe("auto");
    expect(m.atEnd).toBe(true);
    expect(m.bottom).toBeLessThanOrEqual(m.vh);
  });
}
