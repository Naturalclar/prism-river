import { describe, expect, it } from "vitest";
import { addTake, dropTake, eachTake, insertTake, keepOnlyActive, swapTake, type TakeHost } from "./takes";

/* 再生も書き出しもホスト直下のフィールドしか読まない。ここで「直下に居るのは
   使っているテイクだけ」を確かめれば、鳴るのも書き出されるのもその1つになる。 */
type Clip = { buf: string; offset: number };
const KEYS = ["buf", "offset"] as const;

type Host = TakeHost<Clip> & { name: string; vol: number };

function host(): Host {
  return { name: "録音 1", vol: 0.85, buf: "A", offset: 1, takes: [null], takeIndex: 0 };
}

describe("addTake", () => {
  it("足したテイクが使われ、前のテイクは退避して残る", () => {
    const h = host();
    expect(addTake(h, { buf: "B", offset: 2 }, KEYS)).toBe(1);
    expect(h.buf).toBe("B");
    expect(h.offset).toBe(2);
    expect(h.takeIndex).toBe(1);
    expect(h.takes).toEqual([{ buf: "A", offset: 1 }, null]);
  });

  it("テイク以外のフィールド（名前・音量）には触らない", () => {
    const h = host();
    addTake(h, { buf: "B", offset: 2 }, KEYS);
    expect(h.name).toBe("録音 1");
    expect(h.vol).toBe(0.85);
  });
});

describe("swapTake", () => {
  it("切り替えると、直下に居るのは選んだテイクだけになる", () => {
    const h = host();
    addTake(h, { buf: "B", offset: 2 }, KEYS);
    expect(swapTake(h, 0, KEYS)).toBe(true);
    expect(h.buf).toBe("A");
    expect(h.offset).toBe(1);
    expect(h.takes).toEqual([null, { buf: "B", offset: 2 }]);
  });

  it("使っている間の編集は、退避して戻しても残る", () => {
    const h = host();
    addTake(h, { buf: "B", offset: 2 }, KEYS);
    h.offset = 5;
    swapTake(h, 0, KEYS);
    swapTake(h, 1, KEYS);
    expect(h.offset).toBe(5);
  });

  it("同じ番号・範囲外は何もしない", () => {
    const h = host();
    addTake(h, { buf: "B", offset: 2 }, KEYS);
    expect(swapTake(h, 1, KEYS)).toBe(false);
    expect(swapTake(h, 2, KEYS)).toBe(false);
    expect(swapTake(h, -1, KEYS)).toBe(false);
    expect(h.buf).toBe("B");
    expect(h.takeIndex).toBe(1);
  });
});

describe("dropTake", () => {
  const three = (): Host => {
    const h = host();
    addTake(h, { buf: "B", offset: 2 }, KEYS);
    addTake(h, { buf: "C", offset: 3 }, KEYS);
    return h;
  };

  it("最後の1つは消せない", () => {
    const h = host();
    expect(dropTake(h, 0, KEYS)).toBeNull();
    expect(h.takes).toEqual([null]);
  });

  it("使っているテイクを消すと、直前のテイクに切り替わる", () => {
    const h = three();
    expect(dropTake(h, 2, KEYS)).toEqual({ buf: "C", offset: 3 });
    expect(h.buf).toBe("B");
    expect(h.takeIndex).toBe(1);
    expect(h.takes).toEqual([{ buf: "A", offset: 1 }, null]);
  });

  it("先頭を使っていて消したら、次のテイクが先頭に繰り上がる", () => {
    const h = three();
    swapTake(h, 0, KEYS);
    expect(dropTake(h, 0, KEYS)).toEqual({ buf: "A", offset: 1 });
    expect(h.buf).toBe("B");
    expect(h.takeIndex).toBe(0);
    expect(h.takes).toEqual([null, { buf: "C", offset: 3 }]);
  });

  it("手前の使っていないテイクを消すと、番号だけ詰まる", () => {
    const h = three();
    expect(dropTake(h, 0, KEYS)).toEqual({ buf: "A", offset: 1 });
    expect(h.buf).toBe("C");
    expect(h.takeIndex).toBe(1);
    expect(h.takes).toEqual([{ buf: "B", offset: 2 }, null]);
  });

  it("範囲外・整数でない番号は消さない", () => {
    const h = three();
    expect(dropTake(h, 3, KEYS)).toBeNull();
    expect(dropTake(h, -1, KEYS)).toBeNull();
    expect(dropTake(h, 0.5, KEYS)).toBeNull();
    expect(h.takes).toHaveLength(3);
  });
});

