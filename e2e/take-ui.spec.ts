import { expect, menu, peakMeter, savedProject, setTempo, test, wavWindowHz, type Page } from "./helpers";
import { shortTakes, threeTakes } from "./take-fixture";

/**
 * テイクの切り替え・削除（#165）。テイクが2つ以上あるトラックは、クリップに
 * 「テイク 2 / 3」を出す。押すと一覧が開き、選ぶと切り替わる。
 *
 * 土台は3テイクのトラック（330Hz・2秒 / 550Hz・3秒 / 770Hz・4秒、使っている
 * のは2つ目）と、ミュートした普通のトラック1本。
 */

async function open(page: Page, name: string) {
  const { path } = await threeTakes(name);
  await page.setInputFiles("[data-testid=picker]", path);
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
}

async function exportHz(page: Page): Promise<number> {
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 30_000 });
  const p = await (await download).path();
  if (!p) throw new Error("download path unavailable");
  return wavWindowHz(p, 0.5, 1.5);
}

const badge = (page: Page) => page.getByTestId("take-badge");
const clipWidth = (page: Page) =>
  page.getByTestId("clip").first().evaluate((el) => Math.round(el.getBoundingClientRect().width));
const savedTakes = async (page: Page) =>
  (await savedProject(page))?.tracks[0]?.takes?.map((k) => k?.srcName ?? null) ?? null;

test("テイクが2つ以上あるトラックにだけ、テイク番号が出る", async ({ page }) => {
  await open(page, "ui-badge.prism");
  await expect(badge(page)).toHaveCount(1);
  await expect(badge(page)).toHaveText(/テイク 2 \/ 3/);
  await expect(page.getByTestId("lane").first().getByTestId("take-badge")).toHaveCount(1);
  await expect(page.getByTestId("lane").nth(1).getByTestId("take-badge")).toHaveCount(0);
});

test("一覧からテイクを選ぶと、波形・長さ・書き出す音がそのテイクのものになる", async ({ page }) => {
  await open(page, "ui-switch.prism");
  /* 既定ズームは 70px/s。使っているのは 3秒のテイク。 */
  expect(await clipWidth(page)).toBe(210);

  await badge(page).click();
  await expect(page.getByTestId("take-menu")).toBeVisible();
  await expect(page.getByTestId("take-pick-2")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("take-pick-1")).toContainText("2.0s");
  await page.getByTestId("take-pick-1").click();

  await expect(page.getByTestId("take-menu")).toHaveCount(0);
  await expect(badge(page)).toHaveText(/テイク 1 \/ 3/);
  await expect(page.getByTestId("log")).toContainText("テイク 1 / 3 に切り替えました");
  expect(await clipWidth(page)).toBe(140);
  const hz = await exportHz(page);
  expect(hz).toBeGreaterThan(320);
  expect(hz).toBeLessThan(340);

  /* 切り替えは保存にも載る。 */
  await expect.poll(() => savedTakes(page)).toEqual([null, "take2.wav", "take3.wav"]);
});

test("再生中に切り替えても、止まらずにその場で音が切り替わる", async ({ page }) => {
  await open(page, "ui-live.prism");
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  await badge(page).click();
  await page.getByTestId("take-pick-3").click();
  await expect(badge(page)).toHaveText(/テイク 3 \/ 3/);
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  expect(await peakMeter(page, 400)).toBeGreaterThan(1);
});

/* 同じ長さのテイクへ切り替えるとクリップの幅が変わらない。それでも波形は描き直す。 */
test("切り替えると波形が描き直される", async ({ page }) => {
  await open(page, "ui-wave.prism");
  const ink = () =>
    page
      .locator("[data-testid=clip] canvas")
      .first()
      .evaluate((el) => {
        const cv = el as HTMLCanvasElement;
        const d = cv.getContext("2d")!.getImageData(0, 0, Math.min(140, cv.width), cv.height).data;
        let s = 0;
        for (let i = 3; i < d.length; i += 4) s += d[i];
        return s;
      });
  const before = await ink();
  await page.getByTestId("clip").first().click({ position: { x: 100, y: 20 } });
  await page.keyboard.press(",");
  await expect(badge(page)).toHaveText(/テイク 1 \/ 3/);
  /* 330Hz と 550Hz で、同じ区間でも塗られる量が変わる。 */
  await expect.poll(ink).not.toBe(before);
});

