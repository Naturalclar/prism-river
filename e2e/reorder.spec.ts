import { readFileSync } from "node:fs";
import { expect, load, makeTone, menu, peakMeter, savedProject, setRange, test, type Page } from "./helpers";
import { putCopy } from "./fixture";

/**
 * #254: トラックの並べ替え。ヘッダ左端の色の帯を上下にドラッグ、Alt+↑ / Alt+↓、
 * 右クリックメニューの「上へ移動」「下へ移動」。入れ替わるのは並びだけで、音・色・
 * 録音先・削除の取り消しは動かないこと。
 */

const heads = (page: Page) => page.getByTestId("track-head");
/* 改名中（#253）は名前が入力欄（同じ .head-name）になるので、そのときは欄の値を読む。 */
const names = (page: Page) =>
  page.locator(".head-name").evaluateAll((els) =>
    els.map((el) => (el instanceof HTMLInputElement ? el.value : (el.textContent ?? ""))),
  );
/** レーンの並び（クリップの名札）。ヘッダと同じ順になっているかを見る。 */
const laneNames = (page: Page) => page.getByTestId("lane").getByTestId("clip-tag").allTextContents();
const grip = (page: Page, name: string) => heads(page).filter({ hasText: name }).getByTestId("track-grip");
const colors = (page: Page) =>
  heads(page).evaluateAll((els) =>
    Object.fromEntries(
      els.map((el) => [el.querySelector(".head-name")?.textContent ?? "", (el as HTMLElement).style.getPropertyValue("--tc")]),
    ),
  );

async function load3(page: Page) {
  await load(page, [makeTone("ordA.wav", 440, 3), makeTone("ordB.wav", 550, 3), makeTone("ordC.wav", 660, 3)]);
  expect(await names(page)).toEqual(["ordA", "ordB", "ordC"]);
}

/** `name` のつかみ所を、`over` のヘッダの上端から `dy` px の高さまで引く（離さない）。 */
async function dragTo(page: Page, name: string, over: string, dy: number) {
  const g = await grip(page, name).boundingBox();
  const o = await heads(page).filter({ hasText: over }).boundingBox();
  if (!g || !o) throw new Error("head not found");
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, o.y + dy, { steps: 8 });
}

async function exportWav(page: Page, name: string): Promise<Buffer> {
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  const tmp = await (await download).path();
  if (!tmp) throw new Error("download path unavailable");
  return readFileSync(putCopy(name, tmp));
}

/** 2 つの WAV（16bit）のサンプルの差。最大の差・違ったサンプルの数・振幅の最大。 */
function wavDiff(a: Buffer, b: Buffer) {
  const va = new DataView(a.buffer, a.byteOffset, a.byteLength);
  const vb = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let max = 0;
  let differing = 0;
  let peak = 0;
  for (let i = 44; i + 1 < Math.min(a.byteLength, b.byteLength); i += 2) {
    const x = va.getInt16(i, true);
    const d = Math.abs(x - vb.getInt16(i, true));
    if (d > 0) differing++;
    max = Math.max(max, d);
    peak = Math.max(peak, Math.abs(x));
  }
  return { max, differing, samples: (a.byteLength - 44) / 2, peak };
}

