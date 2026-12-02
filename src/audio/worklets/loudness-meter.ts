import type { LoudnessMeterCommand, LoudnessMeterOptions, LoudnessMeterStep } from "./protocol";
import { LOUDNESS_METER } from "./protocol";

/**
 * 再生中のラウドネスの二乗和を取るプロセッサ（#261）。オーディオスレッドで動く。
 *
 * ここでやるのは「100ms ごとの二乗和」だけ。K 特性は手前の `IIRFilterNode` 2 段で
 * 掛けてあり、窓（Momentary / Short-term）とゲーティングはメインスレッドの
 * `lib/liveloudness.ts` が持つ。オーディオスレッドでは確保もログもしない——
 * 1 回の `process()`（128 フレーム ≒ 2.9ms）に間に合わなければ音が切れる。
 *
 * rAF に依らないので、`AnalyserNode` を毎フレーム読むメーター（#242）と違い、
 * フレームが落ちてもタブが裏に回っても刻みを取りこぼさない。
 *
 * 入力が無音のとき（音源が止まっている間）、Chrome は入力のチャンネルを 0 本で渡して
 * くる。そのときも 128 フレーム進んだものとして数える（無音を飛ばすと刻みの頭がずれる）。
 */

/* AudioWorkletGlobalScope の名前。TypeScript の DOM の型には無いので、使う分だけ宣言する。 */
declare const currentFrame: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  ctor: new (options: { processorOptions: LoudnessMeterOptions }) => AudioWorkletProcessor,
): void;

/** 1 回の process() で渡ってくるフレーム数（Web Audio の render quantum）。 */
const QUANTUM = 128;

class LoudnessMeter extends AudioWorkletProcessor {
  private readonly step: number;
  /** いま数えている刻みの頭（フレーム）。Infinity は止めている。 */
  private begin = Infinity;
  private filled = 0;
  private acc = 0;

  constructor(options: { processorOptions: LoudnessMeterOptions }) {
    super();
    this.step = options.processorOptions.step;
    this.port.addEventListener("message", (e: MessageEvent<LoudnessMeterCommand>) => {
      const cmd = e.data;
      this.filled = 0;
      this.acc = 0;
      if (cmd.type === "hold") {
        this.begin = Infinity;
        return;
      }
      /* 指示が届いたときに from を過ぎていたら（ふつうは 60ms 先なので起きない）、
         from から数えた次の刻みの境目から始める。途中から数えた刻みは無音が混じる。 */
      const late = currentFrame - cmd.from;
      this.begin = late > 0 ? cmd.from + Math.ceil(late / this.step) * this.step : cmd.from;
    });
    /* addEventListener で受けるときは start() が要る（onmessage と違い自動では始まらない）。 */
    this.port.start();
  }

  process(inputs: Float32Array[][]): boolean {
    if (this.begin === Infinity) return true;
    const chans = inputs[0] ?? [];
    const n = chans[0]?.length ?? QUANTUM;
    let i = Math.max(0, this.begin + this.filled - currentFrame);
    while (i < n) {
      const take = Math.min(n - i, this.step - this.filled);
      let acc = this.acc;
      for (const ch of chans) {
        for (let k = i; k < i + take; k++) acc += ch[k] * ch[k];
      }
      this.acc = acc;
      this.filled += take;
      i += take;
      if (this.filled === this.step) {
        const msg: LoudnessMeterStep = { at: this.begin, energy: this.acc };
        /* MessagePort の postMessage に targetOrigin は無い（window 向けルールの誤検知）。 */
        // oxlint-disable-next-line require-post-message-target-origin
        this.port.postMessage(msg);
        this.begin += this.step;
        this.filled = 0;
        this.acc = 0;
      }
    }
    /* 出力は持たない（numberOfOutputs: 0）。true を返して、入力が無音の間も生かしておく。 */
    return true;
  }
}

registerProcessor(LOUDNESS_METER, LoudnessMeter);
