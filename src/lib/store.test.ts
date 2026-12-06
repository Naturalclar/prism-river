import { afterEach, describe, expect, it, vi } from "vitest";
import { eqFromLegacy, fxChainFromLegacy, FX_DEFAULTS } from "./fx";
import { normalizeTimeSig } from "./grid";
import { DEFAULT_METRONOME_VOL } from "./metronome";
import {
  BUS_NAME_MAX,
  blobSrcNames,
  decodeMeta,
  defaultBusNames,
  defaultFxMeta,
  encodeMeta,
  limitBusName,
  metronomeOn,
  metronomeVol,
  normalizeBusName,
  PROJECT_VERSION,
  readPatternClock,
  sameBlobs,
  setMetronomeOn,
  setMetronomeVol,
  takeBlobRanges,
  unreadableMetaReason,
  type ProjectMeta,
  type TakeMeta,
  type TrackMeta,
} from "./store";

/* 配列になる前（#260 より前）の fx の形。古い保存を読む試験に使う。 */
const legacyFx = {
  eq: { low: -6, mid: 2, high: 0 },
  comp: { on: true, threshold: -30, ratio: 8, attack: 0.01, release: 0.4 },
};

const track: TrackMeta = {
  name: "a",
  srcName: "a.wav",
  vol: 0.85,
  panv: -0.2,
  mute: false,
  solo: true,
  offset: 1.5,
  trimStart: 0.25,
  trimEnd: 2,
  fadeIn: 0.1,
  fadeOut: 0,
  fx: {
    chain: [
      { id: "eq", type: "eq", on: true, params: { ...FX_DEFAULTS.eq, hpOn: 1, hpFreq: 110, lowGain: -6, mid1Gain: 2, mid2Freq: 2990, mid2Q: 3 } },
      { id: "comp", type: "comp", on: true, params: { threshold: -30, ratio: 8, attack: 0.01, release: 0.4, knee: 30, makeup: 0 } },
    ],
  },
  color: "#6E8FD4",
};

const meta: ProjectMeta = {
  version: PROJECT_VERSION,
  savedAt: 1756200000000,
  masterVol: 0.9,
  pxPerSec: 70,
  bpm: 96,
  tracks: [track],
};

