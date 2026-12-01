import { expect, load, makeTone, menu, test, type Page } from "./helpers";

/**
 * 編集パネルのドック（#152）。FX / ドラム / ピアノロール / 移調・テンポのパネルは
 * 以前 position: fixed でタイムラインの上に浮いていて、下のトラックヘッダとクリップを
 * 覆い（追加したばかりのトラック自身も自分のパネルの下）、ロールは FX / ドラムを丸ごと
 * 隠していた。いまは .stage と下段の間のドックに並ぶので、
 * - 全トラックヘッダの操作部品が、スクロールすれば elementFromPoint で自分自身に当たる
 * - 開いている表示（aria-pressed="true"）のパネルは全部クリックでき、互いにもタイムラインにも重ならない
 * を、広い画面・低い画面・スマホ幅で見る。
 */

const LONG = "vocal_take_03_final";

/** 送ってから当てる。各ヘッダを .reel の縦スクロールで上端へ寄せ（ヘッダ列は #170 で追従）、
    ボタンとスライダーの中心が自分自身に当たるかを見る。当たらなかったものを返す。 */
async function unreachableHeadControls(page: Page) {
  const n = await page.getByTestId("track-head").count();
  const bad: string[] = [];
  for (let i = 0; i < n; i++) {
    /* 送る→測るを 1 本ずつ順に行う。 */
    /* 直前のクリックで Playwright がヘッダ列を送った scroll イベントが遅れて届き、
       .reel を引き戻すことがある。揃うまで送り直す。 */
    // oxlint-disable-next-line no-await-in-loop
    await expect
      .poll(() =>
        page.evaluate((y) => {
          const reel = document.querySelector(".reel")!;
          reel.scrollTop = y;
          return reel.scrollTop === document.querySelector(".rack-list")!.scrollTop;
        }, i * 110),
      )
      .toBe(true);
    // oxlint-disable-next-line no-await-in-loop
    const miss = await page
      .getByTestId("track-head")
      .nth(i)
      .locator('button, input[type="range"]')
      .evaluateAll((els) =>
        els.flatMap((el) => {
          const r = el.getBoundingClientRect();
          const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          if (at && el.contains(at)) return [];
          return [`${el.getAttribute("aria-label")} → ${at ? `.${at.className}` : "画面外"}`];
        }),
      );
    bad.push(...miss);
  }
  await page.locator(".reel").evaluate((el) => (el.scrollTop = 0));
  return bad;
}

const PANEL_OF: Record<string, string> = {
  のエフェクト: "fxpanel",
  のドラム: "drumpanel",
  のロール: "rollpanel",
  "の移調・テンポ": "stretchpanel",
};

/** ヘッダで点灯している（aria-pressed="true"）パネルのボタンから、開いているはずのパネルを集める。 */
async function pressedPanels(page: Page) {
  const labels = await page
    .locator('[data-testid=track-head] button[aria-pressed="true"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? ""));
  return labels.flatMap((l) => Object.entries(PANEL_OF).filter(([suffix]) => l.endsWith(suffix)).map(([, id]) => id));
}

/** パネルをドックの中で見える所へ送り、見出しの名前と ✕ が自分自身に当たるか、画面に収まるかを見る。 */
async function panelState(page: Page, id: string) {
  const panel = page.getByTestId(id);
  await panel.evaluate((el) => el.scrollIntoView({ block: "nearest", inline: "nearest" }));
  return panel.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hits = (q: string) => {
      const t = el.querySelector(q)!;
      const b = t.getBoundingClientRect();
      const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return !!at && t.contains(at);
    };
    return {
      heading: hits(".fx-top b"),
      close: hits(".fx-top .tog"),
      onScreen: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
    };
  });
}

type Box = { id: string; left: number; top: number; right: number; bottom: number };

/** 開いているパネルと .stage / 下段の箱（ドックの横スクロールを戻した状態で）。重なりを返す。 */
async function overlaps(page: Page) {
  const boxes: Box[] = await page.evaluate(() => {
    document.querySelector(".dock")?.scrollTo({ left: 0 });
    return [...document.querySelectorAll(".dock > [data-testid], .stage, .foot")].map((el) => {
      const r = el.getBoundingClientRect();
      return { id: el.getAttribute("data-testid") ?? el.className.split(" ")[0], left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    });
  });
  const hit: string[] = [];
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      /* 罫線の 1px の接しは重なりに数えない。 */
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) hit.push(`${a.id} × ${b.id}`);
    }
  return hit;
}

async function expectPanelsUsable(page: Page, expected: string[]) {
  const open = await pressedPanels(page);
  expect(open).toHaveLength(expected.length);
  expect(open).toEqual(expect.arrayContaining(expected));
  for (const id of open) {
    // oxlint-disable-next-line no-await-in-loop
    const s = await panelState(page, id);
    expect.soft(s, `${id} が押せて画面に収まる`).toEqual({ heading: true, close: true, onScreen: true });
  }
  expect.soft(await overlaps(page), "パネル同士・タイムライン・下段が重ならない").toEqual([]);
}

