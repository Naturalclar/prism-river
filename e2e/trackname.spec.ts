import { readFileSync } from "node:fs";
import { putBytes } from "./fixture";
import type { Locator } from "@playwright/test";
import { expect, load, makeTone, menu, savedProject, test, type Page } from "./helpers";
import { readZip } from "../src/lib/zip";

/**
 * トラックの改名（#253）。作法はバス名（#209・e2e/bus.spec.ts）と同じで、入口は
 * 名前のダブルクリック / 選択中の Enter / 右クリックメニューの「名前を変更」。
 */

const input = (page: Page) => page.getByTestId("trackname-input");
/* 名前のボタン。hasText は部分一致なので、全文の入る title で引く。 */
const nameButton = (page: Page, name: string) => page.locator(`button.head-name[title="${name}"]`);

/** 名前をダブルクリックして打ち直し、Enter で確定する。 */
async function renameByDoubleClick(page: Page, from: string, to: string) {
  await page.getByRole("button", { name: from, exact: true }).dblclick();
  await expect(input(page)).toBeFocused();
  /* 開いた時点で今の名前が全選択されているので、そのまま打てば置き換わる。 */
  await page.keyboard.type(to);
  await page.keyboard.press("Enter");
  await expect(input(page)).toHaveCount(0);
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

/** 名前の付いた部品が、どれも name で呼ばれていること（読み上げ・ツールチップ）。 */
async function expectLabels(head: Locator, name: string) {
  await expect(head.locator(".head-name")).toHaveText(name);
  await expect(head.locator(".head-name")).toHaveAttribute("title", name);
  for (const label of [name, `${name} をソロ`, `${name} をミュート`, `${name} を削除`, `${name} のエフェクト`]) {
    // oxlint-disable-next-line no-await-in-loop
    await expect(head.getByRole("button", { name: label, exact: true })).toHaveCount(1);
  }
  await expect(head.getByRole("slider", { name: `${name} の音量`, exact: true })).toHaveCount(1);
  await expect(head.getByRole("group", { name: `${name} のバス`, exact: true })).toHaveCount(1);
}

test("名前をダブルクリックして打ち直し Enter で、ヘッダ・aria-label・ログ・inspect() が新しい名前になる", async ({
  page,
}) => {
  await load(page, [makeTone("renA.wav", 440, 1), makeTone("renB.wav", 330, 1)]);
  const heads = page.getByTestId("track-head");
  await expectLabels(heads.nth(0), "renA");

  await renameByDoubleClick(page, "renA", "Vocal");
  await expectLabels(heads.nth(0), "Vocal");
  await expect(page.getByRole("button", { name: "renA をソロ", exact: true })).toHaveCount(0);
  await expect(page.getByTestId("log")).toContainText("トラック名を「renA」から「Vocal」に変えました");
  /* キーボードで確定したら、フォーカスは名前のボタンへ戻る。改名したトラックは選ばれている。 */
  await expect(nameButton(page, "Vocal")).toBeFocused();
  await expect(nameButton(page, "Vocal")).toHaveAttribute("aria-pressed", "true");
  /* もう 1 本はそのまま。 */
  await expectLabels(heads.nth(1), "renB");

  /* ミックス操作 API は名前でトラックを探す。 */
  const names = await page.evaluate(() => window.prismRiver.inspect().tracks.map((t) => t.name));
  expect(names).toEqual(["Vocal", "renB"]);

  /* 以後のログも新しい名前で出る。 */
  await heads.nth(0).getByTestId("bus-strings").click();
  await expect(page.getByTestId("log")).toContainText("Vocal → バス 1");
});

test("選択中の Enter で改名に入り、選んでいないトラックの Enter は選択のまま", async ({ page }) => {
  await load(page, [makeTone("entA.wav", 440, 1)]);
  const name = nameButton(page, "entA");
  await name.focus();
  /* 1 回目は選ぶだけ（#236）。 */
  await page.keyboard.press("Enter");
  await expect(name).toHaveAttribute("aria-pressed", "true");
  await expect(input(page)).toHaveCount(0);
  /* 選択中の Enter で入力欄になる。選択は外れない。 */
  await page.keyboard.press("Enter");
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue("entA");
  await expect(page.getByTestId("track-head")).toHaveClass(/selected/);
  await page.keyboard.type("Gt");
  await page.keyboard.press("Enter");
  await expect(nameButton(page, "Gt")).toBeFocused();
  await expect(nameButton(page, "Gt")).toHaveAttribute("aria-pressed", "true");
  /* クリック 1 回は今まで通り選択の切り替えで、入力欄は開かない。 */
  await nameButton(page, "Gt").click();
  await expect(nameButton(page, "Gt")).toHaveAttribute("aria-pressed", "false");
  await expect(input(page)).toHaveCount(0);
});

test("Escape で取り消すと元の名前のまま、フォーカスを外すと確定、空で確定すると元の名前のまま", async ({
  page,
}) => {
  await load(page, [makeTone("escA.wav", 440, 1)]);

  /* Escape: 打った文字は捨てる。ログも保存も動かない。 */
  await page.getByRole("button", { name: "escA", exact: true }).dblclick();
  await page.keyboard.type("捨てる名前");
  await expect(input(page)).toHaveValue("捨てる名前");
  await page.keyboard.press("Escape");
  await expect(input(page)).toHaveCount(0);
  await expect(nameButton(page, "escA")).toBeFocused();
  await expect(page.getByTestId("log")).not.toContainText("トラック名を");

  /* フォーカスが外れたら確定。 */
  await nameButton(page, "escA").dblclick();
  await page.keyboard.type("Bass");
  await page.locator(".rack-top").click();
  await expect(input(page)).toHaveCount(0);
  await expect(nameButton(page, "Bass")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Bass をソロ", exact: true })).toHaveCount(1);

  /* 空・空白だけ・見えない文字だけで確定したら、元の名前のまま。 */
  for (const blank of ["", "   ", "​", "⁠‍­"]) {
    // oxlint-disable-next-line no-await-in-loop
    await nameButton(page, "Bass").dblclick();
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press("Backspace");
    // oxlint-disable-next-line no-await-in-loop
    await expect(input(page)).toHaveValue("");
    // oxlint-disable-next-line no-await-in-loop
    if (blank) await page.keyboard.insertText(blank);
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press("Enter");
    // oxlint-disable-next-line no-await-in-loop
    await expect(input(page)).toHaveCount(0);
    // oxlint-disable-next-line no-await-in-loop
    await expect(nameButton(page, "Bass")).toHaveCount(1);
  }
  await expect(page.getByTestId("log")).toContainText("トラック名を「escA」から「Bass」に変えました");

  /* 前後の空白は落とす。上限は 40 文字で、書記素で数える。 */
  await nameButton(page, "Bass").dblclick();
  await page.keyboard.insertText("  Lead  Vo  ");
  await page.keyboard.press("Enter");
  await expect(page.locator(".head-name")).toHaveText("Lead Vo");
  await expect(page.getByTestId("log")).not.toContainText("切りました");
  /* 打っている間は切らず、確定のときに切ってログで伝える。 */
  await nameButton(page, "Lead Vo").dblclick();
  await page.keyboard.insertText("🥁".repeat(50));
  await expect(input(page)).toHaveValue("🥁".repeat(50));
  await page.keyboard.press("Enter");
  await expect(page.locator(".head-name")).toHaveText("🥁".repeat(40));
  await expect(page.getByTestId("log")).toContainText("（40 文字を超えた分は切りました）");
});

/* 40 文字より長い名前（長いファイル名）を少しだけ直す。入力中に後ろが消えたりキャレットが
   飛んだりせず、打ち直さずに確定すれば名前は変わらない。 */
test("上限より長い既存の名前を直しても、入力中は切れない", async ({ page }) => {
  const long = "audio_final_v3_(2)_mixdown_master_take_07_really_final_copy";
  expect(long.length).toBeGreaterThan(40);
  await load(page, [makeTone(`${long}.wav`, 440, 1)]);

  /* 開いて何も変えずに確定 → そのまま。 */
  await nameButton(page, long).dblclick();
  await expect(input(page)).toHaveValue(long);
  await page.keyboard.press("Enter");
  await expect(page.locator(".head-name")).toHaveText(long);
  await expect(page.getByTestId("log")).not.toContainText("トラック名を");

  /* 頭に 1 文字足す → 後ろは残り、キャレットは打った場所のまま。 */
  await nameButton(page, long).dblclick();
  await page.keyboard.press("Home");
  await page.keyboard.type("X");
  await expect(input(page)).toHaveValue(`X${long}`);
  expect(await input(page).evaluate((el: HTMLInputElement) => el.selectionStart)).toBe(1);
  /* 確定で上限に切り、切ったことをログに出す。 */
  await page.keyboard.press("Enter");
  await expect(page.locator(".head-name")).toHaveText(`X${long}`.slice(0, 40));
  await expect(page.getByTestId("log")).toContainText("（40 文字を超えた分は切りました）");
});

/* 入力欄はヘッダ（data-track-id）の中にあるが、右クリックはトラックのメニューではなく
   ブラウザのメニュー（貼り付け / コピー）に任せる。 */
test("改名の入力欄の右クリックではトラックのメニューが出ず、下書きとフォーカスが残る", async ({ page }) => {
  await load(page, [makeTone("pasteA.wav", 440, 1)]);
  await nameButton(page, "pasteA").dblclick();
  await page.keyboard.type("draft");
  await page.evaluate(() => {
    addEventListener("contextmenu", (e) => ((window as unknown as { ctxPrevented: boolean }).ctxPrevented = e.defaultPrevented), {
      once: true,
    });
  });
  await input(page).click({ button: "right" });
  expect(await page.evaluate(() => (window as unknown as { ctxPrevented: boolean }).ctxPrevented)).toBe(false);
  await expect(page.getByTestId("ctxmenu")).toHaveCount(0);
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue("draft");
  /* 続けて打って確定できる（Escape でメニューと下書きが一緒に消える、も起きない）。 */
  await page.keyboard.press("End");
  await page.keyboard.type("2");
  await page.keyboard.press("Enter");
  await expect(page.locator(".head-name")).toHaveText("draft2");
  /* 入力欄でなければ、名前の右クリックは今まで通りトラックのメニュー。 */
  await nameButton(page, "draft2").click({ button: "right" });
  await expect(page.getByTestId("ctxmenu")).toBeVisible();
});

test("名前の上の Escape で選択が外れ、修飾キーつきの Enter は何もしない", async ({ page }) => {
  await load(page, [makeTone("escSelA.wav", 440, 1), makeTone("escSelB.wav", 330, 1)]);
  const a = nameButton(page, "escSelA");
  await a.focus();
  await expect(a).toHaveAttribute("aria-description", /Escape で選択を外す/);

  /* 選んでいないトラック: 修飾キーつきの Enter では選ばれず、Escape も何もしない。 */
  for (const key of ["Shift+Enter", "Control+Enter", "Alt+Enter", "Escape"]) {
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press(key);
    // oxlint-disable-next-line no-await-in-loop
    await expect(a).toHaveAttribute("aria-pressed", "false");
  }
  await page.keyboard.press("Enter");
  await expect(a).toHaveAttribute("aria-pressed", "true");

  /* 選択中: 修飾キーつきの Enter では外れず、入力欄も開かない。 */
  for (const key of ["Shift+Enter", "Control+Enter", "Alt+Enter"]) {
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press(key);
    // oxlint-disable-next-line no-await-in-loop
    await expect(a).toHaveAttribute("aria-pressed", "true");
    // oxlint-disable-next-line no-await-in-loop
    await expect(input(page)).toHaveCount(0);
  }

  /* 改名中の Escape は取り消すだけで、選択は残る。もう一度の Escape で選択が外れる。 */
  await page.keyboard.press("Enter");
  await page.keyboard.type("捨てる");
  await page.keyboard.press("Escape");
  await expect(input(page)).toHaveCount(0);
  await expect(a).toBeFocused();
  await expect(a).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(a).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".head.selected")).toHaveCount(0);
  await expect(a).toBeFocused();

  /* 改名を取り消す Escape を押しっぱなしにしても、リピートで選択は外れない。 */
  await page.keyboard.press("Enter");
  await expect(a).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Enter");
  await expect(input(page)).toBeFocused();
  await page.keyboard.type("捨てる");
  await page.keyboard.down("Escape");
  await expect(input(page)).toHaveCount(0);
  await expect(a).toBeFocused();
  /* 戻ってきたボタンにリピートの keydown を届ける（keyboard.down は 2 回目から repeat: true）。 */
  await page.keyboard.down("Escape");
  await page.keyboard.down("Escape");
  await page.keyboard.up("Escape");
  await expect(a).toHaveAttribute("aria-pressed", "true");
  await expect(a).toHaveText("escSelA");
  /* 放してから押し直せば外れる。 */
  await page.keyboard.press("Escape");
  await expect(a).toHaveAttribute("aria-pressed", "false");

  /* 右クリックメニューを閉じる Escape では選択は外れない。次の Escape で外れる。 */
  await a.click({ button: "right" });
  await expect(page.getByTestId("ctxmenu")).toBeVisible();
  await expect(a).toHaveAttribute("aria-pressed", "true");
  /* フォーカスが名前のボタンにあっても（右クリックでは移らないブラウザもあるので明示する）。 */
  await a.focus();
  await expect(page.getByTestId("ctxmenu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("ctxmenu")).toHaveCount(0);
  await expect(a).toHaveAttribute("aria-pressed", "true");
  await a.focus();
  await page.keyboard.press("Escape");
  await expect(a).toHaveAttribute("aria-pressed", "false");

  /* 別のトラックを選んでいるとき、選んでいないトラックの名前の上の Escape は何もしない。 */
  await nameButton(page, "escSelB").click();
  await a.focus();
  await page.keyboard.press("Escape");
  await expect(nameButton(page, "escSelB")).toHaveAttribute("aria-pressed", "true");
});

test("改名中は Space / Delete / T / K / , . / Ctrl+D / Ctrl+Z が文字入力のままで、再生も削除も起きない", async ({
  page,
}) => {
  await load(page, [makeTone("keysA.wav", 440, 4), makeTone("keysB.wav", 330, 4)]);
  const heads = page.getByTestId("track-head");
  const play = page.getByRole("button", { name: "再生", exact: true });
  const metro = page.getByTestId("metronome");
  const metroBefore = await metro.getAttribute("aria-pressed");
  const revBefore = await page.evaluate(() => window.prismRiver.inspect().revision);

  await page.getByRole("button", { name: "keysA", exact: true }).dblclick();
  await expect(input(page)).toBeFocused();
  /* 選択中のトラックの上で打つ: Delete / Backspace は文字を消すだけ、Space は空白。 */
  await page.keyboard.type("a b");
  await expect(input(page)).toHaveValue("a b");
  await expect(play).toBeVisible();
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Home");
  await page.keyboard.press("Delete");
  await expect(input(page)).toHaveValue(" ");
  await expect(heads).toHaveCount(2);
  /* T（タップテンポ）・K（メトロノーム）・, .（テイク送り）は文字になる。 */
  await page.keyboard.type("tk,.TK tttt");
  await expect(input(page)).toHaveValue("tk,.TK tttt ");
  await expect(metro).toHaveAttribute("aria-pressed", metroBefore ?? "false");
  await expect(page.locator("[data-tapping]")).toHaveCount(0);
  /* Ctrl+D は複製しない。Ctrl+Z は入力欄の取り消しで、トラックには触らない。 */
  await page.keyboard.press("Control+KeyD");
  await page.keyboard.press("Control+KeyZ");
  await expect(heads).toHaveCount(2);
  await expect(play).toBeVisible();
  await expect(page.getByTestId("log")).not.toContainText(/削除|コピー/);
  expect(await page.evaluate(() => window.prismRiver.inspect().revision)).toBe(revBefore);

  /* 確定して入力欄を出たら、ショートカットは元通り効く（Space で再生、Delete で選択中を削除）。 */
  await page.keyboard.press("Control+KeyA");
  await page.keyboard.type("Keys");
  await page.keyboard.press("Enter");
  await expect(nameButton(page, "Keys")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  await page.keyboard.press("Space");
  await expect(play).toBeVisible();
  await page.keyboard.press("Delete");
  await expect(heads).toHaveCount(1);
  await expect(heads.first()).toContainText("keysB");
  await expect(page.getByTestId("log")).toContainText("Keys を削除しました");
});

test("右クリックメニューの「名前を変更」で改名でき、ヘッダ列を畳んでいても入力欄が出る", async ({ page }) => {
  await load(page, [makeTone("ctxA.wav", 440, 1), makeTone("ctxB.wav", 330, 1)]);

  /* ヘッダの右クリックから。 */
  await page.getByTestId("track-head").nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "名前を変更" }).click();
  await expect(page.getByTestId("ctxmenu")).toHaveCount(0);
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue("ctxB");
  await page.keyboard.type("Chorus");
  await page.keyboard.press("Enter");
  await expect(page.locator(".head-name")).toHaveText(["ctxA", "Chorus"]);

  /* 畳んだ状態でクリップの右クリックから。入力欄はヘッダにあるので、列が開く。 */
  await page.getByTestId("rack-fold").click();
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await page.getByTestId("clip").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "名前を変更" }).click();
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue("ctxA");
  await page.keyboard.type("Verse");
  await page.keyboard.press("Enter");
  await expect(page.locator(".head-name")).toHaveText(["Verse", "Chorus"]);
});