describe("decodeMeta", () => {
  it("encodeMeta との往復で同じ値に戻る", () => {
    expect(decodeMeta(encodeMeta(meta))).toEqual(meta);
  });

  it("保存が無い（null）なら null", () => {
    expect(decodeMeta(null)).toBeNull();
  });

  it("JSON として壊れていたら null（例外を投げない）", () => {
    expect(decodeMeta("{oops")).toBeNull();
    expect(decodeMeta('"string"')).toBeNull();
  });

  it("版が新しければ null（将来の形式を今のコードで誤読しない）", () => {
    expect(decodeMeta(encodeMeta({ ...meta, version: PROJECT_VERSION + 1 }))).toBeNull();
  });

  /* v1（fx 無し）の保存データは fx を既定値で補って読む（後方互換）。 */
  it("v1 のデータは fx を既定値で補って読める", () => {
    const { fx: _fx, ...v1track } = track;
    const json = JSON.stringify({ ...meta, version: 1, tracks: [v1track] });
    const decoded = decodeMeta(json);
    expect(decoded?.version).toBe(PROJECT_VERSION);
    expect(decoded?.tracks[0].fx).toEqual(defaultFxMeta());
    expect(decoded?.tracks[0].vol).toBe(track.vol);
  });

  it("v2 で fx が壊れていたら null", () => {
    const broken = { ...track, fx: { eq: { low: 0, mid: 0 }, comp: legacyFx.comp } };
    expect(decodeMeta(JSON.stringify({ ...meta, tracks: [broken] }))).toBeNull();
    const badComp = { ...track, fx: { eq: legacyFx.eq, comp: { ...legacyFx.comp, on: "yes" } } };
    expect(decodeMeta(JSON.stringify({ ...meta, tracks: [badComp] }))).toBeNull();
  });

  /* #260: fx は配列（chain）で持つ。配列になる前の { eq, comp } も読み続ける。 */
  it("配列になる前の { eq, comp } は、既定の並び（EQ → Comp）の 2 要素として読める", () => {
    for (const version of [2, PROJECT_VERSION]) {
      const old = { ...track, fx: legacyFx };
      const decoded = decodeMeta(JSON.stringify({ ...meta, version, tracks: [old] }));
      expect(decoded?.tracks[0].fx).toEqual({ chain: fxChainFromLegacy(legacyFx) });
    }
  });

  it("古い形の room は配列に入らず、fx.room のまま残る", () => {
    const old = { ...track, fx: { ...legacyFx, room: 0.35 } };
    const decoded = decodeMeta(JSON.stringify({ ...meta, tracks: [old] }));
    expect(decoded?.tracks[0].fx).toEqual({ room: 0.35, chain: fxChainFromLegacy(legacyFx) });
  });

  it("古い形を読んで書くと新しい形になり、もう一度読んでも同じ値（往復）", () => {
    const old = { ...track, fx: { ...legacyFx, room: 0.2 } };
    const once = decodeMeta(JSON.stringify({ ...meta, tracks: [old] }));
    if (!once) throw new Error("decode failed");
    const written = JSON.parse(encodeMeta(once)) as { tracks: { fx: Record<string, unknown> }[] };
    expect(new Set(Object.keys(written.tracks[0].fx))).toEqual(new Set(["chain", "room"]));
    expect(decodeMeta(encodeMeta(once))).toEqual(once);
  });

  it("配列の並びと ON / OFF は往復で保たれる", () => {
    const [eq, comp] = track.fx.chain;
    const swapped = { ...track, fx: { room: 0.5, chain: [{ ...comp, on: false }, eq] } };
    const m = { ...meta, tracks: [swapped] };
    expect(decodeMeta(encodeMeta(m))).toEqual(m);
  });

  /* パラメータを足した版が、足す前の保存をプロジェクトごと読めなくならないこと。 */
  it("パラメータが欠けた要素は、既定値で補って読める（知らないパラメータは落ちる）", () => {
    const chain = [
      { id: "eq", type: "eq", on: true, params: { lowGain: -6 } },
      /* lookahead はどの版にも無いパラメータ（ここでは「知らないパラメータ」の代表）。 */
      { id: "comp", type: "comp", on: true, params: { threshold: -30, lookahead: 12 } },
    ];
    const decoded = decodeMeta(JSON.stringify({ ...meta, tracks: [{ ...track, fx: { room: 0.1, chain } }] }));
    expect(decoded?.tracks[0].fx).toEqual({
      room: 0.1,
      chain: [
        { id: "eq", type: "eq", on: true, params: { ...FX_DEFAULTS.eq, lowGain: -6 } },
        { id: "comp", type: "comp", on: true, params: { threshold: -30, ratio: 4, attack: 0.003, release: 0.25, knee: 30, makeup: 0 } },
      ],
    });
  });

  it("配列の要素が壊れていたら null（知らない種類・数でないパラメータ・id の重複）", () => {
    const [eq, comp] = track.fx.chain;
    const bad = (chain: unknown) => decodeMeta(JSON.stringify({ ...meta, tracks: [{ ...track, fx: { chain } }] }));
    expect(bad([{ ...eq, type: "phaser" }])).toBeNull();
    expect(bad([{ ...eq, params: { ...eq.params, mid2Q: "3" } }])).toBeNull();
    expect(bad([eq, { ...comp, id: eq.id }])).toBeNull();
    expect(bad([{ ...comp, on: "yes" }])).toBeNull();
    expect(bad({})).toBeNull();
    expect(decodeMeta(JSON.stringify({ ...meta, tracks: [{ ...track, fx: { room: "wet", chain: [eq] } }] }))).toBeNull();
    /* 空の配列（エフェクト無し）は正当な値。 */
    expect(bad([])?.tracks[0].fx).toEqual({ chain: [] });
  });

  it("トラックの必須フィールドが欠けていたら null", () => {
    const { vol: _vol, ...broken } = track;
    const json = JSON.stringify({ ...meta, tracks: [broken] });
    expect(decodeMeta(json)).toBeNull();
  });

  it("数値フィールドに数でない値が入っていたら null", () => {
    const json = JSON.stringify({ ...meta, tracks: [{ ...track, offset: "1.5" }] });
    expect(decodeMeta(json)).toBeNull();
    expect(decodeMeta(JSON.stringify({ ...meta, masterVol: null }))).toBeNull();
  });

  it("tracks が配列でなければ null", () => {
    expect(decodeMeta(JSON.stringify({ ...meta, tracks: {} }))).toBeNull();
  });

  /* バス（#13）はバージョンを上げずに足したので、無くても有っても読める。 */
  it("bus と busVol が無い保存（バス導入前）も読める", () => {
    expect(decodeMeta(encodeMeta(meta))).toEqual(meta);
  });

  it("bus と busVol 付きの保存が往復で同じ値に戻る", () => {
    const withBus: ProjectMeta = {
      ...meta,
      busVol: { strings: 1, winds: 0.5, keys: 1.2 },
      tracks: [{ ...track, bus: "strings" }, { ...track, bus: null }],
    };
    expect(decodeMeta(encodeMeta(withBus))).toEqual(withBus);
  });

  it("bus が3系統以外の値なら null", () => {
    const json = JSON.stringify({ ...meta, tracks: [{ ...track, bus: "drums" }] });
    expect(decodeMeta(json)).toBeNull();
  });

  it("busVol に数でない値・欠けたバスがあれば null", () => {
    expect(
      decodeMeta(JSON.stringify({ ...meta, busVol: { strings: 1, winds: "0.5", keys: 1 } })),
    ).toBeNull();
    expect(decodeMeta(JSON.stringify({ ...meta, busVol: { strings: 1 } }))).toBeNull();
  });

  /* プロジェクトのテンポ（#210）もバージョンを上げずに足したフィールド。 */
  it("bpm の無い保存（テンポ導入前）は 120 で読める", () => {
    const { bpm: _bpm, ...old } = meta;
    expect(decodeMeta(JSON.stringify(old))).toEqual({ ...old, bpm: 120 });
  });

  it("範囲外の bpm は 40〜240 に丸めて読む", () => {
    expect(decodeMeta(JSON.stringify({ ...meta, bpm: 5 }))?.bpm).toBe(40);
    expect(decodeMeta(JSON.stringify({ ...meta, bpm: 990 }))?.bpm).toBe(240);
    /* 小数は持てる。 */
    expect(decodeMeta(JSON.stringify({ ...meta, bpm: 92.5 }))?.bpm).toBe(92.5);
  });

  /* テンポトラック（#216）もバージョンを上げずに足したフィールド。 */
  describe("tempoMap（#216）", () => {
    const MEDLEY = [
      { beat: 0, bpm: 120 },
      { beat: 16, bpm: 60 },
    ];

    it("点が 2 つ以上の並びは往復する。bpm は先頭の点にそろう", () => {
      const read = decodeMeta(encodeMeta({ ...meta, bpm: 120, tempoMap: MEDLEY }));
      expect(read?.tempoMap).toEqual(MEDLEY);
      expect(read?.bpm).toBe(120);
      expect(decodeMeta(JSON.stringify({ ...meta, bpm: 99, tempoMap: MEDLEY }))?.bpm).toBe(120);
    });

    it("無い保存（点が 1 つ・導入前）は今までと同じ形で読める", () => {
      const read = decodeMeta(JSON.stringify(meta));
      expect(read && "tempoMap" in read).toBe(false);
      expect(read?.bpm).toBe(96);
    });

    it("崩れた並びは直して読み、直せなければ bpm だけのテンポで読む（プロジェクトごと捨てない）", () => {
      /* 並びが乱れている・数でない点・範囲外の BPM。 */
      const messy = [{ beat: 16, bpm: 999 }, { beat: "x", bpm: 1 }, { beat: 0, bpm: 120 }];
      expect(decodeMeta(JSON.stringify({ ...meta, tempoMap: messy }))?.tempoMap).toEqual([
        { beat: 0, bpm: 120 },
        { beat: 16, bpm: 240 },
      ]);
      for (const bad of [[], "x", 5, [{ beat: Number.NaN, bpm: 1 }], { beat: 0, bpm: 120 }]) {
        const read = decodeMeta(JSON.stringify({ ...meta, tempoMap: bad }));
        expect(read).not.toBeNull();
        expect(read && "tempoMap" in read).toBe(false);
        expect(read?.bpm).toBe(96);
      }
      /* 0 拍の点が無ければ bpm で足す。 */
      expect(decodeMeta(JSON.stringify({ ...meta, tempoMap: [{ beat: 8, bpm: 70 }] }))?.tempoMap).toEqual([
        { beat: 0, bpm: 96 },
        { beat: 8, bpm: 70 },
      ]);
      /* 点が 1 つに落ちた並びは書かない形にそろえ、その点のテンポを bpm にする。 */
      const one = decodeMeta(JSON.stringify({ ...meta, tempoMap: [{ beat: 0, bpm: 140 }] }));
      expect(one && "tempoMap" in one).toBe(false);
      expect(one?.bpm).toBe(140);
    });
  });

  /* 小節 / 時間の表示（#211）もバージョンを上げずに足したフィールド。 */
  it("timeDisplay は往復し、無い保存（小節表示の導入前）は無いまま読める", () => {
    expect(decodeMeta(encodeMeta({ ...meta, timeDisplay: "bars" }))?.timeDisplay).toBe("bars");
    expect(decodeMeta(encodeMeta({ ...meta, timeDisplay: "time" }))?.timeDisplay).toBe("time");
    const read = decodeMeta(JSON.stringify(meta));
    expect(read).not.toBeNull();
    expect(read && "timeDisplay" in read).toBe(false);
  });

  it("timeDisplay に知らない値が入っていても読める（捨てて既定の時間表示になる）", () => {
    for (const bad of ["beats", null, 1, {}]) {
      const read = decodeMeta(JSON.stringify({ ...meta, timeDisplay: bad }));
      expect(read, String(bad)).toEqual(meta);
    }
  });

  /* 拍子（#219）もバージョンを上げずに足したフィールド。 */
  it("timeSig は往復し、無い保存（拍子を選べる前）は無いまま読める（＝ 4/4）", () => {
    for (const timeSig of [{ num: 3, den: 4 }, { num: 6, den: 8 }, { num: 7, den: 8 }, { num: 16, den: 16 }, { num: 1, den: 2 }]) {
      expect(decodeMeta(encodeMeta({ ...meta, timeSig }))?.timeSig).toEqual(timeSig);
    }
    const read = decodeMeta(JSON.stringify(meta));
    expect(read).toEqual(meta);
    expect(read && "timeSig" in read).toBe(false);
    /* 読む側（Engine）は無いものを 4/4 にする。 */
    expect(normalizeTimeSig(read?.timeSig)).toEqual({ num: 4, den: 4 });
  });

  it("timeSig に選べない値が入っていても読める（捨てて 4/4 になる）。ほかの項目は変わらない", () => {
    const bads = [{ num: 0, den: 4 }, { num: 17, den: 4 }, { num: 4, den: 3 }, { num: 2.5, den: 4 }, { num: "3", den: 4 }, "3/4", null, 34, [3, 4], {}];
    for (const bad of bads) {
      const read = decodeMeta(JSON.stringify({ ...meta, timeSig: bad }));
      expect(read, JSON.stringify(bad)).toEqual(meta);
    }
  });

  it("timeSig の余分な項目は落として読む", () => {
    const read = decodeMeta(JSON.stringify({ ...meta, timeSig: { num: 5, den: 4, swing: true } }));
    expect(read?.timeSig).toEqual({ num: 5, den: 4 });
  });

  it("bpm に数でない値が入っていたら null", () => {
    expect(decodeMeta(JSON.stringify({ ...meta, bpm: "96" }))).toBeNull();
    expect(decodeMeta(JSON.stringify({ ...meta, bpm: null }))).toBeNull();
  });

  /* バス名（#209）もバージョンを上げずに足したフィールド。 */
  it("busNames 付きの保存が往復で同じ値に戻り、無い保存は busNames 無しで読める", () => {
    const named: ProjectMeta = { ...meta, busNames: { strings: "ドラム", winds: "バス 2", keys: "上物" } };
    expect(decodeMeta(encodeMeta(named))).toEqual(named);
    expect(decodeMeta(encodeMeta(meta))?.busNames).toBeUndefined();
  });

  it("busNames に文字列でない値・欠けたバスがあれば null", () => {
    expect(decodeMeta(JSON.stringify({ ...meta, busNames: { strings: "a", winds: 2, keys: "c" } }))).toBeNull();
    expect(decodeMeta(JSON.stringify({ ...meta, busNames: { strings: "a" } }))).toBeNull();
    expect(decodeMeta(JSON.stringify({ ...meta, busNames: "ドラム" }))).toBeNull();
    expect(decodeMeta(JSON.stringify({ ...meta, busNames: null }))).toBeNull();
  });

  it("手で書き換えた busNames は画面から付けたときと同じ形に整えて読む", () => {
    const json = JSON.stringify({
      ...meta,
      busNames: { strings: "  ドラム  ", winds: "", keys: "あ".repeat(20), extra: "x" },
    });
    expect(decodeMeta(json)?.busNames).toEqual({
      strings: "ドラム",
      winds: "バス 2",
      keys: "あ".repeat(BUS_NAME_MAX),
    });
  });

  /* ループ区間（#88）もバージョンを上げずに足したフィールド。 */
  it("loop 付きの保存が往復で同じ値に戻る", () => {
    const withLoop: ProjectMeta = { ...meta, loop: { start: 1, end: 3 } };
    expect(decodeMeta(encodeMeta(withLoop))).toEqual(withLoop);
  });

  it("loop が無い保存・null の保存はどちらも区間なしとして読める", () => {
    expect(decodeMeta(encodeMeta(meta))?.loop).toBeUndefined();
    expect(decodeMeta(JSON.stringify({ ...meta, loop: null }))?.loop).toBeUndefined();
  });

  it("loop が壊れていれば null（保存なしに倒す）", () => {
    expect(decodeMeta(JSON.stringify({ ...meta, loop: { start: 1 } }))).toBeNull();
    expect(decodeMeta(JSON.stringify({ ...meta, loop: { start: "1", end: 3 } }))).toBeNull();
  });
});