test("3 本目のヘッダを 1 本目の上へドラッグすると、ヘッダとレーンがその順になる", async ({ page }) => {
  await load3(page);
  const before = await colors(page);

  /* 引いている間は、つかんだ行が薄くなり、落ちる所（1 本目の上端）に線が出る。 */
  await dragTo(page, "ordC", "ordA", 10);
  await expect(heads(page).nth(2)).toHaveAttribute("data-dragging", "");
  await expect(heads(page).nth(0)).toHaveAttribute("data-drop", "before");
  await expect(page.locator("[data-drop]")).toHaveCount(1);
  /* まだ離していないので並びはそのまま。 */
  expect(await names(page)).toEqual(["ordA", "ordB", "ordC"]);
  await page.mouse.up();

  await expect.poll(() => names(page)).toEqual(["ordC", "ordA", "ordB"]);
  expect(await laneNames(page)).toEqual(["ordC", "ordA", "ordB"]);
  await expect(page.locator("[data-drop], [data-dragging]")).toHaveCount(0);
  await expect(page.getByTestId("log")).toContainText("ordC を 1 番目へ移動しました（全 3 本）。");
  /* 色はトラックに付いたまま動く（順番で塗り直さない）。 */
  expect(await colors(page)).toEqual(before);
  /* 並べ替えただけでは選択は変わらない（離したときの click を選択に回さない）。 */
  await expect(page.locator(".head.selected")).toHaveCount(0);

  /* 下へも引ける: 先頭（ordC）を末尾の下へ。線は最後の行の下端。 */
  await dragTo(page, "ordC", "ordB", 100);
  await expect(heads(page).nth(2)).toHaveAttribute("data-drop", "after");
  await page.mouse.up();
  await expect.poll(() => names(page)).toEqual(["ordA", "ordB", "ordC"]);
  expect(await laneNames(page)).toEqual(["ordA", "ordB", "ordC"]);

  /* 自分のすぐ下のすき間は「動かさない」。線も出ない。 */
  await dragTo(page, "ordA", "ordB", 20);
  await expect(heads(page).nth(0)).toHaveAttribute("data-dragging", "");
  await expect(page.locator("[data-drop]")).toHaveCount(0);
  await page.mouse.up();
  expect(await names(page)).toEqual(["ordA", "ordB", "ordC"]);

  /* Escape でやめられる。 */
  await dragTo(page, "ordC", "ordA", 10);
  await expect(heads(page).nth(0)).toHaveAttribute("data-drop", "before");
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-drop], [data-dragging]")).toHaveCount(0);
  await page.mouse.up();
  expect(await names(page)).toEqual(["ordA", "ordB", "ordC"]);

  /* つかみ所を動かさずに押しただけなら、ヘッダの空いた所と同じく選択になる。 */
  await grip(page, "ordB").click();
  await expect(heads(page).nth(1)).toHaveClass(/selected/);
});

test("ドラッグ中につかんでいるトラックが消えても、線もキーの横取りも残らない", async ({ page }) => {
  await load3(page);
  await heads(page).nth(2).locator(".head-name").click();
  await dragTo(page, "ordC", "ordA", 10);
  await expect(heads(page).nth(0)).toHaveAttribute("data-drop", "before");

  /* 離さずに Delete。つかんでいた行ごと消えるので、その場で片付く。 */
  await page.keyboard.press("Delete");
  await expect(heads(page)).toHaveCount(2);
  await expect(page.locator("[data-drop], [data-dragging]")).toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator("[data-drop], [data-dragging]")).toHaveCount(0);
  expect(await names(page)).toEqual(["ordA", "ordB"]);

  /* Escape の横取りが残っていない: Deck のメニューが 1 回目の Escape で閉じる。 */
  await page.getByTestId("menu-add").click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  /* 戻したトラックは元の位置にあり、ふつうに並べ替えられる。 */
  await page.keyboard.press("Control+z");
  await expect.poll(() => names(page)).toEqual(["ordA", "ordB", "ordC"]);
  await dragTo(page, "ordC", "ordA", 10);
  await page.mouse.up();
  await expect.poll(() => names(page)).toEqual(["ordC", "ordA", "ordB"]);
});

