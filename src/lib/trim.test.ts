import { describe, expect, it } from "vitest";
import { MIN_CLIP, keepTrimOnResize, trimEndTo, trimStartTo, type ClipSpan } from "./trim";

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
