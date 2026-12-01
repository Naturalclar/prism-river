import type { Page } from "@playwright/test";
import { expect, load, makeTone, test } from "./helpers";

/**
 * トラックヘッダの並び（#161）。名前を 1 行に分けたので、長めの名前でも
 * 切れずに読め、ドラム / 打ち込みの追加ボタンと「移調 +12」が並んでも
 * ボタンが折り返したりヘッダからはみ出したりしないこと、ヘッダの高さが
 * レーンと同じ LANE_H（110px）のままであることを見る。
 */

/** 移調・テンポパネルから +12 半音を適用する。 */
async function transposeUp12(page: Page, name: string) {
  await page.getByRole("button", { name: `${name} の移調・テンポ`, exact: true }).click();
  await expect(page.getByTestId("stretchpanel")).toBeVisible();
  await page.getByTestId("stretch-pitch").press("End");
  await page.getByRole("button", { name: "このキーを適用" }).click();
  await expect(page.getByRole("button", { name: `${name} の移調・テンポ`, exact: true })).toHaveText(
    "移調 +12",
    { timeout: 30_000 },
  );
  /* パネルは閉じておく（下のヘッダを覆わないように）。 */
  await page.getByRole("button", { name: "ストレッチを閉じる" }).click();
  await expect(page.getByTestId("stretchpanel")).toHaveCount(0);
}

/** 各ヘッダの名前の切れ・ボタンのはみ出し・高さを測る。 */
async function measureHeads(page: Page) {
  return page.getByTestId("track-head").evaluateAll((heads) =>
    heads.map((h) => {
      const head = h.getBoundingClientRect();
      const name = h.querySelector<HTMLElement>(".head-name")!;
      const buttons = [...h.querySelectorAll<HTMLElement>("button")].map((b) => b.getBoundingClientRect());
      const cs = getComputedStyle(h);
      const innerRight = head.right - parseFloat(cs.paddingRight);
      const innerBottom = head.bottom - parseFloat(cs.paddingBottom) - parseFloat(cs.borderBottomWidth);
      const pots = [...h.querySelectorAll<HTMLElement>(".head-pot")].map((p) => p.getBoundingClientRect());
      return {
        name: name.textContent,
        nameFits: name.scrollWidth <= name.clientWidth,
        nameWidth: name.clientWidth,
        height: head.height,
        /* ボタンが右端・下端を越えない。 */
        buttonsInside: buttons.every((b) => b.right <= innerRight + 0.5 && b.bottom <= innerBottom + 0.5),
        /* 同じ行のボタンは同じ高さに並ぶ（折り返していない）。 */
        rowsSingleLine: [...h.querySelectorAll<HTMLElement>(".head-row")].every((r) => {
          const tops = [...r.querySelectorAll("button")].map((b) => Math.round(b.getBoundingClientRect().top));
          return new Set(tops).size <= 1;
        }),
        potsInside: pots.every((p) => p.bottom <= innerBottom + 0.5),
      };
    }),
  );
}

for (const scheme of ["dark", "light"] as const) {
  for (const width of [1440, 390]) {
    test(`長い名前も切れず、ドラム / 打ち込み＋移調でもボタンがはみ出さない（${width}px・${scheme}）`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: scheme });
      /* 準備（追加・移調）は広い画面で行い、測る直前に目的の幅へ縮める。
         390px だと格子パネルの閉じるボタンが画面外に出て押せないため。 */
      await page.setViewportSize({ width: 1440, height: 900 });
      await load(page, [makeTone("vocal_take_03_final.wav", 220, 1)]);
      /* 追加直後に開く格子・ロールは画面下を覆うので、閉じてからヘッダを触る。 */
      await page.getByRole("button", { name: "ドラムを追加" }).click();
      await page.getByRole("button", { name: "ドラムを閉じる" }).click();
      await page.getByRole("button", { name: "打ち込みを追加" }).click();
      await page.getByRole("button", { name: "ピアノロールを閉じる" }).click();
      await expect(page.getByTestId("track-head")).toHaveCount(3);

      const names = await page.locator(".head-name").allTextContents();
      const drum = names.find((n) => n.startsWith("ドラム"))!;
      const roll = names.find((n) => n !== drum && n !== "vocal_take_03_final")!;
      expect(names).toContain("vocal_take_03_final");
      expect(drum).toBe("ドラム 1");

      await transposeUp12(page, drum);
      await transposeUp12(page, roll);

      await page.setViewportSize({ width, height: 900 });
      const heads = await measureHeads(page);
      expect(heads).toHaveLength(3);
      for (const h of heads) {
        expect(h, JSON.stringify(h)).toMatchObject({
          nameFits: true,
          height: 110,
          buttonsInside: true,
          rowsSingleLine: true,
          potsInside: true,
        });
      }
    });
  }
}
