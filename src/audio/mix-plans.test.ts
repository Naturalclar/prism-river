import { describe, expect, it, vi } from "vitest";
import type { PreparedPair } from "./comparison";
import { MixPlans, mixError } from "./mix-plans";
import type { Track } from "./types";

/* 試聴の前にドラム / 打ち込みの作り直しを待つ（#270）。描画（render）は Web Audio が
   要るので偽物にして、prepare が「待つ → 番号を見直す → 描く」の順を守るかだけを見る。 */
function host(settle: (plans: { changed(): void }) => Promise<void>) {
  const pair = { buffers: [], gains: [1, 1] } as unknown as PreparedPair;
  const render = vi.fn(async () => pair);
  const h = {
    tracks: () => [] as Track[],
    selection: () => ({ start: 0, end: 1 }),
    settle: (): Promise<void> => settle(plans),
    render,
    listen: async () => {},
    stop: () => {},
    write: () => {},
    commit: () => {},
    undo: () => false,
    undoesPlan: () => false,
  };
  const plans: MixPlans = new MixPlans(h);
  return { plans, render };
}

const range = { start: 0, end: 1 };

describe("MixPlans.prepare", () => {
  it("待つものが無ければそのまま描く", async () => {
    const { plans, render } = host(async () => {});
    const { revision } = plans.inspect();
    const made = await plans.prepare(revision, range, [], () => {}, () => {});
    expect(made.revision).toBe(revision);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("待っている間に作り直しが載って番号が進んだら、古い案は描かずに stale_revision で断る", async () => {
    const { plans, render } = host(async (p) => p.changed());
    const { revision } = plans.inspect();
    await expect(plans.prepare(revision, range, [], () => {}, () => {})).rejects.toMatchObject({ code: "stale_revision" });
    expect(render).not.toHaveBeenCalled();
  });

  it("作り直しに失敗していたら、描かずにその理由で断る", async () => {
    const { plans, render } = host(async () => mixError("render_failed", "ドラム 1 を作り直せなかった"));
    const { revision } = plans.inspect();
    await expect(plans.prepare(revision, range, [], () => {}, () => {})).rejects.toMatchObject({ code: "render_failed" });
    expect(render).not.toHaveBeenCalled();
  });
});
