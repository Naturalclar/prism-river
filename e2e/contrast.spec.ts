import { closeMenu, expect, failRenders, load, makeTone, menu, openMenu, setTempo, test, type Page } from "./helpers";

/**
 * 補助テキストの読みやすさ（#155）。ラベルや数値（VOL / PAN の値、EQ の dB、BPM、
 * テレメトリの見出し、ルーラーの目盛りなど）は「補足」ではなく読む必要のある文字なので、
 * 両テーマで WCAG 2.1 AA（通常サイズの文字で 4.5:1）を満たし、11px 以上であること。
 */

const MIN_CONTRAST = 4.5;
const MIN_FONT_PX = 11;

/* Issue の表に挙がった要素（と同じ --text-faint / --text-dim で描いている同類）。
   どれも 1 個以上見えていることも確かめる——セレクタが外れて素通りしないように。 */
const TARGETS = [
  ".head.selected .head-pot span", // VOL / PAN（選択中のトラック）
  ".head.selected .head-pot em",
  ".head:not(.selected) .head-pot span", // VOL / PAN（非選択）
  ".head:not(.selected) .head-pot em",
  ".lm-read", // メーターの数字（#242。トラックヘッダと Deck のマスター）
  '.head .tog:not([aria-pressed="true"])', // S / M / FX / 移調（非選択時）
  '.head .bus-seg:not([aria-pressed="true"])',
  ".head .stale-retry", // 作り直せていない印（#271）
  ".rack-top", // Tracks
  ".deck .pot > label", // Master / Bus / Zoom
  ".brand small",
  ".clock i", // 時計の全長
  ".tempo span", // テンポの単位（BPM・#210）
  ".tap", // タップテンポのボタンの文字（#217）
  ".timesig", // 拍子（#219）
  ".fxpanel:not(.stretchpanel) .head-pot span", // EQ / コンプ
  ".fxpanel:not(.stretchpanel) .head-pot em", // EQ の dB
  '.eq-tab:not([aria-selected="true"])', // EQ のバンドのタブ（#246。OFF は打ち消し線で、薄くしない）
  ".fxpanel .fx-top span", // パネルの見出し
  ".stretchpanel .head-pot span", // TEMPO
  ".stretchpanel .head-pot em",
  ".fx-note", // パネルの注記
  ".drumpanel .fx-top span",
  ".drumpanel .head-pot span", // BPM など
  ".drumpanel .head-pot em",
  ".drum-name", // ドラムの行名
  ".drum-note",
  ".rollpanel .fx-top span",
  ".rollpanel .head-pot span",
  ".rollpanel .head-pot em",
  ".roll-key",
  ".cell dt", // テレメトリの見出し
  ".clip .tag", // クリップ名（地の色を敷いたチップ・#157）
  /* トラック色・バス色だった文字（#156）。色は縦線・丸で示し、文字は --text。 */
  ".fxpanel:not(.stretchpanel) .fx-top b", // パネル見出しのトラック名
  ".stretchpanel .fx-top b",
  ".drumpanel .fx-top b",
  ".rollpanel .fx-top b",
  ".buspot .busname", // Deck のバス名（#209 で名前を付けられるボタンになった）
  ".tl-label", // テンポのレーンの BPM（#216）
];

type RGBA = [number, number, number, number];
type RulerLog = { rulerText: { font: string; fill: string }[] };

function parseColor(s: string): RGBA {
  const n = s.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0];
  /* color-mix() の計算値は color(srgb r g b / a) で 0〜1。 */
  if (s.startsWith("color(")) return [n[0] * 255, n[1] * 255, n[2] * 255, n[3] ?? 1];
  if (s.startsWith("#")) {
    const h = s.slice(1);
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1) as RGBA;
  }
  return [n[0], n[1], n[2], n[3] ?? 1];
}

function over(fg: RGBA, bg: RGBA): RGBA {
  const a = fg[3];
  return [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a)).concat(1) as RGBA;
}

