import { describe, expect, it } from "vitest";
import {
  cloneFxChain,
  dbToGain,
  defaultFxChain,
  findFx,
  FX_DEFAULTS,
  fxChainFromLegacy,
  fxIsFlat,
  grReading,
  nextCompActive,
  GR_ACTIVE_OFF_DB,
  GR_ACTIVE_ON_DB,
  isLegacyFx,
  normalizeFxChain,
  readFxChain,
  type FxItem,
} from "./fx";

const legacy = {
  eq: { low: -6, mid: 2, high: 0 },
  comp: { on: true, threshold: -30, ratio: 8, attack: 0.01, release: 0.4 },
};

describe("defaultFxChain", () => {
  it("既定の並びは EQ → Comp。EQ は素通し、コンプは OFF", () => {
    const chain = defaultFxChain();
    expect(chain.map((x) => x.type)).toEqual(["eq3", "comp"]);
    expect(chain.map((x) => x.on)).toEqual([true, false]);
    expect(fxIsFlat(chain[0])).toBe(true);
    expect(readFxChain(chain)).toEqual(chain);
  });

  it("呼ぶたびに別の実体を返す（トラック同士で共有しない）", () => {
    const a = defaultFxChain();
    const b = defaultFxChain();
    a[0].params = { low: 3, mid: 0, high: 0 };
    expect(b).toEqual(defaultFxChain());
  });
});

describe("fxChainFromLegacy", () => {
  it("{ eq, comp } を既定の並びの 2 要素にする。コンプの on は要素の on になる", () => {
    /* knee / makeup（#247）はその頃に無かったので、足す前と同じ音になる既定値（30 / 0）。 */
    expect(fxChainFromLegacy(legacy)).toEqual([
      { id: "eq3", type: "eq3", on: true, params: { low: -6, mid: 2, high: 0 } },
      { id: "comp", type: "comp", on: true, params: { threshold: -30, ratio: 8, attack: 0.01, release: 0.4, knee: 30, makeup: 0 } },
    ]);
  });

  it("既定値の古い保存は、既定の配列と同じになる", () => {
    const old = { eq: { low: 0, mid: 0, high: 0 }, comp: { on: false, threshold: -24, ratio: 4, attack: 0.003, release: 0.25 } };
    expect(fxChainFromLegacy(old)).toEqual(defaultFxChain());
  });

  it("元のオブジェクトを共有しない", () => {
    const chain = fxChainFromLegacy(legacy);
    expect(chain[0].params).not.toBe(legacy.eq);
    expect(chain[1].params).not.toHaveProperty("on");
  });
});

describe("isLegacyFx", () => {
  it("古い形の欠け・型違いを弾く", () => {
    expect(isLegacyFx(legacy)).toBe(true);
    expect(isLegacyFx({ eq: { low: 0, mid: 0 }, comp: legacy.comp })).toBe(false);
    expect(isLegacyFx({ eq: legacy.eq, comp: { ...legacy.comp, on: "yes" } })).toBe(false);
    expect(isLegacyFx({ eq: legacy.eq })).toBe(false);
    expect(isLegacyFx(null)).toBe(false);
  });

});

describe("readFxChain", () => {
  const [eq, comp] = defaultFxChain();

  it("正しい配列はそのままの値で読める（並びも保つ）。空の配列も正当", () => {
    expect(readFxChain([])).toEqual([]);
    expect(readFxChain([comp, eq])).toEqual([comp, eq]);
  });

  it("配列でない・知らない種類・数でないパラメータ・空の id・重複した id は読まない", () => {
    expect(readFxChain({ 0: eq })).toBeNull();
    expect(readFxChain([{ ...eq, type: "delay" }])).toBeNull();
    /* プロトタイプにある名前を種類として通さない。 */
    expect(readFxChain([{ ...eq, type: "toString" }])).toBeNull();
    expect(readFxChain([{ ...eq, params: { low: 0, mid: "0", high: 0 } }])).toBeNull();
    expect(readFxChain([{ ...comp, params: { ...comp.params, release: Number.NaN } }])).toBeNull();
    expect(readFxChain([{ ...comp, params: { ...comp.params, ratio: null } }])).toBeNull();
    expect(readFxChain([{ ...eq, id: "" }])).toBeNull();
    expect(readFxChain([{ ...eq, on: 1 }])).toBeNull();
    expect(readFxChain([{ ...eq, params: undefined }])).toBeNull();
    expect(readFxChain([eq, { ...comp, id: eq.id }])).toBeNull();
  });

  /* 既にある種類にパラメータを足した版（例: コンプに knee）が、足す前の保存を
     読めること。全キーを要求すると、足しただけで前の保存がプロジェクトごと読めなくなる。 */
  it("欠けたパラメータは既定値で補って読む", () => {
    const partial = [
      { id: "c", type: "comp", on: true, params: { threshold: -40, ratio: 8 } },
      { id: "e", type: "eq3", on: true, params: {} },
    ];
    expect(readFxChain(partial)).toEqual([
      { id: "c", type: "comp", on: true, params: { threshold: -40, ratio: 8, attack: 0.003, release: 0.25, knee: 30, makeup: 0 } },
      { id: "e", type: "eq3", on: true, params: { low: 0, mid: 0, high: 0 } },
    ]);
  });

  it("知らないパラメータは落とす（別の種類のパラメータが紛れていても、その種類の形に揃う）", () => {
    const read = readFxChain([{ ...eq, params: { ...eq.params, low: -3, q: 2, ...comp.params } }]);
    expect(read).toEqual([{ ...eq, params: { low: -3, mid: 0, high: 0 } }]);
  });

  it("読んだ結果は元のオブジェクトを共有しない", () => {
    const read = readFxChain([eq]);
    expect(read?.[0]).not.toBe(eq);
    expect(read?.[0].params).not.toBe(eq.params);
  });
});

