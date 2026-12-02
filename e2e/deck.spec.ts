import { closeMenu, expect, load, makeTone, menu, menuItem, openMenu, setTimeSig, test, type Page } from "./helpers";

/**
 * #160: Deck のボタン 12〜13 個を 追加 / 書き出し / プロジェクト の3つのメニューに
 * まとめ、1280×720 でも Deck を1段に収める。どの操作もメニューから届くこと、
 * メニューがキーボードだけで使えることを固定する。
 */

const ALL: Record<"追加" | "書き出し" | "プロジェクト", (string | RegExp)[]> = {
  追加: ["音声を追加", "ドラムを追加", "打ち込みを追加"],
  書き出し: ["WAV で書き出す", /^選択範囲を WAV で書き出す/, "webm で書き出す", "MP3 で書き出す", "レンダーを試聴"],
  プロジェクト: [
    "プロジェクトを読み込む",
    "プロジェクトを保存（この端末）",
    "ファイルに書き出す（.prism）",
    "前回を復元",
    "新規プロジェクト",
    "保存データを消す",
  ],
};

/** Deck が1段に収まっていること（2段に折り返すと 100px を超える）。 */
async function expectOneRow(page: Page) {
  const height = await page.locator(".deck").evaluate((e) => e.getBoundingClientRect().height);
  expect(height).toBeLessThan(80);
}

/*
 * 右端の余り（.spacer の幅）の下限（#205）。#195 では E2E が代替フォントで描いていて、余りが
 * 手元と CI で 40px 近く違ったため下限を置けなかった。今は E2E のフォントを e2e/fonts/ に固定
 * したので、余りの差は 10px ほどに縮んだ（書き出し中で 1280 / 1366 / 1440 が 手元 115 / 104 / 114px、
 * CI 104 / 93 / 105px）。残りの差はフォントではなく、CI の Chromium が字の送りを整数 px に丸める
 * ことによる（Plex Mono 23px の「00:03.00」が手元 110.4px、CI 112px）。CI の方が狭く出る。
 * 下限の 24px は、テストの字形（Noto Sans JP・Symbols 2）と本番の端末のフォント（Mac の
 * Hiragino など）の差の分の、2文字ぶんほどの逃げ。
 */
const SLACK = 24;
test("書き出し中でも 1280 / 1366 / 1440 で Deck の右端に余りが残る", async ({ page }) => {
  await load(page, [makeTone("deck7.wav", 440, 1)]);
  for (const width of [1280, 1366, 1440]) {
    // oxlint-disable-next-line no-await-in-loop
    await page.setViewportSize({ width, height: 800 });
    /* 書き出し中はメニューのボタンが「書き出し」→「書き出し中」に1文字伸びる。本物の書き出しは
       すぐ終わって測る間がないので、文言だけ差し替えて同じ評価の中で測り、すぐ戻す。 */
    // oxlint-disable-next-line no-await-in-loop
    const [spacer, height] = await page.getByTestId("menu-export").evaluate((button) => {
      const label = button.firstChild as Text;
      const before = label.data;
      label.data = "書き出し中";
      const result = [
        document.querySelector(".deck > .spacer")!.getBoundingClientRect().width,
        document.querySelector(".deck")!.getBoundingClientRect().height,
      ];
      label.data = before;
      return result;
    });
    expect(height, `${width}px の Deck の高さ`).toBeLessThan(80);
    expect(spacer, `${width}px の右端の余り`).toBeGreaterThanOrEqual(SLACK);
  }
});

test("1366×768 でもアプリ名を出したまま1段に収まる", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await load(page, [makeTone("deck0.wav", 440, 1)]);
  /* 見た目から外すときは .brand を 1px に clip するだけで、中の h1 は自分の幅を保つ。
     h1 の箱では外れたことが分からないので、.brand の箱と、h1 の中心に実際に h1 が
     描かれていること（elementFromPoint）で見る。 */
  expect((await page.locator(".brand").boundingBox())?.width ?? 0).toBeGreaterThan(50);
  const onTop = await page.locator(".brand h1").evaluate((h) => {
    const r = h.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && h.contains(hit);
  });
  expect(onTop).toBe(true);
  await expectOneRow(page);
  /* 1280 では見た目から外す（見出しとしては残る）。 */
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(page.getByRole("heading", { name: "Prism River" })).toHaveCount(1);
  expect((await page.locator(".brand").boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
});

/* フェーダーは本当に足りない幅でだけ短くする（短いほどマウスで合わせにくい）。
   幅ごとの長さ（マスター / バス / ズーム）と、#204 の当たり判定（高さ 24px）を固定する。 */
const FADERS: [number, [number, number, number]][] = [
  [1600, [88, 48, 76]],
  [1500, [88, 48, 76]],
  [1440, [72, 40, 64]],
  [1366, [60, 32, 52]],
  [1280, [60, 32, 52]],
  [1024, [88, 48, 76]], // どのみち折り返す幅では元の長さ
  [390, [88, 48, 76]],
];
/** Deck のスライダー（マスター・バス3本・ズーム）の、実際に押せる高さ（px）。 */
function hitHeights(page: Page) {
  return page.locator(".deck input[type=range]").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hits = (y: number) => {
        const at = document.elementFromPoint(cx, y);
        return !!at && el.contains(at);
      };
      const run = (dy: number) => {
        let n = 0;
        while (n < 40 && hits(cy + dy * (n + 1))) n++;
        return n;
      };
      return hits(cy) ? run(-1) + run(1) + 1 : 0;
    }),
  );
}

