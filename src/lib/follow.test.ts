import { describe, expect, it } from "vitest";
import { CATCH_EDGE_PX, catchEdge, catchLeft, inCatchView } from "./follow";

describe("catchLeft", () => {
  it("表示範囲の内側なら動かさない", () => {
    expect(catchLeft(500, 0, 1000, 5000)).toBeNull();
    expect(catchLeft(0, 0, 1000, 5000)).toBeNull();
  });

  it("右端の帯に入ったら、プレイヘッドを左端寄りに置く位置までページ送りする", () => {
    expect(catchLeft(1000 - CATCH_EDGE_PX + 1, 0, 1000, 5000)).toBe(1000 - 2 * CATCH_EDGE_PX + 1);
    /* 既に右へ外れていても同じ（シークやズームで飛んだとき）。 */
    expect(catchLeft(3000, 0, 1000, 5000)).toBe(3000 - CATCH_EDGE_PX);
  });

  it("左へ外れた（ループの折り返し・シーク）ら見える位置へ戻す", () => {
    expect(catchLeft(400, 900, 1000, 5000)).toBe(400 - CATCH_EDGE_PX);
    /* 0 より左へはスクロールできない。 */
    expect(catchLeft(10, 900, 1000, 5000)).toBe(0);
  });

  it("末尾まで送り切っていて動かせないなら null（毎フレーム書き込まない）", () => {
    expect(catchLeft(4990, 4000, 1000, 4000)).toBeNull();
    expect(catchLeft(4990, 3000, 1000, 4000)).toBe(4000);
  });
});

describe("inCatchView / catchEdge", () => {
  it("右端の帯は表示範囲に含めない", () => {
    expect(inCatchView(100, 100, 1000)).toBe(true);
    expect(inCatchView(1100 - CATCH_EDGE_PX, 100, 1000)).toBe(true);
    expect(inCatchView(1101 - CATCH_EDGE_PX, 100, 1000)).toBe(false);
    expect(inCatchView(99, 100, 1000)).toBe(false);
  });

  it("狭い画面では帯を幅の 1/4 で頭打ちにする", () => {
    expect(catchEdge(1000)).toBe(CATCH_EDGE_PX);
    expect(catchEdge(100)).toBe(25);
  });
});
