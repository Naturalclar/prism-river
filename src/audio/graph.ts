import { clampFades, rampSegment, type Ramp } from "../lib/fade";
import { dbToGain, fxIsFlat, type FxItem } from "../lib/fx";

/* EQ の固定周波数。まずは3バンドで十分（低棚 / ピーキング / 高棚）。 */
export const EQ_LOW_HZ = 200;
export const EQ_MID_HZ = 1000;
export const EQ_MID_Q = 1.0;
export const EQ_HIGH_HZ = 4000;

export function makeBiquad(
  ctx: BaseAudioContext,
  type: BiquadFilterType,
  freq: number,
  gain: number,
): BiquadFilterNode {
  const b = ctx.createBiquadFilter();
  b.type = type;
  b.frequency.value = freq;
  b.gain.value = gain;
  if (type === "peaking") b.Q.value = EQ_MID_Q;
  return b;
}

export const ROOM_SECONDS = 0.42;
const impulses = new WeakMap<BaseAudioContext, AudioBuffer>();

/** A fixed mono room response keeps stereo placement and renders repeatable. */
function roomImpulse(ctx: BaseAudioContext): AudioBuffer {
  const cached = impulses.get(ctx);
  if (cached) return cached;
  const ir = ctx.createBuffer(1, Math.ceil(ROOM_SECONDS * ctx.sampleRate), ctx.sampleRate);
  const samples = ir.getChannelData(0);
  let seed = 419;
  for (let i = Math.round(0.012 * ctx.sampleRate); i < samples.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const seconds = i / ctx.sampleRate;
    samples[i] = (seed / 2147483648 - 1) * Math.exp(-16 * seconds) * 0.023 * Math.sqrt(44100 / ctx.sampleRate);
  }
  for (const [time, gain] of [[0.015, 0.32], [0.027, -0.21], [0.041, 0.15]]) {
    samples[Math.round(time * ctx.sampleRate)] += gain;
  }
  impulses.set(ctx, ir);
  return ir;
}

/** 既存のドライ経路と並列。切断すると、直前の再生の残響もそこで止まる。 */
export function connectRoom(ctx: BaseAudioContext, from: AudioNode, to: AudioNode, amount: number) {
  const convolver = ctx.createConvolver();
  convolver.normalize = false;
  convolver.buffer = roomImpulse(ctx);
  const wet = ctx.createGain();
  wet.gain.value = amount;
  from.connect(convolver);
  convolver.connect(wet);
  wet.connect(to);
  return {
    gain: wet.gain,
    disconnect() {
      from.disconnect(convolver);
      convolver.disconnect();
      wet.disconnect();
    },
  };
}

/**
 * エフェクト 1 つぶんのノード。`input` から `output` までの中の配線は作ったときに
 * 済ませてあり、繋ぎ替えで触るのは外側（前後の要素との間）だけ。
 */
export type FxUnit = {
  /** どの種類のノードか。同じ id でも種類が違えば使い回さない（`insertFxChain`）。 */
  type: FxItem["type"];
  input: AudioNode;
  output: AudioNode;
  /** データの値をノードへ写す。値を書くだけで、繋ぎ直さない（再生中でも途切れない）。 */
  set(item: FxItem): void;
  /** いまのゲインリダクション（dB）。コンプだけが持つ（#247）。画面が毎フレーム読む。 */
  reduction?(): number;
};

export function makeFxUnit(ctx: BaseAudioContext, item: FxItem): FxUnit {
  switch (item.type) {
    case "eq3": {
      const low = makeBiquad(ctx, "lowshelf", EQ_LOW_HZ, item.params.low);
      const mid = makeBiquad(ctx, "peaking", EQ_MID_HZ, item.params.mid);
      const high = makeBiquad(ctx, "highshelf", EQ_HIGH_HZ, item.params.high);
      low.connect(mid);
      mid.connect(high);
      return {
        type: "eq3",
        input: low,
        output: high,
        set(x) {
          if (x.type !== "eq3") return;
          low.gain.value = x.params.low;
          mid.gain.value = x.params.mid;
          high.gain.value = x.params.high;
        },
      };
    }
    case "comp": {
      /* メイクアップ（#247）はコンプの直後の GainNode。ユニットの中に入れておくので、
         コンプが OFF（ユニットごと線から外れる）ならメイクアップも効かず、再生と書き出しの
         両方に insertFxChain の配線のまま乗る。0dB でも挟んだまま（倍率 1 は素通しで、
         動かした瞬間に繋ぎ直すとプチっと言う）。 */
      const c = ctx.createDynamicsCompressor();
      const makeup = ctx.createGain();
      c.connect(makeup);
      const unit: FxUnit = {
        type: "comp",
        input: c,
        output: makeup,
        set(x) {
          if (x.type !== "comp") return;
          c.threshold.value = x.params.threshold;
          c.ratio.value = x.params.ratio;
          c.attack.value = x.params.attack;
          c.release.value = x.params.release;
          c.knee.value = x.params.knee;
          makeup.gain.value = dbToGain(x.params.makeup);
        },
        reduction: () => c.reduction,
      };
      unit.set(item);
      return unit;
    }
    default: {
      /* 種類を足して、ここを書き忘れると型エラーになる（別の種類のノードが黙って鳴らないように）。 */
      const unknown: never = item;
      throw new Error(`未対応のエフェクト: ${JSON.stringify(unknown)}`);
    }
  }
}

