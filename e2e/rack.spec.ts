import { expect, makeTone, menu, test, type Page } from "./helpers";

/**
 * ヘッダ列（「Tracks」）を畳む（#225）。390px のスマホでは 214px の列が画面の 55% を取り、
 * タイムラインに 176px しか残らなかった。畳むと 28px の帯になり、そのぶん .reel が広がる。
 *
 * 初期状態は幅で決まる（680px 以下は畳む）。ここでの 390px は test.use で「開いた時点で
 * 390px」にする——既存の spec の多くは 1280px で開いてから setViewportSize で 390px に
 * 縮めるので、開いたままのヘッダ列（の S / M / FX）を押す検証はそのまま通る。
 */

const PHONE = { width: 390, height: 844 };
const WIDE = { width: 1440, height: 900 };
/** 開いた列と畳んだ帯の幅の差（214px − 28px）。 */
const GAIN = 214 - 28;

/* helpers の load() は開いたヘッダ（track-head）の本数で待つので、畳んでいてもよい形で待つ。 */
async function addTracks(page: Page, n: number, sec = 4) {
  const files = Array.from({ length: n }, (_, i) => makeTone(`r-${i}.wav`, 220 + i * 30, sec));
  await page.setInputFiles("[data-testid=picker]", files);
  await expect(page.getByTestId("lane")).toHaveCount(n);
}

const fold = (page: Page) => page.getByTestId("rack-fold");
const reelWidth = (page: Page) => page.getByTestId("reel").evaluate((el) => el.getBoundingClientRect().width);

/** ヘッダ列の各行（開いていればヘッダ、畳んでいれば帯）とレーンの上端・高さを並べて取る。 */
function rows(page: Page) {
  return page.evaluate(() => {
    const heads = [...document.querySelectorAll("#rack-list > [data-track-id]")].map((e) => e.getBoundingClientRect());
    const lanes = [...document.querySelectorAll("[data-testid=lane]")].map((e) => e.getBoundingClientRect());
    const reel = document.querySelector<HTMLElement>("[data-testid=reel]")!;
    const list = document.querySelector<HTMLElement>("#rack-list")!;
    return {
      heads: heads.map((r) => ({ top: Math.round(r.top), height: Math.round(r.height) })),
      lanes: lanes.map((r) => ({ top: Math.round(r.top), height: Math.round(r.height) })),
      reelTop: reel.scrollTop,
      listTop: list.scrollTop,
    };
  });
}

async function expectAligned(page: Page, label: string) {
  const r = await rows(page);
  expect(r.heads.length, `${label}: 行の数`).toBe(r.lanes.length);
  expect(r.heads, `${label}: 行とレーンの縦位置`).toEqual(r.lanes);
}

type RGBA = [number, number, number, number];
function parse(s: string): RGBA {
  const n = s.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0];
  return [n[0], n[1], n[2], n[3] ?? 1];
}
function ch(v: number) {
  const x = v / 255;
  return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}
