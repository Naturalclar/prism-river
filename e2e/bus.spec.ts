import { readFileSync } from "node:fs";
import { putBytes } from "./fixture";
import { expect, load, makeTone, menu, savedProject, setRange, test, wavWindowPeak, type Page } from "./helpers";
import { buildZip, readZip } from "../src/lib/zip";

/** グループバス（名前を自分で付けられる3系統のサブミックス・#13 / #209）。 */

/* #13: グループバス。2トラックを別バスへ割り当て、一方のバス音量を 0 にして
   書き出すと、そのバスのトラックだけがレンダーから消えることを確かめる。 */
test("トラックをバスに割り当てるとバス音量が書き出しに効く", async ({ page }) => {
  /* busA は 2 秒・busB は 1 秒。後半 1 秒は busA しか鳴らない区間になる。 */
  await load(page, [makeTone("busA.wav", 440, 2), makeTone("busB.wav", 330, 1)]);

  /* 割り当て: busA → バス 1、busB → バス 2。 */
  const headA = page.getByTestId("track-head").nth(0);
  const headB = page.getByTestId("track-head").nth(1);
  await headA.getByTestId("bus-strings").click();
  await expect(headA.getByTestId("bus-strings")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("log")).toContainText("busA → バス 1");
  await headB.getByTestId("bus-winds").click();
  await expect(headB.getByTestId("bus-winds")).toHaveAttribute("aria-pressed", "true");

  /* もう一度押すと外れて Master 直結に戻り、押し直せる（トグル）。 */
  await headB.getByTestId("bus-winds").click();
  await expect(headB.getByTestId("bus-winds")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("log")).toContainText("Master 直結");
  await headB.getByTestId("bus-winds").click();
  await expect(headB.getByTestId("bus-winds")).toHaveAttribute("aria-pressed", "true");

  /* バス 1 のフェーダーを 0 へ。 */
  await setRange(page, "#busvol-strings", 0);

  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  const file = await (await download).path();
  if (!file) throw new Error("download path unavailable");

  /* 前半: バス 2 の busB は生きている。 */
  expect(wavWindowPeak(file, 0.2, 0.45)).toBeGreaterThan(3000);
  /* 後半: busA だけの区間。バス 1 が 0 なので無音になる。 */
  expect(wavWindowPeak(file, 1.2, 1.8)).toBeLessThan(200);
});

/* ── バス名（#209） ─────────────────────────────────────────────────── */

const OLD_WORDS = /弦|管|鍵盤|ルナサ|メルラン|リリカ/;

/** 画面の文字と、title / aria-label の全部（読み上げ・ツールチップに出る文言）。 */
function uiText(page: Page) {
  return page.evaluate(() =>
    [
      document.body.innerText,
      ...Array.from(document.querySelectorAll("[title], [aria-label]")).flatMap((el) => [
        el.getAttribute("title") ?? "",
        el.getAttribute("aria-label") ?? "",
      ]),
    ].join("\n"),
  );
}

/** 3本のバス名が、Deck のボタン・フェーダー・ヘッダのボタンのどこでも names であること。 */
async function expectBusNames(page: Page, names: [string, string, string], track: string) {
  const ids = ["strings", "winds", "keys"] as const;
  for (const [i, id] of ids.entries()) {
    const name = names[i];
    /* 1本ずつ順に見る（失敗したときにどのバスか分かるように）。 */
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.getByTestId(`busname-${id}`)).toHaveText(name);
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.getByRole("button", { name: `${name} の名前を変える`, exact: true })).toHaveCount(1);
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.locator(`#busvol-${id}`)).toHaveAttribute("aria-label", `${name} の音量`);
    const seg = page.getByTestId("track-head").first().getByTestId(`bus-${id}`);
    // oxlint-disable-next-line no-await-in-loop
    await expect(seg).toHaveText(name);
    // oxlint-disable-next-line no-await-in-loop
    await expect(seg).toHaveAttribute("title", name);
    // oxlint-disable-next-line no-await-in-loop
    await expect(seg).toHaveAttribute("aria-label", `${track} を「${name}」へ`);
  }
}

/** 書き出し → ダウンロード → fixture に .prism として置き直す。 */
async function exportPrism(page: Page, name: string): Promise<string> {
  const download = page.waitForEvent("download");
  await menu(page, "プロジェクト", "ファイルに書き出す（.prism）");
  const tmp = await (await download).path();
  if (!tmp) throw new Error("download path unavailable");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを書き出しました");
  return putBytes(name, readFileSync(tmp));
}

