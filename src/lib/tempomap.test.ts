import { describe, expect, it } from "vitest";
import { stepSec } from "./grid";
import {
  beatAtSec,
  bpmAtBeat,
  bpmAtSec,
  compactTempos,
  constantBpm,
  fastestBpm,
  localSec,
  localStep,
  localTempo,
  moveSec,
  normalizeTempoMap,
  patternAnchor,
  sameLocalTempo,
  sameTempoMap,
  sameTiming,
  secAtBeat,
  secAtStep,
  segmentAtSec,
  singleTempo,
  stepAtSec,
  TEMPO_POINTS_MAX,
  withPointAdded,
  withPointBpm,
  withPointMoved,
  withPointRemoved,
  type TempoMap,
} from "./tempomap";

/** Issue の確認方法の並び: 120BPM で始まり、5 小節目（4/4 の 16 拍目）から 60BPM。 */
const MEDLEY: TempoMap = [
  { beat: 0, bpm: 120 },
  { beat: 16, bpm: 60 },
];

/** 再現できる乱数（xorshift）。 */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 2 ** 32;
  };
}

function randomMap(r: () => number): TempoMap {
  const n = 1 + Math.floor(r() * 6);
  const raw = [{ beat: 0, bpm: 40 + r() * 200 }];
  let beat = 0;
  for (let i = 1; i < n; i++) {
    beat += 0.25 + Math.floor(r() * 32) / 4;
    raw.push({ beat, bpm: 40 + r() * 200 });
  }
  return normalizeTempoMap(raw, 120);
}

describe("120BPM → 5 小節目から 60BPM", () => {
  it("変わり目は 8 秒（120BPM の 4 小節）。そこから先の 1 拍は 1 秒、手前は 0.5 秒", () => {
    expect(secAtBeat(MEDLEY, 16)).toBe(8);
    expect(secAtBeat(MEDLEY, 15) - secAtBeat(MEDLEY, 14)).toBe(0.5);
    expect(secAtBeat(MEDLEY, 15)).toBe(7.5);
    expect(secAtBeat(MEDLEY, 17)).toBe(9);
    expect(secAtBeat(MEDLEY, 18) - secAtBeat(MEDLEY, 17)).toBe(1);
  });

  it("変わり目をまたぐ 1 拍（15.5 拍目から 16.5 拍目）は 0.25 + 0.5 秒", () => {
    expect(secAtBeat(MEDLEY, 16.5) - secAtBeat(MEDLEY, 15.5)).toBe(0.75);
  });

  it("秒 ↔ 拍の往復。変わり目ちょうども", () => {
    for (const beat of [0, 1, 4, 15, 15.75, 16, 16.25, 17, 20, 64]) {
      expect(beatAtSec(MEDLEY, secAtBeat(MEDLEY, beat))).toBeCloseTo(beat, 12);
    }
    expect(beatAtSec(MEDLEY, 8)).toBe(16);
    expect(beatAtSec(MEDLEY, 12)).toBe(20);
    expect(beatAtSec(MEDLEY, 2)).toBe(4);
  });

  it("変わり目のテンポは後ろのもの。手前は前のもの", () => {
    expect(bpmAtSec(MEDLEY, 8)).toBe(60);
    expect(bpmAtSec(MEDLEY, 7.999)).toBe(120);
    expect(bpmAtBeat(MEDLEY, 16)).toBe(60);
    expect(bpmAtBeat(MEDLEY, 15.99)).toBe(120);
    expect(segmentAtSec(MEDLEY, 100)).toBe(1);
    expect(segmentAtSec(MEDLEY, -1)).toBe(0);
  });
});

describe("点が 1 つのときは今までの式とビット単位で同じ", () => {
  it("ステップ → 秒は `step × 1 ステップの秒`、秒 → ステップは `秒 ÷ 1 ステップの秒`", () => {
    for (const bpm of [40, 90, 93, 120, 133.33, 177.77, 240]) {
      const map = singleTempo(bpm);
      for (const step of [0, 1, 3, 12, 14, 16, 99, 1000, 12345]) {
        expect(secAtStep(map, step)).toBe(step * stepSec(bpm));
      }
      for (const sec of [0, 0.1, 1.5, 7.77, 100]) expect(stepAtSec(map, sec)).toBe(sec / stepSec(bpm));
    }
  });

  it("位置の移動は `秒 × 古いBPM ÷ 新しいBPM`（#215 の secAtTempo）", () => {
    for (const [from, to] of [[120, 100], [120, 60], [93, 177.77], [133.33, 41]] as const) {
      for (const sec of [0, 1, 4, 7.3, 123.456]) {
        expect(moveSec(sec, singleTempo(from), singleTempo(to))).toBe((sec * from) / to);
      }
    }
  });
});