test("名前はリロード後も .prism の往復でも残り、音声の元ファイル名は変わらない", async ({ page }) => {
  await load(page, [makeTone("keepA.wav", 440, 1)]);
  await renameByDoubleClick(page, "keepA", "ボーカル 本番");

  /* 改名だけでも自動保存される（#80）。元ファイル名はそのまま。 */
  await expect.poll(async () => (await savedProject(page))?.tracks[0]?.name).toBe("ボーカル 本番");
  expect((await savedProject(page))?.tracks[0]?.srcName).toBe("keepA.wav");
  await page.reload();
  await expect(page.getByTestId("log")).toContainText("前回の続きから開きました");
  await expect(page.locator(".head-name")).toHaveText("ボーカル 本番");
  await expect(page.getByRole("button", { name: "ボーカル 本番 をソロ", exact: true })).toHaveCount(1);

  /* .prism に書き出す。中の音声は連番 + 元ファイルの拡張子で入り、改名に引きずられない。
     project.json には新しい名前と、元ファイル名がそのまま載る。 */
  const prism = await exportPrism(page, "trackname.prism");
  const entries = readZip(new Uint8Array(readFileSync(prism)));
  expect(new Set(entries.map((e) => e.name))).toEqual(new Set(["audio/0.wav", "project.json"]));
  const meta = JSON.parse(new TextDecoder().decode(entries.find((e) => e.name === "project.json")!.data));
  expect(meta.tracks).toHaveLength(1);
  /* 元ファイル名はソース（#255）が持つ。 */
  expect(meta.tracks[0]).toMatchObject({ name: "ボーカル 本番", sources: [{ srcName: "keepA.wav" }] });

  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(page.getByTestId("log")).toContainText("trackname.prism を開きました", { timeout: 10_000 });
  await expect(page.locator(".head-name")).toHaveText("ボーカル 本番");
  expect(await page.evaluate(() => window.prismRiver.inspect().tracks.map((t) => t.name))).toEqual(["ボーカル 本番"]);
});

