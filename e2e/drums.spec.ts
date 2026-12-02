import { readFileSync } from "node:fs";
import { expect, failRenders, menu, savedProject, setRange, setTempo, setTimeSig, stallRenders, test, wavWindowPeak } from "./helpers";

/**
 * アプリ内で作るドラムループ（#54）。読み込むファイルが1つも無くても
 * トラックが立つのがこの機能の要点なので、どのテストも手ぶらで始める。
 */

/** 格子を空にしてから、指定の位置だけ置く。 */
async function onlyKickAt(page: import("@playwright/test").Page, step: number) {
  await page.getByTestId("drum-preset-empty").click();
  await page.getByTestId(`drum-kick-${step}`).click();
  await expect(page.getByTestId(`drum-kick-${step}`)).toHaveAttribute("aria-pressed", "true");
}

test("ドラムを追加するとトラックが1本増え、格子が開く", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");

  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await expect(page.getByTestId("drumpanel")).toBeVisible();
  /* 既定は四つ打ち＝キックが 0/4/8/12。空の格子から始めさせない。 */
  for (const i of [0, 4, 8, 12]) {
    /* 4つの assert を並べるだけなので、順に待って構わない。 */
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.getByTestId(`drum-kick-${i}`)).toHaveAttribute("aria-pressed", "true");
  }
  /* 120BPM の2小節＝4.00 秒。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
});

test("置いたステップだけが鳴る（書き出した WAV で確認）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  /* 先頭にキック1発だけ。120BPM なので 1ステップ = 0.125s。 */
  await onlyKickAt(page, 0);

  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 15_000 });
  const file = await (await download).path();
  if (!file) throw new Error("download path unavailable");

  /* 頭で鳴り、置いていない区間は静か。キックの減衰は 0.3s なので 0.5s 以降を見る。 */
  const hit = wavWindowPeak(file, 0, 0.1);
  const gap = wavWindowPeak(file, 0.6, 1.4);
  expect(hit).toBeGreaterThan(3000);
  expect(gap).toBeLessThan(hit / 10);
});

test("ステップを動かすと書き出しの中身も変わる", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await onlyKickAt(page, 0);
  /* 頭を外して 8ステップ目（1拍め裏の裏＝1.0s）へ移す。 */
  await page.getByTestId("drum-kick-0").click();
  await page.getByTestId("drum-kick-8").click();

  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 15_000 });
  const file = await (await download).path();
  if (!file) throw new Error("download path unavailable");

  const head = wavWindowPeak(file, 0, 0.1);
  const moved = wavWindowPeak(file, 1.0, 1.1);
  expect(moved).toBeGreaterThan(3000);
  expect(head).toBeLessThan(moved / 10);
});

/** ミックスを WAV に書き出して、ファイルの場所を返す。 */
async function exportMix(page: import("@playwright/test").Page): Promise<string> {
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 20_000 });
  const file = await (await download).path();
  if (!file) throw new Error("download path unavailable");
  return file;
}

/* ── #214: ドラムは自分の BPM を持たず、プロジェクトのテンポで鳴る ────────── */

test("プロジェクトのテンポを変えるとクリップの長さが変わり、パネルにはそのテンポが出る（#214）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  /* パネルに BPM のスライダーは無く、プロジェクトのテンポを読むだけ。 */
  await expect(page.getByTestId("drum-bpm")).toHaveCount(0);
  await expect(page.getByTestId("drum-tempo")).toHaveText("120 BPM（プロジェクトのテンポ）");

  /* 60BPM にすると1小節が倍の 4 秒＝2小節で 8 秒。 */
  await setTempo(page, 60);
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00", { timeout: 10_000 });
  await expect(page.getByTestId("drum-tempo")).toHaveText("60 BPM（プロジェクトのテンポ）");
  await expect(page.getByTestId("log")).toContainText("60BPM / 2小節");
});

