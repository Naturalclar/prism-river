import type { Locator, Page } from "@playwright/test";
import { expect, load, makeTone, menu, openMenu, test } from "./helpers";

/**
 * 操作部品の当たり判定（#158）。WCAG 2.2 AA（2.5.8）の最小 24×24px を、
 * ドラム / ロールのセルは 20×20px を満たすこと。
 *
 * 見た目は変えずに透明な ::before で判定だけ広げている部品があるので、
 * getBoundingClientRect ではなく elementFromPoint で測る: 見た目の中心を通る
 * 横線・縦線の上を 1px ずつ外へたどり、その部品（か子孫）に当たり続ける長さを
 * 当たり判定の幅・高さとする。隣の部品の判定に食われた所はそこで止まるので、
 * 「広げたが隣と重なって実際には押せない」も落とせる。
 */

type Hit = { label: string; w: number; h: number };

/** locator の各要素の当たり判定の幅・高さを測る。 */
function measureHits(loc: Locator): Promise<Hit[]> {
  return loc.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hits = (x: number, y: number) => {
        const at = document.elementFromPoint(x, y);
        return !!at && el.contains(at);
      };
      /* 中心から片側へ、当たり続ける px 数。 */
      const run = (dx: number, dy: number) => {
        let n = 0;
        while (n < 80 && hits(cx + dx * (n + 1), cy + dy * (n + 1))) n++;
        return n;
      };
      const center = hits(cx, cy);
      return {
        label: el.getAttribute("aria-label") ?? el.textContent ?? el.className,
        w: center ? run(-1, 0) + run(1, 0) + 1 : 0,
        h: center ? run(0, -1) + run(0, 1) + 1 : 0,
      };
    }),
  );
}

function expectAtLeast(hits: Hit[], min: number) {
  expect(hits.length).toBeGreaterThan(0);
  for (const h of hits) {
    expect.soft(h.w, JSON.stringify(h)).toBeGreaterThanOrEqual(min);
    expect.soft(h.h, JSON.stringify(h)).toBeGreaterThanOrEqual(min);
  }
}

/** 移調・テンポパネルから +12 半音を適用する（ボタン行が最も長くなる状態）。 */
async function transposeUp12(page: Page, name: string) {
  await page.getByRole("button", { name: `${name} の移調・テンポ`, exact: true }).click();
  await page.getByTestId("stretch-pitch").press("End");
  await page.getByRole("button", { name: "このキーを適用" }).click();
  await expect(page.getByRole("button", { name: `${name} の移調・テンポ`, exact: true })).toHaveText(
    "移調 +12",
    { timeout: 30_000 },
  );
  await page.getByRole("button", { name: "ストレッチを閉じる" }).click();
}

/** 見えている範囲（格子とパネルのスクロール枠の内側、画面の内側）に中心が 12px 以上入っているセルだけ。
    パネルはドック（#152）の高さに合わせて中身をスクロールさせるので、パネルの枠でも切る。 */
function visibleCells(page: Page, panel: string, cell: string) {
  return page.locator(`${panel} ${cell}`).evaluateAll(
    (els, [grid, box]) => {
      const g = document.querySelector(grid)!.getBoundingClientRect();
      const p = document.querySelector(box)!.getBoundingClientRect();
      const left = Math.max(g.left, p.left, 0) + 12;
      const right = Math.min(g.right, p.right, window.innerWidth) - 12;
      const top = Math.max(g.top, p.top, 0) + 12;
      const bottom = Math.min(g.bottom, p.bottom, window.innerHeight) - 12;
      /* 鍵盤名（sticky）に隠れる左端の列は除く。 */
      const keyRight = Math.max(0, ...[...document.querySelectorAll(".roll-key")].map((k) => k.getBoundingClientRect().right));
      return els
        .map((el, i) => ({ i, r: el.getBoundingClientRect() }))
        .filter(({ r }) => {
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          return cx > Math.max(left, keyRight + 12) && cx < right && cy > top && cy < bottom;
        })
        .map(({ i }) => i);
    },
    [panel === ".rollpanel" ? ".roll-grid" : ".drum-grid", panel] as const,
  );
}

async function measureCells(page: Page, panel: string, cell: string) {
  /* パネルの中身がスクロールするときは、格子の頭をパネルの上端へ寄せてから測る。 */
  await page.locator(`${panel} .fx-top`).first().evaluate((el) => el.parentElement!.scrollTo({ top: 0 }));
  await page.locator(panel === ".rollpanel" ? ".roll-grid" : ".drum-grid").evaluate((el) => el.scrollIntoView({ block: "start", inline: "nearest" }));
  const idx = await visibleCells(page, panel, cell);
  expect(idx.length, `${panel} に見えているセルがある`).toBeGreaterThan(0);
  /* 全部測ると遅いので、見えている中から最大 24 個を散らして選ぶ。 */
  const step = Math.max(1, Math.floor(idx.length / 24));
  const pick = idx.filter((_, k) => k % step === 0);
  const all = page.locator(`${panel} ${cell}`);
  const hits = await measureHits(all);
  return pick.map((i) => hits[i]);
}