function channel(v: number) {
  const x = v / 255;
  return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

function luminance(c: RGBA) {
  return 0.2126 * channel(c[0]) + 0.7152 * channel(c[1]) + 0.0722 * channel(c[2]);
}

/** WCAG のコントラスト比。背景は手前から奥への層（最後が不透明）で、奥から重ねる。 */
function contrast(color: string, layers: string[]) {
  let bg: RGBA = [255, 255, 255, 1];
  for (let i = layers.length - 1; i >= 0; i--) bg = over(parseColor(layers[i]), bg);
  const a = luminance(over(parseColor(color), bg));
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** 各要素の文字色・大きさと、不透明な背景に当たるまでの祖先の背景色を集める。 */
function collect(page: Page, sels: string[] = TARGETS) {
  return page.evaluate((targets) => {
    const rows: { sel: string; text: string; fontPx: number; color: string; layers: string[] }[] = [];
    for (const sel of targets) {
      for (const el of Array.from(document.querySelectorAll(sel))) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || !el.textContent?.trim()) continue;
        const layers: string[] = [];
        for (let e: Element | null = el; e; e = e.parentElement) {
          const bg = getComputedStyle(e).backgroundColor;
          if (bg === "rgba(0, 0, 0, 0)" || bg === "transparent") continue;
          layers.push(bg);
          /* rgb() は不透明。rgba() / color(... / a) は半透明なので、さらに奥を見る。 */
          if (bg.startsWith("rgb(")) break;
        }
        const cs = getComputedStyle(el);
        rows.push({ sel, text: el.textContent.trim().slice(0, 16), fontPx: parseFloat(cs.fontSize), color: cs.color, layers });
      }
    }
    return rows;
  }, sels);
}

/* 1920 はロゴの副題（.brand small、1860px 以上でだけ出る）を含めて見る。1280 は Deck を
   詰める CSS（#160）の側を通すために見る。そこでは副題は出ないので対象から外す。 */
const WIDTHS = [
  { width: 1920, height: 900, skip: [] as string[] },
  { width: 1280, height: 720, skip: [".brand small"] },
];
for (const scheme of ["dark", "light"] as const) {
  for (const vp of WIDTHS) {
    test(`補助テキストが 4.5:1 以上・11px 以上で読める（${scheme}・${vp.width}・#155）`, async ({ page }) => {
      /* ルーラーは canvas に描くので、fillText の瞬間の font と fillStyle を拾う。 */
      await page.addInitScript(() => {
        const w = window as unknown as RulerLog;
        w.rulerText = [];
        const orig = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function (...args) {
          if (this.canvas.closest?.(".ruler")) w.rulerText.push({ font: this.font, fill: String(this.fillStyle) });
          return orig.apply(this, args);
        };
      });
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto("/");

      await load(page, [makeTone("a.wav", 150, 2), makeTone("b.wav", 300, 2)]);
      await menu(page, "追加", "ドラムを追加");
      await expect(page.getByTestId("drumpanel")).toBeVisible();
      await menu(page, "追加", "打ち込みを追加");
      await expect(page.locator(".rollpanel")).toBeVisible();
      /* パネル同士が重なるので、ボタンはクリック位置ではなく要素に直接押す。 */
      const press = (name: string) =>
        page.getByRole("button", { name, exact: true }).evaluate((b) => (b as HTMLElement).click());
      await press("b の移調・テンポ");
      await expect(page.getByTestId("stretchpanel")).toBeVisible();
      /* 最後に a の FX を開いて a を選択中にする（選択中ヘッダの背景が一番厳しい）。 */
      await press("a のエフェクト");
      await expect(page.getByTestId("fxpanel")).toBeVisible();
      await expect(page.getByTestId("track-head").first()).toHaveClass(/selected/);

      /* 作り直せていない印（#271）は、ドラム・打ち込みの作り直しを 2 回ずつ落として出す。 */
      await failRenders(page, 4);
      await setTempo(page, 100);
      await expect(page.locator(".head .stale-retry")).toHaveCount(2, { timeout: 15_000 });

      /* テンポのレーン（#216）は普段たたんであるので開く。 */
      await openMenu(page, "プロジェクト");
      await page.getByTestId("tempolane").click();
      await expect(page.locator(".tl-label")).toHaveCount(1);

      const rows = await collect(page);
      for (const sel of TARGETS.filter((t) => !vp.skip.includes(t)))
        expect(rows.some((r) => r.sel === sel), `${sel} が見つからない`).toBe(true);
      const bad: string[] = [];
      for (const r of rows) {
        const ratio = contrast(r.color, r.layers);
        if (ratio < MIN_CONTRAST || r.fontPx < MIN_FONT_PX)
          bad.push(`${r.sel} 「${r.text}」 ${r.fontPx}px ${ratio.toFixed(2)}:1`);
      }
      expect([...new Set(bad)], "コントラスト 4.5 未満または 11px 未満の文字").toEqual([]);

      /* 叩いている途中の TAP（#235）。1 回叩くと点灯する（やり直しの間隔の 4 秒は消えない）。
         点灯していない TAP は上で見たので、ここは点灯した方だけ。 */
      await page.getByTestId("tap").dispatchEvent("pointerdown", { button: 0 });
      const litRows = await collect(page, [".tap[data-tapping]"]);
      expect(litRows, ".tap[data-tapping] が見つからない").toHaveLength(1);
      for (const r of litRows) {
        expect(contrast(r.color, r.layers), `${r.sel} ${r.color}`).toBeGreaterThanOrEqual(MIN_CONTRAST);
        expect(r.fontPx).toBeGreaterThanOrEqual(MIN_FONT_PX);
      }

      /* ルーラーの目盛り: 塗り色と --panel のコントラスト、フォントの大きさ。 */
      const calls = () => page.evaluate(() => (window as unknown as RulerLog).rulerText);
      await expect.poll(async () => (await calls()).length).toBeGreaterThan(0);
      const panel = await page.evaluate(() => getComputedStyle(document.body).getPropertyValue("--panel").trim());
      const checkRuler = async () => {
        for (const c of await calls()) {
          const px = Number(c.font.match(/([\d.]+)px/)?.[1] ?? 0);
          expect(px, `ルーラーの font: ${c.font}`).toBeGreaterThanOrEqual(MIN_FONT_PX);
          expect(contrast(c.fill, [panel]), `ルーラーの色 ${c.fill} on ${panel}`).toBeGreaterThanOrEqual(MIN_CONTRAST);
        }
      };
      await checkRuler();
      /* 小節・拍の目盛り（#211）も同じ基準。時計の位置を押して切り替え、描き直しを待って見る。 */
      await page.evaluate(() => {
        (window as unknown as RulerLog).rulerText = [];
      });
      await page.getByTestId("clock-pos").evaluate((b) => (b as HTMLElement).click());
      await expect(page.getByTestId("clock-pos")).toHaveAttribute("aria-pressed", "true");
      await expect.poll(async () => (await calls()).length).toBeGreaterThan(0);
      await checkRuler();
    });
  }
}

