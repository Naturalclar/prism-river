import { expect, load, makeTone, test } from "./helpers";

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
    /* 横にも縦にもはみ出していない＝切れずに全文が見えている。 */
    expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth);
    expect(m.scrollHeight).toBeLessThanOrEqual(m.clientHeight);
    expect(m.onTop).toBe(true);

    /* スクリーンリーダーにも通知される。 */
    await expect(log).toHaveAttribute("role", "status");
    await expect(page.getByRole("status")).toContainText("打ち込み 1 を追加しました");

    /* テレメトリのセルは残っている（HANDOFF の制約）。 */
    await expect(page.getByTestId("probe-trk")).toHaveText("4");
  });
}