test("つかみ所は名前・ボタン・スライダーの当たり判定に重ならない", async ({ page }) => {
  await load3(page);
  const head = heads(page).first();
  /* 名前のボタン（#239）と VOL / PAN のスライダー、行の左端のボタン（S・バス 1）の中心と左端を
     押したとき、当たるのがその部品であってつかみ所ではない。 */
  const blocked = await head.evaluate((h) => {
    const g = h.querySelector(".head-grip")!;
    const parts = [...h.querySelectorAll<HTMLElement>("button, input")];
    return parts
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const cy = r.top + r.height / 2;
        return [r.left + 1, r.left + r.width / 2].some((x) => g.contains(document.elementFromPoint(x, cy)));
      })
      .map((el) => el.getAttribute("aria-label") ?? el.className);
  });
  expect(blocked).toEqual([]);
  /* つかみ所そのものは、帯のある左端を縦いっぱいにつかめる。 */
  const reach = await head.evaluate((h) => {
    const g = h.querySelector(".head-grip")!;
    const r = h.getBoundingClientRect();
    return [4, 30, 55, 80, 105].map((dy) => g.contains(document.elementFromPoint(r.left + 2, r.top + dy)));
  });
  expect(reach).toEqual([true, true, true, true, true]);

  /* 名前を押すのは今までどおり選択で、並べ替えにはならない。 */
  await head.locator(".head-name").click();
  await expect(head).toHaveClass(/selected/);
  /* スライダーを縦に引いても並びは変わらない。 */
  const vol = await page.getByLabel("ordA の音量").boundingBox();
  if (!vol) throw new Error("slider not found");
  await page.mouse.move(vol.x + 2, vol.y + vol.height / 2);
  await page.mouse.down();
  await page.mouse.move(vol.x + 2, vol.y + 260, { steps: 6 });
  await page.mouse.up();
  expect(await names(page)).toEqual(["ordA", "ordB", "ordC"]);
});

test("Alt+↑ / Alt+↓ で選択中のトラックが 1 つずつ動き、端ではそれ以上動かない", async ({ page }) => {
  await load3(page);
  /* 選択が無ければ何も起きない。 */
  await page.keyboard.press("Alt+ArrowUp");
  expect(await names(page)).toEqual(["ordA", "ordB", "ordC"]);

  await heads(page).nth(2).locator(".head-name").click();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => names(page)).toEqual(["ordA", "ordC", "ordB"]);
  /* 動かしたトラックは選択されたまま。続けて押せる。 */
  await expect(heads(page).nth(1)).toHaveClass(/selected/);
  await expect(heads(page).nth(1).locator(".head-name")).toBeFocused();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => names(page)).toEqual(["ordC", "ordA", "ordB"]);
  /* 先頭ではそれ以上動かない。 */
  await page.keyboard.press("Alt+ArrowUp");
  expect(await names(page)).toEqual(["ordC", "ordA", "ordB"]);
  expect(await laneNames(page)).toEqual(["ordC", "ordA", "ordB"]);

  await page.keyboard.press("Alt+ArrowDown");
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(() => names(page)).toEqual(["ordA", "ordB", "ordC"]);
  /* 下へ動かしてもフォーカスは名前のボタンに残る。 */
  await expect(heads(page).nth(2).locator(".head-name")).toBeFocused();
  /* 末尾でもそれ以上動かない。 */
  await page.keyboard.press("Alt+ArrowDown");
  expect(await names(page)).toEqual(["ordA", "ordB", "ordC"]);

  /* 結果はログ（role="status"）に出る。フォーカスが動かないので、読み上げはこれが頼り。 */
  const status = page.getByTestId("log");
  await expect(status).toHaveAttribute("role", "status");
  await heads(page).nth(2).locator(".head-name").focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(status).toContainText("ordC を 2 番目へ移動しました（全 3 本）。");
  await page.keyboard.press("Alt+ArrowDown");
  await expect(status).toContainText("ordC を 3 番目へ移動しました（全 3 本）。");
  /* 端で動かなかったことも伝える。 */
  await page.keyboard.press("Alt+ArrowDown");
  await expect(status).toContainText("ordC はいちばん下です。");
  expect(await names(page)).toEqual(["ordA", "ordB", "ordC"]);

  /* Deck のメニューボタンにフォーカスがあっても、Alt+矢印は並べ替えでメニューは開かない
     （1 回のキーで 2 つ起きない）。素の ↑ はメニューを開き、トラックは動かない。 */
  await page.getByTestId("menu-add").focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => names(page)).toEqual(["ordA", "ordC", "ordB"]);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("menu")).toBeVisible();
  expect(await names(page)).toEqual(["ordA", "ordC", "ordB"]);
  /* メニューが開いている間は、中のキーはメニューのもの。並べ替えにならない。 */
  await page.keyboard.press("Alt+ArrowDown");
  await page.keyboard.press("Alt+ArrowUp");
  await expect(page.getByRole("menu")).toBeVisible();
  expect(await names(page)).toEqual(["ordA", "ordC", "ordB"]);
  await expect(status).toContainText("ordC を 2 番目へ移動しました");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  /* メトロノームのボタン（右クリックでメニューが出る部品）を押した直後でも効く。 */
  await page.getByTestId("metronome").click();
  await expect(page.getByTestId("metronome")).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(() => names(page)).toEqual(["ordA", "ordB", "ordC"]);
  await page.getByTestId("metronome").click();

  /* 改名の入力欄（#253）では、Alt+矢印は文字の欄のもの。並べ替えない。 */
  await heads(page).nth(1).click({ button: "right", position: { x: 60, y: 6 } });
  await page.getByTestId("ctxmenu").getByRole("menuitem", { name: "名前を変更" }).click();
  const input = page.getByTestId("trackname-input");
  await expect(input).toBeFocused();
  await page.keyboard.press("Alt+ArrowUp");
  await page.keyboard.press("Alt+ArrowDown");
  expect(await names(page)).toEqual(["ordA", "ordB", "ordC"]);
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(input).toHaveCount(0);
  expect(await names(page)).toEqual(["ordA", "ordB", "ordC"]);
  /* 右クリックで ordB が選ばれたので、ordC を選び直す。 */
  await heads(page).nth(2).locator(".head-name").click();
  await expect(heads(page).nth(2)).toHaveClass(/selected/);

  /* スライダーにフォーカスがあっても並べ替えになり、スライダーの値は動かない。 */
  const vol = await page.getByLabel("ordC の音量").inputValue();
  await page.getByLabel("ordC の音量").focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => names(page)).toEqual(["ordA", "ordC", "ordB"]);
  await expect(page.getByLabel("ordC の音量")).toHaveValue(vol);
  /* フォーカスも動かしたトラックに付いていく（続けて Tab で同じトラックを触れる）。 */
  await expect(page.getByLabel("ordC の音量")).toBeFocused();
});