describe("normalizeFxChain", () => {
  it("範囲外の値を今の実装の範囲に丸める。並び・id・on は変えない", () => {
    const wild: FxItem[] = [
      { id: "c", type: "comp", on: true, params: { threshold: -90, ratio: 99, attack: 0, release: 5, knee: 50, makeup: -6 } },
      { id: "e", type: "eq3", on: false, params: { low: -40, mid: 3, high: 40 } },
    ];
    expect(normalizeFxChain(wild)).toEqual([
      { id: "c", type: "comp", on: true, params: { threshold: -60, ratio: 20, attack: 0.001, release: 1, knee: 40, makeup: 0 } },
      { id: "e", type: "eq3", on: false, params: { low: -12, mid: 3, high: 12 } },
    ]);
  });

  it("写しを返す（保存から読んだオブジェクトを Engine の状態と共有しない）", () => {
    const src = defaultFxChain();
    const out = normalizeFxChain(src);
    expect(out).toEqual(src);
    expect(out[0]).not.toBe(src[0]);
    expect(out[0].params).not.toBe(src[0].params);
  });

  it("知らないキーは落とす", () => {
    const [eq] = defaultFxChain();
    const extra = { ...eq, params: { ...eq.params, q: 2 } } as unknown as FxItem;
    expect(normalizeFxChain([extra])[0].params).toEqual({ low: 0, mid: 0, high: 0 });
  });
});

describe("fxIsFlat / findFx / cloneFxChain", () => {
  it("EQ は全バンド 0dB のときだけ素通し。コンプは値によらず素通しではない", () => {
    const [eq, comp] = defaultFxChain();
    expect(fxIsFlat(eq)).toBe(true);
    expect(fxIsFlat({ ...eq, params: { low: 0, mid: 0.5, high: 0 } } as FxItem)).toBe(false);
    expect(fxIsFlat(comp)).toBe(false);
  });

  it("findFx は並びによらず、その種類の最初の 1 つを返す", () => {
    const [eq, comp] = defaultFxChain();
    expect(findFx([comp, eq], "eq3")).toBe(eq);
    expect(findFx([comp], "eq3")).toBeUndefined();
  });

  it("cloneFxChain は深い写し", () => {
    const src = fxChainFromLegacy(legacy);
    const copy = cloneFxChain(src);
    expect(copy).toEqual(src);
    copy[0].params = { low: 9, mid: 9, high: 9 };
    (copy[1].params as { ratio: number }).ratio = 1;
    expect(src).toEqual(fxChainFromLegacy(legacy));
  });
});

/* #247: コンプに knee / makeup を足した。足す前（#260 の配列の形）の保存は、その 2 つが
   無いだけで、読めば既定値で補われ、足す前と同じ音になる（knee 30 はノードの既定値、
   makeup 0dB は倍率 1）。範囲の外は丸める。 */
