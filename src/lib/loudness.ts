/**
 * ラウドネス（ITU-R BS.1770-4 の Integrated LUFS）とトゥルーピークの計測（#243）。
 *
 * 書き出したミックス（レンダー済みの PCM）をオフラインで測るための純粋関数。
 * 再生中の表示（Momentary / Short-term・#261）も、K 特性の係数（`kWeightingIir`）・
 * 100ms の刻み・ゲーティング（`gatedLufs`）はここのものを使う（`liveloudness.ts`）。
 * 式を二か所に持つと、書き出しの値と再生中の値が黙ってずれる。
 *
 * チャンネルの重みは全部 1.0 で足す。BS.1770 はサラウンドの Ls / Rs だけ 1.41 倍に
 * するが、このアプリのミックスはステレオ（L / R とも 1.0）なので区別していない。
 */

export type Biquad = { b0: number; b1: number; b2: number; a1: number; a2: number };

/** 計測結果。無音や短すぎる信号では integrated / truePeak が -Infinity になる。 */
export type Loudness = {
  /** Integrated loudness（LUFS）。ゲートを通る 400ms ブロックが 1 つも無ければ -Infinity。 */
  integrated: number;
  /** トゥルーピーク（dBTP）。4 倍オーバーサンプリングで求めたサンプル間のピーク。 */
  truePeak: number;
  /** サンプルピーク（dBFS）。トゥルーピークとの差がサンプル間ピークの大きさ。 */
  samplePeak: number;
};

/* K 特性フィルタの元になるアナログ特性。BS.1770 の表は 48kHz の係数しか載せて
   いないので、その係数を逆算したこの値（libebur128 / pyloudnorm と同じ）から
   双一次変換で組み直す。48kHz の係数を 44.1kHz にそのまま使うと、シェルフの
   折れ点が 1.68kHz → 1.55kHz にずれ、測った値が信号の帯域次第で狂う。 */
const SHELF_HZ = 1681.974450955533;
const SHELF_DB = 3.999843853973347;
const SHELF_Q = 0.7071752369554196;
const HPF_HZ = 38.13547087602444;
const HPF_Q = 0.5003270373238773;

/** ゲーティングブロックは 400ms、75% 重ねるので 100ms ずつ進む。 */
export const STEP_SEC = 0.1;
const STEPS_PER_BLOCK = 4;
/** Momentary は 400ms（＝ゲーティングブロック 1 つ）、Short-term は 3 秒の窓（EBU R128）。 */
export const MOMENTARY_STEPS = STEPS_PER_BLOCK;
export const SHORT_TERM_STEPS = 30;
const ABSOLUTE_GATE_LUFS = -70;
const RELATIVE_GATE_LU = -10;
/** 1kHz の正弦波で K 特性のゲイン（+0.691dB）を打ち消すための規格の定数。 */
const OFFSET_DB = -0.691;

/** K 特性の 2 段（1 段目: 頭部の影響を模した高域シェルフ、2 段目: 低域を落とす RLB ハイパス）。 */
export function kWeighting(sampleRate: number): [Biquad, Biquad] {
  const vh = 10 ** (SHELF_DB / 20);
  const vb = vh ** 0.4996667741545416;
  const k1 = Math.tan((Math.PI * SHELF_HZ) / sampleRate);
  const d1 = 1 + k1 / SHELF_Q + k1 * k1;
  const shelf: Biquad = {
    b0: (vh + (vb * k1) / SHELF_Q + k1 * k1) / d1,
    b1: (2 * (k1 * k1 - vh)) / d1,
    b2: (vh - (vb * k1) / SHELF_Q + k1 * k1) / d1,
    a1: (2 * (k1 * k1 - 1)) / d1,
    a2: (1 - k1 / SHELF_Q + k1 * k1) / d1,
  };
  const k2 = Math.tan((Math.PI * HPF_HZ) / sampleRate);
  const d2 = 1 + k2 / HPF_Q + k2 * k2;
  /* 規格の表どおり、ハイパスの分子は正規化せず 1, -2, 1 のまま（通過域のゲインが
     わずかに 1 を超えるぶんは OFFSET_DB の側に織り込まれている）。 */
  const hpf: Biquad = {
    b0: 1,
    b1: -2,
    b2: 1,
    a1: (2 * (k2 * k2 - 1)) / d2,
    a2: (1 - k2 / HPF_Q + k2 * k2) / d2,
  };
  return [shelf, hpf];
}

