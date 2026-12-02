import { readFileSync } from "node:fs";
import { test as base, expect, type Page } from "@playwright/test";
import { METER_MAX_DB, METER_MIN_DB } from "../src/lib/meter";
import { fontsReady, pinFonts } from "./fonts";

export { makeTone } from "./fixture";
export { expect };
export type { Page };

/**
 * 全 spec 共通の土台。トップページを開いてから本体を実行し、
 * どのテストでもページ例外ゼロを要求する（旧 daw.spec.ts の
 * beforeEach / afterEach と同じ不変条件）。
 */
export const test = base.extend({
  /* Web フォント（Google Fonts）への要求は、e2e/fonts/ の同じフォントで返す（#205）。
     外へ取りに行くとプロキシ等で応答が固まって goto がタイムアウトし、かといって遮断すると
     端末ごとに違う代替フォントで描かれて、手元と CI で字幅が変わる。コンテキストに掛けるので、
     spec が `context.newPage()` で開いた別タブにも効く。 */
  context: async ({ context }, use) => {
    await pinFonts(context);
    await use(context);
  },
  page: async ({ page }, use) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    /* 開き直したページもフォントを読み終えてから返す。読み込み前に幅を測ると代替フォントの
       字幅になるので、spec ごとに待たせるのではなく goto / reload そのものに待ちを足す。 */
    const goto = page.goto.bind(page);
    const reload = page.reload.bind(page);
    page.goto = async (...args) => {
      const res = await goto(...args);
      await fontsReady(page);
      return res;
    };
    page.reload = async (...args) => {
      const res = await reload(...args);
      await fontsReady(page);
      return res;
    };
    await page.goto("/");
    await use(page);
    expect(errors).toEqual([]);
  },
});

export async function load(page: Page, files: string[]) {
  await page.setInputFiles("[data-testid=picker]", files);
  await expect(page.getByTestId("track-head")).toHaveCount(files.length);
}

/**
 * Deck のメニュー（#160）。追加 / 書き出し / プロジェクト の3つにまとめたので、
 * 項目を押す・状態を見るときはメニューを開いてから探す。
 */
const MENUS = { 追加: "menu-add", 書き出し: "menu-export", プロジェクト: "menu-project" } as const;
export type DeckMenuName = keyof typeof MENUS;

/** メニューを開いて（開いていればそのまま）、その中身を返す。 */
export async function openMenu(page: Page, name: DeckMenuName) {
  const button = page.getByTestId(MENUS[name]);
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  const list = page.locator(`[role=menu][aria-labelledby="${await button.getAttribute("id")}"]`);
  await expect(list).toBeVisible();
  return list;
}

/** メニューを開き、項目を返す。文字列は完全一致、正規表現は部分一致で探す。 */
export async function menuItem(page: Page, name: DeckMenuName, item: string | RegExp) {
  const list = await openMenu(page, name);
  return list.getByRole("menuitem", { name: item, exact: typeof item === "string" });
}

/** メニューを開いて項目を押す。押せばメニューは閉じる。 */
export async function menu(page: Page, name: DeckMenuName, item: string | RegExp) {
  await (await menuItem(page, name, item)).click();
}

/** Escape でメニューを閉じる（開いたまま次の操作をしないため）。 */
export async function closeMenu(page: Page) {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}

/** プロジェクトのテンポ（#210）を Deck の欄から変える。数字を打って Enter で確定。 */
export async function setTempo(page: Page, bpm: number) {
  await page.getByTestId("bpm").click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(String(bpm));
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("bpm")).toHaveValue(String(bpm));
}

/** LCD の拍子（#219）を開いて、分子と分母を選んで閉じる。 */
export async function setTimeSig(page: Page, num: number, den: number) {
  await page.getByTestId("timesig").click();
  await page.getByTestId("timesig-num").selectOption(String(num));
  await page.getByTestId("timesig-den").selectOption(String(den));
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("timesig-pop")).toHaveCount(0);
  await expect(page.getByTestId("timesig")).toHaveText(`${num}/${den}`);
}

