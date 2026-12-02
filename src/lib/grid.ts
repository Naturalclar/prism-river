/**
 * 格子（ステップ）とテンポの共通部分。
 *
 * ドラムの格子（#54）とピアノロール（#55）で同じ刻みを使う。2つの格子 UI が
 * 別々の時間軸を持つと、並べたときに拍が合わなくなる。
 *
 * テンポはプロジェクトに 1 つだけ（#210）。正本は `Engine` が持ち、ここは値の範囲と
 * 丸めだけを決める。ドラム / 打ち込みは自分のテンポを持たず、秒に開くときに
 * プロジェクトのテンポを受け取る（#214）。小節・拍の表示は #211、スナップは #212。
 *
 * 拍子もプロジェクトに 1 つ（#219）。刻みはどの拍子でも 16 分音符（1 ステップ）で、
 * 拍子が決めるのは「何ステップで 1 拍か」「何ステップで 1 小節か」だけ。
 * テンポ（BPM）は拍子に関係なく 4 分音符の数（Logic Pro と同じ）なので、1 ステップの
 * 秒数（`stepSec`）は拍子では変わらない。6/8 でも「4 分音符 = 120」。
 *
 *   1 拍のステップ数   = 16 / 分母          （4 分 → 4、8 分 → 2、16 分 → 1、2 分 → 8）
 *   1 小節のステップ数 = 16 × 分子 / 分母    （4/4 → 16、3/4 → 12、6/8 → 12、7/8 → 14、5/4 → 20）
 *
 * 「1 小節は 16 ステップ」と決め打ちした数をほかの場所に書かない。小節の長さが
 * 要るところは `stepsPerBarOf`（か `lib/bars.ts` の `Meter`）を通す。
 */

/** 全音符 1 つぶんの 16 分音符の数。拍子とは無関係（1 小節のステップ数ではない）。 */
export const STEPS_PER_WHOLE = 16;

export const BPM_MIN = 40;
export const BPM_MAX = 240;
/** 新規プロジェクトのテンポ（#210）。Logic Pro の既定と同じ。 */
export const DEFAULT_BPM = 120;
export const BARS_MIN = 1;
export const BARS_MAX = 4;

export const clampNum = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * テンポを 40〜240 に丸める。NaN・無限大は既定の 120 に倒す（#234）。
 *
 * `Math.min` / `Math.max` は NaN をそのまま通すので、`clampNum` だけでは NaN が NaN 秒の
 * 長さになってレンダーやスケジューラに流れ、例外も出ないまま壊れる。テンポを計算で
 * 作る経路（タップ、テンポトラック、将来の自動検出）が増えたので、入口ごとに防ぐより
 * ここで守る。+∞ も 240 ではなく 120 にする: 無限大は「とても速い」ではなく計算が
 * 壊れた印で、端の値に寄せると壊れたことが見えなくなる。
 */
export function clampBpm(bpm: number): number {
  return Number.isFinite(bpm) ? clampNum(bpm, BPM_MIN, BPM_MAX) : DEFAULT_BPM;
}

/**
 * プロジェクトのテンポとして受け取れる値に直す（#210）。`clampBpm` に「数でないもの
 * （保存の読み込みで来る文字列や null）も 120 に倒す」と「小数第 2 位までにそろえる」を
 * 足したもの。小数は持てる（UI は整数刻みだが、保存やタップテンポが小数を渡しても
 * 壊れない）。浮動小数の端数が保存に残らないよう、小数第 2 位までにそろえる。
 */
export function normalizeBpm(v: unknown): number {
  if (typeof v !== "number") return DEFAULT_BPM;
  return Math.round(clampBpm(v) * 100) / 100;
}

/** 1ステップ（16分音符）の長さ（秒）。120BPM なら 0.125s。拍子では変わらない。 */
export function stepSec(bpm: number): number {
  /* BPM は 4 分音符の数で、4 分音符は 16 分 4 つ。 */
  return 60 / clampBpm(bpm) / (STEPS_PER_WHOLE / 4);
}

/**
 * `steps` ステップぶんの長さ（秒）。ドラム / 打ち込みのクリップの尺はこれちょうどにする。
 * 「ステップ数 × 1 ステップの秒」の順で掛ける: ルーラーの小節線（`lib/bars.ts` の
 * `secAt`）と同じ式なので、3/4 の 12 ステップのような 2 の累乗でない数でも
 * クリップの終わりが小節線とビット単位で一致する。
 */
export function stepsDuration(bpm: number, steps: number): number {
  return Math.max(0, Math.floor(steps)) * stepSec(bpm);
}

/* ── 拍子（#219） ─────────────────────────────────────────────────────── */

/** 拍子。`num` / `den`（3/4 なら num 3・den 4）。 */
export type TimeSig = { num: number; den: number };

export const TIME_SIG_NUM_MIN = 1;
export const TIME_SIG_NUM_MAX = 16;
/** 選べる分母。16 分より細かい刻みは格子に無いので 16 まで。 */
export const TIME_SIG_DENS = [2, 4, 8, 16] as const;
/** 新規プロジェクトと、拍子の無い古い保存の拍子。 */
export const DEFAULT_TIME_SIG: TimeSig = { num: 4, den: 4 };

