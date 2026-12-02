import { expect, load, makeTone, menu, setRange, test, wavWindowPeak } from "./helpers";

/** クリップの編集操作: 選択と削除・移動を除くドラッグ系（トリム・フェード）。 */

/* 選択は 2 段（#255）: ヘッダのクリックはトラック、波形のクリックはクリップ。Delete は
   クリップを選んでいればクリップだけ、トラックだけを選んでいればトラックを消す。 */
test("ヘッダで選んだトラックは Delete で消え、波形で選んだクリップは Delete でクリップだけが消える", async ({ page }) => {
  await load(page, [makeTone("sel1.wav", 440), makeTone("sel2.wav", 330)]);

  /* ヘッダの名前で選ぶ（トラックの選択）。そのトラックのクリップには細い枠だけ。 */
  await page.getByTestId("track-head").first().locator(".head-name").click();
  await expect(page.getByTestId("track-head").first()).toHaveClass(/selected/);
  await expect(page.getByTestId("clip").first()).toHaveClass(/track-picked/);
  await expect(page.getByTestId("clip").first()).not.toHaveClass(/selected/);

  /* Delete で選択中のトラックだけ消える。 */
  await page.keyboard.press("Delete");
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await expect(page.getByTestId("track-head")).toContainText("sel2");

  /* 選択が無い状態の Delete では何も起きない。 */
  await page.keyboard.press("Delete");
  await expect(page.getByTestId("track-head")).toHaveCount(1);

  /* 波形のクリックはクリップの選択（トラックも選ばれる）。再クリックで外れる。 */
  await page.getByTestId("clip").click();
  await expect(page.getByTestId("clip")).toHaveClass(/selected/);
  await expect(page.getByTestId("track-head")).toHaveClass(/selected/);
  await page.getByTestId("clip").click();
  await expect(page.getByTestId("clip")).not.toHaveClass(/selected/);

  /* クリップを選んで Delete → クリップだけ消え、空のトラックは残る（#255 の決定 5）。 */
  await page.getByTestId("clip").click();
  await page.keyboard.press("Delete");
  await expect(page.getByTestId("clip")).toHaveCount(0);
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await expect(page.getByTestId("log")).toContainText("トラックは空のまま残っています");
  /* Ctrl+Z で戻る。 */
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("clip")).toHaveCount(1);
});

test("クリップの左右端ドラッグでトリムできる", async ({ page }) => {
  await load(page, [makeTone("trim.wav", 440, 3)]);
  const before = await page.getByTestId("clip").boundingBox();
  if (!before) throw new Error("clip not found");

  /* 右端を 70px（既定ズームで 1 秒）左へ → 全長が 2 秒になる。 */
  const y = before.y + before.height / 2;
  await page.mouse.move(before.x + before.width - 4, y);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width - 4 - 70, y, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");
  const trimmed = await page.getByTestId("clip").boundingBox();
  if (!trimmed) throw new Error("clip not found");
  expect(trimmed.width).toBeLessThan(before.width - 60);

  /* 左端を 35px（0.5 秒）右へ → 頭が削れて開始位置がその分ずれる。
     offset が連動するので全長（0.5 + 1.5 = 2 秒）は変わらない。 */
  await page.mouse.move(trimmed.x + 4, y);
  await page.mouse.down();
  await page.mouse.move(trimmed.x + 4 + 35, y, { steps: 5 });
  await page.mouse.up();
  const headTrimmed = await page.getByTestId("clip").boundingBox();
  if (!headTrimmed) throw new Error("clip not found");
  expect(headTrimmed.x - trimmed.x).toBeGreaterThan(30);
  expect(headTrimmed.width).toBeLessThan(trimmed.width - 30);
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");

  /* トリム後も再生と書き出しが通る。 */
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 15_000 });
  expect((await download).suggestedFilename()).toBe("prism-river-mix.wav");
});

