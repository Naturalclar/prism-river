import { readFileSync } from "node:fs";
import { expect, failRenders, menu, setTempo, stallRenders, test, wavWindowHz, wavWindowPeak } from "./helpers";

/**
 * ピアノロールでの打ち込み（#55）。ドラム（#54）と同じく手ぶらで始められるので、
 * どのテストもファイルを読み込まない。「置いた」だけでなく、書き出した WAV の
 * 中身で**実際に音が出ている**ことを見る。
 */

/** C4（MIDI 60）のステップを押す。既定の長さは 2 ステップ。 */
async function putC4(page: import("@playwright/test").Page, step: number) {
  await page.getByTestId(`roll-60-${step}`).click();
  await expect(page.getByTestId(`roll-60-${step}`)).toHaveAttribute("aria-pressed", "true");
}

async function exportMix(page: import("@playwright/test").Page): Promise<string> {
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 20_000 });
  const file = await (await download).path();
  if (!file) throw new Error("download path unavailable");
  return file;
}

test("打ち込みを追加すると空のロールが開く", async ({ page }) => {
  await menu(page, "追加", "打ち込みを追加");

  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await expect(page.getByTestId("rollpanel")).toBeVisible();
  /* 120BPM の1小節＝2.00 秒。音が無くても尺は保つ。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");
  await expect(page.getByTestId("roll-60-0")).toHaveAttribute("aria-pressed", "false");
});

test("置いたノートが鳴り、置いていない区間は静か", async ({ page }) => {
  await menu(page, "追加", "打ち込みを追加");
  /* 120BPM なので 1ステップ = 0.125s。先頭に C4 を1つだけ置く（長さ2＝0.25s）。 */
  await putC4(page, 0);

  const file = await exportMix(page);
  const head = wavWindowPeak(file, 0, 0.2);
  const gap = wavWindowPeak(file, 0.6, 1.9);
  expect(head).toBeGreaterThan(3000);
  expect(gap).toBeLessThan(head / 10);
});

test("ノートを消すと書き出しからも消える", async ({ page }) => {
  await menu(page, "追加", "打ち込みを追加");
  await putC4(page, 0);
  await putC4(page, 8);

  const before = await exportMix(page);
  expect(wavWindowPeak(before, 1.0, 1.2)).toBeGreaterThan(3000);

  /* 8ステップ目（1.0s）の音だけ外す。 */
  await page.getByTestId("roll-60-8").click();
  await expect(page.getByTestId("roll-60-8")).toHaveAttribute("aria-pressed", "false");

  const after = await exportMix(page);
  expect(wavWindowPeak(after, 0, 0.2)).toBeGreaterThan(3000);
  expect(wavWindowPeak(after, 1.0, 1.2)).toBeLessThan(1000);
});

test("小節を増やすと格子が横に伸びる（ドラムのような繰り返しではない）", async ({ page }) => {
  await menu(page, "追加", "打ち込みを追加");
  /* 1小節なので 16 ステップまで。17 個目はまだ無い。 */
  await expect(page.getByTestId("roll-60-15")).toBeVisible();
  await expect(page.getByTestId("roll-60-16")).toHaveCount(0);

  await page.locator("[data-testid=roll-bars]").evaluate((el) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    set?.call(el, "2");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

  await expect(page.getByTestId("roll-60-31")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
});

test("保存してリロードするとノートごと復元される", async ({ page }) => {
  await menu(page, "追加", "打ち込みを追加");
  await putC4(page, 5);

  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("保存しました", { timeout: 15_000 });

  await page.reload();
  /* リロードすると自動で戻る（#80）。 */
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 15_000 });

  /* ロールを開き直すと、置いた1音だけが残っている（音の正本がノート列なので、
     復元は再レンダーで通っている）。 */
  await page.getByRole("button", { name: /のロール$/ }).click();
  await expect(page.getByTestId("roll-60-5")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("roll-60-0")).toHaveAttribute("aria-pressed", "false");
});