/* 裏の処理の通知の前に残す削除の通知と「元に戻す」（#192）。ログの文（--text-dim）と
   見分けが付くこと（色が違う）と、#155 と同じ 4.5:1・11px の基準。削除の通知は
   書き出しの最中に消したときにだけ出るので、上のテストとは別に組む。 */
for (const scheme of ["dark", "light"] as const) {
  test(`取り消しに添える削除の通知が、ログの文と見分けられ 4.5:1 以上で読める（${scheme}・#192）`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await load(page, [makeTone("noteA.wav", 440, 2), makeTone("noteB.wav", 550, 2)]);
    /* 書き出しはメニューの項目（#160）。開いておき、項目と削除を同じタスクで押す。 */
    await openMenu(page, "書き出し");
    const exp = await page.getByRole("menuitem", { name: "WAV で書き出す", exact: true }).elementHandle();
    const del = await page.getByRole("button", { name: "noteB を削除", exact: true }).elementHandle();
    if (!exp || !del) throw new Error("button not found");
    /* 書き出しのレンダーが返る前に消す（同じタスクで続けて押す）。 */
    await page.evaluate(([x, y]) => {
      (x as HTMLElement).click();
      (y as HTMLElement).click();
    }, [exp, del] as const);
    await expect(page.getByTestId("log")).toContainText("書き出しました");
    await expect(page.getByTestId("log-undo-note")).toBeVisible();

    const sels = [".log-undo-note", ".log-undo"];
    const rows = await collect(page, sels);
    for (const sel of sels) expect(rows.some((r) => r.sel === sel), `${sel} が見つからない`).toBe(true);
    for (const r of rows) {
      expect(contrast(r.color, r.layers), `${r.sel} のコントラスト`).toBeGreaterThanOrEqual(MIN_CONTRAST);
      expect(r.fontPx, `${r.sel} の文字の大きさ`).toBeGreaterThanOrEqual(MIN_FONT_PX);
    }
    const [note, message] = await page.evaluate(() => [
      getComputedStyle(document.querySelector(".log-undo-note") as Element).color,
      getComputedStyle(document.querySelector(".log") as Element).color,
    ]);
    expect(note, "削除の通知の色がログの文と同じ").not.toBe(message);
  });
}