test("フェーダーは幅に応じた長さで、当たり判定は 24px を保つ", async ({ page }) => {
  await load(page, [makeTone("deck5.wav", 440, 1)]);
  const sizes = () =>
    page.evaluate(() =>
      ["#mVol", "#busvol-strings", "#zoom"].map((s) => {
        const r = document.querySelector(s)!.getBoundingClientRect();
        return [Math.round(r.width), Math.round(r.height)];
      }),
    );
  for (const [width, lengths] of FADERS) {
    // oxlint-disable-next-line no-await-in-loop
    await page.setViewportSize({ width, height: 800 });
    // oxlint-disable-next-line no-await-in-loop
    const got = await sizes();
    expect(got.map(([w]) => w), `${width}px のフェーダーの長さ`).toEqual(lengths);
    for (const [, h] of got) expect(h, `${width}px のフェーダーの高さ`).toBeGreaterThanOrEqual(24);
    /* 折り返す幅では、上下の段のスライダーが当たり判定（上下へ 5px はみ出す・#204）を
       食い合わないこと。箱の高さは常に 24px なので、中心から elementFromPoint で外へ
       たどって、実際に押せる高さを測る（hit-targets.spec と同じ測り方）。 */
    // oxlint-disable-next-line no-await-in-loop
    if (width < 1260) expect(await hitHeights(page), `${width}px のフェーダーの当たり判定`).toEqual([24, 24, 24, 24, 24]);
    /* 1段に収めるために縮める幅では、実際に1段になっている。 */
    // oxlint-disable-next-line no-await-in-loop
    if (width >= 1260) await expectOneRow(page);
  }
});

/* #209: バス名はユーザーが付ける。名前の長さで Deck が伸びて折り返さないよう、名前は
   フェーダーの上の段に置き、幅は頭打ちにしている。3本とも上限（12 文字）の名前でも1段のまま。 */
test("バス名を3本とも長くしても Deck は1段に収まる", async ({ page }) => {
  await load(page, [makeTone("deck6.wav", 440, 1)]);
  for (const id of ["strings", "winds", "keys"]) {
    /* 1本ずつ順に改名する。 */
    // oxlint-disable-next-line no-await-in-loop
    await page.getByTestId(`busname-${id}`).click();
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.type("ストリングスとブラスとコ");
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press("Enter");
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.getByTestId(`busname-${id}`)).toHaveText("ストリングスとブラスとコ");
  }
  for (const [width] of FADERS.filter(([w]) => w >= 1260)) {
    // oxlint-disable-next-line no-await-in-loop
    await page.setViewportSize({ width, height: 800 });
    // oxlint-disable-next-line no-await-in-loop
    await expectOneRow(page);
  }
});

/* #219: 拍子は LCD の下段（左に拍子、右に全長）に置く。下段は上段（テンポ・BPM・TAP）が
   決めた列の幅の中に収めるので、どの拍子でも LCD の大きさは変わらない。
   長いバス名と重なっても 1 段のままで、右端に余りが残ること。 */

