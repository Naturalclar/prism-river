import { expect, load, makeTone, savedProject, test, type Page } from "./helpers";

/**
 * #217: タップテンポ。TAP ボタンか `T` キーを拍に合わせて 4 回以上叩くと、その間隔から
 * プロジェクトのテンポが決まる。叩いている間は表示だけで、叩き終わり（2 秒あく）で確定する。
 */

const bpm = (page: Page) => page.getByTestId("bpm");
const tap = (page: Page) => page.getByTestId("tap");

/** 叩いている途中（まだ確定していない値が出ている）か。 */
const tapping = (page: Page) => bpm(page).evaluate((el) => el.hasAttribute("data-tapping"));

async function typeBpm(page: Page, text: string) {
  await bpm(page).click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await expect(bpm(page)).toHaveValue(text);
}

async function waitSavedBpm(page: Page, value: number) {
  await expect.poll(async () => (await savedProject(page))?.bpm, { timeout: 15_000 }).toBe(value);
}

/**
 * `gapMs` おきに `count` 回叩く。`how` が "button" なら TAP の pointerdown、"key" なら
 * `target`（既定は body）への T の keydown。
 *
 * 間隔はページの中で `performance.now()` に合わせて取る: 目標の少し前までタイマーで
 * 待ち、残りは空回りして、その場でイベントを作る（イベントの timeStamp は作った時刻）。
 * Playwright から 1 打ずつ送ると、プロセス間の往復とマシンの負荷で間隔が数十 ms ぶれ、
 * 120±2 に収まらないことがある。
 *
 * 叩き終わった直後の欄の値と「叩いている途中」の印を、同じページ内の処理で読んで返す。
 * 確定は最後のタップの 2 秒後なので、Playwright へ戻ってから読むと、負荷のあるマシン
 * では確定のあとを見てしまうことがある。
 */
type Shown = { value: string; tapping: boolean };

function tapEvery(
  page: Page,
  how: "button" | "key",
  count: number,
  gapMs: number,
  target = "body",
): Promise<Shown> {
  return page.evaluate(
    async (a) => {
      const el = document.querySelector(a.how === "button" ? "[data-testid=tap]" : a.target);
      if (!el) throw new Error("tap target not found");
      const start = performance.now() + 60;
      for (let i = 0; i < a.count; i++) {
        const at = start + i * a.gapMs;
        // oxlint-disable-next-line no-await-in-loop
        await new Promise((r) => setTimeout(r, Math.max(0, at - performance.now() - 30)));
        while (performance.now() < at) {
          /* 目標の時刻まで空回り。 */
        }
        el.dispatchEvent(
          a.how === "button"
            ? new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, isPrimary: true })
            : new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "t", code: "KeyT" }),
        );
      }
      /* 表示の描き直し（同期レーンでもイベントの外ではマイクロタスク）を待ってから読む。 */
      await new Promise((r) => setTimeout(r, 0));
      const field = document.querySelector<HTMLInputElement>("[data-testid=bpm]")!;
      return { value: field.value, tapping: field.hasAttribute("data-tapping") };
    },
    { how, count, gapMs, target },
  );
}

/** 叩いた直後の表示が、見込みとして `want` 前後を出していること。 */
function expectEstimate(shown: Shown, want: number, tolerance = 2) {
  expect(shown.tapping, JSON.stringify(shown)).toBe(true);
  expect(Math.abs(Number(shown.value) - want), JSON.stringify(shown)).toBeLessThanOrEqual(tolerance);
}

async function expectBpmNear(page: Page, want: number, tolerance = 2) {
  await expect
    .poll(async () => Math.abs(Number(await bpm(page).inputValue()) - want))
    .toBeLessThanOrEqual(tolerance);
}

