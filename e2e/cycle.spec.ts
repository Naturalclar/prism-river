import { expect, fakeVisibility, hideTab, load, makeTone, savedProject, showTab, test, type Page } from "./helpers";

/**
 * サイクル録音（#166）。ループ区間を回しながら録ると、1周ごとに1テイクになる
 * （Logic Pro と同じ）。録音は止めずに回し続け、止めたあとに折り返した時刻で分ける。
 *
 * 区間は 1〜3秒（2秒）。既定ズームは 70px/s なので、区間の頭は 70px。
 */

const mic = (page: Page) => page.getByRole("button", { name: "マイクから録音", exact: true });
const stop = (page: Page) => page.getByRole("button", { name: "録音を停止", exact: true });
const badge = (page: Page) => page.getByTestId("take-badge");

/** ルーラーを 1秒 → 3秒 へドラッグして区間を作り、区間の頭へ移る。 */
async function loop1to3(page: Page) {
  const ruler = await page.getByTestId("ruler").boundingBox();
  if (!ruler) throw new Error("ruler not found");
  await page.mouse.move(ruler.x + 70, ruler.y + 8);
  await page.mouse.down();
  await page.mouse.move(ruler.x + 210, ruler.y + 8, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByTestId("loop-zone")).toBeVisible();
  await expect(page.getByRole("button", { name: "ループ", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("ruler").click({ position: { x: 70, y: 8 } });
}

/** 録音のクリップ（2本目のレーン）の位置と幅（px）。 */
const recClip = (page: Page) =>
  page.getByTestId("clip").nth(1).evaluate((el) => {
    const e = el as HTMLElement;
    return { left: Number.parseFloat(e.style.left) || 0, width: e.getBoundingClientRect().width };
  });

/** ● を押して、`pass` 周目に入ってから `ms` 待って止める。 */
async function recordUntil(page: Page, pass: number, ms: number) {
  await mic(page).click();
  await expect(page.getByTestId("log")).toContainText(`${pass} 周目`, { timeout: 15_000 });
  await page.waitForTimeout(ms);
  await stop(page).click();
  await expect(page.getByTestId("rec-clip")).toHaveCount(0, { timeout: 10_000 });
}

test("2秒の区間を2周録って止めると、トラックは1本でテイクが2つになる", async ({ page }) => {
  await load(page, [makeTone("backing.wav", 440, 8)]);
  await loop1to3(page);
  /* 3周目に入ってすぐ止める。録りかけの3周目は1秒に満たないので捨てる。 */
  await recordUntil(page, 3, 300);

  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await expect(page.getByTestId("clip")).toHaveCount(2);
  await expect(page.getByTestId("log")).toContainText("2 周を 2 テイクに分けました");
  /* 使うのは、最後まで録り切った周＝2つ目。 */
  await expect(badge(page)).toHaveText(/テイク 2 \/ 2/);

  /* どちらのテイクも区間の頭（70px）に置かれ、長さは区間ぶん（2秒＝140px）。
     折り返しの検出は描画フレーム単位なので、わずかに長くなりうる。 */
  const second = await recClip(page);
  expect(second.left).toBe(70);
  expect(second.width).toBeGreaterThanOrEqual(138);
  expect(second.width).toBeLessThan(165);

  /* 録ったトラックは選ばれているので、そのまま , で前のテイクへ。 */
  await page.keyboard.press(",");
  await expect(badge(page)).toHaveText(/テイク 1 \/ 2/);
  const first = await recClip(page);
  expect(first.left).toBe(70);
  expect(first.width).toBeGreaterThanOrEqual(134);
  expect(first.width).toBeLessThan(165);

  /* 周ごとに別の音声として保存される（同じ録音を2つ持たない）。 */
  await expect
    .poll(async () => (await savedProject(page))?.tracks[1]?.takes?.map((k) => k?.srcName ?? null))
    .toEqual([null, "録音 1-2.wav"]);
  expect((await savedProject(page))?.tracks[1].srcName).toBe("録音 1-1.wav");
});

test("録りかけの周も、1秒以上あればテイクとして残る（使うのは録り切った周）", async ({ page }) => {
  await load(page, [makeTone("backing.wav", 440, 8)]);
  await loop1to3(page);
  await recordUntil(page, 3, 1400);

  await expect(page.getByTestId("log")).toContainText("3 周を 3 テイクに分けました");
  await expect(badge(page)).toHaveText(/テイク 2 \/ 3/);
  /* 3つ目は録りかけなので、区間より短い。 */
  await page.keyboard.press(".");
  await expect(badge(page)).toHaveText(/テイク 3 \/ 3/);
  const third = await recClip(page);
  expect(third.left).toBe(70);
  expect(third.width).toBeGreaterThan(70);
  expect(third.width).toBeLessThan(138);
});

test("録音中の仮クリップは、周が変わるたびに区間の頭から描き直される", async ({ page }) => {
  await load(page, [makeTone("backing.wav", 440, 8)]);
  await loop1to3(page);
  const ghost = page.getByTestId("rec-clip");
  const box = () =>
    ghost.evaluate((el) => ({
      left: Number.parseFloat((el as HTMLElement).style.left) || 0,
      width: el.getBoundingClientRect().width,
    }));
  await mic(page).click();
  await expect.poll(async () => (await box()).width).toBeGreaterThan(100);
  await expect(page.getByTestId("log")).toContainText("2 周目", { timeout: 15_000 });
  /* 2周目に入った直後は、区間の頭から短く伸び直している。 */
  const again = await box();
  expect(again.left).toBe(70);
  expect(again.width).toBeLessThan(100);
  await stop(page).click();
  await expect(ghost).toHaveCount(0, { timeout: 10_000 });
});

test("サイクル録音のテイクは、リロードしても周ごとに残る", async ({ page }) => {
  await load(page, [makeTone("backing.wav", 440, 8)]);
  await loop1to3(page);
  await recordUntil(page, 3, 300);
  await expect(badge(page)).toHaveText(/テイク 2 \/ 2/);
  await expect.poll(async () => (await savedProject(page))?.tracks[1]?.takes?.length).toBe(2);

  await page.reload();
  await expect(page.getByTestId("log")).toContainText("前回の続きから開きました", { timeout: 15_000 });
  await expect(badge(page)).toHaveText(/テイク 2 \/ 2/);
  expect((await recClip(page)).left).toBe(70);
  /* 周ごとに切り出したテイクのトラックも、選べば録り直しの対象になる。 */
  await page.getByTestId("track-head").nth(1).click({ position: { x: 4, y: 4 } });
  await expect(page.getByTestId("rec")).toHaveAttribute("title", /録音 1 に録り直す/);
});

test("録音トラックを選んでサイクル録音すると、そのトラックにテイクが足される", async ({ page }) => {
  await load(page, [makeTone("backing.wav", 440, 8)]);
  /* まずループなしで1つ録る。 */
  await mic(page).click();
  await expect(page.getByTestId("rec-clip")).toBeVisible();
  await page.waitForTimeout(600);
  await stop(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  await page.getByRole("button", { name: "停止", exact: true }).click();

  await loop1to3(page);
  await expect(page.getByTestId("rec")).toHaveAttribute("title", /録音 1 に録り直す/);
  await recordUntil(page, 3, 300);
  await expect(page.getByTestId("log")).toContainText("録音 1 — 2 周を 2 テイクに分けました（使うのはテイク 3）");
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await expect(badge(page)).toHaveText(/テイク 3 \/ 3/);
  await expect
    .poll(async () => (await savedProject(page))?.tracks[1]?.takes?.map((k) => k?.srcName ?? null))
    .toEqual(["録音 1.webm", "録音 2-1.wav", null]);
});

/* #237: 裏のタブでは rAF が止まるので、折り返しの判定（`tick()`）も止まり、周が区切られずに
   1 本の長い録音になっていた。 */
test("タブが裏にあっても、サイクル録音は周ごとに区切られる", async ({ page }) => {
  await fakeVisibility(page);
  await load(page, [makeTone("backing.wav", 440, 8)]);
  await loop1to3(page);
  await mic(page).click();
  await expect(page.getByTestId("rec-clip")).toBeVisible();
  await hideTab(page);
  await expect(page.getByTestId("log")).toContainText("3 周目", { timeout: 15_000 });
  await page.waitForTimeout(300);
  await stop(page).click();
  await expect(page.getByTestId("rec-clip")).toHaveCount(0, { timeout: 10_000 });
  await showTab(page);

  await expect(page.getByTestId("log")).toContainText("2 周を 2 テイクに分けました");
  await expect(badge(page)).toHaveText(/テイク 2 \/ 2/);
  /* 録り切った周は区間の頭（70px）から区間ぶん（2秒＝140px）。前面と同じ。 */
  const second = await recClip(page);
  expect(second.left).toBe(70);
  expect(second.width).toBeGreaterThanOrEqual(138);
  expect(second.width).toBeLessThan(165);
});

/* ループを点けていなければ、これまでどおり1本の録音がそのまま1テイクになる。 */
test("ループなしの録音は分かれない", async ({ page }) => {
  await load(page, [makeTone("backing.wav", 440, 3)]);
  await mic(page).click();
  await expect(page.getByTestId("rec-clip")).toBeVisible();
  /* 曲の終わり（3秒）を越えて録り続ける。 */
  await expect(page.getByTestId("log")).toContainText("再生を終了しました。録音は続いています", { timeout: 15_000 });
  await page.waitForTimeout(300);
  await stop(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  await expect(badge(page)).toHaveCount(0);
  await expect.poll(async () => (await savedProject(page))?.tracks.length).toBe(2);
  const saved = await savedProject(page);
  expect(saved?.tracks[1].srcName).toBe("録音 1.webm");
  expect(saved?.tracks[1].takes).toBeUndefined();
});

/* PR #305 のレビュー: 折り返しの halt → play の間に出る「再生していない録音中」の
   フレームを見て、レーン（ルーラー）が周ごとに 1 画面ずつ広がっていた。曲の終わりを
   越えない録音では、幅は録る前のまま。 */
test("曲の終わり近くの区間でサイクル録音しても、ルーラーの幅は変わらない", async ({ page }) => {
  await load(page, [makeTone("backing-short.wav", 440, 3)]);
  await loop1to3(page);
  const width = () => page.getByTestId("ruler").evaluate((el) => el.getBoundingClientRect().width);
  const before = await width();
  await mic(page).click();
  await expect(page.getByTestId("log")).toContainText("3 周目", { timeout: 15_000 });
  expect(await width()).toBe(before);
  await stop(page).click();
  await expect(page.getByTestId("rec-clip")).toHaveCount(0, { timeout: 10_000 });
  expect(await width()).toBe(before);
});