test("打ち込みが2本あるとき、選択を変えるとロールもそのトラックに切り替わる（#76）", async ({ page }) => {
  /* ロールは画面下に固定で幅いっぱいに出るので、既定の 720px だと2本目のヘッドを覆う。
     ラックのヘッドを押せるよう縦を広げておく。 */
  await page.setViewportSize({ width: 1280, height: 1100 });
  await menu(page, "追加", "打ち込みを追加");
  await menu(page, "追加", "打ち込みを追加");
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  const heads = page.getByTestId("track-head");
  const title = page.getByTestId("rollpanel").locator(".fx-top b");

  /* 追加直後は新しい方（打ち込み 2）が開いていて、選択もそこにある。 */
  await expect(title).toHaveText("打ち込み 2");
  await expect(heads.nth(1)).toHaveClass(/selected/);
  /* 打ち込み 2 にだけ C4 を1つ置く。 */
  await putC4(page, 5);

  /* ラックで打ち込み 1 を選ぶと、ロールは空の打ち込み 1 になる。 */
  await heads.nth(0).locator(".head-name").click();
  await expect(title).toHaveText("打ち込み 1");
  await expect(page.getByTestId("roll-60-5")).toHaveAttribute("aria-pressed", "false");

  /* 戻すと、さっき置いた1音が残っている。 */
  await heads.nth(1).locator(".head-name").click();
  await expect(title).toHaveText("打ち込み 2");
  await expect(page.getByTestId("roll-60-5")).toHaveAttribute("aria-pressed", "true");

  /* 逆方向: R ボタンで開き直したトラックが選択になる。 */
  await heads.nth(0).getByRole("button", { name: /のロール$/ }).click();
  await expect(title).toHaveText("打ち込み 1");
  await expect(heads.nth(0)).toHaveClass(/selected/);
  await expect(heads.nth(1)).not.toHaveClass(/selected/);
});

/* #71: 音色ボタンは .tog（幅22px・1〜2文字想定）の流用で、「オルガン」等の
   複数文字ラベルが1文字ずつ折り返して縦にはみ出していた。折り返すと
   scrollHeight が1行ぶんを超えるので、機械的に検知できる。 */