/** #RRGGBB を getComputedStyle の rgb() 表記に。 */
const hex = (s: string) => `rgb(${[1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16)).join(", ")})`;

/* トラック色・バス色を文字色から外しても、色の手がかりは残っていること（#156）。
   パネル見出しはトラック名の左の縦線、Deck のバス名は名前の前の丸に、それぞれの色がそのまま出る。 */
for (const scheme of ["dark", "light"] as const) {
  test(`パネル見出しとバス名にトラック色・バス色の印が残る（${scheme}・#156）`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await load(page, [makeTone("a.wav", 150, 2)]);
    await page.getByRole("button", { name: "a のエフェクト", exact: true }).evaluate((b) => (b as HTMLElement).click());
    await expect(page.getByTestId("fxpanel")).toBeVisible();

    const marks = await page.evaluate(() => {
      const b = document.querySelector(".fxpanel .fx-top b") as HTMLElement;
      const head = document.querySelector("[data-testid=track-head]") as HTMLElement;
      /* --tc はトラックヘッダの左の帯と同じ色。計算値どうしで比べるため、同じ色を border に通して正規化する。 */
      const probe = document.createElement("i");
      probe.style.borderLeft = `1px solid ${getComputedStyle(head).getPropertyValue("--tc")}`;
      document.body.append(probe);
      const trackColor = getComputedStyle(probe).borderLeftColor;
      probe.remove();
      const cs = getComputedStyle(b);
      return {
        bar: { color: cs.borderLeftColor, width: parseFloat(cs.borderLeftWidth), trackColor },
        /* 丸はバス名の行の頭（.busname-row の ::before）にある（#209）。--bc は .buspot に載る。 */
        dots: Array.from(document.querySelectorAll(".busname-row")).map((s) => ({
          bg: getComputedStyle(s, "::before").backgroundColor,
          w: parseFloat(getComputedStyle(s, "::before").width),
          bc: (s.closest(".buspot") as HTMLElement).style.getPropertyValue("--bc"),
        })),
      };
    });
    expect(marks.bar.width, "見出しの縦線の幅").toBeGreaterThanOrEqual(2);
    expect(marks.bar.color, "見出しの縦線がトラック色").toBe(marks.bar.trackColor);
    expect(marks.dots).toHaveLength(3);
    for (const d of marks.dots) {
      expect(d.w, "バスの丸の大きさ").toBeGreaterThanOrEqual(4);
      expect(d.bg, "バスの丸がバス色").toBe(hex(d.bc));
    }
  });
}

/* 11px にしたことで、長いトラック名のときに新しく折り返さないこと（#155 のレビュー）。
   FX パネルの見出しの注記が3行に折れてパネルが伸びる／クリップ名が2行に折れて波形に載る、の2件。 */
const LONG = "Lead Vocal - Final Take (comped) v3";
/* 以前はここで「FX パネルの高さ ≤ 315px（11px 化の前の main の値）」を見ていた。パネルが
   タイムラインの上に浮いていて、伸びた分だけトラック列を覆ったため。ドック（#152）では
   パネルはタイムラインに重ならず、高さはドックの上限（40dvh）で頭打ちになる——上限で
   止まって中がスクロールするだけなので、高さの値では中身が伸びた退行（#178）を拾えない。
   代わりに、1440×900 で FX だけを開いたとき中身がパネルに収まる（中でスクロールしない）ことを
   見る。注記の折り返しや2列（コンテナクエリ）が崩れて中身が伸びると、ここで落ちる。 */

