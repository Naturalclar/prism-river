import { describe, expect, it } from "vitest";
import { defaultFxChain, type FxItem } from "../lib/fx";
import { insertFxChain, type FxUnit } from "./graph";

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
    createBiquadFilter: () => make("biquad", ["frequency", "gain", "Q"]),
    createDynamicsCompressor: () => make("comp", ["threshold", "ratio", "attack", "release"]),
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
  ({ id: "eq3", type: "eq3", on: true, params: { low: -6, mid: 2, high: 1 }, ...over }) as FxItem;
const comp = (over: Partial<FxItem> = {}): FxItem =>
  ({ id: "comp", type: "comp", on: true, params: { threshold: -30, ratio: 8, attack: 0.01, release: 0.4 }, ...over }) as FxItem;

describe("insertFxChain", () => {
  it("配列の並びどおりに、入力と出力の間へ挿す", () => {
    const { ctx } = fakeCtx();
    const a = ends();
    wire(ctx, a, [eq(), comp()]);
    expect(path(a.input, a.output)).toEqual(["in", "biquad", "biquad", "biquad", "comp", "out"]);
    const b = ends();
    wire(ctx, b, [comp(), eq()]);
    expect(path(b.input, b.output)).toEqual(["in", "comp", "biquad", "biquad", "biquad", "out"]);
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
    expect(path(live.input, live.output)).toEqual(["in", "biquad", "biquad", "biquad", "out"]);
  });

  it("tail は出力の直前のノード（Room の取り出し口）", () => {
    const { ctx } = fakeCtx();
    const e = ends();
    const { tail } = wire(ctx, e, [eq(), comp()]);
    expect((tail as unknown as FakeNode).kind).toBe("comp");
    expect((tail as unknown as FakeNode).outs).toEqual([e.output]);
  });

  it("パラメータをノードへ写す", () => {
    const { ctx, made } = fakeCtx();
    wire(ctx, ends(), [eq(), comp()]);
    expect(made.slice(0, 3).map((n) => value(n, "gain"))).toEqual([-6, 2, 1]);
    expect(["threshold", "ratio", "attack", "release"].map((p) => value(made[3], p))).toEqual([-30, 8, 0.01, 0.4]);
  });

  it("units を渡すと、張り直してもノードを使い回す（OFF にしても捨てない）", () => {
    const { ctx, made } = fakeCtx();
    const e = ends();
    const units = new Map<string, FxUnit>();
    const opts = { units, keepFlat: true };
    let w = wire(ctx, e, [eq(), comp()], opts);
    expect(made).toHaveLength(4);
    for (const on of [false, true, false, true]) {
      w.disconnect();
      w = wire(ctx, e, [eq(), comp({ on })], opts);
      expect(path(e.input, e.output)).toEqual(
        on ? ["in", "biquad", "biquad", "biquad", "comp", "out"] : ["in", "biquad", "biquad", "biquad", "out"],
      );
    }
    expect(made).toHaveLength(4);
    expect([...units.keys()]).toEqual(["eq3", "comp"]);
  });

  it("張り直しのとき、使い回したノードにも今の値を写す", () => {
    const { ctx, made } = fakeCtx();
    const e = ends();
    const units = new Map<string, FxUnit>();
    wire(ctx, e, [comp({ on: true })], { units }).disconnect();
    wire(ctx, e, [{ ...comp(), params: { threshold: -50, ratio: 2, attack: 0.05, release: 0.1 } } as FxItem], { units });
    expect(made).toHaveLength(1);
    expect(value(made[0], "threshold")).toBe(-50);
  });

  /* PR #268 のレビュー指摘 1。既定の配列で作った EQ のノード（id "eq3"）を持った
     トラックに、id は同じ "eq3" だが種類がコンプの配列を読み込むと、id だけで
     使い回すと EQ のノードが出てきて、再生側だけコンプが 1 つも無いグラフになる。 */
  it("id が同じでも種類が違えば使い回さず、その種類のノードを作り直す", () => {
    const { ctx, made } = fakeCtx();
    const e = ends();
    const units = new Map<string, FxUnit>();
    const opts = { units, keepFlat: true };
    wire(ctx, e, defaultFxChain(), opts).disconnect();
    expect(units.get("eq3")?.type).toBe("eq3");

    wire(ctx, e, [comp({ id: "eq3" })], opts);
    expect(path(e.input, e.output)).toEqual(["in", "comp", "out"]);
    expect(units.get("eq3")?.type).toBe("comp");
    const node = made.at(-1)!;
    expect(node.kind).toBe("comp");
    expect(value(node, "threshold")).toBe(-30);

    /* 書き出し側（units を渡さない）と同じ並びになる＝再生と書き出しがずれない。 */
    const off = ends();
    wire(ctx, off, [comp({ id: "eq3" })]);
    expect(path(off.input, off.output)).toEqual(path(e.input, e.output));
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
