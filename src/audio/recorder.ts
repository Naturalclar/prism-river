/**
 * マイク録音のセッション管理。グラフやトラック化は Engine 側の仕事で、
 * ここは「マイクを開いて MediaRecorder を回す」「後始末して Blob を返す」だけ。
 */
export type RecSession = {
  stream: MediaStream;
  recorder: MediaRecorder;
  chunks: Blob[];
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  buf: Uint8Array<ArrayBuffer>;
};

/**
 * マイクの音をそのまま録る（#296）。`audio: true` だと、ブラウザは通話向けの
 * ノイズ抑制・エコー除去・自動音量調整を全部かける。伸ばした音は数秒で雑音
 * 扱いされて消え、伴奏に重なる音は削られ、音量は勝手に上下する——楽器や歌の
 * 録音では「録れていたのに途中で途切れる」ように聞こえる。DAW と同じく素の
 * 入力を録る（スピーカーの伴奏も入るので、録るときはヘッドホン前提）。
 */
export const MIC_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};

/** マイクを開いて録音を始める。失敗はユーザー向けメッセージで返す。 */
export async function openMic(
  ctx: AudioContext,
  onStop: () => void,
): Promise<{ rec: RecSession } | { error: string }> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    return { error: "このブラウザではマイク録音（getUserMedia / MediaRecorder）が使えません。" };
  }
  // オーディオ時計の再開待ちに、入力だけが開いたままにならないようにする。
  if (ctx.state === "suspended") await ctx.resume();
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: MIC_CONSTRAINTS });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : "";
    if (name === "NotAllowedError" || name === "SecurityError") {
      return {
        error:
          "マイクの使用が許可されませんでした。ブラウザのサイト設定でマイクを許可してから、もう一度 ● を押してください。",
      };
    }
    if (name === "NotFoundError" || name === "OverconstrainedError") {
      return { error: "マイクが見つかりませんでした。入力デバイスの接続を確認してください。" };
    }
    return { error: `マイクを開けませんでした: ${err instanceof Error ? err.message : String(err)}` };
  }

  let source: MediaStreamAudioSourceNode | undefined;
  try {
    /* 入力レベルの監視用。出力へは繋がない（スピーカーへ返すとハウリングする）。 */
    source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);

    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    recorder.addEventListener("dataavailable", (e) => {
      if (e.data.size) chunks.push(e.data);
    });
    /* ボタンからの停止も、デバイス切断などによる予期しない停止もここで受ける。 */
    recorder.addEventListener("stop", onStop, { once: true });
    const rec = { stream, recorder, chunks, source, analyser, buf: new Uint8Array(analyser.fftSize) };
    recorder.start();
    return { rec };
  } catch (err) {
    for (const track of stream.getTracks()) track.stop();
    source?.disconnect();
    throw err;
  }
}

/** 停止・破棄どちらでもマイクの入力をすぐに解放する。 */
export function releaseRecording(rec: RecSession): void {
  for (const trk of rec.stream.getTracks()) trk.stop();
  try {
    rec.source.disconnect();
  } catch {
    /* 既に切れている */
  }
}

export function collectRecording(rec: RecSession): Blob {
  releaseRecording(rec);
  return new Blob(rec.chunks, { type: rec.recorder.mimeType || "audio/webm" });
}