/**
 * オフラインレンダー（ドラム / 打ち込み / 書き出し）を、以後 `ms` だけ遅らせる。
 * 「レンダーを待っている間に別の操作が入る」場面を、機械の速さに頼らずに作るため。
 * 0 を渡すと元の速さに戻る。
 */
export async function stallRenders(page: Page, ms: number) {
  await page.evaluate((delay) => {
    const w = window as Window & { renderDelay?: number };
    if (w.renderDelay === undefined) {
      const start = OfflineAudioContext.prototype.startRendering;
      OfflineAudioContext.prototype.startRendering = async function (this: OfflineAudioContext) {
        const wait = w.renderDelay ?? 0;
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        return start.call(this);
      };
    }
    w.renderDelay = delay;
  }, ms);
}

/**
 * 次の `times` 回のオフラインレンダーを失敗させる（#270 / #271）。`stallRenders` で遅らせて
 * いれば、同じだけ待ってから失敗する（待ちの途中で失敗する場面を作るため）。
 * 作り直しは 1 回だけ自動でやり直す（#271）ので、作り直しを失敗のまま残すには 2 回要る。
 */
export async function failRenders(page: Page, times: number) {
  await page.evaluate((n) => {
    const w = window as Window & { renderDelay?: number };
    const start = OfflineAudioContext.prototype.startRendering;
    let left = n;
    OfflineAudioContext.prototype.startRendering = async function (this: OfflineAudioContext) {
      if (--left <= 0) OfflineAudioContext.prototype.startRendering = start;
      const wait = w.renderDelay ?? 0;
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      throw new Error("テスト用に失敗させたレンダー");
    };
  }, times);
}

/** 次の 1 回のオフラインレンダーだけを失敗させる（`failRenders` の 1 回）。 */
export async function failNextRender(page: Page) {
  await failRenders(page, 1);
}