test("右クリックメニューの「上へ移動」「下へ移動」で動き、端の向きは押せない", async ({ page }) => {
  await load3(page);
  await heads(page).nth(0).click({ button: "right", position: { x: 60, y: 6 } });
  const ctx = page.getByTestId("ctxmenu");
  await expect(ctx.getByRole("menuitem", { name: "上へ移動" })).toBeDisabled();
  await ctx.getByRole("menuitem", { name: "下へ移動" }).click();
  await expect(ctx).toHaveCount(0);
  await expect.poll(() => names(page)).toEqual(["ordB", "ordA", "ordC"]);

  /* クリップの右クリックからも同じ。末尾では「下へ移動」が押せない。 */
  await page.getByTestId("clip").nth(2).click({ button: "right" });
  await expect(ctx.getByRole("menuitem", { name: "下へ移動" })).toBeDisabled();
  await ctx.getByRole("menuitem", { name: "上へ移動" }).click();
  await expect.poll(() => names(page)).toEqual(["ordB", "ordC", "ordA"]);
  expect(await laneNames(page)).toEqual(["ordB", "ordC", "ordA"]);
});

test("再生中に並べ替えても、音が途切れず再生位置もずれない", async ({ page }) => {
  await load(page, [makeTone("playA.wav", 440, 20), makeTone("playB.wav", 550, 20), makeTone("playC.wav", 660, 20)]);
  /* 音源の張り直し（start / stop）を数える。繋ぎ直していなければ、並べ替えの間は増えない。 */
  await page.evaluate(() => {
    const w = window as Window & { sourceCalls?: number };
    w.sourceCalls = 0;
    for (const m of ["start", "stop"] as const) {
      const orig = AudioBufferSourceNode.prototype[m];
      AudioBufferSourceNode.prototype[m] = function (this: AudioBufferSourceNode, ...args: number[]) {
        w.sourceCalls = (w.sourceCalls ?? 0) + 1;
        return orig.apply(this, args as []);
      };
    }
  });
  const calls = () => page.evaluate(() => (window as Window & { sourceCalls?: number }).sourceCalls);
  /* 時計の秒と、そのときの壁時計。並べ替えの前後で進み方が同じなら位置はずれていない。 */
  const stamp = () =>
    page.evaluate(() => {
      const [m, s] = (document.querySelector("[data-testid=clock-pos]")?.textContent ?? "").split(":");
      return { pos: Number(m) * 60 + Number(s), wall: performance.now() / 1000 };
    });

  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  await expect.poll(() => calls()).toBe(3);
  await page.waitForTimeout(400);
  const a = await stamp();

  /* ドラッグ・キー・メニューの 3 通りで続けて動かす。 */
  await dragTo(page, "playC", "playA", 10);
  await page.mouse.up();
  await expect.poll(() => names(page)).toEqual(["playC", "playA", "playB"]);
  await heads(page).nth(2).locator(".head-name").click();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => names(page)).toEqual(["playC", "playB", "playA"]);
  await heads(page).nth(0).click({ button: "right", position: { x: 60, y: 6 } });
  await page.getByTestId("ctxmenu").getByRole("menuitem", { name: "下へ移動" }).click();
  await expect.poll(() => names(page)).toEqual(["playB", "playC", "playA"]);

  /* 張り直しは起きていない。再生は続き、音も出ている。 */
  expect(await calls()).toBe(3);
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  expect(await peakMeter(page, 400)).toBeGreaterThan(1);
  const b = await stamp();
  expect(b.pos).toBeGreaterThan(a.pos);
  /* 時計は 1/100 秒表示で、描くのはフレームごと。その誤差ぶんだけ許す。 */
  expect(Math.abs(b.pos - a.pos - (b.wall - a.wall))).toBeLessThan(0.15);
  expect(await calls()).toBe(3);
});

