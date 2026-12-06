import { describe, expect, it } from "vitest";
import { defaultFxChain, eqFromLegacy, FX_DEFAULTS, type FxItem } from "../lib/fx";
import { insertFxChain, PASS_Q_DB, type FxUnit } from "./graph";

/* Web Audio の代わり。ノードは「種類」と「どこへ繋がっているか」だけを覚える。
   insertFxChain が見るのは connect / disconnect と AudioParam の value だけ。 */
type FakeNode = { kind: string; outs: FakeNode[]; [param: string]: unknown };

function fakeNode(kind: string, params: string[] = []): FakeNode {
  const node: FakeNode = {
    kind,
    outs: [],
    connect(to: FakeNode) {
      node.outs.push(to);
    },
    disconnect(to?: FakeNode) {
      node.outs = to ? node.outs.filter((x) => x !== to) : [];
    },
  };
  for (const p of params) node[p] = { value: 0 };
  return node;
}

function fakeCtx() {
  const made: FakeNode[] = [];
  const make = (kind: string, params: string[]) => {
    const node = fakeNode(kind, params);
    made.push(node);
    return node;
  };
  const ctx = {
    createBiquadFilter: () => Object.assign(make("biquad", ["frequency", "gain", "Q"]), { type: "lowpass" }),
    createDynamicsCompressor: () => make("comp", ["threshold", "ratio", "attack", "release", "knee"]),
    /* コンプのユニットの中のメイクアップ（#247）。今のところ GainNode を作るのはここだけ。 */
    createGain: () => make("makeup", ["gain"]),
  };
  return { ctx: ctx as unknown as BaseAudioContext, made };
}

/** input から output まで辿った種類の並び（分岐しない前提）。 */
function path(input: FakeNode, output: FakeNode): string[] {
  const kinds: string[] = [];
  let at = input;
  while (at !== output) {
    kinds.push(at.kind);
    expect(at.outs).toHaveLength(1);
    at = at.outs[0];
  }
  return [...kinds, output.kind];
}

const ends = () => ({ input: fakeNode("in"), output: fakeNode("out") });
const wire = (ctx: BaseAudioContext, e: ReturnType<typeof ends>, chain: FxItem[], opts?: Parameters<typeof insertFxChain>[4]) =>
  insertFxChain(ctx, e.input as unknown as AudioNode, e.output as unknown as AudioNode, chain, opts);
const value = (node: FakeNode, param: string) => (node[param] as { value: number }).value;

const eq = (over: Partial<FxItem> = {}): FxItem =>
  ({ id: "eq", type: "eq", on: true, params: eqFromLegacy({ low: -6, mid: 2, high: 1 }), ...over }) as FxItem;
const comp = (over: Partial<FxItem> = {}): FxItem =>
  ({ id: "comp", type: "comp", on: true, params: { threshold: -30, ratio: 8, attack: 0.01, release: 0.4, knee: 30, makeup: 0 }, ...over }) as FxItem;