const take = (srcName: string): TakeMeta => ({
  srcName,
  offset: 2,
  trimStart: 0.1,
  trimEnd: 1.9,
  fadeIn: 0,
  fadeOut: 0.2,
});

/* テイク（#163）。使っているテイクの枠は null で、中身はトラック直下にある。 */
describe("テイクの保存", () => {
  const retaken = { ...track, srcName: "録音 1.webm", takes: [take("t1.webm"), null, take("t3.ogg")] };
  const withTakes: ProjectMeta = { ...meta, tracks: [retaken, track] };

  it("テイク付きの保存が往復で同じ値に戻る", () => {
    expect(decodeMeta(encodeMeta(withTakes))).toEqual(withTakes);
  });

  it("v2 の保存は、テイクが1つだけのトラックとして読める", () => {
    const decoded = decodeMeta(JSON.stringify({ ...meta, version: 2 }));
    expect(decoded?.version).toBe(PROJECT_VERSION);
    expect(decoded?.tracks[0].takes).toBeUndefined();
    expect(blobSrcNames(decoded!)).toEqual(["a.wav"]);
  });

  it("v2 にテイクが付いていたら null（テイクは v3 から）", () => {
    expect(decodeMeta(JSON.stringify({ ...withTakes, version: 2 }))).toBeNull();
  });

  /* #247 で v4 に上げた。v3（テイクあり・コンプに knee / makeup の無い）保存はそのまま読め、
     knee / makeup は足す前と同じ音になる既定値（30 / 0）で補われる。EQ はその頃の 3 バンド
     （eq3）で、同じ特性の 6 バンドの EQ として読む（#246）。 */
  const oldEq = { id: "eq3", type: "eq3", on: true, params: { low: -6, mid: 2, high: 0 } };
  const readEq = { id: "eq3", type: "eq", on: true, params: eqFromLegacy({ low: -6, mid: 2, high: 0 }) };
  const comp = track.fx.chain[1];
  it("v3 の保存は、テイクも含めてそのまま読め、コンプの knee / makeup は既定値で補う", () => {
    if (comp.type !== "comp") throw new Error("2 つ目はコンプのはず");
    const { knee: _knee, makeup: _makeup, ...params } = comp.params;
    const v3chain = [oldEq, { ...comp, params }];
    const v3 = { ...withTakes, version: 3, tracks: withTakes.tracks.map((t) => ({ ...t, fx: { chain: v3chain } })) };
    const decoded = decodeMeta(JSON.stringify(v3));
    expect(decoded?.version).toBe(PROJECT_VERSION);
    expect(decoded?.tracks[0].takes).toEqual(retaken.takes);
    expect(decoded?.tracks.map((t) => t.fx.chain)).toEqual([[readEq, comp], [readEq, comp]]);
  });

  /* #246 で v5 に上げた（v4 のコードは eq を知らない）。v4 の保存（3 バンドの eq3）は
     そのまま読め、同じ特性の eq になる。 */
  it("v4 の保存は読め、3 バンドの EQ（eq3）は同じ特性の 6 バンドの EQ として読む", () => {
    expect(PROJECT_VERSION).toBe(5);
    const v4 = { ...withTakes, version: 4, tracks: withTakes.tracks.map((t) => ({ ...t, fx: { room: 0.2, chain: [oldEq, comp] } })) };
    const decoded = decodeMeta(JSON.stringify(v4));
    expect(decoded?.version).toBe(PROJECT_VERSION);
    expect(decoded?.tracks.map((t) => t.fx)).toEqual([
      { room: 0.2, chain: [readEq, comp] },
      { room: 0.2, chain: [readEq, comp] },
    ]);
    /* 読み替えた保存を書き直すと新しい形（eq）になり、もう一度読んでも同じ。 */
    expect(decodeMeta(encodeMeta(decoded!))).toEqual(decoded);
  });

  it("使っているテイクの枠（null）がちょうど1つでなければ null", () => {
    const none = { ...retaken, takes: [take("t1.webm"), take("t3.ogg")] };
    const two = { ...retaken, takes: [null, take("t1.webm"), null] };
    expect(decodeMeta(JSON.stringify({ ...meta, tracks: [none] }))).toBeNull();
    expect(decodeMeta(JSON.stringify({ ...meta, tracks: [two] }))).toBeNull();
    expect(decodeMeta(JSON.stringify({ ...meta, tracks: [{ ...retaken, takes: [] }] }))).toBeNull();
    expect(decodeMeta(JSON.stringify({ ...meta, tracks: [{ ...retaken, takes: {} }] }))).toBeNull();
  });

  it("テイクのフィールドが欠けている・数でないなら null", () => {
    const { trimEnd: _trimEnd, ...short } = take("t1.webm");
    expect(decodeMeta(JSON.stringify({ ...meta, tracks: [{ ...retaken, takes: [short, null] }] }))).toBeNull();
    const bad = { ...take("t1.webm"), offset: "2" };
    expect(decodeMeta(JSON.stringify({ ...meta, tracks: [{ ...retaken, takes: [bad, null] }] }))).toBeNull();
  });

  it("音声の並びは、トラック順・その中でテイク順", () => {
    expect(blobSrcNames(withTakes)).toEqual(["t1.webm", "録音 1.webm", "t3.ogg", "a.wav"]);
  });

  it("録り直したトラックより後ろのトラックは、テイクの数だけ後ろから始まる", () => {
    expect(takeBlobRanges(withTakes)).toEqual([
      { start: 0, count: 3 },
      { start: 3, count: 1 },
    ]);
  });
});