/* 改名の入力欄を開いたまま、プロジェクトが置き換わった（.prism をピッカーから読み込む。
   フォーカスは入力欄に残る）。下書きは捨て、読み込んだ名前を後の blur で上書きしない。 */
test("改名の入力欄を開いたままプロジェクトを読み込むと、下書きは捨てて読み込んだ名前になる", async ({ page }) => {
  await load(page, [makeTone("swapA.wav", 440, 1)]);
  await renameByDoubleClick(page, "swapA", "保存した名前");
  const prism = await exportPrism(page, "trackswap.prism");

  await nameButton(page, "保存した名前").dblclick();
  await page.keyboard.type("下書き");
  await expect(input(page)).toBeFocused();
  page.once("dialog", (d) => void d.accept());
  await page.setInputFiles("[data-testid=picker]", prism);
  await expect(page.getByTestId("log")).toContainText("trackswap.prism を開きました", { timeout: 10_000 });
  await expect(input(page)).toHaveCount(0);
  await page.locator(".rack-top").click();
  await expect(page.locator(".head-name")).toHaveText("保存した名前");
  await expect(page.getByTestId("log")).not.toContainText("下書き");
  expect(await page.evaluate(() => window.prismRiver.inspect().tracks.map((t) => t.name))).toEqual(["保存した名前"]);
});