/**
 * K 特性の 2 段を `IIRFilterNode` に渡す形（分子 / 分母の係数列）にしたもの（#261）。
 * 再生中の計測はこれでノードを組む。`BiquadFilterNode` だと近似になる: Web Audio の
 * highshelf は Q を取らず中点のゲインも固定（√A）で、highpass は通過域を 1 に正規化する
 * ので、規格の値をそのまま渡すと 48kHz で 1.5kHz 付近が 0.49dB、1kHz でも 0.26dB ずれる
 * （パラメータを当てはめ直せば 0.04dB まで寄るが、一致はしない）。`IIRFilterNode` なら
 * この係数がそのまま通って一致する（PR #293 の説明）。
 */
export function kWeightingIir(sampleRate: number): { feedforward: number[]; feedback: number[] }[] {
  return kWeighting(sampleRate).map((q) => ({ feedforward: [q.b0, q.b1, q.b2], feedback: [1, q.a1, q.a2] }));
}

/** 100ms の刻みのサンプル数。オフラインと再生中で同じ値を使う。 */
export function stepFrames(sampleRate: number): number {
  return Math.max(1, Math.round(sampleRate * STEP_SEC));
}

/**
 * K 特性を掛けたあとの 100ms ごとのエネルギー（全チャンネルの二乗和）。
 * 400ms ブロックは 100ms 刻みで重なるので、100ms ぶんを先に畳んでおけば
 * 各ブロックは 4 つ足すだけで済み、サンプルを 4 回なめ直さなくてよい。
 */
export function stepEnergies(channels: readonly Float32Array[], sampleRate: number): { sums: Float64Array; step: number } {
  const step = stepFrames(sampleRate);
  const frames = channels.reduce((n, c) => Math.min(n, c.length), Infinity);
  const steps = Number.isFinite(frames) ? Math.floor(frames / step) : 0;
  const sums = new Float64Array(steps);
  const [s, h] = kWeighting(sampleRate);
  for (const ch of channels) {
    /* 転置直接形 II。状態は 64bit のまま持つ（ハイパスの極が単位円のすぐ内側に
       あるので、Float32 に落とすと低域の誤差が溜まる）。 */
    let s1 = 0;
    let s2 = 0;
    let h1 = 0;
    let h2 = 0;
    let i = 0;
    for (let j = 0; j < steps; j++) {
      let acc = 0;
      for (const end = i + step; i < end; i++) {
        const x = ch[i];
        const y = s.b0 * x + s1;
        s1 = s.b1 * x - s.a1 * y + s2;
        s2 = s.b2 * x - s.a2 * y;
        const z = h.b0 * y + h1;
        h1 = h.b1 * y - h.a1 * z + h2;
        h2 = h.b2 * y - h.a2 * z;
        acc += z * z;
      }
      sums[j] += acc;
    }
  }
  return { sums, step };
}

const toLufs = (meanSquare: number) => OFFSET_DB + 10 * Math.log10(meanSquare);

/** 平均二乗（K 特性を掛け、チャンネルを足したもの）→ LUFS。0 は -Infinity。 */
export function meanSquareLufs(meanSquare: number): number {
  return meanSquare > 0 ? toLufs(meanSquare) : -Infinity;
}

/**
 * Integrated loudness（LUFS）。400ms ブロックの平均二乗を、絶対ゲート（-70 LUFS）と
 * 相対ゲート（絶対ゲートを通ったブロックの平均から -10 LU）の 2 段でふるってから平均する。
 * 無音や曲間が平均を引き下げないようにするための仕組み。
 */
export function integratedLufs(channels: readonly Float32Array[], sampleRate: number): number {
  const { sums, step } = stepEnergies(channels, sampleRate);
  const n = sums.length - STEPS_PER_BLOCK + 1;
  if (n <= 0) return -Infinity;
  const blocks = new Float64Array(n);
  const per = step * STEPS_PER_BLOCK;
  for (let j = 0; j < n; j++) {
    let e = 0;
    for (let k = 0; k < STEPS_PER_BLOCK; k++) e += sums[j + k];
    blocks[j] = e / per;
  }
  return gatedLufs(blocks);
}