test("フェードアウトが書き出しに効く", async ({ page }) => {
  await load(page, [makeTone("fade.wav", 440, 2)]);
  const box = await page.getByTestId("clip").boundingBox();
  if (!box) throw new Error("clip not found");

  /* 右上のフェードハンドルを左端までドラッグ → フェードアウト 2 秒。 */
  const hx = box.x + box.width - 3;
  const hy = box.y + 5;
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  await page.mouse.move(hx - 140, hy, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId("log")).toContainText("アウト 2.00s");

  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  const file = await (await download).path();
  if (!file) throw new Error("download path unavailable");

  /* 音源は 0.5s ごとに同じ振幅でアタックを打ち直すので、素の書き出しなら
     0.5s 付近と 1.5s 付近のピークはほぼ同じ。線形フェードアウトが効いて
     いれば 1.5s 時点のゲインは 0.25 になり、比がはっきり開く。 */
  const head = wavWindowPeak(file, 0.45, 0.65);
  const tail = wavWindowPeak(file, 1.45, 1.65);
  expect(head).toBeGreaterThan(3000);
  expect(tail).toBeLessThan(head * 0.5);
});

/** 画面上の各点にあるクリップ内の部品の testid（fade-l / grip-l / clip …）。 */
async function hitsAt(page: import("@playwright/test").Page, points: [number, number][]) {
  return page.evaluate(
    (ps) =>
      ps.map(([x, y]) => document.elementFromPoint(x, y)?.closest("[data-testid]")?.getAttribute("data-testid") ?? null),
    points,
  );
}

async function hitAt(page: import("@playwright/test").Page, x: number, y: number) {
  return (await hitsAt(page, [[x, y]]))[0];
}

async function boxes(page: import("@playwright/test").Page, ids: string[]) {
  return Promise.all(
    ids.map(async (id) => {
      const b = await page.getByTestId(id).boundingBox();
      if (!b) throw new Error(`${id} not found`);
      return [id, b] as const;
    }),
  );
}

/* #157: フェードのハンドルは、フェード 0 でもクリップの内側に全体が見え、
   周囲 8px まで掴める。上端の帯はフェード、その下の端はトリムで重ならない。 */
test("フェード 0 のハンドルはクリップ内にあり、周囲 8px で掴める", async ({ page }) => {
  await load(page, [makeTone("handle.wav", 440, 2)]);
  const clip = await page.getByTestId("clip").boundingBox();
  if (!clip) throw new Error("clip not found");

  /* ハンドルの中心から上下左右・斜めに 8px 以内の点はすべてフェード。 */
  const offsets = [[0, 0], [-8, 0], [8, 0], [0, -8], [0, 8], [-5, -5], [5, 5], [-5, 5], [5, -5]];
  const points: [number, number][] = [];
  const expected: string[] = [];
  for (const [id, h] of await boxes(page, ["fade-l", "fade-r"])) {
    expect(h.x, id).toBeGreaterThanOrEqual(clip.x);
    expect(h.y, id).toBeGreaterThanOrEqual(clip.y);
    expect(h.x + h.width, id).toBeLessThanOrEqual(clip.x + clip.width);
    expect(h.y + h.height, id).toBeLessThanOrEqual(clip.y + clip.height);
    for (const [dx, dy] of offsets) {
      points.push([h.x + h.width / 2 + dx, h.y + h.height / 2 + dy]);
      expected.push(id);
    }
  }
  expect(await hitsAt(page, points)).toEqual(expected);

  /* 帯より下の端はトリム。左上の角（以前はグリップと重なっていた所）はフェード。 */
  expect(await hitAt(page, clip.x + 2, clip.y + 3)).toBe("fade-l");
  expect(await hitAt(page, clip.x + 6, clip.y + 5)).toBe("fade-l");
  expect(await hitAt(page, clip.x + 3, clip.y + clip.height / 2)).toBe("grip-l");
  expect(await hitAt(page, clip.x + clip.width - 3, clip.y + clip.height / 2)).toBe("grip-r");
});

test("左上のハンドルを掴むとフェードインが変わり、トリムされない", async ({ page }) => {
  await load(page, [makeTone("fadein.wav", 440, 2)]);
  const clip = await page.getByTestId("clip").boundingBox();
  const h = await page.getByTestId("fade-l").boundingBox();
  if (!clip || !h) throw new Error("clip not found");

  /* ハンドルの中心から少し外れた所（右下へ 6px）を掴んで 35px（0.5 秒）右へ。 */
  const x = h.x + h.width / 2 + 6;
  const y = h.y + h.height / 2 + 6;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 35, y, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId("log")).toContainText("fadein のフェード: イン 0.50s / アウト 0.00s");

  /* クリップの位置と幅は変わらない（頭が削れていない）。 */
  const after = await page.getByTestId("clip").boundingBox();
  if (!after) throw new Error("clip not found");
  expect(after.x).toBeCloseTo(clip.x, 0);
  expect(after.width).toBeCloseTo(clip.width, 0);
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");

  /* ハンドルはフェードの終端（0.5 秒＝35px）に付いて動く。 */
  const moved = await page.getByTestId("fade-l").boundingBox();
  if (!moved) throw new Error("fade-l not found");
  expect(moved.x + moved.width / 2 - clip.x).toBeGreaterThan(30);
  expect(moved.x + moved.width / 2 - clip.x).toBeLessThan(40);
});