test("改名したトラックを複製すると「新しい名前 のコピー」になり、追加の連番ともぶつからない", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await page.getByRole("button", { name: "ドラムを閉じる" }).click();
  await expect(page.locator(".head-name")).toHaveText("ドラム 1");

  /* 連番の名前へ改名 → 次に足すドラムはその次の番号。 */
  await renameByDoubleClick(page, "ドラム 1", "ドラム 5");
  await page.keyboard.press("Control+KeyD");
  await expect(page.locator(".head-name")).toHaveText(["ドラム 5", "ドラム 5 のコピー"]);
  await menu(page, "追加", "ドラムを追加");
  await page.getByRole("button", { name: "ドラムを閉じる" }).click();
  await expect(page.locator(".head-name")).toHaveText(["ドラム 5", "ドラム 5 のコピー", "ドラム 6"]);
  const names = await page.locator(".head-name").allTextContents();
  expect(new Set(names).size).toBe(names.length);
});

/* 入力欄は名前と同じ場所・同じ高さに出る。ヘッダの高さ（LANE_H＝110px）もレーンとの
   並びも、改名中に動かない（#161）。 */
test("改名中もヘッダの高さと並びは変わらない", async ({ page }) => {
  await load(page, [makeTone("layoutA.wav", 440, 1), makeTone("layoutB.wav", 330, 1)]);
  const measure = () =>
    page.getByTestId("track-head").evaluateAll((heads) =>
      heads.map((h) => {
        const r = h.getBoundingClientRect();
        const n = h.querySelector<HTMLElement>(".head-name")!.getBoundingClientRect();
        const x = h.querySelector<HTMLElement>("[title=削除]")!.getBoundingClientRect();
        return { top: r.top, height: r.height, nameTop: n.top, nameHeight: n.height, nameLeft: n.left, xLeft: x.left };
      }),
    );
  const before = await measure();
  await page.getByRole("button", { name: "layoutA", exact: true }).dblclick();
  await expect(input(page)).toBeFocused();
  expect(await measure()).toEqual(before);
  expect(before[0].height).toBe(110);
});

/* #251: 改名も Undo / Redo の履歴に載る（バスの改名と同じ）。戻すときは整え直さないので、
   上限より長い元の名前（長いファイル名）も切れずに戻る。 */
test("改名を Ctrl+Z で戻し、Shift+Ctrl+Z でやり直せる。長い元の名前も切れずに戻る", async ({ page }) => {
  const long = `Long Original ${"n".repeat(50)}`;
  await load(page, [makeTone(`${long}.wav`, 440, 1)]);
  const heads = page.getByTestId("track-head");
  await renameByDoubleClick(page, long, "Bass");
  await expectLabels(heads.nth(0), "Bass");

  /* 確定のあとフォーカスは名前のボタン（入力欄ではない）なので、Ctrl+Z は履歴に効く。 */
  await page.keyboard.press("Control+z");
  await expectLabels(heads.nth(0), long);
  await expect(page.getByTestId("log")).toContainText(`元に戻しました: トラック名（${long}）`);
  await expect.poll(async () => (await savedProject(page))?.tracks[0].name).toBe(long);
  await page.keyboard.press("Control+Shift+z");
  await expectLabels(heads.nth(0), "Bass");
  await expect.poll(async () => (await savedProject(page))?.tracks[0].name).toBe("Bass");
});