/** 下段の箱。右の列（.clock-side）・拍子のボタン・全長（箱と、切れずに入っているか）。 */
function underRow(page: Page) {
  return page.locator(".clock-under").evaluate((row) => {
    const side = row.closest(".clock-side")!.getBoundingClientRect();
    const sig = row.querySelector(".timesig")!.getBoundingClientRect();
    const total = row.querySelector("i")!;
    const len = total.getBoundingClientRect();
    const self = row.getBoundingClientRect();
    return {
      side: { left: side.left, right: side.right },
      row: { left: self.left, right: self.right },
      sig: { left: sig.left, right: sig.right },
      len: { left: len.left, right: len.right },
      clipped: total.scrollWidth > total.clientWidth,
    };
  });
}
test("いちばん桁の多い拍子（12/16）と長いバス名でも Deck は1段に収まる", async ({ page }) => {
  await load(page, [makeTone("deck8.wav", 440, 1)]);
  const lcdBox = () => page.locator(".clock").evaluate((e) => e.getBoundingClientRect());
  const before = await lcdBox();
  await setTimeSig(page, 12, 16);
  const after = await lcdBox();
  expect(after.height).toBe(before.height);
  expect(after.width).toBe(before.width);
  /* 下段は右の列の中に収まる。5 文字の拍子（12/16・16/16）でも、拍子と全長のあいだに
     間隔の 4px より 2px 以上の余りがあり、全長は切れていない（手元は 12px、字の送りを
     整数 px に丸める CI は 8px ほど）。 */
  for (const [num, den] of [[12, 16], [16, 16]] as const) {
    // oxlint-disable-next-line no-await-in-loop
    await setTimeSig(page, num, den);
    // oxlint-disable-next-line no-await-in-loop
    const u = await underRow(page);
    const label = `${num}/${den}`;
    expect(u.row.left, label).toBeCloseTo(u.side.left, 1);
    expect(u.row.right, label).toBeCloseTo(u.side.right, 1);
    expect(u.sig.left, label).toBeGreaterThanOrEqual(u.side.left - 0.1);
    expect(u.len.right, label).toBeLessThanOrEqual(u.side.right + 0.1);
    expect(u.len.left - u.sig.right, label).toBeGreaterThanOrEqual(6);
    expect(u.clipped, label).toBe(false);
  }
  /* 100 分を超える全長（9 文字）。止まっている間は時計を描き直さないので、文字だけ差し替えて
     測る。5 文字の拍子と重なると列に入りきらないが、全長の側が列の中で切れるだけで、
     右の列からはみ出さず、拍子にも重ならない。 */
  await page.locator(".clock i span:last-child").evaluate((s) => (s.textContent = "123:45.67"));
  const long = await underRow(page);
  expect(long.len.right).toBeLessThanOrEqual(long.side.right + 0.1);
  expect(long.len.left).toBeGreaterThanOrEqual(long.sig.right + 3.9);
  expect((await lcdBox()).width).toBe(before.width);
  /* 3 文字の拍子なら、100 分を超える全長も切れずに入る。 */
  await setTimeSig(page, 4, 4);
  await page.locator(".clock i span:last-child").evaluate((s) => (s.textContent = "123:45.67"));
  expect((await underRow(page)).clipped).toBe(false);
  await setTimeSig(page, 12, 16);
  for (const id of ["strings", "winds", "keys"]) {
    // oxlint-disable-next-line no-await-in-loop
    await page.getByTestId(`busname-${id}`).click();
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.type("ストリングスとブラスとコ");
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press("Enter");
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.getByTestId(`busname-${id}`)).toHaveText("ストリングスとブラスとコ");
  }
  for (const width of [1260, 1280, 1366, 1440, 1500, 1600, 1679, 1680]) {
    // oxlint-disable-next-line no-await-in-loop
    await page.setViewportSize({ width, height: 800 });
    // oxlint-disable-next-line no-await-in-loop
    await expectOneRow(page);
    // oxlint-disable-next-line no-await-in-loop
    const spacer = await page.locator(".deck > .spacer").evaluate((e) => e.getBoundingClientRect().width);
    /* 1260 は 1 段に収まる下限の幅で、余りは 26px ほど（手元。CI は 10px ほど狭く出る）。
       余りの下限を見るのは、ほかのテストと同じ 1280 以上。 */
    if (width >= 1280) expect(spacer, `${width}px の右端の余り`).toBeGreaterThanOrEqual(SLACK);
  }
});

test("1280×720 で Deck は1段に収まり、全部の操作にメニューから届く", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  /* 保存データがある状態にして、条件つきの「前回を復元」「保存データを消す」も出す。 */
  await load(page, [makeTone("deck1.wav", 440, 2), makeTone("deck2.wav", 550, 2)]);
  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを保存しました");
  await page.getByRole("button", { name: /^deck1 を削除$/ }).click();
  await page.getByRole("button", { name: /^deck2 を削除$/ }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(0);

  /* 1段 = キー（34px）＋上下の余白。2段に折り返すと 110px を超える。 */
  await expectOneRow(page);

  /* メニューは1つずつしか開かないので、順に開いて確かめる。 */
  const check = async (name: keyof typeof ALL) => {
    const list = await openMenu(page, name);
    await Promise.all(
      ALL[name].map((item) =>
        expect(list.getByRole("menuitem", { name: item, exact: typeof item === "string" })).toHaveCount(1),
      ),
    );
    /* 画面からはみ出さない。 */
    const box = await list.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 1280 && box.y + box.height <= 720).toBe(true);
    await closeMenu(page);
  };
  await check("追加");
  await check("書き出し");
  await check("プロジェクト");
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("autosave")).toHaveAttribute("role", "menuitemcheckbox");
  /* 拍の格子へのスナップ（#212）も同じメニューの切り替え。Deck 本体には足さない。 */
  await expect(page.getByTestId("gridsnap")).toHaveAttribute("role", "menuitemcheckbox");
  await expect(page.getByTestId("gridsnap")).toHaveAttribute("aria-checked", "true");
});

