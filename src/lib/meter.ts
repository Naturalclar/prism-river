/**
 * レベルメーターの計算（#242）。サンプル列 → ピーク / RMS、dBFS への換算、
 * 目盛り上の位置、ピークホールド。DOM にも Web Audio にも依存しない。
 *
 * 値の単位は 2 つある。`MeterLevel` は**線形の振幅**（1.0 がフルスケール）で、
 * `AnalyserNode.getFloatTimeDomainData` の窓をそのまま畳んだもの。表示は dBFS に
 * 直してから `meterPos()` で目盛りへ載せる。
 */

/** 目盛りの下端と上端（dBFS）。0dBFS を超えたぶんも +6dB までは振れる。 */
export const METER_MIN_DB = -60;
export const METER_MAX_DB = 6;

/** 目盛りを打つ位置（dBFS）。 */
export const METER_TICKS = [0, -6, -12, -24, -48] as const;

/** ピークホールドの線を残す時間（ms）。 */
export const PEAK_HOLD_MS = 1500;

/**
 * 1 回に読む窓の長さ（秒）の下限。メーターはフレームごとにしか読めないので、窓が
 * フレームの間隔より短いと、読んでいない時間のピーク（クリップ）を見逃す。60fps の
 * 1 フレームは約 16.7ms、30fps でも約 33ms なので、50ms あれば 2 フレーム続けて
 * 落ちない限り窓どうしが重なる。
 */
export const METER_WINDOW_SEC = 0.05;

/** RMS を取る長さ（秒）。窓全体で取ると帯の動きが鈍るので、末尾のこのぶんだけで取る。 */
export const METER_RMS_SEC = 0.02;

/** `AnalyserNode.fftSize` に入れられる範囲。 */
const FFT_MIN = 32;
const FFT_MAX = 32768;

/**
 * 窓のサンプル数。`METER_WINDOW_SEC` 以上になる最小の 2 の冪（`fftSize` は 2 の冪しか
 * 取れない）。サンプル数を固定にすると、サンプルレートが高い出力デバイス（96kHz の
 * オーディオインターフェースなど）で窓が時間として短くなる。44.1 / 48kHz で 4096
 * （約 93 / 85ms）、96kHz で 8192（約 85ms）。
 */
export function meterWindow(sampleRate: number): number {
  let n = FFT_MIN;
  while (n < FFT_MAX && n < sampleRate * METER_WINDOW_SEC) n *= 2;
  return n;
}

/** RMS を取る末尾のサンプル数。窓より長くはしない。 */
export function rmsTail(sampleRate: number, window: number): number {
  return Math.max(1, Math.min(window, Math.round(sampleRate * METER_RMS_SEC)));
}

export type MeterLevel = {
  /** 窓の中の絶対値の最大（線形）。 */
  peak: number;
  /** 窓の末尾の実効値（線形）。 */
  rms: number;
};

export const SILENT: MeterLevel = { peak: 0, rms: 0 };

/**
 * サンプル列（−1〜+1 が定格。超えてもよい）のピークと RMS。空なら無音。
 *
 * ピークは列の全体から取る（クリップを見逃さないために窓を長く取っている）。
 * RMS は末尾の `tail` サンプルだけで取る——省けば全体。列は古い順に並んでいる前提で、
 * 末尾がいちばん新しい音。
 */
export function measure(samples: ArrayLike<number>, tail = samples.length): MeterLevel {
  const n = samples.length;
  if (!n) return SILENT;
  const from = Math.max(0, n - Math.max(1, Math.floor(tail)));
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
    if (i >= from) sum += v * v;
  }
  return { peak, rms: Math.sqrt(sum / (n - from)) };
}

/**
 * L と R を 1 本の帯に出すときの値（#275）。ピークも RMS も大きいほうを取る。
 *
 * (L+R)/2 に畳むと位相しだいで低く出る（片側に振り切ったモノラルで −6dB、逆相なら 0）。
 * 大きいほうを取れば、どちらか片方でも 0dBFS を超えたらクリップとして数えられる——
 * 書き出しは L / R を別々に 16bit へ丸めるので、片側だけでも潰れる。
 */
export function louder(l: MeterLevel, r: MeterLevel): MeterLevel {
  return { peak: Math.max(l.peak, r.peak), rms: Math.max(l.rms, r.rms) };
}

/** 線形の振幅 → dBFS。0 以下（と NaN）は −∞。 */
export function toDb(v: number): number {
  return v > 0 ? 20 * Math.log10(v) : -Infinity;
}

/**
 * dBFS → 目盛り上の位置（0〜1）。dB に対して直線＝振幅に対して対数。
 * 下端より小さければ 0、上端より大きければ 1 に張り付く。
 */
export function meterPos(db: number): number {
  if (!(db > METER_MIN_DB)) return 0;
  if (db >= METER_MAX_DB) return 1;
  return (db - METER_MIN_DB) / (METER_MAX_DB - METER_MIN_DB);
}

/**
 * 0dBFS を超えたか。ちょうどフルスケール（1.0）はまだ歪まないので数えない。
 * 16bit へ丸める書き出しで頭が潰れるのは、これを超えたぶん。
 */
export function isClip(peak: number): boolean {
  return peak > 1;
}

/** 表示用の dB 値（`-3.2` / `+1.5` / `0.0`）。目盛りの下端より小さければ `-∞`。 */
export function formatDb(db: number): string {
  if (!(db > METER_MIN_DB)) return "-∞";
  const r = Math.round(db * 10) / 10;
  if (r === 0) return "0.0";
  return `${r > 0 ? "+" : ""}${r.toFixed(1)}`;
}

/** ピークホールドの状態。`db` は残している値、`at` はそれを取った時刻（ms）。 */
export type PeakHold = { db: number; at: number };

export const NO_HOLD: PeakHold = { db: -Infinity, at: 0 };

/**
 * ピークホールドを 1 フレーム進める。今の値が残している値以上なら入れ替え、
 * 下回っていても `holdMs` の間は残す。期限が来たら今の値まで落とす
 * （ゆっくり下げる演出は入れていない——線が嘘の値を指す時間を作らない）。
 */
export function holdPeak(prev: PeakHold, db: number, now: number, holdMs = PEAK_HOLD_MS): PeakHold {
  if (db >= prev.db || now - prev.at >= holdMs) return { db, at: now };
  return prev;
}