/** パネルのスライダーを1本ずつパネルの中で見える所へ送ってから測る（ドックの高さで中身がスクロールするため）。 */
async function measurePanelSliders(page: Page, panel: string) {
  const sliders = page.getByTestId(panel).locator('input[type="range"]');
  const n = await sliders.count();
  const out: Hit[] = [];
  for (let i = 0; i < n; i++) {
    const s = sliders.nth(i);
    // oxlint-disable-next-line no-await-in-loop
    await s.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
    // oxlint-disable-next-line no-await-in-loop
    out.push(...(await measureHits(s)));
  }
  return out;
}

for (const width of [1440, 390]) {
  test(`操作部品の当たり判定が 24px 以上（セルは 20px 以上）（${width}px）`, async ({ page }) => {
    /* 準備（追加・移調）は広い画面で行い、測る直前に目的の幅へ縮める（trackhead.spec と同じ理由）。 */
    await page.setViewportSize({ width: 1440, height: 900 });
    await load(page, [makeTone("vocal_take_03_final.wav", 220, 6)]);
    await menu(page, "追加", "ドラムを追加");
    await page.getByRole("button", { name: "ドラムを閉じる" }).click();
    await menu(page, "追加", "打ち込みを追加");
    await page.getByRole("button", { name: "ピアノロールを閉じる" }).click();
    await expect(page.getByTestId("track-head")).toHaveCount(3);
    const names = await page.locator(".head-name").allTextContents();
    const drum = names.find((n) => n.startsWith("ドラム"))!;
    const roll = names.find((n) => n !== drum && n !== "vocal_take_03_final")!;
    await transposeUp12(page, drum);
    await transposeUp12(page, roll);

    /* ループ範囲 1〜2 秒（70px/s）。390px でも × が画面に入る位置。 */
    const r = (await page.getByTestId("ruler").boundingBox())!;
    await page.mouse.move(r.x + 70, r.y + r.height / 2);
    await page.mouse.down();
    await page.mouse.move(r.x + 140, r.y + r.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByTestId("loop-clear")).toBeVisible();

    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });

    /* ループ解除の ×。 */
    expectAtLeast(await measureHits(page.getByTestId("loop-clear")), 24);
    /* Deck のテンポ（#210）。LCD の高さは変えず、欄だけ上下にはみ出させて 24px を取っている。 */
    expectAtLeast(await measureHits(page.getByTestId("bpm")), 24);
    /* タップテンポ（#217）。見た目は 16px の高さで、判定だけ上下に広げている。 */
    expectAtLeast(await measureHits(page.getByTestId("tap")), 24);
    /* 拍子（#219）。LCD の下段の 12px の行にあり、判定は下へだけ広げている。テンポの欄
       （すぐ上）と判定を分け合うので、上の bpm の測定とあわせて両方 24px あることを見る。
       開いた箱の 2 つの選択欄も測る。桁の多い拍子（12/16）でも同じ。 */
    expectAtLeast(await measureHits(page.getByTestId("timesig")), 24);
    await page.getByTestId("timesig").click();
    const sigSelects = await measureHits(page.getByTestId("timesig-pop").locator("select"));
    expect(sigSelects).toHaveLength(2);
    expectAtLeast(sigSelects, 24);
    await page.getByTestId("timesig-num").selectOption("12");
    await page.getByTestId("timesig-den").selectOption("16");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("timesig-pop")).toHaveCount(0);
    expectAtLeast(await measureHits(page.getByTestId("timesig")), 24);
    expectAtLeast(await measureHits(page.getByTestId("bpm")), 24);
    expectAtLeast(await measureHits(page.getByTestId("tap")), 24);
    await page.getByTestId("timesig").click();
    await page.getByTestId("timesig-num").selectOption("4");
    await page.getByTestId("timesig-den").selectOption("4");
    await page.keyboard.press("Escape");
    /* メトロノームのボタンと、右クリックで開く音量の 3 項目（#213）。 */
    expectAtLeast(await measureHits(page.getByTestId("metronome")), 24);
    await page.getByTestId("metronome").click({ button: "right" });
    const metroItems = await measureHits(page.getByTestId("metronome-menu").getByRole("menuitemradio"));
    expect(metroItems).toHaveLength(3);
    expectAtLeast(metroItems, 24);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("metronome-menu")).toHaveCount(0);
    /* 時計の位置の数字＝小節 / 時間の切り替え（#211）。桁の少ない小節表示でも幅は同じ。 */
    expectAtLeast(await measureHits(page.getByTestId("clock-pos")), 24);
    await page.getByTestId("clock-pos").click();
    expectAtLeast(await measureHits(page.getByTestId("clock-pos")), 24);
    await page.getByTestId("clock-pos").click();
    /* ヘッダ: 削除 ✕ / S / M / FX / 移調 / D / R、バス、VOL / PAN のスライダー。
       狭い画面では下のヘッダが画面外なので、1 本ずつ縦に送ってから測る。 */
    const buttons: Hit[] = [];
    const sliders: Hit[] = [];
    for (let i = 0; i < 3; i++) {
      /* 送る→測るを 1 本ずつ順に行う。 */
      // oxlint-disable-next-line no-await-in-loop
      const top = await page.locator(".reel").evaluate((el, y) => {
        el.scrollTop = y;
        return el.scrollTop;
      }, i * 110);
      // oxlint-disable-next-line no-await-in-loop
      await expect.poll(() => page.locator(".rack-list").evaluate((el) => el.scrollTop)).toBe(top);
      const head = page.getByTestId("track-head").nth(i);
      /* 名前のボタン（#236）は除く。名前行は 14px で 24px の判定は取れない（行の高さを変えると
         110px に収まらない）が、マウスではヘッダの空いた所を押しても同じく選べる（WCAG 2.5.8 の
         「同じ機能の別の部品」の例外）。名前のボタンはキーボードで選ぶための入口。 */
      // oxlint-disable-next-line no-await-in-loop
      buttons.push(...(await measureHits(head.locator("button:not(.head-name)"))));
      // oxlint-disable-next-line no-await-in-loop
      sliders.push(...(await measureHits(head.locator('input[type="range"]'))));
    }
    /* 3 本 ×（✕ S M FX 移調 ＋ バス 3 ＋ メーターの数字＝#242）＋ D ＋ R。 */
    expect(buttons).toHaveLength(3 * 9 + 2);
    expectAtLeast(buttons, 24);
    expect(sliders).toHaveLength(6);
    expectAtLeast(sliders, 24);
    await page.locator(".reel").evaluate((el) => (el.scrollTop = 0));
    /* 上段のマスター音量などのスライダー。 */
    expectAtLeast(await measureHits(page.locator('.deck input[type="range"]')), 24);
    /* Deck のバス名（押すと改名・#209）。フェーダーの上の段にあり、判定どうしが接している。 */
    const busNames = await measureHits(page.locator(".deck .busname"));
    expect(busNames).toHaveLength(3);
    expectAtLeast(busNames, 24);

    /* ドラムの格子とスライダー。以前は 390px でパネルが left:274px 固定のため格子が画面の
       外に出て、広い画面だけで測っていた。ドック（#152）に並ぶので両方の幅で測る。
       パネルのスライダーも、浮かせていた頃は行を詰めて 20〜21px だったのを 24px にした（#204）。 */
    await page.getByRole("button", { name: `${drum} のドラム`, exact: true }).click();
    await expect(page.getByTestId("drumpanel")).toBeVisible();
    expectAtLeast(await measureCells(page, ".drumpanel", ".drum-step"), 20);
    expectAtLeast(await measurePanelSliders(page, "drumpanel"), 24);
    await page.getByRole("button", { name: `${drum} のドラム`, exact: true }).click();
    await expect(page.getByTestId("drumpanel")).toHaveCount(0);

    /* FX パネルのスライダー（EQ / Room / コンプ）。コンプは ON にしてから測る。 */
    await page.getByRole("button", { name: "vocal_take_03_final のエフェクト", exact: true }).click();
    await expect(page.getByTestId("fxpanel")).toBeVisible();
    await page.getByTestId("fx-comp").click();
    expectAtLeast(await measurePanelSliders(page, "fxpanel"), 24);
    /* EQ のバンドのタブと、選んだバンドの ON（#246）。 */
    const eqButtons = page.getByTestId("fxpanel").locator('.eq-tab, [data-testid="fx-band-on"]');
    const eqHits: Hit[] = [];
    const eqCount = await eqButtons.count();
    for (let i = 0; i < eqCount; i++) {
      // oxlint-disable-next-line no-await-in-loop
      await eqButtons.nth(i).evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
      // oxlint-disable-next-line no-await-in-loop
      eqHits.push(...(await measureHits(eqButtons.nth(i))));
    }
    expect(eqHits).toHaveLength(7);
    expectAtLeast(eqHits, 24);
    await page.getByRole("button", { name: "エフェクトを閉じる" }).click();

    /* ピアノロールの格子とスライダー。 */
    await page.getByRole("button", { name: `${roll} のロール`, exact: true }).click();
    await expect(page.locator(".rollpanel")).toBeVisible();
    expectAtLeast(await measureCells(page, ".rollpanel", ".roll-cell"), 20);
    expectAtLeast(await measurePanelSliders(page, "rollpanel"), 24);
    await page.getByRole("button", { name: `${roll} のロール`, exact: true }).click();

    /* テンポのレーン（#216）の点。曲の頭（左端で止めてある）と、途中に足した点。 */
    await openMenu(page, "プロジェクト");
    await page.getByTestId("tempolane").click();
    const lane = (await page.getByTestId("tempo-lane").boundingBox())!;
    await page.mouse.dblclick(lane.x + 70 * 2, lane.y + lane.height / 2);
    await expect(page.getByTestId("tempo-point")).toHaveCount(2);
    expectAtLeast(await measureHits(page.getByTestId("tempo-point")), 24);
  });
}
