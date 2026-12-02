import type { Locator } from "@playwright/test";
import { expect, load, makeTone, menu, openMenu, peakMeter, savedProject, setGain, setRange, setTempo, test, wavWindowPeak, type Page } from "./helpers";

/**
 * #159: トラックの削除を取り消す。消した直後のログに「元に戻す」が出て、
 * それか Ctrl+Z / Cmd+Z で、同じ位置に同じ設定のまま戻ること。
 */

const heads = (page: Page) => page.getByTestId("track-head");
const head = (page: Page, i: number) => heads(page).nth(i);
const undoButton = (page: Page) => page.getByRole("button", { name: /の削除を元に戻す$/ });

test("✕ で消したトラックを「元に戻す」と Ctrl+Z で同じ位置・同じ設定に戻せる", async ({ page }) => {
  /* 真ん中だけ長くして、トリムの効き（全長）を見分けられるようにする。 */
  await load(page, [makeTone("undoA.wav", 440), makeTone("undoB.wav", 550, 4), makeTone("undoC.wav", 660)]);

  /* 真ん中のトラックに設定を載せる: 音量・パン・バス・ソロ・トリム・EQ。 */
  await setGain(page, '[aria-label="undoB の音量"]', 0.5);
  await setRange(page, '[aria-label="undoB のパン"]', 0.4);
  await page.getByRole("button", { name: "undoB を「バス 1」へ" }).click();
  await page.getByRole("button", { name: "undoB をソロ" }).click();
  const clip = page.getByTestId("clip").nth(1);
  const box = await clip.boundingBox();
  if (!box) throw new Error("clip not found");
  /* 右端を 70px（既定ズームで 1 秒）左へ。 */
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width - 4, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 4 - 70, y, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator(".clock i")).toHaveText("/ 00:03.00");
  const trimmedWidth = (await clip.boundingBox())?.width ?? 0;
  await page.getByRole("button", { name: "undoB のエフェクト" }).click();
  await setRange(page, '[data-testid="fx-low"]', 6);
  await page.getByRole("button", { name: "undoB のエフェクト" }).click();

  const expectRestored = async () => {
    await expect(heads(page)).toHaveCount(3);
    await expect(head(page, 0)).toContainText("undoA");
    await expect(head(page, 1)).toContainText("undoB");
    await expect(head(page, 2)).toContainText("undoC");
    await expect(page.getByLabel("undoB のフェーダー（dB）")).toHaveValue("-6.0 dB");
    await expect(page.getByLabel("undoB のパン")).toHaveValue("0.4");
    await expect(page.getByRole("button", { name: "undoB を「バス 1」へ" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "undoB をソロ" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".clock i")).toHaveText("/ 00:03.00");
    expect(Math.abs(((await clip.boundingBox())?.width ?? 0) - trimmedWidth)).toBeLessThan(1);
    await page.getByRole("button", { name: "undoB のエフェクト" }).click();
    await expect(page.getByTestId("fx-low")).toHaveValue("6");
    await page.getByRole("button", { name: "undoB のエフェクト" }).click();
  };

  /* ✕ で消す → ログに通知と「元に戻す」が出る。 */
  await page.getByRole("button", { name: "undoB を削除", exact: true }).click();
  await expect(heads(page)).toHaveCount(2);
  await expect(page.getByTestId("log")).toContainText("undoB を削除しました");
  await expect(undoButton(page)).toBeVisible();

  await undoButton(page).click();
  await expectRestored();
  await expect(page.getByTestId("log")).toContainText("undoB を元に戻しました");
  /* 通知が別の文に変わったら、ボタンも消える。 */
  await expect(undoButton(page)).toHaveCount(0);

  /* 戻したトラックは選択された状態になる。そのまま Delete キーで消して Ctrl+Z でも戻る。 */
  await expect(head(page, 1)).toHaveClass(/selected/);
  await page.keyboard.press("Delete");
  await expect(heads(page)).toHaveCount(2);
  await page.keyboard.press("Control+z");
  await expectRestored();

  /* もう一度押しても増えない（#251: 次に戻るのは削除より前の編集＝EQ で、トラックの数は変わらない）。
     下の書き出しと保存の確認が見る音量・ソロはそのままにしたいので、やり直しておく。 */
  await page.keyboard.press("Control+z");
  await expect(heads(page)).toHaveCount(3);
  await page.keyboard.press("Control+Shift+z");

  /* 戻したトラックは書き出しにも乗る（ソロなので鳴るのは undoB だけ）。 */
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  const file = await (await download).path();
  if (!file) throw new Error("download path unavailable");
  expect(wavWindowPeak(file, 0.2, 2.8)).toBeGreaterThan(1000);

  /* 戻した状態は自動保存（#80）にも乗る: リロードしても同じ並びで戻ってくる。 */
  await page.waitForTimeout(2500);
  await page.reload();
  await expect(heads(page)).toHaveCount(3, { timeout: 15_000 });
  await expect(head(page, 1)).toContainText("undoB");
  await expect(page.getByLabel("undoB のフェーダー（dB）")).toHaveValue("-6.0 dB");
});

