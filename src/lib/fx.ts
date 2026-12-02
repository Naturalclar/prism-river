/**
 * エフェクトの配列（#260）。純粋なデータと、その検査・正規化だけを置く。
 *
 * トラック（のちにバス・マスター・リターン）の直列のエフェクトは、種類も順番も
 * この配列が正本。ノードの配線（`audio/graph.ts` の `insertFxChain`）も保存
 * （`lib/store.ts`）も画面（`FxPanel`）も、ここを見て組む。
 *
 * 種類を足すときに触る所:
 * 1. `FxItem` の合併（このファイル）
 * 2. `FX_DEFAULTS` と `FX_RANGES`（このファイル）。読める種類の判定（`readFxChain`）と
 *    範囲への丸め（`normalizeFxChain`）はこの 2 つの表から引くので、足せば両方に効く。
 *    足し忘れは `satisfies` が型エラーにする
 * 3. `audio/graph.ts` の `makeFxUnit`（ノードの作り方）。`switch` の網羅チェックが
 *    足し忘れを型エラーにする
 * 4. `components/FxPanel.tsx` の `FxChainEditor`（画面の段）。ここだけは型で止まらない
 * 5. `fxIsFlat`（掛けても音が変わらない設定があるなら）
 *
 * 既にある種類にパラメータを足すときは 1〜4 の同じ所。保存の互換は下の
 * 「保存を読むときの方針」を参照。
 */

/**
 * 配列になる前・#246 より前の 3 バンド EQ（`eq3`）のパラメータ。周波数は固定で、ゲインだけ
 * を持っていた（低棚 200Hz / ピーキング 1kHz・Q 1.0 / 高棚 4kHz）。今は保存を読むときの
 * 読み替え（`eqFromLegacy`）にだけ使う。
 */
export type Eq3Params = { low: number; mid: number; high: number };

/**
 * EQ（#246）のパラメータ。バンドの並びは固定（`EQ_BANDS`）なので、バンドの配列ではなく
 * 「バンドの id + 項目」の平たいキーで持つ——どのキーも数で、保存の検査（`readFxChain`）・
 * 範囲への丸め（`normalizeFxChain`）・つまみ 1 本ずつの履歴（`setFxParam` の key）が、
 * コンプと同じ仕組みのまま効く。`…On` は 1 / 0（0.5 以上を ON とみなす。`bandOn`）。
 * 周波数は Hz、ゲインは dB、Q はピーキングだけが持つ（棚の Q は BiquadFilterNode が使わない。
 * ハイパス / ローパスは傾き 12dB/oct 固定で、Q は持たない）。
 */
export type EqParams = {
  hpOn: number;
  hpFreq: number;
  lowOn: number;
  lowFreq: number;
  lowGain: number;
  mid1On: number;
  mid1Freq: number;
  mid1Gain: number;
  mid1Q: number;
  mid2On: number;
  mid2Freq: number;
  mid2Gain: number;
  mid2Q: number;
  highOn: number;
  highFreq: number;
  highGain: number;
  lpOn: number;
  lpFreq: number;
};

/**
 * EQ のバンド（#246）。この順に信号が通る: ハイパス → 低棚 → ピーキング × 2 → 高棚 → ローパス。
 * `gain` / `q` はそのバンドがゲイン / Q のつまみを持つか。
 */
export const EQ_BANDS = [
  { id: "hp", label: "HPF", name: "ハイパス", filter: "highpass", gain: false, q: false },
  { id: "low", label: "LOW", name: "低域シェルフ", filter: "lowshelf", gain: true, q: false },
  { id: "mid1", label: "MID1", name: "ピーキング 1", filter: "peaking", gain: true, q: true },
  { id: "mid2", label: "MID2", name: "ピーキング 2", filter: "peaking", gain: true, q: true },
  { id: "high", label: "HIGH", name: "高域シェルフ", filter: "highshelf", gain: true, q: false },
  { id: "lp", label: "LPF", name: "ローパス", filter: "lowpass", gain: false, q: false },
] as const satisfies readonly { id: string; label: string; name: string; filter: BiquadFilterType; gain: boolean; q: boolean }[];

export type EqBandId = (typeof EQ_BANDS)[number]["id"];
/**
 * コンプのパラメータ。`knee`（dB）と `makeup`（dB）は #247 で足した。どちらも無い保存は
 * `FX_DEFAULTS` の値（30 / 0）で補われ、足す前と同じ音で読める（30 は
 * `DynamicsCompressorNode.knee` の既定値で、足す前はノードの既定のまま鳴っていた）。
 */