/* range 入力は fill が効かないので、ネイティブの setter で値を入れて input を飛ばす。 */
export async function setRange(page: Page, selector: string, value: number) {
  await page.locator(selector).evaluate((el, v) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    set?.call(el, String(v));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

/* 書き出された WAV の指定区間のピーク振幅（int16 の絶対値）。 */
export function wavWindowPeak(path: string, fromSec: number, toSec: number): number {
  const buf = readFileSync(path);
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const sr = v.getUint32(24, true);
  const ch = v.getUint16(22, true);
  const n = Math.floor((buf.byteLength - 44) / 2);
  const a = Math.min(n, Math.floor(fromSec * sr) * ch);
  const b = Math.min(n, Math.floor(toSec * sr) * ch);
  let peak = 0;
  for (let i = a; i < b; i++) peak = Math.max(peak, Math.abs(v.getInt16(44 + i * 2, true)));
  return peak;
}

/**
 * 書き出された WAV の指定区間の基本周波数（Hz）を、ゼロクロス数で概算する。
 * ピッチが動いたかを見る一番素朴な物差し——タイムストレッチ（#25）が
 * 「速さだけ変えて高さは変えない」を守れているかは、これで足りる。
 */
export function wavWindowHz(path: string, fromSec: number, toSec: number): number {
  const buf = readFileSync(path);
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const sr = v.getUint32(24, true);
  const ch = v.getUint16(22, true);
  const n = Math.floor((buf.byteLength - 44) / 2);
  const a = Math.min(n, Math.floor(fromSec * sr) * ch);
  const b = Math.min(n, Math.floor(toSec * sr) * ch);
  const seconds = (b - a) / ch / sr;
  if (seconds <= 0) return 0;
  /* L チャンネルだけ見る（インターリーブなので ch 個おき）。 */
  let cross = 0;
  let prev = v.getInt16(44 + a * 2, true);
  for (let i = a + ch; i < b; i += ch) {
    const cur = v.getInt16(44 + i * 2, true);
    if (prev <= 0 && cur > 0) cross++;
    prev = cur;
  }
  return cross / seconds;
}

/** メーターの帯（.lm-rms / .lm-peak）の伸び。0〜1 で、−60〜+6dB の目盛り上の位置（#242）。 */
function barScales(page: Page, selector: string): Promise<number[]> {
  return page.evaluate(
    (sel) =>
      [...document.querySelectorAll(sel)].map(
        (e) => Number.parseFloat((e as HTMLElement).style.transform.replace(/^scale[XY]\(/, "")) || 0,
      ),
    selector,
  );
}

/**
 * メーター（`meter` は `.lm` を指すセレクタ）の RMS の帯の伸び（0〜1。−60〜+6dB の目盛り上の
 * 位置）を ms 間サンプリングして、最大値を返す。無音なら 0 のまま。
 */
export async function meterSwing(page: Page, meter: string, ms: number): Promise<number> {
  const until = Date.now() + ms;
  let peak = 0;
  while (Date.now() < until) {
    /* 時間軸のサンプリングなので、並列化するとサンプルにならない。 */
    // oxlint-disable-next-line no-await-in-loop
    peak = Math.max(peak, ...(await barScales(page, `${meter} .lm-rms`)));
    // oxlint-disable-next-line no-await-in-loop
    await page.waitForTimeout(50);
  }
  return peak;
}

/**
 * マスターの L/R レベルメーターの振れ幅を ms 間サンプリングして最大値を返す。
 * 「実際に音が出ているか」を DOM 越しに見る手段。無音なら 0 のまま。
 *
 * 返す値は #242 より前と同じ「RMS（線形）× 180、上限 100」。メーターの帯は dB 目盛りに
 * なったので、帯の位置から dB → 線形へ戻している（この値を比べている spec の期待値——
 * 「コンプで 0.75 倍より下がる」など——の意味を変えないため）。−60dB より小さい音は 0。
 */
export async function peakMeter(page: Page, ms: number): Promise<number> {
  const pos = await meterSwing(page, "[data-testid=meter-master]", ms);
  if (pos <= 0) return 0;
  const db = METER_MIN_DB + pos * (METER_MAX_DB - METER_MIN_DB);
  return Math.min(100, 10 ** (db / 20) * 180);
}

/* タイル canvas の中央行を読んで、描画済みかどうかを見る。未描画（width=0）は 0。 */
export async function tilePixelSum(page: Page, index: number): Promise<number> {
  return page
    .locator("[data-testid=clip] canvas")
    .nth(index)
    .evaluate((el) => {
      const cv = el as HTMLCanvasElement;
      if (!cv.width) return 0;
      const g = cv.getContext("2d");
      if (!g) return 0;
      const d = g.getImageData(0, Math.floor(cv.height / 2), Math.min(2000, cv.width), 1).data;
      let s = 0;
      for (const v of d) s += v;
      return s;
    });
}

/**
 * 任意の canvas について同じことをする。仮クリップ（#63）など clip 以外に使う。
 * `atRow` は高さに対する割合（0.5＝中央行）。中央から外れた行を読むと
 * 「線が引かれた」だけでなく「振幅のある帯が描かれた」ことまで見られる。
 */
export async function canvasPixelSum(page: Page, selector: string, atRow = 0.5): Promise<number> {
  return page.locator(selector).evaluate((el, row) => {
    const cv = el as HTMLCanvasElement;
    if (!cv.width) return 0;
    const g = cv.getContext("2d");
    if (!g) return 0;
    const y = Math.min(cv.height - 1, Math.max(0, Math.floor(cv.height * row)));
    const d = g.getImageData(0, y, Math.min(2000, cv.width), 1).data;
    let s = 0;
    for (const v of d) s += v;
    return s;
  }, atRow);
}

/** Tap the actual speaker connection, including audition paths that bypass the transport meters. */
export async function captureSpeakers(page: Page) {
  await page.addInitScript(() => {
    const chunks: Float32Array[] = [];
    const loopStarts: number[] = [];
    Object.assign(window, { speakerChunks: chunks, loopStarts });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.loop) loopStarts.push(args[0] ?? 0);
      return start.apply(this, args);
    };
    const tapped = new WeakSet<AudioNode>();
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = new Proxy(connect, {
      apply(target, from: AudioNode, args) {
        const result = Reflect.apply(target, from, args);
        const ctx = from.context;
        if (ctx instanceof AudioContext && args[0] === ctx.destination && !tapped.has(from)) {
          tapped.add(from);
          const tap = ctx.createScriptProcessor(512, 1, 1);
          tap.onaudioprocess = (event) => chunks.push(event.inputBuffer.getChannelData(0).slice());
          Reflect.apply(target, from, [tap]);
          Reflect.apply(target, tap, [ctx.destination]);
        }
        return result;
      },
    });
  });
  await page.reload();
}

export async function capturedSamples(page: Page) {
  return page.evaluate(() => {
    const chunks = (window as Window & { speakerChunks?: Float32Array[] }).speakerChunks ?? [];
    return chunks.flatMap((chunk) => Array.from(chunk));
  });
}

/** 自動保存の完了を、ブラウザに確定したメタデータから確認する。 */
export async function savedProject(page: Page): Promise<import("../src/lib/store").ProjectMeta | null> {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open("prism-river");
    open.addEventListener("error", () => reject(open.error));
    open.addEventListener("success", () => {
      const db = open.result;
      const req = db.transaction("project").objectStore("project").get("current");
      req.addEventListener("success", () => resolve(req.result ? JSON.parse(req.result.json) : null));
      req.addEventListener("error", () => reject(req.error));
      db.close();
    });
  }));
}

