import { expect, fakeMidi, fakeVisibility, hideTab, load, makeTone, menu, peakMeter, showTab, test, wavWindowPeak, type Page } from "./helpers";

/**
 * #213: メトロノーム（クリック）。再生中と録音中に拍を鳴らす（カウントインなし）。
 *
 * クリックは `OscillatorNode` をオーディオ時計に予約して鳴らすので、テストでは
 * 実時間コンテキストの `OscillatorNode.start` を記録して「いつ・どの高さで」予約
 * されたかを見る（引数なしの `stop()` は、鳴る前に捨てた予約）。トラックの
 * `AudioBufferSourceNode.start(when, offset)` も記録し、その対応（オーディオ時計
 * when ＝ タイムライン offset）からクリックのタイムライン上の位置を出す。音を
 * 拾ってピークを探すより揺れず、「小節線からずれない」を誤差なしで見られる。
 */

/* `late` は start を呼んだ時点で予約の時刻をどれだけ過ぎていたか（秒）。先読みで
   積めていれば負。正なら、そのぶん遅れて鳴っている。 */
type Tapped = { when: number; hz: number; cancelled: boolean; late: number };
type Played = { when: number; offset: number };
type Tap = Window & { metroClicks: Tapped[]; metroPlays: Played[]; metroCtx?: AudioContext };

const HI = 1600;
const LO = 1000;

async function tapClicks(page: Page) {
  await page.addInitScript(() => {
    const clicks: { when: number; hz: number; cancelled: boolean; late: number }[] = [];
    const plays: { when: number; offset: number }[] = [];
    Object.assign(window, { metroClicks: clicks, metroPlays: plays });
    const byNode = new WeakMap<OscillatorNode, { cancelled: boolean }>();
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (when = 0) {
      /* ドラムや MIDI の合成は OfflineAudioContext。鳴らすほうだけ数える。 */
      if (this.context instanceof AudioContext) {
        Object.assign(window, { metroCtx: this.context });
        const c = { when, hz: this.frequency.value, cancelled: false, late: this.context.currentTime - when };
        clicks.push(c);
        byNode.set(this, c);
      }
      return start.call(this, when);
    };
    const stop = OscillatorNode.prototype.stop;
    OscillatorNode.prototype.stop = function (...args) {
      const c = byNode.get(this);
      if (c && args.length === 0) c.cancelled = true;
      return stop.apply(this, args);
    };
    const play = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0, ...rest) {
      if (this.context instanceof AudioContext) plays.push({ when, offset });
      return play.call(this, when, offset, ...rest);
    };
  });
  await page.reload();
  await ready(page);
}

/**
 * アプリがキー入力を受けられるまで待つ。`K` のハンドラは描画の後の effect で付くので、
 * 読み込み直後に打つと届かないことがある。描画を見てから 2 フレーム待つ。
 */
async function ready(page: Page) {
  await expect(page.getByTestId("metronome")).toBeVisible();
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}

/** 先読みで積めている（遅れて鳴っていない）こと。 */
function expectAhead(clicks: Tapped[]) {
  for (const c of clicks) expect(c.late, JSON.stringify(c)).toBeLessThan(0);
}

/** 実際に鳴る（捨てられていない）クリックを、鳴る順に。 */
const liveClicks = (page: Page): Promise<Tapped[]> =>
  page.evaluate(() =>
    /* filter の結果（写し）を並べ替えるだけ。tsconfig の lib に toSorted はまだ無い。 */
    // oxlint-disable-next-line no-array-sort
    (window as unknown as Tap).metroClicks.filter((c) => !c.cancelled).sort((a, b) => a.when - b.when),
  );
const plays = (page: Page): Promise<Played[]> => page.evaluate(() => (window as unknown as Tap).metroPlays);

/** 1 周ぶんのクリックの並び（240BPM の拍の番号と高さ）。周どうしを比べるのに使う。 */
const shape = (pass: { pos: number; hz: number }[]) => pass.map((c) => `${Math.round(c.pos * 4)}:${c.hz}`).join(" ");

const key = (page: Page) => page.getByTestId("metronome");