test("並べ替えの前後で、書き出した WAV が一致する（16bit の丸め 1 段以内）", async ({ page }) => {
  await load3(page);
  /* トラックごとに違う設定を載せ、「設定がトラックに付いたまま動く」ことも一緒に見る。 */
  await setRange(page, '[aria-label="ordA の音量"]', 0.5);
  await setRange(page, '[aria-label="ordB のパン"]', -0.6);
  await setRange(page, '[aria-label="ordC のパン"]', 0.8);
  await page.getByRole("button", { name: "ordC を「バス 1」へ" }).click();
  const before = await exportWav(page, "reorder-before.wav");

  await dragTo(page, "ordC", "ordA", 10);
  await page.mouse.up();
  await expect.poll(() => names(page)).toEqual(["ordC", "ordA", "ordB"]);
  await heads(page).nth(1).locator(".head-name").click();
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(() => names(page)).toEqual(["ordC", "ordB", "ordA"]);
  await expect(page.getByLabel("ordA の音量")).toHaveValue("0.5");
  await expect(page.getByLabel("ordC のパン")).toHaveValue("0.8");

  const after = await exportWav(page, "reorder-after.wav");
  expect(after.byteLength).toBe(before.byteLength);
  /* ヘッダ（長さ・チャンネル数・サンプルレート）は完全に同じ。 */
  expect(after.subarray(0, 44).equals(before.subarray(0, 44))).toBe(true);
  /* サンプルは 16bit の 1 段（±1）まで許す。バイト単位の一致は、並べ替えと関係なく成り立たない:
     同じミックスを並べ替えずに 2 回書き出しても、数十サンプルが ±1 違うことがある（PR #264 の
     レビューでの実測: 約 27 万サンプル中 12〜54 個＝0.02%）。3 本以上が同じノードに合流すると、
     float32 で足す順がレンダーごとに変わり、16bit へ丸める境目にいたサンプルだけが 1 段動く。
     並べ替えた順番でも差は同じ形だった。トラックの取り違え・設定の付け替えなら桁違いにずれる
     （音量 0.5 → 0.51 で最大差 205）ので、「順番が音に影響しない」はこの幅で見分けられる。 */
  const diff = wavDiff(before, after);
  expect(diff.max, JSON.stringify(diff)).toBeLessThanOrEqual(1);
  /* 違うサンプルはごく一部（実測 0.02%）。全体が 1 段ずれるような壊れ方はここで落とす。 */
  expect(diff.differing / diff.samples, JSON.stringify(diff)).toBeLessThan(0.01);
  /* 念のため、無音どうしを比べていないことも見る。 */
  expect(diff.peak).toBeGreaterThan(1000);
});