test("90BPM のプロジェクトに足したドラムは、キックが 90BPM の拍に立つ（#214）", async ({ page }) => {
  await setTempo(page, 90);
  await menu(page, "追加", "ドラムを追加");
  await expect(page.getByTestId("log")).toContainText("90BPM / 2小節");
  /* 2小節＝8拍 × (60/90)s＝5.33 秒。120BPM のまま作られていれば 4.00 秒。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:05.33");

  /* ハイハットを外して、拍の頭のキックだけにする（間の静かさを見るため）。 */
  await page.getByTestId("drum-preset-empty").click();
  for (const step of [0, 4, 8, 12]) {
    // oxlint-disable-next-line no-await-in-loop
    await page.getByTestId(`drum-kick-${step}`).click();
  }
  await expect(page.getByTestId("log")).toContainText("8発", { timeout: 10_000 });

  const file = await exportMix(page);
  const beat = 60 / 90;
  const hits = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => wavWindowPeak(file, i * beat, i * beat + 0.1));
  for (const hit of hits) expect(hit).toBeGreaterThan(3000);
  /* 拍と拍の間（キックの減衰 0.3s の後）は静か。120BPM の拍（0.5s・1.5s・2.5s…）で
     鳴っていれば、ここに音が立つ。 */
  for (let i = 0; i < 8; i++) {
    expect(wavWindowPeak(file, i * beat + 0.45, i * beat + 0.62)).toBeLessThan(hits[i] / 10);
  }
});

test("矢印キーで続けてテンポを変えても、最後のテンポの長さに落ち着く（#214）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  await page.getByTestId("bpm").focus();
  /* 押しっぱなしと同じく、レンダーを待たずに続けて送る。古いテンポの結果が
     後から載れば、長さが最後のテンポと合わなくなる。 */
  for (let i = 0; i < 20; i++) {
    // oxlint-disable-next-line no-await-in-loop
    await page.keyboard.press("ArrowDown");
  }
  await expect(page.getByTestId("bpm")).toHaveValue("100");
  /* 100BPM の 2小節＝8拍 × 0.6s＝4.80 秒。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.80", { timeout: 10_000 });
  await expect(page.getByTestId("log")).toContainText("100BPM / 2小節");
  /* 落ち着いたあとも変わらない（遅れて載る古いレンダーが無い）。 */
  await page.waitForTimeout(1500);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.80");

  /* キックは 100BPM の拍（0.6s おき）にある。 */
  await page.getByTestId("drum-preset-empty").click();
  await page.getByTestId("drum-kick-4").click();
  await expect(page.getByTestId("log")).toContainText("2発", { timeout: 10_000 });
  const file = await exportMix(page);
  const hit = wavWindowPeak(file, 0.6, 0.7);
  expect(hit).toBeGreaterThan(3000);
  expect(wavWindowPeak(file, 0.1, 0.55)).toBeLessThan(hit / 10);
});

test("ストレッチを掛けたドラムも、テンポを変えると掛かったまま作り直される（#214）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await page.getByTestId("drum-preset-empty").click();
  await page.getByTestId("drum-kick-8").click();
  await expect(page.getByTestId("log")).toContainText("2発", { timeout: 10_000 });

  /* 0.5 倍速＝長さが倍。4 秒 → 8 秒、キック（1.0s）は 2.0s へ。 */
  await page.getByRole("button", { name: "ドラム 1 の移調・テンポ" }).click();
  await page.getByTestId("stretch-tempo-0.5").click();
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00", { timeout: 20_000 });

  /* 120 → 60BPM。パターンが倍になり、そこへ同じストレッチが掛かる＝16 秒。 */
  await setTempo(page, 60);
  /* 全長は作り直しが載る前から載った後の長さで出る（#215）ので、載ったことはログで待つ。 */
  await expect(page.getByTestId("log")).toContainText("60BPM / 2小節", { timeout: 30_000 });
  await expect(page.locator(".clock i")).toHaveText("/ 00:16.00");
  await expect(page.getByTestId("log")).not.toContainText("失敗");
  await expect(page.getByTestId("stretch-tempo-0.5")).toHaveAttribute("aria-pressed", "true");

  /* キックは 60BPM の 3 拍目（2.0s）× ストレッチ 2 倍＝4.0s。 */
  const file = await exportMix(page);
  const hit = wavWindowPeak(file, 3.9, 4.3);
  expect(hit).toBeGreaterThan(2000);
  expect(wavWindowPeak(file, 1.0, 3.5)).toBeLessThan(hit / 5);

  /* ストレッチを外すと、今のテンポの素の長さ（8 秒）に戻る。 */
  await page.getByTestId("stretch-tempo-1").click();
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00", { timeout: 20_000 });
});