test("選択中のトラックは , と . でテイクを前後に送れる（端で止まる）", async ({ page }) => {
  await open(page, "ui-keys.prism");
  /* 選択していなければ何も起きない。 */
  await page.keyboard.press(".");
  await expect(badge(page)).toHaveText(/テイク 2 \/ 3/);

  await page.getByTestId("clip").first().click({ position: { x: 100, y: 20 } });
  await expect(page.getByTestId("clip").first()).toHaveClass(/selected/);
  await page.keyboard.press(".");
  await expect(badge(page)).toHaveText(/テイク 3 \/ 3/);
  await page.keyboard.press(".");
  await expect(page.getByTestId("log")).toContainText("テイク 3 / 3 に切り替えました");
  await expect(badge(page)).toHaveText(/テイク 3 \/ 3/);
  await page.keyboard.press(",");
  await page.keyboard.press(",");
  await expect(badge(page)).toHaveText(/テイク 1 \/ 3/);
  await page.keyboard.press(",");
  await expect(badge(page)).toHaveText(/テイク 1 \/ 3/);
});

/* 削除に確認は出さない（#188）。消した直後はログの「元に戻す」と Ctrl+Z で戻せる。 */
const undoButton = (page: Page) => page.getByRole("button", { name: /の削除を元に戻す$/ });
const undo = (page: Page) => page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
/** 確認ダイアログが出たら落とす（出さない、がこのissueの仕様）。 */
const noDialogs = (page: Page) =>
  page.on("dialog", (d) => {
    void d.dismiss();
    throw new Error(`確認ダイアログが出た: ${d.message()}`);
  });

test("テイクを削除すると番号が詰まり、リロード後も消えたまま", async ({ page }) => {
  noDialogs(page);
  await open(page, "ui-delete.prism");
  await badge(page).click();
  await page.getByTestId("take-del-1").click();
  await expect(page.getByTestId("take-menu")).toHaveCount(0);
  /* 使っていたのは2つ目。手前が消えたので番号は1つ詰まるが、鳴る音は同じ。 */
  await expect(badge(page)).toHaveText(/テイク 1 \/ 2/);
  await expect(page.getByTestId("log")).toContainText("録音 1 のテイク 1 を削除しました。");
  expect(await clipWidth(page)).toBe(210);
  await expect.poll(() => savedTakes(page)).toEqual([null, "take3.wav"]);

  await page.reload();
  await expect(page.getByTestId("log")).toContainText("前回の続きから開きました", { timeout: 15_000 });
  await expect(badge(page)).toHaveText(/テイク 1 \/ 2/);
  /* リロードをまたいでは戻せない（取っておくのはメモリの中だけ）。 */
  await expect(undoButton(page)).toHaveCount(0);
  const hz = await exportHz(page);
  expect(hz).toBeGreaterThan(540);
  expect(hz).toBeLessThan(560);
});

test("使っていないテイクを消して「元に戻す」と、同じ番号に戻り、保存にも戻る", async ({ page }) => {
  noDialogs(page);
  await open(page, "ui-undo.prism");
  await badge(page).click();
  await page.getByTestId("take-del-1").click();
  await expect(badge(page)).toHaveText(/テイク 1 \/ 2/);
  /* 自動保存が、消えた状態を書き終えるまで待つ（戻したあとの保存と区別する）。 */
  await expect.poll(() => savedTakes(page)).toEqual([null, "take3.wav"]);

  await expect(page.getByRole("button", { name: "録音 1 のテイク 1 の削除を元に戻す" })).toBeVisible();
  await undoButton(page).click();
  await expect(page.getByTestId("log")).toContainText("録音 1 のテイク 1 を元に戻しました。");
  await expect(undoButton(page)).toHaveCount(0);
  await expect(badge(page)).toHaveText(/テイク 2 \/ 3/);
  expect(await clipWidth(page)).toBe(210);
  await expect.poll(() => savedTakes(page)).toEqual(["take1.wav", null, "take3.wav"]);

  /* 戻したテイクは、元の長さ（2秒）・元の音（330Hz）のまま使える。 */
  await badge(page).click();
  await expect(page.getByTestId("take-pick-1")).toContainText("2.0s");
  await page.getByTestId("take-pick-1").click();
  expect(await clipWidth(page)).toBe(140);
  const hz = await exportHz(page);
  expect(hz).toBeGreaterThan(320);
  expect(hz).toBeLessThan(340);
});