/** クリップ名（.tag）の先頭1文字の矩形。 */
async function firstCharBox(page: import("@playwright/test").Page) {
  return page.getByTestId("clip-tag").evaluate((el) => {
    const r = document.createRange();
    const text = el.firstChild;
    if (!text) throw new Error("tag has no text");
    r.setStart(text, 0);
    r.setEnd(text, 1);
    const b = r.getBoundingClientRect();
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  });
}

/** "rgb(…)" / "rgba(…)" を数値の配列に。 */
function rgba(c: string): number[] {
  const m = c.match(/[\d.]+/g);
  if (!m) throw new Error(`unparsable colour ${c}`);
  return m.map(Number);
}

/** WCAG の相対輝度。 */
function luminance(c: number[]): number {
  const [r, g, b] = c
    .slice(0, 3)
    .map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG のコントラスト比。 */
function contrast(a: number[], b: number[]): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

type Rect = { x: number; y: number; width: number; height: number };
const intersects = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/* #157 レビュー: 帯の中のフェードの丸がクリップ名の先頭や途中を隠さない。 */
test("フェードのハンドルはクリップ名の先頭文字に重ならない", async ({ page }) => {
  await load(page, [makeTone("vocal-take.wav", 440, 2)]);
  const check = async () => {
    const ch = await firstCharBox(page);
    expect(ch.width).toBeGreaterThan(0);
    for (const [id, h] of await boxes(page, ["fade-l", "fade-r"])) expect(intersects(ch, h), id).toBe(false);
  };
  await check();

  /* フェードイン 0.5s（35px）を付けても重ならない。 */
  const h = await page.getByTestId("fade-l").boundingBox();
  if (!h) throw new Error("fade-l not found");
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 + 35, h.y + h.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId("log")).toContainText("イン 0.50s");
  await check();
});

/* #157 再レビュー: 名前は帯の下（波形の上）にあるので、地の色を敷いて読めるように
   し、フェードの陰影より手前に出す。音の大きい素材（ピーク 0.7）＋フェードイン 1.5s
   で、両テーマとも文字と地のコントラストが 4.5:1 以上、先頭文字の位置で一番手前に
   あるのが名前であること。 */
test("クリップ名は波形とフェードの陰影の上でも読める", async ({ page }) => {
  await load(page, [makeTone("vocal-take.wav", 440, 3)]);
  const h = await page.getByTestId("fade-l").boundingBox();
  if (!h) throw new Error("fade-l not found");
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 + 105, h.y + h.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId("log")).toContainText("vocal-take のフェード: イン 1.50s");

  const ch = await firstCharBox(page);
  const shade = await page.locator(".fade-shade.l").boundingBox();
  if (!shade) throw new Error("fade-shade not found");
  /* 先頭文字は陰影の範囲に入っている（陰影より手前かを確かめる意味がある）。 */
  expect(ch.x + ch.width).toBeLessThan(shade.x + shade.width);

  const check = async (colorScheme: "dark" | "light") => {
    await page.emulateMedia({ colorScheme });
    expect(await hitAt(page, ch.x + ch.width / 2, ch.y + ch.height / 2), colorScheme).toBe("clip-tag");
    const cs = await page.getByTestId("clip-tag").evaluate((el) => {
      const c = getComputedStyle(el);
      return { fg: c.color, bg: c.backgroundColor };
    });
    const fg = rgba(cs.fg);
    const bg = rgba(cs.bg);
    /* 地が半透明だと下の波形の色で変わるので、不透明であることも条件にする。 */
    expect(bg[3] ?? 1, colorScheme).toBe(1);
    expect(contrast(fg, bg), `${colorScheme} ${cs.fg} on ${cs.bg}`).toBeGreaterThanOrEqual(4.5);
  };
  await check("dark");
  await check("light");
});

