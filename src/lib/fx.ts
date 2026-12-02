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

export type Eq3Params = { low: number; mid: number; high: number };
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
  | { id: string; type: "eq3"; on: boolean; params: Eq3Params }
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
  eq3: { low: 0, mid: 0, high: 0 },
  comp: { threshold: -24, ratio: 4, attack: 0.003, release: 0.25, knee: 30, makeup: 0 },
} as const satisfies { [T in FxType]: FxOf<T>["params"] };

/** 今の実装が受け付ける範囲。保存を読むときのクランプと、画面のスライダーの両方が使う。 */
export const FX_RANGES = {
  eq3: { low: [-12, 12], mid: [-12, 12], high: [-12, 12] },
  /* knee は DynamicsCompressorNode が受ける範囲（0〜40dB）そのまま。makeup は 0〜+24dB（#247）:
     下げる向きはフェーダーの仕事なので持たない。 */
  comp: { threshold: [-60, 0], ratio: [1, 20], attack: [0.001, 0.1], release: [0.05, 1], knee: [0, 40], makeup: [0, 24] },
} as const satisfies { [T in FxType]: Record<keyof FxOf<T>["params"], readonly [number, number]> };

/* 既定の 2 つの id。配列の中で一意であればよく、種類を表す必要はない
   （同じ種類を 2 つ挿せるようになったら、足す側が別の id を振る）。 */
const EQ3_ID = "eq3";
const COMP_ID = "comp";

/** 既定の並び（EQ → Comp）。EQ は 0dB で素通し、コンプは OFF。 */
export const defaultFxChain = (): FxItem[] => [
  { id: EQ3_ID, type: "eq3", on: true, params: { ...FX_DEFAULTS.eq3 } },
  { id: COMP_ID, type: "comp", on: false, params: { ...FX_DEFAULTS.comp } },
];

export const cloneFxChain = (chain: readonly FxItem[]): FxItem[] =>
  chain.map((x) => ({ ...x, params: { ...x.params } }) as FxItem);

/** 配列の中で最初に見つかったその種類。画面が「EQ の段」「コンプの段」を引くのに使う。 */
export function findFx<T extends FxType>(chain: readonly FxItem[], type: T): FxOf<T> | undefined {
  return chain.find((x): x is FxOf<T> => x.type === type);
}

/**
 * 掛けても音が変わらない設定か。オフラインレンダーはこれを見てノードごと省く
 * （0dB の棚 / ピークも計算上は素通しだが、挟まないほうが確実で速い）。
 */
export function fxIsFlat(x: FxItem): boolean {
  return x.type === "eq3" && x.params.low === 0 && x.params.mid === 0 && x.params.high === 0;
}

/** 古い `{ eq, comp }` を、既定の並びの 2 要素として読む。knee / makeup はその頃に無かったので既定値。 */
export function fxChainFromLegacy(old: LegacyFx): FxItem[] {
  const { on, ...comp } = old.comp;
  return [
    { id: EQ3_ID, type: "eq3", on: true, params: { low: old.eq.low, mid: old.eq.mid, high: old.eq.high } },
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