describe("normalizeTempoMap", () => {
  it("配列でない・空 → 保存の bpm だけの 1 点", () => {
    expect(normalizeTempoMap(undefined, 96)).toEqual([{ beat: 0, bpm: 96 }]);
    expect(normalizeTempoMap("x", 96)).toEqual([{ beat: 0, bpm: 96 }]);
    expect(normalizeTempoMap([], 96)).toEqual([{ beat: 0, bpm: 96 }]);
    expect(normalizeTempoMap([{ beat: Number.NaN, bpm: 100 }, null, 3], 96)).toEqual([{ beat: 0, bpm: 96 }]);
  });

  it("並べ直し・同じ位置は後のもの・範囲外の BPM は丸め・負の位置と数でない値は捨てる", () => {
    const map = normalizeTempoMap(
      [
        { beat: 16, bpm: 60 },
        { beat: 0, bpm: 120 },
        { beat: 8, bpm: 999 },
        { beat: 8, bpm: 10 },
        { beat: -4, bpm: 100 },
        { beat: 4, bpm: "x" },
      ],
      96,
    );
    expect(map).toEqual([
      { beat: 0, bpm: 120 },
      { beat: 8, bpm: 40 },
      { beat: 16, bpm: 60 },
    ]);
  });

  it("0 拍に点が無ければ保存の bpm で足す。位置は 1/960 拍に丸める", () => {
    expect(normalizeTempoMap([{ beat: 4.0000001, bpm: 90 }], 110)).toEqual([
      { beat: 0, bpm: 110 },
      { beat: 4, bpm: 90 },
    ]);
  });

  it("点は上限まで", () => {
    const many = Array.from({ length: TEMPO_POINTS_MAX + 10 }, (_, i) => ({ beat: i, bpm: 100 }));
    expect(normalizeTempoMap(many, 120)).toHaveLength(TEMPO_POINTS_MAX);
  });
});

describe("編集", () => {
  it("足しただけではテンポは変わらない（その位置の今のテンポ）", () => {
    const map = withPointAdded(MEDLEY, 24);
    expect(map).toEqual([...MEDLEY, { beat: 24, bpm: 60 }]);
    expect(withPointAdded(MEDLEY, 8, 90)).toEqual([MEDLEY[0], { beat: 8, bpm: 90 }, MEDLEY[1]]);
    /* 既にある位置・0 拍は足さない。 */
    expect(withPointAdded(MEDLEY, 16)).toBe(MEDLEY);
    expect(withPointAdded(MEDLEY, 0)).toBe(MEDLEY);
  });

  it("動かす: 先頭は動かない・両隣を越えない", () => {
    const three = withPointAdded(MEDLEY, 24, 90);
    expect(withPointMoved(three, 1, 20)).toEqual([three[0], { beat: 20, bpm: 60 }, three[2]]);
    expect(withPointMoved(three, 1, 24)).toBe(three);
    expect(withPointMoved(three, 1, 0)).toBe(three);
    expect(withPointMoved(three, 0, 4)).toBe(three);
  });

  it("消す: 先頭は消えない。テンポを変える", () => {
    expect(withPointRemoved(MEDLEY, 1)).toEqual([MEDLEY[0]]);
    expect(withPointRemoved(MEDLEY, 0)).toBe(MEDLEY);
    expect(withPointBpm(MEDLEY, 1, 90)).toEqual([MEDLEY[0], { beat: 16, bpm: 90 }]);
    expect(withPointBpm(MEDLEY, 1, 60)).toBe(MEDLEY);
    expect(withPointBpm(MEDLEY, 5, 90)).toBe(MEDLEY);
    expect(sameTempoMap(withPointBpm(MEDLEY, 1, 90), [MEDLEY[0], { beat: 16, bpm: 90 }])).toBe(true);
  });
});