/* #157 レビュー: フェードインが終端まで来ても（フェードアウト 0）、上端の帯の右端を
   掴めばフェードインを縮められる。以前は fade-r が上に重なって掴めなかった。 */
test("フェードインを全長まで伸ばしても、右端の帯を掴んで縮められる", async ({ page }) => {
  await load(page, [makeTone("full.wav", 440, 2)]);
  const clip = await page.getByTestId("clip").boundingBox();
  const h = await page.getByTestId("fade-l").boundingBox();
  if (!clip || !h) throw new Error("clip not found");
  const y = h.y + h.height / 2;

  await page.mouse.move(h.x + h.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 + 200, y, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByTestId("log")).toContainText("full のフェード: イン 2.00s / アウト 0.00s");

  /* 右端近くの帯を掴んで 70px（1 秒）左へ → フェードインが 1.00s に縮む。 */
  const x = clip.x + clip.width - 4;
  expect(await hitAt(page, x, y)).toBe("fade-l");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 70, y, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId("log")).toContainText("full のフェード: イン 1.00s / アウト 0.00s");
});

test("最小ズームの数 px のクリップでも、移動・トリム・フェードの領域が残る", async ({ page }) => {
  /* 1 秒 × 最小ズーム 8px/s ＝ 幅 8px（枠線 1px ずつを除いた中身は 6px）。 */
  await load(page, [makeTone("tiny.wav", 440, 1)]);
  await setRange(page, "#zoom", 8);
  const clip = page.getByTestId("clip");
  await expect.poll(async () => (await clip.boundingBox())?.width).toBe(8);
  const b = await clip.boundingBox();
  if (!b) throw new Error("clip not found");

  /* ハンドルとグリップはクリップからはみ出さない。 */
  for (const [id, h] of await boxes(page, ["fade-l", "fade-r", "grip-l", "grip-r"])) {
    expect(h.x, id).toBeGreaterThanOrEqual(b.x);
    expect(h.x + h.width, id).toBeLessThanOrEqual(b.x + b.width);
  }
  /* 中身 6px の内訳: 上端の帯は左右半分ずつフェード、下は端 1.5px ずつがトリム、
     真ん中 3px が移動。 */
  const midX = b.x + b.width / 2;
  const lowY = b.y + b.height * 0.75;
  expect(await hitAt(page, b.x + 2, b.y + 5)).toBe("fade-l");
  expect(await hitAt(page, b.x + 6, b.y + 5)).toBe("fade-r");
  expect(await hitAt(page, b.x + 1.5, lowY)).toBe("grip-l");
  expect(await hitAt(page, b.x + 6.5, lowY)).toBe("grip-r");
  expect(await hitAt(page, midX, lowY)).toBe("clip");

  /* 真ん中の下側を掴めば移動になる。 */
  await page.mouse.move(midX, lowY);
  await page.mouse.down();
  await page.mouse.move(midX + 16, lowY, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByTestId("log")).toContainText("tiny の開始位置: 2.00s");
});

/* #66: クリップ移動のスナップ。既定ズーム 70px/s・しきい値 8px（約0.11s）。 */
test("移動中に他クリップの端へスナップし、Shift で切れる", async ({ page }) => {
  /* a は 2 秒。b(1秒) を a の終端（2.00s）の少し手前までドラッグする。 */
  await load(page, [makeTone("snapA.wav", 440, 2), makeTone("snapB.wav", 330, 1)]);
  const clipB = page.getByTestId("clip").nth(1);
  const box = await clipB.boundingBox();
  if (!box) throw new Error("clip not found");
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  /* +136px（= 1.94s 相当）。しきい値内なので 2.00s に吸着し、枠色が変わる。 */
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 136, cy, { steps: 5 });
  await expect(clipB).toHaveClass(/snapped/);
  await page.mouse.up();
  await expect(clipB).not.toHaveClass(/snapped/);
  await expect(page.getByTestId("log")).toContainText("snapB の開始位置: 2.00s");

  /* Shift ドラッグはスナップしない: 2.00s から +5px（≒0.07s）動かすと端数のまま。 */
  const moved = await clipB.boundingBox();
  if (!moved) throw new Error("clip not found");
  const mx = moved.x + moved.width / 2;
  await page.keyboard.down("Shift");
  await page.mouse.move(mx, cy);
  await page.mouse.down();
  await page.mouse.move(mx + 5, cy, { steps: 2 });
  await expect(clipB).not.toHaveClass(/snapped/);
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(page.getByTestId("log")).toContainText("snapB の開始位置: 2.07s");

  /* 0 秒にも吸着する: 先頭付近まで戻すとぴったり 0.00s。 */
  const back = await clipB.boundingBox();
  if (!back) throw new Error("clip not found");
  const bx = back.x + back.width / 2;
  await page.mouse.move(bx, cy);
  await page.mouse.down();
  await page.mouse.move(bx - Math.round(2.07 * 70) + 4, cy, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId("log")).toContainText("snapB の開始位置: 0.00s");
});