export type CompParams = {
  threshold: number;
  ratio: number;
  attack: number;
  release: number;
  knee: number;
  makeup: number;
};

/** エフェクト 1 つ。`type` でパラメータの型が決まる（判別共用体）。 */
export type FxItem =
  | { id: string; type: "eq"; on: boolean; params: EqParams }
  | { id: string; type: "comp"; on: boolean; params: CompParams };

export type FxType = FxItem["type"];
export type FxOf<T extends FxType> = Extract<FxItem, { type: T }>;

/** 古い保存の形（配列になる前）。`room` は配列に入らないので、ここには無い。 */
export type LegacyFx = {
  eq: Eq3Params;
  /* knee / makeup（#247）より前の形なので、その 2 つは無い。 */
  comp: Omit<CompParams, "knee" | "makeup"> & { on: boolean };
};

/**
 * 種類ごとの既定のパラメータ。新しく挿すときの値で、保存に無いキーを補う値でもある。
 * **読める種類の一覧はこの表のキー**（`readFxChain`）。
 */
export const FX_DEFAULTS = {
  /* 低棚・MID1・高棚の周波数と Q は、#246 より前の固定値（`LEGACY_EQ3`）と同じ。ハイパス /
     ローパスは OFF、MID2 はゲイン 0 なので、既定のまま挿しても音は変わらない。 */
  eq: {
    hpOn: 0,
    hpFreq: 80,
    lowOn: 1,
    lowFreq: 200,
    lowGain: 0,
    mid1On: 1,
    mid1Freq: 1000,
    mid1Gain: 0,
    mid1Q: 1,
    mid2On: 1,
    mid2Freq: 3000,
    mid2Gain: 0,
    mid2Q: 1,
    highOn: 1,
    highFreq: 4000,
    highGain: 0,
    lpOn: 0,
    lpFreq: 12000,
  },
  comp: { threshold: -24, ratio: 4, attack: 0.003, release: 0.25, knee: 30, makeup: 0 },
} as const satisfies { [T in FxType]: FxOf<T>["params"] };

const ON = [0, 1] as const;
/** 周波数のつまみの範囲（Hz）。可聴域いっぱい（#246）。 */
export const EQ_FREQ_RANGE = [20, 20000] as const;
const GAIN = [-12, 12] as const;
/* Q は 0.1（ほぼ 7 オクターブ幅）〜 10（1/7 オクターブほどの細い切り欠き）。 */
const Q = [0.1, 10] as const;

/** 今の実装が受け付ける範囲。保存を読むときのクランプと、画面のスライダーの両方が使う。 */
export const FX_RANGES = {
  eq: {
    hpOn: ON,
    hpFreq: EQ_FREQ_RANGE,
    lowOn: ON,
    lowFreq: EQ_FREQ_RANGE,
    lowGain: GAIN,
    mid1On: ON,
    mid1Freq: EQ_FREQ_RANGE,
    mid1Gain: GAIN,
    mid1Q: Q,
    mid2On: ON,
    mid2Freq: EQ_FREQ_RANGE,
    mid2Gain: GAIN,
    mid2Q: Q,
    highOn: ON,
    highFreq: EQ_FREQ_RANGE,
    highGain: GAIN,
    lpOn: ON,
    lpFreq: EQ_FREQ_RANGE,
  },
  /* knee は DynamicsCompressorNode が受ける範囲（0〜40dB）そのまま。makeup は 0〜+24dB（#247）:
     下げる向きはフェーダーの仕事なので持たない。 */
  comp: { threshold: [-60, 0], ratio: [1, 20], attack: [0.001, 0.1], release: [0.05, 1], knee: [0, 40], makeup: [0, 24] },
} as const satisfies { [T in FxType]: Record<keyof FxOf<T>["params"], readonly [number, number]> };

/* 既定の 2 つの id。配列の中で一意であればよく、種類を表す必要はない
   （同じ種類を 2 つ挿せるようになったら、足す側が別の id を振る）。#246 より前の保存の
   EQ は id が "eq3" のまま読まれる（id は種類を表さないので、それでよい）。 */
const EQ_ID = "eq";
const COMP_ID = "comp";

