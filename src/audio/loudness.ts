import type { Loudness } from "../lib/loudness";

/**
 * レンダー済み AudioBuffer のラウドネスとトゥルーピークを Worker で測る（#243）。
 *
 * PCM の渡し方は MP3（mp3.ts）と同じ: AudioBuffer の実体を transfer すると
 * detach されて試聴や書き出しが壊れるので、コピーを作ってそれを transfer する。
 * 測り終われば Worker ごと捨てるので、増えるメモリは一時的。
 */
/** 計測を諦めるまでの待ち時間の下限（ms）。これに尺 1 秒あたり 100ms を足す。 */
export const LOUDNESS_TIMEOUT_MS = 5000;

export function measureLoudnessInWorker(buf: AudioBuffer): Promise<{ loudness: Loudness; ms: number }> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./loudnessworker.ts", import.meta.url), { type: "module" });
    /* 返事が来ないまま待ち続けない。呼ぶ側は計測が済むまで書き出しの排他を
       握っているので、Worker が黙ると書き出しが全部押せないままになる。
       ふだんは実時間の約 200 倍速（5 分で 1.5 秒）なので、その 20 倍以上の余裕を見る。 */
    const timer = setTimeout(
      () => done(() => reject(new Error("ラウドネスの計測が時間内に終わりませんでした"))),
      LOUDNESS_TIMEOUT_MS + buf.duration * 100,
    );
    const done = (fn: () => void) => {
      clearTimeout(timer);
      w.terminate();
      fn();
    };
    w.addEventListener("message", (e: MessageEvent<{ ok: boolean; loudness?: Loudness; ms?: number; error?: string }>) => {
      const d = e.data;
      if (d.ok && d.loudness && d.ms !== undefined) {
        const { loudness, ms } = d;
        done(() => resolve({ loudness, ms }));
      } else {
        done(() => reject(new Error(d.error ?? "ラウドネスの計測に失敗しました")));
      }
    });
    w.addEventListener("error", (e) => done(() => reject(new Error(e.message || "ラウドネス計測の Worker の起動に失敗しました"))));

    /* 長尺ではコピーの確保（slice）が RangeError で落ちることがある。Worker は
       もう作ってあるので、ここで投げっぱなしにすると Worker が残る。 */
    try {
      const channels: Float32Array[] = [];
      for (let c = 0; c < buf.numberOfChannels; c++) channels.push(buf.getChannelData(c).slice());
      w.postMessage(
        { channels, sampleRate: buf.sampleRate },
        channels.map((c) => c.buffer),
      );
    } catch (err) {
      done(() => reject(err instanceof Error ? err : new Error(String(err))));
    }
  });
}
