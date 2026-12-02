import { encodeWavBytes } from "../src/lib/wav";
import { putBytes } from "./fixture";
import { expect, load, menu, setRange, test, type Page } from "./helpers";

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
  /* 読み上げの名前にも今の値が入る。 */
  await expect(key).toHaveAttribute("aria-label", /^ラウドネス Momentary -2\d\.\d LUFS、Short-term -2\d\.\d LUFS/);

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