for (const [w, h] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`長いトラック名でも FX パネルの見出しとクリップ名が1行に収まる（${w}×${h}・#155）`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await load(page, [makeTone(`${LONG}.wav`, 220, 3), makeTone("b.wav", 330, 3)]);
    await page
      .getByRole("button", { name: `${LONG} のエフェクト`, exact: true })
      .evaluate((b) => (b as HTMLElement).click());
    const panel = page.getByTestId("fxpanel");
    await expect(panel).toBeVisible();

    /* 1行＝高さが line-height 以下。全部集めてから soft で見て、どれが折れたか一度に分かるようにする。 */
    const boxes = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".fxpanel .fx-top span, .clip .tag")).map((el) => ({
        what: `${el.classList.contains("tag") ? "クリップ名" : "FX 見出し"}「${el.textContent}」`,
        w: el.getBoundingClientRect().width,
        h: el.getBoundingClientRect().height,
        lh: parseFloat(getComputedStyle(el).lineHeight),
      })),
    );
    expect(boxes.filter((b) => b.what.startsWith("クリップ名"))).toHaveLength(2);
    /* クリップ名のチップは名前の長さぶんだけ。left と right を両方決めるとクリップ幅いっぱいに伸びる。 */
    const short = boxes.find((b) => b.what === "クリップ名「b」");
    expect.soft(short?.w ?? Infinity, "短い名前のチップの幅").toBeLessThan(40);
    for (const b of boxes) expect.soft(b.h, `${b.what} が1行（${b.lh}px）を超える`).toBeLessThanOrEqual(b.lh + 1);
    const fit = await panel.evaluate((el) => ({
      top: el.getBoundingClientRect().top,
      stageBottom: document.querySelector(".stage")!.getBoundingClientRect().bottom,
      scrollH: el.scrollHeight,
      clientH: el.clientHeight,
    }));
    expect.soft(fit.top, "FX パネルがタイムラインに重ならない").toBeGreaterThanOrEqual(fit.stageBottom);
    if (w === 1440) expect.soft(fit.scrollH, "FX パネルの中身が収まる（中でスクロールしない）").toBeLessThanOrEqual(fit.clientH);
  });
}

/* ── 塗り（ON 状態）の上の文字（#174）──────────────────────────────────
   押されている状態を示す塗りのボタンは、ON のときだけ文字色と背景色が入れ替わる。
   その組み合わせ（--accent-ink / --accent、--danger-ink / --danger、--hue-ink / バス色）が
   両テーマで 4.5:1 以上あること。文字は 11px 前後の太字なので大きい文字の 3:1 は当てはまらない。
   再生・ループ・録音のキーは SVG のアイコンだが、fill は currentColor なので color で見る。 */

/** 要素自身から祖先へ、不透明な背景に当たるまでの背景色と、要素の文字色。 */
function filled(page: Page, selector: string) {
  return page.locator(selector).evaluateAll((els) =>
    els
      .filter((el) => el.getBoundingClientRect().width > 0)
      .map((el) => {
        const layers: string[] = [];
        for (let e: Element | null = el; e; e = e.parentElement) {
          const bg = getComputedStyle(e).backgroundColor;
          if (bg === "rgba(0, 0, 0, 0)" || bg === "transparent") continue;
          layers.push(bg);
          if (bg.startsWith("rgb(")) break;
        }
        return {
          text: (el.textContent?.trim() || el.getAttribute("aria-label") || "").slice(0, 16),
          color: getComputedStyle(el).color,
          layers,
        };
      }),
  );
}

