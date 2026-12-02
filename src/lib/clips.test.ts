import { describe, expect, it } from "vitest";
import {
  carve,
  clipAt,
  clipPlays,
  endOf,
  lengthOf,
  placeOf,
  rescalePlaces,
  retarget,
  splitPlace,
  unusedSources,
  type ClipPlace,
} from "./clips";
import { MIN_CLIP } from "./trim";

const place = (over: Partial<ClipPlace> = {}): ClipPlace => ({
  offset: 2,
  trimStart: 0.5,
  trimEnd: 4.5,
  fadeIn: 0.3,
  fadeOut: 0.4,
  ...over,
});

describe("splitPlace（#255）", () => {
  it("分けた 2 つは、足すと元と同じ範囲（バッファの中でもタイムライン上でも）", () => {
    const p = place();
    const halves = splitPlace(p, 3.5);
    if (!halves) throw new Error("split failed");
    const [a, b] = halves;
    expect(a).toEqual({ offset: 2, trimStart: 0.5, trimEnd: 2, fadeIn: 0.3, fadeOut: 0 });
    expect(b).toEqual({ offset: 3.5, trimStart: 2, trimEnd: 4.5, fadeIn: 0, fadeOut: 0.4 });
    /* 前半の終わり＝後半の頭（タイムラインでもバッファの中でも）。 */
    expect(endOf(a)).toBe(b.offset);
    expect(a.trimEnd).toBe(b.trimStart);
    expect(lengthOf(a) + lengthOf(b)).toBeCloseTo(lengthOf(p), 12);
    expect(a.offset).toBe(p.offset);
    expect(endOf(b)).toBe(endOf(p));
  });

  it("頭のフェードは前半に、尻のフェードは後半に残る（分割点をまたぐぶんは詰める）", () => {
    const [a, b] = splitPlace(place({ fadeIn: 2, fadeOut: 2.5 }), 3) ?? [];
    expect(a?.fadeIn).toBe(1);
    expect(a?.fadeOut).toBe(0);
    expect(b?.fadeIn).toBe(0);
    expect(b?.fadeOut).toBe(2.5);
  });

  it("sampleRate を渡すと、切る位置をバッファのサンプルの境目に丸める", () => {
    const sr = 44100;
    const [a, b] = splitPlace(place({ trimStart: 0, offset: 0 }), 1.00001234, sr) ?? [];
    expect(Number.isInteger((a?.trimEnd ?? 0) * sr)).toBe(true);
    expect(a?.trimEnd).toBe(b?.trimStart);
    expect(b?.offset).toBe(a?.trimEnd);
  });

  it("クリップの外・端に近すぎる位置（最短長より短くなる）では分けない", () => {
    const p = place();
    expect(splitPlace(p, 1.9)).toBeNull();
    expect(splitPlace(p, 6.1)).toBeNull();
    expect(splitPlace(p, p.offset)).toBeNull();
    expect(splitPlace(p, endOf(p))).toBeNull();
    expect(splitPlace(p, p.offset + MIN_CLIP / 2)).toBeNull();
    expect(splitPlace(p, endOf(p) - MIN_CLIP / 2)).toBeNull();
    expect(splitPlace(p, Number.NaN)).toBeNull();
    /* ちょうど最短長なら分けられる。 */
    expect(splitPlace(p, p.offset + MIN_CLIP)).not.toBeNull();
  });

  it("同じクリップを何度も分けても、範囲の合計は変わらない", () => {
    let parts = [place({ offset: 0, trimStart: 0, trimEnd: 10, fadeIn: 0, fadeOut: 0 })];
    for (let i = 1; i < 100; i++) {
      const at = i * 0.1;
      const k = clipAt(parts, at);
      const halves = splitPlace(parts[k], at, 44100);
      if (!halves) throw new Error(`split ${i} failed`);
      parts.splice(k, 1, ...halves);
    }
    expect(parts).toHaveLength(100);
    parts = [...parts];
    parts.sort((x, y) => x.offset - y.offset);
    for (let i = 1; i < parts.length; i++) {
      expect(parts[i].offset).toBe(endOf(parts[i - 1]));
      expect(parts[i].trimStart).toBe(parts[i - 1].trimEnd);
    }
    expect(parts[0].trimStart).toBe(0);
    expect(parts.at(-1)?.trimEnd).toBe(10);
  });
});