test("並べ替えた順番が、リロード後も .prism の往復でも残る", async ({ page }) => {
  await load3(page);
  await dragTo(page, "ordC", "ordA", 10);
  await page.mouse.up();
  await expect.poll(() => names(page)).toEqual(["ordC", "ordA", "ordB"]);
  const tc = await colors(page);

  /* 自動保存（#80）に載る。 */
  await expect
    .poll(async () => (await savedProject(page))?.tracks.map((t) => t.name), { timeout: 15_000 })
    .toEqual(["ordC", "ordA", "ordB"]);
  await page.reload();
  await expect(heads(page)).toHaveCount(3, { timeout: 15_000 });
  expect(await names(page)).toEqual(["ordC", "ordA", "ordB"]);
  expect(await laneNames(page)).toEqual(["ordC", "ordA", "ordB"]);
  /* 色も順番ではなくトラックに付いて戻る。 */
  expect(await colors(page)).toEqual(tc);

  /* もう一度動かしてから .prism に書き出し、まっさらにして読み戻す。 */
  await heads(page).nth(2).locator(".head-name").click();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => names(page)).toEqual(["ordC", "ordB", "ordA"]);
  const download = page.waitForEvent("download");
  await menu(page, "プロジェクト", "ファイルに書き出す（.prism）");
  const tmp = await (await download).path();
  if (!tmp) throw new Error("download path unavailable");
  const prism = putCopy("reordered.prism", tmp);

  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(heads(page)).toHaveCount(0);
  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(heads(page)).toHaveCount(3, { timeout: 10_000 });
  expect(await names(page)).toEqual(["ordC", "ordB", "ordA"]);
  expect(await laneNames(page)).toEqual(["ordC", "ordB", "ordA"]);
});

/* #251 で期待値を変えた: 並べ替えも Undo / Redo の履歴に載る。以前は並べ替えの後も削除の
   「元に戻す」が出たまま、消したときの番号へ戻していた。いまは Ctrl+Z が並べ替え → 削除の順に
   戻すので、消したトラックは元の位置に、並べ替えた 3 本も元の順番に戻る。 */
