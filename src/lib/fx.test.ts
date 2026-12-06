import { describe, expect, it } from "vitest";
import {
  cloneFxChain,
  dbToGain,
  defaultFxChain,
  EQ_BANDS,
  EQ_FREQ_RANGE,
  eqBandIsFlat,
  eqBands,
  eqFromLegacy,
  findFx,
  formatHz,
  FX_DEFAULTS,
  FX_RANGES,
  fxChainFromLegacy,
  fxIsFlat,
  LEGACY_EQ3,
  LOG_KNOB_STEPS,
  logKnobPos,
  logKnobValue,
  roundKnob,
  grReading,
  nextCompActive,
  GR_ACTIVE_OFF_DB,
  GR_ACTIVE_ON_DB,
  isLegacyFx,
  normalizeFxChain,
  readFxChain,
  type EqParams,
  type FxItem,
} from "./fx";

const legacy = {
  eq: { low: -6, mid: 2, high: 0 },
  comp: { on: true, threshold: -30, ratio: 8, attack: 0.01, release: 0.4 },
};

describe("defaultFxChain", () => {
  it("既定の並びは EQ → Comp。EQ は素通し、コンプは OFF", () => {
    const chain = defaultFxChain();
    expect(chain.map((x) => x.type)).toEqual(["eq", "comp"]);
    expect(chain.map((x) => x.on)).toEqual([true, false]);
    expect(fxIsFlat(chain[0])).toBe(true);
    expect(readFxChain(chain)).toEqual(chain);
  });

  it("呼ぶたびに別の実体を返す（トラック同士で共有しない）", () => {
    const a = defaultFxChain();
    const b = defaultFxChain();
    a[0].params = { ...FX_DEFAULTS.eq, lowGain: 3 };
    expect(b).toEqual(defaultFxChain());
  });
});

describe("fxChainFromLegacy", () => {
  it("{ eq, comp } を既定の並びの 2 要素にする。コンプの on は要素の on になる", () => {
    /* knee / makeup（#247）はその頃に無かったので、足す前と同じ音になる既定値（30 / 0）。 */
    expect(fxChainFromLegacy(legacy)).toEqual([
      { id: "eq", type: "eq", on: true, params: { ...FX_DEFAULTS.eq, lowGain: -6, mid1Gain: 2, highGain: 0 } },
      { id: "comp", type: "comp", on: true, params: { threshold: -30, ratio: 8, attack: 0.01, release: 0.4, knee: 30, makeup: 0 } },
    ]);
  });

  it("既定値の古い保存は、既定の配列と同じになる", () => {
    const old = { eq: { low: 0, mid: 0, high: 0 }, comp: { on: false, threshold: -24, ratio: 4, attack: 0.003, release: 0.25 } };
    expect(fxChainFromLegacy(old)).toEqual(defaultFxChain());
  });

  it("元のオブジェクトを共有しない", () => {
    const chain = fxChainFromLegacy(legacy);
    expect(chain[0].params).not.toBe(legacy.eq);
    expect(chain[1].params).not.toHaveProperty("on");
  });
});

describe("isLegacyFx", () => {
  it("古い形の欠け・型違いを弾く", () => {
    expect(isLegacyFx(legacy)).toBe(true);
    expect(isLegacyFx({ eq: { low: 0, mid: 0 }, comp: legacy.comp })).toBe(false);
    expect(isLegacyFx({ eq: legacy.eq, comp: { ...legacy.comp, on: "yes" } })).toBe(false);
    expect(isLegacyFx({ eq: legacy.eq })).toBe(false);
    expect(isLegacyFx(null)).toBe(false);
  });

});