/* #251 で期待値を変えた: テンポの変更も履歴に載るので、削除を戻すにはその前に
   テンポの変更が戻る。「消している間にテンポが変わったまま戻す」は起きなくなり、
   戻ったドラムは消したときのテンポ・長さのまま。やり直すとテンポも変えた値に戻る。 */
test("消したドラムを、テンポを変えたあとで元に戻すと、テンポごと消す前に戻る（#214 / #251）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  await page.getByRole("button", { name: "ドラム 1 を削除", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await setTempo(page, 60);
  /* テンポの欄から出てから戻す（欄の中の Ctrl+Z はブラウザの取り消し）。 */
  await page.getByTestId("bpm").blur();
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("bpm")).toHaveValue("120");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  /* 戻したドラムは普段どおりテンポに付いてくる。 */
  await setTempo(page, 60);
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00", { timeout: 10_000 });
});

test("トリムしたドラムは、テンポを変えても同じ拍で切れたまま（#214）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  const before = await page.getByTestId("clip").boundingBox();
  if (!before) throw new Error("clip not found");
  /* 右端を 140px（既定ズームで 2 秒＝1小節）左へ → 前半の 1小節だけ残す。 */
  const y = before.y + before.height / 2;
  await page.mouse.move(before.x + before.width - 4, y);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width - 4 - 140, y, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");

  /* 60BPM では 1小節が 4 秒。トリムを捨てれば 8 秒、秒のまま残せば 2 秒になる。 */
  await setTempo(page, 60);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00", { timeout: 10_000 });
});

test("小節数のスライダーは残り、テンポと掛け合わさる（#214）", async ({ page }) => {
  await setTempo(page, 60);
  await menu(page, "追加", "ドラムを追加");
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00");
  await setRange(page, '[data-testid="drum-bars"]', 1);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00", { timeout: 10_000 });
});

test("保存してリロードするとパターンごと復元される", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await onlyKickAt(page, 5);

  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("保存しました", { timeout: 15_000 });

  await page.reload();
  /* リロードすると自動で戻る（#80）。 */
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });

  /* 格子を開き直すと、置いた1発だけが残っている（音の正本がパターンなので、
     復元は再レンダーで通っている）。 */
  await page.getByRole("button", { name: /のドラム$/ }).click();
  await expect(page.getByTestId("drum-kick-5")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("drum-kick-0")).toHaveAttribute("aria-pressed", "false");
});

test("ドラムが2本あるとき、選択を変えると格子もそのトラックに切り替わる（#76）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await menu(page, "追加", "ドラムを追加");
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  const heads = page.getByTestId("track-head");
  const title = page.getByTestId("drumpanel").locator(".fx-top b");

  /* 追加直後は新しい方（ドラム 2）が開いていて、選択もそこにある。 */
  await expect(title).toHaveText("ドラム 2");
  await expect(heads.nth(1)).toHaveClass(/selected/);
  /* ドラム 2 だけ 6ステップ目に1発。ドラム 1 は四つ打ちのまま。 */
  await onlyKickAt(page, 5);

  /* ラックでドラム 1 を選ぶと、格子はドラム 1 のもの（四つ打ち）になる。 */
  await heads.nth(0).locator(".head-name").click();
  await expect(title).toHaveText("ドラム 1");
  await expect(page.getByTestId("drum-kick-0")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("drum-kick-5")).toHaveAttribute("aria-pressed", "false");

  /* 戻すと、さっき置いた1発だけが残っている。 */
  await heads.nth(1).locator(".head-name").click();
  await expect(title).toHaveText("ドラム 2");
  await expect(page.getByTestId("drum-kick-5")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("drum-kick-0")).toHaveAttribute("aria-pressed", "false");

  /* 逆方向: D ボタンで開き直したトラックが選択になる。 */
  await heads.nth(0).getByRole("button", { name: /のドラム$/ }).click();
  await expect(title).toHaveText("ドラム 1");
  await expect(heads.nth(0)).toHaveClass(/selected/);
  await expect(heads.nth(1)).not.toHaveClass(/selected/);
});

