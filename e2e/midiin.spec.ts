import {
  expect,
  failNextRender,
  fakeMidi,
  load,
  makeTone,
  menu,
  savedProject,
  savedSourceText,
  setTempo,
  setTimeSig,
  stallRenders,
  test,
  wavWindowPeak,
  type Page,
} from "./helpers";

/**
 * #56: MIDI 実機入力。実機は CI に無いので、`navigator.requestMIDIAccess` を
 * フェイクに差し替えて note on/off を流し込む（`fakeMidi`。`export.spec.ts` が
 * `window.claude` を差し替えているのと同じ流儀）。実機との突き合わせは
 * README の対応表（#22 / #23 の並び）で追う。
 */

test("MIDI キーボードで弾いて録るとトラックになり、弾いた音程で鳴る", async ({ page }) => {
  await fakeMidi(page);

  await page.getByRole("button", { name: "MIDI キーボードから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中（入力: Fake Keys）");

  /* A4 (440Hz) を約0.5秒弾く。受信カウントが出ることも確かめる。 */
  await page.evaluate(() => window.midiFire?.([0x90, 69, 100]));
  await expect(page.getByTestId("log")).toContainText("受信 1音");
  await page.waitForTimeout(500);
  await page.evaluate(() => window.midiFire?.([0x80, 69, 0]));

  await page.getByRole("button", { name: "MIDI 録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("track-head")).toContainText("MIDI 録音 1");
  await expect(page.getByTestId("log")).toContainText("MIDI 録音 1 — 1音");
  await expect(page.getByTestId("clip")).toHaveCount(1);

  /* 弾いた音程で実際に鳴る: 書き出した WAV にトーンのピークが立つ。 */
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "WAV で書き出す");
  await expect(page.getByTestId("log")).toContainText("書き出しました", { timeout: 15_000 });
  const file = await (await download).path();
  if (!file) throw new Error("download path unavailable");
  expect(wavWindowPeak(file, 0, 10)).toBeGreaterThan(3000);
});

test("MIDI 録音は保存 → リロード → 復元で戻る", async ({ page }) => {
  await fakeMidi(page);
  await page.getByRole("button", { name: "MIDI キーボードから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中");
  await page.evaluate(() => window.midiFire?.([0x90, 60, 100]));
  await page.waitForTimeout(200);
  await page.evaluate(() => window.midiFire?.([0x80, 60, 0]));
  await page.getByRole("button", { name: "MIDI 録音を停止", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });

  /* srcBytes のノート列 JSON から再レンダーされて戻る。 */
  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを保存しました");
  await page.reload();
  /* リロードすると自動で戻る（#80）。 */
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("track-head")).toContainText("MIDI 録音 1");
});

test("何も弾かずに停止するとトラックは作らない", async ({ page }) => {
  await fakeMidi(page);
  await page.getByRole("button", { name: "MIDI キーボードから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中");
  await page.getByRole("button", { name: "MIDI 録音を停止", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("トラックは作りません");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
});

test("MIDI の権限が拒否されたら分かるメッセージが出る", async ({ page }) => {
  await page.addInitScript(() => {
    (navigator as { requestMIDIAccess?: unknown }).requestMIDIAccess = () =>
      Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
  });
  await page.goto("/");
  await page.getByRole("button", { name: "MIDI キーボードから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("MIDI の使用が許可されませんでした");
  /* 録音状態にはならず、ボタンは再試行できる姿のまま。 */
  await expect(
    page.getByRole("button", { name: "MIDI キーボードから録音", exact: true }),
  ).toBeVisible();
});

test("Web MIDI 非対応ブラウザでは分かる文言で伝える", async ({ page }) => {
  /* 非対応ブラウザ（Safari 相当）。 */
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "requestMIDIAccess", { value: undefined, configurable: true });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "MIDI キーボードから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("Web MIDI API に対応していません");
});

test("MIDI 入力デバイスが無いときは繋いでからと伝える", async ({ page }) => {
  await page.addInitScript(() => {
    (navigator as { requestMIDIAccess?: unknown }).requestMIDIAccess = () =>
      Promise.resolve({ inputs: new Map() });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "MIDI キーボードから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 入力デバイスが見つかりませんでした");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
});

test("MIDI許可待ちの連打は1要求になり、拒否後の再試行と停止で購読が残らない", async ({ page }) => {
  await fakeMidi(page);
  await page.evaluate(() => {
    const request = navigator.requestMIDIAccess.bind(navigator);
    let attempts = 0;
    navigator.requestMIDIAccess = async () => {
      const attempt = ++attempts;
      document.documentElement.dataset.midiRequests = String(attempt);
      await new Promise<void>(resolve => window.addEventListener("answer-midi", () => resolve(), { once: true }));
      if (attempt === 1) throw new DOMException("denied", "NotAllowedError");
      return request();
    };
  });
  const start = page.getByRole("button", { name: "MIDI キーボードから録音", exact: true });
  const answer = () => page.evaluate(() => window.dispatchEvent(new Event("answer-midi")));
  await start.dblclick();
  await expect(page.locator("html")).toHaveAttribute("data-midi-requests", "1");
  await answer();
  await expect(page.getByTestId("log")).toContainText("許可されませんでした");
  await start.dblclick();
  await expect(page.locator("html")).toHaveAttribute("data-midi-requests", "2");
  await answer();
  const stop = page.getByRole("button", { name: "MIDI 録音を停止", exact: true });
  await expect(stop).toBeVisible();
  expect(await page.evaluate(() => window.midiListenerCount?.())).toBe(1);
  await stop.click();
  await expect(start).toBeEnabled();
  expect(await page.evaluate(() => window.midiListenerCount?.())).toBe(0);
});

/* ── ♪ も再生と一緒に動く（#233） ─────────────────────────────────────── */

type Played = { when: number; offset: number };
type Tap = Window & { plays: Played[]; playCtx?: AudioContext };

const midiKey = (page: Page) => page.getByRole("button", { name: "MIDI キーボードから録音", exact: true });
const midiStop = (page: Page) => page.getByRole("button", { name: "MIDI 録音を停止", exact: true });

/**
 * トラックの `AudioBufferSourceNode.start(when, offset)` を記録する（metronome.spec と
 * 同じやり方）。その対応（オーディオ時計 when ＝ タイムライン offset）から、
 * 「タイムラインの何秒が鳴る時刻」を出して、その時刻ちょうどに弾く。
 */
async function tapPlays(page: Page) {
  await page.addInitScript(() => {
    const plays: { when: number; offset: number }[] = [];
    Object.assign(window, { plays });
    const play = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0, ...rest) {
      if (this.context instanceof AudioContext) {
        Object.assign(window, { playCtx: this.context });
        plays.push({ when, offset });
      }
      return play.call(this, when, offset, ...rest);
    };
  });
}

const plays = (page: Page): Promise<Played[]> => page.evaluate(() => (window as unknown as Tap).plays);

/**
 * オーディオ時計が `when` に来たら、その時刻に弾いたものとして 1 メッセージ流す。
 * 受信時刻（performance.now() の時間軸）は、流す瞬間に読んだ 2 つの時計の差で `when` に
 * 合わせる。
 */
async function fireAt(page: Page, when: number, data: number[]) {
  await page.evaluate(
    ([at, msg]) =>
      new Promise<void>((done) => {
        const ctx = (window as unknown as Tap).playCtx;
        if (!ctx) throw new Error("audio context not captured");
        const step = () => {
          if (ctx.currentTime < at) {
            setTimeout(step, 1);
            return;
          }
          window.midiFire?.(msg, performance.now() - (ctx.currentTime - at) * 1000);
          done();
        };
        step();
      }),
    [when, data] as const,
  );
}

/** タイムラインの `pos` 秒で `midi` を `len` 秒弾く。`p` はその周の再生の予約。 */
async function playNote(page: Page, p: Played, pos: number, midi: number, len = 0.2) {
  await fireAt(page, p.when + (pos - p.offset), [0x90, midi, 100]);
  await fireAt(page, p.when + (pos - p.offset) + len, [0x80, midi, 0]);
}

/** 自動保存から、MIDI 録音（`index` 番のトラック）の置き場所とノートの頭（秒）を読む。 */
async function savedTake(page: Page, index: number) {
  await expect.poll(async () => (await savedProject(page))?.tracks.length ?? 0, { timeout: 10_000 }).toBe(index + 1);
  const meta = await savedProject(page);
  const json = await savedSourceText(page, index);
  const notes = (JSON.parse(json ?? "{}") as { notes: { startSec: number; midi: number }[] }).notes;
  return { offset: meta?.tracks[index].offset ?? Number.NaN, notes };
}

/** 時計（00:01.23）を秒で読む。 */
async function clockSec(page: Page): Promise<number> {
  const t = (await page.getByTestId("clock-pos").textContent()) ?? "00:00.00";
  const [m, sec] = t.split(":");
  return Number(m) * 60 + Number(sec);
}

test("♪ を押すと現在位置から再生も始まり、もう一度押すと録音と再生が止まる", async ({ page }) => {
  await fakeMidi(page);
  await load(page, [makeTone("backing.wav", 440, 8)]);
  await page.getByTestId("ruler").click({ position: { x: 70, y: 8 } });
  await expect(page.getByTestId("clock-pos")).toHaveText("00:01.00");

  await midiKey(page).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中（入力: Fake Keys）");
  /* ● と同じく再生も始まっている。 */
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  await expect.poll(() => clockSec(page)).toBeGreaterThan(1.3);
  await page.evaluate(() => window.midiFire?.([0x90, 60, 100]));
  await page.waitForTimeout(200);
  await page.evaluate(() => window.midiFire?.([0x80, 60, 0]));

  await midiStop(page).click();
  /* 録音も再生も止まり、位置は止めた所に残る（● と同じ・#147）。 */
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
  const stopped = await clockSec(page);
  expect(stopped).toBeGreaterThan(1.3);
  await page.waitForTimeout(300);
  expect(await clockSec(page)).toBe(stopped);
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  /* 録り始めた位置（1 秒＝70px）に置かれる。 */
  await expect(page.getByTestId("clip").nth(1)).toHaveCSS("left", "70px");
});

test("3 小節目から ♪ で録ると、テイクは 3 小節目に置かれ、弾いた拍にノートが載る（90BPM・3/4）", async ({ page }) => {
  await tapPlays(page);
  await fakeMidi(page);
  await load(page, [makeTone("backing.wav", 440, 10)]);
  /* 90BPM の 3/4 は 1 拍 2/3 秒・1 小節 2 秒。3 小節目の頭は 4 秒（280px）。 */
  await setTempo(page, 90);
  await setTimeSig(page, 3, 4);
  await page.getByTestId("ruler").click({ position: { x: 280, y: 8 } });
  await expect(page.getByTestId("clock-pos")).toHaveText("00:04.00");

  await midiKey(page).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中（入力: Fake Keys）");
  const [p] = await plays(page);
  expect(p.offset).toBeCloseTo(4, 6);
  const beat = 2 / 3;
  /* 3 小節目 1 拍目・3 小節目 2 拍目・4 小節目 1 拍目・4 小節目 3 拍目。 */
  const beats = [0, 1, 3, 5];
  /* 拍の時刻を待って 1 つずつ弾くので、順に待つ。 */
  // oxlint-disable-next-line no-await-in-loop
  for (const [i, b] of beats.entries()) await playNote(page, p, 4 + b * beat, 60 + i);
  await midiStop(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  await expect(page.getByTestId("clip").nth(1)).toHaveCSS("left", "280px");

  const take = await savedTake(page, 1);
  expect(take.offset).toBeCloseTo(4, 6);
  /* 2 つの時計（オーディオ時計と受信時刻）を読み合わせた誤差だけ許す。 */
  expect(take.notes.map((n) => n.midi)).toEqual([60, 61, 62, 63]);
  for (const [i, b] of beats.entries()) {
    expect(Math.abs(take.notes[i].startSec - b * beat), JSON.stringify(take.notes[i])).toBeLessThan(0.03);
  }
});

test("ループを回しながら ♪ で録ると、周ごとに弾いた音は区間の同じ位置に重ねて置かれる", async ({ page }) => {
  await tapPlays(page);
  await fakeMidi(page);
  await load(page, [makeTone("backing.wav", 440, 8)]);
  /* 区間 1〜3 秒（cycle.spec と同じ）。区間の頭から録る。 */
  const ruler = await page.getByTestId("ruler").boundingBox();
  if (!ruler) throw new Error("ruler not found");
  await page.mouse.move(ruler.x + 70, ruler.y + 8);
  await page.mouse.down();
  await page.mouse.move(ruler.x + 210, ruler.y + 8, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByTestId("loop-zone")).toBeVisible();
  await page.getByTestId("ruler").click({ position: { x: 70, y: 8 } });

  await midiKey(page).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中");
  const [first] = await plays(page);
  await playNote(page, first, 1.5, 60);
  /* 2 周目（折り返して区間の頭からもう一度鳴らした予約）。 */
  await expect.poll(async () => (await plays(page)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  const second = (await plays(page))[1];
  expect(second.offset).toBeCloseTo(1, 6);
  await playNote(page, second, 1.5, 64);
  await playNote(page, second, 2.5, 67);
  await midiStop(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });

  /* 1 本のテイクに、1 周目の 60 と 2 周目の 64 が同じ 1.5 秒に載る。 */
  const take = await savedTake(page, 1);
  expect(take.offset).toBeCloseTo(1, 6);
  /* 60 と 64 はほぼ同じ時刻なので、並び順は数 ms の差で入れ替わる。音程で引く。 */
  const at = (midi: number) => take.notes.find((n) => n.midi === midi)?.startSec ?? Number.NaN;
  expect(take.notes).toHaveLength(3);
  expect(Math.abs(at(60) - 0.5)).toBeLessThan(0.03);
  expect(Math.abs(at(64) - 0.5)).toBeLessThan(0.03);
  expect(Math.abs(at(67) - 1.5)).toBeLessThan(0.03);
});

test("♪ の録音中はテンポと拍子を変えられず、トラックになったら戻る", async ({ page }) => {
  await fakeMidi(page);
  await midiKey(page).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中");
  await expect(page.getByTestId("bpm")).toBeDisabled();
  await expect(page.getByTestId("timesig")).toBeDisabled();
  await page.evaluate(() => window.midiFire?.([0x90, 60, 100]));
  await page.waitForTimeout(100);
  await midiStop(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("bpm")).toBeEnabled();
  await expect(page.getByTestId("timesig")).toBeEnabled();
});

test("● と ♪ を一緒に録れる。♪ を止めても ● の録音と再生は続く", async ({ page }) => {
  await fakeMidi(page);
  await load(page, [makeTone("backing.wav", 440, 8)]);
  await page.getByRole("button", { name: "マイクから録音", exact: true }).click();
  await expect(page.getByTestId("log")).toContainText("録音中");
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  await page.waitForTimeout(300);
  const before = await clockSec(page);
  /* ♪ を足しても再生は頭から始め直さない。 */
  await midiKey(page).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中");
  expect(await clockSec(page)).toBeGreaterThanOrEqual(before);
  await page.evaluate(() => window.midiFire?.([0x90, 60, 100]));
  await page.waitForTimeout(200);
  await page.evaluate(() => window.midiFire?.([0x80, 60, 0]));

  await midiStop(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
  await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "録音を停止", exact: true })).toBeVisible();
  /* ♪ のテイクは ♪ を押した位置（0 秒より後）。 */
  const left = await page.getByTestId("clip").nth(1).evaluate((e) => Number.parseFloat((e as HTMLElement).style.left));
  expect(left).toBeGreaterThan(before * 70 - 1);

  await page.getByRole("button", { name: "録音を停止", exact: true }).click();
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
  await expect(page.getByTestId("track-head")).toHaveCount(3, { timeout: 10_000 });
});

test("停止（■）でも ♪ の録音と再生が止まる", async ({ page }) => {
  await fakeMidi(page);
  await load(page, [makeTone("backing.wav", 440, 8)]);
  await midiKey(page).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中");
  await page.evaluate(() => window.midiFire?.([0x90, 60, 100]));
  await page.waitForTimeout(200);
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(midiKey(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
  await expect(page.getByTestId("clock-pos")).toHaveText("00:00.00");
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });
});

test("トラックが 0 本の ♪ でも、プレイヘッドと時計が録音の時計で進む", async ({ page }) => {
  await fakeMidi(page);
  await midiKey(page).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中");
  /* 鳴らすものが無いので再生は始まらないが、プレイヘッドは出て進む（#232 と同じ）。 */
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
  await expect(page.getByTestId("needle")).toBeVisible();
  await expect.poll(() => clockSec(page), { timeout: 5000 }).toBeGreaterThan(1);
  const x = await page.getByTestId("needle").evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).m41);
  expect(x).toBeGreaterThan(70);
  await midiStop(page).click();
  await expect(page.getByTestId("clock-pos")).toHaveText("00:00.00");
});

test("再生が曲の終わりを越えても ♪ の録音は続き、その先で弾いた音は弾いた位置に載る", async ({ page }) => {
  await tapPlays(page);
  await fakeMidi(page);
  await load(page, [makeTone("short.wav", 440, 1)]);
  await midiKey(page).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中");
  const [p] = await plays(page);
  await expect(page.getByTestId("log")).toContainText("MIDI 録音は続いています", { timeout: 10_000 });
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
  /* 曲（1 秒）の先、2 秒で弾く。時計は飛ばずに進んでいる。 */
  await playNote(page, p, 2, 60);
  expect(await clockSec(page)).toBeGreaterThan(2);
  await midiStop(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });

  const take = await savedTake(page, 1);
  expect(take.offset).toBeCloseTo(0, 6);
  expect(Math.abs(take.notes[0].startSec - 2)).toBeLessThan(0.03);
});

test("再生中に ♪ で録りながらシークすると、シーク後に弾いた音はシーク先に載る", async ({ page }) => {
  await tapPlays(page);
  await fakeMidi(page);
  await load(page, [makeTone("backing.wav", 440, 10)]);
  await midiKey(page).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中");
  const [first] = await plays(page);
  await playNote(page, first, 0.5, 60);
  /* 6 秒（420px）へ。再生はそこから予約し直す。 */
  await page.getByTestId("ruler").click({ position: { x: 420, y: 8 } });
  await expect.poll(async () => (await plays(page)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  const after = (await plays(page))[1];
  expect(after.offset).toBeCloseTo(6, 6);
  await playNote(page, after, 6.5, 64);
  await midiStop(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(2, { timeout: 10_000 });

  const take = await savedTake(page, 1);
  expect(take.offset).toBeCloseTo(0, 6);
  expect(take.notes.map((n) => n.midi)).toEqual([60, 64]);
  expect(Math.abs(take.notes[0].startSec - 0.5)).toBeLessThan(0.03);
  expect(Math.abs(take.notes[1].startSec - 6.5)).toBeLessThan(0.03);
});

test("♪ のテイクをレンダーしている間も、テンポ・TAP・拍子は押せない", async ({ page }) => {
  await fakeMidi(page);
  await midiKey(page).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中");
  await page.evaluate(() => window.midiFire?.([0x90, 60, 100]));
  await page.waitForTimeout(100);
  await stallRenders(page, 2000);
  await midiStop(page).click();
  /* 録音は止まった（♪ は押せる姿）が、置く位置を秒で決めたテイクがまだ載っていない。 */
  await expect(midiKey(page)).toBeVisible();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音をレンダー中");
  await expect(page.getByTestId("bpm")).toBeDisabled();
  await expect(page.getByTestId("tap")).toBeDisabled();
  await expect(page.getByTestId("timesig")).toBeDisabled();
  await expect(page.getByTestId("track-head")).toHaveCount(0);

  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("bpm")).toBeEnabled();
  await expect(page.getByTestId("tap")).toBeEnabled();
  await expect(page.getByTestId("timesig")).toBeEnabled();
});

test("♪ のテイクのレンダーに失敗したら、分かる文言を出して次の録音ができる", async ({ page }) => {
  await fakeMidi(page);
  await midiKey(page).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中");
  await page.evaluate(() => window.midiFire?.([0x90, 60, 100]));
  await page.waitForTimeout(100);
  await failNextRender(page);
  await midiStop(page).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音をレンダーできませんでした");
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await expect(page.getByTestId("bpm")).toBeEnabled();

  /* 状態は片付いていて、もう一度録れる。 */
  await midiKey(page).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 録音中");
  await page.evaluate(() => window.midiFire?.([0x90, 62, 100]));
  await page.waitForTimeout(100);
  await midiStop(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
});

test("MIDI の許可待ちの間に停止を押すと、許可されても録音も再生も始めない", async ({ page }) => {
  await fakeMidi(page);
  await load(page, [makeTone("backing.wav", 440, 8)]);
  await page.evaluate(() => {
    const request = navigator.requestMIDIAccess.bind(navigator);
    navigator.requestMIDIAccess = async () => {
      await new Promise<void>((resolve) => window.addEventListener("answer-midi", () => resolve(), { once: true }));
      return request();
    };
  });
  await midiKey(page).click();
  await expect(page.getByTestId("log")).toContainText("MIDI 入力を準備しています");
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("answer-midi")));
  await expect(page.getByTestId("log")).toContainText("MIDI 録音を取り消しました");
  await expect(midiKey(page)).toBeEnabled();
  await expect(page.getByRole("button", { name: "再生", exact: true })).toBeVisible();
  await expect(page.getByTestId("clock-pos")).toHaveText("00:00.00");
  expect(await page.evaluate(() => window.midiListenerCount?.())).toBe(0);
});