test("音色・長さのボタンはラベルが1行に収まる", async ({ page }) => {
  await menu(page, "追加", "打ち込みを追加");
  await expect(page.getByTestId("rollpanel")).toBeVisible();
  const overflowing = await Promise.all(
    ["roll-tone-16", "roll-tone-0", "roll-len-8"].map(async (id) => {
      const fits = await page
        .getByTestId(id)
        .evaluate(
          (el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1,
        );
      return fits ? null : id;
    }),
  );
  expect(overflowing.filter(Boolean)).toEqual([]);
});

test("最新のノート列を移調し、再編集・復元後も同じWAVになる", async ({ page }) => {
  await page.setViewportSize({ width: 1450, height: 1000 });
  await menu(page, "追加", "打ち込みを追加");
  await putC4(page, 0);
  await page.getByRole("button", { name: "ピアノロールを閉じる" }).click();
  await page.getByRole("button", { name: "打ち込み 1 の移調・テンポ" }).click();
  await page.getByTestId("stretch-pitch").press("End");
  await page.getByRole("button", { name: "このキーを適用" }).click();
  await expect(page.locator(".pitch-controls [role=status]")).toContainText("適用中 +12 半音");
  const first = await exportMix(page);
  expect(wavWindowPeak(first, 0, 0.2)).toBeGreaterThan(1000);
  const hz = wavWindowHz(first, 0.03, 0.18);
  expect(hz).toBeGreaterThan(490);
  expect(hz).toBeLessThan(555);
  await page.getByTestId("stretch-tempo-0.5").click();
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  await page.getByRole("button", { name: "ストレッチを閉じる" }).click();
  await page.getByRole("button", { name: "打ち込み 1 のロール" }).click();
  // 次のレンダーが終わる前にもう1音を置く。
  await page.evaluate(() => {
    for (const step of [4, 8]) document.querySelector<HTMLButtonElement>(`[data-testid=roll-60-${step}]`)!.click();
  });
  await expect(page.getByTestId("roll-60-4")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("roll-60-8")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
  const edited = await exportMix(page);
  for (const sec of [0, 1, 2]) {
    expect(wavWindowPeak(edited, sec, sec + 0.2)).toBeGreaterThan(1000);
    const shifted = wavWindowHz(edited, sec + 0.08, sec + 0.28);
    expect(shifted).toBeGreaterThan(490);
    expect(shifted).toBeLessThan(555);
  }
  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("保存しました");
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  expect(readFileSync(await exportMix(page)).equals(readFileSync(edited))).toBe(true);
  await page.getByRole("button", { name: "打ち込み 1 の移調・テンポ" }).click();
  await page.getByTestId("stretch-reset").click();
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");
  const reset = await exportMix(page);
  const natural = wavWindowHz(reset, 1.03, 1.18);
  expect(natural).toBeGreaterThan(245);
  expect(natural).toBeLessThan(280);
});

test("移調中の編集は順に反映し、再計算失敗後も元の音から編集を続けられる", async ({ page }) => {
  await menu(page, "追加", "打ち込みを追加");
  await putC4(page, 0);
  await page.getByRole("button", { name: "打ち込み 1 の移調・テンポ" }).click();
  await page.evaluate(() => {
    const send = Worker.prototype.postMessage;
    let count = 0;
    Worker.prototype.postMessage = function(data, transfer) {
      if (data.params && ++count === 2) {
        this.dispatchEvent(new MessageEvent("message", { data: { ok: false, error: "再計算失敗" } }));
        return;
      }
      if (data.params && count === 1) {
        setTimeout(() => Reflect.apply(send, this, [data, transfer]), 150);
      } else {
        Reflect.apply(send, this, [data, transfer]);
      }
    };
  });
  await page.getByTestId("stretch-pitch").press("End");
  await page.getByRole("button", { name: "このキーを適用" }).click();
  await page.getByTestId("roll-60-8").click();
  await expect(page.getByTestId("log")).toContainText("再計算失敗");
  await expect(page.getByTestId("roll-60-8")).toHaveAttribute("aria-pressed", "false");
  const unchanged = await exportMix(page);
  expect(wavWindowPeak(unchanged, 0, 0.2)).toBeGreaterThan(1000);
  expect(wavWindowPeak(unchanged, 1, 1.2)).toBeLessThan(10);
  await putC4(page, 8);
  const repaired = await exportMix(page);
  const hz = wavWindowHz(repaired, 1.03, 1.18);
  expect(hz).toBeGreaterThan(490);
  expect(hz).toBeLessThan(555);
});

for (const width of [1450, 390]) {
  test(`TSとピアノロールを同時にクリックできる（${width}px）`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await menu(page, "追加", "打ち込みを追加");
    await page.getByRole("button", { name: "打ち込み 1 の移調・テンポ" }).click();
    await page.getByTestId("stretch-tempo-0.5").click();
    await expect(page.getByTestId("stretch-tempo-val")).toHaveText("0.50x");
    await putC4(page, 4);
    const roll = await page.getByTestId("rollpanel").boundingBox();
    const ts = await page.getByTestId("stretchpanel").boundingBox();
    if (!roll || !ts) throw new Error("panel missing");
    expect(roll.x + roll.width <= ts.x || roll.y + roll.height <= ts.y).toBe(true);
    await page.getByRole("button", { name: "ストレッチを閉じる" }).click();
    await expect(page.getByTestId("roll-60-4")).toHaveAttribute("aria-pressed", "true");
  });
}

/* ── #214: 打ち込みも自分の BPM を持たず、プロジェクトのテンポで鳴る ──────── */

test("打ち込みはプロジェクトのテンポで作られ、パネルにはそのテンポが出る（#214）", async ({ page }) => {
  await setTempo(page, 90);
  await menu(page, "追加", "打ち込みを追加");
  await expect(page.getByTestId("log")).toContainText("90BPM / 1小節");
  /* 1小節＝4拍 × (60/90)s＝2.67 秒。120BPM のまま作られていれば 2.00 秒。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.67");
  await expect(page.getByTestId("roll-bpm")).toHaveCount(0);
  await expect(page.getByTestId("roll-tempo")).toHaveText("90 BPM（プロジェクトのテンポ）");

  /* 3拍目（ステップ 8）の音は 2 × (60/90)＝1.33s から鳴る。120BPM なら 1.0s。 */
  await putC4(page, 8);
  const file = await exportMix(page);
  const hit = wavWindowPeak(file, 1.36, 1.6);
  expect(hit).toBeGreaterThan(3000);
  expect(wavWindowPeak(file, 0.9, 1.3)).toBeLessThan(hit / 10);
});

test("ドラムと打ち込みは、テンポを変えるとどちらも付いてきて、拍が合ったまま（#214）", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1100 });
  /* どちらも 3拍目（ステップ 8）に 1 発だけ。120BPM では 1.0s。 */
  await menu(page, "追加", "ドラムを追加");
  await page.getByTestId("drum-preset-empty").click();
  await page.getByTestId("drum-kick-8").click();
  await expect(page.getByTestId("log")).toContainText("2発", { timeout: 10_000 });
  await menu(page, "追加", "打ち込みを追加");
  await putC4(page, 8);
  await expect(page.getByTestId("log")).toContainText("1音", { timeout: 10_000 });

  const mute = (name: string) => page.getByRole("button", { name: `${name} をミュート`, exact: true });
  /** 片方ずつ書き出して、それぞれの音がどこにあるかを見る。 */
  const each = async () => {
    await mute("打ち込み 1").click();
    const drums = await exportMix(page);
    await mute("打ち込み 1").click();
    await mute("ドラム 1").click();
    const roll = await exportMix(page);
    await mute("ドラム 1").click();
    return { drums, roll };
  };

  const at120 = await each();
  expect(wavWindowPeak(at120.drums, 1.0, 1.1)).toBeGreaterThan(3000);
  expect(wavWindowPeak(at120.roll, 1.03, 1.2)).toBeGreaterThan(3000);

  /* 60BPM では 3拍目は 2.0s。ドラム（2小節）は 8 秒、打ち込み（1小節）は 4 秒になる。 */
  await setTempo(page, 60);
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00", { timeout: 15_000 });
  await expect(page.getByTestId("log")).toContainText("60BPM", { timeout: 15_000 });
  await expect
    .poll(async () => page.getByTestId("clip").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().width))))
    .toEqual([560, 280]);

  const at60 = await each();
  for (const file of [at60.drums, at60.roll]) {
    /* 同じ拍（2.0s）で鳴り、元の位置（1.0s 付近）にはもう居ない。 */
    const hit = wavWindowPeak(file, 2.03, 2.2);
    expect(hit).toBeGreaterThan(3000);
    expect(wavWindowPeak(file, 0.9, 1.9)).toBeLessThan(hit / 10);
  }
  /* 打ち込みの音の長さも拍で伸びる（2ステップ＝0.25s → 0.5s）。 */
  expect(wavWindowPeak(at60.roll, 2.3, 2.45)).toBeGreaterThan(1000);
});

