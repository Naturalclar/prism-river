import { expect, load, makeTone, menu, openMenu, test, type Page } from "./helpers";

/**
 * #282: MP3 のエンコードは Worker 任せ。Worker が黙っても、PCM のコピーで落ちても、
 * 書き出しの排他を握ったまま止まらず、Worker も残さないこと（#243 の loudness.ts と同じ形）。
 */

type Probe = Window & { mp3Workers?: { live: number }; failNextMp3Copy?: boolean };

/** MP3 の Worker の生き残りを数える。`silent` なら何も返さない Worker に差し替える。 */
async function probeMp3Worker(page: Page, silent: boolean) {
  await page.addInitScript((mute: boolean) => {
    const w = window as Probe;
    const counter = { live: 0 };
    w.mp3Workers = counter;
    const Real = window.Worker;
    window.Worker = class extends Real {
      private mp3 = false;
      constructor(url: string | URL, options?: WorkerOptions) {
        const mp3 = String(url).includes("mp3worker");
        if (mp3 && mute) super(URL.createObjectURL(new Blob([""], { type: "text/javascript" })));
        else super(url, options);
        if (!mp3) return;
        this.mp3 = true;
        counter.live++;
        /* Worker を作った直後の PCM のコピー（slice）を 1 回だけ落とす。長尺で
           確保に失敗したときの RangeError の代わり。 */
        if (w.failNextMp3Copy) {
          w.failNextMp3Copy = false;
          const get = AudioBuffer.prototype.getChannelData;
          AudioBuffer.prototype.getChannelData = function (this: AudioBuffer, c: number) {
            AudioBuffer.prototype.getChannelData = get;
            const data = get.call(this, c);
            data.slice = () => {
              throw new RangeError("Array buffer allocation failed");
            };
            return data;
          };
        }
      }
      terminate() {
        if (this.mp3) {
          this.mp3 = false;
          counter.live--;
        }
        super.terminate();
      }
    };
  }, silent);
  await page.goto("/");
}

test("MP3 の Worker が返事をしなくても、時間切れで失敗をログに出して項目が戻る", async ({ page }) => {
  await probeMp3Worker(page, true);
  await load(page, [makeTone("mp3mute.wav", 440, 1)]);
  const log = page.getByTestId("log");
  await menu(page, "書き出し", "MP3 で書き出す");
  await openMenu(page, "書き出し");
  await expect(page.getByRole("menuitem", { name: "WAV で書き出す", exact: true })).toBeDisabled();

  await expect(log).toContainText("MP3 の書き出しに失敗しました", { timeout: 20_000 });
  await expect(log).toContainText("時間内に終わりませんでした");
  await expect(page.getByRole("menuitem", { name: "MP3 で書き出す" })).toBeEnabled();
  await expect(page.getByRole("menuitem", { name: "WAV で書き出す", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => (window as Probe).mp3Workers?.live)).toBe(0);
});

test("PCM のコピーで例外が出ても MP3 の Worker が残らず、もう一度書き出せる", async ({ page }) => {
  await probeMp3Worker(page, false);
  await load(page, [makeTone("mp3copy.wav", 440, 1)]);
  const log = page.getByTestId("log");

  await page.evaluate(() => ((window as Probe).failNextMp3Copy = true));
  await menu(page, "書き出し", "MP3 で書き出す");
  await expect(log).toContainText("MP3 の書き出しに失敗しました: Array buffer allocation failed");
  expect(await page.evaluate(() => (window as Probe).mp3Workers?.live)).toBe(0);

  /* 一時的な失敗なので、次はふつうに書き出せる。 */
  const download = page.waitForEvent("download");
  await menu(page, "書き出し", "MP3 で書き出す");
  expect((await download).suggestedFilename()).toBe("prism-river-mix.mp3");
  await expect(log).toContainText("MP3 を書き出しました");
  await expect.poll(() => page.evaluate(() => (window as Probe).mp3Workers?.live)).toBe(0);
});
