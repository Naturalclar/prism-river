import { encodeWavBytes } from "../src/lib/wav";
import { putBytes } from "./fixture";
import { expect, load, makeTone, meterSwing, setRange, test, type Page } from "./helpers";

/**
 * トラック別・バス別のレベルメーター（#242）。測るのはポスト（実際に出ていく音）だけで、
 * 録音中の入力レベルは録音先のトラック（新しいトラックなら仮のレーン）に出る。
 */

const MASTER = "[data-testid=meter-master]";
const bus = (id: string) => `[data-testid=meter-bus-${id}]`;
/** n 本目（0 始まり）のトラックヘッダのメーター。 */
const track = (n: number) => `[data-testid=track-head]:nth-child(${n + 1}) [data-testid=meter-track]`;

const play = (page: Page) => page.getByRole("button", { name: "再生", exact: true });
const pause = (page: Page) => page.getByRole("button", { name: "一時停止", exact: true });
const mic = (page: Page) => page.getByRole("button", { name: "マイクから録音", exact: true });
const stopRec = (page: Page) => page.getByRole("button", { name: "録音を停止", exact: true });

test("ソロにした 1 本のメーターだけが振れ、そのバスとマスターも振れる", async ({ page }) => {
  await load(page, [makeTone("m-a.wav", 440, 8), makeTone("m-b.wav", 330, 8)]);
  await page.getByRole("button", { name: "m-a をソロ", exact: true }).click();
  await page.getByTestId("track-head").first().getByTestId("bus-strings").click();

  /* 再生前はどれも振れていない（止まっている間は読まない）。 */
  expect(await meterSwing(page, track(0), 200)).toBe(0);

  await play(page).click();
  await expect(pause(page)).toBeVisible();
  await page.waitForTimeout(300);

  const [a, b, strings, winds, master] = await Promise.all([
    meterSwing(page, track(0), 800),
    meterSwing(page, track(1), 800),
    meterSwing(page, bus("strings"), 800),
    meterSwing(page, bus("winds"), 800),
    meterSwing(page, MASTER, 800),
  ]);
  /* 0.3 は −40dB。減衰トーン（頭で −3dB、0.5 秒ごとに鳴り直す）なら必ず超える。 */
  expect(a).toBeGreaterThan(0.3);
  expect(b).toBe(0);
  expect(strings).toBeGreaterThan(0.3);
  expect(winds).toBe(0);
  expect(master).toBeGreaterThan(0.3);

  /* 数字はリセットしてからの最大ピーク。鳴った側だけに入り、止めても残る。 */
  const reads = page.getByTestId("meter-read");
  await expect(reads.nth(0)).toHaveText(/^-\d+\.\d$/);
  await expect(reads.nth(1)).toHaveText("-∞");
  await pause(page).click();
  await expect(play(page)).toBeVisible();
  await expect(reads.nth(0)).toHaveText(/^-\d+\.\d$/);
  /* 止めたら帯は 0 に戻る。 */
  expect(await meterSwing(page, track(0), 200)).toBe(0);
  expect(await meterSwing(page, MASTER, 200)).toBe(0);
  /* 押すとリセット。ヘッダの中のボタンなので、押してもトラックの選択は変わらない。 */
  /* 読み上げの名前には、見えている数字がそのまま入る（帯は aria-hidden なので、ここが唯一の口）。 */
  const shown = (await reads.nth(0).textContent()) ?? "";
  await expect(reads.nth(0)).toHaveAttribute("aria-label", `m-a のピーク ${shown} dBFS。押すとリセット`);
  await reads.nth(0).click();
  await expect(reads.nth(0)).toHaveText("-∞");
  await expect(reads.nth(0)).toHaveAttribute("aria-label", "m-a のピーク -∞ dBFS。押すとリセット");
  await expect(page.getByTestId("track-head").first()).not.toHaveClass(/selected/);
});

test("ミュートしたトラックのメーターは振れない", async ({ page }) => {
  await load(page, [makeTone("mute-a.wav", 440, 8), makeTone("mute-b.wav", 330, 8)]);
  await play(page).click();
  await expect(pause(page)).toBeVisible();
  await page.waitForTimeout(300);
  expect(await meterSwing(page, track(0), 600)).toBeGreaterThan(0.3);

  await page.getByRole("button", { name: "mute-a をミュート", exact: true }).click();
  /* 窓（約 23ms）に残っているミュート前の音が抜けるのを待つ。 */
  await page.waitForTimeout(300);
  const [a, b] = await Promise.all([meterSwing(page, track(0), 600), meterSwing(page, track(1), 600)]);
  expect(a).toBe(0);
  expect(b).toBeGreaterThan(0.3);
});

