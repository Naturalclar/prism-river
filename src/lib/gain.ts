/**
 * フェーダーの音量（#241）。線形の倍率 ↔ dB の変換と、つまみの位置 ↔ 倍率のカーブ、
 * dB の表示と入力の読み取りを、ここ 1 か所に置く（純粋関数）。
 *
 * 保存の形（`TrackMeta.vol` / `busVol` / `masterVol`）は線形の倍率のまま。dB は表示と
 * 操作のためだけの姿で、倍率 0 が −∞（無音）に当たる。ブラウザ内ミックス操作 API の
 * `gainDbDelta`（`audio/mix-plans.ts`）も、ここの `addDb` と上限で計算する。
 */

/** フェーダーの上限（dB）。本人の決定（#241）。 */
export const GAIN_MAX_DB = 6;
/** 上限の倍率（約 1.995）。保存を読むときもこの範囲に丸める。 */
export const GAIN_MAX = 10 ** (GAIN_MAX_DB / 20);

/**
 * つまみの位置 ↔ 倍率のカーブの次数。倍率 = 上限 × 位置^3（位置は 0〜1）。
 * 3 乗にすると 0dB が位置 約 0.79、−20dB が 約 0.38 に来て、よく使う −20〜0dB に
 * つまみの幅の 4 割が割り当たる（線形だった頃は 0.07〜0.71 で、その下の −20dB 以下は左端の 0.07 に詰まっていた）。
 * 位置 0 がちょうど倍率 0（−∞）になり、逆変換も 3 乗根で閉じた形のまま。
 */
const CURVE = 3;

/** 数として扱えない値・負の値は 0、上限を超える値は上限に丸める。 */
export function clampGain(g: number): number {
  if (!Number.isFinite(g)) return g === Infinity ? GAIN_MAX : 0;
  return Math.min(GAIN_MAX, Math.max(0, g));
}

/** 倍率 → dB。0（と負）は −Infinity。 */
export function gainToDb(g: number): number {
  return g > 0 ? 20 * Math.log10(g) : -Infinity;
}

/** dB → 倍率。−Infinity は 0。 */
export function dbToGain(db: number): number {
  return db === -Infinity ? 0 : 10 ** (db / 20);
}

/** 倍率に dB を足す。上限での丸めは呼び出し側が決める。 */
export function addDb(g: number, deltaDb: number): number {
  return g * dbToGain(deltaDb);
}

/**
 * ミックス操作 API の `gainDbDelta`。足した結果がフェーダーの範囲（0〜+6dB）に入れば
 * その倍率、入らない・数でなければ null（API は `invalid_value` を返す）。丸めずに断るのは、
 * 頼んだのと違う量を黙って適用しないため。
 */
export function applyDbDelta(g: number, deltaDb: number): number | null {
  if (!Number.isFinite(deltaDb)) return null;
  const v = addDb(g, deltaDb);
  return Number.isFinite(v) && v >= 0 && v <= GAIN_MAX ? v : null;
}

/** キー操作の ↑ で −∞ から上がる先（dB）。ここより下へ ↓ で下げると −∞。 */
export const STEP_FLOOR_DB = -60;

/**
 * キー操作の 1 刻み（#241）。今の値から `step` dB 上げる（`dir` が 1）か下げる（-1）。
 * 刻みの格子（1dB 刻みなら整数の dB）にそろえる——`-1.4 dB` の ↑ は `-1.0 dB`、↓ は
 * `-2.0 dB`（テンポの欄の「小数のテンポからは隣の整数へ」と同じ）。
 * −∞ からの ↑ は `STEP_FLOOR_DB`、そこより下へ ↓ で下げると −∞。上は +6dB で止まる。
 */
export function stepDb(g: number, dir: 1 | -1, step: number): number {
  const db = gainToDb(g);
  if (db === -Infinity) return dir > 0 ? dbToGain(STEP_FLOOR_DB) : 0;
  /* 倍率から戻した dB には小さな誤差が乗る（-1 が -0.9999999…）。格子の上に居るものは
     格子の上として扱う。 */
  const k = db / step;
  const next = (dir > 0 ? Math.floor(k + 1e-6) + 1 : Math.ceil(k - 1e-6) - 1) * step;
  if (dir < 0 && next < STEP_FLOOR_DB - 1e-9) return 0;
  if (next >= GAIN_MAX_DB - 1e-9) return GAIN_MAX;
  return dbToGain(Math.max(next, STEP_FLOOR_DB));
}

/** つまみの位置（0〜1）→ 倍率。範囲外の位置は端に丸める。 */
export function faderToGain(pos: number): number {
  const p = Number.isFinite(pos) ? Math.min(1, Math.max(0, pos)) : 0;
  return GAIN_MAX * p ** CURVE;
}

/** 倍率 → つまみの位置（0〜1）。上限を超える倍率は右端。 */
export function gainToFader(g: number): number {
  return (clampGain(g) / GAIN_MAX) ** (1 / CURVE);
}

/** 0dB（倍率 1）のつまみの位置。目盛りを引くときに使う。 */
export const FADER_UNITY = gainToFader(1);

/**
 * 表示。`+1.5 dB` / `0.0 dB` / `-6.0 dB` / `-∞`。小数第 1 位に丸める。
 * 丸めて 0 になる値（−0.04dB など）は符号を付けずに `0.0 dB`（ユニティに見える方が正しい）。
 * 100dB 以上下がる値は桁が増えて欄からはみ出すので、整数で出す（つまみの最下端の手前は
 * −150dB ほどまで下がる。そこで小数は意味を持たない）。
 */
export function formatDb(g: number): string {
  const db = gainToDb(g);
  if (db === -Infinity) return "-∞";
  if (db <= -99.95) return `${Math.round(db)} dB`;
  const r = Math.round(db * 10) / 10;
  if (r === 0) return "0.0 dB";
  return `${r > 0 ? "+" : ""}${r.toFixed(1)} dB`;
}

/**
 * 打った文字列 → 倍率。読めなければ null（呼び出し側は元の値に戻す）。
 * `-6` / `-6 dB` / `+1.5db` / `−6`（U+2212 の負号）/ `-inf` / `-∞` を受ける。
 * 上限を超える値は上限に丸める（`+12` は `+6.0 dB`）。
 *
 * 日本語入力が ON のまま打った形も読む（欄は `type="text"` なので IME が掛かる）。
 * NFKC で全角の数字・記号（`６` `＋` `．`）を半角に寄せ、負号に化けやすい長音記号
 * `ー`（U+30FC）・全角の `－`・数学の `−`（U+2212）・各種ダッシュを `-` に読み替える。
 */
export function parseDb(text: string): number | null {
  const s = text
    .normalize("NFKC")
    .replace(/[\u2212\u30fc\uff0d\u2010-\u2015]/g, "-")
    .trim()
    .replace(/\s*db$/i, "")
    .trim();
  if (s === "") return null;
  if (/^-\s*(∞|inf|infinity)$/i.test(s)) return 0;
  /* `Number` は "0x10" や "1e3" も読むが、dB の欄で打つ形ではないので符号つきの小数に限る。 */
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  return clampGain(dbToGain(Number(s)));
}