/** 既定の並び（EQ → Comp）。EQ は 0dB で素通し、コンプは OFF。 */
export const defaultFxChain = (): FxItem[] => [
  { id: EQ_ID, type: "eq", on: true, params: { ...FX_DEFAULTS.eq } },
  { id: COMP_ID, type: "comp", on: false, params: { ...FX_DEFAULTS.comp } },
];

export const cloneFxChain = (chain: readonly FxItem[]): FxItem[] =>
  chain.map((x) => ({ ...x, params: { ...x.params } }) as FxItem);

/** 配列の中で最初に見つかったその種類。画面が「EQ の段」「コンプの段」を引くのに使う。 */
export function findFx<T extends FxType>(chain: readonly FxItem[], type: T): FxOf<T> | undefined {
  return chain.find((x): x is FxOf<T> => x.type === type);
}

/** `…On` のパラメータを真偽にする。保存を手で書き換えて 0.5 のような値が入っても決まるように。 */
export const bandOn = (v: number): boolean => v >= 0.5;

/** EQ のバンド 1 つぶんの、ノードに書く値（#246）。 */
export type EqBand = {
  id: EqBandId;
  filter: BiquadFilterType;
  on: boolean;
  freq: number;
  /** ゲイン（dB）。ハイパス / ローパスは 0。 */
  gain: number;
  /** Q（ピーキングだけ）。ほかは null（ノードの既定のまま、またはノード側の固定値）。 */
  q: number | null;
};

/** EQ のパラメータを、信号の通る順のバンドに開く。 */
export function eqBands(p: EqParams): EqBand[] {
  const at = p as Record<string, number>;
  return EQ_BANDS.map((b) => ({
    id: b.id,
    filter: b.filter,
    on: bandOn(at[`${b.id}On`]),
    freq: at[`${b.id}Freq`],
    gain: b.gain ? at[`${b.id}Gain`] : 0,
    q: b.q ? at[`${b.id}Q`] : null,
  }));
}

/**
 * 掛けても音が変わらないバンドか: OFF か、ゲインのあるバンドでゲイン 0。ハイパス / ローパスは
 * ON なら（周波数がどこでも）効くものとして扱う。
 */
export const eqBandIsFlat = (b: EqBand): boolean => !b.on || (b.filter !== "highpass" && b.filter !== "lowpass" && b.gain === 0);

/**
 * 掛けても音が変わらない設定か。オフラインレンダーはこれを見てノードごと省く
 * （0dB の棚 / ピークも計算上は素通しだが、挟まないほうが確実で速い）。
 * EQ は全バンドが素通しのとき（`eqBandIsFlat`）。
 */
export function fxIsFlat(x: FxItem): boolean {
  return x.type === "eq" && eqBands(x.params).every(eqBandIsFlat);
}

/**
 * #246 より前の EQ（3 バンド固定）の周波数と Q。古い保存は、この特性の新しい EQ として読む
 * （`eqFromLegacy`）。新しい EQ の既定値をあとで変えても、古い保存の音が変わらないよう、
 * 既定値（`FX_DEFAULTS.eq`）とは別に持つ。
 */
export const LEGACY_EQ3 = { lowFreq: 200, mid1Freq: 1000, mid1Q: 1.0, highFreq: 4000 } as const;

/**
 * 古い 3 バンドのゲインを、同じ特性の新しい EQ にする: 低棚 200Hz / ピーキング 1kHz・Q 1.0 /
 * 高棚 4kHz、ゲインはそのまま。ハイパス / ローパスは OFF、MID2 はゲイン 0（素通し）。
 */
export function eqFromLegacy(old: Eq3Params): EqParams {
  return {
    ...FX_DEFAULTS.eq,
    lowOn: 1,
    lowFreq: LEGACY_EQ3.lowFreq,
    lowGain: old.low,
    mid1On: 1,
    mid1Freq: LEGACY_EQ3.mid1Freq,
    mid1Gain: old.mid,
    mid1Q: LEGACY_EQ3.mid1Q,
    mid2On: 1,
    mid2Gain: 0,
    highOn: 1,
    highFreq: LEGACY_EQ3.highFreq,
    highGain: old.high,
    hpOn: 0,
    lpOn: 0,
  };
}