describe("readFxChain", () => {
  const [eq, comp] = defaultFxChain();

  it("正しい配列はそのままの値で読める（並びも保つ）。空の配列も正当", () => {
    expect(readFxChain([])).toEqual([]);
    expect(readFxChain([comp, eq])).toEqual([comp, eq]);
  });

  it("配列でない・知らない種類・数でないパラメータ・空の id・重複した id は読まない", () => {
    expect(readFxChain({ 0: eq })).toBeNull();
    expect(readFxChain([{ ...eq, type: "delay" }])).toBeNull();
    /* プロトタイプにある名前を種類として通さない。 */
    expect(readFxChain([{ ...eq, type: "toString" }])).toBeNull();
    expect(readFxChain([{ ...eq, params: { ...eq.params, mid1Freq: "1000" } }])).toBeNull();
    expect(readFxChain([{ ...comp, params: { ...comp.params, release: Number.NaN } }])).toBeNull();
    expect(readFxChain([{ ...comp, params: { ...comp.params, ratio: null } }])).toBeNull();
    expect(readFxChain([{ ...eq, id: "" }])).toBeNull();
    expect(readFxChain([{ ...eq, on: 1 }])).toBeNull();
    expect(readFxChain([{ ...eq, params: undefined }])).toBeNull();
    expect(readFxChain([eq, { ...comp, id: eq.id }])).toBeNull();
  });

  /* 既にある種類にパラメータを足した版（例: コンプに knee）が、足す前の保存を
     読めること。全キーを要求すると、足しただけで前の保存がプロジェクトごと読めなくなる。 */
  it("欠けたパラメータは既定値で補って読む", () => {
    const partial = [
      { id: "c", type: "comp", on: true, params: { threshold: -40, ratio: 8 } },
      { id: "e", type: "eq", on: true, params: { hpOn: 1, hpFreq: 120 } },
    ];
    expect(readFxChain(partial)).toEqual([
      { id: "c", type: "comp", on: true, params: { threshold: -40, ratio: 8, attack: 0.003, release: 0.25, knee: 30, makeup: 0 } },
      { id: "e", type: "eq", on: true, params: { ...FX_DEFAULTS.eq, hpOn: 1, hpFreq: 120 } },
    ]);
  });

  it("知らないパラメータは落とす（別の種類のパラメータが紛れていても、その種類の形に揃う）", () => {
    const read = readFxChain([{ ...eq, params: { ...eq.params, lowGain: -3, q: 2, ...comp.params } }]);
    expect(read).toEqual([{ ...eq, params: { ...FX_DEFAULTS.eq, lowGain: -3 } }]);
  });

  it("読んだ結果は元のオブジェクトを共有しない", () => {
    const read = readFxChain([eq]);
    expect(read?.[0]).not.toBe(eq);
    expect(read?.[0].params).not.toBe(eq.params);
  });
});

describe("normalizeFxChain", () => {
  it("範囲外の値を今の実装の範囲に丸める。並び・id・on は変えない", () => {
    const wild: FxItem[] = [
      { id: "c", type: "comp", on: true, params: { threshold: -90, ratio: 99, attack: 0, release: 5, knee: 50, makeup: -6 } },
      { id: "e", type: "eq", on: false, params: { ...FX_DEFAULTS.eq, lowGain: -40, mid1Gain: 3, highGain: 40, hpFreq: 5, lpFreq: 96000, mid1Q: 0, mid2Q: 50, hpOn: 7 } },
    ];
    expect(normalizeFxChain(wild)).toEqual([
      { id: "c", type: "comp", on: true, params: { threshold: -60, ratio: 20, attack: 0.001, release: 1, knee: 40, makeup: 0 } },
      { id: "e", type: "eq", on: false, params: { ...FX_DEFAULTS.eq, lowGain: -12, mid1Gain: 3, highGain: 12, hpFreq: 20, lpFreq: 20000, mid1Q: 0.1, mid2Q: 10, hpOn: 1 } },
    ]);
  });

  it("写しを返す（保存から読んだオブジェクトを Engine の状態と共有しない）", () => {
    const src = defaultFxChain();
    const out = normalizeFxChain(src);
    expect(out).toEqual(src);
    expect(out[0]).not.toBe(src[0]);
    expect(out[0].params).not.toBe(src[0].params);
  });

  it("知らないキーは落とす", () => {
    const [eq] = defaultFxChain();
    const extra = { ...eq, params: { ...eq.params, q: 2 } } as unknown as FxItem;
    expect(normalizeFxChain([extra])[0].params).toEqual(FX_DEFAULTS.eq);
  });
});