test("個別TS後のドラムは最新の格子を使い、再編集と復元でも発音位置を保つ", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await page.getByTestId("drum-preset-empty").click();
  await expect(page.getByTestId("drum-kick-0")).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "ドラム 1 の移調・テンポ" }).click();
  await page.getByTestId("stretch-pitch").press("ArrowRight");
  await page.getByRole("button", { name: "このキーを適用" }).click();
  await expect(page.locator(".pitch-controls [role=status]")).toContainText("適用中 +1 半音");
  async function wav() {
    const wait = page.waitForEvent("download");
    await menu(page, "書き出し", "WAV で書き出す");
    const path = await (await wait).path();
    if (!path) throw new Error("missing WAV");
    return path;
  }
  expect(wavWindowPeak(await wav(), 0, 3.9)).toBe(0);
  await page.getByTestId("stretch-tempo-0.5").click();
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00");
  await page.getByTestId("drum-kick-8").click();
  await expect(page.getByTestId("drum-kick-8")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00");
  const edited = await wav();
  expect(wavWindowPeak(edited, 0, 1.5)).toBe(0);
  expect(wavWindowPeak(edited, 2, 2.3)).toBeGreaterThan(2000);
  expect(wavWindowPeak(edited, 6, 6.3)).toBeGreaterThan(2000);
  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("保存しました");
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  expect(readFileSync(await wav()).equals(readFileSync(edited))).toBe(true);
});

/* ── #214 レビュー指摘: レンダーを待っている間の操作 ─────────────────────── */

const clipWidths = (page: import("@playwright/test").Page) =>
  page.getByTestId("clip").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().width)));

test("テンポを変えた直後（作り直しの前）の保存も、新しいテンポの秒数で書かれる（#214）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect.poll(async () => (await savedProject(page))?.tracks[0]?.trimEnd, { timeout: 15_000 }).toBeCloseTo(4, 2);

  /* 作り直しを止めておく。画面のクリップは 4 秒ぶんの幅のまま、テンポだけ 90 になる。 */
  await stallRenders(page, 8000);
  await setTempo(page, 90);
  await expect
    .poll(async () => (await savedProject(page))?.bpm, { timeout: 15_000 })
    .toBe(90);
  /* まだ載っていない。全長だけは、載った後の長さで先に出る（#215。ループ区間を古い
     全長で切り詰めないため）。 */
  expect(await clipWidths(page)).toEqual([280]);
  await expect(page.locator(".clock i")).toHaveText("/ 00:05.33");
  /* 「90BPM なのに 4 秒で切る」保存になっていない。2小節＝5.33 秒。 */
  const saved = await savedProject(page);
  expect(saved?.tracks[0].trimStart).toBe(0);
  expect(saved?.tracks[0].trimEnd).toBeCloseTo(16 / 3, 3);

  /* 作り直しが載る前に閉じても、読み戻したクリップは全長ある。 */
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });
  await expect(page.getByTestId("bpm")).toHaveValue("90");
  await expect(page.locator(".clock i")).toHaveText("/ 00:05.33");
});

test("トリムとフェードも、作り直しの前の保存で新しいテンポの秒数になる（#214）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  const before = await page.getByTestId("clip").boundingBox();
  if (!before) throw new Error("clip not found");
  /* 右端を 140px（2 秒）左へ → 前半の 1小節だけ残す。 */
  const y = before.y + before.height / 2;
  await page.mouse.move(before.x + before.width - 4, y);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width - 4 - 140, y, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");

  /* 速くする側でも食い違う（秒のままだと、1小節で切ったはずが 2小節ぶん鳴る）。 */
  await stallRenders(page, 8000);
  await setTempo(page, 240);
  await expect.poll(async () => (await savedProject(page))?.bpm, { timeout: 15_000 }).toBe(240);
  /* まだ載っていない（幅は 2 秒ぶんのまま）。全長は載った後の長さで先に出る（#215）。 */
  expect(await clipWidths(page)).toEqual([140]);
  await expect(page.locator(".clock i")).toHaveText("/ 00:01.00");
  expect((await savedProject(page))?.tracks[0].trimEnd).toBeCloseTo(1, 3);

  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });
  /* 240BPM の 1小節＝1 秒で切れたまま。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:01.00");
});

test("ドラムの追加を待っている間にテンポを変えても、新しいテンポで出来上がる（#214）", async ({ page }) => {
  await stallRenders(page, 1500);
  await menu(page, "追加", "ドラムを追加");
  /* まだトラックは無い（120BPM でレンダー中）。ここでテンポを変える。 */
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await setTempo(page, 60);
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await stallRenders(page, 0);

  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00", { timeout: 10_000 });
  await expect(page.getByTestId("log")).toContainText("60BPM / 2小節");
});

