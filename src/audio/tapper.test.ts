import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Tapper, type TapTarget } from "./tapper";

/** Engine の代わり。渡された BPM を覚えるだけ。 */
function fakeEngine() {
  const listeners = new Set<() => void>();
  const state = { projectGen: 0, tempoLocked: false };
  const set: number[] = [];
  const target: TapTarget = {
    getSnapshot: () => state,
    tempoTarget: () => ({ index: 0, beat: 0 }),
    setBpmAt: (_t, v) => void set.push(v),
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  return {
    target,
    set,
    /** 新規プロジェクト / 読み込みで入れ替わった。 */
    swapProject() {
      state.projectGen++;
      for (const fn of listeners) fn();
    },
    /** 録音が始まった / テイクが載った。 */
    lock(on: boolean) {
      state.tempoLocked = on;
      for (const fn of listeners) fn();
    },
  };
}

/** `gap` ms おきに `n` 回叩く。タイマーの時計も同じだけ進める。 */
function tapEvery(t: Tapper, from: number, gap: number, n: number): number {
  let at = from;
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      vi.advanceTimersByTime(gap);
      at += gap;
    }
    t.tap(at);
  }
  return at;
}

describe("Tapper", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("叩いている間は見込みだけ出し、最後のタップから 2 秒で 1 回だけ渡す", () => {
    const e = fakeEngine();
    const t = new Tapper(e.target);
    tapEvery(t, 1000, 500, 3);
    expect(t.getEstimate()).toBeNull();
    tapEvery(t, 2500, 500, 3);
    expect(t.getEstimate()).toBe(120);
    expect(e.set).toEqual([]);
    vi.advanceTimersByTime(1999);
    expect(e.set).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(e.set).toEqual([120]);
    expect(t.getEstimate()).toBeNull();
    vi.advanceTimersByTime(10_000);
    expect(e.set).toEqual([120]);
  });

  it("4 回に満たなければ何も渡さない", () => {
    const e = fakeEngine();
    const t = new Tapper(e.target);
    tapEvery(t, 1000, 500, 3);
    vi.advanceTimersByTime(5000);
    expect(e.set).toEqual([]);
  });

  it("確定のタイマーより先に次の叩き直しが届いても、出ていた見込みは捨てずに渡す", () => {
    const e = fakeEngine();
    const t = new Tapper(e.target);
    const last = tapEvery(t, 1000, 500, 5);
    expect(t.getEstimate()).toBe(120);
    /* メインスレッドが詰まっていて、タイマーは走っていない（時計を進めない）。
       イベントの時刻では 2 秒以上あいた次のタップが先に届く。 */
    t.tap(last + 2600);
    expect(e.set).toEqual([120]);
    expect(t.getEstimate()).toBeNull();
    /* 叩き直しはそこから数え直す。前の確定がもう一度走ることもない。 */
    vi.advanceTimersByTime(600);
    t.tap(last + 3200);
    vi.advanceTimersByTime(600);
    t.tap(last + 3800);
    vi.advanceTimersByTime(600);
    t.tap(last + 4400);
    expect(t.getEstimate()).toBe(100);
    vi.advanceTimersByTime(2000);
    expect(e.set).toEqual([120, 100]);
  });

  it("flush はその場で渡し、あとからタイマーでもう一度は渡さない。cancel は捨てる", () => {
    const e = fakeEngine();
    const t = new Tapper(e.target);
    tapEvery(t, 1000, 600, 4);
    t.flush();
    expect(e.set).toEqual([100]);
    vi.advanceTimersByTime(5000);
    expect(e.set).toEqual([100]);

    tapEvery(t, 20_000, 500, 4);
    t.cancel();
    expect(t.getEstimate()).toBeNull();
    vi.advanceTimersByTime(5000);
    expect(e.set).toEqual([100]);
  });

  it("叩いている途中でプロジェクトが入れ替わったら、見込みを消して渡さない", () => {
    const e = fakeEngine();
    const t = new Tapper(e.target);
    const seen: (number | null)[] = [];
    t.subscribe(() => seen.push(t.getEstimate()));
    tapEvery(t, 1000, 500, 4);
    e.swapProject();
    expect(t.getEstimate()).toBeNull();
    expect(seen).toEqual([120, null]);
    vi.advanceTimersByTime(5000);
    expect(e.set).toEqual([]);
  });

  it("録音中（テンポを変えられない間）は叩いても数えず、途中で始まったら見込みを捨てる（#215）", () => {
    const e = fakeEngine();
    const t = new Tapper(e.target);
    e.lock(true);
    tapEvery(t, 1000, 500, 6);
    expect(t.getEstimate()).toBeNull();
    vi.advanceTimersByTime(5000);
    expect(e.set).toEqual([]);

    /* 叩いている途中で録音が始まった。 */
    e.lock(false);
    tapEvery(t, 20_000, 500, 4);
    expect(t.getEstimate()).toBe(120);
    e.lock(true);
    expect(t.getEstimate()).toBeNull();
    vi.advanceTimersByTime(5000);
    expect(e.set).toEqual([]);

    /* 終われば、また叩ける。 */
    e.lock(false);
    tapEvery(t, 40_000, 500, 4);
    vi.advanceTimersByTime(2000);
    expect(e.set).toEqual([120]);
  });
});
