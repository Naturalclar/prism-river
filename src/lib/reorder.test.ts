import { describe, expect, it } from "vitest";
import { clampIndex, moveItem, slotAt, slotToIndex } from "./reorder";

describe("slotAt", () => {
  it("行の上半分は上のすき間、下半分は下のすき間", () => {
    expect(slotAt(0, 110, 3)).toBe(0);
    expect(slotAt(54, 110, 3)).toBe(0);
    expect(slotAt(56, 110, 3)).toBe(1);
    expect(slotAt(110, 110, 3)).toBe(1);
    expect(slotAt(170, 110, 3)).toBe(2);
    expect(slotAt(329, 110, 3)).toBe(3);
  });

  it("列の外へ引いても先頭 / 末尾に留まる", () => {
    expect(slotAt(-500, 110, 3)).toBe(0);
    expect(slotAt(5000, 110, 3)).toBe(3);
  });

  it("行が無い・高さが 0・数でない位置は 0", () => {
    expect(slotAt(100, 110, 0)).toBe(0);
    expect(slotAt(100, 0, 3)).toBe(0);
    expect(slotAt(Number.NaN, 110, 3)).toBe(0);
  });
});

describe("slotToIndex", () => {
  it("上のすき間へはその番号、下のすき間へは自分が抜けたぶん 1 つ詰まる", () => {
    /* 3 本のうち 3 本目（2 番）を先頭の上へ。 */
    expect(slotToIndex(2, 0, 3)).toBe(0);
    expect(slotToIndex(2, 1, 3)).toBe(1);
    /* 1 本目（0 番）を末尾の下へ。 */
    expect(slotToIndex(0, 3, 3)).toBe(2);
    expect(slotToIndex(0, 2, 3)).toBe(1);
  });

  it("自分のすぐ上・すぐ下のすき間は動かさない", () => {
    expect(slotToIndex(1, 1, 3)).toBe(1);
    expect(slotToIndex(1, 2, 3)).toBe(1);
    expect(slotToIndex(0, 0, 3)).toBe(0);
    expect(slotToIndex(2, 3, 3)).toBe(2);
  });

  it("範囲外のすき間は端に収め、範囲外の from はそのまま返す", () => {
    expect(slotToIndex(1, -4, 3)).toBe(0);
    expect(slotToIndex(1, 99, 3)).toBe(2);
    expect(slotToIndex(7, 0, 3)).toBe(7);
  });
});

describe("clampIndex", () => {
  it("0 〜 count − 1 に収める", () => {
    expect(clampIndex(-1, 3)).toBe(0);
    expect(clampIndex(1, 3)).toBe(1);
    expect(clampIndex(3, 3)).toBe(2);
    expect(clampIndex(1.9, 3)).toBe(1);
    expect(clampIndex(0, 0)).toBe(0);
    expect(clampIndex(Number.NaN, 3)).toBe(0);
  });
});

describe("moveItem", () => {
  const abc = ["a", "b", "c", "d"] as const;

  it("上へも下へも動かせ、他の順番は変わらない", () => {
    expect(moveItem(abc, 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(moveItem(abc, 0, 3)).toEqual(["b", "c", "d", "a"]);
    expect(moveItem(abc, 1, 2)).toEqual(["a", "c", "b", "d"]);
    expect(moveItem(abc, 2, 1)).toEqual(["a", "c", "b", "d"]);
  });

  it("元の配列は書き換えない", () => {
    const src = ["a", "b", "c"];
    moveItem(src, 0, 2);
    expect(src).toEqual(["a", "b", "c"]);
  });

  it("動かない指定では同じ配列を返す", () => {
    expect(moveItem(abc, 1, 1)).toBe(abc);
    /* 先頭で「上へ」・末尾で「下へ」は端に留まる。 */
    expect(moveItem(abc, 0, -1)).toBe(abc);
    expect(moveItem(abc, 3, 4)).toBe(abc);
    expect(moveItem(abc, -1, 2)).toBe(abc);
    expect(moveItem(abc, 4, 0)).toBe(abc);
    expect(moveItem([], 0, 0)).toEqual([]);
  });

  it("端より先への指定は端まで動かす", () => {
    expect(moveItem(abc, 1, 99)).toEqual(["a", "c", "d", "b"]);
    expect(moveItem(abc, 2, -5)).toEqual(["c", "a", "b", "d"]);
  });

  it("すき間から番号へ直して動かすと、線を出した所に入る", () => {
    /* 4 本のうち 1 番を、3 番の上のすき間（3）へ。 */
    expect(moveItem(abc, 1, slotToIndex(1, 3, abc.length))).toEqual(["a", "c", "b", "d"]);
    expect(moveItem(abc, 3, slotToIndex(3, 0, abc.length))).toEqual(["d", "a", "b", "c"]);
  });
});
