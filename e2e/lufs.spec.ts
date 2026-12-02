import { encodeWavBytes } from "../src/lib/wav";
import { putBytes } from "./fixture";
import { expect, load, makeTone, menu, menuItem, setRange, test, type Page } from "./helpers";

/**
 * #261: 再生中のラウドネス（Momentary / Short-term / Integrated）をマスターに出す。
 * 測るのはマスターの出口（マスター音量の後ろ）で、K 特性は IIRFilterNode、
 * 100ms ごとの二乗和は AudioWorklet が取る。
 */

const SR = 44100;

/** ステレオの WAV を置く。`fill(i)` は i サンプル目の [L, R]。 */
function stereoWav(name: string, seconds: number, fill: (i: number) => [number, number]): string {
  const n = Math.round(seconds * SR);
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) [l[i], r[i]] = fill(i);
  const bytes = encodeWavBytes({ numberOfChannels: 2, length: n, sampleRate: SR, getChannelData: (c) => (c ? r : l) });
  return putBytes(name, new Uint8Array(bytes));
}

const sin = (hz: number, i: number) => Math.sin((2 * Math.PI * hz * i) / SR);

const play = (page: Page) => page.getByRole("button", { name: "再生", exact: true });
const pause = (page: Page) => page.getByRole("button", { name: "一時停止", exact: true });

async function shown(page: Page, id: string): Promise<number> {
  return Number(await page.getByTestId(id).textContent());
}

test("1kHz・-23dBFS の正弦波で Momentary と Short-term が約 -23 LUFS を指し、止めると消え、リセットで Integrated が消える", async ({
  page,
}) => {
  /* L と R の両方に -23dBFS（ピーク）の 1kHz。BS.1770 ではちょうど -23 LUFS（K 特性の
     1kHz のゲイン +0.691dB は規格の定数で打ち消される）。 */
  const amp = 10 ** (-23 / 20);
  await load(page, [stereoWav("k1000.wav", 8, (i) => [amp * sin(1000, i), amp * sin(1000, i)])]);
  /* トラックとマスターの音量を 1 にして、素材の値がそのままマスターの出口に出るようにする。 */
  await setRange(page, 'input[aria-label="k1000 の音量"]', 1);
  await setRange(page, "#mVol", 1);
  const key = page.getByTestId("lufs");
  await expect(key).toHaveAttribute("data-state", "ready");
  await expect(page.getByTestId("lufs-m")).toHaveText("—");

  await play(page).click();
  await expect(pause(page)).toBeVisible();
  await expect.poll(() => shown(page, "lufs-m"), { timeout: 5000 }).toBeGreaterThan(-23.3);
  expect(await shown(page, "lufs-m")).toBeLessThan(-22.7);
  /* Short-term は 3 秒の窓が埋まってからも同じ値。 */
  await page.waitForTimeout(3200);
  expect(Math.abs((await shown(page, "lufs-m")) + 23)).toBeLessThan(0.3);
  expect(Math.abs((await shown(page, "lufs-s")) + 23)).toBeLessThan(0.3);
  /* 読み上げの名前は固定（再生中に 100ms ごとに書き換えると、フォーカスしたまま再生したとき
     スクリーンリーダーが鳴り続ける）。値は箱の表で読む。 */
  await expect(key).toHaveAttribute("aria-label", "ラウドネス（押すと Momentary・Short-term・Integrated と最後の書き出しの値）");

  /* マスター音量を半分（-6dB）にすると、Momentary も約 6 下がる（マスター音量の後ろで測っている）。 */
  await setRange(page, "#mVol", 0.5);
  await expect.poll(() => shown(page, "lufs-m"), { timeout: 3000 }).toBeLessThan(-28.7);
  expect(await shown(page, "lufs-m")).toBeGreaterThan(-29.4);

  /* 止めると Momentary / Short-term は「測っていない」に戻る。Integrated は残る。 */
  await pause(page).click();
  await expect(play(page)).toBeVisible();
  await expect(page.getByTestId("lufs-m")).toHaveText("—");
  await expect(page.getByTestId("lufs-s")).toHaveText("—");

  await key.click();
  const pop = page.getByTestId("lufs-pop");
  await expect(pop).toBeVisible();
  await expect(page.getByTestId("lufs-i")).toHaveText(/^-2\d\.\d$/);
  await page.getByTestId("lufs-reset").click();
  await expect(page.getByTestId("lufs-i")).toHaveText("—");
  await expect(pop).toContainText("再生した 0.0 秒");
  /* 書き出しをまだ測っていないことも出す。 */
  await expect(page.getByTestId("lufs-last")).toContainText("まだ測っていません");
  /* Escape で閉じてボタンへ戻る。 */
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  await expect(key).toBeFocused();
});