test("マスターが 0dBFS を超えるとクリップの印が点き、止めても残り、押すと消える", async ({ page }) => {
  await load(page, [makeTone("hot.wav", 440, 8)]);
  const read = page.getByTestId("meter-master-read");
  const bars = page.locator(MASTER);

  await play(page).click();
  await expect(pause(page)).toBeVisible();
  /* 既定の音量（0.85）では頭のピークが 0.7 × 0.85 ≈ −4.5dBFS で、超えない。 */
  await expect(read).toHaveText(/^-\d+\.\d$/);
  await page.waitForTimeout(700);
  await expect(read).not.toHaveAttribute("data-clip");
  await expect(bars).not.toHaveAttribute("data-clip");

  /* トラック 1.4 × マスター 1.4 で、頭のピークは 0.7 × 1.96 ≈ +2.7dBFS。 */
  await setRange(page, 'input[aria-label="hot の音量"]', 1.4);
  await setRange(page, "#mVol", 1.4);
  await expect(read).toHaveAttribute("data-clip", "", { timeout: 5000 });
  await expect(bars).toHaveAttribute("data-clip", "");
  await expect(read).toHaveText(/^\+\d\.\d$/);
  await expect(read).toHaveAttribute("aria-label", /^マスター のピーク \+\d\.\d dBFS、クリップあり。押すとリセット/);
  /* トラックの出口（pan の後ろ）はマスター音量の手前なので、0.7 × 1.4 ≈ −0.2dBFS で超えない。 */
  await expect(page.getByTestId("meter-read")).not.toHaveAttribute("data-clip");

  /* 止めても残る。 */
  await pause(page).click();
  await expect(play(page)).toBeVisible();
  await expect(read).toHaveAttribute("data-clip", "");
  await expect(read).toHaveText(/^\+\d\.\d$/);

  /* 押すと消え、数字も戻る。数字だけでなく、帯の上を押しても効く（当たり判定は部品全体）。 */
  const box = await bars.boundingBox();
  if (!box) throw new Error("マスターのメーターが見つからない");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(read).not.toHaveAttribute("data-clip");
  await expect(bars).not.toHaveAttribute("data-clip");
  await expect(read).toHaveText("-∞");
});

test("新しいトラックへの録音中は、入力レベルが仮のレーンに出て、マスターには出ない", async ({ page }) => {
  await mic(page).click();
  await expect(page.getByTestId("rec-clip")).toBeVisible();
  const lane = "[data-testid=rec-lane] [data-testid=meter-rec]";
  await expect(page.locator(lane)).toBeVisible();

  /* フェイクマイクはビープを断続的に鳴らすので、1 回は入る長さで見る。 */
  const [input, master] = await Promise.all([meterSwing(page, lane, 2500), meterSwing(page, MASTER, 2500)]);
  expect(input).toBeGreaterThan(0.2);
  expect(master).toBe(0);

  await stopRec(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("meter-rec")).toHaveCount(0);
});

test("録り直し中は、入力レベルが録音先のトラックのメーターに出て、マスターには出ない", async ({ page }) => {
  await mic(page).click();
  await expect(page.getByTestId("rec-clip")).toBeVisible();
  await page.waitForTimeout(700);
  await stopRec(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("rec")).toHaveAttribute("title", /録音 1 に録り直す/);

  await mic(page).click();
  await expect(page.getByTestId("log")).toContainText("録音 1 に録り直し中");
  /* 録音先の前のテイクは鳴らさない（#164）ので、マスターへ出ていく音は無い。 */
  const [input, master] = await Promise.all([meterSwing(page, track(0), 2500), meterSwing(page, MASTER, 2500)]);
  expect(input).toBeGreaterThan(0.2);
  expect(master).toBe(0);
  /* ヘッダ列を開いている間は、レーンの側のメーターは出さない（同じ値が 2 か所に出る）。 */
  await expect(page.getByTestId("lane").getByTestId("meter-rec")).toBeHidden();

  /* ヘッダ列を畳むとヘッダのメーターが無くなるので、レーンに出す。 */
  await page.getByTestId("rack-fold").click();
  await expect(page.getByTestId("lane").getByTestId("meter-rec")).toBeVisible();
  expect(await meterSwing(page, "[data-testid=lane] [data-testid=meter-rec]", 2500)).toBeGreaterThan(0.2);

  await stopRec(page).click();
  await expect(page.getByTestId("rec-clip")).toHaveCount(0, { timeout: 10_000 });
});

/* 配線側の変更は routeTrack() の 1 行（pan.disconnect() で外れた枝の付け直し）だけ。
   そこが抜けると、バスを付け替えたトラック・消して戻したトラックのメーターだけが止まる。 */