/** `insertFxChain` が張った配線。`tail` は `output` の直前のノード（Room の取り出し口）。 */
export type FxWiring = {
  tail: AudioNode;
  /** 自分が張った線だけを外す。`input` / `output` のほかの接続（メーターなど）には触らない。 */
  disconnect(): void;
};

/**
 * `input` と `output` の間に、エフェクトの配列を並び順に挿す（#260）。
 * リアルタイムとオフライン（`bounce.ts`）の両方がこれで組む——別々に書くと、
 * 片方だけ直して再生と書き出しの音がずれる。トラックに限らず、入力と出力の
 * ノードさえあれば呼べる（バス #244・マスター #245・リターン #250）。
 *
 * OFF の要素は線ごと外す（素通しを保証する）。配列が空、または全部 OFF なら
 * `input → output` を直に繋ぐ。
 *
 * - `units`: 「要素の id → ノード」の対応。渡すと、あるものは使い回し、無いものは
 *   作って入れ、配列から消えた id は捨てる。**id が同じでも種類が違えば作り直す**
 *   （読み込んだ配列の id が、いま持っているノードの id とたまたま重なることがある。
 *   使い回すと画面と書き出しはコンプなのに再生だけ EQ、のようにずれる）。
 *   リアルタイム側が持ち続けて、
 *   パラメータは `units.get(id).set(item)` で直に動かす。繋ぎ直しが要るのは
 *   ON / OFF・追加・削除・並べ替えのときだけ
 * - `keepFlat`: 素通しの設定（EQ の全バンド 0dB）も挟んだままにする。リアルタイム側は
 *   これを立てる——0dB から動かした瞬間に繋ぎ直すと、再生中にプチっと言う。
 *   オフライン側は立てず、効かないノードを省く
 */
export function insertFxChain(
  ctx: BaseAudioContext,
  input: AudioNode,
  output: AudioNode,
  chain: readonly FxItem[],
  opts: { units?: Map<string, FxUnit>; keepFlat?: boolean } = {},
): FxWiring {
  const units = opts.units ?? new Map<string, FxUnit>();
  for (const id of units.keys()) {
    if (!chain.some((x) => x.id === id)) units.delete(id);
  }
  const links: [AudioNode, AudioNode][] = [];
  let tail = input;
  for (const item of chain) {
    if (!item.on || (!opts.keepFlat && fxIsFlat(item))) continue;
    let unit = units.get(item.id);
    if (unit && unit.type === item.type) {
      unit.set(item);
    } else {
      unit = makeFxUnit(ctx, item);
      units.set(item.id, unit);
    }
    links.push([tail, unit.input]);
    tail = unit.output;
  }
  links.push([tail, output]);
  for (const [from, to] of links) from.connect(to);
  return {
    tail,
    disconnect() {
      for (const [from, to] of links) {
        try {
          from.disconnect(to);
        } catch {
          /* 既に切れているだけなので無視してよい */
        }
      }
    },
  };
}

/**
 * フェードのランプを AudioParam に張る。`clip0` はクリップ先頭のコンテキスト
 * 時刻で、途中から再生するときは負や過去になり得る（rampSegment が現在値を
 * 保って張り直す）。オンライン・オフラインの両コンテキストで同じに使う。
 */
export function scheduleFades(
  p: AudioParam,
  clip0: number,
  eff: number,
  fadeIn: number,
  fadeOut: number,
): void {
  const { fi, fo } = clampFades(eff, fadeIn, fadeOut);
  const segs: (Ramp | null)[] = [];
  if (fi > 0) segs.push(rampSegment(clip0, 0, clip0 + fi, 1));
  if (fo > 0) segs.push(rampSegment(clip0 + eff - fo, 1, clip0 + eff, 0));
  for (const s of segs) {
    if (!s) continue;
    p.setValueAtTime(s.v0, s.t0);
    p.linearRampToValueAtTime(s.v1, s.t1);
  }
}