describe("retarget: テイクの差し替え（#255 の決定 2）", () => {
  it("同じ位置で録ったテイク（サイクル録音）は、同じバッファの範囲を指す", () => {
    const p = place({ offset: 3, trimStart: 1, trimEnd: 2 });
    const r = retarget(p, { offset: 2, trimStart: 0 }, { offset: 2, trimStart: 0 }, 4);
    expect(r).toEqual(p);
  });

  it("違う位置で録ったテイクは、録った位置の差だけバッファの中の範囲がずれる（タイムライン上の範囲は同じ）", () => {
    /* テイク A は 0 秒から、テイク B は 1 秒から録った。クリップは 2〜3 秒を鳴らす。 */
    const p = place({ offset: 2, trimStart: 2, trimEnd: 3, fadeIn: 0.1, fadeOut: 0.2 });
    const r = retarget(p, { offset: 0, trimStart: 0 }, { offset: 1, trimStart: 0 }, 5);
    expect(r).toEqual({ offset: 2, trimStart: 1, trimEnd: 2, fadeIn: 0.1, fadeOut: 0.2 });
  });

  it("録った位置の頭の余分（lead）も読み替えに入る", () => {
    /* A はバッファの 0.1 秒目が 0 秒、B はバッファの 0.3 秒目が 0 秒に録れていた。 */
    const p = place({ offset: 1, trimStart: 1.1, trimEnd: 1.6 });
    const r = retarget(p, { offset: 0, trimStart: 0.1 }, { offset: 0, trimStart: 0.3 }, 5);
    expect(r?.trimStart).toBeCloseTo(1.3, 12);
    expect(r?.trimEnd).toBeCloseTo(1.8, 12);
  });

  it("差し替え先がその区間を録っていなければ null（選べない）", () => {
    const p = place({ offset: 0.5, trimStart: 0.5, trimEnd: 1.5 });
    /* B は 1 秒から録ったので、0.5 秒からは録っていない。 */
    expect(retarget(p, { offset: 0, trimStart: 0 }, { offset: 1, trimStart: 0 }, 5)).toBeNull();
    /* B は 1 秒しか録っていないので、1.5 秒までは録っていない。 */
    expect(retarget(p, { offset: 0, trimStart: 0 }, { offset: 0, trimStart: 0 }, 1)).toBeNull();
  });

  it("長さの丸め（1ms 未満）ぶんのはみ出しは許して、バッファの中に収める", () => {
    const p = place({ offset: 0, trimStart: 0, trimEnd: 2 });
    const r = retarget(p, { offset: 0, trimStart: 0 }, { offset: 0, trimStart: 0 }, 1.9999);
    expect(r?.trimEnd).toBe(1.9999);
  });
});

describe("clipPlays: どのクリップをどこから鳴らすか（#255）", () => {
  const a = place({ offset: 0, trimStart: 1, trimEnd: 3, fadeIn: 0, fadeOut: 0 });
  const b = place({ offset: 2, trimStart: 3, trimEnd: 4, fadeIn: 0, fadeOut: 0 });
  const c = place({ offset: 5, trimStart: 0, trimEnd: 1, fadeIn: 0, fadeOut: 0 });

  it("頭から鳴らすと、全部のクリップを自分の頭から鳴らす", () => {
    expect(clipPlays([a, b, c], 0)).toEqual([
      { index: 0, at: 0, skip: 0, start: 1, dur: 2 },
      { index: 1, at: 2, skip: 0, start: 3, dur: 1 },
      { index: 2, at: 5, skip: 0, start: 0, dur: 1 },
    ]);
  });

  it("クリップの途中から鳴らすと、そのクリップは読み飛ばし、終わったクリップは入れない", () => {
    expect(clipPlays([a, b, c], 2.5)).toEqual([
      { index: 1, at: 2.5, skip: 0.5, start: 3.5, dur: 0.5 },
      { index: 2, at: 5, skip: 0, start: 0, dur: 1 },
    ]);
  });

  it("クリップの終端ちょうどからはそのクリップを鳴らさない。空の並びは空", () => {
    expect(clipPlays([a], 2)).toEqual([]);
    expect(clipPlays([], 0)).toEqual([]);
  });

  it("重なったクリップは両方鳴らす", () => {
    const over = place({ offset: 1, trimStart: 0, trimEnd: 2, fadeIn: 0, fadeOut: 0 });
    expect(clipPlays([a, over], 1.5).map((p) => p.index)).toEqual([0, 1]);
  });
});