test("トラックを削除 → 別のトラックを並べ替え → Ctrl+Z を順に押すと、削除したトラックが元の位置へ壊れずに戻る", async ({ page }) => {
  await load(page, [
    makeTone("delA.wav", 440, 3),
    makeTone("delB.wav", 550, 3),
    makeTone("delC.wav", 660, 3),
    makeTone("delD.wav", 770, 3),
  ]);
  await setRange(page, '[aria-label="delB の音量"]', 0.5);
  await setRange(page, '[aria-label="delB のパン"]', 0.4);
  await page.getByRole("button", { name: "delB を「バス 2」へ" }).click();
  const tc = await colors(page);

  /* 2 本目（1 番）を消す。 */
  await page.getByRole("button", { name: "delB を削除", exact: true }).click();
  await expect(heads(page)).toHaveCount(3);
  const undo = page.getByRole("button", { name: "delB の削除を元に戻す" });
  await expect(undo).toBeVisible();

  /* 残りを並べ替える（ドラッグとキー）。次に戻るのは並べ替えなので、削除の「元に戻す」は引っ込む。 */
  await dragTo(page, "delD", "delA", 10);
  await page.mouse.up();
  await expect.poll(() => names(page)).toEqual(["delD", "delA", "delC"]);
  await expect(undo).toHaveCount(0);
  await heads(page).nth(2).locator(".head-name").click();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => names(page)).toEqual(["delD", "delC", "delA"]);
  await expect(page.getByTestId("log")).toContainText("delC を 2 番目へ移動しました");

  /* 並べ替えを 1 つずつ戻す。2 つ戻すと、次に戻るのが削除になってボタンが出る。 */
  await page.keyboard.press("Control+z");
  await expect.poll(() => names(page)).toEqual(["delD", "delA", "delC"]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => names(page)).toEqual(["delA", "delC", "delD"]);
  await expect(undo).toBeVisible();

  /* 戻すと、元の位置（上から 2 本目）へ、設定も色もそのまま入る。 */
  await undo.click();
  await expect.poll(() => names(page)).toEqual(["delA", "delB", "delC", "delD"]);
  expect(await laneNames(page)).toEqual(["delA", "delB", "delC", "delD"]);
  await expect(page.getByLabel("delB の音量")).toHaveValue("0.5");
  await expect(page.getByLabel("delB のパン")).toHaveValue("0.4");
  await expect(page.getByRole("button", { name: "delB を「バス 2」へ" })).toHaveAttribute("aria-pressed", "true");
  expect(await colors(page)).toEqual(tc);
  await expect(heads(page).nth(1)).toHaveClass(/selected/);

  /* 戻したトラックは鳴る（配線が組み直されている）: ソロにして書き出すと音が入っている。 */
  await page.getByRole("button", { name: "delB をソロ" }).click();
  const wav = await exportWav(page, "reorder-undo.wav");
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  let peak = 0;
  for (let i = 44 + 44100 * 2; i < 44 + 44100 * 6; i += 2) peak = Math.max(peak, Math.abs(v.getInt16(i, true)));
  expect(peak).toBeGreaterThan(1000);

  /* 戻したあとも並べ替えられ、その順で保存される。書き出しメニューを使った直後で
     フォーカスはそのメニューボタンに残っているが、Alt+矢印は並べ替えのまま。 */
  await expect(page.getByTestId("menu-export")).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect.poll(() => names(page)).toEqual(["delA", "delC", "delB", "delD"]);
  await expect
    .poll(async () => (await savedProject(page))?.tracks.map((t) => t.name), { timeout: 15_000 })
    .toEqual(["delA", "delC", "delB", "delD"]);

  /* 戻したトラックの並べ替えも履歴に載る: 戻して、やり直すと同じ順。 */
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(() => names(page)).toEqual(["delA", "delC", "delB", "delD"]);
});

/* #251 で期待値を変えた: 並べ替えも履歴に載るので、Ctrl+Z は並べ替え → 削除の順に戻し、
   全部元の順番に戻る。やり直すと、削除 → 並べ替えの順にもう一度起きる。 */
test("末尾を消してから並べ替えて戻すと、並べ替え → 削除の順に戻り、やり直しも同じ順", async ({ page }) => {
  await load3(page);
  await page.getByRole("button", { name: "ordC を削除", exact: true }).click();
  await expect(heads(page)).toHaveCount(2);
  await heads(page).nth(1).locator(".head-name").click();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => names(page)).toEqual(["ordB", "ordA"]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => names(page)).toEqual(["ordA", "ordB"]);
  await page.getByRole("button", { name: "ordC の削除を元に戻す" }).click();
  await expect.poll(() => names(page)).toEqual(["ordA", "ordB", "ordC"]);
  await page.keyboard.press("Control+Shift+z");
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(() => names(page)).toEqual(["ordB", "ordA"]);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expect.poll(() => names(page)).toEqual(["ordA", "ordB", "ordC"]);
});