test("ストレッチを掛けた打ち込みも、テンポを変えると掛かったまま作り直される（#214）", async ({ page }) => {
  await menu(page, "追加", "打ち込みを追加");
  await putC4(page, 8);
  await page.getByRole("button", { name: "打ち込み 1 の移調・テンポ" }).click();
  await page.getByTestId("stretch-tempo-0.5").click();
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00", { timeout: 20_000 });

  await setTempo(page, 60);
  /* 全長は作り直しが載る前から載った後の長さで出る（#215）ので、載ったことはログで待つ。 */
  await expect(page.getByTestId("log")).toContainText("60BPM / 1小節", { timeout: 30_000 });
  /* 1小節 4 秒（60BPM）× ストレッチ 2 倍＝8 秒。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00");
  await expect(page.getByTestId("log")).not.toContainText("失敗");
  await expect(page.getByTestId("stretch-tempo-val")).toHaveText("0.50x");
  /* 格子の中身は変わらない。 */
  await expect(page.getByTestId("roll-60-8")).toHaveAttribute("aria-pressed", "true");

  /* 音は 60BPM の 3拍目（2.0s）× 2＝4.0s から。 */
  const file = await exportMix(page);
  const hit = wavWindowPeak(file, 4.1, 4.6);
  expect(hit).toBeGreaterThan(2000);
  expect(wavWindowPeak(file, 1.0, 3.5)).toBeLessThan(hit / 5);
});

test("打ち込みの追加を待っている間にテンポを変えても、新しいテンポで出来上がる（#214）", async ({ page }) => {
  await stallRenders(page, 1500);
  await menu(page, "追加", "打ち込みを追加");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await setTempo(page, 60);
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await stallRenders(page, 0);

  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00", { timeout: 10_000 });
  await expect(page.getByTestId("log")).toContainText("60BPM / 1小節");
});

/** 鳴らし始めた音の、いちばん短い尺といちばん長い尺。 */
const lengths = (list: { duration: number }[]) => [
  Math.min(...list.map((s) => s.duration)).toFixed(2),
  Math.max(...list.map((s) => s.duration)).toFixed(2),
];