describe("eachTake", () => {
  it("番号順に全テイクを返し、使っているテイクはホスト自身", () => {
    const h = host();
    addTake(h, { buf: "B", offset: 2 }, KEYS);
    swapTake(h, 0, KEYS);
    const all = eachTake(h);
    expect(all.map((t) => t.buf)).toEqual(["A", "B"]);
    expect(all[0]).toBe(h);
  });
});

describe("keepOnlyActive", () => {
  it("使っているテイクだけが残り、中身は変わらない", () => {
    const h = host();
    addTake(h, { buf: "B", offset: 2 }, KEYS);
    addTake(h, { buf: "C", offset: 3 }, KEYS);
    swapTake(h, 1, KEYS);
    expect(keepOnlyActive(h)).toEqual([
      { take: { buf: "A", offset: 1 }, index: 0 },
      { take: { buf: "C", offset: 3 }, index: 2 },
    ]);
    expect(h.buf).toBe("B");
    expect(h.offset).toBe(2);
    expect(h.takes).toEqual([null]);
    expect(h.takeIndex).toBe(0);
  });

  it("1つしか無ければ何も消さない", () => {
    const h = host();
    expect(keepOnlyActive(h)).toEqual([]);
    expect(h.takes).toEqual([null]);
  });
});

/** 全テイクの中身を番号順に。 */
const layout = (h: Host) => eachTake(h).map((t) => t.buf);

/* 消したテイクを戻す（#188）。消す → 戻す で、番号も使っているテイクも元どおりになる。 */
describe("insertTake", () => {
  const three = (): Host => {
    const h = host();
    addTake(h, { buf: "B", offset: 2 }, KEYS);
    addTake(h, { buf: "C", offset: 3 }, KEYS);
    return h;
  };
  it("使っていないテイクを消して戻すと、同じ番号に戻る", () => {
    const h = three();
    const dropped = dropTake(h, 0, KEYS)!;
    expect(layout(h)).toEqual(["B", "C"]);
    insertTake(h, 0, dropped);
    expect(layout(h)).toEqual(["A", "B", "C"]);
    expect(h.buf).toBe("C");
    expect(h.takeIndex).toBe(2);
  });

  it("使っていたテイクを消して戻し、切り替え直すと元の状態になる", () => {
    const h = three();
    swapTake(h, 1, KEYS);
    const dropped = dropTake(h, 1, KEYS)!;
    expect(h.buf).toBe("A");
    const at = insertTake(h, 1, dropped);
    swapTake(h, at, KEYS);
    expect(layout(h)).toEqual(["A", "B", "C"]);
    expect(h.buf).toBe("B");
    expect(h.takeIndex).toBe(1);
  });

  it("まとめて消したテイクは、番号の小さい順に戻すと元の並びになる", () => {
    const h = three();
    swapTake(h, 1, KEYS);
    const dropped = keepOnlyActive(h);
    for (const d of dropped) insertTake(h, d.index, d.take);
    expect(layout(h)).toEqual(["A", "B", "C"]);
    expect(h.buf).toBe("B");
    expect(h.takeIndex).toBe(1);
  });

  it("消したあとに足されたテイク（録音の着地）は、戻したテイクの後ろに残る", () => {
    const h = three();
    const dropped = keepOnlyActive(h);
    addTake(h, { buf: "D", offset: 4 }, KEYS);
    for (const d of dropped) insertTake(h, d.index, d.take);
    expect(layout(h)).toEqual(["A", "B", "C", "D"]);
    expect(h.buf).toBe("D");
  });

  it("末尾より先の番号は末尾に足す", () => {
    const h = host();
    expect(insertTake(h, 9, { buf: "Z", offset: 9 })).toBe(1);
    expect(layout(h)).toEqual(["A", "Z"]);
    expect(h.takeIndex).toBe(0);
  });
});