describe("コンプの knee / makeup（#247）", () => {
  const before = { id: "comp", type: "comp", on: true, params: { threshold: -30, ratio: 8, attack: 0.01, release: 0.4 } };

  it("knee / makeup の無い保存は、30 / 0 で補って読める（ほかの値はそのまま）", () => {
    expect(readFxChain([before])).toEqual([{ ...before, params: { ...before.params, knee: 30, makeup: 0 } }]);
  });

  it("補った値は、足す前と同じ音になる値（knee はノードの既定 30dB・makeup は倍率 1）", () => {
    const [read] = readFxChain([before])!;
    if (read.type !== "comp") throw new Error("comp で読めていない");
    /* DynamicsCompressorNode.knee の既定値は 30（Web Audio の仕様）。足す前はこの値で鳴っていた。 */
    expect(read.params.knee).toBe(30);
    expect(dbToGain(read.params.makeup)).toBe(1);
    expect(FX_DEFAULTS.comp).toMatchObject({ knee: 30, makeup: 0 });
  });

  it("片方だけある保存も、ある方は残して無い方を補う", () => {
    const half = { ...before, params: { ...before.params, makeup: 6 } };
    expect(readFxChain([half])).toEqual([{ ...before, params: { ...before.params, knee: 30, makeup: 6 } }]);
  });

  it("数でない knee / makeup は壊れた保存として読まない", () => {
    expect(readFxChain([{ ...before, params: { ...before.params, makeup: "6" } }])).toBeNull();
    expect(readFxChain([{ ...before, params: { ...before.params, knee: null } }])).toBeNull();
  });

  it("makeup は 0〜+24dB、knee は 0〜40dB に丸める", () => {
    const [read] = normalizeFxChain(readFxChain([{ ...before, params: { ...before.params, knee: -5, makeup: 30 } }])!);
    expect(read.params).toMatchObject({ knee: 0, makeup: 24 });
  });
});

describe("dbToGain", () => {
  it("0dB は 1、+6dB は約 2 倍、+24dB は約 15.85 倍", () => {
    expect(dbToGain(0)).toBe(1);
    expect(dbToGain(6)).toBeCloseTo(1.995, 3);
    expect(dbToGain(24)).toBeCloseTo(15.85, 2);
  });
});

describe("grReading", () => {
  it("掛かっていなければ 0。-0 を出さない", () => {
    expect(grReading(0)).toEqual({ db: -0, fill: 0, label: "0.0 dB" });
    expect(grReading(-0.04).label).toBe("0.0 dB");
  });

  it("dB を 0.1 刻みで出し、メーターは -20dB で振り切る", () => {
    expect(grReading(-4.24)).toMatchObject({ label: "-4.2 dB", fill: 4.24 / 20 });
    expect(grReading(-35)).toMatchObject({ label: "-35.0 dB", fill: 1 });
  });

  it("符号が正で返る実装でも、壊れた値でも 0 以下として読む", () => {
    expect(grReading(3).db).toBe(-3);
    expect(grReading(Number.NaN)).toMatchObject({ db: 0, label: "0.0 dB" });
  });

});

/* PR #287 のレビュー指摘 2。点けると消すのしきい値が同じだと、GR が -0.5dB 前後を
   行き来するあいだヘッダの枠がフレームごとに点滅する。 */
describe("nextCompActive（ヘッダの印のヒステリシス）", () => {
  it("消えているときは -0.5dB より深くなって初めて点く", () => {
    expect(GR_ACTIVE_ON_DB).toBe(-0.5);
    expect(nextCompActive(false, -0.4)).toBe(false);
    expect(nextCompActive(false, -0.5)).toBe(true);
    expect(nextCompActive(false, -6)).toBe(true);
  });

  it("点いているときは -0.2dB より浅くなるまで消えない", () => {
    expect(GR_ACTIVE_OFF_DB).toBe(-0.2);
    expect(nextCompActive(true, -0.3)).toBe(true);
    expect(nextCompActive(true, -0.2)).toBe(true);
    expect(nextCompActive(true, -0.1)).toBe(false);
    expect(nextCompActive(true, 0)).toBe(false);
  });

  it("-0.5dB 前後を行き来しても、点いたら消えず、消えたら点かない", () => {
    const wobble = [-0.45, -0.55, -0.45, -0.55, -0.35, -0.6, -0.3];
    let on = false;
    const seen = wobble.map((db) => (on = nextCompActive(on, db)));
    /* 最初に -0.55 で点いた後は、-0.3〜-0.45 に戻っても点いたまま。 */
    expect(seen).toEqual([false, true, true, true, true, true, true]);
    let off = true;
    const fading = [-0.15, -0.3, -0.15, -0.4].map((db) => (off = nextCompActive(off, db)));
    /* 一度消えたら、-0.5dB より深くならない限り点き直さない。 */
    expect(fading).toEqual([false, false, false, false]);
  });
});