test("再生中にテンポを変えると、新しい長さの音で 1 回だけ組み直され、ドラムと打ち込みは揃ったまま（#214）", async ({ page }) => {
  /* スピーカー側（オフラインでない AudioContext）で鳴らし始めた音を全部控える。 */
  await page.addInitScript(() => {
    const starts: { duration: number; when: number; offset: number }[] = [];
    Object.assign(window, { liveStarts: starts });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.context instanceof AudioContext && this.buffer) {
        starts.push({ duration: this.buffer.duration, when: args[0] ?? 0, offset: args[1] ?? 0 });
      }
      return start.apply(this, args);
    };
  });
  await page.reload();
  const liveStarts = () =>
    page.evaluate(() => (window as Window & { liveStarts?: { duration: number; when: number; offset: number }[] }).liveStarts ?? []);

  await menu(page, "追加", "ドラムを追加");
  await menu(page, "追加", "打ち込みを追加");
  await putC4(page, 0);
  await expect(page.getByTestId("log")).toContainText("1音", { timeout: 10_000 });

  await page.keyboard.press("Space");
  await expect.poll(async () => (await liveStarts()).length).toBe(2);
  /* 120BPM: ドラム 2小節＝4 秒、打ち込み 1小節＝2 秒。 */
  expect(lengths(await liveStarts())).toEqual(["2.00", "4.00"]);

  await setTempo(page, 60);
  await expect(page.locator(".clock i")).toHaveText("/ 00:08.00", { timeout: 10_000 });
  /* 2 本ぶんの作り直しが載っても、組み直しは 1 回（＝鳴らし直しは 2 本ぶんだけ）。 */
  await expect.poll(async () => (await liveStarts()).length, { timeout: 10_000 }).toBe(4);
  await page.waitForTimeout(800);
  const after = (await liveStarts()).slice(2);
  expect(after).toHaveLength(2);
  /* 新しい長さの音で鳴っている。 */
  expect(lengths(after)).toEqual(["4.00", "8.00"]);
  /* どちらも同じ時刻に、同じ再生位置から鳴らし直す＝拍が揃ったまま。 */
  expect(after[0].when).toBeCloseTo(after[1].when, 6);
  expect(after[0].offset).toBeCloseTo(after[1].offset, 6);
});

/* レビュー指摘: 作り直しのレンダー中に元のテンポへ戻すと、「今の音は合っている」と
   見て何も積まず、その後で古いテンポの結果が載ったままになっていた。 */
test("テンポを ↓ してすぐ ↑ で戻しても、ドラムも打ち込みもプロジェクトのテンポで終わる（#214）", async ({ page }) => {
  await menu(page, "追加", "ドラムを追加");
  await menu(page, "追加", "打ち込みを追加");
  await setTempo(page, 60);
  const widths = () =>
    page.getByTestId("clip").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().width)));
  /* 60BPM: ドラム 2小節＝8 秒、打ち込み 1小節＝4 秒。 */
  await expect.poll(widths, { timeout: 10_000 }).toEqual([560, 280]);

  await stallRenders(page, 700);
  await page.getByTestId("bpm").focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("bpm")).toHaveValue("59");
  /* 59 のレンダーが走り始めてから戻す。 */
  await page.waitForTimeout(150);
  await page.keyboard.press("ArrowUp");
  await expect(page.getByTestId("bpm")).toHaveValue("60");

  /* 59 の結果がいったん載っても、最後は 60 の長さに戻る。 */
  await page.waitForTimeout(2500);
  await stallRenders(page, 0);
  await expect.poll(widths, { timeout: 10_000 }).toEqual([560, 280]);
  await expect(page.locator(".clock i")).toContainText("00:08.00");
  await page.waitForTimeout(800);
  expect(await widths()).toEqual([560, 280]);
});

