import { describe, expect, it } from "vitest";
import { MIN_CLIP, keepTrimOnResize, retimeTrim, trimEndTo, trimStartTo, type ClipSpan } from "./trim";
import { localSec, type LocalTempo } from "./tempomap";

const span = (offset: number, trimStart: number, trimEnd: number): ClipSpan => ({
  offset,
  trimStart,
  trimEnd,
});

describe("trimEndTo", () => {
  it("trims the tail", () => {
    expect(trimEndTo(span(0, 0, 3), 3, 2)).toEqual(span(0, 0, 2));
  });

  it("cannot extend past the buffer", () => {
    expect(trimEndTo(span(0, 0, 2), 3, 99)).toEqual(span(0, 0, 3));
  });

  it("stops at the minimum clip length", () => {
    expect(trimEndTo(span(0, 1, 3), 3, 0)).toEqual(span(0, 1, 1 + MIN_CLIP));
  });
});

describe("trimStartTo", () => {
  it("trims the head and shifts the offset so the timeline position stays", () => {
    expect(trimStartTo(span(2, 0, 3), 0.5)).toEqual(span(2.5, 0.5, 3));
  });

  it("restoring the head pulls the offset back", () => {
    expect(trimStartTo(span(2.5, 0.5, 3), 0)).toEqual(span(2, 0, 3));
  });

  /* offset を 0 未満にはできないので、その分しか頭を戻せない。 */
  it("cannot restore past offset zero", () => {
    expect(trimStartTo(span(0.3, 1, 3), 0)).toEqual(span(0, 0.7, 3));
  });

  it("stops at the minimum clip length", () => {
    expect(trimStartTo(span(0, 0, 1), 99)).toEqual(span(1 - MIN_CLIP, 1 - MIN_CLIP, 1));
  });
});

describe("keepTrimOnResize（#219: 拍子の変更で格子が伸びたとき）", () => {
  const full = { trimStart: 0, trimEnd: 4, fadeIn: 0, fadeOut: 0 };

  it("右端まで使っていたクリップは、新しい右端まで伸びる", () => {
    expect(keepTrimOnResize(full, 4, 4.5)).toEqual({ trimStart: 0, trimEnd: 4.5, fadeIn: 0, fadeOut: 0 });
    /* サンプル数への丸めぶんの差は「右端まで」とみなす。 */
    expect(keepTrimOnResize({ ...full, trimEnd: 4 - 1e-9 }, 4, 4.5).trimEnd).toBe(4.5);
  });

  it("左のトリムとフェードインは秒のまま（尺の比率を掛けない）", () => {
    const got = keepTrimOnResize({ trimStart: 0.5, trimEnd: 4, fadeIn: 0.25, fadeOut: 0 }, 4, 4.5);
    expect(got).toEqual({ trimStart: 0.5, trimEnd: 4.5, fadeIn: 0.25, fadeOut: 0 });
  });

  it("右端を詰めてあるクリップは、今の終わりのまま", () => {
    const got = keepTrimOnResize({ trimStart: 0.5, trimEnd: 3, fadeIn: 0, fadeOut: 0 }, 4, 4.5);
    expect(got.trimEnd).toBe(3);
  });

  it("フェードアウトがあるクリップは伸ばさない（フェードが無音の上へ移らないように）", () => {
    const got = keepTrimOnResize({ trimStart: 0, trimEnd: 4, fadeIn: 0, fadeOut: 1 }, 4, 4.5);
    expect(got).toEqual({ trimStart: 0, trimEnd: 4, fadeIn: 0, fadeOut: 1 });
  });

  it("テンポも同時に変わったときは、その比率だけ掛ける", () => {
    /* 120 → 60BPM（秒は 2 倍）。4 秒の右端まで使っていたクリップは新しい右端へ。 */
    expect(keepTrimOnResize({ trimStart: 0.5, trimEnd: 4, fadeIn: 0.25, fadeOut: 0 }, 4, 9, 2)).toEqual({
      trimStart: 1,
      trimEnd: 9,
      fadeIn: 0.5,
      fadeOut: 0,
    });
    expect(keepTrimOnResize({ trimStart: 0.5, trimEnd: 3, fadeIn: 0, fadeOut: 0.5 }, 4, 9, 2)).toEqual({
      trimStart: 1,
      trimEnd: 6,
      fadeIn: 0,
      fadeOut: 1,
    });
  });

  it("短くなる側でも、新しい尺の外へは出ない", () => {
    const got = keepTrimOnResize({ trimStart: 1, trimEnd: 3.5, fadeIn: 0.5, fadeOut: 0.5 }, 4, 3);
    expect(got.trimEnd).toBe(3);
    expect(got.fadeIn + got.fadeOut).toBeLessThanOrEqual(got.trimEnd - got.trimStart);
    /* 比率が変な値でも 1 として扱う。 */
    expect(keepTrimOnResize(full, 4, 4.5, Number.NaN).trimEnd).toBe(4.5);
    expect(keepTrimOnResize(full, 4, 4.5, 0).trimEnd).toBe(4.5);
  });
});

describe("retimeTrim（#216: テンポの変わり目をまたぐパターンの作り直し）", () => {
  /* 2 小節（32 ステップ）のパターン。120BPM のまま → 後半（16 ステップ目から）が 60BPM。 */
  const FLAT: LocalTempo = [{ step: 0, bpm: 120 }];
  const CROSS: LocalTempo = [
    { step: 0, bpm: 120 },
    { step: 16, bpm: 60 },
  ];

  it("切ってある場所はステップで保つ: 前半はそのまま、後半は新しいテンポの秒", () => {
    /* 0.5 秒（4 ステップ目）から 3 秒（24 ステップ目）まで使っていた。 */
    const t = { trimStart: 0.5, trimEnd: 3, fadeIn: 0.25, fadeOut: 0.5 };
    const r = retimeTrim(t, FLAT, CROSS, 1, 4, localSec(CROSS, 32));
    expect(r.trimStart).toBe(0.5);
    /* 24 ステップ目は 2 + 8 × 0.25 = 4 秒。 */
    expect(r.trimEnd).toBe(4);
    expect(r.fadeIn).toBe(0.25);
    /* フェードアウトの頭（2.5 秒＝20 ステップ目）は 3 秒へ。長さは 1 秒になる。 */
    expect(r.fadeOut).toBe(1);
  });

  it("右端まで使っていてフェードアウトの無いクリップは、新しい右端まで", () => {
    const r = retimeTrim({ trimStart: 0, trimEnd: 4, fadeIn: 0, fadeOut: 0 }, FLAT, CROSS, 1, 4, 6);
    expect(r).toEqual({ trimStart: 0, trimEnd: 6, fadeIn: 0, fadeOut: 0 });
  });

  it("往復すると元の値に戻る（ストレッチの伸びを含めても）", () => {
    const t = { trimStart: 1.1, trimEnd: 3, fadeIn: 0.2, fadeOut: 0.3 };
    for (const ratio of [1, 1.5, 0.8]) {
      const there = retimeTrim(t, FLAT, CROSS, ratio, 4 * ratio, 6 * ratio);
      const back = retimeTrim(there, CROSS, FLAT, ratio, 6 * ratio, 4 * ratio);
      for (const k of ["trimStart", "trimEnd", "fadeIn", "fadeOut"] as const) expect(back[k]).toBeCloseTo(t[k], 9);
    }
  });
});