describe("fxIsFlat / findFx / cloneFxChain", () => {
  it("EQ は全バンドが OFF か 0dB のときだけ素通し。コンプは値によらず素通しではない", () => {
    const [eq, comp] = defaultFxChain();
    const withP = (over: Partial<EqParams>) => ({ ...eq, params: { ...FX_DEFAULTS.eq, ...over } }) as FxItem;
    expect(fxIsFlat(eq)).toBe(true);
    expect(fxIsFlat(withP({ mid1Gain: 0.5 }))).toBe(false);
    /* ゲインがあっても OFF のバンドは素通し。 */
    expect(fxIsFlat(withP({ mid1Gain: 6, mid1On: 0 }))).toBe(true);
    /* ハイパス / ローパスはゲインを持たないので、ON なら素通しではない。 */
    expect(fxIsFlat(withP({ hpOn: 1 }))).toBe(false);
    expect(fxIsFlat(withP({ lpOn: 1 }))).toBe(false);
    expect(fxIsFlat(comp)).toBe(false);
  });

  it("findFx は並びによらず、その種類の最初の 1 つを返す", () => {
    const [eq, comp] = defaultFxChain();
    expect(findFx([comp, eq], "eq")).toBe(eq);
    expect(findFx([comp], "eq")).toBeUndefined();
  });

  it("cloneFxChain は深い写し", () => {
    const src = fxChainFromLegacy(legacy);
    const copy = cloneFxChain(src);
    expect(copy).toEqual(src);
    copy[0].params = { ...FX_DEFAULTS.eq, lowGain: 9 };
    (copy[1].params as { ratio: number }).ratio = 1;
    expect(src).toEqual(fxChainFromLegacy(legacy));
  });
});

/* #247: コンプに knee / makeup を足した。足す前（#260 の配列の形）の保存は、その 2 つが
   無いだけで、読めば既定値で補われ、足す前と同じ音になる（knee 30 はノードの既定値、
   makeup 0dB は倍率 1）。範囲の外は丸める。 */
describe("コンプの knee / makeup（#247）", () => {
  const before = { id: "comp", type: "comp", on: true, params: { threshold: -30, ratio: 8, attack: 0.01, release: 0.4 } };

  it("knee / makeup の無い保存は、30 / 0 で補って読める（ほかの値はそのまま）", () => {
    expect(readFxChain([before])).toEqual([{ ...before, params: { ...before.params, knee: 30, makeup: 0 } }]);
  });

  it("補った値は、足す前と同じ音になる値（knee はノードの既定 30dB・makeup は倍率 1）", () => {
    const [read] = readFxChain([before])!;
    if (read.type !== "comp") throw new Error("comp で読めていない");
    /* DynamicsCompressorNode.knee の既定値は 30（Web Audio の仕様）。足す前はこの値で鳴っていた。 */
    expect(read.params.knee).toBe(30);
    expect(dbToGain(read.params.makeup)).toBe(1);
    expect(FX_DEFAULTS.comp).toMatchObject({ knee: 30, makeup: 0 });
  });

  it("片方だけある保存も、ある方は残して無い方を補う", () => {
    const half = { ...before, params: { ...before.params, makeup: 6 } };
    expect(readFxChain([half])).toEqual([{ ...before, params: { ...before.params, knee: 30, makeup: 6 } }]);
  });

  it("数でない knee / makeup は壊れた保存として読まない", () => {
    expect(readFxChain([{ ...before, params: { ...before.params, makeup: "6" } }])).toBeNull();
    expect(readFxChain([{ ...before, params: { ...before.params, knee: null } }])).toBeNull();
  });

  it("makeup は 0〜+24dB、knee は 0〜40dB に丸める", () => {
    const [read] = normalizeFxChain(readFxChain([{ ...before, params: { ...before.params, knee: -5, makeup: 30 } }])!);
    expect(read.params).toMatchObject({ knee: 0, makeup: 24 });
  });
});

