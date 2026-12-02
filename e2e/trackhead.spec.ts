import type { Page } from "@playwright/test";
import { expect, failRenders, load, makeTone, menu, setTempo, test } from "./helpers";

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
        rowsSingleLine: [...h.querySelectorAll<HTMLElement>(".head-row, .head-bus")].every((r) => {
          const tops = [...r.querySelectorAll("button")].map((b) => Math.round(b.getBoundingClientRect().top));
          return new Set(tops).size <= 1;
        }),
        potsInside: pots.every((p) => p.bottom <= innerBottom + 0.5),
        /* バスの名前（既定の「バス 1」など）が切れていない。作り直せていない印（#271）が
           並んでも読めること。 */
        busLabelsFit: [...h.querySelectorAll<HTMLElement>(".bus-seg > span")].every((s) => s.scrollWidth <= s.clientWidth),
        stale: h.querySelector(".stale-retry") !== null,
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
      await menu(page, "追加", "ドラムを追加");
      await page.getByRole("button", { name: "ドラムを閉じる" }).click();
      await menu(page, "追加", "打ち込みを追加");
      await page.getByRole("button", { name: "ピアノロールを閉じる" }).click();
      await expect(page.getByTestId("track-head")).toHaveCount(3);

      const names = await page.locator(".head-name").allTextContents();
      const drum = names.find((n) => n.startsWith("ドラム"))!;
      const roll = names.find((n) => n !== drum && n !== "vocal_take_03_final")!;
      expect(names).toContain("vocal_take_03_final");
      expect(drum).toBe("ドラム 1");

      await transposeUp12(page, drum);
      await transposeUp12(page, roll);
      /* 作り直せていない印の「作り直す」（#271）が出て、バスのボタンが詰まっても収まる。 */
      await failRenders(page, 4);
      await setTempo(page, 100);
      await expect(page.getByTestId("stale-retry")).toHaveCount(2, { timeout: 15_000 });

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
          busLabelsFit: true,
        });
      }
      /* ドラムと打ち込みには印が出ている（その状態でバスの名前が読める）。 */
      expect(heads.map((h) => h.stale)).toEqual([false, true, true]);
    });
  }
}

/* #236: トラック名はボタンで、キーボードだけでもトラックを選べる。Tab で名前に止まり、
   Enter で選ぶ（aria-pressed とヘッダの選択表示）。選んだトラックは Delete で
   消え、「元に戻す」（#159）で戻る。Space は名前の上でも再生のまま（#151 / #168）。 */
test("トラック名に Tab で止まり、Enter で選び、Delete で消せる（Space は再生）", async ({ page }) => {
  await load(page, [makeTone("kbA.wav", 440, 8), makeTone("kbB.wav", 330, 8)]);
  const heads = page.getByTestId("track-head");
  const nameA = page.getByRole("button", { name: "kbA", exact: true });
  const nameB = page.getByRole("button", { name: "kbB", exact: true });
  await expect(nameA).toHaveAttribute("aria-pressed", "false");

  /* ヘッダ列の開閉ボタンの次の Tab で 1 本目の名前、1 本目のパン（とメーターの数字）の次の Tab で 2 本目の名前に止まる。 */
  await page.getByTestId("rack-fold").focus();
  await page.keyboard.press("Tab");
  await expect(nameA).toBeFocused();
  await page.getByRole("slider", { name: "kbA のパン", exact: true }).focus();
  /* パンの次はメーターの数字（押すとリセットするボタン・#242）、その次が次のトラックの名前。 */
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: /^kbA のピーク / })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(nameB).toBeFocused();

  /* Enter で選ぶ。選択中のもう一度の Enter は改名の入力欄を開く（#253。それまでは選択が
     外れた）ので、選択を外すのは名前のクリックか Escape で。改名の通しは e2e/trackname.spec.ts。 */
  await page.keyboard.press("Enter");
  await expect(nameB).toHaveAttribute("aria-pressed", "true");
  await expect(heads.nth(1)).toHaveClass(/selected/);
  await expect(heads.nth(0)).not.toHaveClass(/selected/);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("trackname-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(nameB).toBeFocused();
  await expect(nameB).toHaveAttribute("aria-pressed", "true");
  await nameB.click();
  await expect(nameB).toHaveAttribute("aria-pressed", "false");
  await expect(heads.nth(1)).not.toHaveClass(/selected/);
  await expect(nameB).toBeFocused();

  /* Space は名前の上でも再生／一時停止で、選択は動かさない。 */
  const play = page.getByRole("button", { name: "再生", exact: true });
  const pause = page.getByRole("button", { name: "一時停止", exact: true });
  await page.keyboard.press("Space");
  await expect(pause).toBeVisible();
  await expect(nameB).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Space");
  await expect(play).toBeVisible();
  await expect(nameB).toHaveAttribute("aria-pressed", "false");
  await expect(nameB).toBeFocused();

  /* 選んで Delete → そのトラックだけ消え、「元に戻す」で同じ位置に戻る。 */
  await page.keyboard.press("Enter");
  await expect(nameB).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Delete");
  await expect(heads).toHaveCount(1);
  await expect(heads.first()).toContainText("kbA");
  await page.getByRole("button", { name: "kbB の削除を元に戻す" }).click();
  await expect(heads).toHaveCount(2);
  await expect(heads.nth(1)).toContainText("kbB");

  /* 名前の上の右クリックでも、そのトラックのメニューが出る（App.tsx の closest("[data-track-id]")）。 */
  await nameA.click({ button: "right" });
  await expect(page.getByTestId("ctxmenu")).toBeVisible();
  await expect(nameA).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("menuitem", { name: "削除" }).click();
  await expect(heads).toHaveCount(1);
  await expect(heads.first()).toContainText("kbB");
});

/* #236: 名前をボタンにしても、見た目は枠のない名前のまま・長い名前は省略して全文は title。 */
test("トラック名のボタンは枠が無く、長い名前は 1 行で省略され全文が title に出る", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const long = "a_very_long_track_name_that_never_fits_in_the_header";
  await load(page, [makeTone(`${long}.wav`, 440, 1)]);
  const name = page.getByRole("button", { name: long, exact: true });
  await expect(name).toHaveAttribute("title", long);
  const m = await name.evaluate((el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      truncated: el.scrollWidth > el.clientWidth,
      height: r.height,
      border: cs.borderTopWidth,
      bg: cs.backgroundColor,
      textAlign: cs.textAlign,
    };
  });
  expect(m).toMatchObject({ truncated: true, height: 14, border: "0px", bg: "rgba(0, 0, 0, 0)", textAlign: "left" });
});