describe("insertFxChain", () => {
  it("配列の並びどおりに、入力と出力の間へ挿す", () => {
    const { ctx } = fakeCtx();
    const a = ends();
    wire(ctx, a, [eq(), comp()]);
    expect(path(a.input, a.output)).toEqual(["in", "biquad", "biquad", "biquad", "comp", "makeup", "out"]);
    const b = ends();
    wire(ctx, b, [comp(), eq()]);
    expect(path(b.input, b.output)).toEqual(["in", "comp", "makeup", "biquad", "biquad", "biquad", "out"]);
  });

  it("空の配列・全部 OFF なら直結で、tail は入力ノード", () => {
    const { ctx, made } = fakeCtx();
    const a = ends();
    expect(wire(ctx, a, []).tail).toBe(a.input);
    expect(path(a.input, a.output)).toEqual(["in", "out"]);
    const b = ends();
    expect(wire(ctx, b, [eq({ on: false }), comp({ on: false })]).tail).toBe(b.input);
    expect(path(b.input, b.output)).toEqual(["in", "out"]);
    expect(made).toHaveLength(0);
  });

  it("素通しの EQ は、書き出し側（既定）では省き、keepFlat では挟んだままにする", () => {
    const { ctx } = fakeCtx();
    const chain = defaultFxChain();
    const off = ends();
    wire(ctx, off, chain);
    expect(path(off.input, off.output)).toEqual(["in", "out"]);
    const live = ends();
    wire(ctx, live, chain, { keepFlat: true });
    expect(path(live.input, live.output)).toEqual(["in", ...Array(6).fill("biquad"), "out"]);
  });

  it("tail は出力の直前のノード（Room の取り出し口）", () => {
    const { ctx } = fakeCtx();
    const e = ends();
    const { tail } = wire(ctx, e, [eq(), comp()]);
    expect((tail as unknown as FakeNode).kind).toBe("makeup");
    expect((tail as unknown as FakeNode).outs).toEqual([e.output]);
  });

  it("パラメータをノードへ写す", () => {
    const { ctx, made } = fakeCtx();
    wire(ctx, ends(), [eq(), comp()]);
    expect(made.slice(0, 3).map((n) => value(n, "gain"))).toEqual([-6, 2, 1]);
    /* 古い 3 バンドと同じ種類・周波数・Q（#246 より前の固定値）。 */
    expect(made.slice(0, 3).map((n) => n.type)).toEqual(["lowshelf", "peaking", "highshelf"]);
    expect(made.slice(0, 3).map((n) => value(n, "frequency"))).toEqual([200, 1000, 4000]);
    expect(value(made[1], "Q")).toBe(1);
    expect(["threshold", "ratio", "attack", "release", "knee"].map((p) => value(made[3], p))).toEqual([-30, 8, 0.01, 0.4, 30]);
    expect(value(made[4], "gain")).toBe(1);
  });

  it("units を渡すと、張り直してもノードを使い回す（OFF にしても捨てない）", () => {
    const { ctx, made } = fakeCtx();
    const e = ends();
    const units = new Map<string, FxUnit>();
    const opts = { units, keepFlat: true };
    let w = wire(ctx, e, [eq(), comp()], opts);
    expect(made).toHaveLength(8);
    for (const on of [false, true, false, true]) {
      w.disconnect();
      w = wire(ctx, e, [eq(), comp({ on })], opts);
      expect(path(e.input, e.output)).toEqual(
        on ? ["in", ...Array(6).fill("biquad"), "comp", "makeup", "out"] : ["in", ...Array(6).fill("biquad"), "out"],
      );
    }
    expect(made).toHaveLength(8);
    expect([...units.keys()]).toEqual(["eq", "comp"]);
  });

  it("張り直しのとき、使い回したノードにも今の値を写す", () => {
    const { ctx, made } = fakeCtx();
    const e = ends();
    const units = new Map<string, FxUnit>();
    wire(ctx, e, [comp({ on: true })], { units }).disconnect();
    wire(ctx, e, [{ ...comp(), params: { threshold: -50, ratio: 2, attack: 0.05, release: 0.1, knee: 6, makeup: 6 } } as FxItem], { units });
    expect(made).toHaveLength(2);
    expect(value(made[0], "threshold")).toBe(-50);
    expect(value(made[0], "knee")).toBe(6);
    expect(value(made[1], "gain")).toBeCloseTo(1.995, 3);
  });

  /* PR #268 のレビュー指摘 1。既定の配列で作った EQ のノード（id "eq"）を持った
     トラックに、id は同じ "eq" だが種類がコンプの配列を読み込むと、id だけで
     使い回すと EQ のノードが出てきて、再生側だけコンプが 1 つも無いグラフになる。 */
  it("id が同じでも種類が違えば使い回さず、その種類のノードを作り直す", () => {
    const { ctx, made } = fakeCtx();
    const e = ends();
    const units = new Map<string, FxUnit>();
    const opts = { units, keepFlat: true };
    wire(ctx, e, defaultFxChain(), opts).disconnect();
    expect(units.get("eq")?.type).toBe("eq");

    wire(ctx, e, [comp({ id: "eq" })], opts);
    expect(path(e.input, e.output)).toEqual(["in", "comp", "makeup", "out"]);
    expect(units.get("eq")?.type).toBe("comp");
    const node = made.at(-2)!;
    expect(node.kind).toBe("comp");
    expect(value(node, "threshold")).toBe(-30);

    /* 書き出し側（units を渡さない）と同じ並びになる＝再生と書き出しがずれない。 */
    const off = ends();
    wire(ctx, off, [comp({ id: "eq" })]);
    expect(path(off.input, off.output)).toEqual(path(e.input, e.output));
  });

  /* #247: メイクアップはコンプのユニットの中にあるので、コンプを OFF にすると線ごと外れ、
     効かない。動かすのは GainNode の値だけで、繋ぎ直さない。 */
  it("メイクアップはコンプの直後に入り、コンプが OFF なら一緒に外れる", () => {
    const { ctx, made } = fakeCtx();
    const e = ends();
    const units = new Map<string, FxUnit>();
    const on = comp({ params: { threshold: -30, ratio: 8, attack: 0.01, release: 0.4, knee: 30, makeup: 6 } } as Partial<FxItem>);
    wire(ctx, e, [on], { units }).disconnect();
    expect(value(made[1], "gain")).toBeCloseTo(1.995, 3);
    wire(ctx, e, [{ ...on, on: false } as FxItem], { units });
    expect(path(e.input, e.output)).toEqual(["in", "out"]);

    /* 値を動かすだけなら、同じノードの値が変わるだけ（繋ぎ先は変わらない）。 */
    const unit = units.get("comp")!;
    const outs = [...made[0].outs];
    unit.set({ ...on, params: { ...(on.params as object), makeup: 12 } } as FxItem);
    expect(value(made[1], "gain")).toBeCloseTo(3.981, 3);
    expect(made[0].outs).toEqual(outs);
    expect(made).toHaveLength(2);
  });

  /* #246: 6 バンドの EQ。書き出し側は素通しでないバンドのノードだけを、この順に作る。 */
  it("EQ は素通しでないバンドだけを、ハイパス → 低棚 → ピーキング × 2 → 高棚 → ローパス の順に挿す", () => {
    const { ctx, made } = fakeCtx();
    const e = ends();
    const params = { ...FX_DEFAULTS.eq, hpOn: 1, hpFreq: 120, mid2Gain: 6, mid2Freq: 3000, mid2Q: 2, lpOn: 1, lpFreq: 9000 };
    wire(ctx, e, [eq({ params } as Partial<FxItem>)]);
    expect(path(e.input, e.output)).toEqual(["in", "biquad", "biquad", "biquad", "out"]);
    expect(made.map((n) => n.type)).toEqual(["highpass", "peaking", "lowpass"]);
    expect(made.map((n) => value(n, "frequency"))).toEqual([120, 3000, 9000]);
    expect(value(made[1], "gain")).toBe(6);
    expect(value(made[1], "Q")).toBe(2);
    /* ハイパス / ローパスは 12dB/oct のバターワース（Q は dB で -3.01）。 */
    expect(value(made[0], "Q")).toBeCloseTo(-3.0103, 4);
    expect(value(made[2], "Q")).toBe(PASS_Q_DB);
  });

  /* 再生側（keepFlat）は 6 本を繋いだままにして、ON / OFF・周波数・Q はノードの値を書くだけ
     （繋ぎ直さない）。OFF のバンドはゲイン 0 のピーキング（素通し）にする。 */
  it("再生側の EQ は 6 本を繋いだまま、バンドの ON / OFF と周波数・Q を値だけで切り替える", () => {
    const { ctx, made } = fakeCtx();
    const e = ends();
    const units = new Map<string, FxUnit>();
    wire(ctx, e, [eq()], { units, keepFlat: true });
    expect(made).toHaveLength(6);
    expect(made[0].type).toBe("peaking");
    expect(value(made[0], "gain")).toBe(0);
    const outs = made.map((n) => [...n.outs]);

    const unit = units.get("eq")!;
    unit.set(eq({ params: { ...eqFromLegacy({ low: -6, mid: 2, high: 1 }), hpOn: 1, hpFreq: 300, mid1Freq: 2500, mid1Q: 4, lowOn: 0 } } as Partial<FxItem>));
    expect(made[0].type).toBe("highpass");
    expect(value(made[0], "frequency")).toBe(300);
    /* OFF にした低棚は、ゲインを持ったままでも素通し。 */
    expect(made[1].type).toBe("peaking");
    expect(value(made[1], "gain")).toBe(0);
    expect(value(made[2], "frequency")).toBe(2500);
    expect(value(made[2], "Q")).toBe(4);
    expect(made.map((n) => n.outs)).toEqual(outs);
    expect(made).toHaveLength(6);
  });

  it("配列から消えた id のノードは units から捨てる", () => {
    const { ctx } = fakeCtx();
    const e = ends();
    const units = new Map<string, FxUnit>();
    wire(ctx, e, [eq(), comp()], { units }).disconnect();
    wire(ctx, e, [comp()], { units });
    expect([...units.keys()]).toEqual(["comp"]);
  });

  it("disconnect は自分が張った線だけを外す（入力ノードのほかの接続には触らない）", () => {
    const { ctx } = fakeCtx();
    const e = ends();
    const meter = fakeNode("meter");
    (e.input.connect as (to: FakeNode) => void)(meter);
    const w = wire(ctx, e, [comp()]);
    expect(e.input.outs).toHaveLength(2);
    w.disconnect();
    expect(e.input.outs).toEqual([meter]);
  });
});
