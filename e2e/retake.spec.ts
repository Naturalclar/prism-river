import { readFileSync } from "node:fs";
import { expect, load, makeTone, menu, savedProject, test, type Page } from "./helpers";
import { putCopy } from "./fixture";
import { unpackProject } from "../src/lib/projectfile";

/**
 * 録り直し（#164）。録音トラックを選んで ● を押すと、新しいトラックを作らず
 * 同じトラックに新しいテイクとして録る（Logic Pro と同じ）。録った直後は
 * そのトラックが選ばれているので、● を押し直すだけで録り直しになる。
 */

const mic = (page: Page) => page.getByRole("button", { name: "マイクから録音", exact: true });
const stop = (page: Page) => page.getByRole("button", { name: "録音を停止", exact: true });

/** ● → 少し録る → ●。実時間でしか録れないので、内容が入るぶんだけ待つ。 */
async function record(page: Page, ms = 700) {
  await mic(page).click();
  await expect(page.getByTestId("rec-clip")).toBeVisible();
  await page.waitForTimeout(ms);
  await stop(page).click();
  await expect(page.getByTestId("rec-clip")).toHaveCount(0, { timeout: 10_000 });
}

/** 自動保存に載ったテイクの枠（使っているテイクは null、他は元ファイル名）。 */
const savedTakes = async (page: Page, track = 0) =>
  (await savedProject(page))?.tracks[track]?.takes?.map((k) => k?.srcName ?? null) ?? null;

test("録音 → 停止 → 録音 → 停止 で、トラックは1本のままテイクが2つになる", async ({ page }) => {
  await record(page);
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await expect(page.getByTestId("log")).toContainText("録音 1 —");
  /* 録ったトラックが選ばれ、● が「録り直し」になったことが押す前に分かる。 */
  await expect(page.getByTestId("track-head")).toHaveClass(/selected/);
  await expect(page.getByTestId("rec")).toHaveAttribute("title", /録音 1 に録り直す/);

  await mic(page).click();
  await expect(page.getByTestId("log")).toContainText("録音 1 に録り直し中");
  /* 仮クリップは新しいレーンではなく、録音先のレーンに出る。 */
  await expect(page.getByTestId("lane").getByTestId("rec-clip")).toBeVisible();
  await expect(page.getByTestId("rec-lane")).toHaveCount(0);
  await expect(page.getByTestId("lane")).toHaveClass(/retaking/);
  await page.waitForTimeout(700);
  await stop(page).click();

  await expect(page.getByTestId("log")).toContainText("録音 1 — テイク 2", { timeout: 10_000 });
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await expect(page.getByTestId("clip")).toHaveCount(1);
  await expect(page.getByTestId("rec-clip")).toHaveCount(0);
  await expect(page.getByTestId("lane")).not.toHaveClass(/retaking/);
  await expect(page.getByTestId("probe-trk")).toHaveText("1");

  /* 新しいテイクが使われ、前のテイクは消さずに残る。 */
  await expect.poll(() => savedTakes(page)).toEqual(["録音 1.webm", null]);
  expect((await savedProject(page))?.tracks[0].srcName).toBe("録音 2.webm");
});

test("録り直したテイクは、リロードしても2つとも残る", async ({ page }) => {
  await record(page);
  await record(page);
  await expect(page.getByTestId("log")).toContainText("録音 1 — テイク 2");
  await expect.poll(() => savedTakes(page)).toEqual(["録音 1.webm", null]);

  await page.reload();
  await expect(page.getByTestId("log")).toContainText("前回の続きから開きました", { timeout: 15_000 });
  await expect(page.getByTestId("track-head")).toHaveCount(1);

  /* 復元したプロジェクトに、2テイクぶんの音声が入っている。 */
  const download = page.waitForEvent("download");
  await menu(page, "プロジェクト", "ファイルに書き出す（.prism）");
  const tmp = await (await download).path();
  if (!tmp) throw new Error("download path unavailable");
  const r = unpackProject(new Uint8Array(readFileSync(putCopy("retake-reloaded.prism", tmp))));
  if ("error" in r) throw new Error(r.error);
  expect(r.blobs).toHaveLength(2);
  expect(r.blobs.every((b) => b.size > 0)).toBe(true);

  /* 復元した録音トラックも、選べば録り直しの対象になる（保存に目印は要らない）。 */
  await page.getByTestId("track-head").click({ position: { x: 4, y: 4 } });
  await expect(page.getByTestId("rec")).toHaveAttribute("title", /録音 1 に録り直す/);
});