test("再生中にバスを付け替えても、消して元に戻しても、トラックのメーターは振れ続ける", async ({ page }) => {
  await load(page, [makeTone("tap-a.wav", 440, 30), makeTone("tap-b.wav", 330, 30)]);
  await play(page).click();
  await expect(pause(page)).toBeVisible();
  await page.waitForTimeout(300);
  /* 枝は最初に読まれたときに付く。付いたあとで繋ぎ直させる。 */
  expect(await meterSwing(page, track(0), 600)).toBeGreaterThan(0.3);

  const head = page.getByTestId("track-head").first();
  await head.getByTestId("bus-strings").click();
  await page.waitForTimeout(300);
  const [onBus, strings] = await Promise.all([meterSwing(page, track(0), 600), meterSwing(page, bus("strings"), 600)]);
  expect(onBus).toBeGreaterThan(0.3);
  expect(strings).toBeGreaterThan(0.3);

  /* 外して Master 直結へ戻す。バスのメーターは止まり、トラックは振れたまま。 */
  await head.getByTestId("bus-strings").click();
  await page.waitForTimeout(300);
  const [direct, emptyBus] = await Promise.all([meterSwing(page, track(0), 600), meterSwing(page, bus("strings"), 600)]);
  expect(direct).toBeGreaterThan(0.3);
  expect(emptyBus).toBe(0);

  /* 消して元に戻す（detach で外した配線を routeTrack で組み直す）。 */
  await page.getByRole("button", { name: "tap-a を削除", exact: true }).click();
  await expect(page.getByTestId("track-head")).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("track-head")).toHaveCount(2);
  await expect(page.getByTestId("track-head").first()).toContainText("tap-a");
  await page.waitForTimeout(500);
  expect(await meterSwing(page, track(0), 800)).toBeGreaterThan(0.3);
});

