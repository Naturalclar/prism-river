import { measure, type MeterLevel } from "../lib/meter";

/**
 * レベルメーターの取り出し口（#242）。計算は `lib/meter.ts` の純粋関数で、ここは
 * 「どのノードの出口に `AnalyserNode` を付け、どう読むか」だけを持つ。
 *
 * 窓は 1024 サンプル（44.1kHz で約 23ms）。60fps の 1 フレーム（約 16.7ms）より長いので、
 * フレームごとに読めば窓どうしが重なり、ピークを取りこぼさない。256（約 5.8ms）だと
 * フレームの 2/3 を見ていないことになり、瞬間的なクリップを見逃す。rAF が間引かれる
 * （タブが裏に回った・フレームが落ちた）間のピークは、どちらにしても見えない。
 */
export const METER_FFT = 1024;

export function meterAnalyser(ctx: BaseAudioContext): AnalyserNode {
  const a = ctx.createAnalyser();
  a.fftSize = METER_FFT;
  return a;
}

/* 読み出し用のバッファはアナライザごとに 1 つ。毎フレーム確保しない。 */
const bufs = new WeakMap<AnalyserNode, Float32Array<ArrayBuffer>>();

/**
 * アナライザの今の窓のピークと RMS（線形）。8bit の `getByteTimeDomainData` は
 * ±1.0 に切り詰められて 0dBFS 超えが見えず、下も約 −42dB までしか分解できないので使わない。
 */
export function readAnalyser(node: AnalyserNode): MeterLevel {
  let buf = bufs.get(node);
  if (!buf || buf.length !== node.fftSize) {
    buf = new Float32Array(node.fftSize);
    bufs.set(node, buf);
  }
  node.getFloatTimeDomainData(buf);
  return measure(buf);
}

/**
 * ノードの出口に付ける、音を通さない枝。`AnalyserNode` は出力をどこにも繋がなくても
 * 入力を読める（録音の入力レベルと同じ使い方）ので、ミックスの経路には何も挟まらない。
 *
 * 枝は**最初に読まれたとき**に作る。メーターを表示していないトラック（ヘッダ列を畳んで
 * いる間など）にはノードが増えず、トラックを作る側（`Engine.push()`）も枝を知らなくて済む。
 *
 * 1 トラックにつきアナライザは 1 つで、ステレオは `AnalyserNode` の仕様どおり
 * (L+R)/2 のモノラルに畳んでから読む。左右どちらかに振り切ったトラックは、実際の
 * チャンネルの振幅より最大 6dB 低く出る。L/R を別々に読むのはマスターだけ。
 */
export class MeterTaps {
  private taps = new WeakMap<AudioNode, AnalyserNode>();

  read(src: AudioNode): MeterLevel {
    let tap = this.taps.get(src);
    if (!tap) {
      tap = meterAnalyser(src.context);
      src.connect(tap);
      this.taps.set(src, tap);
    }
    return readAnalyser(tap);
  }

  /**
   * `src.disconnect()`（引数なし）は枝ごと外すので、繋ぎ直したあとに呼ぶ。
   * まだ枝を作っていないノードには何もしない。
   */
  reattach(src: AudioNode): void {
    const tap = this.taps.get(src);
    if (tap) src.connect(tap);
  }
}