test("再生中に消して戻すと、コンプの配線ごと戻ってそのまま鳴り出す", async ({ page }) => {
  await load(page, [makeTone("liveA.wav", 440, 8), makeTone("liveB.wav", 550, 8)]);
  /* liveA をミュートしておけば、liveB を消している間は無音になる。 */
  await page.getByRole("button", { name: "liveA をミュート" }).click();

  await page.keyboard.press("Space");
  await page.waitForTimeout(300);
  const plain = await peakMeter(page, 600);
  expect(plain).toBeGreaterThan(0);

  /* 深くかかるコンプを ON にして、メーターがはっきり下がることを先に見ておく。
     書き出しは設定からオフラインで組み直すので、生のノードの配線（EQ →
     コンプ → pan）を戻せているかは、再生中のメーターでしか見えない。 */
  await page.getByRole("button", { name: "liveB のエフェクト" }).click();
  await page.getByTestId("fx-comp").click();
  await expect(page.getByTestId("fx-threshold")).toBeEnabled();
  await setRange(page, '[data-testid="fx-threshold"]', -50);
  await setRange(page, '[data-testid="fx-ratio"]', 20);
  await expect(page.getByTestId("fx-ratio")).toHaveValue("20");
  await page.waitForTimeout(500);
  const comped = await peakMeter(page, 600);
  expect(comped).toBeGreaterThan(0);
  expect(comped).toBeLessThan(plain * 0.75);

  await page.getByRole("button", { name: "liveB を削除", exact: true }).click();
  await page.waitForTimeout(300);
  expect(await peakMeter(page, 400)).toBe(0);

  await undoButton(page).click();
  await expect(heads(page)).toHaveCount(2);
  await page.waitForTimeout(500);
  const restored = await peakMeter(page, 800);
  /* コンプを素通しに繋ぎ直していれば plain の高さに戻ってしまう。 */
  expect(restored).toBeGreaterThan(0);
  expect(restored).toBeLessThan((plain + comped) / 2);
  expect(Math.abs(restored - comped)).toBeLessThan(comped * 0.35);
});

/* #215: テンポを変えるとクリップは拍に付いて動く。消してある間にテンポが変わった
   トラックも、戻したときは消したときの小節に戻る（秒のまま戻ると、他のトラックとずれる）。 */
test("消したトラックは、テンポを変えたあとに戻しても同じ小節に戻る（#215）", async ({ page }) => {
  await load(page, [makeTone("beatA.wav", 440, 1), makeTone("beatB.wav", 550, 8)]);
  const offsets = async () => (await savedProject(page))?.tracks.map((t) => t.offset) ?? [];
  /* beatA を 280px = 4.0 秒（120BPM の 3 小節目の頭）へ。 */
  const box = await page.getByTestId("clip").first().boundingBox();
  if (!box) throw new Error("clip not found");
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 280, y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(offsets, { timeout: 15_000 }).toEqual([4, 0]);

  await page.getByRole("button", { name: "beatA を削除", exact: true }).click();
  await expect(heads(page)).toHaveCount(1);
  /* #251 で期待値を変えた: テンポの変更も履歴に載るので、Ctrl+Z はテンポ → 削除の順に戻す。
     削除を戻すときにはテンポも消したときのものに戻っている。 */
  await setTempo(page, 100);
  await page.getByTestId("bpm").blur();
  await expect(undoButton(page)).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("bpm")).toHaveValue("120");
  await expect(undoButton(page)).toBeVisible();
  await page.keyboard.press("Control+z");
  await expect(heads(page)).toHaveCount(2);
  await expect(head(page, 0)).toContainText("beatA");
  await expect.poll(offsets, { timeout: 15_000 }).toEqual([4, 0]);

  /* 消してある間にテンポが変わる道筋（やり直し）: 削除 → 100BPM をやり直すと、消してある
     トラックも拍に付いて動き、テンポ → 削除と戻せば元の位置にちょうど戻る。 */
  await page.keyboard.press("Control+Shift+z");
  await page.keyboard.press("Control+Shift+z");
  await expect(heads(page)).toHaveCount(1);
  await expect(page.getByTestId("bpm")).toHaveValue("100");
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expect(heads(page)).toHaveCount(2);
  await expect.poll(offsets, { timeout: 15_000 }).toEqual([4, 0]);

  /* 戻したトラックは、その後のテンポにも付いて動く: 100BPM の 3 小節目の頭＝4.8 秒。 */
  await setTempo(page, 100);
  await expect.poll(async () => (await offsets())[0], { timeout: 15_000 }).toBeCloseTo(4.8, 9);
});