/** 数字を打って Enter で確定する（tempo.spec と同じ）。 */
async function typeBpm(page: Page, text: string) {
  await page.getByTestId("bpm").click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

/** 時計（00:01.23）を秒で読む。 */
async function clockSec(page: Page): Promise<number> {
  const t = (await page.getByTestId("clock-pos").textContent()) ?? "00:00.00";
  const [m, s] = t.split(":");
  return Number(m) * 60 + Number(s);
}

/** 拍の格子に乗っているか（オーディオ時計の浮動小数ぶんだけ許す）。 */
function expectOnGrid(pos: number, beat: number) {
  expect(Math.abs(pos / beat - Math.round(pos / beat)), `pos=${pos}`).toBeLessThan(1e-6);
}

test("120BPM で 0.5 秒おきに鳴り、小節の頭だけ高い。止めると鳴りやむ", async ({ page }) => {
  await tapClicks(page);
  await load(page, [makeTone("click-base.wav", 440, 6)]);
  await key(page).click();
  await expect(key(page)).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect.poll(async () => (await liveClicks(page)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(6);
  await page.getByRole("button", { name: "一時停止", exact: true }).click();
  const stoppedAt = await clockSec(page);

  const [p] = await plays(page);
  const clicks = await liveClicks(page);
  const pos = clicks.map((c) => p.offset + (c.when - p.when));
  /* 0 秒から再生したので、最初のクリックは 1 小節目の頭。 */
  for (const [i, x] of pos.entries()) expect(x).toBeCloseTo(i * 0.5, 6);
  expect(clicks.slice(0, 6).map((c) => c.hz)).toEqual([HI, LO, LO, LO, HI, LO]);
  /* どのクリックも、鳴る時刻より前に積まれている。 */
  expectAhead(clicks);
  /* 止めた位置より先の予約は捨てられている（時計は 1/100 秒表示なので少し幅を見る）。 */
  expect(Math.max(...pos)).toBeLessThanOrEqual(stoppedAt + 0.05);

  /* 止めたあとは増えない。 */
  await page.waitForTimeout(700);
  expect((await liveClicks(page)).length).toBe(clicks.length);

  /* OFF にして再生しても鳴らない。 */
  await key(page).click();
  await expect(key(page)).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await page.waitForTimeout(700);
  await page.getByRole("button", { name: "一時停止", exact: true }).click();
  expect((await liveClicks(page)).length).toBe(clicks.length);
});

test("再生の途中で ON にしても、拍は 0 秒から数えた格子に乗る", async ({ page }) => {
  await tapClicks(page);
  await load(page, [makeTone("click-mid.wav", 440, 6)]);
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await page.waitForTimeout(700);
  await page.keyboard.press("k");
  await expect.poll(async () => (await liveClicks(page)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(4);
  await page.getByRole("button", { name: "一時停止", exact: true }).click();

  const [p] = await plays(page);
  const clicks = await liveClicks(page);
  expect(clicks[0].when - p.when).toBeGreaterThan(0.4);
  for (const c of clicks) {
    const pos = p.offset + (c.when - p.when);
    expectOnGrid(pos, 0.5);
    expect(c.hz).toBe(Math.round(pos / 0.5) % 4 === 0 ? HI : LO);
  }
});

test("再生中にシークすると、移った先の格子で積み直す（古い予約は鳴らない）", async ({ page }) => {
  await tapClicks(page);
  await load(page, [makeTone("click-seek.wav", 440, 8)]);
  await key(page).click();
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect.poll(async () => (await liveClicks(page)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  /* 3.2 秒へ（既定ズーム 70px/s）。拍の途中なので、次に鳴るのは 3.5 秒。 */
  const r = await page.getByTestId("ruler").boundingBox();
  if (!r) throw new Error("ruler not found");
  await page.mouse.click(r.x + 224, r.y + r.height / 2);
  await expect.poll(async () => (await plays(page)).length).toBe(2);
  const before = (await liveClicks(page)).length;
  await expect.poll(async () => (await liveClicks(page)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(before + 5);
  await page.getByRole("button", { name: "一時停止", exact: true }).click();

  const [a, b] = await plays(page);
  expect(b.offset).toBeCloseTo(3.2, 1);
  const clicks = await liveClicks(page);
  expectAhead(clicks);
  /* シークの前: 0 秒からの格子。シークの後に鳴る時刻のものは 1 つも残っていない
     （鳴り出していた 1 つが、予約し直すまでの 60ms に掛かるのは構わない）。 */
  const old = clicks.filter((c) => c.when < b.when - 1e-9);
  for (const [i, c] of old.entries()) {
    expect(a.offset + (c.when - a.when)).toBeCloseTo(i * 0.5, 6);
    expect(c.hz).toBe(i % 4 === 0 ? HI : LO);
  }
  /* シークの後: 3.5 / 4 / 4.5 … と 1 つずつ。二重にも抜けにもならず、4 秒が小節の頭。 */
  const moved = clicks.filter((c) => c.when >= b.when - 1e-9).map((c) => ({ pos: b.offset + (c.when - b.when), hz: c.hz }));
  expect(moved.length).toBeGreaterThanOrEqual(5);
  for (const [i, c] of moved.entries()) {
    expect(c.pos).toBeCloseTo(3.5 + i * 0.5, 6);
    expect(c.hz).toBe(Math.round(c.pos / 0.5) % 4 === 0 ? HI : LO);
  }
  expect(moved[1].hz).toBe(HI);
});

for (const hidden of [false, true]) {
  test(`2 小節のループを 3 周しても、クリックは小節線からずれない${hidden ? "（タブが裏にあるとき・#237）" : ""}`, async ({ page }) => {
    test.setTimeout(60_000);
    if (hidden) await fakeVisibility(page);
    await tapClicks(page);
    await load(page, [makeTone("click-loop.wav", 440, 6)]);
    /* 240BPM なら 1 小節＝1 秒。1〜3 秒の区間が 2 小節（既定ズーム 70px/s）。 */
    await typeBpm(page, "240");
    const r = await page.getByTestId("ruler").boundingBox();
    if (!r) throw new Error("ruler not found");
    await page.mouse.move(r.x + 70, r.y + r.height / 2);
    await page.mouse.down();
    await page.mouse.move(r.x + 210, r.y + r.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByTestId("log")).toContainText("ループ範囲: 1.00s – 3.00s");
    await key(page).click();

    /* 区間の頭へシークしてから再生する。折り返しのたびに再生が予約し直されるので、
       予約が 5 回＝区間を 4 周ぶん始めた（＝3 周は最後まで回った）ところで止める。 */
    await page.mouse.click(r.x + 70, r.y + r.height / 2);
    await page.getByRole("button", { name: "再生", exact: true }).click();
    /* 裏のタブでは rAF が止まる。折り返しはタイマーで回し、クリックも伴奏と一緒に折り返す。 */
    if (hidden) await hideTab(page);
    await expect.poll(async () => (await plays(page)).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(5);
    if (hidden) await showTab(page);
    await page.getByRole("button", { name: "一時停止", exact: true }).click();

    const ps = await plays(page);
    const clicks = await liveClicks(page);
    const passes = ps.slice(0, 4).map((p, i) => {
      const next = ps[i + 1].when;
      return clicks
        .filter((c) => c.when >= p.when - 1e-9 && c.when < next - 1e-9)
        .map((c) => ({ pos: p.offset + (c.when - p.when), hz: c.hz }));
    });
    /* 最後まで回った 3 周（シークして始めた最初の周は、頭の位置が区間の頭と
       1px ぶん違いうるので、折り返してからの周で比べる）。 */
    const full = passes.slice(1);
    expect(full).toHaveLength(3);
    expectAhead(clicks);
    for (const pass of full) {
      /* 区間の端は 1px 単位なので、端ちょうどの拍は入っても入らなくてもよい。 */
      expect(pass.length).toBeGreaterThanOrEqual(7);
      expect(pass.length).toBeLessThanOrEqual(8);
      for (const c of pass) {
        /* 周ごとに予約し直しても、位置は毎回 0.25 秒の格子ちょうど（ずれが積もらない）。 */
        expectOnGrid(c.pos, 0.25);
        expect(c.pos).toBeGreaterThan(0.99);
        /* 区間の終わりより先は鳴らさない。 */
        expect(c.pos).toBeLessThan(3.01);
        expect(c.hz).toBe(Math.round(c.pos / 0.25) % 4 === 0 ? HI : LO);
      }
      /* 2 小節目の頭（2 秒）は必ず区間の中。 */
      expect(pass.filter((c) => c.hz === HI).map((c) => Math.round(c.pos))).toContain(2);
    }
    /* どの周も同じ拍が同じ位置で鳴る。 */
    expect(shape(full[1])).toBe(shape(full[0]));
    expect(shape(full[2])).toBe(shape(full[0]));
  });
}

test("再生中にテンポを変えると、次の拍から新しい間隔で鳴る", async ({ page }) => {
  await tapClicks(page);
  await load(page, [makeTone("click-tempo.wav", 440, 8)]);
  await key(page).click();
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect.poll(async () => (await liveClicks(page)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  /* 120 → 60。1 拍が 0.5 秒から 1 秒になり、小節の頭は 4 秒おきになる。 */
  await typeBpm(page, "60");
  await expect.poll(() => clockSec(page), { timeout: 15_000 }).toBeGreaterThan(5.3);
  await page.getByRole("button", { name: "一時停止", exact: true }).click();

  /* テンポを変えると再生位置は拍に付いて動き（#215）、再生は同じ拍から 1 回だけ予約し直す。
     変える前のクリックは最初の予約、変えた後は 2 つ目の予約からタイムライン上の位置を出す。 */
  const ps = await plays(page);
  expect(ps).toHaveLength(2);
  const all = await liveClicks(page);
  const before = all.filter((c) => c.when < ps[1].when).map((c) => ({ pos: ps[0].offset + (c.when - ps[0].when), hz: c.hz }));
  const after = all.filter((c) => c.when >= ps[1].when).map((c) => ({ pos: ps[1].offset + (c.when - ps[1].when), hz: c.hz }));
  expect(before.length).toBeGreaterThanOrEqual(2);
  expect(after.length).toBeGreaterThanOrEqual(3);
  /* 変える前は 0.5 秒おき。 */
  for (const [i, c] of before.entries()) {
    expect(c.pos).toBeCloseTo(i * 0.5, 6);
    expect(c.hz).toBe(i % 4 === 0 ? HI : LO);
  }
  /* 変えた後は 60BPM の格子（整数秒）に、抜けも重なりも無く 1 秒おき。小節の頭（4 秒おき）
     だけ高い。 */
  for (const [i, c] of after.entries()) {
    expectOnGrid(c.pos, 1);
    expect(c.hz).toBe(Math.round(c.pos) % 4 === 0 ? HI : LO);
    if (i > 0) expect(c.pos - after[i - 1].pos).toBeCloseTo(1, 6);
  }
  expect(after.find((c) => Math.round(c.pos) === 4)?.hz).toBe(HI);
  /* 「次の拍から」: 鳴らし直した位置から 1 拍以内に最初のクリックが来る。 */
  expect(after[0].pos - ps[1].offset).toBeLessThanOrEqual(1 + 1e-6);
  /* 同じ拍を 2 回鳴らさない: 変えた後の最初の拍は、変える前の最後の拍（0.5 秒＝1 拍）より先。 */
  expect(Math.round(after[0].pos)).toBeGreaterThan(Math.round(before[before.length - 1].pos / 0.5));
});

test("ON のまま書き出した WAV にクリックは入らず、メーターにも乗らない", async ({ page }) => {
  await tapClicks(page);
  /* 0Hz＝無音のトラック。クリックが混ざれば、そのぶんだけが音になる。 */
  await load(page, [makeTone("silence.wav", 0, 3)]);
  await key(page).click();
  await page.getByRole("button", { name: "再生", exact: true }).click();
  /* 鳴っている最中に、マスターのメーターは振れない（出力へ直に繋いでいる）。 */
  expect(await peakMeter(page, 1200)).toBe(0);
  expect((await liveClicks(page)).length).toBeGreaterThanOrEqual(2);

  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 30_000 });
  const path = await (await download).path();
  if (!path) throw new Error("download path unavailable");
  expect(wavWindowPeak(path, 0, 3)).toBe(0);
});

test("ON / OFF と音量はリロードしても、新規プロジェクトでも残る", async ({ page }) => {
  await expect(key(page)).toHaveAttribute("aria-pressed", "false");
  /* トラックが無くても押せる。 */
  await expect(key(page)).toBeEnabled();
  await key(page).click();
  await expect(key(page)).toHaveAttribute("aria-pressed", "true");

  /* 音量は右クリックのメニュー。既定は「中」。 */
  await key(page).click({ button: "right" });
  const list = page.getByTestId("metronome-menu");
  await expect(list.getByRole("menuitemradio")).toHaveText([/音量 小$/, /音量 中$/, /音量 大$/]);
  await expect(list.getByRole("menuitemradio", { name: "音量 中" })).toHaveAttribute("aria-checked", "true");
  await list.getByRole("menuitemradio", { name: "音量 大" }).click();
  await expect(list).toHaveCount(0);
  /* 右クリックでは ON / OFF は変わらない。 */
  await expect(key(page)).toHaveAttribute("aria-pressed", "true");

  await page.reload();
  await expect(key(page)).toHaveAttribute("aria-pressed", "true");
  await key(page).click({ button: "right" });
  await expect(list.getByRole("menuitemradio", { name: "音量 大" })).toHaveAttribute("aria-checked", "true");
  await expect(list.getByRole("menuitemradio", { name: "音量 中" })).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);

  /* 端末の設定なので、新規プロジェクトでは戻さない。 */
  await load(page, [makeTone("keep.wav", 440, 1)]);
  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "新規プロジェクト");
  await expect(page.getByTestId("log")).toContainText("新規プロジェクトを始めました");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await expect(key(page)).toHaveAttribute("aria-pressed", "true");
  await key(page).click({ button: "right" });
  await expect(list.getByRole("menuitemradio", { name: "音量 大" })).toHaveAttribute("aria-checked", "true");
});

test("K で切り替わる。文字を打つ欄と修飾キーつきでは切り替わらない", async ({ page }) => {
  await ready(page);
  await expect(key(page)).toHaveAttribute("title", /\(K\)/);
  await page.keyboard.press("k");
  await expect(key(page)).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("k");
  await expect(key(page)).toHaveAttribute("aria-pressed", "false");
  /* Shift を押しながらの大文字や Ctrl+K は横取りしない。 */
  await page.keyboard.press("Shift+K");
  await page.keyboard.press("Control+k");
  await expect(key(page)).toHaveAttribute("aria-pressed", "false");

  /* テンポの欄に入っている間は、欄のキー入力。 */
  await page.getByTestId("bpm").click();
  await page.keyboard.press("k");
  await expect(key(page)).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Escape");

  /* ボタンにフォーカスがあるときの Space は再生（#151）で、ON / OFF は Enter。 */
  await key(page).focus();
  await page.keyboard.press("Enter");
  await expect(key(page)).toHaveAttribute("aria-pressed", "true");
});

test("音量のメニューはキーボードだけで開いて選べる", async ({ page }) => {
  await tapClicks(page);
  const list = page.getByTestId("metronome-menu");
  await expect(key(page)).toHaveAttribute("aria-haspopup", "menu");
  await expect(key(page)).toHaveAttribute("aria-expanded", "false");
  await key(page).focus();
  await page.keyboard.press("Shift+F10");
  await expect(list).toBeVisible();
  await expect(key(page)).toHaveAttribute("aria-expanded", "true");
  /* いまの音量の項目にフォーカスが入る。 */
  await expect(list.getByRole("menuitemradio", { name: "音量 中" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(list.getByRole("menuitemradio", { name: "音量 小" })).toBeFocused();
  /* 項目の上の K はメニューのもので、ON / OFF にしない。 */
  await page.keyboard.press("k");
  await page.keyboard.press("Enter");
  await expect(list).toHaveCount(0);
  await expect(key(page)).toBeFocused();
  await expect(key(page)).toHaveAttribute("aria-pressed", "false");
  /* 選んだ大きさが分かるよう、その場で 1 つ鳴る。 */
  expect((await liveClicks(page)).length).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem("prism-river.metronome-vol"))).toBe("0.2");

  /* ContextMenu キーでも開き、Escape でボタンへ戻る。 */
  await page.keyboard.press("ContextMenu");
  await expect(list.getByRole("menuitemradio", { name: "音量 小" })).toBeFocused();
  await page.keyboard.press("End");
  await expect(list.getByRole("menuitemradio", { name: "音量 大" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(key(page)).toBeFocused();
  /* メニューの外を押しても閉じる。 */
  await page.keyboard.press("Shift+F10");
  await expect(list).toBeVisible();
  await page.getByTestId("log").click();
  await expect(list).toHaveCount(0);
});

test("トラックが 0 本でも、録音中はクリックが鳴る（最初の 1 本を録る）", async ({ page }) => {
  await tapClicks(page);
  await key(page).click();
  await expect(key(page)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("track-head")).toHaveCount(0);

  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");
  await expect.poll(async () => (await liveClicks(page)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(5);
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();

  const clicks = await liveClicks(page);
  /* 再生するものが無いので、再生の予約は 1 つも無い。それでも拍は進む。 */
  expect(await plays(page)).toHaveLength(0);
  /* テイクは 0 秒に置かれるので、最初のクリックが 1 小節目の頭。以後 0.5 秒おき。 */
  for (const [i, c] of clicks.entries()) {
    expect(c.when - clicks[0].when).toBeCloseTo(i * 0.5, 6);
    expect(c.hz).toBe(i % 4 === 0 ? HI : LO);
  }
  /* 1 拍目は録り始めた瞬間なので、積む時点で少しだけ過去（すぐ鳴る）。それでも
     落とさず、遅れは猶予（50ms）の内。2 拍目からは先読みで積めている。 */
  expect(clicks[0].late).toBeLessThanOrEqual(0.05);
  expectAhead(clicks.slice(1));

  /* 止めたら鳴りやみ、録ったものは 0 秒に置かれる。 */
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await page.waitForTimeout(700);
  expect((await liveClicks(page)).length).toBe(clicks.length);
  const left = await page.getByTestId("clip").evaluate((e) => Number.parseFloat((e as HTMLElement).style.left) || 0);
  expect(left).toBe(0);
});

/* #233: ♪（MIDI キーボードの録音）だけのあいだは、再生も時計も無いのでクリックが
   鳴らなかった。♪ も ● と同じく、鳴らすものが無ければ録音の時計で進む。 */
test("トラックが 0 本でも、♪ の録音中はクリックが鳴り、止めると鳴りやむ", async ({ page }) => {
  await tapClicks(page);
  await fakeMidi(page);
  await ready(page);
  await key(page).click();
  await expect(key(page)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("track-head")).toHaveCount(0);

  await page.getByRole("button", { name: "MIDI キーボードから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中");
  await expect.poll(async () => (await liveClicks(page)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(5);
  /* 時計も同じ時計で進む（#232 と同じ 1 つの時計）。 */
  expect(await clockSec(page)).toBeGreaterThan(1.5);
  await page.evaluate(() => window.midiFire?.([0x90, 60, 100]));
  await page.getByRole("button", { name: "MIDI 録音を停止", exact: true }).click();

  const clicks = await liveClicks(page);
  /* 鳴らすものが無いので、再生の予約は 1 つも無い。それでも 0.5 秒おき（120BPM）に
     拍が進み、小節の頭だけ高い。 */
  expect(await plays(page)).toHaveLength(0);
  for (const [i, c] of clicks.entries()) {
    expect(c.when - clicks[0].when).toBeCloseTo(i * 0.5, 6);
    expect(c.hz).toBe(i % 4 === 0 ? HI : LO);
  }
  expect(clicks[0].late).toBeLessThanOrEqual(0.05);
  expectAhead(clicks.slice(1));

  /* 止めたら鳴りやみ、時計は録り始めた位置（頭）へ戻る。録ったものは 0 秒に置かれる。 */
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("clock-pos")).toHaveText("00:00.00");
  await page.waitForTimeout(700);
  expect((await liveClicks(page)).length).toBe(clicks.length);
  const left = await page.getByTestId("clip").evaluate((e) => Number.parseFloat((e as HTMLElement).style.left) || 0);
  expect(left).toBe(0);
});

test("♪ で録り始めると再生も始まり、クリックは再生と同じ時計の小節線に載る。止めると両方止まる", async ({ page }) => {
  await tapClicks(page);
  await fakeMidi(page);
  await ready(page);
  await load(page, [makeTone("click-base.wav", 440, 8)]);
  await key(page).click();
  /* 1.25 秒（2 拍目と 3 拍目の間）から録る。 */
  await page.getByTestId("ruler").click({ position: { x: 87.5, y: 8 } });
  await expect(page.getByTestId("clock-pos")).toHaveText("00:01.25");

  await page.getByRole("button", { name: "MIDI キーボードから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中");
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  await expect.poll(async () => (await liveClicks(page)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(4);
  await page.getByRole("button", { name: "MIDI 録音を停止", exact: true }).click();
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();

  const [p] = await plays(page);
  expect(p.offset).toBeCloseTo(1.25, 6);
  const clicks = await liveClicks(page);
  const pos = clicks.map((c) => p.offset + (c.when - p.when));
  /* 最初のクリックは 1.5 秒（2 小節目に入る手前の 4 拍目）。以後 0.5 秒おき。 */
  expect(pos[0]).toBeCloseTo(1.5, 6);
  for (const x of pos) expectOnGrid(x, 0.5);
  expect(clicks[1].hz).toBe(HI);

  await page.waitForTimeout(700);
  expect((await liveClicks(page)).length).toBe(clicks.length);
  await expect(page.getByTestId("track-head")).toHaveCount(1);
});

/* #232: 録音だけのあいだも、時計はクリックと同じ時計で進む。クリックは鳴っているのに
   時計が 00:00.00 のままだと、何小節録ったかが見えない。 */
test("トラックが 0 本の録音中、時計はクリックの拍と同じ所を指す", async ({ page }) => {
  await tapClicks(page);
  await key(page).click();
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");
  await expect.poll(async () => (await liveClicks(page)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(5);

  /* 何フレームか、時計の表示とそのときのオーディオ時計を並べて取る。 */
  const seen = await page.evaluate(
    () =>
      new Promise<{ t: string; now: number }[]>((resolve) => {
        const ctx = (window as unknown as Tap).metroCtx;
        const clock = document.querySelector<HTMLElement>("[data-testid=clock-pos]");
        if (!ctx || !clock) throw new Error("clock / ctx not found");
        const out: { t: string; now: number }[] = [];
        const step = () => {
          out.push({ t: clock.textContent ?? "", now: ctx.currentTime });
          if (out.length < 20) requestAnimationFrame(step);
          else resolve(out);
        };
        requestAnimationFrame(step);
      }),
  );
  const clicks = await liveClicks(page);
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });

  /* 最初のクリックは 0 秒（1 小節目の頭）。時計がそこから数えた秒を指していれば、
     時計の拍とクリックの拍は一致する。フレームと表示の 1/100 秒ぶんだけ許す。 */
  const zero = clicks[0].when;
  for (const s of seen) {
    const [m, sec] = s.t.split(":");
    const shown = Number(m) * 60 + Number(sec);
    expect(shown, JSON.stringify(s)).toBeGreaterThan(1.5);
    expect(Math.abs(shown - (s.now - zero)), JSON.stringify(s)).toBeLessThan(0.05);
  }
});

test("録音中に再生が曲の終わりを越えても、同じ間隔のまま鳴り続ける", async ({ page }) => {
  await tapClicks(page);
  await load(page, [makeTone("short.wav", 440, 1.2)]);
  await key(page).click();
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音は続いています", { timeout: 10_000 });
  await expect.poll(async () => (await liveClicks(page)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(6);
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });

  /* 曲は 1.2 秒で終わるが、拍は 0 / 0.5 / 1 / 1.5 / 2 … と途切れず続く。 */
  const [p] = await plays(page);
  const clicks = await liveClicks(page);
  for (const [i, c] of clicks.entries()) {
    expect(p.offset + (c.when - p.when)).toBeCloseTo(i * 0.5, 6);
    expect(c.hz).toBe(i % 4 === 0 ? HI : LO);
  }
});

/* 回帰: 折り返しは halt → play と続けて状態を変える。その間の「再生していない
   録音中」を見て積むと、区間の終わりちょうどの拍（次の周の頭と同じ拍なので鳴らさない
   はずのもの）が録音の時計で積まれ、周の頭のクリックの 60ms 手前で余計に鳴った。 */
test("ループしながら録音しても、折り返しで余計なクリックが鳴らない", async ({ page }) => {
  test.setTimeout(60_000);
  await tapClicks(page);
  await load(page, [makeTone("click-cycle.wav", 440, 6)]);
  /* 240BPM・1〜3 秒＝小節線に乗った 2 小節。区間の終わり（3 秒）が小節の頭。 */
  await typeBpm(page, "240");
  const r = await page.getByTestId("ruler").boundingBox();
  if (!r) throw new Error("ruler not found");
  await page.mouse.move(r.x + 70, r.y + r.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.x + 210, r.y + r.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByTestId("log")).toContainText("ループ範囲: 1.00s – 3.00s");
  await page.mouse.click(r.x + 70, r.y + r.height / 2);
  await key(page).click();

  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");
  /* 再生の予約が 6 回＝5 回折り返した所で止める。 */
  await expect.poll(async () => (await plays(page)).length, { timeout: 40_000 }).toBeGreaterThanOrEqual(6);
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();

  const clicks = await liveClicks(page);
  expect(clicks.length).toBeGreaterThanOrEqual(5 * 7);
  /* 鳴ったクリックは、どの 2 つも 1 拍（0.25 秒）より近くない。折り返しをまたぐ所は
     予約し直すぶんだけ空くので、1 拍より長くなる。 */
  const gaps = clicks.slice(1).map((c, i) => c.when - clicks[i].when);
  expect(Math.min(...gaps)).toBeGreaterThan(0.25 - 1e-6);
  /* 折り返しでも遅れて鳴ったものは無い（余計な 1 つは、過去の時刻で積まれていた）。 */
  expectAhead(clicks);
});

test("メトロノームが OFF でも、録音中に音量を選んだときは試しの音を鳴らさない", async ({ page }) => {
  await tapClicks(page);
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");
  await key(page).click({ button: "right" });
  await page.getByTestId("metronome-menu").getByRole("menuitemradio", { name: "音量 大" }).click();
  await page.waitForTimeout(300);
  /* 鳴らすとテイクに回り込む。OFF なので拍も鳴っていない。 */
  expect(await page.evaluate(() => (window as unknown as Tap).metroClicks.length)).toBe(0);
  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  /* 止まっていれば鳴る。 */
  await key(page).click({ button: "right" });
  await page.getByTestId("metronome-menu").getByRole("menuitemradio", { name: "音量 小" }).click();
  await expect.poll(async () => (await liveClicks(page)).length).toBe(1);
});

/* #215: テンポを変えると再生位置は拍に付いて動く。クリックも、変えた後の位置から
   新しいテンポの格子（0 秒から数える）で積み直す。 */
for (const withDrums of [false, true]) {
  test(`再生中にテンポを変えても、クリックは新しい格子に乗り、小節の頭だけ高い${withDrums ? "（ドラムの作り直しあり）" : ""}（#215）`, async ({ page }) => {
    await tapClicks(page);
    await load(page, [makeTone("click-tempo.wav", 440, 12)]);
    if (withDrums) {
      await menu(page, "追加", "ドラムを追加");
      await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
    }
    await key(page).click();
    await expect(key(page)).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "再生", exact: true }).click();
    await expect.poll(async () => (await liveClicks(page)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(3);
    const startedWith = (await plays(page)).length;

    /* 120 → 240。位置は半分の秒へ移り、拍は 0.25 秒おきになる。 */
    await typeBpm(page, "240");
    await expect.poll(async () => (await plays(page)).length, { timeout: 10_000 }).toBeGreaterThan(startedWith);
    const before = (await liveClicks(page)).length;
    await expect.poll(async () => (await liveClicks(page)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(before + 9);
    await page.getByRole("button", { name: "一時停止", exact: true }).click();

    const all = await plays(page);
    const first = all[0];
    const last = all.at(-1);
    if (!last) throw new Error("no playback");
    /* 組み直しは 1 回（トラックの本数ぶんだけ鳴らし直す）。 */
    expect(all.length).toBe(startedWith * 2);
    const clicks = await liveClicks(page);
    /* 変える前: 120BPM の格子。 */
    const old = clicks.filter((c) => c.when < last.when - 0.5);
    expect(old.length).toBeGreaterThanOrEqual(2);
    for (const c of old) expectOnGrid(first.offset + (c.when - first.when), 0.5);
    /* 変えた後: 240BPM の格子（0 秒から数える）。小節の頭（4 拍ごと）だけ高い。 */
    const fresh = clicks.filter((c) => c.when >= last.when - 1e-6);
    expect(fresh.length).toBeGreaterThanOrEqual(8);
    const pos = fresh.map((c) => last.offset + (c.when - last.when));
    for (const [i, x] of pos.entries()) {
      expectOnGrid(x, 0.25);
      expect(fresh[i].hz).toBe(Math.round(x / 0.25) % 4 === 0 ? HI : LO);
      /* 抜けも重なりも無い: 隣とはちょうど 1 拍。 */
      if (i > 0) expect(x - pos[i - 1]).toBeCloseTo(0.25, 6);
    }
    /* 全体を通しても、同じ拍が 2 回鳴っていない（120BPM の半拍より近いクリックは無い）。 */
    for (let i = 1; i < clicks.length; i++) expect(clicks[i].when - clicks[i - 1].when).toBeGreaterThan(0.1);
  });
}