describe("dbToGain", () => {
  it("0dB は 1、+6dB は約 2 倍、+24dB は約 15.85 倍", () => {
    expect(dbToGain(0)).toBe(1);
    expect(dbToGain(6)).toBeCloseTo(1.995, 3);
    expect(dbToGain(24)).toBeCloseTo(15.85, 2);
  });
});

describe("grReading", () => {
  it("掛かっていなければ 0。-0 を出さない", () => {
    expect(grReading(0)).toEqual({ db: -0, fill: 0, label: "0.0 dB" });
    expect(grReading(-0.04).label).toBe("0.0 dB");
  });

  it("dB を 0.1 刻みで出し、メーターは -20dB で振り切る", () => {
    expect(grReading(-4.24)).toMatchObject({ label: "-4.2 dB", fill: 4.24 / 20 });
    expect(grReading(-35)).toMatchObject({ label: "-35.0 dB", fill: 1 });
  });

  it("符号が正で返る実装でも、壊れた値でも 0 以下として読む", () => {
    expect(grReading(3).db).toBe(-3);
    expect(grReading(Number.NaN)).toMatchObject({ db: 0, label: "0.0 dB" });
  });

});

/* PR #287 のレビュー指摘 2。点けると消すのしきい値が同じだと、GR が -0.5dB 前後を
   行き来するあいだヘッダの枠がフレームごとに点滅する。 */
describe("nextCompActive（ヘッダの印のヒステリシス）", () => {
  it("消えているときは -0.5dB より深くなって初めて点く", () => {
    expect(GR_ACTIVE_ON_DB).toBe(-0.5);
    expect(nextCompActive(false, -0.4)).toBe(false);
    expect(nextCompActive(false, -0.5)).toBe(true);
    expect(nextCompActive(false, -6)).toBe(true);
  });

  it("点いているときは -0.2dB より浅くなるまで消えない", () => {
    expect(GR_ACTIVE_OFF_DB).toBe(-0.2);
    expect(nextCompActive(true, -0.3)).toBe(true);
    expect(nextCompActive(true, -0.2)).toBe(true);
    expect(nextCompActive(true, -0.1)).toBe(false);
    expect(nextCompActive(true, 0)).toBe(false);
  });

  it("-0.5dB 前後を行き来しても、点いたら消えず、消えたら点かない", () => {
    const wobble = [-0.45, -0.55, -0.45, -0.55, -0.35, -0.6, -0.3];
    let on = false;
    const seen = wobble.map((db) => (on = nextCompActive(on, db)));
    /* 最初に -0.55 で点いた後は、-0.3〜-0.45 に戻っても点いたまま。 */
    expect(seen).toEqual([false, true, true, true, true, true, true]);
    let off = true;
    const fading = [-0.15, -0.3, -0.15, -0.4].map((db) => (off = nextCompActive(off, db)));
    /* 一度消えたら、-0.5dB より深くならない限り点き直さない。 */
    expect(fading).toEqual([false, false, false, false]);
  });
});

