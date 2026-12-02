import { describe, expect, it } from "vitest";
import { History, HISTORY_LIMIT, type HistoryEntry } from "./history";

/** 値 1 つを書き換える編集。`box.v` を `from` → `to` にする。 */
function set(box: { v: number }, to: number, label = `v=${to}`): HistoryEntry {
  const from = box.v;
  box.v = to;
  return {
    label,
    undo: () => ((box.v = from), true),
    redo: () => ((box.v = to), true),
  };
}

describe("History", () => {
  it("積んだ順の逆に戻り、戻した順の逆にやり直せる", () => {
    const h = new History();
    const box = { v: 0 };
    h.push(set(box, 1));
    h.push(set(box, 2));
    h.push(set(box, 3));
    expect(h.undoTop?.label).toBe("v=3");

    expect(h.undo()).toMatchObject({ ok: true, entry: { label: "v=3" } });
    expect(box.v).toBe(2);
    h.undo();
    expect(box.v).toBe(1);
    expect(h.undoTop?.label).toBe("v=1");
    expect(h.redoTop?.label).toBe("v=2");

    expect(h.redo()).toMatchObject({ ok: true, entry: { label: "v=2" } });
    expect(box.v).toBe(2);
    h.redo();
    expect(box.v).toBe(3);
    expect(h.redoTop).toBeNull();
    expect(h.redo()).toBeNull();
  });

  it("空のときは何もしない", () => {
    const h = new History();
    expect(h.undo()).toBeNull();
    expect(h.redo()).toBeNull();
    expect(h.undoTop).toBeNull();
    expect(h.size).toBe(0);
  });

  it("新しい編集を積むと、やり直し側は消える", () => {
    const h = new History();
    const box = { v: 0 };
    h.push(set(box, 1));
    h.push(set(box, 2));
    h.undo();
    expect(h.redoTop?.label).toBe("v=2");
    h.push(set(box, 9));
    expect(h.redoTop).toBeNull();
    expect(h.redo()).toBeNull();
    expect(box.v).toBe(9);
    h.undo();
    expect(box.v).toBe(1);
    h.undo();
    expect(box.v).toBe(0);
  });

  it("上限を超えると古いものから落ちる", () => {
    const h = new History(3);
    const box = { v: 0 };
    for (let i = 1; i <= 5; i++) h.push(set(box, i));
    expect(h.size).toBe(3);
    h.undo();
    h.undo();
    h.undo();
    /* 残っていたのは 3 → 4 → 5 の 3 件。0 → 1 と 1 → 2 は戻せない。 */
    expect(box.v).toBe(2);
    expect(h.undo()).toBeNull();
  });

  it("既定の上限は 100 件", () => {
    const h = new History();
    const box = { v: 0 };
    for (let i = 1; i <= HISTORY_LIMIT + 20; i++) h.push(set(box, i));
    expect(h.size).toBe(100);
  });

  describe("ドラッグ中をまとめる（key）", () => {
    it("同じ key で続けて積むと 1 件になり、戻すと最初の値、やり直すと最後の値", () => {
      const h = new History();
      const box = { v: 0 };
      for (const v of [0.1, 0.2, 0.3, 0.4]) h.push(set(box, v), "vol:a");
      expect(h.size).toBe(1);
      h.undo();
      expect(box.v).toBe(0);
      expect(h.undo()).toBeNull();
      h.redo();
      expect(box.v).toBe(0.4);
    });

    it("seal() の後は、同じ key でも別の 1 件になる", () => {
      const h = new History();
      const box = { v: 0 };
      h.push(set(box, 1), "vol:a");
      h.push(set(box, 2), "vol:a");
      h.seal();
      h.push(set(box, 3), "vol:a");
      h.push(set(box, 4), "vol:a");
      expect(h.size).toBe(2);
      h.undo();
      expect(box.v).toBe(2);
      h.undo();
      expect(box.v).toBe(0);
    });

    it("key が違う・key が無い編集とはまとめない", () => {
      const h = new History();
      const a = { v: 0 };
      const b = { v: 0 };
      h.push(set(a, 1), "vol:a");
      h.push(set(b, 1), "vol:b");
      h.push(set(a, 2), "vol:a");
      h.push(set(a, 3));
      h.push(set(a, 4), "vol:a");
      expect(h.size).toBe(5);
    });

    it("戻した直後・やり直した直後の同じ key は、別の 1 件になる", () => {
      const h = new History();
      const box = { v: 0 };
      h.push(set(box, 1), "vol:a");
      h.push(set(box, 2), "vol:a");
      h.push(set(box, 3), "vol:b");
      h.undo();
      /* 先頭は vol:a の 1 件に戻ったが、そこへ続きをまとめない。 */
      h.push(set(box, 5), "vol:a");
      expect(h.size).toBe(2);
      h.undo();
      expect(box.v).toBe(2);
    });
  });

  describe("何も変えなかった 1 件（unchanged）", () => {
    /** `set` に「いまの値が最初の値と同じなら変わっていない」を足したもの。 */
    const slide = (box: { v: number }, to: number): HistoryEntry => {
      const from = box.v;
      return { ...set(box, to), unchanged: () => box.v === from };
    };

    it("引いて元の値で離した 1 件は、seal() で消える", () => {
      const h = new History();
      const box = { v: 5 };
      h.push(set(box, 1, "before"));
      for (const v of [2, 3, 1]) h.push(slide(box, v), "vol");
      expect(h.size).toBe(2);
      h.seal();
      expect(h.size).toBe(1);
      expect(h.undoTop?.label).toBe("before");
    });

    it("値が変わっていれば残る。seal() を 2 回呼んでも、後から同じ値になっても消えない", () => {
      const h = new History();
      const box = { v: 0 };
      h.push(slide(box, 1), "vol");
      h.seal();
      expect(h.size).toBe(1);
      /* 別の経路で元の値に戻っても、済んだ 1 件は見直さない。 */
      box.v = 0;
      h.seal();
      expect(h.size).toBe(1);
    });

    it("seal() が来ないまま次の 1 件・Undo が来ても、その手前で見直す", () => {
      const h = new History();
      const box = { v: 0 };
      h.push(slide(box, 1), "vol");
      h.push(slide(box, 0), "vol");
      h.push(set({ v: 0 }, 9, "other"));
      expect(h.entries().map((e) => e.label)).toEqual(["other"]);

      const g = new History();
      const kept = { v: 0 };
      g.push(set(kept, 7, "kept"));
      g.push(slide(box, 1), "vol");
      g.push(slide(box, 0), "vol");
      /* 空振りせず、その前の 1 件が戻る。 */
      expect(g.undo()).toMatchObject({ ok: true, entry: { label: "kept" } });
      expect(kept.v).toBe(0);
    });

    it("key なしで積んだ 1 件は見直さない", () => {
      const h = new History();
      const box = { v: 0 };
      h.push({ ...set(box, 0), unchanged: () => true });
      h.seal();
      expect(h.size).toBe(1);
    });
  });

  it("戻している最中に積まれたものは無視する（戻す関数は普段のセッターを呼べる）", () => {
    const h = new History();
    const box = { v: 0 };
    const write = (v: number): boolean => {
      const from = box.v;
      box.v = v;
      /* セッターは毎回積もうとする。 */
      return h.push({ label: "v", undo: () => (write(from), true), redo: () => (write(v), true) });
    };
    expect(write(1)).toBe(true);
    expect(write(2)).toBe(true);
    h.undo();
    expect(box.v).toBe(1);
    expect(h.size).toBe(2);
    expect(h.redoTop).not.toBeNull();
    h.redo();
    expect(box.v).toBe(2);
    expect(h.size).toBe(2);
  });

  it("false を返した 1 件は捨て、やり直し側にも残さない", () => {
    const h = new History();
    const box = { v: 0 };
    h.push(set(box, 1));
    h.push({ label: "gone", undo: () => false, redo: () => true });
    expect(h.undo()).toMatchObject({ ok: false, entry: { label: "gone" } });
    expect(h.redoTop).toBeNull();
    /* 次の 1 件は普通に戻せる。 */
    expect(h.undo()).toMatchObject({ ok: true });
    expect(box.v).toBe(0);
  });

  it("例外を投げた 1 件はそのまま残り、後でもう一度試せる", () => {
    const h = new History();
    let busy = true;
    let undone = false;
    h.push({
      label: "busy",
      undo: () => {
        if (busy) throw new Error("計算中");
        undone = true;
        return true;
      },
      redo: () => true,
    });
    expect(() => h.undo()).toThrow("計算中");
    expect(h.undoTop?.label).toBe("busy");
    expect(h.redoTop).toBeNull();
    /* 例外のあとも、積む・戻すは普段どおり動く（途中の状態を引きずらない）。 */
    busy = false;
    expect(h.undo()).toMatchObject({ ok: true });
    expect(undone).toBe(true);
  });

  it("clear() で両側とも空になり、まとめ途中の key も切れる", () => {
    const h = new History();
    const box = { v: 0 };
    h.push(set(box, 1), "k");
    h.push(set(box, 2));
    h.undo();
    h.clear();
    expect(h.size).toBe(0);
    expect(h.undo()).toBeNull();
    expect(h.redo()).toBeNull();
    h.push(set(box, 3), "k");
    expect(h.size).toBe(1);
  });

  it("entries() は戻す側もやり直し側も返す", () => {
    const h = new History();
    const box = { v: 0 };
    h.push(set(box, 1, "a"));
    h.push(set(box, 2, "b"));
    h.undo();
    expect(h.entries().map((e) => e.label)).toEqual(["a", "b"]);
  });
});