function lum(c: RGBA) {
  return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
}
function ratio(fg: string, bg: string) {
  const [a, b] = [lum(parse(fg)), lum(parse(bg))];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

for (const scheme of ["dark", "light"] as const) {
  test.describe(`390×844（${scheme}）`, () => {
    test.use({ viewport: PHONE, colorScheme: scheme });

    test(`狭い画面では畳んだ帯で始まり、開くと .reel が列の幅だけ縮み、畳むと戻る（${scheme}）`, async ({ page }) => {
      await addTracks(page, 10);
      await expect(fold(page)).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByTestId("track-strip")).toHaveCount(10);
      await expect(page.getByTestId("track-head")).toHaveCount(0);
      const folded = await reelWidth(page);
      /* 帯は 24〜32px。 */
      const strip = await page.getByTestId("rack").evaluate((el) => el.getBoundingClientRect().width);
      expect(strip).toBeGreaterThanOrEqual(24);
      expect(strip).toBeLessThanOrEqual(32);

      await fold(page).click();
      await expect(fold(page)).toHaveAttribute("aria-expanded", "true");
      await expect(page.getByTestId("track-head")).toHaveCount(10);
      const open = await reelWidth(page);
      expect(folded - open).toBeGreaterThan(GAIN - 2);
      expect(folded - open).toBeLessThan(GAIN + 2);
      await expectAligned(page, "開いた列");

      await fold(page).click();
      await expect(fold(page)).toHaveAttribute("aria-expanded", "false");
      expect(await reelWidth(page)).toBeCloseTo(folded, 0);

      /* 帯の行はレーンと同じ高さ（110px）で並ぶ。一番下まで送っても揃っている。 */
      await expectAligned(page, "帯（先頭）");
      await page.getByTestId("reel").evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      /* ヘッダ列は .reel の scroll イベントで写すので、写し終わるまで待つ。 */
      await expect
        .poll(async () => {
          const r = await rows(page);
          return r.reelTop > 300 && r.listTop === r.reelTop;
        })
        .toBe(true);
      await expectAligned(page, "帯（一番下）");
      const r = await rows(page);
      expect(r.listTop).toBe(r.reelTop);
    });

    test(`帯を押すとそのトラックが選ばれ、開閉ボタンと選択が両テーマで見える（${scheme}）`, async ({ page }) => {
      await addTracks(page, 3);
      const strip = page.getByTestId("track-strip").nth(1);
      await expect(strip).toHaveAttribute("title", "r-1");
      await strip.click();
      await expect(strip).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator(".clip.selected")).toHaveCount(1);
      /* 開いても同じトラックが選ばれている（ヘッダの名前を押したのと同じ）。 */
      await fold(page).click();
      await expect(page.locator(".head.selected .head-name")).toHaveText("r-1");
      await fold(page).click();

      /* 開閉ボタン: 24px 以上で、« / » の文字が地に対して 4.5:1 以上。 */
      const btn = await fold(page).evaluate((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return { w: r.width, h: r.height, color: cs.color, bg: cs.backgroundColor };
      });
      expect(btn.w).toBeGreaterThanOrEqual(24);
      expect(btn.h).toBeGreaterThanOrEqual(24);
      expect(ratio(btn.color, btn.bg)).toBeGreaterThanOrEqual(4.5);
      /* 押せる（他の要素に遮られていない）。 */
      const hit = await fold(page).evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      });
      expect(hit).toBe(true);

      /* 選んだ帯は枠（--accent）で見分けられ、枠は帯の地（--panel）に対して 3:1 以上。 */
      const sel = await strip.evaluate((el) => ({
        shadow: getComputedStyle(el).boxShadow,
        panel: getComputedStyle(el.closest(".rack")!).backgroundColor,
      }));
      const ring = sel.shadow.match(/rgba?\([^)]*\)/)?.[0];
      expect(ring, `選択の枠: ${sel.shadow}`).toBeTruthy();
      expect(ratio(ring!, sel.panel)).toBeGreaterThanOrEqual(3);
      const other = await page.getByTestId("track-strip").nth(0).evaluate((el) => getComputedStyle(el).boxShadow);
      expect(other).toBe("none");
    });

    test(`畳んでいても、パネルを開いたトラックが帯で分かり、右クリックメニューが出る（${scheme}）`, async ({ page }) => {
      await addTracks(page, 3);
      await fold(page).click();
      await page.getByRole("button", { name: "r-2 のエフェクト", exact: true }).click();
      await expect(page.getByTestId("fxpanel")).toBeVisible();
      await fold(page).click();
      const strips = page.getByTestId("track-strip");
      await expect(strips.nth(2)).toHaveClass(/paneled/);
      await expect(strips.nth(2)).toHaveAttribute("title", /FX/);
      await expect(strips.nth(0)).not.toHaveClass(/paneled/);

      await strips.nth(0).click({ button: "right" });
      await expect(page.getByRole("menu")).toBeVisible();
      await expect(strips.nth(0)).toHaveAttribute("aria-pressed", "true");
    });
  });
}