for (const [width, height] of [
  [1440, 900],
  [1280, 720],
  [390, 844],
] as const) {
  test(`パネルを開いてもトラックに届き、パネル同士が重ならない（${width}×${height}・#152）`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await load(page, [
      makeTone(`${LONG}.wav`, 220, 3),
      makeTone("bass.wav", 110, 3),
      makeTone("guitar_L.wav", 330, 3),
      makeTone("keys.wav", 440, 3),
    ]);

    /* A) 1本目の FX を開く。 */
    await page.getByRole("button", { name: `${LONG} のエフェクト`, exact: true }).click();
    await expect(page.getByTestId("fxpanel")).toBeVisible();
    expect.soft(await unreachableHeadControls(page), "A: 届かないヘッダの操作部品").toEqual([]);
    await expectPanelsUsable(page, ["fxpanel"]);

    /* 長い名前でも見出しの名前が切れない（#203 のレビュー）。 */
    const name = page.locator(".fxpanel .fx-top b");
    await expect(name).toHaveText(LONG);
    expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

    /* B) そのまま打ち込みを追加 → ロールが開く。続けてドラム、移調・テンポも。 */
    await menu(page, "追加", "打ち込みを追加");
    await expect(page.getByTestId("rollpanel")).toBeVisible();
    expect.soft(await unreachableHeadControls(page), "B: 届かないヘッダの操作部品").toEqual([]);
    await expectPanelsUsable(page, ["fxpanel", "rollpanel"]);

    await menu(page, "追加", "ドラムを追加");
    await expect(page.getByTestId("drumpanel")).toBeVisible();
    await expect(page.getByTestId("track-head")).toHaveCount(6);
    /* 追加したドラムが選ばれ、FX はドラムのトラックに付いていく（#79）。 */
    const drum = (await page.locator(".head-name").allTextContents()).find((n) => n.startsWith("ドラム"))!;
    /* 一番下のヘッダは、タイムライン側を送って見せてから押す。Playwright に任せると
       ヘッダ列（.rack-list）だけを .reel の届かない所まで送り、同期で戻る間に押す位置がずれる。 */
    await expect
      .poll(() =>
        page.evaluate(() => {
          const reel = document.querySelector(".reel")!;
          reel.scrollTop = reel.scrollHeight;
          return reel.scrollTop === document.querySelector(".rack-list")!.scrollTop;
        }),
      )
      .toBe(true);
    await page.getByRole("button", { name: `${drum} の移調・テンポ`, exact: true }).click();
    await expect(page.getByTestId("stretchpanel")).toBeVisible();
    expect.soft(await unreachableHeadControls(page), "B: 4枚開いて届かないヘッダの操作部品").toEqual([]);
    await expectPanelsUsable(page, ["fxpanel", "drumpanel", "rollpanel", "stretchpanel"]);

    /* 4枚開いていても、見出しの名前は切れない。 */
    await expect(page.locator(".panel-head b").first()).toBeVisible();
    const cut = await page
      .locator(".panel-head b")
      .evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent));
    expect.soft(cut, "見出しで切れた名前").toEqual([]);
  });
}

test("390px で FX を開いたトラック自身の FX ボタンでパネルを開け閉めできる（#152）", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await load(page, [makeTone(`${LONG}.wav`, 220, 3), makeTone("b.wav", 330, 3)]);
  const fx = page.getByRole("button", { name: `${LONG} のエフェクト`, exact: true });
  await fx.click();
  await expect(page.getByTestId("fxpanel")).toBeVisible();
  /* 移調・テンポも開く（以前は右端の TS パネルが FX ボタンに被さっていた）。 */
  await page.getByRole("button", { name: `${LONG} の移調・テンポ`, exact: true }).click();
  await expect(page.getByTestId("stretchpanel")).toBeVisible();
  /* click() は他の要素に遮られていると待ち続けて失敗する＝押せることの確認になる。 */
  await fx.click({ timeout: 3000 });
  await expect(page.getByTestId("fxpanel")).toHaveCount(0);
  await expect(fx).toHaveAttribute("aria-pressed", "false");
  await fx.click({ timeout: 3000 });
  await expect(page.getByTestId("fxpanel")).toBeVisible();
});

test("390px でドラムのパネルが画面内に収まる（#152）", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await menu(page, "追加", "ドラムを追加");
  const panel = page.getByTestId("drumpanel");
  await expect(panel).toBeVisible();
  expect(await panelState(page, "drumpanel")).toEqual({ heading: true, close: true, onScreen: true });
  /* 格子はパネルの中で横に送れば最後のステップまで押せる。 */
  const last = page.getByTestId("drum-kick-15");
  await last.scrollIntoViewIfNeeded();
  await last.click({ timeout: 3000 });
  await expect(last).toHaveAttribute("aria-pressed", "true");
});