test("録り直しの最中に並べ替えても、仮クリップは録音先のレーンに付いていく", async ({ page }) => {
  const mic = page.getByRole("button", { name: "マイクから録音", exact: true });
  const stop = page.getByRole("button", { name: "録音を停止", exact: true });
  await load(page, [makeTone("backing.wav", 440, 30), makeTone("guide.wav", 330, 30)]);

  /* 1 回録って「録音 1」を作る（末尾に増え、選択される）。 */
  await mic.click();
  await expect(page.getByTestId("rec-clip")).toBeVisible();
  await page.waitForTimeout(700);
  await stop.click();
  await expect(heads(page)).toHaveCount(3, { timeout: 10_000 });
  expect(await names(page)).toEqual(["backing", "guide", "録音 1"]);
  await page.getByRole("button", { name: "停止", exact: true }).click();

  /* 録り直しを始める。仮クリップは 3 本目（録音 1）のレーンに重なる。 */
  await mic.click();
  await expect(page.getByTestId("log")).toContainText("録音 1 に録り直し中");
  const lanes = page.getByTestId("lane");
  await expect(lanes.nth(2).getByTestId("rec-clip")).toBeVisible();
  await expect(page.getByTestId("rec-lane")).toHaveCount(0);

  /* 録音先そのものを上へ（キー）。仮クリップは録音 1 のレーンのまま 2 本目へ動く。 */
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => names(page)).toEqual(["backing", "録音 1", "guide"]);
  await expect(lanes.nth(1)).toHaveClass(/retaking/);
  await expect(lanes.nth(1).getByTestId("rec-clip")).toBeVisible();
  await expect(lanes.nth(1).getByTestId("clip-tag")).toHaveText("録音 1");
  /* ログは止め方の案内のまま。並べ替えの通知で置き換えない。 */
  await expect(page.getByTestId("log")).toContainText("録音 1 に録り直し中");
  await expect(page.getByTestId("log")).not.toContainText("移動しました");
  await expect(page.getByTestId("rec-clip")).toHaveCount(1);

  /* 別のトラックを録音先の上へ（ドラッグ）。録音先は 3 本目へ押し出され、仮クリップも付いていく。 */
  await dragTo(page, "guide", "backing", 10);
  await page.mouse.up();
  await expect.poll(() => names(page)).toEqual(["guide", "backing", "録音 1"]);
  await expect(lanes.nth(2)).toHaveClass(/retaking/);
  await expect(lanes.nth(2).getByTestId("rec-clip")).toBeVisible();
  await expect(lanes.nth(1)).not.toHaveClass(/retaking/);
  await expect(page.getByTestId("rec-lane")).toHaveCount(0);
  /* 録音は続いている。 */
  await expect(stop).toBeVisible();

  /* 止めると、新しいテイクは並べ替えた先の「録音 1」に入る。トラックは増えない。 */
  await page.waitForTimeout(500);
  await stop.click();
  await expect(page.getByTestId("log")).toContainText("録音 1 — テイク 2", { timeout: 10_000 });
  await expect(heads(page)).toHaveCount(3);
  expect(await names(page)).toEqual(["guide", "backing", "録音 1"]);
  await expect(lanes.nth(2).getByTestId("take-badge")).toBeVisible();
  await expect(page.getByTestId("rec-clip")).toHaveCount(0);
  await expect
    .poll(async () => (await savedProject(page))?.tracks.map((t) => [t.name, t.takes?.length ?? 0]), { timeout: 15_000 })
    .toEqual([["guide", 0], ["backing", 0], ["録音 1", 2]]);
});

test("新しいトラックへの録音中に並べ替えても、仮レーンは末尾のまま、録ったトラックは末尾に増える", async ({ page }) => {
  const mic = page.getByRole("button", { name: "マイクから録音", exact: true });
  const stop = page.getByRole("button", { name: "録音を停止", exact: true });
  await load(page, [makeTone("backing.wav", 440, 30), makeTone("guide.wav", 330, 30)]);
  await mic.click();
  await expect(page.getByTestId("rec-lane")).toBeVisible();

  await dragTo(page, "guide", "backing", 10);
  await page.mouse.up();
  await expect.poll(() => names(page)).toEqual(["guide", "backing"]);
  /* 仮レーンは本物のレーンの後ろ。どのレーンも録り直し扱いになっていない。 */
  await expect(page.getByTestId("rec-lane").getByTestId("rec-clip")).toBeVisible();
  await expect(page.locator(".lane.retaking")).toHaveCount(0);
  expect(await laneNames(page)).toEqual(["guide", "backing"]);
  await expect(page.getByTestId("log")).toContainText("録音中 … もう一度 ● を押すと");

  await page.waitForTimeout(500);
  await stop.click();
  await expect(heads(page)).toHaveCount(3, { timeout: 10_000 });
  expect(await names(page)).toEqual(["guide", "backing", "録音 1"]);
});
