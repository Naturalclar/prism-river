import { describe, expect, it } from "vitest";
import { menuStep } from "./menunav";

describe("menuStep", () => {
  it("↓ / ↑ で隣へ移り、端で折り返す", () => {
    expect(menuStep("ArrowDown", 0, 5)).toBe(1);
    expect(menuStep("ArrowDown", 4, 5)).toBe(0);
    expect(menuStep("ArrowUp", 2, 5)).toBe(1);
    expect(menuStep("ArrowUp", 0, 5)).toBe(4);
  });

  it("Home / End で端へ", () => {
    expect(menuStep("Home", 3, 5)).toBe(0);
    expect(menuStep("End", 1, 5)).toBe(4);
  });

  it("フォーカスがメニューの外なら ↓ は先頭、↑ は末尾から", () => {
    expect(menuStep("ArrowDown", -1, 5)).toBe(0);
    expect(menuStep("ArrowUp", -1, 5)).toBe(4);
  });

  it("項目が 1 つなら同じ項目に留まる", () => {
    expect(menuStep("ArrowDown", 0, 1)).toBe(0);
    expect(menuStep("ArrowUp", 0, 1)).toBe(0);
  });

  it("移らないキーと、項目が無いときは null", () => {
    expect(menuStep("Enter", 0, 5)).toBeNull();
    expect(menuStep("ArrowLeft", 0, 5)).toBeNull();
    expect(menuStep("ArrowDown", -1, 0)).toBeNull();
  });
});