test("作り直しを待っているトラックを消しても、再生中の他のトラックは新しい音で鳴らし直す（#214）", async ({ page }) => {
  await page.addInitScript(() => {
    const starts: { duration: number }[] = [];
    Object.assign(window, { liveStarts: starts });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.context instanceof AudioContext && this.buffer) starts.push({ duration: this.buffer.duration });
      return start.apply(this, args);
    };
  });
  await page.reload();
  const liveStarts = () =>
    page.evaluate(() => (window as Window & { liveStarts?: { duration: number }[] }).liveStarts ?? []);

  await page.setViewportSize({ width: 1280, height: 1100 });
  await menu(page, "追加", "ドラムを追加");
  await menu(page, "追加", "打ち込みを追加");
  /* 途中で再生が終わらないよう、先に遅くして曲を伸ばしておく（ドラム 8 秒）。 */
  await setTempo(page, 60);
  await expect(page.locator(".clock i")).toContainText("00:08.00", { timeout: 10_000 });
  await page.keyboard.press("Space");
  await expect.poll(async () => (await liveStarts()).length).toBeGreaterThan(1);

  /* 打ち込みは、長くかかる格子の編集（3 秒）のレンダー中にしておく。その後ろに
     積まれるテンポの作り直しは、自分の番が来る前に消されることになる。 */
  await stallRenders(page, 3000);
  await page.getByTestId("roll-60-0").click();
  await stallRenders(page, 200);
  await setTempo(page, 40);
  /* ドラムは先に載る（12 秒＝840px）。組み直しは打ち込みを待って見送られている。 */
  await expect
    .poll(async () => Math.round((await page.getByTestId("clip").first().boundingBox())?.width ?? 0), { timeout: 2000 })
    .toBe(840);
  expect((await liveStarts()).at(-1)?.duration.toFixed(2)).not.toBe("12.00");
  await page.getByRole("button", { name: "打ち込み 1 を削除", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1);

  /* 残ったドラムが、12 秒の新しい音で鳴らし直されている。 */
  await expect
    .poll(async () => (await liveStarts()).at(-1)?.duration.toFixed(2), { timeout: 10_000 })
    .toBe("12.00");
});

test("ロールを押してすぐ複製すると、複製にもそのノートが入る（#238）", async ({ page }) => {
  await menu(page, "追加", "打ち込みを追加");
  await expect(page.getByTestId("roll-60-0")).toHaveAttribute("aria-pressed", "false");

  /* 5 ステップ目（0.5s）に C4。レンダーが終わる前に複製する。 */
  await stallRenders(page, 1500);
  await page.getByTestId("roll-60-4").click();
  await page.keyboard.press("Control+d");
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await stallRenders(page, 0);

  const title = page.getByTestId("rollpanel").locator(".fx-top b");
  await expect(title).toHaveText("打ち込み 1 のコピー");
  await expect(page.getByTestId("roll-60-4")).toHaveAttribute("aria-pressed", "true", { timeout: 10_000 });
  await page.getByTestId("track-head").nth(0).locator(".head-name").click();
  await expect(title).toHaveText("打ち込み 1");
  await expect(page.getByTestId("roll-60-4")).toHaveAttribute("aria-pressed", "true", { timeout: 10_000 });

  const mute = (n: string) => page.getByRole("button", { name: `${n} をミュート`, exact: true });
  await mute("打ち込み 1 のコピー").click();
  const src = await exportMix(page);
  await mute("打ち込み 1 のコピー").click();
  await mute("打ち込み 1").click();
  const copy = await exportMix(page);
  for (const file of [src, copy]) {
    const hit = wavWindowPeak(file, 0.53, 0.7);
    expect(hit).toBeGreaterThan(3000);
    expect(wavWindowPeak(file, 0, 0.45)).toBeLessThan(hit / 10);
  }
  expect(readFileSync(copy).equals(readFileSync(src))).toBe(true);
});

/* #271: 打ち込みも、作り直しに 2 回とも失敗したら印を出し、全長は実際の音の長さで数える。 */
test("打ち込みの作り直しが 2 回とも失敗したら、ヘッダの「作り直す」で今のテンポにできる（#271）", async ({ page }) => {
  await menu(page, "追加", "打ち込みを追加");
  await putC4(page, 0);
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");
  await failRenders(page, 2);
  await setTempo(page, 60);
  const retry = page.getByTestId("stale-retry");
  await expect(retry).toBeVisible({ timeout: 10_000 });
  await expect(retry).toHaveAccessibleName("打ち込み 1 を今のテンポ・拍子で作り直す");
  /* 鳴っているのは 120BPM の 1 小節（2 秒）。 */
  await expect(page.locator(".clock i")).toHaveText("/ 00:02.00");
  await retry.click();
  await expect(retry).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator(".clock i")).toHaveText("/ 00:04.00");
});