test("頭から終わりまで再生した Integrated が、書き出しのオフライン計測と 0.1 LU 以内で一致する", async ({ page }) => {
  /* K 特性の効く帯域（低域の 60Hz・シェルフの 1.5k〜5kHz）と、ゲートで落ちる無音・小さい区間を混ぜる。
     L と R は別の中身。 */
  const file = stereoWav("song.wav", 5, (i) => {
    const t = i / SR;
    if (t < 1.5) return [0.3 * sin(60, i) + 0.2 * sin(1500, i), 0.25 * sin(440, i)];
    if (t < 2.1) return [0, 0];
    if (t < 3.0) return [0.003 * sin(2000, i), 0.003 * sin(2000, i)];
    return [0.2 * sin(5000, i), 0.35 * sin(220, i) + 0.1 * sin(3000, i)];
  });
  await load(page, [file]);
  await expect(page.getByTestId("lufs")).toHaveAttribute("data-state", "ready");

  await menu(page, "書き出し", "ラウドネスを測る");
  await expect(page.getByTestId("log")).toContainText("ミックスのラウドネス", { timeout: 15_000 });

  await play(page).click();
  await expect(pause(page)).toBeVisible();
  /* 終わりまで鳴ると止まる。 */
  await expect(play(page)).toBeVisible({ timeout: 15_000 });

  await page.getByTestId("lufs").click();
  const live = Number(await page.getByTestId("lufs-i").getAttribute("data-value"));
  const offline = Number(await page.getByTestId("lufs-last-i").getAttribute("data-value"));
  expect(Number.isFinite(live)).toBe(true);
  expect(Number.isFinite(offline)).toBe(true);
  expect(Math.abs(live - offline), `再生中 ${live} / オフライン ${offline}`).toBeLessThan(0.1);
  /* 最後に測った値は、どこで測ったものかと一緒に残る（#243 の申し送り）。 */
  await expect(page.getByTestId("lufs-last")).toContainText("ラウドネスを測る");
  await expect(page.getByTestId("lufs-last")).toContainText(/TP -?\d+\.\d dBTP/);
});

test("計測の途中で新規プロジェクトにすると、前の曲の値を「最後に測った書き出し」に残さない", async ({ page }) => {
  /* ラウドネスの Worker の返事を、合図があるまで止めておく（計測中に置き換える状態を決定的に作る）。 */
  await page.addInitScript(() => {
    const Real = window.Worker;
    const held: (() => void)[] = [];
    Object.assign(window, { releaseLoudness: () => held.splice(0).forEach((fn) => fn()), loudnessHeld: () => held.length });
    window.Worker = class extends Real {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (!String(url).includes("loudnessworker")) return;
        const add = this.addEventListener.bind(this);
        this.addEventListener = ((type: string, fn: EventListener, opts?: AddEventListenerOptions) => {
          if (type !== "message") return add(type, fn, opts);
          return add(type, (e: Event) => held.push(() => fn(e)), opts);
        }) as typeof this.addEventListener;
      }
    };
  });
  await page.goto("/");
  await load(page, [makeTone("before.wav", 440, 2)]);
  await menu(page, "書き出し", "ラウドネスを測る");
  /* レンダーが済んで Worker に渡り、返事が止まっている間に置き換える。 */
  await page.waitForFunction(() => (window as Window & { loudnessHeld?: () => number }).loudnessHeld?.() === 1);
  page.once("dialog", (d) => void d.accept());
  await (await menuItem(page, "プロジェクト", "新規プロジェクト")).click();
  await expect(page.getByTestId("track-head")).toHaveCount(0);
  await page.evaluate(() => (window as Window & { releaseLoudness?: () => void }).releaseLoudness?.());
  /* 計測の結果は届く（ログには出る）が、値は新しいプロジェクトには残らない。 */
  await expect(page.getByTestId("log")).toContainText("ミックスのラウドネス");
  await page.getByTestId("lufs").click();
  await expect(page.getByTestId("lufs-last")).toContainText("まだ測っていません");
});

test("AudioWorklet が無いブラウザと、読み込みに失敗したときで理由を分けて出す", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(BaseAudioContext.prototype, "audioWorklet", { get: () => undefined });
  });
  await page.goto("/");
  await load(page, [makeTone("nowk.wav", 440, 1)]);
  await expect(page.getByTestId("lufs")).toHaveAttribute("data-state", "unsupported");
  await page.getByTestId("lufs").click();
  await expect(page.getByTestId("lufs-why")).toContainText("AudioWorklet に対応していない");
});

test("プロセッサを読み込めなければ「読み込めませんでした」と出し、理由をコンソールに残す", async ({ page }) => {
  const warnings: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "warning") warnings.push(m.text());
  });
  /* 新しい版を出した後に、古いタブが旧ハッシュのファイルを取りに行ったときと同じ失敗を、
     addModule の拒否で作る（Worklet のモジュールの取得は page.route では差し替えられない）。 */
  await page.addInitScript(() => {
    AudioWorklet.prototype.addModule = () => Promise.reject(new DOMException("404", "AbortError"));
  });
  await page.goto("/");
  await load(page, [makeTone("gone.wav", 440, 1)]);
  await expect(page.getByTestId("lufs")).toHaveAttribute("data-state", "failed");
  await page.getByTestId("lufs").click();
  await expect(page.getByTestId("lufs-why")).toContainText("読み込めませんでした");
  expect(warnings.some((w) => w.includes("prism-loudness-meter"))).toBe(true);
  /* 再生は止まらない。 */
  await page.keyboard.press("Escape");
  await play(page).click();
  await expect(pause(page)).toBeVisible();
});
