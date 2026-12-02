import { describe, expect, it } from "vitest";
import { barSec, meterOf, secAt } from "./bars";
import { beatMover, secAtTempo, type BeatMemo } from "./beatpos";
import { singleTempo } from "./tempomap";

describe("secAtTempo", () => {
  it("120 → 100 で 4.0 秒（3 小節目の頭）は 4.8 秒になる", () => {
    expect(secAtTempo(4, 120, 100)).toBe(4.8);
    /* 動いた先も 3 小節目の頭。 */
    expect(secAtTempo(4, 120, 100)).toBeCloseTo(secAt(meterOf(100), 3), 12);
  });

  it("速くすると手前へ、遅くすると後ろへ。0 秒は動かない", () => {
    expect(secAtTempo(4, 120, 240)).toBe(2);
    expect(secAtTempo(4, 120, 60)).toBe(8);
    expect(secAtTempo(0, 120, 60)).toBe(0);
  });

  it("数でない位置や 0 以下のテンポはそのまま返す", () => {
    expect(secAtTempo(Number.NaN, 120, 100)).toBeNaN();
    expect(secAtTempo(3, 0, 100)).toBe(3);
    expect(secAtTempo(3, 120, 0)).toBe(3);
    expect(secAtTempo(3, 120, Number.NaN)).toBe(3);
  });
});

/** テンポを順に変えながら、位置の組を動かしていく。 */
function walk(positions: number[], bpms: number[]): number[] {
  let memo: BeatMemo | null = null;
  let at = positions;
  for (let i = 1; i < bpms.length; i++) {
    const mover = beatMover(memo, bpms[i - 1], bpms[i]);
    at = at.map(mover.move);
    memo = mover.memo;
  }
  return at;
}

describe("beatMover", () => {
  it("クリップの位置もループ区間の両端も同じ比で動く", () => {
    const mover = beatMover(null, 120, 100);
    expect(mover.move(4)).toBe(4.8);
    expect([mover.move(1), mover.move(4)]).toEqual([1.2, 4.8]);
    expect(mover.memo.tempo).toEqual(singleTempo(100));
  });

  it("往復（120 → 100 → 120）で元の位置にちょうど戻る", () => {
    const start = [4, 0.1, 1 / 3, 12.345678901234567, 0];
    expect(walk(start, [120, 100, 120])).toEqual(start);
  });

  it("↑ を 40 回、↓ を 40 回押しても、元の位置にちょうど戻る", () => {
    const up = Array.from({ length: 41 }, (_, i) => 120 + i);
    const down = Array.from({ length: 40 }, (_, i) => 159 - i);
    const bpms = [...up, ...down];
    expect(bpms.at(-1)).toBe(120);
    const start = [4, 0.1, 1 / 3, 7.77, 123.456, 2 * barSec(meterOf(120))];
    expect(walk(start, bpms)).toEqual(start);
  });

  it("途中のテンポでも、誤差を重ねずに最初の値から計算する", () => {
    /* 120 → 121 → … → 160 と 1 ずつ動かした結果が、120 → 160 を 1 回で動かした値と同じ。 */
    const bpms = Array.from({ length: 41 }, (_, i) => 120 + i);
    expect(walk([4, 0.1, 7.77], bpms)).toEqual([4, 0.1, 7.77].map(s => secAtTempo(s, 120, 160)));
  });

  it("途中で動かした位置は、そこが新しい元の値になる", () => {
    const a = beatMover(null, 120, 100);
    expect(a.move(4)).toBe(4.8);
    /* 100 のときに 5.0 秒へ動かした。控えに無い値なので 100 での 5.0 秒として扱う。 */
    const b = beatMover(a.memo, 100, 120);
    expect(b.move(5)).toBe(secAtTempo(5, 100, 120));
    /* 動かしていない方は元の 4.0 秒へ戻る。 */
    expect(b.move(4.8)).toBe(4);
  });

  it("テンポが食い違う控えは使わない", () => {
    const a = beatMover(null, 120, 100);
    a.move(4);
    /* 控えは 100 のもの。90 からの変更には当てはまらない。 */
    const b = beatMover(a.memo, 90, 120);
    expect(b.move(4.8)).toBe(secAtTempo(4.8, 90, 120));
  });

  it("数でない位置はそのまま返す", () => {
    const m = beatMover(null, 120, 100);
    expect(m.move(Number.NaN)).toBeNaN();
    expect(m.move(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("テンポトラック（#216）", () => {
  const ONE = singleTempo(120);
  const MEDLEY = [
    { beat: 0, bpm: 120 },
    { beat: 16, bpm: 60 },
  ];

  it("区間のテンポを何度動かしても、元の並びへ戻せば位置はちょうど戻る", () => {
    const start = [0.1, 7.9, 8, 12.345, 30];
    let memo: BeatMemo | null = null;
    let at = start;
    let from: typeof MEDLEY = MEDLEY;
    for (const bpm of [61, 62, 63, 90, 47, 60]) {
      const to = [MEDLEY[0], { beat: 16, bpm }];
      const mover = beatMover(memo, from, to);
      at = at.map(mover.move);
      memo = mover.memo;
      from = to;
    }
    expect(at).toEqual(start);
  });

  it("同じテンポの点を足して、テンポを変えて、消すと、元の位置へちょうど戻る", () => {
    const start = [4, 16, 20.5];
    const added = [ONE[0], { beat: 16, bpm: 120 }];
    const a = beatMover(null, ONE, added);
    const p1 = start.map(a.move);
    expect(p1).toEqual(start);
    const b = beatMover(a.memo, added, MEDLEY);
    const p2 = p1.map(b.move);
    expect(p2).toEqual([4, 24, 33]);
    const c = beatMover(b.memo, MEDLEY, ONE);
    expect(p2.map(c.move)).toEqual(start);
  });
});

describe("同じテンポの点の足し引きは、控えがあっても位置を動かさない（#216）", () => {
  it("テンポを変えて控えができた後に同じテンポの点を足し引きしても、秒はそのまま", () => {
    const r = (() => {
      let x = 7;
      return () => ((x = (x * 16807) % 2147483647) / 2147483647);
    })();
    for (let n = 0; n < 300; n++) {
      const base = [{ beat: 0, bpm: 60 + Math.round(r() * 15000) / 100 }];
      const next = [{ beat: 0, bpm: 60 + Math.round(r() * 15000) / 100 }];
      const start = [r() * 30, r() * 60];
      const a = beatMover(null, base, next);
      const moved = start.map(a.move);
      const withPoint = [next[0], { beat: 4 + Math.floor(r() * 40), bpm: next[0].bpm }];
      const b = beatMover(a.memo, next, withPoint);
      expect(moved.map(b.move)).toEqual(moved);
      /* 控えは持ち越すので、元の並びへ戻すと元の位置へちょうど戻る。 */
      const c = beatMover(b.memo, withPoint, base);
      expect(moved.map(c.move)).toEqual(start);
    }
  });
});
