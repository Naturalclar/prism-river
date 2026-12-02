/**
 * エフェクトの配列（#260）。純粋なデータと、その検査・正規化だけを置く。
 *
 * トラック（のちにバス・マスター・リターン）の直列のエフェクトは、種類も順番も
 * この配列が正本。ノードの配線（`audio/graph.ts` の `insertFxChain`）も保存
 * （`lib/store.ts`）も画面（`FxPanel`）も、ここを見て組む。種類を足すときは
 * `FxItem` の合併に 1 つ足し、`FX_RANGES` と `makeFxUnit` に対応を書く。
 */

export type Eq3Params = { low: number; mid: number; high: number };
export type CompParams = { threshold: number; ratio: number; attack: number; release: number };

/** エフェクト 1 つ。`type` でパラメータの型が決まる（判別共用体）。 */
export type FxItem =
  | { id: string; type: "eq3"; on: boolean; params: Eq3Params }
  | { id: string; type: "comp"; on: boolean; params: CompParams };

export type FxType = FxItem["type"];
export type FxOf<T extends FxType> = Extract<FxItem, { type: T }>;

/** 古い保存の形（配列になる前）。`room` は配列に入らないので、ここには無い。 */
export type LegacyFx = {
  eq: Eq3Params;
  comp: CompParams & { on: boolean };
};

/** 今の実装が受け付ける範囲。保存を読むときのクランプと、画面のスライダーの両方が使う。 */
export const FX_RANGES = {
  eq3: { low: [-12, 12], mid: [-12, 12], high: [-12, 12] },
  comp: { threshold: [-60, 0], ratio: [1, 20], attack: [0.001, 0.1], release: [0.05, 1] },
} as const satisfies { [T in FxType]: Record<keyof FxOf<T>["params"], readonly [number, number]> };

/* 既定の 2 つの id。配列の中で一意であればよく、種類を表す必要はない
   （同じ種類を 2 つ挿せるようになったら、足す側が別の id を振る）。 */
const EQ3_ID = "eq3";
const COMP_ID = "comp";

/** 既定の並び（EQ → Comp）。EQ は 0dB で素通し、コンプは OFF。 */
export const defaultFxChain = (): FxItem[] => [
  { id: EQ3_ID, type: "eq3", on: true, params: { low: 0, mid: 0, high: 0 } },
  { id: COMP_ID, type: "comp", on: false, params: { threshold: -24, ratio: 4, attack: 0.003, release: 0.25 } },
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

/** 古い `{ eq, comp }` を、既定の並びの 2 要素として読む。 */
export function fxChainFromLegacy(old: LegacyFx): FxItem[] {
  const { on, ...comp } = old.comp;
  return [
    { id: EQ3_ID, type: "eq3", on: true, params: { low: old.eq.low, mid: old.eq.mid, high: old.eq.high } },
    {
      id: COMP_ID,
      type: "comp",
      on,
      params: { threshold: comp.threshold, ratio: comp.ratio, attack: comp.attack, release: comp.release },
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

function isFxItem(v: unknown): v is FxItem {
  if (!obj(v) || typeof v.id !== "string" || !v.id || typeof v.on !== "boolean" || !obj(v.params)) return false;
  /* 知らない種類は通さない: 読み飛ばして保存し直すと、そのエフェクトが黙って消える。 */
  if (v.type !== "eq3" && v.type !== "comp") return false;
  const params = v.params;
  return Object.keys(FX_RANGES[v.type]).every((k) => num(params[k]));
}

/** 保存から読んだ値が配列の形として正しいか。id の重複も弾く（ノードの対応が崩れる）。 */
export function isFxChain(v: unknown): v is FxItem[] {
  if (!Array.isArray(v) || !v.every(isFxItem)) return false;
  return new Set(v.map((x) => x.id)).size === v.length;
}

const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v));

/**
 * 今の実装の範囲に丸めた写しを返す。手で書き換えた保存や、範囲を広げた版の保存を
 * そのままノードへ流さないため。知らないキーはここで落ちる。
 */
export function normalizeFxChain(chain: readonly FxItem[]): FxItem[] {
  return chain.map((x): FxItem => {
    if (x.type === "eq3") {
      const r = FX_RANGES.eq3;
      const p = x.params;
      return { id: x.id, type: "eq3", on: x.on, params: { low: clamp(p.low, r.low), mid: clamp(p.mid, r.mid), high: clamp(p.high, r.high) } };
    }
    const r = FX_RANGES.comp;
    const p = x.params;
    return {
      id: x.id,
      type: "comp",
      on: x.on,
      params: {
        threshold: clamp(p.threshold, r.threshold),
        ratio: clamp(p.ratio, r.ratio),
        attack: clamp(p.attack, r.attack),
        release: clamp(p.release, r.release),
      },
    };
  });
}