/** 古い `{ eq, comp }` を、既定の並びの 2 要素として読む。knee / makeup はその頃に無かったので既定値。 */
export function fxChainFromLegacy(old: LegacyFx): FxItem[] {
  const { on, ...comp } = old.comp;
  return [
    { id: EQ_ID, type: "eq", on: true, params: eqFromLegacy(old.eq) },
    {
      id: COMP_ID,
      type: "comp",
      on,
      params: {
        threshold: comp.threshold,
        ratio: comp.ratio,
        attack: comp.attack,
        release: comp.release,
        knee: FX_DEFAULTS.comp.knee,
        makeup: FX_DEFAULTS.comp.makeup,
      },
    },
  ];
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

export function isLegacyFx(v: unknown): v is LegacyFx {
  if (!obj(v) || !obj(v.eq) || !obj(v.comp)) return false;
  return (
    num(v.eq.low) &&
    num(v.eq.mid) &&
    num(v.eq.high) &&
    typeof v.comp.on === "boolean" &&
    num(v.comp.threshold) &&
    num(v.comp.ratio) &&
    num(v.comp.attack) &&
    num(v.comp.release)
  );
}

const isFxType = (v: unknown): v is FxType => typeof v === "string" && Object.hasOwn(FX_DEFAULTS, v);

/**
 * 保存から読んだ値を要素 1 つとして読む。読めなければ null。
 *
 * 保存を読むときの方針（#260）:
 * - **知らない種類は読まない**（null ＝その保存ごと読まない）。読み飛ばして保存し直すと、
 *   そのエフェクトが黙って消える。種類を足した版の保存を、前の版に読ませないため
 * - **欠けたパラメータは既定値（`FX_DEFAULTS`）で補う。** 既にある種類にパラメータを
 *   足しても（例: コンプに knee）、それより前の保存がそのまま読める。だから足す値の
 *   既定値は「足す前と同じ音になる値」にすること
 * - **知らないパラメータは落とす。** 新しい版の保存を前の版が読むと、足された
 *   パラメータは無かったことになり、そこで保存し直すと消える。それでは困る
 *   パラメータ（落とすと音が大きく変わるもの）を足す PR は、`PROJECT_VERSION` を上げて
 *   前の版に読ませないこと
 * - あるのに数でないパラメータは、壊れた保存として読まない
 */
function readFxItem(v: unknown): FxItem | null {
  if (!obj(v) || typeof v.id !== "string" || !v.id || typeof v.on !== "boolean" || !obj(v.params)) return null;
  if (v.type === "eq3") return readLegacyEq3(v.id, v.on, v.params);
  if (!isFxType(v.type)) return null;
  const defaults: Record<string, number> = FX_DEFAULTS[v.type];
  const params: Record<string, number> = {};
  for (const [key, fallback] of Object.entries(defaults)) {
    const raw = v.params[key];
    if (raw !== undefined && !num(raw)) return null;
    params[key] = raw ?? fallback;
  }
  /* キーは FX_DEFAULTS[type] のものを全部埋めたので、その種類のパラメータの形になっている。 */
  return { id: v.id, type: v.type, on: v.on, params } as unknown as FxItem;
}

/**
 * #246 より前の配列の EQ（`type: "eq3"`）を、同じ特性の新しい EQ（`eq`）として読む。
 * 欠けたゲインは 0、数でないゲインは壊れた保存（ほかの種類と同じ方針）。
 */
function readLegacyEq3(id: string, on: boolean, raw: Record<string, unknown>): FxItem | null {
  const gains: Record<string, number> = {};
  for (const key of ["low", "mid", "high"]) {
    if (raw[key] !== undefined && !num(raw[key])) return null;
    gains[key] = (raw[key] as number | undefined) ?? 0;
  }
  return { id, type: "eq", on, params: eqFromLegacy(gains as Eq3Params) };
}

/**
 * 保存から読んだ値を配列として読む（方針は `readFxItem`）。読めなければ null。
 * id の重複も弾く（ノードの対応が崩れる）。空の配列（エフェクト無し）は正当な値。
 */
export function readFxChain(v: unknown): FxItem[] | null {
  if (!Array.isArray(v)) return null;
  const chain: FxItem[] = [];
  for (const raw of v) {
    const item = readFxItem(raw);
    if (!item) return null;
    chain.push(item);
  }
  return new Set(chain.map((x) => x.id)).size === chain.length ? chain : null;
}

const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v));

/**
 * 今の実装の範囲（`FX_RANGES`）に丸めた写しを返す。手で書き換えた保存や、範囲を
 * 広げた版の保存をそのままノードへ流さないため。表に無いキーはここで落ちる。
 */