test("トラックが画面に入りきらない本数でも、録音を始めると入力のメーターが画面内に来る", async ({ page }) => {
  /* 1280×720 で見えるレーンは 4 本強。8 本あると、末尾の仮のレーンは画面の下の外。 */
  await load(
    page,
    Array.from({ length: 8 }, (_, i) => makeTone(`many-${i + 1}.wav`, 220 + i * 40, 4)),
  );
  /* 読み込んだ直後は最後の 1 本が選ばれていないこと（選ばれていても読み込みトラックは録り直しにならない）。 */
  await mic(page).click();
  const meter = page.getByTestId("rec-lane").getByTestId("meter-rec");
  await expect(meter).toBeInViewport({ ratio: 1 });
  expect(await page.getByTestId("reel").evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
  /* ヘッダ列も同じだけ送られている（#149）。 */
  const tops = await page.evaluate(() => [
    document.querySelector("[data-testid=reel]")?.scrollTop,
    document.querySelector("#rack-list")?.scrollTop,
  ]);
  expect(tops[1]).toBe(tops[0]);
  expect(await meterSwing(page, "[data-testid=rec-lane] [data-testid=meter-rec]", 2500)).toBeGreaterThan(0.2);

  await stopRec(page).click();
  await expect(page.getByTestId("track-head")).toHaveCount(9, { timeout: 10_000 });
});

/* 96kHz のオーディオインターフェースを想定。窓をサンプル数で固定（1024）していたときは、
   96kHz で窓が約 10.7ms になり、フレームの間（約 16.7ms）の 1/3 を見ていなかった——
   1 サンプルだけのクリップを 36 個中 22 個しか拾えなかった（PR #267 のレビュー）。 */
test("コンテキストが 96kHz でも、1 サンプルだけ 0dBFS を超えるピークを取りこぼさない", async ({ page }) => {
  await page.addInitScript(() => {
    const Base = window.AudioContext;
    window.AudioContext = class extends Base {
      constructor(options?: AudioContextOptions) {
        super({ ...options, sampleRate: 96000 });
      }
    };
  });
  await page.reload();

  /* 0.371 秒おきに 1 サンプルだけフルスケール。フレーム（16.7ms）と噛み合わない間隔にする。 */
  const SR = 96000;
  const SPIKES = 12;
  const GAP = 0.371;
  const data = new Float32Array(Math.ceil((SPIKES * GAP + 1) * SR));
  for (let i = 0; i < SPIKES; i++) data[Math.round((0.5 + i * GAP) * SR)] = 1;
  const wav = putBytes(
    "spikes96k.wav",
    new Uint8Array(encodeWavBytes({ numberOfChannels: 1, length: data.length, sampleRate: SR, getChannelData: () => data })),
  );
  await load(page, [wav]);
  await expect(page.getByTestId("probe-sr")).toContainText("96,000");
  /* モノラルの中央はパン則で −3dB。1.4 × 1.4 × 0.707 ≈ 1.39 で 0dBFS を超える。 */
  await setRange(page, 'input[aria-label="spikes96k の音量"]', 1.4);
  await setRange(page, "#mVol", 1.4);

  /* マスターの L の帯に「いま超えている」（.over）が付いた回数を数える。 */
  await page.evaluate(() => {
    const ch = document.querySelector("[data-testid=meter-master] .lm-ch");
    if (!ch) throw new Error("マスターのメーターが無い");
    const w = window as unknown as { overs: number };
    w.overs = 0;
    let was = false;
    new MutationObserver(() => {
      const now = ch.classList.contains("over");
      if (now && !was) w.overs++;
      was = now;
    }).observe(ch, { attributes: true, attributeFilter: ["class"] });
  });
  await play(page).click();
  await expect(play(page)).toBeVisible({ timeout: 15_000 });

  const overs = await page.evaluate(() => (window as unknown as { overs: number }).overs);
  /* 窓（約 85ms）より長くフレームが止まれば 1 つは落ち得るので、1 つぶんだけ余裕を見る。
     窓が 1024 サンプルのままなら、期待値は 12 × 0.64 ≈ 7.7 個。 */
  expect(overs).toBeGreaterThanOrEqual(SPIKES - 1);
  expect(overs).toBeLessThanOrEqual(SPIKES);
});

/** 1kHz の正弦波（振幅 `amp`）の WAV。`invert` なら 2ch 目を逆相にしたステレオ、でなければモノラル。 */
function sineWav(name: string, amp: number, invert: boolean): string {
  const SR = 44100;
  const l = new Float32Array(SR * 6);
  for (let i = 0; i < l.length; i++) l[i] = Math.sin((2 * Math.PI * 1000 * i) / SR) * amp;
  const r = l.map((v) => -v);
  const chans = invert ? [l, r] : [l];
  return putBytes(
    name,
    new Uint8Array(
      encodeWavBytes({ numberOfChannels: chans.length, length: l.length, sampleRate: SR, getChannelData: (c) => chans[c] }),
    ),
  );
}

/* #275: トラック / バスのメーターは L と R を別々に読み、大きいほうを出す。(L+R)/2 に畳んで
   読んでいたときは、左に振り切ると −6dB、逆相なら −∞（帯も振れず、クリップの印も点かない）だった。 */
test("左に振り切ったフルスケールの正弦波で、トラックのメーターが 0dBFS を指す", async ({ page }) => {
  await load(page, [sineWav("full-left.wav", 1, false)]);
  await setRange(page, 'input[aria-label="full-left の音量"]', 1);
  await setRange(page, 'input[aria-label="full-left のパン"]', -1);
  await play(page).click();
  await expect(pause(page)).toBeVisible();
  await page.waitForTimeout(800);
  /* 左に振り切ったモノラルは L にそのまま出る（パン則で L は 1 倍）。 */
  await expect(page.getByTestId("meter-read")).toHaveText("0.0");
  await expect(page.getByTestId("meter-read")).not.toHaveAttribute("data-clip");
});

test("逆相の素材でもトラックのメーターが振れ、0dBFS を超えればクリップの印が点く", async ({ page }) => {
  await load(page, [sineWav("anti.wav", 0.9, true)]);
  const read = page.getByTestId("meter-read");
  await page.getByTestId("track-head").first().getByTestId("bus-strings").click();
  await play(page).click();
  await expect(pause(page)).toBeVisible();
  await page.waitForTimeout(300);
  /* RMS は 0.9 × 0.85 / √2 ≈ −5.3dB＝目盛りの 8 割強。バスも同じ口で読む。 */
  const [own, strings] = await Promise.all([meterSwing(page, track(0), 600), meterSwing(page, bus("strings"), 600)]);
  expect(own).toBeGreaterThan(0.7);
  expect(strings).toBeGreaterThan(0.7);
  /* 既定の音量 0.85 では 0.9 × 0.85 ≈ −2.3dBFS で超えない。 */
  await expect(read).toHaveText(/^-2\.\d$/);
  await expect(read).not.toHaveAttribute("data-clip");

  /* 0.9 × 1.4 ≈ +2.0dBFS。 */
  await setRange(page, 'input[aria-label="anti の音量"]', 1.4);
  await expect(read).toHaveAttribute("data-clip", "", { timeout: 5000 });
  await expect(page.locator(track(0))).toHaveAttribute("data-clip", "");
  await expect(read).toHaveText(/^\+\d\.\d$/);
});