test("使っているテイクを消すと直前のテイクに切り替わり、Ctrl+Z でまた使う状態に戻る", async ({ page }) => {
  noDialogs(page);
  await open(page, "ui-delete-active.prism");
  await badge(page).click();
  await page.getByTestId("take-del-2").click();
  await expect(badge(page)).toHaveText(/テイク 1 \/ 2/);
  expect(await clipWidth(page)).toBe(140);
  await expect.poll(() => savedTakes(page)).toEqual([null, "take3.wav"]);
  expect((await savedProject(page))?.tracks[0].srcName).toBe("take1.wav");

  await undo(page);
  await expect(page.getByTestId("log")).toContainText("録音 1 のテイク 2 を元に戻しました。");
  await expect(badge(page)).toHaveText(/テイク 2 \/ 3/);
  expect(await clipWidth(page)).toBe(210);
  await expect.poll(() => savedTakes(page)).toEqual(["take1.wav", null, "take3.wav"]);
  expect((await savedProject(page))?.tracks[0].srcName).toBe("take2.wav");
  const hz = await exportHz(page);
  expect(hz).toBeGreaterThan(540);
  expect(hz).toBeLessThan(560);
  /* 2回目の Ctrl+Z は何もしない（開いてからの編集は削除の 1 件だけ）。 */
  await undo(page);
  await expect(badge(page)).toHaveText(/テイク 2 \/ 3/);
});

test("再生中に使っているテイクを消して戻しても、止まらずに音が出続ける", async ({ page }) => {
  noDialogs(page);
  await open(page, "ui-undo-live.prism");
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await badge(page).click();
  await page.getByTestId("take-del-2").click();
  await expect(badge(page)).toHaveText(/テイク 1 \/ 2/);
  await undoButton(page).click();
  await expect(badge(page)).toHaveText(/テイク 2 \/ 3/);
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  expect(await peakMeter(page, 400)).toBeGreaterThan(1);
});

test("「使っているテイク以外をすべて削除」で表示が消え、「元に戻す」でまとめて元の並びに戻る", async ({ page }) => {
  noDialogs(page);
  await open(page, "ui-keep.prism");
  await badge(page).click();
  await page.getByTestId("take-del-others").click();
  await expect(badge(page)).toHaveCount(0);
  await expect(page.getByTestId("take-menu")).toHaveCount(0);
  await expect(page.getByTestId("log")).toContainText("録音 1 の使っていないテイク 2 つ を削除しました。");
  expect(await clipWidth(page)).toBe(210);
  await expect.poll(async () => (await savedProject(page))?.tracks[0].srcName).toBe("take2.wav");
  await expect.poll(() => savedTakes(page)).toBeNull();

  await undoButton(page).click();
  await expect(badge(page)).toHaveText(/テイク 2 \/ 3/);
  expect(await clipWidth(page)).toBe(210);
  await expect.poll(() => savedTakes(page)).toEqual(["take1.wav", null, "take3.wav"]);

  /* 戻した状態が保存されている: リロードしても3つある。 */
  await page.reload();
  await expect(page.getByTestId("log")).toContainText("前回の続きから開きました", { timeout: 15_000 });
  await expect(badge(page)).toHaveText(/テイク 2 \/ 3/);
});

/* #251 で期待値を変えた: 以前は次の操作（テイクの切り替え）で削除の取り消しが終わっていた。
   いまは切り替えも履歴に載るので、Ctrl+Z は切り替え → 削除の順に戻す。 */