/* #84: トリムのスナップ。移動（#66）と同じ流儀で、他クリップの端に吸着する。
   トリムは素材の全長までしか伸ばせないので、**縮める**方向で吸着させる。 */

/** 2本目を右へ 4 秒ぶん動かす（既定ズーム 70px/s）。戻り値は1本目のクリップ。 */
async function layout(page: import("@playwright/test").Page) {
  const second = page.getByTestId("clip").nth(1);
  const b0 = await second.boundingBox();
  if (!b0) throw new Error("clip not found");
  const by = b0.y + b0.height / 2;
  await page.mouse.move(b0.x + b0.width / 2, by);
  await page.mouse.down();
  await page.mouse.move(b0.x + b0.width / 2 + 280, by, { steps: 6 });
  await page.mouse.up();
  return { first: page.getByTestId("clip").first(), second };
}

test("右端のトリムが隣のクリップの開始位置にスナップする", async ({ page }) => {
  /* 1本目は 0〜6秒。2本目を 4秒 に置き、そこをスナップ点にする。 */
  await load(page, [makeTone("snapA.wav", 440, 6), makeTone("snapB.wav", 330, 2)]);
  const { first, second } = await layout(page);

  /* 1本目の右端（6秒）を 4秒 の少し手前まで縮める。ぴったり 140px 縮めると
     目分量でも一致してしまうので、4px 足りない位置で離す。 */
  const a0 = await first.boundingBox();
  if (!a0) throw new Error("clip not found");
  const ay = a0.y + a0.height / 2;
  await page.mouse.move(a0.x + a0.width - 4, ay);
  await page.mouse.down();
  await page.mouse.move(a0.x + a0.width - 4 - 136, ay, { steps: 6 });
  /* 吸着中は枠色が変わる（移動と同じ .snapped）。 */
  await expect(first).toHaveClass(/snapped/);
  await page.mouse.up();

  /* 4秒ちょうどで止まっていれば、2本目の開始と隙間なく繋がっている。 */
  const a1 = await first.boundingBox();
  const b1 = await second.boundingBox();
  if (!a1 || !b1) throw new Error("clip not found");
  expect(Math.abs(a1.x + a1.width - b1.x)).toBeLessThan(1);
});

test("Shift ドラッグならトリムは吸着しない", async ({ page }) => {
  await load(page, [makeTone("nosnapA.wav", 440, 6), makeTone("nosnapB.wav", 330, 2)]);
  const { first, second } = await layout(page);

  const a0 = await first.boundingBox();
  if (!a0) throw new Error("clip not found");
  const ay = a0.y + a0.height / 2;
  await page.keyboard.down("Shift");
  await page.mouse.move(a0.x + a0.width - 4, ay);
  await page.mouse.down();
  await page.mouse.move(a0.x + a0.width - 4 - 136, ay, { steps: 6 });
  await expect(first).not.toHaveClass(/snapped/);
  await page.mouse.up();
  await page.keyboard.up("Shift");

  /* 吸着しないので、離した位置のまま（このドラッグ量では 4px 行き過ぎて重なる）。
     符号は問わず「隣の端に揃っていない」ことを見る。 */
  const a1 = await first.boundingBox();
  const b1 = await second.boundingBox();
  if (!a1 || !b1) throw new Error("clip not found");
  expect(Math.abs(b1.x - (a1.x + a1.width))).toBeGreaterThan(1);
});