test("作り直しを待っているドラムを複製しても、両方とも新しいテンポになる（#214）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect.poll(() => clipWidths(page)).toEqual([280]);

  await stallRenders(page, 1500);
  await setTempo(page, 60);
  /* 元はまだ 120BPM の音。その音を写した複製も、同じく作り直しが要る。
     追加した直後なので、ドラム 1 が選択されている。 */
  await page.keyboard.press("Control+d");
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await expect.poll(() => clipWidths(page)).toEqual([280, 280]);
  await stallRenders(page, 0);

  await expect.poll(() => clipWidths(page), { timeout: 15_000 }).toEqual([560, 560]);
  await page.waitForTimeout(800);
  expect(await clipWidths(page)).toEqual([560, 560]);
});

/* ── #238: 格子を押した直後（レンダーの前）に複製する ────────────────────── */

/** 元と複製を片方ずつ鳴らして書き出す。 */
async function exportEach(page: import("@playwright/test").Page, name: string) {
  const mute = (n: string) => page.getByRole("button", { name: `${n} をミュート`, exact: true });
  await mute(`${name} のコピー`).click();
  const src = await exportMix(page);
  await mute(`${name} のコピー`).click();
  await mute(name).click();
  const copy = await exportMix(page);
  await mute(name).click();
  return { src, copy };
}

test("格子を押してすぐ複製すると、複製にもその編集が入る（#238）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await page.getByTestId("drum-preset-empty").click();
  await expect(page.getByTestId("drum-kick-0")).toHaveAttribute("aria-pressed", "false");

  /* 6 ステップ目（0.625s）に 1 発。レンダーが終わる前に複製する。 */
  await stallRenders(page, 1500);
  await page.getByTestId("drum-kick-5").click();
  await page.keyboard.press("Control+d");
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await stallRenders(page, 0);

  /* 格子は複製側へ向いている。どちらのトラックでもそのマスが点く。 */
  const title = page.getByTestId("drumpanel").locator(".fx-top b");
  await expect(title).toHaveText("ドラム 1 のコピー");
  await expect(page.getByTestId("drum-kick-5")).toHaveAttribute("aria-pressed", "true", { timeout: 10_000 });
  await page.getByTestId("track-head").nth(0).locator(".head-name").click();
  await expect(title).toHaveText("ドラム 1");
  await expect(page.getByTestId("drum-kick-5")).toHaveAttribute("aria-pressed", "true", { timeout: 10_000 });

  /* 音も同じ: 同じ位置に打点があり、片方ずつ書き出した WAV がそのまま一致する。 */
  const { src, copy } = await exportEach(page, "ドラム 1");
  for (const file of [src, copy]) {
    const hit = wavWindowPeak(file, 0.625, 0.725);
    expect(hit).toBeGreaterThan(3000);
    expect(wavWindowPeak(file, 0, 0.6)).toBeLessThan(hit / 10);
  }
  expect(readFileSync(copy).equals(readFileSync(src))).toBe(true);
});