declare global {
  interface Window {
    /** フェイク MIDI 入力へ 1 メッセージ流す。`timeStamp` を省くと今の performance.now()。 */
    midiFire?: (data: number[], timeStamp?: number) => void;
    midiListenerCount?: () => number;
  }
}

/**
 * #56: MIDI 実機入力のフェイク。実機は CI に無いので、`navigator.requestMIDIAccess` を
 * 入力ポート 1 つ（"Fake Keys"）の MIDIAccess に差し替える。`window.midiFire` で
 * note on / off を流せる。仕込んでから開き直す。
 */
export async function fakeMidi(page: Page) {
  await page.addInitScript(() => {
    const listeners = new Set<(e: unknown) => void>();
    const input = {
      id: "fake",
      name: "Fake Keys",
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        if (type === "midimessage") listeners.add(fn);
      },
      removeEventListener: (_type: string, fn: (e: unknown) => void) => {
        listeners.delete(fn);
      },
    };
    window.midiListenerCount = () => listeners.size;
    window.midiFire = (data: number[], timeStamp?: number) => {
      for (const fn of listeners) {
        fn({ data: new Uint8Array(data), timeStamp: timeStamp ?? performance.now() });
      }
    };
    (navigator as { requestMIDIAccess?: unknown }).requestMIDIAccess = () =>
      Promise.resolve({ inputs: new Map([["fake", input]]) });
  });
  await page.goto("/");
}

/** 自動保存された音声（元ファイル）の `index` 番を文字列で読む（MIDI 録音のノート列 JSON など）。 */
export async function savedSourceText(page: Page, index: number): Promise<string | null> {
  return page.evaluate((i) => new Promise<string | null>((resolve, reject) => {
    const open = indexedDB.open("prism-river");
    open.addEventListener("error", () => reject(open.error));
    open.addEventListener("success", () => {
      const db = open.result;
      const req = db.transaction("audio").objectStore("audio").get(i);
      req.addEventListener("success", () => {
        const blob = req.result as Blob | undefined;
        if (blob instanceof Blob) void blob.text().then(resolve, reject);
        else resolve(null);
      });
      req.addEventListener("error", () => reject(req.error));
      db.close();
    });
  }), index);
}

