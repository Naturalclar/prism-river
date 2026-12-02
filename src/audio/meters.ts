import { louder, measure, meterWindow, rmsTail, type MeterLevel } from "../lib/meter";

/**
 * レベルメーターの取り出し口（#242）。計算は `lib/meter.ts` の純粋関数で、ここは
 * 「どのノードの出口に `AnalyserNode` を付け、どう読むか」だけを持つ。
 *
 * 窓の長さは**時間で決める**（`meterWindow()`。50ms 以上＝44.1 / 48kHz で 4096 サンプル、
 * 96kHz で 8192 サンプル）。メーターは rAF のフレームごとにしか読めないので、窓が
 * フレームの間隔より長ければ窓どうしが重なり、間のピークも拾える。サンプル数を
 * 固定（1024）にしていたときは、96kHz のコンテキストで窓が約 10.7ms になり、毎フレーム
 * 1/3 を見ていなかった。
 *
 * それでも取りこぼす条件は残る: フレームの間隔が窓（約 85〜93ms）を超えたとき
 * （重い処理でフレームが続けて落ちた）と、タブが裏に回って rAF が止まっている間。
 * その間に 0dBFS を超えても、クリップの印は点かない。フレームに依らない検出は
 * AudioWorklet でピークを取る作りになる（別 Issue）。
 */
export function meterAnalyser(ctx: BaseAudioContext): AnalyserNode {
  const a = ctx.createAnalyser();
  a.fftSize = meterWindow(ctx.sampleRate);
  return a;
}

/* 読み出し用のバッファはアナライザごとに 1 つ。毎フレーム確保しない。 */
const bufs = new WeakMap<AnalyserNode, Float32Array<ArrayBuffer>>();

/**
 * アナライザの今の窓のピークと RMS（線形）。ピークは窓全体、RMS は末尾の約 20ms から
 * 取る（窓を長くしても帯の動きが鈍らないように）。8bit の `getByteTimeDomainData` は
 * ±1.0 に切り詰められて 0dBFS 超えが見えず、下も約 −42dB までしか分解できないので使わない。
 *
 * 録音の入力（`recorder.ts` のアナライザ）は窓が 256 サンプルのままなので、こちらは
 * フレームの間を見ていない。「入っているか」を見る用途には足りる。
 */
export function readAnalyser(node: AnalyserNode): MeterLevel {
  let buf = bufs.get(node);
  if (!buf || buf.length !== node.fftSize) {
    buf = new Float32Array(node.fftSize);
    bufs.set(node, buf);
  }
  node.getFloatTimeDomainData(buf);
  return measure(buf, rmsTail(node.context.sampleRate, buf.length));
}

/**
 * ノードの出口に付ける、音を通さない枝。`AnalyserNode` は出力をどこにも繋がなくても
 * 入力を読める（録音の入力レベルと同じ使い方）ので、ミックスの経路には何も挟まらない。
 *
 * 枝は**最初に読まれたとき**に作る。メーターを表示していないトラック（ヘッダ列を畳んで
 * いる間など）にはノードが増えず、トラックを作る側（`Engine.push()`）も枝を知らなくて済む。
 *
 * 枝は `ChannelSplitterNode` で L と R に分け、アナライザを 1 つずつ付ける（マスターと
 * 同じ作り。#275）。`AnalyserNode` にステレオを直に入れると (L+R)/2 のモノラルに畳まれ、
 * 片側に振り切ったモノラルで −6dB、L と R が逆相なら 0 と、位相しだいで低く出ていた。
 * 返す値は L と R の大きいほう（`louder()`）なので、片側だけ 0dBFS を超えても
 * クリップの印が点く。モノラルの出口（何も繋がっていないバス）はスプリッタが R を
 * 無音として扱うので、L の値がそのまま出る。
 *
 * アナライザは 1 本につき 2 つになる（負荷は README の計測節）。
 */
type Tap = { split: ChannelSplitterNode; L: AnalyserNode; R: AnalyserNode };

export class MeterTaps {
  private taps = new WeakMap<AudioNode, Tap>();

  read(src: AudioNode): MeterLevel {
    let tap = this.taps.get(src);
    if (!tap) {
      const ctx = src.context;
      tap = { split: ctx.createChannelSplitter(2), L: meterAnalyser(ctx), R: meterAnalyser(ctx) };
      tap.split.connect(tap.L, 0);
      tap.split.connect(tap.R, 1);
      src.connect(tap.split);
      this.taps.set(src, tap);
    }
    return louder(readAnalyser(tap.L), readAnalyser(tap.R));
  }

  /**
   * `src.disconnect()`（引数なし）は枝ごと外すので、繋ぎ直したあとに呼ぶ。
   * まだ枝を作っていないノードには何もしない。スプリッタから先は外れないので、
   * 付け直すのは `src` → スプリッタの 1 本だけ。
   */
  reattach(src: AudioNode): void {
    const tap = this.taps.get(src);
    if (tap) src.connect(tap.split);
  }
}