test("続けて押してから複製し、その後で元を編集すると、複製には複製の時点までが入る（#238）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await page.getByTestId("drum-preset-empty").click();
  await expect(page.getByTestId("drum-kick-0")).toHaveAttribute("aria-pressed", "false");

  await stallRenders(page, 1500);
  await page.getByTestId("drum-kick-2").click();
  await page.getByTestId("drum-kick-5").click();
  await page.keyboard.press("Control+d");
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  /* 元へ戻って、まだレンダー待ちのうちにもう 1 発足す。これは元だけに入る。 */
  const title = page.getByTestId("drumpanel").locator(".fx-top b");
  await page.getByTestId("track-head").nth(0).locator(".head-name").click();
  await expect(title).toHaveText("ドラム 1");
  await page.getByTestId("drum-kick-9").click();
  await stallRenders(page, 0);

  for (const i of [2, 5, 9]) {
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.getByTestId(`drum-kick-${i}`)).toHaveAttribute("aria-pressed", "true", { timeout: 10_000 });
  }
  await page.getByTestId("track-head").nth(1).locator(".head-name").click();
  await expect(title).toHaveText("ドラム 1 のコピー");
  for (const i of [2, 5]) {
    // oxlint-disable-next-line no-await-in-loop
    await expect(page.getByTestId(`drum-kick-${i}`)).toHaveAttribute("aria-pressed", "true", { timeout: 10_000 });
  }
  await expect(page.getByTestId("drum-kick-9")).toHaveAttribute("aria-pressed", "false");

  /* 9 ステップ目（1.125s）は元だけで鳴る。 */
  const { src, copy } = await exportEach(page, "ドラム 1");
  expect(wavWindowPeak(src, 1.125, 1.225)).toBeGreaterThan(3000);
  expect(wavWindowPeak(copy, 0.625, 0.725)).toBeGreaterThan(3000);
  expect(wavWindowPeak(copy, 1.0, 1.4)).toBeLessThan(wavWindowPeak(copy, 0.625, 0.725) / 10);
});

/** 開いている格子で、点いているマス（全ボイス）。 */
const cellsOn = (page: import("@playwright/test").Page) =>
  page.locator('[data-testid^="drum-"][aria-pressed="true"]').evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));

/** 120BPM の 16 分ごとに、頭で鳴っているか。 */
const onsets = (file: string, steps: number) =>
  Array.from({ length: steps }, (_, i) => wavWindowPeak(file, i * 0.125, i * 0.125 + 0.03) > 3000);

/** 元と複製の格子を、それぞれ選んで読む。 */
async function bothKicks(page: import("@playwright/test").Page) {
  const title = page.getByTestId("drumpanel").locator(".fx-top b");
  await page.getByTestId("track-head").nth(0).locator(".head-name").click();
  await expect(title).toHaveText("ドラム 1");
  const src = await cellsOn(page);
  await page.getByTestId("track-head").nth(1).locator(".head-name").click();
  await expect(title).toHaveText("ドラム 1 のコピー");
  return { src, copy: await cellsOn(page) };
}

/* プリセットは順番が来た時点の拍子で選ぶ（3/4 に「四つ打ち」は無い）。複製側で当て直すと
   元と違う格子になりうるので、どちらの順でも元に載った格子がそのまま複製に入ることを見る。 */
for (const order of ["拍子を変えてから複製しても", "複製してから拍子を変えても"] as const) {
  test(`プリセットを押した直後に${order}、元と複製は同じ格子と音になる（#238）`, async ({ page }) => {
    await menu(page, "追加", "ドラムを追加");
    await page.getByTestId("drum-preset-empty").click();
    await expect(page.getByTestId("drum-kick-0")).toHaveAttribute("aria-pressed", "false");

    await stallRenders(page, 1500);
    await page.getByTestId("drum-preset-four").click();
    if (order === "拍子を変えてから複製しても") {
      await setTimeSig(page, 3, 4);
      await page.keyboard.press("Control+d");
    } else {
      await page.keyboard.press("Control+d");
      await expect(page.getByTestId("track-head")).toHaveCount(2);
      await setTimeSig(page, 3, 4);
    }
    await expect(page.getByTestId("track-head")).toHaveCount(2);
    await stallRenders(page, 0);

    /* 元の結果は「4/4 の四つ打ちが載ってから 3/4 の格子へ組み直す」。複製も同じになる。 */
    const kicks = [0, 4, 8, 12, 16, 20, 24, 28].map((i) => `drum-kick-${i}`);
    await expect.poll(async () => (await bothKicks(page)).src.filter((id) => id?.startsWith("drum-kick-")), { timeout: 15_000 }).toEqual(kicks);
    await page.waitForTimeout(800);
    const { src, copy } = await bothKicks(page);
    expect(copy).toEqual(src);
    const widths = await clipWidths(page);
    expect(widths[1]).toBe(widths[0]);
    /* ハイハット等はノイズ（乱数）なので WAV はバイトでは揃わない。ステップごとに鳴って
       いるかどうかの並びで比べる。3/4 に組み直した 3 小節 = 36 ステップ。 */
    const wav = await exportEach(page, "ドラム 1");
    expect(onsets(wav.src, 36).filter(Boolean).length).toBeGreaterThanOrEqual(8);
    expect(onsets(wav.copy, 36)).toEqual(onsets(wav.src, 36));
  });
}