/** Deck のバス名をキーボードだけで改名する（Tab で届くボタン → Enter → 入力 → Enter）。 */
async function renameByKeyboard(page: Page, id: string, name: string) {
  const button = page.getByTestId(`busname-${id}`);
  await button.focus();
  await page.keyboard.press("Enter");
  const input = page.getByTestId(`busname-input-${id}`);
  await expect(input).toBeFocused();
  /* 開いた時点で今の名前が全選択されているので、そのまま打てば置き換わる。 */
  await page.keyboard.type(name);
  await page.keyboard.press("Enter");
  await expect(input).toHaveCount(0);
  await expect(button).toBeFocused();
}

test("既定のバス名は「バス 1 / 2 / 3」で、楽器名・三姉妹の名前は画面に出ない", async ({ page }) => {
  await load(page, [makeTone("names0.wav", 440, 1)]);
  await expectBusNames(page, ["バス 1", "バス 2", "バス 3"], "names0");
  await page.getByTestId("bus-keys").click();
  await expect(page.getByTestId("log")).toContainText("names0 → バス 3");
  expect(await uiText(page)).not.toMatch(OLD_WORDS);
});

test("バス名をキーボードで改名でき、ヘッダ・フェーダー・ログに出て、再読み込みと .prism で残る", async ({ page }) => {
  await load(page, [makeTone("drumA.wav", 440, 1)]);
  await renameByKeyboard(page, "strings", "ドラム");
  await expect(page.getByTestId("log")).toContainText("バス名を「バス 1」から「ドラム」に変えました");
  await expectBusNames(page, ["ドラム", "バス 2", "バス 3"], "drumA");

  /* 割り当てのログも付けた名前で出る。 */
  await page.getByTestId("bus-strings").click();
  await expect(page.getByTestId("log")).toContainText("drumA → ドラム");

  /* 改名だけでも自動保存される（#80）。 */
  await expect.poll(async () => (await savedProject(page))?.busNames?.strings).toBe("ドラム");
  await page.reload();
  await expect(page.getByTestId("log")).toContainText("前回の続きから開きました");
  await expectBusNames(page, ["ドラム", "バス 2", "バス 3"], "drumA");
  await expect(page.getByTestId("bus-strings")).toHaveAttribute("aria-pressed", "true");

  /* .prism に書き出し、新規プロジェクトで名前が既定に戻ったあと読み込むと戻る。 */
  const prism = await exportPrism(page, "busnames.prism");
  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await expect(page.getByTestId("busname-strings")).toHaveText("バス 1");
  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(page.getByTestId("log")).toContainText("busnames.prism を開きました", { timeout: 10_000 });
  await expectBusNames(page, ["ドラム", "バス 2", "バス 3"], "drumA");
  await expect(page.getByTestId("bus-strings")).toHaveAttribute("aria-pressed", "true");
});

