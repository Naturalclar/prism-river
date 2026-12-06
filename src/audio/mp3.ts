/**
 * レンダー済み AudioBuffer を Worker で MP3 にする（#20）。
 *
 * PCM の渡し方: AudioBuffer の実体（getChannelData の ArrayBuffer）を
 * transfer すると detach されて試聴や再書き出しが壊れるので、コピーを作って
 * それを transfer する。一時的に PCM 1本ぶんメモリが増えるが、エンコードが
 * 済めば解放される（ゼロコピーにするには SharedArrayBuffer＝クロスオリジン
 * 分離が要るので、まずはこの形で測る。HANDOFF「メモリの二重持ち」参照）。
 */
/** エンコードを諦めるまでの待ち時間の下限（ms）。これに尺 1 秒あたり 500ms を足す。 */
export const MP3_TIMEOUT_MS = 10_000;

export function encodeMp3InWorker(
  buf: AudioBuffer,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; ms: number }> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./mp3worker.ts", import.meta.url), { type: "module" });
    /* 返事が来ないまま待ち続けない。呼ぶ側はエンコードが済むまで書き出しの排他を
       握っているので、Worker が黙ると書き出しが全部押せないままになる（#282）。
       ふだんは実時間の約 37 倍速（5 分で約 8 秒）なので、その約 18 倍の余裕を見る
       （実時間の 2 倍速まで落ちても切らない）。下限は WASM（約 180KB）の読み込みと
       コンパイルが遅い端末のぶん。 */
    const timer = setTimeout(
      () => done(() => reject(new Error("MP3 のエンコードが時間内に終わりませんでした"))),
      MP3_TIMEOUT_MS + buf.duration * 500,
    );
    const done = (fn: () => void) => {
      clearTimeout(timer);
      w.terminate();
      fn();
    };
    w.addEventListener("message", (e: MessageEvent<{ ok: boolean; bytes?: Uint8Array<ArrayBuffer>; ms?: number; error?: string }>) => {
      const d = e.data;
      if (d.ok && d.bytes && d.ms !== undefined) {
        const { bytes, ms } = d;
        done(() => resolve({ bytes, ms }));
      } else {
        done(() => reject(new Error(d.error ?? "MP3 エンコードに失敗しました")));
      }
    });
    w.addEventListener("error", (e) => done(() => reject(new Error(e.message || "MP3 Worker の起動に失敗しました"))));

    /* 長尺ではコピーの確保（slice）が RangeError で落ちることがある。Worker は
       もう作ってあるので、ここで投げっぱなしにすると Worker が残る（#282）。 */
    try {
      const channels: Float32Array[] = [];
      for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) {
        channels.push(buf.getChannelData(c).slice());
      }
      w.postMessage(
        { channels, sampleRate: buf.sampleRate },
        channels.map((c) => c.buffer),
      );
    } catch (err) {
      done(() => reject(err instanceof Error ? err : new Error(String(err))));
    }
  });
}
