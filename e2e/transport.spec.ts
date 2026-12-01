import { expect, load, makeTone, peakMeter, test } from "./helpers";

/** 読み込み〜再生〜停止〜削除。v0 で実機確認したのと同じ道筋を通す。 */

/* #50: 再生中に足したトラックは停止するまで鳴らなかった（トラックもクリップも
   増え、プレイヘッドはその上を通過するのに無音、という気づけない壊れ方）。
   先に居るトラックをミュートしておき、後から足した側の音だけをメーターで見る。 */
test("再生中に読み込んだトラックもその場から鳴る", async ({ page }) => {
  await load(page, [makeTone("live-a.wav", 440, 6)]);
  await page.getByRole("button", { name: /をミュート/ }).click();
  await page.getByRole("button", { name: "再生", exact: true }).click();

  /* ミュート済みの1本だけなので、この時点では無音。 */
  expect(await peakMeter(page, 600)).toBeLessThan(1);

  await page.setInputFiles("[data-testid=picker]", [makeTone("live-b.wav", 330, 6)]);
  await expect(page.getByTestId("track-head")).toHaveCount(2);

  /* 足した側は再生中のまま鳴り出す（停止して再生し直す必要がない）。 */
  expect(await peakMeter(page, 1500)).toBeGreaterThan(5);
});

test("ファイルを読み込むとトラックとクリップが増え、計測値が埋まる", async ({ page }) => {
  await load(page, [makeTone("a.wav", 440), makeTone("b.wav", 330, 3)]);

  await expect(page.getByTestId("clip")).toHaveCount(2);
  await expect(page.getByTestId("probe-trk")).toHaveText("2");
  await expect(page.getByTestId("probe-sr")).toContainText("Hz");
  await expect(page.getByTestId("probe-ram")).toContainText("MB");
  await expect(page.getByTestId("probe-dec")).toContainText("ms");
  /* 長い方（3秒）が全長になる。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:03.00");
});

test("再生するとプレイヘッドと時計が進む", async ({ page }) => {
  await load(page, [makeTone("play.wav", 440, 3)]);

  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect
    .poll(async () => page.getByTestId("clock-pos").textContent(), { timeout: 5000 })
    .not.toBe("00:00.00");

  const x = async () => {
    const t = await page.getByTestId("needle").evaluate((el) => getComputedStyle(el).transform);
    return t === "none" ? 0 : Number.parseFloat(t.split(",")[4] ?? "0");
  };
  const before = await x();
  await expect.poll(x, { timeout: 5000 }).toBeGreaterThan(before);

  await page.getByRole("button", { name: "一時停止", exact: true }).click();
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
});

test("停止すると先頭に戻る", async ({ page }) => {
  await load(page, [makeTone("stop.wav", 440, 3)]);
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect.poll(async () => page.getByTestId("clock-pos").textContent()).not.toBe("00:00.00");
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(page.getByTestId("clock-pos")).toHaveText("00:00.00");
});

test("トラックを消すと空の案内に戻る", async ({ page }) => {
  await load(page, [makeTone("gone.wav", 440)]);
  await page.getByRole("button", { name: /削除/ }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await expect(page.getByText("音声ファイルをここへドロップ")).toBeVisible();
});

/* #151: クリックでフォーカスが残ったボタン／スライダーが Space を受け取り、
   再生されないうえに直前のボタン（ミュート等）がもう一度押されていた。 */
test("ボタンやスライダーをクリックした後の Space でも再生／一時停止が切り替わる", async ({ page }) => {
  await load(page, [makeTone("sp-a.wav", 440, 8), makeTone("sp-b.wav", 330, 8), makeTone("sp-c.wav", 220, 8)]);
  const play = page.getByRole("button", { name: "再生", exact: true });
  const pause = page.getByRole("button", { name: "一時停止", exact: true });
  const mute = page.getByRole("button", { name: /をミュート/ }).first();

  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Space");
  await expect(pause).toBeVisible();
  /* ミュートは押し直されない。 */
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Space");
  await expect(play).toBeVisible();
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  /* ボタンのキーボード操作は Enter で残る。 */
  await expect(mute).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  await expect(play).toBeVisible();

  const vol = page.getByRole("slider", { name: /の音量/ }).first();
  await vol.click();
  await expect(vol).toBeFocused();
  await page.keyboard.press("Space");
  await expect(pause).toBeVisible();
  await page.keyboard.press("Space");
  await expect(play).toBeVisible();
});

test("数値入力欄での Space / Backspace は横取りしない", async ({ page }) => {
  await load(page, [makeTone("num-a.wav", 440, 4), makeTone("num-b.wav", 330, 4)]);
  /* 選択中のトラックがあっても、入力欄の Backspace でトラックは消えない。 */
  await page.getByTestId("clip").first().click();
  await expect(page.getByTestId("track-head").first()).toHaveClass(/selected/);
  await page.getByRole("button", { name: "num-a の移調・テンポ" }).click();
  await page.getByRole("button", { name: "まとめて移調", exact: true }).click();

  const delta = page.getByRole("spinbutton", { name: "半音差" });
  await delta.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("5");
  await page.keyboard.press("Space");
  /* 初期値 -3 の末尾を Backspace で消して 5 を打つので -5 になる。 */
  await expect(delta).toHaveValue("-5");
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
});

/* #151 のレビュー: checkbox は Enter で切り替わらず Space が唯一のキーボード操作、
   右クリックメニューの中では Space＝項目の実行。どちらも再生に横取りしない。 */
test("チェックボックスとメニュー項目では Space がその要素の操作になる", async ({ page }) => {
  await load(page, [makeTone("cb-a.wav", 440, 4), makeTone("cb-b.wav", 330, 4)]);
  const play = page.getByRole("button", { name: "再生", exact: true });
  await page.getByRole("button", { name: "cb-a の移調・テンポ" }).click();
  await page.getByRole("button", { name: "まとめて移調", exact: true }).click();

  const box = page.getByRole("checkbox", { name: "cb-b" });
  const before = await box.isChecked();
  await box.focus();
  await page.keyboard.press("Space");
  await expect(box).toBeChecked({ checked: !before });
  await expect(play).toBeVisible();

  await page.getByTestId("track-head").first().click({ button: "right" });
  const remove = page.getByRole("menuitem", { name: "削除" });
  await remove.focus();
  await page.keyboard.press("Space");
  await expect(page.getByTestId("ctxmenu")).toHaveCount(0);
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await expect(play).toBeVisible();
});
