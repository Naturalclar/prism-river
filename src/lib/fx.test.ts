import { describe, expect, it } from "vitest";
import {
  cloneFxChain,
  defaultFxChain,
  findFx,
  fxChainFromLegacy,
  fxIsFlat,
  isFxChain,
  isLegacyFx,
  normalizeFxChain,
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
    expect(isFxChain(chain)).toBe(true);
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
    expect(fxChainFromLegacy(legacy)).toEqual([
      { id: "eq3", type: "eq3", on: true, params: { low: -6, mid: 2, high: 0 } },
      { id: "comp", type: "comp", on: true, params: { threshold: -30, ratio: 8, attack: 0.01, release: 0.4 } },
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

describe("isLegacyFx / isFxChain", () => {
  it("古い形の欠け・型違いを弾く", () => {
    expect(isLegacyFx(legacy)).toBe(true);
    expect(isLegacyFx({ eq: { low: 0, mid: 0 }, comp: legacy.comp })).toBe(false);
    expect(isLegacyFx({ eq: legacy.eq, comp: { ...legacy.comp, on: "yes" } })).toBe(false);
    expect(isLegacyFx({ eq: legacy.eq })).toBe(false);
    expect(isLegacyFx(null)).toBe(false);
  });

  it("配列でない・知らない種類・数でないパラメータ・空の id・重複した id を弾く", () => {
    const [eq, comp] = defaultFxChain();
    expect(isFxChain([])).toBe(true);
    expect(isFxChain([comp, eq])).toBe(true);
    expect(isFxChain({ 0: eq })).toBe(false);
    expect(isFxChain([{ ...eq, type: "delay" }])).toBe(false);
    expect(isFxChain([{ ...eq, params: { low: 0, mid: "0", high: 0 } }])).toBe(false);
    expect(isFxChain([{ ...comp, params: { threshold: -24, ratio: 4, attack: 0.003, release: Number.NaN } }])).toBe(false);
    expect(isFxChain([{ ...eq, id: "" }])).toBe(false);
    expect(isFxChain([eq, { ...comp, id: eq.id }])).toBe(false);
    /* eq3 の id に comp のパラメータ、のような取り違えも弾く。 */
    expect(isFxChain([{ ...eq, params: comp.params }])).toBe(false);
  });
});

describe("normalizeFxChain", () => {
  it("範囲外の値を今の実装の範囲に丸める。並び・id・on は変えない", () => {
    const wild: FxItem[] = [
      { id: "c", type: "comp", on: true, params: { threshold: -90, ratio: 99, attack: 0, release: 5 } },
      { id: "e", type: "eq3", on: false, params: { low: -40, mid: 3, high: 40 } },
    ];
    expect(normalizeFxChain(wild)).toEqual([
      { id: "c", type: "comp", on: true, params: { threshold: -60, ratio: 20, attack: 0.001, release: 1 } },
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
