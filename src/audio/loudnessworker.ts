import { measureLoudness, type Loudness } from "../lib/loudness";

/**
 * ラウドネス計測を回す Worker（#243）。5 分のステレオで 1.5 秒ほどかかり（大半は
 * トゥルーピークの 4 倍補間）、メインスレッドでやるとその間 UI もメーターも止まる。
 * MP3 エンコード（mp3worker.ts）と同じく、実時間性の無いオフライン処理なのでここ。
 */

type Req = { channels: Float32Array[]; sampleRate: number };
type Res = { ok: true; loudness: Loudness; ms: number } | { ok: false; error: string };

const scope = self as unknown as Worker;

scope.addEventListener("message", (e: MessageEvent<Req>) => {
  let res: Res;
  try {
    const t0 = performance.now();
    const loudness = measureLoudness(e.data.channels, e.data.sampleRate);
    res = { ok: true, loudness, ms: performance.now() - t0 };
  } catch (err) {
    res = { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  /* Worker の postMessage に targetOrigin は無い（window 向けルールの誤検知）。 */
  // oxlint-disable-next-line require-post-message-target-origin
  scope.postMessage(res);
});