describe("moveSec（テンポを変えても位置は拍に付く）", () => {
  it("後ろの区間のテンポを変えても、手前の位置は 1ulp も動かない", () => {
    const slower = withPointBpm(MEDLEY, 1, 90);
    for (const sec of [0, 0.3, 4, 7.999]) expect(moveSec(sec, MEDLEY, slower)).toBe(sec);
  });

  it("同じテンポの点を足しても消しても、どの位置も動かない", () => {
    const one = singleTempo(120);
    const two = withPointAdded(one, 16);
    for (const sec of [0, 4, 8, 13.37, 100]) {
      expect(moveSec(sec, one, two)).toBe(sec);
      expect(moveSec(sec, two, one)).toBe(sec);
    }
  });

  it("変わり目の後ろの位置は同じ拍へ: 9 小節目の頭（120 → 60 で 16 秒）", () => {
    const one = singleTempo(120);
    /* 120 のままなら 9 小節目（32 拍目）は 16 秒。5 小節目から 60 にすると 8 + 16 = 24 秒。 */
    expect(moveSec(16, one, MEDLEY)).toBe(24);
    expect(moveSec(24, MEDLEY, one)).toBe(16);
    /* 変わり目の手前は動かない。 */
    expect(moveSec(6, one, MEDLEY)).toBe(6);
  });

  it("点を後ろへ動かすと、その間の位置は前のテンポに入る", () => {
    const later = withPointMoved(MEDLEY, 1, 20);
    /* 18 拍目（MEDLEY では 10 秒）は 120BPM の中になり 9 秒。 */
    expect(moveSec(10, MEDLEY, later)).toBe(9);
    expect(beatAtSec(later, moveSec(10, MEDLEY, later))).toBe(18);
  });

  it("でたらめな並びどうしでも拍が保たれる（往復でほぼ元へ）", () => {
    const r = rng(216);
    for (let n = 0; n < 300; n++) {
      const a = randomMap(r);
      const b = randomMap(r);
      const sec = r() * 120;
      const moved = moveSec(sec, a, b);
      expect(beatAtSec(b, moved)).toBeCloseTo(beatAtSec(a, sec), 9);
      expect(moveSec(moved, b, a)).toBeCloseTo(sec, 9);
    }
  });
});

describe("でたらめな並びで秒 ↔ ステップの往復", () => {
  it("ステップ → 秒 → ステップ、秒 → ステップ → 秒", () => {
    const r = rng(42);
    for (let n = 0; n < 300; n++) {
      const map = randomMap(r);
      const step = r() * 2000;
      expect(stepAtSec(map, secAtStep(map, step))).toBeCloseTo(step, 8);
      const sec = r() * 300;
      expect(secAtStep(map, stepAtSec(map, sec))).toBeCloseTo(sec, 9);
    }
  });

  it("点の位置ちょうどの秒は、区間の頭の秒そのもの（格子・小節線が変わり目にビット単位で乗る）", () => {
    const r = rng(7);
    for (let n = 0; n < 200; n++) {
      const map = randomMap(r);
      for (let i = 1; i < map.length; i++) {
        const at = secAtBeat(map, map[i].beat);
        /* 手前の区間の式で出しても同じ値（左右から連続）。 */
        const prev = map[i - 1];
        const fromLeft = secAtBeat(map, prev.beat) + (map[i].beat - prev.beat) * 4 * stepSec(prev.bpm);
        expect(at).toBe(fromLeft);
        expect(beatAtSec(map, at)).toBe(map[i].beat);
      }
    }
  });

  it("秒は位置に対して単調に増える", () => {
    const r = rng(9);
    for (let n = 0; n < 100; n++) {
      const map = randomMap(r);
      let prev = -Infinity;
      for (let step = 0; step < 600; step += 3.25) {
        const sec = secAtStep(map, step);
        expect(sec).toBeGreaterThan(prev);
        prev = sec;
      }
    }
  });

  it("いちばん速いテンポ", () => {
    expect(fastestBpm(MEDLEY)).toBe(120);
    expect(fastestBpm([{ beat: 0, bpm: 60 }, { beat: 4, bpm: 200 }])).toBe(200);
  });
});

describe("パターンの局所の時計", () => {
  it("変わり目をまたがないパターンは 1 つのテンポ（今までどおりの等間隔）", () => {
    expect(localTempo(MEDLEY, 0, 32)).toEqual([{ step: 0, bpm: 120 }]);
    expect(localTempo(MEDLEY, 64, 32)).toEqual([{ step: 0, bpm: 60 }]);
    /* 終わりがちょうど変わり目でもまたがない。 */
    expect(localTempo(MEDLEY, 32, 32)).toEqual([{ step: 0, bpm: 120 }]);
    expect(constantBpm(localTempo(MEDLEY, 32, 32))).toBe(120);
    const lt = localTempo(MEDLEY, 0, 32);
    for (const s of [0, 1, 5, 31, 32]) expect(localSec(lt, s)).toBe(s * stepSec(120));
  });

  it("4 小節目から 2 小節のパターンは、半分（5 小節目から）が 60BPM", () => {
    const lt = localTempo(MEDLEY, 48, 32);
    expect(lt).toEqual([{ step: 0, bpm: 120 }, { step: 16, bpm: 60 }]);
    expect(constantBpm(lt)).toBeNull();
    /* 前半の 16 ステップは 0.125 秒おき、後半は 0.25 秒おき。 */
    expect(localSec(lt, 8)).toBe(1);
    expect(localSec(lt, 16)).toBe(2);
    expect(localSec(lt, 20)).toBe(3);
    expect(localSec(lt, 32)).toBe(6);
    for (const s of [0, 3, 16, 17.5, 31]) expect(localStep(lt, localSec(lt, s))).toBeCloseTo(s, 12);
    /* タイムラインに置いた位置と一致する。 */
    const head = secAtStep(MEDLEY, 48);
    for (const s of [0, 8, 16, 24, 32]) expect(head + localSec(lt, s)).toBeCloseTo(secAtStep(MEDLEY, 48 + s), 12);
  });

  it("頭が点のほんの少し手前（割り算の誤差）でも、点のテンポから始まる", () => {
    expect(localTempo(MEDLEY, 64 - 1e-9, 16)).toEqual([{ step: 0, bpm: 60 }]);
  });

  it("同じかどうかは変わり目の位置の誤差を許す", () => {
    expect(sameLocalTempo(localTempo(MEDLEY, 48, 32), localTempo(MEDLEY, 48 + 1e-9, 32))).toBe(true);
    expect(sameLocalTempo(localTempo(MEDLEY, 48, 32), localTempo(MEDLEY, 50, 32))).toBe(false);
    expect(sameLocalTempo([{ step: 0, bpm: 120 }], [{ step: 0, bpm: 121 }])).toBe(false);
  });
});