for (const scheme of ["dark", "light"] as const) {
  test(`ON 状態の塗りボタンの文字が 4.5:1 以上で読める（${scheme}・#174）`, async ({ page }) => {
    /* MIDI 録音（♪）を ON にするため、入力ポート1つの MIDIAccess を差し込む（midiin.spec.ts と同じ）。 */
    await page.addInitScript(() => {
      const input = { id: "fake", name: "Fake Keys", addEventListener() {}, removeEventListener() {} };
      (navigator as { requestMIDIAccess?: unknown }).requestMIDIAccess = () =>
        Promise.resolve({ inputs: new Map([["fake", input]]) });
    });
    /* .key の背景は 0.12s かけて変わるので、途中の色を測らないよう動きを止める。 */
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    const bad: string[] = [];
    const seen = new Set<string>();
    /** いま ON になっている selector の要素を全部測る。1個も無ければ失敗にする（素通り防止）。 */
    const check = async (what: string, selector: string) => {
      const rows = await filled(page, selector);
      expect(rows.length, `${what}（${selector}）が見つからない`).toBeGreaterThan(0);
      seen.add(what);
      for (const r of rows) {
        const ratio = contrast(r.color, r.layers);
        if (ratio < MIN_CONTRAST) bad.push(`${what}「${r.text}」 ${r.color} on ${r.layers.join(" / ")} ${ratio.toFixed(2)}:1`);
      }
    };
    const press = (name: string | RegExp) =>
      page.getByRole("button", { name, exact: typeof name === "string" }).evaluate((b) => (b as HTMLElement).click());

    await load(page, [makeTone("a.wav", 150, 6), makeTone("b.wav", 300, 6), makeTone("c.wav", 450, 6)]);
    const heads = page.getByTestId("track-head");

    /* S（a）・M（b）・バス 1 / 2 / 3（a / b / c）。 */
    await press("a をソロ");
    await press("b をミュート");
    for (const [i, bus] of (["strings", "winds", "keys"] as const).entries()) {
      /* 割り当ては1本ずつ順に（並べるとログと再描画が入り乱れる）。 */
      // oxlint-disable-next-line no-await-in-loop
      await heads.nth(i).getByTestId(`bus-${bus}`).click();
      // oxlint-disable-next-line no-await-in-loop
      await expect(heads.nth(i).getByTestId(`bus-${bus}`)).toHaveAttribute("aria-pressed", "true");
    }
    await check("S", '.head .tog:not(.x)[aria-pressed="true"]');
    await check("M", '.head .tog.x[aria-pressed="true"]');
    await check("バス", '.bus-seg[aria-pressed="true"]');

    /* 自動保存はプロジェクトメニューの項目（menuitemcheckbox）になり、塗りボタンでは
       なくなった（#160）。代わりに、同じメニューの危険な項目に乗せたときの塗りを測る。 */
    await openMenu(page, "プロジェクト");
    await page.getByRole("menuitem", { name: "新規プロジェクト" }).hover();
    await check("Deck メニューの新規プロジェクト（hover）", ".deck-menu button.danger:hover");
    await closeMenu(page);

    /* ピアノロールの長さ・音色の選択。 */
    await menu(page, "追加", "打ち込みを追加");
    await expect(page.locator(".rollpanel")).toBeVisible();
    await check("ロールの長さ・音色", ".roll-lens .tog.on");

    /* ルーラーで区間を引くとループが入る。続けて a の FX を開き、A/B 比較の A を押下にする。 */
    const ruler = await page.getByTestId("ruler").boundingBox();
    if (!ruler) throw new Error("ruler not found");
    await page.mouse.move(ruler.x + 70, ruler.y + ruler.height / 2);
    await page.mouse.down();
    await page.mouse.move(ruler.x + 210, ruler.y + ruler.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByRole("button", { name: "ループ", exact: true })).toHaveAttribute("aria-pressed", "true");
    await check("ループ", ".key.lit");
    await press("a のエフェクト");
    const fx = page.getByTestId("fxpanel");
    await expect(fx).toBeVisible();
    await check("ヘッダのトグル（S / M / FX / R など）", '.head .tog[aria-pressed="true"]');
    /* パネル同士が重なるので、パネル内のボタンも要素に直接押す。 */
    await fx.getByRole("button", { name: /FXをA.B比較/ }).evaluate((b) => (b as HTMLElement).click());
    const sideA = fx.getByRole("button", { name: "A: FXなし" });
    await expect(sideA).toHaveAttribute("aria-pressed", "true");
    await expect(sideA).toBeEnabled();
    await check("A/B の選択側", '.fxpanel .ghost[aria-pressed="true"]');
    await fx.getByRole("button", { name: "比較を停止" }).evaluate((b) => (b as HTMLElement).click());

    /* 再生中（.key.lit がループと再生の2つになる）。 */
    await press("再生");
    await expect(page.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
    await expect(page.locator(".key.lit")).toHaveCount(2);
    await check("再生中", ".key.lit");
    await press("一時停止");

    /* 録音中の ●（フェイクマイク）と ♪（フェイク MIDI）。 */
    await press("マイクから録音");
    await expect(page.getByRole("button", { name: "録音を停止", exact: true })).toHaveAttribute("aria-pressed", "true");
    await check("録音中 ●", ".key.rec");
    await press("録音を停止");
    await expect(page.getByRole("button", { name: "マイクから録音", exact: true })).toBeEnabled({ timeout: 10_000 });
    await press("MIDI キーボードから録音");
    await expect(page.getByRole("button", { name: "MIDI 録音を停止", exact: true })).toHaveAttribute("aria-pressed", "true");
    await check("MIDI 録音中 ♪", ".key.rec");
    await press("MIDI 録音を停止");

    /* クリップの右クリックメニューの「削除」に乗せたとき（--danger の塗り）。 */
    await page.getByTestId("clip").first().click({ button: "right" });
    const ctx = page.getByTestId("ctxmenu");
    await expect(ctx).toBeVisible();
    await ctx.getByRole("menuitem", { name: "削除" }).hover();
    await check("メニューの削除（hover）", ".ctxmenu button.danger:hover");

    expect(seen.size).toBe(12);
    expect([...new Set(bad)], "塗りの上で 4.5:1 未満の文字").toEqual([]);
  });
}

/* ── ドロップのオーバーレイ（#201）──────────────────────────────────────
   ファイルをドラッグしたときの「ドロップして読み込む」（.catch）は 19px・太さ 400 なので
   大きい文字には当たらず、基準は 4.5:1。.catch は .stage 全面に重なる兄弟要素で、
   祖先をたどっても実際に後ろに見えるもの（レーン / ヘッダ / 地の色）は出てこない。
   そこで文字の上の数点で、.catch を除いた elementsFromPoint の一番手前から祖先へ背景を集め、
   その手前に .catch 自身の半透明の塗り（--accent-soft）を重ねた色を実効背景とする。 */

/** .stage に dragenter を1回送ってオーバーレイを出す（App.tsx はファイルの有無を見ず深さで数える）。 */
async function showDropOverlay(page: Page) {
  await page.locator(".stage").evaluate((stage) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(8)], "x.wav", { type: "audio/wav" }));
    stage.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await expect(page.locator(".stage")).toHaveClass(/armed/);
  await expect(page.locator(".catch")).toBeVisible();
}

