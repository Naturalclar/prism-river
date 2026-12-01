import { describe, expect, it } from "vitest";
import {
  MAX_PASSES,
  TAKE_SLICE,
  chosenPass,
  emptyTake,
  growTake,
  passSpans,
  peakOfBytes,
  pushPass,
  takeAmpAt,
  takeSpan,
  type RecPass,
} from "./rectake";

describe("emptyTake", () => {
  it("録り始めた位置を持ち、長さは 0 から始まる", () => {
    const t = emptyTake(1.5);
    expect(t.at).toBe(1.5);
    expect(t.dur).toBe(0);
    expect(takeAmpAt(t, 0)).toBe(0);
    expect(t.lead).toBe(0);
  });

  it("再生の予約ぶん早く回り始めた録音は、その長さを lead に持つ（#147）", () => {
    const t = emptyTake(3, 0.06);
    expect(t.at).toBe(3);
    expect(t.lead).toBe(0.06);
  });
});

describe("takeSpan", () => {
  it("lead が無ければ、録り始めた位置にそのまま置く", () => {
    expect(takeSpan(emptyTake(1.5), 3, 0.05)).toEqual({ offset: 1.5, trimStart: 0 });
  });

  it("lead のぶんは頭のトリムで切り、位置は動かさない（#147）", () => {
    expect(takeSpan(emptyTake(0, 0.06), 3, 0.05)).toEqual({ offset: 0, trimStart: 0.06 });
    expect(takeSpan(emptyTake(3, 0.06), 3, 0.05)).toEqual({ offset: 3, trimStart: 0.06 });
  });

  it("lead より短い録音でも、最短の実効長は残す", () => {
    expect(takeSpan(emptyTake(0, 0.06), 0.08, 0.05).trimStart).toBeCloseTo(0.03);
    expect(takeSpan(emptyTake(0, 0.06), 0.02, 0.05).trimStart).toBe(0);
  });
});

describe("growTake", () => {
  it("経過ぶんだけ伸び、その区間に振幅が入る", () => {
    const t = emptyTake(0);
    growTake(t, 0.1, 0.5);
    expect(t.dur).toBeCloseTo(0.1);
    expect(takeAmpAt(t, 0.05)).toBeCloseTo(0.5);
    /* まだ録れていない先は 0（描かない）。 */
    expect(takeAmpAt(t, 0.2)).toBe(0);
  });

  it("フレームが飛んだ区間も同じ値で埋める（偽の無音を作らない）", () => {
    const t = emptyTake(0);
    growTake(t, TAKE_SLICE, 0.4);
    /* 200ms ぶん一気に飛ぶ＝10列ぶん抜ける。 */
    growTake(t, TAKE_SLICE + 0.2, 0.6);
    for (let sec = 0; sec < t.dur - TAKE_SLICE; sec += TAKE_SLICE) {
      expect(takeAmpAt(t, sec)).toBeGreaterThan(0);
    }
  });

  it("巻き戻りと停滞は無視する", () => {
    const t = emptyTake(0);
    growTake(t, 0.5, 0.3);
    growTake(t, 0.5, 0.9);
    growTake(t, 0.2, 0.9);
    expect(t.dur).toBeCloseTo(0.5);
    /* 進んでいないので書き換わらない。 */
    expect(takeAmpAt(t, 0.4)).toBeCloseTo(0.3);
  });

  it("初期の容量を超えても伸ばせる", () => {
    const t = emptyTake(0);
    /* 既定の確保は 4秒ぶん。 */
    growTake(t, 30, 0.7);
    expect(t.dur).toBe(30);
    expect(takeAmpAt(t, 29.9)).toBeCloseTo(0.7);
  });

  it("同じ列に複数フレームが来たら大きい方を残す", () => {
    const t = emptyTake(0);
    growTake(t, TAKE_SLICE / 3, 0.2);
    growTake(t, (TAKE_SLICE / 3) * 2, 0.8);
    expect(takeAmpAt(t, 0)).toBeCloseTo(0.8);
  });
});

describe("peakOfBytes", () => {
  it("無音（中央値のみ）は 0", () => {
    expect(peakOfBytes(new Uint8Array([128, 128, 128]))).toBe(0);
  });

  it("振れ幅の大きい方を採る（RMS ではなくピーク）", () => {
    /* 1サンプルだけ振れている列。RMS ならほぼ 0 に均されるが、ピークは残る。 */
    const buf = new Uint8Array(64).fill(128);
    buf[7] = 255;
    expect(peakOfBytes(buf)).toBeCloseTo(127 / 128);
  });

  it("下側の振れも同じに数える", () => {
    expect(peakOfBytes(new Uint8Array([128, 0]))).toBe(1);
  });
});

