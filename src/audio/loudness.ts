import type { Loudness } from "../lib/loudness";

/**
 * レンダー済み AudioBuffer のラウドネスとトゥルーピークを Worker で測る（#243）。
 *
 * PCM の渡し方は MP3（mp3.ts）と同じ: AudioBuffer の実体を transfer すると
 * detach されて試聴や書き出しが壊れるので、コピーを作ってそれを transfer する。
 * 測り終われば Worker ごと捨てるので、増えるメモリは一時的。
 */
export function measureLoudnessInWorker(buf: AudioBuffer): Promise<{ loudness: Loudness; ms: number }> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./loudnessworker.ts", import.meta.url), { type: "module" });
    const done = (fn: () => void) => {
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

    const channels: Float32Array[] = [];
    for (let c = 0; c < buf.numberOfChannels; c++) channels.push(buf.getChannelData(c).slice());
    w.postMessage(
      { channels, sampleRate: buf.sampleRate },
      channels.map((c) => c.buffer),
    );
  });
}
