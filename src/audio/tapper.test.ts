import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Tapper, type TapTarget } from "./tapper";

/** Engine の代わり。渡された BPM を覚えるだけ。 */
function fakeEngine() {
  const listeners = new Set<() => void>();
  const state = { projectGen: 0, tempoLocked: false };
  const set: number[] = [];
  const notes: (string | undefined)[] = [];
  const target: TapTarget = {
    getSnapshot: () => state,
    tempoTarget: () => ({ index: 0, beat: 0 }),
    setBpmAt: (_t, v, note) => {
      set.push(v);
      notes.push(note);
    },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  return {
    target,
    set,
    notes,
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
    /* 1 回目は叩き始めの知らせ（点灯・#235）で、見込みはまだ null。 */
    expect(seen).toEqual([null, 120, null]);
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

  it("1 回目から叩いている途中と分かり、確定・取り消しで消える（#235）", () => {
    const e = fakeEngine();
    const t = new Tapper(e.target);
    const seen: boolean[] = [];
    t.subscribe(() => seen.push(t.getTapping()));
    expect(t.getTapping()).toBe(false);
    t.tap(1000);
    expect(t.getTapping()).toBe(true);
    expect(t.getEstimate()).toBeNull();
    expect(seen).toEqual([true]);
    /* 3 回で止めると、やり直しの間隔（間隔 500ms なら 2 秒）で消える。何も渡さない。 */
    tapEvery(t, 1500, 500, 2);
    vi.advanceTimersByTime(1999);
    expect(t.getTapping()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(t.getTapping()).toBe(false);
    expect(seen.at(-1)).toBe(false);
    expect(e.set).toEqual([]);
    /* 確定しても消える。 */
    tapEvery(t, 10_000, 500, 4);
    expect(t.getTapping()).toBe(true);
    t.flush();
    expect(t.getTapping()).toBe(false);
    /* 取り消しでも消える。 */
    t.tap(20_000);
    t.cancel();
    expect(t.getTapping()).toBe(false);
    expect(seen.at(-1)).toBe(false);
  });

  it("60BPM で 1 回叩きそこねても続きになり、確定はやり直しの間隔（2.5 秒）を待つ（#235）", () => {
    const e = fakeEngine();
    const t = new Tapper(e.target);
    let at = 1000;
    t.tap(at);
    for (const gap of [1000, 1000, 2000, 1000]) {
      vi.advanceTimersByTime(gap);
      at += gap;
      t.tap(at);
    }
    expect(t.getEstimate()).toBe(60);
    expect(e.set).toEqual([]);
    vi.advanceTimersByTime(2499);
    expect(e.set).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(e.set).toEqual([60]);
    expect(e.notes).toEqual([undefined]);
  });

  it("叩きそこねた 2 秒の間にタイマーが走っても、途中で確定しない（#235）", () => {
    const e = fakeEngine();
    const t = new Tapper(e.target);
    /* 1 秒おきに 4 回で見込み 60。次の 1 回を抜かす（2 秒あく）。 */
    const last = tapEvery(t, 1000, 1000, 4);
    expect(t.getEstimate()).toBe(60);
    vi.advanceTimersByTime(2000);
    expect(e.set).toEqual([]);
    t.tap(last + 2000);
    expect(t.getEstimate()).toBe(60);
    /* 抜かしたあとも一連の拍は 1 秒のままなので、待つのは 2.5 秒。 */
    vi.advanceTimersByTime(2499);
    expect(e.set).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(e.set).toEqual([60]);
  });

  it("範囲の外の速さは端に丸めて渡し、丸めたことを一言添える（#235）", () => {
    const e = fakeEngine();
    const t = new Tapper(e.target);
    /* 2 秒おき＝30BPM。固定の 2 秒では毎回やり直しで、値が出なかった。 */
    tapEvery(t, 1000, 2000, 4);
    expect(t.getEstimate()).toBe(40);
    vi.advanceTimersByTime(4000);
    expect(e.set).toEqual([40]);
    expect(e.notes[0]).toContain("30 BPM");
    expect(e.notes[0]).toContain("40");

    tapEvery(t, 100_000, 200, 5);
    t.flush();
    expect(e.set).toEqual([40, 240]);
    expect(e.notes[1]).toContain("300 BPM");
  });

  /** 1 回叩いてから `gaps` の間隔ごとに叩く。タイマーの時計も同じだけ進める。 */
  function tapGaps(t: Tapper, from: number, gaps: number[]): number {
    let at = from;
    t.tap(at);
    for (const gap of gaps) {
      vi.advanceTimersByTime(gap);
      at += gap;
      t.tap(at);
    }
    return at;
  }
  const repeat = (gap: number, n: number) => Array.from({ length: n }, () => gap);

  it("間をおいて別の速さを叩き始めたら、新しい速さを 1 回だけ確定する（#235 のレビュー）", () => {
    for (const [first, pause, second, want] of [
      [1000, 2400, 500, 120],
      [1500, 3600, 750, 80],
      [1200, 2900, 600, 100],
    ]) {
      const e = fakeEngine();
      const t = new Tapper(e.target);
      /* 5 回 → 間をおいて → 新しい速さで 4 回。 */
      tapGaps(t, 1000, [...repeat(first, 4), pause, ...repeat(second, 3)]);
      expect(t.getEstimate(), `${first} → ${second}`).toBe(want);
      vi.advanceTimersByTime(10_000);
      expect(e.set, `${first} → ${second}`).toEqual([want]);
    }
  });

  it("新しい速さが 4 回にそろわないまま叩き終われば、前の見込みを確定する（#235 のレビュー）", () => {
    const e = fakeEngine();
    const t = new Tapper(e.target);
    tapGaps(t, 1000, [...repeat(1000, 4), 2400, 500]);
    /* 新しい一連は 2 回だけ。欄には前の見込みを出したまま。 */
    expect(t.getEstimate()).toBe(60);
    expect(t.getTapping()).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(e.set).toEqual([60]);
  });

  it("本当の叩きそこね（2 倍）は続きのまま（#235 のレビュー）", () => {
    const e = fakeEngine();
    const t = new Tapper(e.target);
    tapGaps(t, 1000, [...repeat(1000, 4), 2000, 1000, 1000]);
    expect(t.getEstimate()).toBe(60);
    vi.advanceTimersByTime(10_000);
    expect(e.set).toEqual([60]);
  });

  it("端の値を叩いたときのばらつき（241 / 39）では、丸めた一言を添えない（#235 のレビュー）", () => {
    const e = fakeEngine();
    const t = new Tapper(e.target);
    /* 249ms おき ≒ 241BPM。 */
    tapGaps(t, 1000, repeat(249, 5));
    t.flush();
    /* 1540ms おき ≒ 39BPM。 */
    tapGaps(t, 50_000, repeat(1540, 4));
    t.flush();
    expect(e.set).toEqual([240, 40]);
    expect(e.notes).toEqual([undefined, undefined]);
    /* 1600ms おき ＝ 37.5 → 38 BPM は、はっきり外なので添える。 */
    tapGaps(t, 100_000, repeat(1600, 4));
    t.flush();
    expect(e.notes[2]).toContain("38 BPM");
  });
});