test("改名は Escape で取り消せ、空で確定すると既定名に戻り、長い名前は上限で切る", async ({ page }) => {
  await load(page, [makeTone("esc.wav", 440, 1)]);
  const button = page.getByTestId("busname-winds");
  const input = page.getByTestId("busname-input-winds");

  /* Escape: 打った文字は捨てて元の名前のまま。フォーカスはボタンへ戻る。 */
  await button.click();
  await expect(input).toBeFocused();
  /* 入力中の Space は文字になり、再生には化けない（App の ownsKeys）。 */
  await page.keyboard.type("上 物");
  await expect(input).toHaveValue("上 物");
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(input).toHaveCount(0);
  await expect(button).toHaveText("バス 2");
  await expect(button).toBeFocused();
  expect((await savedProject(page))?.busNames?.winds ?? "バス 2").toBe("バス 2");

  /* フォーカスが外れたら確定。 */
  await button.click();
  await page.keyboard.type("上物");
  await page.locator(".rack-top").click();
  await expect(button).toHaveText("上物");
  await expect(page.locator("#busvol-winds")).toHaveAttribute("aria-label", "上物 の音量");

  /* 空で確定すると既定名に戻る。 */
  await button.click();
  await page.keyboard.press("Backspace");
  await expect(input).toHaveValue("");
  await page.keyboard.press("Enter");
  await expect(button).toHaveText("バス 2");
  await expect(page.getByTestId("log")).toContainText("バス名を「上物」から「バス 2」に変えました");

  /* 上限は 12 文字。長い名前は Deck とヘッダでは省略し、全文は title に出る。 */
  await button.click();
  await page.keyboard.type("ストリングスとブラスとコーラス");
  await page.keyboard.press("Enter");
  const long = "ストリングスとブラスとコ";
  await expect(button).toHaveText(long);
  await expect(page.getByTestId("log")).toContainText(
    `バス名を「バス 2」から「${long}」に変えました（12 文字を超えた分は切りました）`,
  );
  await expect(button).toHaveAttribute("title", `${long}（押して名前を変える）`);
  /* 上限は書記素で数える。UTF-16 の単位（maxLength）だと絵文字は 6 個しか入らなかった。 */
  await button.click();
  await page.keyboard.insertText("🥁".repeat(20));
  /* 入力中は切らない（#285）。切るのは確定のとき。 */
  await expect(input).toHaveValue("🥁".repeat(20));
  await page.keyboard.press("Enter");
  await expect(button).toHaveText("🥁".repeat(12));
  /* 長い名前に戻して、省略の表示を見る。 */
  await button.click();
  await page.keyboard.insertText(long);
  await page.keyboard.press("Enter");
  const seg = page.getByTestId("bus-winds");
  await expect(seg).toHaveAttribute("title", long);
  const clipped = (sel: string) =>
    page.locator(sel).first().evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(await clipped("[data-testid=busname-winds]")).toBe(true);
  expect(await clipped("[data-testid=bus-winds] > span")).toBe(true);
});

/* #285: 上限で切るのは確定のときだけ（トラック名・#253 と同じ作法）。12 文字の名前の途中に
   1 文字足しても、入力中は後ろが消えずキャレットも動かない。確定で 12 文字に切り、ログで伝える。
   切った名前は履歴に 1 件で積まれ、Undo 1 回で切る前の名前に戻る。 */
test("上限ちょうどの名前の途中に足しても入力中は切れず、確定で切ってログに出る", async ({ page }) => {
  await load(page, [makeTone("cut.wav", 440, 1)]);
  const button = page.getByTestId("busname-winds");
  const input = page.getByTestId("busname-input-winds");
  const full = "ABCDEFGHIJKL";
  expect(full.length).toBe(12);
  await renameByKeyboard(page, "winds", full);
  await expect(button).toHaveText(full);
  await expect(page.getByTestId("log")).not.toContainText("切りました");

  /* 途中（F の後ろ）に 1 文字足す → 後ろの L は残り、キャレットは打った場所の直後。 */
  await button.click();
  await expect(input).toHaveValue(full);
  await page.keyboard.press("Home");
  for (let i = 0; i < 6; i++) {
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press("ArrowRight");
  }
  await page.keyboard.type("x");
  await expect(input).toHaveValue("ABCDEFxGHIJKL");
  expect(await input.evaluate((el: HTMLInputElement) => el.selectionStart)).toBe(7);

  /* 確定で 12 文字に切り、切ったことをログに出す。 */
  await page.keyboard.press("Enter");
  await expect(button).toHaveText("ABCDEFxGHIJK");
  await expect(page.getByTestId("log")).toContainText(
    `バス名を「${full}」から「ABCDEFxGHIJK」に変えました（12 文字を超えた分は切りました）`,
  );
  await expect.poll(async () => (await savedProject(page))?.busNames?.winds).toBe("ABCDEFxGHIJK");

  /* 履歴には切った名前が 1 件で積まれる: Undo 1 回で切る前の名前、Redo で切った名前。 */
  await page.keyboard.press("Control+z");
  await expect(button).toHaveText(full);
  await expect(page.getByTestId("log")).toContainText("元に戻しました: バス名");
  await page.keyboard.press("Control+Shift+z");
  await expect(button).toHaveText("ABCDEFxGHIJK");
});

/* ゼロ幅スペースなど `\s` に入らない書式文字だけの名前は、見える文字が無いので既定名に戻す
   （名前の無いバスは画面で指せない）。打った直後・自動保存・再読み込みのどれでも空にならないこと。 */