/* #77: トラックの複製。設定ごと写り、複製側が選択される。 */
test("選択したトラックを Ctrl+D で複製できる", async ({ page }) => {
  await load(page, [makeTone("dup.wav", 440, 2)]);

  /* 音量を 50 に変えてから複製 → 複製側にも 50 が写る。 */
  await page.getByLabel("dup の音量").evaluate((el, v) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    set?.call(el, String(v));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, 0.5);
  await expect(page.getByTestId("track-head").first()).toContainText("50");

  await page.getByTestId("clip").click();
  await page.keyboard.press("Control+d");
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await expect(page.getByTestId("track-head").nth(1)).toContainText("dup のコピー");
  await expect(page.getByTestId("track-head").nth(1)).toContainText("50");
  /* 複製側が選択されている（トラックの選択・#255）。 */
  await expect(page.getByTestId("track-head").nth(1)).toHaveClass(/selected/);
  await expect(page.getByTestId("clip").nth(1)).toHaveClass(/track-picked/);

  /* 選択を外すと Ctrl+D は何もしない。 */
  await page.getByTestId("track-head").nth(1).locator(".head-name").click();
  await expect(page.getByTestId("track-head").nth(1)).not.toHaveClass(/selected/);
  await page.keyboard.press("Control+d");
  await expect(page.getByTestId("track-head")).toHaveCount(2);
});

/* パターンはディープコピー: 複製側の格子を編集しても元は変わらない。 */
test("ドラムトラックの複製は元と独立して編集できる", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect(page.getByTestId("drumpanel")).toBeVisible();
  const title = page.getByTestId("drumpanel").locator(".fx-top b");

  /* 追加したトラックは選択済み（#76。トラックの選択なのでクリップは細い枠・#255）。
     ボタンにフォーカスが残っているとキーが素通りするので、何も起きない場所を押して
     フォーカスを外してから Ctrl+D。 */
  await expect(page.getByTestId("clip")).toHaveClass(/track-picked/);
  await page.locator(".rack-top").click();
  await page.keyboard.press("Control+d");
  await expect(page.getByTestId("track-head")).toHaveCount(2);

  /* 選択は複製側へ移り、開いたままのパネルも追従する（#76）。四つ打ちのキック1拍目を消す。 */
  await expect(title).toHaveText("ドラム 1 のコピー");
  await expect(page.getByTestId("drum-kick-0")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("drum-kick-0").click();
  await expect(page.getByTestId("drum-kick-0")).toHaveAttribute("aria-pressed", "false");

  /* 元トラックのパネルに切り替えると、キック1拍目は残っている。 */
  await page.getByRole("button", { name: "ドラム 1 のドラム", exact: true }).click();
  await expect(title).toHaveText("ドラム 1");
  await expect(page.getByTestId("drum-kick-0")).toHaveAttribute("aria-pressed", "true");
});

/* #78: 右クリックメニュー（段1: 複製 / 削除）。 */
test("右クリックメニューから複製と削除ができる", async ({ page }) => {
  await load(page, [makeTone("ctx.wav", 440)]);

  /* クリップの右クリック → メニューが出て、そのトラックが選択される。 */
  await page.getByTestId("clip").click({ button: "right" });
  await expect(page.getByTestId("ctxmenu")).toBeVisible();
  await expect(page.getByTestId("clip")).toHaveClass(/selected/);

  /* 複製 → 1本増えてメニューは閉じる。 */
  await page.getByRole("menuitem", { name: "複製" }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await expect(page.getByTestId("ctxmenu")).toHaveCount(0);

  /* ヘッダの右クリック → 削除で減る。 */
  await page.getByTestId("track-head").nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "削除" }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1);

  /* Escape で閉じる。 */
  await page.getByTestId("clip").click({ button: "right" });
  await expect(page.getByTestId("ctxmenu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("ctxmenu")).toHaveCount(0);

  /* 外側クリックで閉じる（トラック数は変わらない）。 */
  await page.getByTestId("clip").click({ button: "right" });
  await expect(page.getByTestId("ctxmenu")).toBeVisible();
  await page.locator(".rack-top").click();
  await expect(page.getByTestId("ctxmenu")).toHaveCount(0);
  await expect(page.getByTestId("track-head")).toHaveCount(1);

  /* 何もない場所の右クリックでは自前メニューを出さない。 */
  await page.locator(".rack-top").click({ button: "right" });
  await expect(page.getByTestId("ctxmenu")).toHaveCount(0);
});