/**
 * タブを裏に回せるようにする（#237）。ページを読み直す前に呼ぶ（`addInitScript`）。
 *
 * 裏のタブでは rAF が来ない——**裏に回る前に頼んであった分も**、前面に戻るまで来ない。
 * rAF を包んで、裏のあいだに来た呼び出しは（頼んだのが前でも後でも）預かり、前面に
 * 戻ったときにまとめて流す。裏に回る前に頼んだ rAF がそのまま来てしまうと、本物では
 * 起きない「rAF からタイマーへの引き継ぎ」で動いてしまい、裏へ回った瞬間の処理
 * （`visibilitychange`）を確かめられない。タイマーは間引かない（Chrome は音を鳴らして
 * いるタブのタイマーを間引かない）。
 */
export async function fakeVisibility(page: Page) {
  await page.addInitScript(() => {
    let hidden = false;
    const raf = window.requestAnimationFrame.bind(window);
    const caf = window.cancelAnimationFrame.bind(window);
    let nextId = 1;
    const live = new Map<number, { real: number; cb: FrameRequestCallback }>();
    const held: number[] = [];
    const fire = (id: number) => (time: number) => {
      const e = live.get(id);
      if (!e) return;
      if (hidden) {
        held.push(id);
        return;
      }
      live.delete(id);
      e.cb(time);
    };
    window.requestAnimationFrame = (cb) => {
      const id = nextId++;
      live.set(id, { real: raf(fire(id)), cb });
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      const e = live.get(id);
      if (e) caf(e.real);
      live.delete(id);
    };
    const setHidden = (h: boolean) => {
      hidden = h;
      if (h) {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      } else {
        /* 差し替えはインスタンスに載せたので、消せば Document の本物が見える。 */
        Reflect.deleteProperty(document, "visibilityState");
        Reflect.deleteProperty(document, "hidden");
      }
      document.dispatchEvent(new Event("visibilitychange"));
      /* 戻ったら、預かっていた rAF を流す（取り消された分は `live` から消えている）。 */
      if (!h) for (const id of held.splice(0)) {
        const e = live.get(id);
        if (e) e.real = raf(fire(id));
      }
    };
    Object.assign(window, { setTabHidden: setHidden });
  });
  await page.reload();
}

const setTabHidden = (page: Page, hidden: boolean) =>
  page.evaluate((h) => {
    const set = (window as Window & { setTabHidden?: (h: boolean) => void }).setTabHidden;
    if (!set) throw new Error("fakeVisibility(page) を先に呼ぶ");
    set(h);
  }, hidden);

/** タブを裏に回したことにする（`fakeVisibility` を先に呼んでおく）。 */
export const hideTab = (page: Page) => setTabHidden(page, true);

/** `hideTab` を戻す（前面に戻ってきた）。 */
export const showTab = (page: Page) => setTabHidden(page, false);

/**
 * 実時間のコンテキストで張られた `AudioBufferSourceNode.start(when, offset)` を記録する。
 * 読むのは `sourceStarts(page)`。
 */
export async function tapSourceStarts(page: Page) {
  await page.evaluate(() => {
    const starts: { when: number; offset: number }[] = [];
    Object.assign(window, { sourceStarts: starts });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0, ...rest) {
      if (this.context instanceof AudioContext && !this.loop) starts.push({ when, offset });
      return start.call(this, when, offset, ...rest);
    };
  });
}

export const sourceStarts = (page: Page): Promise<{ when: number; offset: number }[]> =>
  page.evaluate(() => (window as Window & { sourceStarts?: { when: number; offset: number }[] }).sourceStarts ?? []);