describe("sameBlobs", () => {
  const a = new Blob(["a"]);
  const b = new Blob(["b"]);

  it("まだ一度も書いていなければ違う扱い（音声を書きに行く）", () => {
    expect(sameBlobs([a], null)).toBe(false);
  });

  it("同じ顔ぶれ・同じ並びなら同じ", () => {
    expect(sameBlobs([a, b], [a, b])).toBe(true);
    expect(sameBlobs([], [])).toBe(true);
  });

  it("本数が変われば違う（トラックの増減）", () => {
    expect(sameBlobs([a, b], [a])).toBe(false);
    expect(sameBlobs([a], [a, b])).toBe(false);
  });

  it("差し替わっていれば違う（生成トラックの再レンダー）", () => {
    expect(sameBlobs([a], [b])).toBe(false);
  });

  it("中身が同じでも別オブジェクトなら違う（同一性で見る）", () => {
    expect(sameBlobs([new Blob(["a"])], [a])).toBe(false);
  });

  it("並び替えは違う扱い（保存の順とトラックの順は対応しているため）", () => {
    expect(sameBlobs([b, a], [a, b])).toBe(false);
  });
});

describe("normalizeBusName", () => {
  it("既定名は バス 1 / 2 / 3", () => {
    expect(defaultBusNames()).toEqual({ strings: "バス 1", winds: "バス 2", keys: "バス 3" });
  });

  it("前後の空白を落とし、改行・タブ・連続した空白は空白1つに寄せる", () => {
    expect(normalizeBusName("  上物 ", "keys")).toBe("上物");
    expect(normalizeBusName("Lead\n\tVo  x", "keys")).toBe("Lead Vo x");
  });

  it("空・空白だけなら既定名に戻す", () => {
    expect(normalizeBusName("", "strings")).toBe("バス 1");
    expect(normalizeBusName("   ", "winds")).toBe("バス 2");
  });

  /* \s に入らない書式文字（\p{Cf}）だけの名前も、見える文字が無いので既定名（レビュー指摘）。 */
  it("ゼロ幅スペース・ZWJ・WORD JOINER・ソフトハイフンだけなら既定名に戻す", () => {
    for (const invisible of ["\u200B", "\u200C", "\u200D", "\u2060", "\u00AD", "\uFEFF", "\u200B \u200D\u00AD"]) {
      expect(normalizeBusName(invisible, "keys"), JSON.stringify(invisible)).toBe("バス 3");
    }
  });

  it("書式文字は見える文字と一緒なら消さない（ZWJ でつないだ絵文字が壊れない）", () => {
    const family = "👨\u200D👩\u200D👧\u200D👦";
    expect(normalizeBusName(family, "keys")).toBe(family);
    expect(normalizeBusName("Vo\u200B", "keys")).toBe("Vo\u200B");
  });

  it("上限は書記素で数える（ZWJ の絵文字は1文字、途中で切らない）", () => {
    const family = "👨\u200D👩\u200D👧\u200D👦";
    expect(limitBusName(family.repeat(BUS_NAME_MAX + 1))).toBe(family.repeat(BUS_NAME_MAX));
    expect(normalizeBusName(family.repeat(BUS_NAME_MAX + 3), "keys")).toBe(family.repeat(BUS_NAME_MAX));
    expect(limitBusName(`ab${"🥁".repeat(20)}`)).toBe(`ab${"🥁".repeat(BUS_NAME_MAX - 2)}`);
    /* 上限以内なら空白も含めて変えない（入力欄で打つたびに通すため）。 */
    expect(limitBusName(" a ")).toBe(" a ");
  });

  it("上限の文字数で切り、サロゲートペアを割らない", () => {
    expect(normalizeBusName("a".repeat(BUS_NAME_MAX + 5), "keys")).toBe("a".repeat(BUS_NAME_MAX));
    const emoji = "🥁".repeat(BUS_NAME_MAX + 1);
    expect(normalizeBusName(emoji, "keys")).toBe("🥁".repeat(BUS_NAME_MAX));
    /* 切った末尾が空白なら落とす。 */
    expect(normalizeBusName(`${"a".repeat(BUS_NAME_MAX - 1)} b`, "keys")).toBe("a".repeat(BUS_NAME_MAX - 1));
  });
});