/** 何も送らずに、いまの位置でパネルの見出しの名前と ✕ が画面内にあり、自分自身に当たるか。 */
function visibleNow(page: Page, id: string) {
  return page.getByTestId(id).evaluate((el) =>
    [".fx-top b", ".fx-top .tog"].map((q) => {
      const t = el.querySelector(q)!;
      const b = t.getBoundingClientRect();
      const inView = b.left >= 0 && b.right <= window.innerWidth && b.top >= 0 && b.bottom <= window.innerHeight;
      const at = inView ? document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) : null;
      return { q, inView, hit: !!at && t.contains(at) };
    }),
  );
}

async function expectVisibleNow(page: Page, id: string) {
  await expect(page.getByTestId(id)).toBeVisible();
  for (const v of await visibleNow(page, id)) expect.soft(v, `${id} の ${v.q} が送らずに見えて押せる`).toEqual({ q: v.q, inView: true, hit: true });
}

/* ドックが横にはみ出すとき、いま開いたパネルがドックの見えない右側に置かれ、開いたことが
   分からなかった（PR #206 のレビュー）。開いた／付け替えたパネルはドックが見える所へ送る。 */
test("390px で開いたパネルが、送らなくてもそのまま見えて、何枚目かの手がかりが出る（#152）", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await load(page, [
    makeTone(`${LONG}.wav`, 220, 3),
    makeTone("bass.wav", 110, 3),
    makeTone("guitar_L.wav", 330, 3),
    makeTone("keys.wav", 440, 3),
  ]);
  await page.getByRole("button", { name: `${LONG} のエフェクト`, exact: true }).click();
  await expectVisibleNow(page, "fxpanel");
  /* 1枚なら手がかりは出さない。 */
  await expect(page.getByTestId("dock-nav")).toHaveCount(0);

  await page.getByRole("button", { name: `${LONG} の移調・テンポ`, exact: true }).click();
  await expectVisibleNow(page, "stretchpanel");
  const nav = page.getByTestId("dock-nav");
  await expect(nav).toBeVisible();
  await expect(nav.getByRole("button")).toHaveCount(2);
  await expect(nav.getByRole("button", { name: /^移調 パネルへ/ })).toHaveAttribute("aria-current", "true");
  await expect(nav).toContainText("2 / 2");

  await menu(page, "追加", "打ち込みを追加");
  await expectVisibleNow(page, "rollpanel");
  await menu(page, "追加", "ドラムを追加");
  await expectVisibleNow(page, "drumpanel");
  await expect(nav.getByRole("button")).toHaveCount(4);
  await expect(nav.getByRole("button", { name: /^ドラム パネルへ/ })).toHaveAttribute("aria-current", "true");

  /* 手がかりのボタンで FX へ戻れる。 */
  await nav.getByRole("button", { name: /^FX パネルへ/ }).click();
  await expectVisibleNow(page, "fxpanel");
  await expect(nav.getByRole("button", { name: /^FX パネルへ/ })).toHaveAttribute("aria-current", "true");
  await expect(nav).toContainText("1 / 4");
});

test("1280×720 で4枚目に開いたパネルが、送らなくてもそのまま見える（#152）", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await load(page, [makeTone(`${LONG}.wav`, 220, 3), makeTone("bass.wav", 110, 3)]);
  await page.getByRole("button", { name: `${LONG} のエフェクト`, exact: true }).click();
  await expectVisibleNow(page, "fxpanel");
  await menu(page, "追加", "ドラムを追加");
  await expectVisibleNow(page, "drumpanel");
  await menu(page, "追加", "打ち込みを追加");
  await expectVisibleNow(page, "rollpanel");
  /* 選ばれた打ち込みのトラックの 移調。ヘッダは .reel を送って見せてから押す（上と同じ理由）。 */
  const roll = (await page.locator(".head-name").allTextContents()).find((n) => n.startsWith("打ち込み"))!;
  await expect
    .poll(() =>
      page.evaluate(() => {
        const reel = document.querySelector(".reel")!;
        reel.scrollTop = reel.scrollHeight;
        return reel.scrollTop === document.querySelector(".rack-list")!.scrollTop;
      }),
    )
    .toBe(true);
  await page.getByRole("button", { name: `${roll} の移調・テンポ`, exact: true }).click();
  await expectVisibleNow(page, "stretchpanel");
  /* 4枚で横にはみ出しているので手がかりが出る。 */
  await expect(page.getByTestId("dock-nav").getByRole("button")).toHaveCount(4);
});