export function isTimeSig(v: unknown): v is TimeSig {
  if (typeof v !== "object" || v === null) return false;
  const { num, den } = v as Record<string, unknown>;
  return (
    typeof num === "number" &&
    Number.isInteger(num) &&
    num >= TIME_SIG_NUM_MIN &&
    num <= TIME_SIG_NUM_MAX &&
    typeof den === "number" &&
    (TIME_SIG_DENS as readonly number[]).includes(den)
  );
}

/**
 * プロジェクトの拍子として受け取れる値に直す。形が違う・範囲外・選べない分母は
 * まとめて 4/4 に倒す（片方だけ丸めて 5/4 のような「誰も選んでいない拍子」を作らない）。
 * 余分な項目は落として、新しいオブジェクトで返す。
 */
export function normalizeTimeSig(v: unknown): TimeSig {
  return isTimeSig(v) ? { num: v.num, den: v.den } : { ...DEFAULT_TIME_SIG };
}

export const sameTimeSig = (a: TimeSig, b: TimeSig) => a.num === b.num && a.den === b.den;

/** 画面に出す形（`3/4`）。 */
export const timeSigLabel = (s: TimeSig) => `${s.num}/${s.den}`;

/** 1 拍（分母の音符）のステップ数。4 分 → 4、8 分 → 2、16 分 → 1、2 分 → 8。 */
export function stepsPerBeatOf(s: TimeSig): number {
  return STEPS_PER_WHOLE / s.den;
}

/** 1 小節のステップ数。4/4 → 16、3/4 → 12、6/8 → 12、7/8 → 14、5/4 → 20。 */
export function stepsPerBarOf(s: TimeSig): number {
  return s.num * stepsPerBeatOf(s);
}

/**
 * 複合拍子か（6/8・9/8・12/8・6/16 など）。分子が 3 の倍数で 3 より大きく、分母が
 * 8 か 16 のもの。3/8 は 1 小節が 1 まとまりなので単純拍子の側に置く。
 */
export function isCompound(s: TimeSig): boolean {
  return s.num > 3 && s.num % 3 === 0 && (s.den === 8 || s.den === 16);
}

/**
 * ドラム / ピアノロールの格子で、区切りを濃く描く間隔（ステップ数）。ふつうは 1 拍、
 * 複合拍子は 3 拍ぶん（6/8 は 8 分 3 つ ＝ 6 ステップごとで、3 + 3 に見える）。
 *
 * 格子の見た目とドラムのプリセットだけの話で、メトロノームとルーラーは複合拍子でも
 * 分母の音符をそのまま数える（6/8 は 8 分で 6 回）。
 */
export function groupStepsOf(s: TimeSig): number {
  return stepsPerBeatOf(s) * (isCompound(s) ? 3 : 1);
}

/* ── パターンの小節数（#219） ─────────────────────────────────────────── */

/**
 * パターン 1 つが持てるステップ数の上限。画面で選べるのは `BARS_MAX` 小節までだが、
 * 拍子を変えたときは音を消さずに小節の区切りだけ変えるので、小節数がそれを超える
 * ことがある（4/4 の 4 小節 ＝ 64 ステップは、3/4 では 6 小節）。そのぶんは通す。
 * ここは壊れた保存が何時間ぶんものレンダーを起こさないための歯止めで、4/4 の
 * 64 小節ぶん。ふつうに使っていて届く長さではない。
 */
export const PATTERN_STEPS_MAX = 1024;

/** その拍子（1 小節 `perBar` ステップ）でパターンが持てる小節数の上限。 */
export function barsLimit(perBar: number): number {
  return Math.max(BARS_MAX, Math.floor(PATTERN_STEPS_MAX / Math.max(1, perBar)));
}

/**
 * 拍子を変えたあとの小節数。パターンの `span` ステップが全部入る最小の小節数に
 * 切り上げる（4/4 の 2 小節 ＝ 32 ステップは、3/4 では 3 小節 ＝ 36 ステップ。
 * 増えた 4 ステップは空）。`BARS_MAX` を超えても切らない。
 */
export function barsToHold(span: number, perBar: number): number {
  const per = Math.max(1, perBar);
  return clampNum(Math.ceil(span / per), BARS_MIN, barsLimit(per));
}

/**
 * パターンの `span`（中身のある長さ・ステップ数）として受け取れる値に直す。
 *
 * ドラム / 打ち込みのパターンは、格子の長さ（`bars × 1 小節のステップ数`）とは別に
 * `span` を持つ。ふつうは格子の長さと同じ。拍子を変えて格子を次の小節まで伸ばした
 * ときだけ `span` の方が短く、「伸ばす前の長さ」を覚えている。これが無いと、拍子を
 * 変えるたびに切り上げた分が積み重なる: 4/4 の 2 小節を 3/4 にして 4/4 へ戻すと
 * 3 小節になり、3/4 → 6/8 と選ぶ途中の 6/4 を通っただけでも伸びてしまう。`span` から
 * 数え直せば、行って戻ると元の小節数に戻る。
 *
 * 最後の小節に掛かる範囲（`(bars - 1) × perBar` より大きく `bars × perBar` 以下）の
 * 整数だけが正当で、それ以外（無い・古い保存）は格子の長さそのものにする。
 */
export function spanOf(span: unknown, bars: number, perBar: number): number {
  const total = bars * perBar;
  return typeof span === "number" && Number.isInteger(span) && span > total - perBar && span <= total ? span : total;
}