test("TAP を 500ms おきに 5 回叩くと 120 前後になり、リロード後も残る", async ({ page }) => {
  await load(page, [makeTone("tap-keep.wav", 440, 1)]);
  /* 既定の 120 のままだと変わったことが見えないので、離れた値から始める。 */
  await typeBpm(page, "90");
  await waitSavedBpm(page, 90);

  await expect(tap(page)).toHaveAccessibleName("タップテンポ");
  await expect(tap(page)).toHaveAttribute("title", /T キー/);

  expectEstimate(await tapEvery(page, "button", 5, 500), 120);

  /* 2 秒あくと確定し、自動保存に載る。 */
  await expect.poll(() => tapping(page), { timeout: 5000 }).toBe(false);
  await expectBpmNear(page, 120);
  const settled = Number(await bpm(page).inputValue());
  await waitSavedBpm(page, settled);

  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });
  await expect(bpm(page)).toHaveValue(String(settled));
});

test("叩いている間は表示だけが変わり、叩き終わるまでプロジェクトには入らない", async ({ page }) => {
  await load(page, [makeTone("tap-pending.wav", 440, 1)]);
  await typeBpm(page, "90");
  await waitSavedBpm(page, 90);

  /* 3 回目までは何も出ない。4 回目で見込みが出る。 */
  expect(await tapEvery(page, "button", 3, 500)).toEqual({ value: "90", tapping: false });
  /* 続けて 6 回（前の 3 回から 500ms 後に始まるとは限らないが、2 秒はあかない）。 */
  expectEstimate(await tapEvery(page, "button", 6, 500), 120, 6);

  /* 見込みが最初に出てから 2.5 秒以上たっている。1 打ごとに Engine へ渡していたら、
     自動保存（止まってから 1.2 秒）がもう書いている。正しければ、書くのは早くても
     最後のタップの 3.2 秒後（確定の 2 秒＋自動保存の 1.2 秒）。 */
  expect((await savedProject(page))?.bpm).toBe(90);

  await expect.poll(() => tapping(page), { timeout: 5000 }).toBe(false);
  const settled = Number(await bpm(page).inputValue());
  expect(settled).not.toBe(90);
  await waitSavedBpm(page, settled);
});

test("T キーでも叩ける。文字を打つ欄の中では効かず、リピートと修飾キーつきは数えない", async ({ page }) => {
  expectEstimate(await tapEvery(page, "key", 5, 600), 100);
  await expect.poll(() => tapping(page), { timeout: 5000 }).toBe(false);
  await expectBpmNear(page, 100);
  const settled = await bpm(page).inputValue();

  /* テンポの欄に入っている間の T は欄のもの（数値欄なので何も入らない）。 */
  await bpm(page).focus();
  await tapEvery(page, "key", 5, 300, "[data-testid=bpm]");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(2300);
  await expect(bpm(page)).toHaveValue(settled);

  /* 押しっぱなしのリピート、Ctrl+T、Shift+T は叩いた数に入らない。1 種類ずつ、効いて
     しまえば見込みが出る回数（4 回以上）を送る。 */
  type Kind = { repeat?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean; key?: string };
  const kinds: Kind[] = [
    { repeat: true },
    { ctrlKey: true },
    { metaKey: true },
    { altKey: true },
    { shiftKey: true, key: "T" },
  ];
  for (const kind of kinds) {
    // oxlint-disable-next-line no-await-in-loop
    const after = await page.evaluate(async (init) => {
      for (let i = 0; i < 6; i++) {
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "t", code: "KeyT", ...init }),
        );
        // oxlint-disable-next-line no-await-in-loop
        await new Promise((r) => setTimeout(r, 300));
      }
      const field = document.querySelector<HTMLInputElement>("[data-testid=bpm]")!;
      return { value: field.value, tapping: field.hasAttribute("data-tapping") };
    }, kind);
    expect(after, JSON.stringify(kind)).toEqual({ value: settled, tapping: false });
  }
  await page.waitForTimeout(2300);
  await expect(bpm(page)).toHaveValue(settled);
});