test("メニューはキーボードだけで開いて選べ、Escape でボタンに戻る", async ({ page }) => {
  const add = page.getByTestId("menu-add");
  await expect(add).toHaveAttribute("aria-haspopup", "menu");
  await expect(add).toHaveAttribute("aria-expanded", "false");

  /* Enter で開くと先頭の項目にフォーカスが入る。 */
  await add.focus();
  await page.keyboard.press("Enter");
  await expect(add).toHaveAttribute("aria-expanded", "true");
  const items = page.getByRole("menu").getByRole("menuitem");
  await expect(items.nth(0)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(items.nth(2)).toBeFocused();
  /* 末尾から ↓ で先頭へ回る。 */
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(0)).toBeFocused();

  /* Escape で閉じ、フォーカスは開いたボタンへ戻る。 */
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(add).toBeFocused();
  await expect(add).toHaveAttribute("aria-expanded", "false");

  /* ↓ でも開ける。Space で項目を実行でき、再生には化けない（#168 の ownsKeys）。 */
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(0)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toHaveText("ドラムを追加");
  await page.keyboard.press("Space");
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(add).toBeFocused();
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();

  /* 項目は Tab の移動先に入らない。先頭の項目から Tab 1回でメニューを閉じ、
     次の要素（書き出しのボタン）へ進む。 */
  await page.keyboard.press("Enter");
  await expect(items.nth(0)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByTestId("menu-export")).toBeFocused();
  await expect(add).toHaveAttribute("aria-expanded", "false");

  /* Shift+Tab は開いたボタンへ戻して閉じる。 */
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menu")).toHaveCount(1);
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByTestId("menu-export")).toBeFocused();

  /* ↑ で開くと末尾（押せる項目のうち最後）に入る。 */
  const project = page.getByTestId("menu-project");
  await project.focus();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("menu").locator("[role^=menuitem]:not([disabled])").last()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(project).toBeFocused();
});

test("開いたままウィンドウ幅を変えると閉じる（位置がボタンからずれるため）", async ({ page }) => {
  await openMenu(page, "追加");
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test(".prism の書き出し中は、閉じたプロジェクトのボタンにも出る", async ({ page }) => {
  await load(page, [makeTone("deck4.wav", 440, 1)]);
  /* まとめる処理の途中で止め、書き出し中の表示を見る。 */
  await page.evaluate(() => {
    const orig = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function () {
      Blob.prototype.arrayBuffer = orig;
      document.documentElement.dataset.packing = "yes";
      await new Promise<void>((r) => window.addEventListener("finish-pack", () => r(), { once: true }));
      return orig.call(this);
    };
  });
  const download = page.waitForEvent("download");
  await menu(page, "プロジェクト", "ファイルに書き出す（.prism）");
  await expect(page.locator("html")).toHaveAttribute("data-packing", "yes");
  await expect(page.getByTestId("menu-project")).toHaveText(/書き出し中/);
  const item = await menuItem(page, "プロジェクト", "ファイルに書き出し中 …");
  await expect(item).toBeDisabled();
  await closeMenu(page);
  await page.evaluate(() => window.dispatchEvent(new Event("finish-pack")));
  await download;
  await expect(page.getByTestId("log")).toContainText("プロジェクトを書き出しました");
  await expect(page.getByTestId("menu-project")).toHaveText(/^プロジェクト/);
});

test("トラックが無い・書き出し中などの無効状態がメニュー項目に乗る", async ({ page }) => {
  const exp = await openMenu(page, "書き出し");
  await Promise.all(
    ["WAV で書き出す", "webm で書き出す", "MP3 で書き出す", "レンダーを試聴"].map((name) =>
      expect(exp.getByRole("menuitem", { name, exact: true })).toBeDisabled(),
    ),
  );
  /* 押せる項目が無くても Escape で閉じられる。 */
  await closeMenu(page);
  await expect(page.getByTestId("menu-export")).toBeFocused();

  const proj = await openMenu(page, "プロジェクト");
  await expect(proj.getByRole("menuitem", { name: "プロジェクトを保存（この端末）" })).toBeDisabled();
  await expect(proj.getByRole("menuitem", { name: "新規プロジェクト" })).toBeDisabled();
  await expect(proj.getByRole("menuitem", { name: "プロジェクトを読み込む" })).toBeEnabled();
  /* 外側を押すと閉じる。 */
  await page.getByTestId("log").click();
  await expect(page.getByRole("menu")).toHaveCount(0);

  await load(page, [makeTone("deck3.wav", 440, 1)]);
  await openMenu(page, "書き出し");
  await expect(page.getByRole("menuitem", { name: "WAV で書き出す", exact: true })).toBeEnabled();
});
