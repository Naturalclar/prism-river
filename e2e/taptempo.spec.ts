import { expect, load, makeTone, savedProject, test, type Page } from "./helpers";

/**
 * #217: タップテンポ。TAP ボタンか `T` キーを拍に合わせて 4 回以上叩くと、その間隔から
 * プロジェクトのテンポが決まる。叩いている間は表示だけで、叩き終わりで確定する。
 *
 * #235: 叩き終わり（＝やり直し）の間隔は叩いている速さに合わせる（直前の間隔の 2.5 倍・
 * 2〜4 秒）。500ms おきなら 2 秒。叩いている間は 1 回目から TAP が点灯する。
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

/** TAP が点灯している（叩いている途中・#235）か。 */
const lit = (page: Page) => tap(page).evaluate((el) => el.hasAttribute("data-tapping"));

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
type Shown = { value: string; tapping: boolean; lit: boolean };

function tapEvery(page: Page, how: "button" | "key", count: number, gapMs: number, target = "body"): Promise<Shown> {
  return tapGaps(page, how, Array.from({ length: Math.max(0, count - 1) }, () => gapMs), target);
}

/** 1 回叩いてから、`gaps` の間隔（ms）ごとに叩く（叩く回数は `gaps.length + 1`）。 */
function tapGaps(page: Page, how: "button" | "key", gaps: number[], target = "body"): Promise<Shown> {
  return page.evaluate(
    async (a) => {
      const el = document.querySelector(a.how === "button" ? "[data-testid=tap]" : a.target);
      if (!el) throw new Error("tap target not found");
      const start = performance.now() + 60;
      const offsets = [0];
      for (const g of a.gaps) offsets.push(offsets[offsets.length - 1] + g);
      for (const offset of offsets) {
        const at = start + offset;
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
      const button = document.querySelector("[data-testid=tap]")!;
      return { value: field.value, tapping: field.hasAttribute("data-tapping"), lit: button.hasAttribute("data-tapping") };
    },
    { how, gaps, target },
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

  /* 3 回目までは見込みは出ない（欄は 90 のまま）が、TAP は点灯して叩けていると分かる。
     4 回目で見込みが出る。 */
  expect(await tapEvery(page, "button", 3, 500)).toEqual({ value: "90", tapping: false, lit: true });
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
  /* 見込みは出ていないが、叩いたことは TAP の点灯で分かる（#235）。 */
  expect(await lit(page)).toBe(true);

  /* 押したボタンにフォーカスが残っていても、Space は TAP を押し直さず再生になる（#151）。 */
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();

  await page.waitForTimeout(2300);
  await expect(bpm(page)).toHaveValue("90");
  expect((await savedProject(page))?.bpm).toBe(90);
  /* やり直しの間隔がたてば消える。 */
  await expect.poll(() => lit(page), { timeout: 5000 }).toBe(false);
});

test("2 秒あけて叩き直すと、前の分は引きずらない", async ({ page }) => {
  expectEstimate(await tapEvery(page, "key", 4, 600), 100);
  await expect.poll(() => tapping(page), { timeout: 5000 }).toBe(false);
  const settled = await bpm(page).inputValue();
  /* 確定を待った＝2 秒あいた。叩き直しの 3 回目までは前の値のまま、4 回目から新しい速さ。 */
  expect(await tapEvery(page, "key", 3, 400)).toEqual({ value: settled, tapping: false, lit: true });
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

/* ── #235: 遅いテンポ ───────────────────────────────────────────────── */

test("1 回目から TAP が点灯し、3 回で止めると何も変えずに消える。大きさは変わらない（#235）", async ({ page }) => {
  const before = await tap(page).boundingBox();
  const field = await bpm(page).boundingBox();
  expect(await lit(page)).toBe(false);
  for (let n = 1; n <= 3; n++) {
    // oxlint-disable-next-line no-await-in-loop
    const shown = await tapEvery(page, "button", 1, 0);
    expect(shown, `${n} 回目`).toEqual({ value: "120", tapping: false, lit: true });
    // oxlint-disable-next-line no-await-in-loop
    await page.waitForTimeout(300);
  }
  /* 点灯しても TAP と欄の大きさ・位置は変わらない（Deck の幅が詰まっている）。 */
  expect(await tap(page).boundingBox()).toEqual(before);
  expect(await bpm(page).boundingBox()).toEqual(field);
  /* 間隔 300ms のあとは 2 秒（下限）で叩き終わり。見込みは無いので何も変えない。 */
  await expect.poll(() => lit(page), { timeout: 5000 }).toBe(false);
  await expect(bpm(page)).toHaveValue("120");
});

test("60BPM で 1 回叩きそこねても続きになり、60 前後で確定する（#235）", async ({ page }) => {
  await typeBpm(page, "90");
  /* 1 秒おきの途中で 1 回抜かす（2 秒あく）。固定の 2 秒ではここでやり直しだった。 */
  expectEstimate(await tapGaps(page, "key", [1000, 1000, 2000, 1000]), 60);
  /* 確定はやり直しの間隔（1 秒 × 2.5）だけ待つ。2 秒の時点ではまだ叩いている途中。 */
  await page.waitForTimeout(1700);
  expect(await tapping(page)).toBe(true);
  await expect.poll(() => tapping(page), { timeout: 5000 }).toBe(false);
  await expectBpmNear(page, 60);
});

test("30BPM で叩くと 40 にして、丸めたことをログで伝える（#235）", async ({ page }) => {
  /* 2 秒おき。固定の 2 秒では毎回やり直しで、何も出なかった。 */
  const shown = await tapEvery(page, "key", 4, 2000);
  expect(shown).toEqual({ value: "40", tapping: true, lit: true });
  await expect.poll(() => tapping(page), { timeout: 8000 }).toBe(false);
  await expect(bpm(page)).toHaveValue("40");
  await expect(page.getByTestId("log")).toContainText(/叩いた速さは 3\d BPM 相当でした。テンポは 40〜240 なので 40 にしました。/);
});

test("点灯した TAP は、点いていないときともホバーとも見た目が違う（#235 のレビュー）", async ({ page }) => {
  const look = () =>
    tap(page).evaluate((el) => {
      const cs = getComputedStyle(el);
      return { color: cs.color, background: cs.backgroundColor, border: cs.borderTopColor };
    });
  /* マウスは TAP から離しておく。 */
  await page.mouse.move(5, 500);
  const idle = await look();
  await tap(page).hover();
  const hovered = await look();
  await page.mouse.move(5, 500);
  await tap(page).dispatchEvent("pointerdown", { button: 0 });
  expect(await lit(page)).toBe(true);
  const on = await look();
  expect(on.background).not.toBe(idle.background);
  expect(on.background).not.toBe(hovered.background);
  expect(on.color).not.toBe(idle.color);
  expect(on.color).not.toBe(hovered.color);
  /* 点灯したままホバーしても、ホバーだけのときとは違う。 */
  await tap(page).hover();
  expect((await look()).background).not.toBe(hovered.background);
});