describe("patternAnchor（パターンの頭の位置）", () => {
  it("トリムしていなければクリップの左端そのもの", () => {
    expect(patternAnchor(MEDLEY, 6, 0, null)).toBe(48);
  });

  it("頭を詰めたクリップは、詰めた分だけ手前。作った時計で数える", () => {
    const lt = localTempo(MEDLEY, 40, 32);
    /* 40 ステップ目が頭のパターンを 2 秒（16 ステップ）詰めて、56 ステップ目（7 秒）に置いた。 */
    expect(patternAnchor(MEDLEY, 7, localSec(lt, 16), lt)).toBeCloseTo(40, 12);
  });

  it("作った時計が分からないとき（保存から読み直す）も、同じ頭に落ち着く", () => {
    for (const anchor of [40, 50, 60, 70]) {
      const lt = localTempo(MEDLEY, anchor, 32);
      for (const trimSteps of [3, 12, 20]) {
        const offset = secAtStep(MEDLEY, anchor + trimSteps);
        expect(patternAnchor(MEDLEY, offset, localSec(lt, trimSteps), null)).toBeCloseTo(anchor, 9);
      }
    }
  });
});

describe("moveSec: 変えた点より手前の位置は、2 つ目より後ろの区間でも 1ulp も動かない", () => {
  it("3 つ目以降の点のテンポを変える・同じテンポの点を足す（でたらめな並び）", () => {
    const r = rng(2160);
    let checked = 0;
    for (let n = 0; n < 2000; n++) {
      const map = randomMap(r);
      if (map.length < 3) continue;
      /* 2 つ目より後ろの点を選び、そのテンポを変える。 */
      const k = 2 + Math.floor(r() * (map.length - 2));
      const edited = withPointBpm(map, k, 40 + r() * 200);
      const lo = secAtBeat(map, map[1].beat);
      const hi = secAtBeat(map, map[k].beat);
      for (let j = 0; j < 4; j++) {
        /* 区間 1〜k-1 の中（変えた点より手前）。 */
        const sec = lo + r() * (hi - lo) * 0.999;
        expect(moveSec(sec, map, edited)).toBe(sec);
        checked++;
      }
      /* 同じテンポの点を足しても、どの位置も動かない。 */
      const added = withPointAdded(map, map[k].beat + 0.5 + Math.floor(r() * 8));
      const sec = r() * secAtBeat(map, map[map.length - 1].beat + 8);
      expect(moveSec(sec, map, added)).toBe(sec);
      expect(moveSec(sec, added, map)).toBe(sec);
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it("秒の数え方が同じ並び", () => {
    expect(sameTiming(MEDLEY, withPointAdded(MEDLEY, 24))).toBe(true);
    expect(sameTiming(MEDLEY, withPointBpm(MEDLEY, 1, 61))).toBe(false);
  });
});

describe("compactTempos（.mid のテンポの並びを詰める）", () => {
  it("同じテンポが続く点（小数第 2 位で同じ）は捨て、並べ直す", () => {
    expect(
      compactTempos([
        { beat: 8, bpm: 90.001 },
        { beat: 0, bpm: 120 },
        { beat: 4, bpm: 90 },
        { beat: 12, bpm: 89.998 },
        { beat: 16, bpm: 300 },
        { beat: 20, bpm: 240 },
      ]),
    ).toEqual([
      { beat: 0, bpm: 120 },
      { beat: 4, bpm: 90 },
      { beat: 16, bpm: 240 },
    ]);
  });

  it("揺れの小さい演奏の MIDI も、同じテンポが続けば上限に収まる", () => {
    const many = Array.from({ length: 2000 }, (_, i) => ({ beat: i / 4, bpm: 100 + (i % 2) * 0.004 }));
    expect(compactTempos(many)).toEqual([{ beat: 0, bpm: 100 }]);
  });
});