test.describe("キーボード", () => {
  test.use({ viewport: WIDE });

  test("開閉ボタンに Tab で届き、Enter / Space で開け閉めでき、aria-expanded が切り替わる", async ({ page }) => {
    await addTracks(page, 2);
    const btn = fold(page);
    await expect(btn).toHaveAttribute("aria-controls", "rack-list");
    await expect(page.locator("#rack-list")).toHaveCount(1);

    await page.locator("body").click({ position: { x: 1, y: 1 } });
    let reached = false;
    for (let i = 0; i < 80 && !reached; i++) {
      // oxlint-disable-next-line no-await-in-loop
      await page.keyboard.press("Tab");
      // oxlint-disable-next-line no-await-in-loop
      reached = await btn.evaluate((el) => document.activeElement === el);
    }
    expect(reached, "Tab で開閉ボタンに届く").toBe(true);

    await expect(btn).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Enter");
    await expect(btn).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("track-strip")).toHaveCount(2);
    await page.keyboard.press("Space");
    await expect(btn).toHaveAttribute("aria-expanded", "true");
    /* キーボードで押した Space は開閉だけで、再生は始めない。 */
    await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
    await page.keyboard.press("Space");
    await expect(btn).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();

    /* マウスで押した後に残ったフォーカスでは、Space は再生のまま（#151）。
       キーボードのフォーカスを外してから、マウスで押し直す。 */
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    await btn.click();
    await expect(btn).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Space");
    await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
    await expect(btn).toHaveAttribute("aria-expanded", "true");
  });
});

type Frame = { x: number; left: number; reelTop: number; listTop: number; firstRow: number; firstLane: number; folded: boolean };

/**
 * 再生中に毎フレーム、プレイヘッドのコンテンツ座標（translateX）・scrollLeft・縦スクロール・
 * 先頭の行とレーンの位置を取る。途中のフレームで開閉ボタンを押す。
 */
function playAndToggle(page: Page, frames: number, at: number) {
  return page.evaluate(
    ({ n, k }) =>
      new Promise<Frame[]>((resolve) => {
        const reel = document.querySelector<HTMLElement>("[data-testid=reel]")!;
        const needle = document.querySelector<HTMLElement>("[data-testid=needle]")!;
        const list = document.querySelector<HTMLElement>("#rack-list")!;
        const btn = document.querySelector<HTMLElement>("[data-testid=rack-fold]")!;
        const out: Frame[] = [];
        const step = () => {
          /* 見えている先頭の行とレーン（縦に送っているので 0 本目ではない）。 */
          const lanes = [...reel.querySelectorAll("[data-testid=lane]")];
          const heads = [...list.querySelectorAll("[data-track-id]")];
          const i = Math.floor(reel.scrollTop / 110) + 1;
          out.push({
            x: new DOMMatrix(getComputedStyle(needle).transform).m41,
            left: reel.scrollLeft,
            reelTop: reel.scrollTop,
            listTop: list.scrollTop,
            firstRow: Math.round(heads[i]?.getBoundingClientRect().top ?? -1),
            firstLane: Math.round(lanes[i]?.getBoundingClientRect().top ?? -2),
            folded: btn.getAttribute("aria-expanded") === "false",
          });
          if (out.length === k) btn.click();
          if (out.length < n) requestAnimationFrame(step);
          else resolve(out);
        };
        requestAnimationFrame(step);
      }),
    { n: frames, k: at },
  );
}