/* サイクル録音（#166）。区間 2〜4秒 を回しながら録った形で確かめる。
   0.06秒の予約のあと 2.5秒 から録り始め、4秒で折り返して2周目、3周目へ。 */
const twoAndABit = (): RecPass[] => [
  { at: 2.5, from: 0.06, to: 1.56 },
  { at: 2, from: 1.62, to: 3.62 },
  { at: 2, from: 3.68, to: null },
];

describe("passSpans", () => {
  it("1周だけなら takeSpan と同じ位置になる（サイクルでない録音は変わらない）", () => {
    const take = emptyTake(3, 0.06);
    const span = takeSpan(take, 5, 0.05);
    const [only] = passSpans([{ at: take.at, from: take.lead, to: null }], 5, 0.05);
    expect(only).toEqual({ offset: span.offset, from: span.trimStart, to: 5, complete: false });
  });

  it("1周ごとに分かれ、2周目以降は区間の頭に置かれる", () => {
    expect(passSpans(twoAndABit(), 5.5, 0.05)).toEqual([
      { offset: 2.5, from: 0.06, to: 1.56, complete: true },
      { offset: 2, from: 1.62, to: 3.62, complete: true },
      { offset: 2, from: 3.68, to: 5.5, complete: false },
    ]);
  });

  it("折り返しの隙間（再生が止まっていた間）は、どの周にも入らない", () => {
    const spans = passSpans(twoAndABit(), 5.5, 0.05);
    expect(spans[1].from - spans[0].to).toBeCloseTo(0.06);
    expect(spans[2].from - spans[1].to).toBeCloseTo(0.06);
  });

  it("止めたときに録りかけだった周は、1秒より短ければ捨てる", () => {
    const spans = passSpans(twoAndABit(), 4.2, 0.05);
    expect(spans).toHaveLength(2);
    expect(spans.every((s) => s.complete)).toBe(true);
  });

  it("録りかけの周しか無ければ、短くても残す（録ったものを空にしない）", () => {
    expect(passSpans([{ at: 0, from: 0.06, to: null }], 0.4, 0.05)).toHaveLength(1);
  });

  it("折り返した直後に止めて、次の周に音が残っていなければその周は出さない", () => {
    const passes: RecPass[] = [
      { at: 2, from: 0.06, to: 2.06 },
      { at: 2, from: 2.12, to: null },
    ];
    expect(passSpans(passes, 2.1, 0.05)).toEqual([{ offset: 2, from: 0.06, to: 2.06, complete: true }]);
  });

  it("バッファより先を指す範囲は、バッファの長さで切る", () => {
    const [span] = passSpans([{ at: 0, from: 0, to: 9 }], 3, 0.05);
    expect(span.to).toBe(3);
  });
});

describe("chosenPass", () => {
  it("最後まで録り切った周のうち、いちばん新しいものを使う", () => {
    const spans = passSpans(
      [
        { at: 2, from: 0, to: 2 },
        { at: 2, from: 2.06, to: 4.06 },
        { at: 2, from: 4.12, to: null },
      ],
      6,
      0.05,
    );
    expect(spans).toHaveLength(3);
    expect(chosenPass(spans)).toBe(1);
  });

  it("録り切った周が無ければ、最後の周を使う", () => {
    expect(chosenPass(passSpans([{ at: 0, from: 0, to: null }], 3, 0.05))).toBe(0);
  });
});

describe("pushPass", () => {
  it("前の周を閉じて、次の周を足す", () => {
    const passes: RecPass[] = [{ at: 2.5, from: 0.06, to: null }];
    pushPass(passes, 1.56, { at: 2, from: 1.62, to: null });
    expect(passes).toEqual([
      { at: 2.5, from: 0.06, to: 1.56 },
      { at: 2, from: 1.62, to: null },
    ]);
  });

  it("上限を超えたら古い周から捨てる", () => {
    const passes: RecPass[] = [{ at: 0, from: 0, to: null }];
    for (let i = 1; i <= MAX_PASSES + 3; i++) pushPass(passes, i, { at: 0, from: i + 0.06, to: null });
    expect(passes).toHaveLength(MAX_PASSES);
    expect(passes[0].from).toBeCloseTo(4.06);
    expect(passes[passes.length - 1].to).toBeNull();
  });
});