test("見えない文字だけで確定すると既定名に戻る", async ({ page }) => {
  await load(page, [makeTone("zw.wav", 440, 1)]);
  const button = page.getByTestId("busname-keys");
  for (const invisible of ["\u200B", "\u2060\u200D\u00AD"]) {
    // oxlint-disable-next-line no-await-in-loop
    await button.click();
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.insertText(invisible);
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press("Enter");
    // oxlint-disable-next-line no-await-in-loop
    await expect(button).toHaveText("バス 3");
  }
  await expect(button).toHaveAttribute("aria-label", "バス 3 の名前を変える");
  await expect(page.getByTestId("bus-keys")).toHaveText("バス 3");
  await expect(page.getByTestId("bus-keys")).toHaveAttribute("aria-label", "zw を「バス 3」へ");
  /* 入力欄の中で打った見える文字の後ろに付いたゼロ幅スペースは、名前の一部として残る。 */
  await button.click();
  await page.keyboard.insertText("Vo\u200B");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await savedProject(page))?.busNames?.keys).toBe("Vo\u200B");
  await page.reload();
  await expect(page.getByTestId("busname-keys")).toHaveText("Vo\u200B");
});

/* 改名の入力欄を開いたまま、プロジェクトが置き換わった（ここではトラック0本で .prism を
   読み込む——確認ダイアログが出ないのでフォーカスは入力欄に残る）。下書きは捨て、
   読み込んだ名前を後の blur で上書きしない。 */
test("改名の入力欄を開いたままプロジェクトを読み込むと、下書きは捨てて読み込んだ名前になる", async ({ page }) => {
  await load(page, [makeTone("swap.wav", 440, 1)]);
  await renameByKeyboard(page, "strings", "保存した名前");
  const prism = await exportPrism(page, "swap.prism");
  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(page.getByTestId("track-head")).toHaveCount(0);

  await page.getByTestId("busname-strings").click();
  const input = page.getByTestId("busname-input-strings");
  await page.keyboard.type("下書き");
  await expect(input).toBeFocused();
  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(page.getByTestId("log")).toContainText("swap.prism を開きました", { timeout: 10_000 });
  await expect(input).toHaveCount(0);
  await page.locator(".rack-top").click();
  await expect(page.getByTestId("busname-strings")).toHaveText("保存した名前");
  await expect(page.getByTestId("bus-strings")).toHaveText("保存した名前");
});

/* 改名より前（busNames を持たない）の保存。書き出した .prism の project.json から
   busNames を消して作り直し、既定名で開くこと・割り当てと音量がそのまま効くことを見る。 */
test("busNames の無い古いプロジェクトは既定名で開き、バスの割り当てと音量は効く", async ({ page }) => {
  await load(page, [makeTone("oldA.wav", 440, 2), makeTone("oldB.wav", 330, 1)]);
  await page.getByTestId("track-head").nth(0).getByTestId("bus-strings").click();
  await page.getByTestId("track-head").nth(1).getByTestId("bus-winds").click();
  await setRange(page, "#busvol-strings", 0);
  await renameByKeyboard(page, "strings", "消える名前");
  const prism = await exportPrism(page, "with-names.prism");

  const entries = readZip(new Uint8Array(readFileSync(prism)));
  const legacy = entries.map((e) => {
    if (e.name !== "project.json") return e;
    const meta = JSON.parse(new TextDecoder().decode(e.data)) as Record<string, unknown>;
    expect(meta.busNames).toEqual({ strings: "消える名前", winds: "バス 2", keys: "バス 3" });
    delete meta.busNames;
    return { name: e.name, data: new TextEncoder().encode(JSON.stringify(meta)) };
  });
  const old = putBytes("old-bus.prism", buildZip(legacy));

  page.once("dialog", (d) => void d.accept());
  await page.setInputFiles("[data-testid=picker]", old);
  await expect(page.getByTestId("log")).toContainText("old-bus.prism を開きました", { timeout: 10_000 });
  await expectBusNames(page, ["バス 1", "バス 2", "バス 3"], "oldA");
  await expect(page.getByTestId("track-head").nth(0).getByTestId("bus-strings")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("track-head").nth(1).getByTestId("bus-winds")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#busvol-strings")).toHaveValue("0");

  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  const file = await (await download).path();
  if (!file) throw new Error("download path unavailable");
  /* バス 2 の oldB は鳴り、バス 1（音量 0）の oldA だけの後半は無音。 */
  expect(wavWindowPeak(file, 0.2, 0.45)).toBeGreaterThan(3000);
  expect(wavWindowPeak(file, 1.2, 1.8)).toBeLessThan(200);
});