/** 文字の左端・中央・右端（縦は中央）それぞれで、文字色と手前から奥への背景の層。 */
function dropOverlaySamples(page: Page) {
  return page.locator(".catch").evaluate((cat) => {
    const range = document.createRange();
    range.selectNodeContents(cat);
    const r = range.getBoundingClientRect();
    const own = getComputedStyle(cat).backgroundColor;
    const y = r.top + r.height / 2;
    return [0.05, 0.5, 0.95].map((f) => {
      const x = r.left + r.width * f;
      const under = document.elementsFromPoint(x, y).find((e) => e !== cat && !cat.contains(e));
      const layers = [own];
      for (let e: Element | null = under ?? null; e; e = e.parentElement) {
        const bg = getComputedStyle(e).backgroundColor;
        if (bg === "rgba(0, 0, 0, 0)" || bg === "transparent") continue;
        layers.push(bg);
        if (bg.startsWith("rgb(")) break;
      }
      return {
        at: `${Math.round(f * 100)}% の位置（下は .${under?.className.toString().split(" ")[0] ?? "?"}）`,
        fontPx: parseFloat(getComputedStyle(cat).fontSize),
        weight: Number(getComputedStyle(cat).fontWeight),
        color: getComputedStyle(cat).color,
        layers,
      };
    });
  });
}

for (const scheme of ["dark", "light"] as const) {
  test(`ドロップのオーバーレイの文字が 4.5:1 以上で読める（${scheme}・#201）`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    const bad: string[] = [];
    const measure = async (where: string) => {
      await showDropOverlay(page);
      const rows = await dropOverlaySamples(page);
      expect(rows).toHaveLength(3);
      for (const r of rows) {
        /* 大きい文字（24px 以上か 18.66px 以上の太字）なら 3:1 でよいが、今は当たらない前提で 4.5 を見る。 */
        expect(r.fontPx >= 24 || (r.fontPx >= 18.66 && r.weight >= 700), "大きい文字の扱いになっている").toBe(false);
        const ratio = contrast(r.color, r.layers);
        if (ratio < MIN_CONTRAST) bad.push(`${where} ${r.at} ${r.color} on ${r.layers.join(" / ")} ${ratio.toFixed(2)}:1`);
      }
      /* 片付け: dragleave で深さを 0 に戻す。 */
      await page.locator(".stage").evaluate((s) => s.dispatchEvent(new DragEvent("dragleave", { bubbles: true })));
      await expect(page.locator(".stage")).not.toHaveClass(/armed/);
    };

    /* トラックの無い所（地の色）と、レーンの上（トラックを並べて文字の下までレーンで埋める）。 */
    await measure("トラックなし");
    await load(page, Array.from({ length: 8 }, (_, i) => makeTone(`t${i}.wav`, 150 + 50 * i, 1)));
    await measure("レーンの上");

    expect(bad, "オーバーレイの文字が 4.5:1 未満").toEqual([]);
  });
}