/* レビュー指摘: パターン編集が前の処理（ストレッチ）の後ろで待っている間に消して
   戻すと、待っていた変更のまとまりが残り、以後の格子の編集が足されるだけで
   レンダーされなくなっていた。 */
test("編集待ちのあいだに消して戻したドラムも、そのあと格子を編集できる", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await page.getByTestId("drum-preset-empty").click();
  await expect(page.getByTestId("drum-kick-0")).toHaveAttribute("aria-pressed", "false");
  /* 長い音にしてストレッチを遅くし、その後ろに格子の編集を待たせる。 */
  await setTempo(page, 40);
  await setRange(page, '[data-testid="drum-bars"]', 4);
  await expect(page.getByTestId("log")).toContainText("40BPM / 4小節", { timeout: 15_000 });

  await page.getByRole("button", { name: "ドラム 1 の移調・テンポ" }).click();
  await page.getByTestId("stretch-tempo-0.5").click();
  await page.getByTestId("drum-kick-1").click();
  await page.getByRole("button", { name: "ドラム 1 を削除", exact: true }).click();
  await expect(heads(page)).toHaveCount(0);
  /* ストレッチも待っていた編集も、消えている間に順番が来て見送られる。 */
  await page.waitForTimeout(4000);
  await page.keyboard.press("Control+z");
  await expect(heads(page)).toHaveCount(1);

  await page.getByRole("button", { name: "ドラム 1 のドラム" }).click();
  await page.getByTestId("drum-kick-2").click();
  await expect(page.getByTestId("drum-kick-2")).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });
  await page.getByTestId("drum-kick-3").click();
  await expect(page.getByTestId("drum-kick-3")).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });
});

/* #251: バスの割り当ても履歴に載るので、Ctrl+Z 1 回で戻るのはバスの割り当て。
   削除はその次（2 回目）に戻る——下の「削除のあとに別のトラックを消す」と undo.spec.ts。 */
test("削除のあとに別の編集をすると、「元に戻す」ボタンは引っ込み、Ctrl+Z 1 回では削除は戻らない", async ({ page }) => {
  await load(page, [makeTone("lateA.wav", 440), makeTone("lateB.wav", 550)]);
  await page.getByRole("button", { name: "lateA を削除", exact: true }).click();
  await expect(undoButton(page)).toBeVisible();
  /* ログに別の文を出す操作（バスの割り当て）。 */
  await page.getByRole("button", { name: "lateB を「バス 1」へ" }).click();
  await expect(page.getByTestId("log")).toContainText("lateB → バス 1");
  await expect(undoButton(page)).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(heads(page)).toHaveCount(1);
  await expect(page.getByRole("button", { name: "lateB を「バス 1」へ" })).toHaveAttribute("aria-pressed", "false");
  /* 次に戻るのが削除になったので、ボタンがまた出る。 */
  await expect(undoButton(page)).toBeVisible();
});

test("新規プロジェクトのあとは、前のプロジェクトで消したトラックを戻せない", async ({ page }) => {
  await load(page, [makeTone("goneA.wav", 440), makeTone("goneB.wav", 550)]);
  await page.getByRole("button", { name: "goneA を削除", exact: true }).click();
  await expect(heads(page)).toHaveCount(1);

  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(heads(page)).toHaveCount(0);
  await expect(page.getByTestId("log")).toContainText("新規プロジェクトを始めました");

  await page.keyboard.press("Control+z");
  await expect(heads(page)).toHaveCount(0);
  await expect(undoButton(page)).toHaveCount(0);
});