test("TAP にフォーカスして Enter でも叩ける。押しっぱなしのリピートは数えない", async ({ page }) => {
  await tap(page).focus();
  /* 押しっぱなし: 2 回目以降の keydown はリピートとして届く。 */
  for (let i = 0; i < 8; i++) {
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.down("Enter");
  }
  await page.keyboard.up("Enter");
  expect(await tapping(page)).toBe(false);
  await page.waitForTimeout(2300);
  await expect(bpm(page)).toHaveValue("120");

  /* 1 回ずつ押せば数える。間隔は Playwright 任せなので、値は見ずに見込みが出ることだけ見る。 */
  for (let i = 0; i < 5; i++) {
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press("Enter");
  }
  expect(await tapping(page)).toBe(true);
});

test("4 回に満たないタップでは何も変わらない。TAP を押したあとの Space は再生のまま", async ({ page }) => {
  await load(page, [makeTone("tap-few.wav", 440, 4)]);
  await waitSavedBpm(page, 120);
  await typeBpm(page, "90");
  await waitSavedBpm(page, 90);

  /* 実際のマウスで 3 回。 */
  for (let i = 0; i < 3; i++) {
    // oxlint-disable-next-line no-await-in-loop
    await tap(page).click();
  }
  await expect(bpm(page)).toHaveValue("90");
  expect(await tapping(page)).toBe(false);

  /* 押したボタンにフォーカスが残っていても、Space は TAP を押し直さず再生になる（#151）。 */
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();

  await page.waitForTimeout(2300);
  await expect(bpm(page)).toHaveValue("90");
  expect((await savedProject(page))?.bpm).toBe(90);
});

test("2 秒あけて叩き直すと、前の分は引きずらない", async ({ page }) => {
  expectEstimate(await tapEvery(page, "key", 4, 600), 100);
  await expect.poll(() => tapping(page), { timeout: 5000 }).toBe(false);
  const settled = await bpm(page).inputValue();
  /* 確定を待った＝2 秒あいた。叩き直しの 3 回目までは前の値のまま、4 回目から新しい速さ。 */
  expect(await tapEvery(page, "key", 3, 400)).toEqual({ value: settled, tapping: false });
  expectEstimate(await tapEvery(page, "key", 5, 400), 150, 4);
});

test("叩いた直後に欄へ入ると、その場で確定して見えている値から続けられる", async ({ page }) => {
  await load(page, [makeTone("tap-field.wav", 440, 1)]);
  await typeBpm(page, "90");
  await waitSavedBpm(page, 90);

  const est = await tapEvery(page, "button", 5, 500);
  expectEstimate(est, 120);
  const shown = Number(est.value);

  /* ↑ は確定前の 90 からではなく、見えている値から +1。 */
  await bpm(page).focus();
  expect(await tapping(page)).toBe(false);
  await expect(bpm(page)).toHaveValue(String(shown));
  /* 入ったときの全選択は、確定をまたいでも保たれる（そのまま打てば置き換わる）。 */
  expect(await page.evaluate(() => getSelection()?.toString() ?? "")).toBe(String(shown));
  await page.keyboard.press("ArrowUp");
  await expect(bpm(page)).toHaveValue(String(shown + 1));
  await page.keyboard.press("Escape");

  /* 2 秒後に、叩いた値がもう一度入って ↑ の分を消したりしない。 */
  await page.waitForTimeout(2300);
  await expect(bpm(page)).toHaveValue(String(shown + 1));
  await waitSavedBpm(page, shown + 1);
});

test("叩いている途中でドラッグして離すと、ドラッグの値が残る", async ({ page }) => {
  const est = await tapEvery(page, "button", 5, 500);
  expectEstimate(est, 120);
  const shown = Number(est.value);

  const box = await bpm(page).boundingBox();
  if (!box) throw new Error("bpm not visible");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 15, { steps: 3 });
  await page.mouse.move(x, y - 30, { steps: 3 });
  /* 見えていた値から +10。 */
  await expect(bpm(page)).toHaveValue(String(shown + 10));
  await page.mouse.up();
  await expect(bpm(page)).toHaveValue(String(shown + 10));
  await page.waitForTimeout(2300);
  await expect(bpm(page)).toHaveValue(String(shown + 10));
});