/**
 * 400ms ブロックの平均二乗の列から、ゲーティングを掛けた Integrated loudness（LUFS）。
 * 絶対ゲート（-70 LUFS）と相対ゲート（絶対ゲートを通ったブロックの平均から -10 LU）の
 * 2 段でふるってから平均する。通るブロックが無ければ -Infinity。
 * オフライン（`integratedLufs`）と再生中の累計（#261）の両方がここを通る。
 */
export function gatedLufs(blocks: ArrayLike<number>): number {
  const absolute = 10 ** ((ABSOLUTE_GATE_LUFS - OFFSET_DB) / 10);
  const mean = (floor: number) => {
    let total = 0;
    let count = 0;
    for (let i = 0; i < blocks.length; i++) {
      const z = blocks[i];
      if (z > floor) {
        total += z;
        count++;
      }
    }
    return count ? total / count : 0;
  };
  const gated = mean(absolute);
  if (gated === 0) return -Infinity;
  /* 相対ゲートは絶対ゲートより下がらない（静かな曲でも -70 LUFS 未満は数えない）。 */
  const relative = Math.max(absolute, gated * 10 ** (RELATIVE_GATE_LU / 10));
  const result = mean(relative);
  return result ? toLufs(result) : -Infinity;
}

/* トゥルーピーク用の補間フィルタ。4 倍に上げ、元のサンプルの間の 3 点（1/4, 2/4, 3/4）を
   それぞれ前後 12 サンプルから求める（BS.1770 Annex 2 と同じ 48 タップ相当）。
   係数は規格の表を写さず、Kaiser 窓を掛けた sinc から作る。
   β=5 は**補間フィルタのゲイン**の釣り合いで選んだ: 0.35fs まで ±0.04dB、0.4fs
   （44.1kHz なら 17.6kHz）で -0.65dB。窓をきつくすると通過域の誤差は消えるが
   0.4fs で -1.4dB（β=7）まで落ち、高域のピークを低く読む。

   読み値の誤差はこれとは別に、4 倍の格子の粗さぶんがある（山が補間点の間に
   落ちると届かない。BS.1770 の 4 倍方式そのものの限界）。0dBTP の正弦波を位相を
   変えながら読むと、両方を合わせて最悪 fs/4 で -0.16dB、fs/3 で -0.27dB、0.4fs で
   -0.44dB 低く読む。高く読む側は +0.04dB まで。0.4fs より上は保証しない。 */
const OVERSAMPLE = 4;
const TAPS = 12;
const KAISER_BETA = 5;

/** 第 1 種 0 次変形ベッセル関数（Kaiser 窓用）。級数は 1e-12 まで足せば倍精度で足りる。 */
function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; term > sum * 1e-12; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

/** 位相 p（1〜3）ごとの TAPS 個の係数。taps[p-1][k] は x[n - TAPS/2 + 1 + k] に掛かる。 */
function interpolationTaps(): Float64Array[] {
  const half = TAPS / 2;
  const out: Float64Array[] = [];
  for (let p = 1; p < OVERSAMPLE; p++) {
    const frac = p / OVERSAMPLE;
    const taps = new Float64Array(TAPS);
    let dc = 0;
    for (let k = 0; k < TAPS; k++) {
      /* 補間点 n + frac から見た、サンプル n - half + 1 + k までの距離。 */
      const t = k - half + 1 - frac;
      const r = t / half;
      const window = besselI0(KAISER_BETA * Math.sqrt(Math.max(0, 1 - r * r))) / besselI0(KAISER_BETA);
      taps[k] = (Math.sin(Math.PI * t) / (Math.PI * t)) * window;
      dc += taps[k];
    }
    /* 直流ゲインを 1 にそろえる（窓で切ったぶん位相ごとにわずかにずれる）。 */
    for (let k = 0; k < TAPS; k++) taps[k] /= dc;
    out.push(taps);
  }
  return out;
}

const PHASES = interpolationTaps();

const toDb = (amp: number) => (amp > 0 ? 20 * Math.log10(amp) : -Infinity);

/** サンプルの絶対値の最大（線形）。 */
function samplePeakLinear(channels: readonly Float32Array[]): number {
  let peak = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const v = Math.abs(ch[i]);
      if (v > peak) peak = v;
    }
  }
  return peak;
}