/* #246: EQ を 6 バンド（ハイパス → 低棚 → ピーキング × 2 → 高棚 → ローパス）にした。 */
describe("EQ のバンド（#246）", () => {
  it("既定は #246 より前の 3 バンドと同じ周波数・Q で、ハイパス / ローパスは OFF（素通し）", () => {
    expect(FX_DEFAULTS.eq).toMatchObject({ lowFreq: 200, mid1Freq: 1000, mid1Q: 1, highFreq: 4000, hpOn: 0, lpOn: 0 });
    expect(eqBands(FX_DEFAULTS.eq).every(eqBandIsFlat)).toBe(true);
  });

  it("eqBands は信号の通る順にバンドを開く。ゲインはハイパス / ローパスで 0、Q はピーキングだけ", () => {
    const bands = eqBands({ ...FX_DEFAULTS.eq, hpOn: 1, hpFreq: 90, mid2Gain: 4, mid2Q: 2.5, lowGain: -3 });
    expect(bands.map((b) => b.filter)).toEqual(["highpass", "lowshelf", "peaking", "peaking", "highshelf", "lowpass"]);
    expect(bands.map((b) => b.id)).toEqual(EQ_BANDS.map((b) => b.id));
    expect(bands[0]).toEqual({ id: "hp", filter: "highpass", on: true, freq: 90, gain: 0, q: null });
    expect(bands[1]).toEqual({ id: "low", filter: "lowshelf", on: true, freq: 200, gain: -3, q: null });
    expect(bands[3]).toEqual({ id: "mid2", filter: "peaking", on: true, freq: 3000, gain: 4, q: 2.5 });
    expect(bands[5].on).toBe(false);
  });

  it("…On は 0.5 以上を ON とみなす（手で書いた保存の中途半端な値でも決まる）", () => {
    expect(eqBands({ ...FX_DEFAULTS.eq, hpOn: 0.5 })[0].on).toBe(true);
    expect(eqBands({ ...FX_DEFAULTS.eq, hpOn: 0.49 })[0].on).toBe(false);
  });

  it("どのパラメータにも範囲がある（保存を読むときに丸められる）", () => {
    expect(new Set(Object.keys(FX_RANGES.eq))).toEqual(new Set(Object.keys(FX_DEFAULTS.eq)));
    for (const b of EQ_BANDS) {
      expect(FX_RANGES.eq).toHaveProperty(`${b.id}On`);
      expect(FX_RANGES.eq).toHaveProperty(`${b.id}Freq`);
      expect(Object.hasOwn(FX_RANGES.eq, `${b.id}Gain`)).toBe(b.gain);
      expect(Object.hasOwn(FX_RANGES.eq, `${b.id}Q`)).toBe(b.q);
    }
  });
});

/* 古い保存の EQ（3 バンド固定）を、同じ特性の新しい EQ として読む。読み替えの先は
   低棚 200Hz / ピーキング 1kHz・Q 1.0 / 高棚 4kHz で、ゲインはそのまま。 */
describe("古い 3 バンド EQ の読み替え（#246）", () => {
  it("eqFromLegacy: 固定周波数のバンドにゲインを載せ、ほかのバンドは素通し", () => {
    const p = eqFromLegacy({ low: -6, mid: 2, high: 4.5 });
    const bands = eqBands(p);
    const live = bands.filter((b) => !eqBandIsFlat(b));
    expect(live).toEqual([
      { id: "low", filter: "lowshelf", on: true, freq: 200, gain: -6, q: null },
      { id: "mid1", filter: "peaking", on: true, freq: 1000, gain: 2, q: 1 },
      { id: "high", filter: "highshelf", on: true, freq: 4000, gain: 4.5, q: null },
    ]);
    expect(LEGACY_EQ3).toEqual({ lowFreq: 200, mid1Freq: 1000, mid1Q: 1, highFreq: 4000 });
  });

  it("配列の中の type: \"eq3\" は、id と on を保って eq として読む", () => {
    const old = [
      { id: "eq3", type: "eq3", on: true, params: { low: -6, mid: 2, high: 0 } },
      { id: "comp", type: "comp", on: false, params: { ...FX_DEFAULTS.comp } },
    ];
    expect(readFxChain(old)).toEqual([
      { id: "eq3", type: "eq", on: true, params: eqFromLegacy({ low: -6, mid: 2, high: 0 }) },
      { id: "comp", type: "comp", on: false, params: { ...FX_DEFAULTS.comp } },
    ]);
  });

  it("eq3 の欠けたゲインは 0、数でないゲインは壊れた保存", () => {
    expect(readFxChain([{ id: "e", type: "eq3", on: true, params: {} }])).toEqual([
      { id: "e", type: "eq", on: true, params: eqFromLegacy({ low: 0, mid: 0, high: 0 }) },
    ]);
    expect(readFxChain([{ id: "e", type: "eq3", on: true, params: { low: "3" } }])).toBeNull();
  });

  it("配列になる前の { eq, comp } も同じ読み替えになる", () => {
    expect(fxChainFromLegacy(legacy)[0]).toEqual({ id: "eq", type: "eq", on: true, params: eqFromLegacy(legacy.eq) });
  });

  it("新しい形は往復しても変わらない（読む → 丸める → 読む）", () => {
    const chain: FxItem[] = [
      { id: "eq", type: "eq", on: true, params: { ...FX_DEFAULTS.eq, hpOn: 1, hpFreq: 150, mid2Freq: 2990, mid2Gain: 12, mid2Q: 3.2, lpOn: 1, lpFreq: 9000 } },
    ];
    const json = JSON.parse(JSON.stringify(chain)) as unknown;
    const read = readFxChain(json);
    expect(read).toEqual(chain);
    expect(normalizeFxChain(read!)).toEqual(chain);
    expect(readFxChain(JSON.parse(JSON.stringify(normalizeFxChain(read!))))).toEqual(chain);
  });
});