test("消したあとにテイクを切り替えると、Ctrl+Z は切り替え、削除の順に戻す", async ({ page }) => {
  noDialogs(page);
  await open(page, "ui-undo-ends.prism");
  await badge(page).click();
  await page.getByTestId("take-del-1").click();
  await expect(undoButton(page)).toBeVisible();

  /* テイクを切り替える（＝ユーザーの操作）。 */
  await badge(page).click();
  await page.getByTestId("take-pick-2").click();
  await expect(badge(page)).toHaveText(/テイク 2 \/ 2/);
  /* 次に戻るのは切り替えなので、削除を戻すボタンは引っ込む。 */
  await expect(undoButton(page)).toHaveCount(0);
  await undo(page);
  await expect(badge(page)).toHaveText(/テイク 1 \/ 2/);
  await expect(undoButton(page)).toBeVisible();
  await undo(page);
  await expect(badge(page)).toHaveText(/テイク 2 \/ 3/);
  await expect.poll(() => savedTakes(page)).toEqual(["take1.wav", null, "take3.wav"]);

  /* やり直すと、削除 → 切り替えの順にもう一度起きる。 */
  const redo = () => page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+z");
  await redo();
  await expect(badge(page)).toHaveText(/テイク 1 \/ 2/);
  await redo();
  await expect(badge(page)).toHaveText(/テイク 2 \/ 2/);
  await expect.poll(() => savedTakes(page)).toEqual(["take2.wav", null]);
});

/* #251 のレビュー: ミックス操作 API の undo() は同期で続けて呼べる。テイクの切り替えを
   戻す 1 件が「まだ切り替わっていない」うちに次の 1 件（トリム）へ進むと、対象のテイクが
   違うと見てトリムの 1 件を捨てていた。 */
test("トリム → テイクの切り替えのあと、undo() を同じタスクで 2 回呼んでも、両方戻る", async ({ page }) => {
  await open(page, "ui-undo-sync.prism");
  const clip = page.getByTestId("clip").first();
  const b = await clip.boundingBox();
  if (!b) throw new Error("clip not found");
  const y = b.y + b.height / 2;
  await page.keyboard.down("Shift");
  await page.mouse.move(b.x + b.width - 4, y);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width - 4 - 70, y, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  expect(await clipWidth(page)).toBe(140);
  await badge(page).click();
  await page.getByTestId("take-pick-3").click();
  await expect(badge(page)).toHaveText(/テイク 3 \/ 3/);

  await page.evaluate(() => {
    window.prismRiver.undo();
    window.prismRiver.undo();
  });
  await expect(badge(page)).toHaveText(/テイク 2 \/ 3/);
  expect(await clipWidth(page)).toBe(210);
  await expect(page.getByTestId("log")).toContainText("元に戻しました: トリム（録音 1）");
});

/* テイクを消したあとにトラックを消すと、先に戻るのは後から消したトラック。 */
test("テイクを消したあとにトラックを消すと、「元に戻す」はトラックのほうを戻す", async ({ page }) => {
  noDialogs(page);
  await open(page, "ui-undo-replace.prism");
  await badge(page).click();
  await page.getByTestId("take-del-1").click();
  await expect(badge(page)).toHaveText(/テイク 1 \/ 2/);
  await page.getByTestId("track-head").nth(1).click({ button: "right", position: { x: 6, y: 6 } });
  await page.getByTestId("ctxmenu").getByRole("menuitem", { name: "削除", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "backing の削除を元に戻す" })).toBeVisible();
  await undoButton(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await expect(badge(page)).toHaveText(/テイク 1 \/ 2/);
});

test("右クリックメニューからもテイクを切り替えられる", async ({ page }) => {
  await open(page, "ui-ctx.prism");
  await page.getByTestId("track-head").first().click({ button: "right", position: { x: 6, y: 6 } });
  const ctx = page.getByTestId("ctxmenu");
  await expect(ctx).toBeVisible();
  await ctx.getByTestId("take-pick-3").click();
  await expect(ctx).toHaveCount(0);
  await expect(badge(page)).toHaveText(/テイク 3 \/ 3/);
  /* テイクが1つのトラックのメニューには出ない。 */
  await page.getByTestId("track-head").nth(1).click({ button: "right", position: { x: 6, y: 6 } });
  await expect(page.getByTestId("ctxmenu")).toBeVisible();
  await expect(page.getByTestId("ctxmenu").getByTestId("take-pick-1")).toHaveCount(0);
});