/* node には localStorage が無いので、Map で代わりを立てる。 */
function fakeStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  };
}

describe("メトロノームの設定（#213）", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("既定は OFF・音量は既定値。書いた値を読み戻せる", () => {
    vi.stubGlobal("localStorage", fakeStorage());
    expect(metronomeOn()).toBe(false);
    expect(metronomeVol()).toBe(DEFAULT_METRONOME_VOL);
    setMetronomeOn(true);
    setMetronomeVol(0.2);
    expect(metronomeOn()).toBe(true);
    expect(metronomeVol()).toBe(0.2);
    setMetronomeOn(false);
    expect(metronomeOn()).toBe(false);
  });

  it("壊れた値は既定に倒し、範囲外は丸める", () => {
    const s = fakeStorage();
    vi.stubGlobal("localStorage", s);
    s.setItem("prism-river.metronome-vol", "abc");
    expect(metronomeVol()).toBe(DEFAULT_METRONOME_VOL);
    s.setItem("prism-river.metronome-vol", "");
    expect(metronomeVol()).toBe(DEFAULT_METRONOME_VOL);
    s.setItem("prism-river.metronome-vol", "7");
    expect(metronomeVol()).toBe(1);
    s.setItem("prism-river.metronome", "yes");
    expect(metronomeOn()).toBe(false);
  });

  it("localStorage が使えなくても落ちない", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    });
    expect(metronomeOn()).toBe(false);
    expect(metronomeVol()).toBe(DEFAULT_METRONOME_VOL);
    expect(() => setMetronomeOn(true)).not.toThrow();
    expect(() => setMetronomeVol(0.5)).not.toThrow();
  });
});

