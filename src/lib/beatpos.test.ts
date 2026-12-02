import { describe, expect, it } from "vitest";
import { barSec, meterOf, secAt } from "./bars";
import { beatMover, secAtTempo, type BeatMemo } from "./beatpos";
import { beatAtSec, secAtBeat, singleTempo, withPointAdded, withPointBpm, withPointMoved, withPointRemoved, type TempoMap } from "./tempomap";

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

const rand = (seed: number) => {
  let x = seed;
  return () => (x = (x * 16807) % 2147483647) / 2147483647;
};

describe("点を変えても、その点より手前の位置は 1ulp も動かない（#291）", () => {
  /* 控え（beatMemo）の並びと今の並びで区間の切り方が違うと、控えの元の値から数え直した
     ときに手前の区間の秒の足し方が変わり、1ulp ずれることがあった。ランダムな並びに
     ランダムな編集を重ねて、変えた点より手前の位置が toBe で同じままかを見る。 */
  it("ランダムな並び × ランダムな編集で、手前の位置はそのまま、元の並びへ戻せばちょうど戻る", () => {
    const r = rand(291);
    const bpm = () => 40 + Math.round(r() * 20000) / 100;
    let checked = 0;
    for (let n = 0; n < 300; n++) {
      let map: TempoMap = [{ beat: 0, bpm: bpm() }];
      for (let k = 1 + Math.floor(r() * 5); k > 0; k--) map = withPointAdded(map, 1 + r() * 63, bpm());
      const original = map;
      /* 位置は、ランダムな秒・点のちょうどの秒・整数の拍（小節や拍の頭）を混ぜる。点の
         上にちょうどある位置は、`sameUpTo` がその点を見ないので取りこぼしやすい。 */
      const start = [
        ...Array.from({ length: 6 }, () => r() * 120),
        ...map.map((p) => secAtBeat(map, p.beat)),
        ...Array.from({ length: 6 }, () => secAtBeat(map, Math.floor(r() * 70))),
      ];
      let at = start;
      let memo: BeatMemo | null = null;
      for (let e = 0; e < 20; e++) {
        const i = Math.floor(r() * map.length);
        /* 編集と、それで秒の数え方が変わり得るいちばん手前の拍。 */
        let next: TempoMap;
        let lo: number;
        const kind = Math.floor(r() * 4);
        if (kind === 0) {
          next = withPointBpm(map, i, bpm());
          lo = map[i].beat;
        } else if (kind === 1) {
          const beat = r() * 70;
          next = withPointAdded(map, beat, r() < 0.3 ? undefined : bpm());
          lo = next === map ? Number.POSITIVE_INFINITY : (next.find((p) => !map.includes(p))?.beat ?? 0);
        } else if (kind === 2) {
          const beat = r() * 70;
          next = withPointMoved(map, i, beat);
          lo = next === map ? Number.POSITIVE_INFINITY : Math.min(map[i].beat, next[i].beat);
        } else {
          next = withPointRemoved(map, i);
          lo = map[i].beat;
        }
        const mover = beatMover(memo, map, next);
        const moved = at.map(mover.move);
        at.forEach((sec, k) => {
          if (beatAtSec(map, sec) < lo) {
            expect(moved[k]).toBe(sec);
            checked++;
          }
        });
        at = moved;
        memo = mover.memo;
        map = next;
      }
      const back = beatMover(memo, map, original);
      expect(at.map(back.move)).toEqual(start);
    }
    /* 手前の位置を実際に十分な数だけ確かめたこと（乱数の都合で空振りしていない）。 */
    expect(checked).toBeGreaterThan(5000);
  });
});

describe("点の上にちょうどある位置も、点を足して消すと元の秒へちょうど戻る（#291 のレビュー）", () => {
  it("レビューの再現: 51 拍目のクリップの所に点を足して消す", () => {
    const map: TempoMap = [
      { beat: 0, bpm: 57.69 },
      { beat: 2.75, bpm: 143.45 },
      { beat: 23.75, bpm: 151.38 },
      { beat: 24, bpm: 158.81 },
      { beat: 42.75, bpm: 210.84 },
    ];
    const clip = secAtBeat(map, 51);
    /* 点のテンポは 53.34（この並びでは、足したときにクリップが 1ulp 動く値）。 */
    const added = withPointAdded(map, 51, 53.34);
    const a = beatMover(null, map, added);
    const moved = a.move(clip);
    /* 戻す（Undo と同じ「点を消す」）と、控えた元の秒へちょうど戻る。 */
    const b = beatMover(a.memo, added, withPointRemoved(added, added.findIndex((p) => p.beat === 51)));
    expect(Object.is(b.move(moved), clip)).toBe(true);
  });

  it("ランダムな並びで、クリップの拍に点を足して消すと、どの位置も元の秒に戻る", () => {
    const r = rand(2911);
    const bpm = () => 40 + Math.round(r() * 20000) / 100;
    let tried = 0;
    for (let n = 0; n < 150; n++) {
      let map: TempoMap = [{ beat: 0, bpm: bpm() }];
      for (let k = 1 + Math.floor(r() * 5); k > 0; k--) map = withPointAdded(map, 1 + r() * 63, bpm());
      const beats = Array.from({ length: 4 }, () => 1 + Math.floor(r() * 70));
      const start = [...beats.map((b) => secAtBeat(map, b)), ...map.map((p) => secAtBeat(map, p.beat))];
      for (const at of beats) {
        for (let k = 0; k < 10; k++) {
          const added = withPointAdded(map, at, k === 0 ? undefined : bpm());
          if (added === map) continue;
          tried++;
          const a = beatMover(null, map, added);
          const moved = start.map(a.move);
          const removed = withPointRemoved(added, added.findIndex((p) => p.beat === at));
          const b = beatMover(a.memo, added, removed);
          moved.map(b.move).forEach((sec, i) => expect(Object.is(sec, start[i]), `${n} ${at} ${i}`).toBe(true));
        }
      }
    }
    expect(tried).toBeGreaterThan(3000);
  });
});