test("メニューは外側クリック・Escape・表示の押し直しで閉じ、クリップを動かさない", async ({ page }) => {
  await open(page, "ui-close.prism");
  const left = () => page.getByTestId("clip").first().evaluate((el) => (el as HTMLElement).style.left);
  await badge(page).click();
  await expect(page.getByTestId("take-menu")).toBeVisible();
  await expect(badge(page)).toHaveAttribute("aria-expanded", "true");
  /* 表示を押してもクリップの選択は変わらない（移動ドラッグも始まらない）。 */
  await expect(page.getByTestId("clip").first()).not.toHaveClass(/selected/);
  await badge(page).click();
  await expect(page.getByTestId("take-menu")).toHaveCount(0);

  await badge(page).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("take-menu")).toHaveCount(0);
  await expect(badge(page)).toBeFocused();

  await badge(page).click();
  await page.getByTestId("ruler").click({ position: { x: 400, y: 8 } });
  await expect(page.getByTestId("take-menu")).toHaveCount(0);
  expect(await left()).toBe("0px");
  await expect(badge(page)).toHaveText(/テイク 2 \/ 3/);
});

test("一覧はキーボードだけで操作できる", async ({ page }) => {
  await open(page, "ui-kbd.prism");
  await badge(page).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("take-menu")).toBeVisible();
  /* 開いたら、いま使っているテイクにフォーカスが入る。 */
  await expect(page.getByTestId("take-pick-2")).toBeFocused();
  /* ↑ は同じ行の手前（テイク 1 の ×）→ テイク 1 の順に戻る。 */
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(page.getByTestId("take-pick-1")).toBeFocused();
  /* メニューの中の Space は再生ではなく、その項目を押す。 */
  await page.keyboard.press("Space");
  await expect(badge(page)).toHaveText(/テイク 1 \/ 3/);
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
});

/* #185: テイクの表示がフェードの陰影の下に描かれ、フェードを付けると薄れていた。 */
for (const scheme of ["dark", "light"] as const) {
  test(`フェードインを付けても、テイクの表示は薄れない（${scheme}）`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page, `ui-fade-${scheme}.prism`);
    /* 表示の内側（角丸と縁を避けた真ん中）の見た目を、フェードの前後で比べる。 */
    const inside = async () => {
      const b = await badge(page).boundingBox();
      if (!b) throw new Error("badge not found");
      const shot = await page.screenshot({
        clip: { x: b.x + 8, y: b.y + 5, width: b.width - 16, height: b.height - 10 },
      });
      return shot.toString("base64");
    };
    const before = await inside();

    /* 左上のフェードハンドルを右へ 105px（＝1.5秒）。表示はその陰影の中に入る。 */
    const clip = await page.getByTestId("clip").first().boundingBox();
    if (!clip) throw new Error("clip not found");
    await page.mouse.move(clip.x + 3, clip.y + 5);
    await page.mouse.down();
    await page.mouse.move(clip.x + 108, clip.y + 5, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByTestId("log")).toContainText("イン 1.50s");
    /* ポインタが乗ったままだとホバーの縁色に変わるので、外へ逃がす。 */
    await page.mouse.move(clip.x + 400, clip.y + 200);

    expect(await inside()).toBe(before);
  });
}

/* #187: 表示がクリップの中にあると、表示より短いクリップでは切れて見えなかった。 */
test("クリップが表示より短くても、テイクの表示は切れずに出て、一覧を開ける", async ({ page }) => {
  await page.setInputFiles("[data-testid=picker]", await shortTakes("ui-short.prism"));
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  const clip = await page.getByTestId("clip").boundingBox();
  const b = await badge(page).boundingBox();
  if (!clip || !b) throw new Error("clip / badge not found");
  /* クリップは 21px。表示はそれより広い。 */
  expect(Math.round(clip.width)).toBe(21);
  expect(b.width).toBeGreaterThan(clip.width);

  /* 表示の右端（クリップの外側）まで描かれ、押せる。切れていれば、そこに居るのは
     レーンになる。 */
  const hit = (x: number, y: number) =>
    page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest("[data-testid]")?.getAttribute("data-testid"), [x, y]);
  expect(await hit(b.x + b.width - 6, b.y + b.height / 2)).toBe("take-badge");
  expect(await hit(b.x + 6, b.y + b.height / 2)).toBe("take-badge");
  await expect(badge(page)).toHaveText(/テイク 2 \/ 3/);

  await page.mouse.click(b.x + b.width - 6, b.y + b.height / 2);
  await expect(page.getByTestId("take-menu")).toBeVisible();
  await page.getByTestId("take-pick-3").click();
  await expect(badge(page)).toHaveText(/テイク 3 \/ 3/);
  /* クリップの外側を押しても、選択の解除やクリップの移動にはならない。 */
  await expect(page.getByTestId("clip")).toHaveCSS("left", "70px");
});