/* #273: 読めない保存の理由は、版が新しいのか壊れているのかを分けて伝える。 */
describe("unreadableMetaReason", () => {
  it("新しい版なら版を言う", () => {
    expect(unreadableMetaReason(JSON.stringify({ version: PROJECT_VERSION + 1 }))).toContain(
      `新しい版（v${PROJECT_VERSION + 1}）`,
    );
  });

  it("それ以外は壊れていると言う", () => {
    for (const json of [null, "", "{oops", "null", "[]", JSON.stringify({ version: PROJECT_VERSION }), '{"version":"9"}']) {
      expect(unreadableMetaReason(json)).toContain("壊れています");
    }
  });
});

describe("作り直せていないトラックの時計（patternClock・#271）", () => {
  it("往復で同じ値に戻り、無い保存は無いまま読む", () => {
    const clock = [{ step: 0, bpm: 120 }, { step: 16, bpm: 90 }];
    const withClock: ProjectMeta = { ...meta, tracks: [{ ...track, patternClock: clock }] };
    expect(decodeMeta(encodeMeta(withClock))?.tracks[0].patternClock).toEqual(clock);
    expect("patternClock" in (decodeMeta(encodeMeta(meta))?.tracks[0] ?? {})).toBe(false);
  });

  it("崩れた時計は捨てて、トラックは読む（プロジェクトごと読めなくはしない）", () => {
    for (const bad of ["x", [], [{ step: 1, bpm: 120 }], [{ step: 0, bpm: "120" }], [{ step: 0, bpm: 120 }, { step: 0, bpm: 90 }], [null]]) {
      const json = JSON.stringify({ ...meta, tracks: [{ ...track, patternClock: bad }] });
      const read = decodeMeta(json);
      expect(read, JSON.stringify(bad)).not.toBeNull();
      expect("patternClock" in (read?.tracks[0] ?? {})).toBe(false);
    }
  });

  it("変わり目が小数のステップ目にある時計も読む（格子の目の途中に置いたクリップ）", () => {
    expect(readPatternClock([{ step: 0, bpm: 120 }, { step: 2.5, bpm: 90 }])).toEqual([{ step: 0, bpm: 120 }, { step: 2.5, bpm: 90 }]);
  });

  it("テンポは 40〜240 に丸める", () => {
    expect(readPatternClock([{ step: 0, bpm: 999 }, { step: 4, bpm: 1 }])).toEqual([{ step: 0, bpm: 240 }, { step: 4, bpm: 40 }]);
  });
});