export function normalizeFxChain(chain: readonly FxItem[]): FxItem[] {
  return chain.map((x) => {
    const ranges: Record<string, readonly [number, number]> = FX_RANGES[x.type];
    const src: Record<string, number> = x.params;
    const params: Record<string, number> = {};
    for (const [key, range] of Object.entries(ranges)) params[key] = clamp(src[key], range);
    return { id: x.id, type: x.type, on: x.on, params } as unknown as FxItem;
  });
}

/**
 * 対数で動かすつまみ（#246。周波数と Q）の、つまみの位置（0〜`LOG_KNOB_STEPS`）と値の変換。
 * 周波数は 20Hz〜20kHz の 3 桁（10 倍ごと）を同じ幅で動かしたい（線形だと 1kHz より下が
 * つまみの 5% に詰まる）ので、`<input type=range>` には位置を持たせ、値（Hz / Q）への
 * 行き来をここでする。
 */
export const LOG_KNOB_STEPS = 1000;

export function logKnobPos(v: number, [lo, hi]: readonly [number, number]): number {
  const t = Math.log(clamp(v, [lo, hi]) / lo) / Math.log(hi / lo);
  return Math.round(t * LOG_KNOB_STEPS);
}

export function logKnobValue(pos: number, [lo, hi]: readonly [number, number]): number {
  const t = clamp(pos, [0, LOG_KNOB_STEPS]) / LOG_KNOB_STEPS;
  return lo * (hi / lo) ** t;
}

/**
 * 対数のつまみから来た値（Hz / Q）を、保存に向く桁（有効数字 4 桁）に丸める。
 * つまみの 1 目盛りは周波数で約 0.7%、Q で約 0.46%。丸めの幅がその半分より粗いと、隣の
 * 目盛りと同じ値になり、矢印キーで 1 目盛り動かしても値が元に戻って進めなくなる
 * （有効数字 4 桁なら誤差は 0.05% 以下）。
 */
export const roundKnob = (v: number): number => Number(v.toPrecision(4));

/** 周波数の表示（`80 Hz` / `2.99 kHz` / `12.0 kHz`）。 */
export function formatHz(hz: number): string {
  if (hz < 1000) return `${Math.round(hz)} Hz`;
  return `${(hz / 1000).toFixed(hz < 10000 ? 2 : 1)} kHz`;
}

/** dB を GainNode に書く倍率にする。メイクアップ（#247）に使う。 */
export const dbToGain = (db: number): number => 10 ** (db / 20);

/** ゲインリダクションのメーターの下端（#247）。これより深い分は振り切りで表す。 */
export const GR_FLOOR_DB = -20;
/**
 * 「コンプが効いている」とみなすゲインリダクションの深さ（トラックヘッダの印・#247）。
 * 点けるのと消すのでしきい値を分ける（ヒステリシス）。1 つのしきい値だと、GR がその前後を
 * 行き来するあいだ印がフレームごとに点滅する。0 ちょうどで点けないのは、ニーの裾で
 * わずかに触れているだけでも点きっぱなしになるため。
 */
export const GR_ACTIVE_ON_DB = -0.5;
export const GR_ACTIVE_OFF_DB = -0.2;

/**
 * `DynamicsCompressorNode.reduction` の読みを、表示用の値にする（#247）。
 * - `db`: 0 以下に揃えた dB（実装によって符号が違っても、壊れた値でも 0 以下の数にする）
 * - `fill`: メーターの振れ（0〜1。`GR_FLOOR_DB` で 1）
 * - `label`: `-4.2 dB` の形。掛かっていなければ `0.0 dB`（`-0.0` は出さない）
 */
export function grReading(reduction: number): { db: number; fill: number; label: string } {
  const db = Number.isFinite(reduction) ? -Math.abs(reduction) : 0;
  const shown = Math.round(db * 10) / 10;
  return {
    db,
    fill: Math.min(1, db / GR_FLOOR_DB),
    label: `${shown === 0 ? "0.0" : shown.toFixed(1)} dB`,
  };
}

/**
 * トラックヘッダの「コンプが効いている」印の次の状態（#247）。消えているときは
 * `GR_ACTIVE_ON_DB` より深くなったら点け、点いているときは `GR_ACTIVE_OFF_DB` より
 * 浅くなるまで点けたままにする。`db` は `grReading` の `db`（0 以下）。
 */
export function nextCompActive(prev: boolean, db: number): boolean {
  return prev ? db <= GR_ACTIVE_OFF_DB : db <= GR_ACTIVE_ON_DB;
}