test("クリップを動かすと、テイクの表示もドラッグ中から付いて動く", async ({ page }) => {
  await open(page, "ui-follow.prism");
  const gap = async () => {
    const clip = await page.getByTestId("clip").first().boundingBox();
    const b = await badge(page).boundingBox();
    if (!clip || !b) throw new Error("clip / badge not found");
    return Math.round(b.x - clip.x);
  };
  const before = await gap();
  const clip = await page.getByTestId("clip").first().boundingBox();
  if (!clip) throw new Error("clip not found");
  await page.mouse.move(clip.x + 150, clip.y + 50);
  await page.mouse.down();
  await page.mouse.move(clip.x + 290, clip.y + 50, { steps: 5 });
  /* 離す前（ドラッグ中）から付いてきている。 */
  await expect(page.getByTestId("clip").first()).toHaveCSS("left", "140px");
  expect(await gap()).toBe(before);
  await page.mouse.up();
  await expect(page.getByTestId("log")).toContainText("2.00s");
  expect(await gap()).toBe(before);

  /* 左端のトリムでも、残った波形の左下に付いて動く。 */
  const moved = await page.getByTestId("clip").first().boundingBox();
  if (!moved) throw new Error("clip not found");
  await page.mouse.move(moved.x + 2, moved.y + 60);
  await page.mouse.down();
  await page.mouse.move(moved.x + 37, moved.y + 60, { steps: 5 });
  expect(await gap()).toBe(before);
  await page.mouse.up();
  expect(await gap()).toBe(before);
});

/* 右クリックメニューは、クリップの外へはみ出した表示の上でも同じトラックのものが出る。 */
/* #215: テンポを変えると開始位置が拍に付いて動く。使っていないテイクと、消して
   取ってあるテイクも一緒に動かないと、切り替えた・戻したときに別の小節へ落ちる。 */
const takeOffsets = async (page: Page) => {
  const t = (await savedProject(page))?.tracks[0];
  return t ? (t.takes ?? []).map((k) => (k ? k.offset : t.offset)) : null;
};

test("使っていないテイクもテンポに付いて動き、切り替えても同じ小節にある（#215）", async ({ page }) => {
  /* 3 テイクとも 1.0 秒（120BPM の 1 小節目の 3 拍目）から。 */
  await page.setInputFiles("[data-testid=picker]", await shortTakes("ui-tempo-takes.prism"));
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect.poll(() => takeOffsets(page), { timeout: 15_000 }).toEqual([1, 1, 1]);
  const x120 = (await page.getByTestId("clip").boundingBox())?.x ?? 0;

  /* 120 → 60: 同じ拍は 2.0 秒。使っていない 2 つも動く。 */
  await setTempo(page, 60);
  await expect.poll(() => takeOffsets(page), { timeout: 15_000 }).toEqual([2, 2, 2]);
  const x60 = (await page.getByTestId("clip").boundingBox())?.x ?? 0;
  expect(x60 - x120).toBeCloseTo(70, 0);

  /* 切り替えたテイクも同じ場所に居る。 */
  await badge(page).click();
  await page.getByTestId("take-pick-1").click();
  await expect(badge(page)).toHaveText(/テイク 1 \/ 3/);
  expect((await page.getByTestId("clip").boundingBox())?.x).toBeCloseTo(x60, 1);
  await expect.poll(async () => (await savedProject(page))?.tracks[0].offset, { timeout: 15_000 }).toBe(2);

  /* 戻すと、どのテイクも元の位置にちょうど戻る。 */
  await setTempo(page, 120);
  await expect.poll(() => takeOffsets(page), { timeout: 15_000 }).toEqual([1, 1, 1]);
});