for (const vp of [PHONE, WIDE]) {
  test.describe(`再生中の開閉（${vp.width}×${vp.height}）`, () => {
    test.use({ viewport: vp });

    test(`再生中に開け閉めしても、プレイヘッドの時刻・横位置・縦スクロールがずれない（${vp.width}px）`, async ({ page }) => {
      await addTracks(page, 10, 30);
      /* 縦に送った所で見る。 */
      await page.getByTestId("reel").evaluate((el) => {
        el.scrollTop = 333;
      });
      await page.getByRole("button", { name: "再生", exact: true }).click();
      await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();

      for (const round of [1, 2]) {
        // oxlint-disable-next-line no-await-in-loop
        const seen = await playAndToggle(page, 40, 10);
        const label = `${round} 回目`;
        expect(seen.some((f) => f.folded) && seen.some((f) => !f.folded), `${label}: 途中で開閉した`).toBe(true);
        /* プレイヘッドはコンテンツ座標（時刻 × px/秒）なので、開閉で飛ばずに少しずつ右へ進むだけ。 */
        for (let i = 1; i < seen.length; i++) {
          const dx = seen[i].x - seen[i - 1].x;
          expect.soft(dx, `${label}: ${i} フレーム目のプレイヘッドの動き`).toBeGreaterThanOrEqual(0);
          expect.soft(dx, `${label}: ${i} フレーム目のプレイヘッドの動き`).toBeLessThan(20);
        }
        /* 横スクロール位置は開閉で変わらない。追従（#154）のページ送りは開閉と関係なく
           起きうるので、押す直前から数フレーム後までで見る。 */
        const around = seen.slice(8, 16).map((f) => f.left);
        expect.soft(new Set(around), `${label}: 開閉の前後の scrollLeft`).toEqual(new Set([around[0]]));
        /* 縦スクロールは .reel のまま、ヘッダ列（帯）も毎フレーム同じ位置を写している。 */
        expect.soft(new Set(seen.map((f) => f.reelTop)), `${label}: .reel の scrollTop`).toEqual(new Set([333]));
        const off = seen.filter((f) => f.listTop !== f.reelTop || f.firstRow !== f.firstLane);
        expect.soft(off, `${label}: 行とレーンがずれたフレーム`).toEqual([]);
      }
    });
  });
}

test.describe("開閉の記憶と初期状態", () => {
  test("1440px の初期状態は開いていて、畳んだら再読み込み後も畳んだまま", async ({ page }) => {
    await page.setViewportSize(WIDE);
    await page.reload();
    await expect(fold(page)).toHaveAttribute("aria-expanded", "true");
    await addTracks(page, 1);
    await fold(page).click();
    await expect(fold(page)).toHaveAttribute("aria-expanded", "false");
    await page.reload();
    await expect(fold(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("rack")).toHaveClass(/folded/);
  });

  test("390px の初期状態は畳んでいて、開いたら再読み込み後も開いたまま", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.reload();
    await expect(fold(page)).toHaveAttribute("aria-expanded", "false");
    await fold(page).click();
    await page.reload();
    await expect(fold(page)).toHaveAttribute("aria-expanded", "true");
    /* 幅の設定ではなく自分の選択が勝つので、広い画面でも開いた選択を使う。 */
    await page.setViewportSize(WIDE);
    await page.reload();
    await expect(fold(page)).toHaveAttribute("aria-expanded", "true");
  });

  test("localStorage が例外を投げても、幅で決めた状態で立ち上がり開閉できる", async ({ page }) => {
    await page.addInitScript(() => {
      /* ページの中で実行されるので外へは出せない。 */
      // oxlint-disable-next-line consistent-function-scoping
      const boom = () => {
        throw new DOMException("denied", "SecurityError");
      };
      Storage.prototype.getItem = boom;
      Storage.prototype.setItem = boom;
    });
    await page.setViewportSize(PHONE);
    await page.reload();
    await expect(fold(page)).toHaveAttribute("aria-expanded", "false");
    await fold(page).click();
    await expect(fold(page)).toHaveAttribute("aria-expanded", "true");
  });
});

/* 追加メニュー経由（打ち込み）でも、畳んだ帯に行が増える。 */
test.describe("トラックの増減", () => {
  test.use({ viewport: PHONE });
  test("畳んだまま打ち込みを追加すると帯が増え、レーンと揃う", async ({ page }) => {
    await addTracks(page, 1);
    await menu(page, "追加", "打ち込みを追加");
    await expect(page.getByTestId("track-strip")).toHaveCount(2);
    await expectAligned(page, "追加後");
  });
});