test("格子の編集が載った後で複製しても、複製にその編集が入る（#238）", async ({ page }) => {
  /* 既定の四つ打ちから 1 マス足す。空の格子から始めると、編集の前後どちらを写しても
     キックが無いところは同じなので、ここは既定の格子で見る。 */
  await menu(page, "追加", "ドラムを追加");
  await page.getByTestId("drum-kick-5").click();
  /* 格子は載った音の格子を出すので、点いた時点でレンダーは載っている。 */
  await expect(page.getByTestId("drum-kick-5")).toHaveAttribute("aria-pressed", "true");

  await page.keyboard.press("Control+d");
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await page.waitForTimeout(800);
  const { src, copy } = await bothKicks(page);
  expect(src).toContain("drum-kick-5");
  expect(copy).toEqual(src);
  /* 既定の格子はハイハット（ノイズ）を含むので、6 ステップ目のキックで見る。 */
  const wav = await exportEach(page, "ドラム 1");
  expect(wavWindowPeak(wav.copy, 0.625, 0.655)).toBeGreaterThan(3000);
  expect(wavWindowPeak(wav.src, 0.625, 0.655)).toBeGreaterThan(3000);
});

/* ── #271: 作り直しの失敗 ─────────────────────────────────────────────── */

test("作り直しが 1 回失敗しても、自動のやり直しで新しいテンポの音になる（#271）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect.poll(() => clipWidths(page)).toEqual([280]);
  await failRenders(page, 1);
  await setTempo(page, 60);
  /* やり直しが載れば、60BPM の 2 小節＝8 秒の音。印は出ない。 */
  await expect(page.getByTestId("log")).toContainText("60BPM / 2小節", { timeout: 10_000 });
  await expect.poll(() => clipWidths(page)).toEqual([560]);
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00");
  await expect(page.getByTestId("stale-retry")).toHaveCount(0);
});

test("2 回とも失敗したら、全長は実際の音の長さになり、ヘッダの「作り直す」で直る（#271）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect.poll(() => clipWidths(page)).toEqual([280]);
  await failRenders(page, 2);
  await setTempo(page, 60);
  const retry = page.getByTestId("stale-retry");
  await expect(retry).toBeVisible({ timeout: 10_000 });
  await expect(retry).toHaveAccessibleName("ドラム 1 を今のテンポ・拍子で作り直す");
  await expect(page.getByTestId("log")).toContainText("ドラム 1 を今のテンポ・拍子で作り直せませんでした");
  /* 鳴っているのは 120BPM の 2 小節（4 秒）の音。時計の全長も 8 秒を先読みせず、4 秒。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  expect(await clipWidths(page)).toEqual([280]);
  /* 保存も鳴っている音と同じ（4 秒で切る）。その音を作った時計を添える。 */
  await expect.poll(async () => (await savedProject(page))?.bpm, { timeout: 15_000 }).toBe(60);
  await expect.poll(async () => (await savedProject(page))?.tracks[0].patternClock).toEqual([{ step: 0, bpm: 120 }]);
  expect((await savedProject(page))?.tracks[0].trimEnd).toBeCloseTo(4, 3);

  await retry.click();
  await expect(page.getByTestId("log")).toContainText("60BPM / 2小節", { timeout: 10_000 });
  await expect(retry).toHaveCount(0);
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00");
  expect(await clipWidths(page)).toEqual([560]);
  await expect.poll(async () => (await savedProject(page))?.tracks[0].trimEnd, { timeout: 15_000 }).toBeCloseTo(8, 3);
  expect((await savedProject(page))?.tracks[0].patternClock).toBeUndefined();
});