test("消したテイクは、テンポを変えたあとに戻しても同じ小節に戻る（#215）", async ({ page }) => {
  noDialogs(page);
  await page.setInputFiles("[data-testid=picker]", await shortTakes("ui-tempo-undo.prism"));
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await badge(page).click();
  await page.getByTestId("take-del-others").click();
  await expect(badge(page)).toHaveCount(0);
  await expect.poll(() => takeOffsets(page), { timeout: 15_000 }).toEqual([]);

  /* #251 で期待値を変えた: テンポの変更も履歴に載るので、Ctrl+Z はテンポ → 削除の順に戻す。 */
  await setTempo(page, 60);
  await expect.poll(async () => (await savedProject(page))?.tracks[0].offset, { timeout: 15_000 }).toBe(2);
  await page.getByTestId("bpm").blur();
  await expect(undoButton(page)).toHaveCount(0);
  await undo(page);
  await expect(page.getByTestId("bpm")).toHaveValue("120");
  await expect(undoButton(page)).toBeVisible();
  await undo(page);
  await expect(badge(page)).toHaveText(/テイク 2 \/ 3/);
  await expect.poll(() => takeOffsets(page), { timeout: 15_000 }).toEqual([1, 1, 1]);

  /* 消してある間にテンポが変わる道筋（やり直し: 削除 → 60BPM）。消してあるテイクも拍に付いて
     動き、テンポ → 削除と戻せば 1.0 秒（消したときと同じ拍）に戻る。 */
  const redo = () => page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+z");
  await redo();
  await redo();
  await expect(badge(page)).toHaveCount(0);
  await expect(page.getByTestId("bpm")).toHaveValue("60");
  await undo(page);
  await undo(page);
  await expect(badge(page)).toHaveText(/テイク 2 \/ 3/);
  await expect.poll(() => takeOffsets(page), { timeout: 15_000 }).toEqual([1, 1, 1]);
  /* 戻したテイクはその後のテンポにも付いて動く。 */
  await setTempo(page, 60);
  await expect.poll(() => takeOffsets(page), { timeout: 15_000 }).toEqual([2, 2, 2]);
});

test("テイクの表示の上で右クリックしても、そのトラックのメニューが出る", async ({ page }) => {
  await page.setInputFiles("[data-testid=picker]", await shortTakes("ui-short-ctx.prism"));
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  const b = await badge(page).boundingBox();
  if (!b) throw new Error("badge not found");
  await page.mouse.click(b.x + b.width - 6, b.y + b.height / 2, { button: "right" });
  await expect(page.getByTestId("ctxmenu")).toBeVisible();
  await expect(page.getByTestId("ctxmenu").getByTestId("take-pick-1")).toBeVisible();
});

/* #158: 小さすぎる当たり判定を増やさない。 */
test("テイクの表示と一覧の項目は 24px 以上の当たり判定を持つ", async ({ page }) => {
  await open(page, "ui-size.prism");
  const size = async (testId: string) => {
    const b = await page.getByTestId(testId).boundingBox();
    if (!b) throw new Error(`${testId} not found`);
    return Math.min(b.width, b.height);
  };
  expect(await size("take-badge")).toBeGreaterThanOrEqual(24);
  await badge(page).click();
  const sizes = await Promise.all(["take-pick-1", "take-del-1", "take-del-others"].map(size));
  expect(Math.min(...sizes)).toBeGreaterThanOrEqual(24);
});

test("録音中はテイクを切り替えない", async ({ page }) => {
  await open(page, "ui-rec.prism");
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("rec-clip")).toBeVisible();
  await badge(page).click();
  await page.getByTestId("take-pick-1").click();
  await expect(page.getByTestId("log")).toContainText("録音中はテイクを切り替え・削除できません");
  await expect(badge(page)).toHaveText(/テイク 2 \/ 3/);
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("rec-clip")).toHaveCount(0, { timeout: 10_000 });
});