/* ── #192: 裏の処理の通知では取り消しを終えない ─────────────────────────── */

const undoNote = (page: Page) => page.getByTestId("log-undo-note");

/**
 * 2つのボタンを同じタスクの中で続けて押す。裏の処理を始めた直後、その処理が
 * 返ってくる前に削除したことを、処理の速さ（CI の台）に関係なく確かにする。
 */
async function clickTogether(page: Page, first: Locator, second: Locator) {
  const a = await first.elementHandle();
  const b = await second.elementHandle();
  if (!a || !b) throw new Error("button not found");
  await page.evaluate(([x, y]) => {
    (x as HTMLElement).click();
    (y as HTMLElement).click();
  }, [a, b] as const);
}

test("ストレッチの計算中に消したトラックは、完了の通知のあとも「元に戻す」で戻せる", async ({ page }) => {
  await load(page, [makeTone("bgA.wav", 440, 6), makeTone("bgB.wav", 550)]);
  await page.getByRole("button", { name: "bgA の移調・テンポ", exact: true }).click();
  await expect(page.getByTestId("stretchpanel")).toBeVisible();

  /* bgA に 0.5x を掛け始め、計算が返る前に bgB を消す。 */
  await clickTogether(
    page,
    page.getByTestId("stretch-tempo-0.5"),
    page.getByRole("button", { name: "bgB を削除", exact: true }),
  );
  await expect(heads(page)).toHaveCount(1);
  await expect(undoButton(page)).toBeVisible();

  /* ストレッチの完了でログの文は替わるが、取り消しは続く。削除の通知も脇に残る。 */
  await expect(page.getByTestId("log")).toContainText("bgA — テンポ 0.5x", { timeout: 30_000 });
  await expect(page.locator(".clock i")).toHaveText("/ 00:12.00");
  await expect(undoButton(page)).toBeVisible();
  await expect(undoNote(page)).toHaveText("bgB を削除しました。");

  await undoButton(page).click();
  await expect(heads(page)).toHaveCount(2);
  await expect(head(page, 1)).toContainText("bgB");
  await expect(page.getByTestId("log")).toContainText("bgB を元に戻しました");
  await expect(undoButton(page)).toHaveCount(0);
  await expect(undoNote(page)).toHaveCount(0);
});

test("WAV の書き出し中に消したトラックは、完了の通知のあとも Ctrl+Z で戻せ、次の編集で「元に戻す」ボタンは引っ込む", async ({
  page,
}) => {
  await load(page, [makeTone("wavA.wav", 440), makeTone("wavB.wav", 550), makeTone("wavC.wav", 660)]);

  /* 書き出しを始め、レンダーが返る前に wavB を消す。 */
  const download = page.waitForEvent("download");
  /* 書き出しはメニューの項目（#160）。開いておき、項目と削除を同じタスクで押す。 */
  await openMenu(page, "書き出し");
  await clickTogether(
    page,
    page.getByRole("menuitem", { name: "WAV で書き出す", exact: true }),
    page.getByRole("button", { name: "wavB を削除", exact: true }),
  );
  await download;
  await expect(page.getByTestId("log")).toContainText("書き出しました");
  await expect(heads(page)).toHaveCount(2);
  await expect(undoButton(page)).toBeVisible();
  await expect(undoNote(page)).toHaveText("wavB を削除しました。");

  await page.keyboard.press("Control+z");
  await expect(heads(page)).toHaveCount(3);
  await expect(head(page, 1)).toContainText("wavB");

  /* 裏の通知のあとでも、ユーザーの次の編集（ここではバスの割り当て）をすると、次に戻るのは
     その編集になる（#251）。削除を戻すボタンと脇の通知は引っ込み、Ctrl+Z 1 回では削除は戻らない。 */
  const download2 = page.waitForEvent("download");
  /* 書き出しはメニューの項目（#160）。開いておき、項目と削除を同じタスクで押す。 */
  await openMenu(page, "書き出し");
  await clickTogether(
    page,
    page.getByRole("menuitem", { name: "WAV で書き出す", exact: true }),
    page.getByRole("button", { name: "wavB を削除", exact: true }),
  );
  await download2;
  await expect(page.getByTestId("log")).toContainText("書き出しました");
  await expect(undoButton(page)).toBeVisible();
  await page.getByRole("button", { name: "wavA を「バス 1」へ" }).click();
  await expect(page.getByTestId("log")).toContainText("wavA → バス 1");
  await expect(undoButton(page)).toHaveCount(0);
  await expect(undoNote(page)).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(heads(page)).toHaveCount(2);
});