/**
 * トゥルーピーク（線形）。DA 変換後の波形はサンプルの間でサンプル値より高く
 * 振れることがあり、そこでクリップする。4 倍に補間した点も含めた最大値を返す。
 *
 * バッファの外は**端のサンプルの値が続く**ものとして扱い、補間するのは最初の
 * サンプルから最後のサンプルまでの間だけ。外を 0 で埋めると、波形の途中で切れた
 * 信号（選択範囲の書き出しで音の途中を切ったとき）は端に段差ができ、その段差の
 * 行き過ぎをピークとして読んでしまう（-6dBFS・110Hz の正弦波を山で切ると
 * -5.0dBTP と、1dB 高く出ていた）。測りたいのはミックスの中身のピークで、
 * 切り口のクリックではないので、段差を作らない側に倒してある。
 */
function truePeakLinear(channels: readonly Float32Array[]): number {
  const half = TAPS / 2;
  let peak = samplePeakLinear(channels);
  for (const ch of channels) {
    const n = ch.length;
    if (n < 2) continue;
    const first = ch[0];
    const last = ch[n - 1];
    /* i と i+1 の間の 3 点を求める。窓が端からはみ出す所（頭と尻の half サンプル）
       だけ添字を見て、大半を占める中ほどは分岐なしで回す。 */
    for (let i = 0; i < n - 1; i++) {
      const from = i - half + 1;
      const inside = from >= 0 && from + TAPS <= n;
      for (const taps of PHASES) {
        let acc = 0;
        if (inside) {
          for (let k = 0; k < TAPS; k++) acc += ch[from + k] * taps[k];
        } else {
          for (let k = 0; k < TAPS; k++) {
            const at = from + k;
            acc += (at < 0 ? first : at >= n ? last : ch[at]) * taps[k];
          }
        }
        const v = Math.abs(acc);
        if (v > peak) peak = v;
      }
    }
  }
  return peak;
}

/** トゥルーピーク（dBTP）。無音は -Infinity。 */
export function truePeakDb(channels: readonly Float32Array[]): number {
  return toDb(truePeakLinear(channels));
}

/** サンプルピーク（dBFS）。無音は -Infinity。 */
export function samplePeakDb(channels: readonly Float32Array[]): number {
  return toDb(samplePeakLinear(channels));
}

export function measureLoudness(channels: readonly Float32Array[], sampleRate: number): Loudness {
  return {
    integrated: integratedLufs(channels, sampleRate),
    truePeak: truePeakDb(channels),
    samplePeak: samplePeakDb(channels),
  };
}

/**
 * ログ用の表記（`-14.2 LUFS / TP -0.8 dBTP`）。測れなかった側は理由を言葉で出す——
 * `-Infinity LUFS` と出しても、無音なのか壊れたのか分からない。
 */
export function formatLoudness(l: Loudness): string {
  const peak = Number.isFinite(l.truePeak) ? `TP ${l.truePeak.toFixed(1)} dBTP` : "TP なし（無音）";
  /* 0.4 秒に満たないか、全ブロックが -70 LUFS 未満。どちらも規格上「測定値なし」。 */
  const lufs = Number.isFinite(l.integrated) ? `${l.integrated.toFixed(1)} LUFS` : "LUFS は測定不能（無音か 0.4 秒未満）";
  return `${lufs} / ${peak}`;
}

/**
 * 0dB を超えているときの一言。超えていなければ空文字。
 *
 * サンプルそのものが 0dBFS を超えていれば、WAV（16bit 整数）には収まらず頭が潰れる。
 * その場合、降りてきたファイルのピークはここで測った値より低い。サンプルは収まって
 * いてサンプルの間だけ超えているなら、ファイルは無傷で、歪むのは再生側。
 */
export function overshootNote(l: Loudness): string {
  if (l.samplePeak > 0) {
    return `サンプルピークが 0 dBFS を超えています（+${l.samplePeak.toFixed(1)} dB）— WAV では 0 dBFS で頭が潰れます。`;
  }
  if (l.truePeak > 0) {
    return "サンプルの間のピークが 0 dBTP を超えています — 再生側や圧縮後に歪むことがあります。";
  }
  return "";
}