describe("対数のつまみ（#246）", () => {
  it("両端は範囲の両端、真ん中は相乗平均（20Hz〜20kHz なら約 632Hz）", () => {
    expect(logKnobPos(20, EQ_FREQ_RANGE)).toBe(0);
    expect(logKnobPos(20000, EQ_FREQ_RANGE)).toBe(LOG_KNOB_STEPS);
    expect(logKnobValue(0, EQ_FREQ_RANGE)).toBeCloseTo(20, 6);
    expect(logKnobValue(LOG_KNOB_STEPS, EQ_FREQ_RANGE)).toBeCloseTo(20000, 6);
    expect(logKnobValue(LOG_KNOB_STEPS / 2, EQ_FREQ_RANGE)).toBeCloseTo(Math.sqrt(20 * 20000), 6);
    /* 100Hz / 1kHz / 10kHz が等間隔に並ぶ。 */
    const d1 = logKnobPos(1000, EQ_FREQ_RANGE) - logKnobPos(100, EQ_FREQ_RANGE);
    const d2 = logKnobPos(10000, EQ_FREQ_RANGE) - logKnobPos(1000, EQ_FREQ_RANGE);
    expect(Math.abs(d1 - d2)).toBeLessThanOrEqual(1);
  });

  it("範囲の外は端に寄せる", () => {
    expect(logKnobPos(5, EQ_FREQ_RANGE)).toBe(0);
    expect(logKnobPos(50000, EQ_FREQ_RANGE)).toBe(LOG_KNOB_STEPS);
    expect(logKnobValue(-3, EQ_FREQ_RANGE)).toBeCloseTo(20, 6);
  });

  /* 戻らないと、矢印キーで 1 目盛り動かしても値が元に丸められて進めなくなる。 */
  it("つまみ → 丸めた Hz → つまみ で同じ位置に戻る（全目盛り）", () => {
    const q = FX_RANGES.eq.mid1Q;
    for (let pos = 0; pos <= LOG_KNOB_STEPS; pos++) {
      expect(logKnobPos(roundKnob(logKnobValue(pos, EQ_FREQ_RANGE)), EQ_FREQ_RANGE)).toBe(pos);
      expect(logKnobPos(roundKnob(logKnobValue(pos, q)), q)).toBe(pos);
    }
  });

  it("周波数の表示", () => {
    expect(formatHz(80)).toBe("80 Hz");
    expect(formatHz(999.6)).toBe("1000 Hz");
    expect(formatHz(2990)).toBe("2.99 kHz");
    expect(formatHz(12000)).toBe("12.0 kHz");
    expect(roundKnob(2994.44)).toBe(2994);
    expect(roundKnob(87.4321)).toBe(87.43);
    expect(roundKnob(0.123456)).toBe(0.1235);
  });
});