/* #251 で期待値を変えた: 以前は取っておくのが直前の 1 件だけで、2 回目の削除が 1 件目を
   置き換えていた。いまは履歴に両方残り、Ctrl+Z 2 回で順に戻る。 */
test("裏の通知のあとに別のトラックを消すと、「元に戻す」は後の削除から順に戻す", async ({ page }) => {
  await load(page, [makeTone("nxA.wav", 440, 6), makeTone("nxB.wav", 550), makeTone("nxC.wav", 660)]);
  await page.getByRole("button", { name: "nxA の移調・テンポ", exact: true }).click();
  await clickTogether(
    page,
    page.getByTestId("stretch-tempo-0.5"),
    page.getByRole("button", { name: "nxB を削除", exact: true }),
  );
  await expect(page.getByTestId("log")).toContainText("nxA — テンポ 0.5x", { timeout: 30_000 });
  await expect(undoButton(page)).toBeVisible();

  /* ボタンが戻すのは、後から消した nxC。 */
  await page.getByRole("button", { name: "nxC を削除", exact: true }).click();
  await expect(page.getByRole("button", { name: "nxC の削除を元に戻す" })).toBeVisible();
  await expect(undoNote(page)).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(heads(page)).toHaveCount(2);
  await expect(head(page, 1)).toContainText("nxC");
  /* 次は nxB の削除。ボタンも nxB のものに替わり、もう一度押すと元の位置（真ん中）へ戻る。 */
  await expect(page.getByRole("button", { name: "nxB の削除を元に戻す" })).toBeVisible();
  await page.keyboard.press("Control+z");
  await expect(heads(page)).toHaveCount(3);
  await expect(head(page, 1)).toContainText("nxB");
  await expect(head(page, 2)).toContainText("nxC");
});

/* #192 のレビュー: 狭い画面で長い裏の通知が来ても、削除の通知と「元に戻す」は
   ログの3行の中に見えていること。後ろに置くと、3行を超えた所（スクロールの先）へ
   押し出されて、取り消せることに気づけない。 */
test("狭い画面で長い裏の通知が来ても、「元に戻す」はログの見える範囲にある（390×844）", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  /* ストレッチ完了の文はトラック名で始まるので、名前を長くして通知を長くする。 */
  const long = `Background Notice ${"very long track name ".repeat(8)}end`;
  await load(page, [makeTone(`${long}.wav`, 440, 6), makeTone("narrowB.wav", 550)]);
  await page
    .getByRole("button", { name: `${long} の移調・テンポ`, exact: true })
    .evaluate((b) => (b as HTMLElement).click());
  await expect(page.getByTestId("stretchpanel")).toBeVisible();
  await clickTogether(
    page,
    page.getByTestId("stretch-tempo-0.5"),
    page.getByRole("button", { name: "narrowB を削除", exact: true }),
  );
  const log = page.getByTestId("log");
  await expect(log).toContainText("テンポ 0.5x", { timeout: 30_000 });
  await expect(undoNote(page)).toHaveText("narrowB を削除しました。");

  /* 通知が実際に3行を超えてスクロールになっていること（でないと試験にならない）。 */
  expect(await log.evaluate((el) => el.scrollHeight > el.clientHeight + 1)).toBe(true);
  const box = await log.boundingBox();
  if (!box) throw new Error("log not found");
  const boxes = await Promise.all([undoButton(page).boundingBox(), undoNote(page).boundingBox()]);
  for (const b of boxes) {
    if (!b) throw new Error("undo affordance not found");
    expect(b.y).toBeGreaterThanOrEqual(box.y);
    expect(b.y + b.height).toBeLessThanOrEqual(box.y + box.height);
  }
  await undoButton(page).click();
  await expect(heads(page)).toHaveCount(2);
});