test("作り直せていない印は、後の格子の編集やテンポを戻すことでも外れる（#271）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect.poll(() => clipWidths(page)).toEqual([280]);
  const retry = page.getByTestId("stale-retry");

  /* テンポを戻す: 鳴っている音が今のテンポのものに戻るので、作り直さずに印が消える。 */
  await failRenders(page, 2);
  await setTempo(page, 60);
  await expect(retry).toBeVisible({ timeout: 10_000 });
  await setTempo(page, 120);
  await expect(retry).toHaveCount(0);
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");

  /* 格子の編集: 今のテンポで作り直されて載れば、印が消える。 */
  await failRenders(page, 2);
  await setTempo(page, 60);
  await expect(retry).toBeVisible({ timeout: 10_000 });
  await onlyKickAt(page, 5);
  await expect(retry).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00");
  expect(await clipWidths(page)).toEqual([560]);
});

test("作り直せていないまま閉じても、読み込みで同じ音から始めて今のテンポに作り直す（#271）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await onlyKickAt(page, 5);
  await expect.poll(() => clipWidths(page)).toEqual([280]);
  await failRenders(page, 2);
  await setTempo(page, 60);
  await expect(page.getByTestId("stale-retry")).toBeVisible({ timeout: 10_000 });
  await expect.poll(async () => (await savedProject(page))?.tracks[0].patternClock, { timeout: 15_000 }).toEqual([{ step: 0, bpm: 120 }]);

  /* 読み込みでもう一度失敗させる: 1 回目（保存した時計で鳴らす）は通し、作り直しの 2 回を落とす。
     保存した時と同じ 120BPM の 4 秒の音のまま、印が付いて残る。 */
  await page.addInitScript(() => {
    const start = OfflineAudioContext.prototype.startRendering;
    let n = 0;
    OfflineAudioContext.prototype.startRendering = function (this: OfflineAudioContext) {
      n++;
      if (n === 2 || n === 3) return Promise.reject(new Error("テスト用に失敗させたレンダー"));
      return start.call(this);
    };
  });
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });
  await expect(page.getByTestId("stale-retry")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("bpm")).toHaveValue("60");
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  expect(await clipWidths(page)).toEqual([280]);

  /* 作り直せば 60BPM の 8 秒になり、置いた 1 発も残っている。 */
  await page.getByTestId("stale-retry").click();
  await expect(page.getByTestId("stale-retry")).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00");
  await page.getByRole("button", { name: /のドラム$/ }).click();
  await expect(page.getByTestId("drum-kick-5")).toHaveAttribute("aria-pressed", "true");
});

test("作り直せていないまま閉じたプロジェクトは、ふつうに読めば今のテンポで作り直される（#271）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect.poll(() => clipWidths(page)).toEqual([280]);
  await failRenders(page, 2);
  await setTempo(page, 60);
  await expect(page.getByTestId("stale-retry")).toBeVisible({ timeout: 10_000 });
  await expect.poll(async () => (await savedProject(page))?.tracks[0].patternClock, { timeout: 15_000 }).toBeTruthy();

  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00", { timeout: 10_000 });
  await expect.poll(() => clipWidths(page)).toEqual([560]);
  await expect(page.getByTestId("stale-retry")).toHaveCount(0);
  /* 作り直しが載ったので、次の保存はふつうの形（時計を添えない・作り直し後の秒数）。 */
  await expect.poll(async () => (await savedProject(page))?.tracks[0].patternClock, { timeout: 15_000 }).toBeUndefined();
  expect((await savedProject(page))?.tracks[0].trimEnd).toBeCloseTo(8, 3);
});

test("テンポの変更と同じ番の格子の編集も失敗で捨てられたら、そのことを伝える（#271）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await expect(page.getByTestId("drum-kick-1")).toHaveAttribute("aria-pressed", "false");
  /* 1 つ目の編集を走らせている間に、テンポの変更と 2 つ目の編集を次の番にまとめる。 */
  await stallRenders(page, 1500);
  await page.getByTestId("drum-kick-1").click();
  await failRenders(page, 2);
  await stallRenders(page, 0);
  await setTempo(page, 60);
  await page.getByTestId("drum-kick-2").click();
  await expect(page.getByTestId("stale-retry")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("log")).toContainText("同じときの格子の編集も載っていないので");
  /* 1 つ目の編集は載り、2 つ目は載っていない。 */
  await expect(page.getByTestId("drum-kick-1")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("drum-kick-2")).toHaveAttribute("aria-pressed", "false");
});