describe("clipAt", () => {
  it("頭ちょうどは含め、終端ちょうどは含めない。重なっていれば後ろ", () => {
    const a = place({ offset: 0, trimStart: 0, trimEnd: 2 });
    const b = place({ offset: 1, trimStart: 0, trimEnd: 2 });
    expect(clipAt([a, b], 0)).toBe(0);
    expect(clipAt([a, b], 1.5)).toBe(1);
    expect(clipAt([a, b], 3)).toBe(-1);
    expect(clipAt([a], 2)).toBe(-1);
  });
});

describe("rescalePlaces: ソースの長さが変わったとき（ストレッチ）", () => {
  it("1 つのクリップは頭の位置を変えず、トリムとフェードを長さの比で伸ばす", () => {
    const p = place({ offset: 3, trimStart: 1, trimEnd: 2, fadeIn: 0.2, fadeOut: 0.1 });
    expect(rescalePlaces([p], [[4, 8]])).toEqual([{ offset: 3, trimStart: 2, trimEnd: 4, fadeIn: 0.4, fadeOut: 0.2 }]);
  });

  it("分割したクリップは、つなぎ目が離れも重なりもしない（一番前のクリップの頭が基準）", () => {
    const [a, b] = splitPlace(place({ offset: 1, trimStart: 0, trimEnd: 4, fadeIn: 0, fadeOut: 0 }), 2) ?? [];
    if (!a || !b) throw new Error("split failed");
    const [x, y] = rescalePlaces([b, a], [[4, 8], [4, 8]]);
    expect(y.offset).toBe(1);
    expect(x.offset).toBe(endOf(y));
    expect(x.trimStart).toBe(y.trimEnd);
  });

  it("長さの変わらないソースのクリップは、そのまま", () => {
    const p = place();
    expect(rescalePlaces([p, p], [null, [4, 4]])).toEqual([placeOf(p), placeOf(p)]);
  });

  it("新しい長さに収める", () => {
    const p = place({ offset: 0, trimStart: 0, trimEnd: 4, fadeIn: 3, fadeOut: 3 });
    const [r] = rescalePlaces([p], [[4, 2]]);
    expect(r.trimEnd).toBe(2);
    expect(r.fadeIn + r.fadeOut).toBeLessThanOrEqual(2);
  });
});

describe("carve: 区間を空ける（パンチイン・#258 の選び直し）", () => {
  const p = place({ offset: 0, trimStart: 1, trimEnd: 5, fadeIn: 0.5, fadeOut: 0.5 });

  it("区間をまたぐクリップは外側だけ残り、両側にはみ出すなら 2 つになる", () => {
    expect(carve([p], 1, 2)).toEqual([
      { index: 0, place: { offset: 0, trimStart: 1, trimEnd: 2, fadeIn: 0.5, fadeOut: 0 } },
      { index: 0, place: { offset: 2, trimStart: 3, trimEnd: 5, fadeIn: 0, fadeOut: 0.5 } },
    ]);
  });

  it("区間に収まるクリップは外し、区間の外のクリップはそのまま", () => {
    const inside = place({ offset: 1.2, trimStart: 0, trimEnd: 0.5 });
    const outside = place({ offset: 9, trimStart: 0, trimEnd: 1 });
    expect(carve([inside, outside], 1, 2)).toEqual([{ index: 1, place: placeOf(outside) }]);
  });

  it("片側だけかかるクリップは、かかった側を詰める", () => {
    expect(carve([p], 3, 10)).toEqual([{ index: 0, place: { offset: 0, trimStart: 1, trimEnd: 4, fadeIn: 0.5, fadeOut: 0 } }]);
    expect(carve([p], -1, 1)).toEqual([{ index: 0, place: { offset: 1, trimStart: 2, trimEnd: 5, fadeIn: 0, fadeOut: 0.5 } }]);
  });
});

describe("unusedSources", () => {
  it("どのクリップからも指されていないソースの番号", () => {
    expect(unusedSources(4, [1, 1, 3])).toEqual([0, 2]);
    expect(unusedSources(2, [])).toEqual([0, 1]);
    expect(unusedSources(1, [0])).toEqual([]);
  });
});