test("選択を外して録音すると、新しいトラックが増える", async ({ page }) => {
  await record(page);
  await expect(page.getByTestId("track-head")).toHaveClass(/selected/);
  /* レーンの空いている所をクリックして選択を外す。 */
  const reel = await page.getByTestId("reel").boundingBox();
  if (!reel) throw new Error("reel not found");
  await page.mouse.click(reel.x + reel.width - 20, reel.y + reel.height - 20);
  await expect(page.getByTestId("track-head")).not.toHaveClass(/selected/);
  await expect(page.getByTestId("rec")).toHaveAttribute("title", /^マイクから録音/);

  await mic(page).click();
  await expect(page.getByTestId("rec-lane")).toBeVisible();
  await page.waitForTimeout(700);
  await stop(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  await expect(page.getByTestId("track-head").nth(1)).toContainText("録音 2");
  await expect.poll(async () => (await savedProject(page))?.tracks.length).toBe(2);
  expect(await savedTakes(page, 0)).toBeNull();
  expect(await savedTakes(page, 1)).toBeNull();
});

/* 読み込んだ伴奏を選んだまま ● を押しても、その伴奏は録り直しの対象にならない。 */
test("読み込んだ音声トラックを選んで録音しても、そのトラックは変わらず新しいトラックが増える", async ({ page }) => {
  await load(page, [makeTone("backing.wav", 440, 3)]);
  await page.getByTestId("track-head").click({ position: { x: 4, y: 4 } });
  await expect(page.getByTestId("track-head")).toHaveClass(/selected/);
  await expect(page.getByTestId("rec")).toHaveAttribute("title", /^マイクから録音/);

  await mic(page).click();
  await expect(page.getByTestId("rec-lane")).toBeVisible();
  await expect(page.getByTestId("lane")).not.toHaveClass(/retaking/);
  await page.waitForTimeout(700);
  await stop(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  await expect(page.getByTestId("track-head").first()).toContainText("backing");
  await expect.poll(async () => (await savedProject(page))?.tracks.length).toBe(2);
  const saved = await savedProject(page);
  expect(saved?.tracks[0].srcName).toBe("backing.wav");
  expect(saved?.tracks[0].takes).toBeUndefined();
});

/* 録り直す間、置き換えるつもりの前のテイクは鳴らさない。他のトラックは鳴る。 */
test("録り直し中は、録音先の前のテイクだけが鳴らない", async ({ page }) => {
  await load(page, [makeTone("backing.wav", 440, 30)]);
  await record(page);
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await page.getByRole("button", { name: "停止", exact: true }).click();

  /* 張られた音源の数を数える。2本あるうち、鳴り出すのは伴奏の1本だけ。 */
  await page.evaluate(() => {
    const start = AudioBufferSourceNode.prototype.start;
    document.documentElement.dataset.sourceStarts = "0";
    AudioBufferSourceNode.prototype.start = function (...args) {
      const el = document.documentElement;
      el.dataset.sourceStarts = String(Number(el.dataset.sourceStarts) + 1);
      return start.apply(this, args);
    };
  });
  await mic(page).click();
  await expect(page.getByTestId("log")).toContainText("録音 1 に録り直し中");
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-source-starts", "1");
  await page.waitForTimeout(500);
  await stop(page).click();
  await expect(page.getByTestId("log")).toContainText("録音 1 — テイク 2", { timeout: 10_000 });

  /* 録り終えたら、ふつうの再生では2本とも鳴る。 */
  await page.evaluate(() => { document.documentElement.dataset.sourceStarts = "0"; });
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-source-starts", "2");
});

for (const kind of ["decode", "empty"] as const) {
  test(`録り直しが${kind === "decode" ? "デコードできなかった" : "空だった"}とき、前のテイクがそのまま残る`, async ({ page }) => {
    await record(page);
    await expect(page.getByTestId("track-head")).toHaveCount(1);
    const width = () => page.getByTestId("clip").evaluate((el) => el.getBoundingClientRect().width);
    const before = await width();
    await expect.poll(async () => (await savedProject(page))?.tracks.length).toBe(1);

    if (kind === "decode") {
      await page.evaluate(() => {
        const decode = AudioContext.prototype.decodeAudioData;
        AudioContext.prototype.decodeAudioData = async function () {
          AudioContext.prototype.decodeAudioData = decode;
          throw new Error("bad retake");
        };
      });
    } else {
      /* 録音チャンクを全部空にする（マイクが何も返さなかったときの形）。 */
      await page.evaluate(() => {
        const add = MediaRecorder.prototype.addEventListener;
        MediaRecorder.prototype.addEventListener = function (type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) {
          if (type === "dataavailable") return;
          return add.call(this, type, fn, opts);
        };
      });
    }
    await mic(page).click();
    await expect(page.getByTestId("log")).toContainText("録音 1 に録り直し中");
    await page.waitForTimeout(500);
    await stop(page).click();
    await expect(page.getByTestId("log")).toContainText(
      kind === "decode" ? "デコードできませんでした" : "録音データが空でした",
      { timeout: 10_000 },
    );

    await expect(page.getByTestId("rec-clip")).toHaveCount(0);
    await expect(page.getByTestId("track-head")).toHaveCount(1);
    await expect(page.getByTestId("clip")).toHaveCount(1);
    await expect(page.getByTestId("lane")).not.toHaveClass(/retaking/);
    expect(await width()).toBe(before);
    /* 前のテイクは鳴る状態のまま。 */
    await page.getByRole("button", { name: "停止", exact: true }).click();
    await page.getByRole("button", { name: "再生", exact: true }).click();
    await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
    await page.waitForTimeout(1500);
    expect(await savedTakes(page)).toBeNull();
    expect((await savedProject(page))?.tracks[0].srcName).toBe("録音 1.webm");
  });
}

/* #130 と同じ保護: 前のプロジェクトで録った音が、新しいプロジェクトに入らない。 */
test("録り直しのデコード中にプロジェクトを切り替えても、テイクもトラックも足されない", async ({ page }) => {
  await record(page);
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await mic(page).click();
  await expect(page.getByTestId("log")).toContainText("録音 1 に録り直し中");
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const decode = AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData = async function (bytes) {
      AudioContext.prototype.decodeAudioData = decode;
      const buffer = await decode.call(this, bytes);
      document.documentElement.dataset.retake = "held";
      await new Promise<void>((resolve) => window.addEventListener("finish-retake", () => resolve(), { once: true }));
      return buffer;
    };
  });
  await stop(page).click();
  await expect(page.locator("html")).toHaveAttribute("data-retake", "held");
  page.once("dialog", (dialog) => dialog.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(page.getByTestId("log")).toContainText("新規プロジェクトを始めました");
  await page.evaluate(() => window.dispatchEvent(new Event("finish-retake")));
  await page.waitForTimeout(1600);
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await expect(page.getByTestId("rec-clip")).toHaveCount(0);
  expect(await savedProject(page)).toBeNull();
});

/* #188: テイクの削除は「元に戻す」で戻せる。消してから戻すまでの間に、録音の
   着地（裏の処理）でテイクが足されていても、足されたテイクは消さずに残す。 */
test("テイクを消したあとに録音が着地しても、「元に戻す」は着地したテイクを残したまま戻す", async ({ page }) => {
  await record(page);
  await record(page);
  await expect(page.getByTestId("log")).toContainText("録音 1 — テイク 2");
  await expect.poll(() => savedTakes(page)).toEqual(["録音 1.webm", null]);

  /* 3つ目を録り、デコードを止めておく。 */
  await mic(page).click();
  await expect(page.getByTestId("log")).toContainText("録音 1 に録り直し中");
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const decode = AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData = async function (bytes) {
      AudioContext.prototype.decodeAudioData = decode;
      const buffer = await decode.call(this, bytes);
      document.documentElement.dataset.retake = "held";
      await new Promise<void>((resolve) => window.addEventListener("finish-retake", () => resolve(), { once: true }));
      return buffer;
    };
  });
  await stop(page).click();
  await expect(page.locator("html")).toHaveAttribute("data-retake", "held");

  /* デコードを待つ間に、1つ目のテイクを消す。 */
  await page.getByTestId("take-badge").click();
  await page.getByTestId("take-del-1").click();
  await expect(page.getByTestId("take-badge")).toHaveCount(0);
  const undoButton = page.getByRole("button", { name: "録音 1 のテイク 1 の削除を元に戻す" });
  await expect(undoButton).toBeVisible();

  /* 録音が着地する。裏の処理なので、取り消しは終わらない。 */
  await page.evaluate(() => window.dispatchEvent(new Event("finish-retake")));
  await expect(page.getByTestId("take-badge")).toHaveText(/テイク 2 \/ 2/, { timeout: 10_000 });
  await expect(undoButton).toBeVisible();

  await undoButton.click();
  /* 消したテイクは元の1番へ。着地したテイクは最後に残り、使われたまま。 */
  await expect(page.getByTestId("take-badge")).toHaveText(/テイク 3 \/ 3/);
  await expect.poll(() => savedTakes(page)).toEqual(["録音 1.webm", "録音 2.webm", null]);
  expect((await savedProject(page))?.tracks[0].srcName).toBe("録音 3.webm");
});
