import { LiveLoudness, type LiveReading } from "../lib/liveloudness";
import { kWeightingIir } from "../lib/loudness";
import { loadWorklet } from "./worklets";
import { LOUDNESS_METER, type LoudnessMeterCommand, type LoudnessMeterOptions, type LoudnessMeterStep } from "./worklets/protocol";

/**
 * 再生中のラウドネスの取り出し口（#261）。マスターの出口に、音を通さない枝として
 * `IIRFilterNode`（K 特性の 2 段）→ AudioWorklet（100ms ごとの二乗和）を付ける。
 * レベルメーターの `AnalyserNode` の枝（`meters.ts`）と同じく、ミックスの経路には何も挟まない。
 *
 * K 特性を Worklet の中で掛けず、ノードで組んでいるのは Issue の提案どおり: Worklet の
 * JS がやるのは足し算だけになり、係数は `lib/loudness.ts` の `kWeightingIir()`
 * （オフライン計測と同じ式）からそのまま渡せる。`BiquadFilterNode` では係数が合わない
 * （`kWeightingIir` のコメント）。
 *
 * 数えるのは再生している間だけ。`run()` で `Engine.play()` が音を予約した時刻から数え始め、
 * `hold()` で止める。止めてから次に鳴り出すまでの無音（ループの折り返しでも 60ms ある）を
 * 窓に入れないため。
 */
export class LoudnessTap {
  private readonly live: LiveLoudness;
  private readonly sampleRate: number;
  private node: AudioWorkletNode | null = null;
  /** 数える範囲（フレーム）。報告の届き方は非同期なので、範囲の外の刻みはここで捨てる。 */
  private from = Infinity;
  private until = Infinity;
  private running = false;
  /** `unsupported` はブラウザに AudioWorklet が無い、`failed` は読み込みやノードの生成に失敗した。 */
  state: "loading" | "ready" | "unsupported" | "failed" = "loading";

  /** `onState` は読み込みが済んだ / 失敗したときに 1 回呼ばれる（表示を出し直すため）。 */
  constructor(ctx: BaseAudioContext, src: AudioNode, onState: () => void) {
    this.sampleRate = ctx.sampleRate;
    this.live = new LiveLoudness(ctx.sampleRate);
    loadWorklet(ctx, LOUDNESS_METER)
      .then((status) => {
        if (status !== "ready") {
          this.state = status;
          return;
        }
        const options: LoudnessMeterOptions = { step: this.live.step };
        const node = new AudioWorkletNode(ctx, LOUDNESS_METER, {
          numberOfInputs: 1,
          numberOfOutputs: 0,
          /* マスターはステレオ。モノラルに畳まれないよう 2ch で固定する（BS.1770 は
             チャンネルごとの二乗を足す。(L+R)/2 にすると位相しだいで低く出る）。 */
          channelCount: 2,
          channelCountMode: "explicit",
          channelInterpretation: "speakers",
          processorOptions: options,
        });
        node.port.addEventListener("message", (e: MessageEvent<LoudnessMeterStep>) => this.onStep(e.data));
        node.port.start();
        let at: AudioNode = src;
        for (const { feedforward, feedback } of kWeightingIir(ctx.sampleRate)) {
          const f = new IIRFilterNode(ctx, {
            feedforward,
            feedback,
            channelCount: 2,
            channelCountMode: "explicit",
          });
          at.connect(f);
          at = f;
        }
        at.connect(node);
        this.node = node;
        this.state = "ready";
        /* 読み込みの間に再生が始まっていたら、その続きから数える。 */
        if (this.running) this.post({ type: "run", from: this.from });
      })
      .catch((err: unknown) => {
        /* IIRFilterNode が無いブラウザなど、ノードを組む所で落ちたとき。 */
        console.warn("再生中のラウドネスの枝を組めませんでした", err);
        this.state = "failed";
      })
      .finally(onState);
  }

  private post(cmd: LoudnessMeterCommand): void {
    /* MessagePort の postMessage に targetOrigin は無い（window 向けルールの誤検知）。 */
    // oxlint-disable-next-line require-post-message-target-origin
    this.node?.port.postMessage(cmd);
  }

  private onStep({ at, energy }: LoudnessMeterStep): void {
    if (at < this.from || at + this.live.step > this.until) return;
    this.live.push(energy);
  }

  /** コンテキストの時刻 `at`（秒）に鳴り出す再生を数え始める。 */
  run(at: number): void {
    this.from = Math.round(at * this.sampleRate);
    this.until = Infinity;
    this.running = true;
    this.live.restart();
    this.post({ type: "run", from: this.from });
  }

  /** 時刻 `at`（秒）で再生が止まった。Momentary / Short-term は「測っていない」に戻す。 */
  hold(at: number): void {
    if (!this.running) return;
    this.until = Math.round(at * this.sampleRate);
    this.running = false;
    this.live.restart();
    this.post({ type: "hold" });
  }

  resetIntegrated(): void {
    this.live.resetIntegrated();
  }

  read(): LiveReading {
    return this.live.read();
  }
}
