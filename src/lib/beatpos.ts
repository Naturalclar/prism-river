/**
 * テンポを変えたときに、タイムライン上の位置（秒）を拍に付けて動かす計算（#215）。
 *
 * クリップの開始位置・ループ区間・再生位置は秒で持っている。テンポを変えたら
 * 「同じ拍」に当たる秒へ読み替える（3 小節目の頭にあったものは 3 小節目の頭）。
 * 動かすのは位置だけで、長さ（クリップの尺・トリム・フェード）はここを通さない。
 *
 * いまはテンポが曲全体で 1 つなので中身は比の掛け算だが、テンポが途中で変わる曲
 * （#216）が入るときに差し替える場所を 1 か所にしておく。
 *
 * DOM にも Engine にも依存しない。
 */

/** `fromBpm` での `sec` 秒と同じ拍に当たる、`toBpm` での秒。`新しい秒 = 古い秒 × 古いBPM / 新しいBPM`。 */
export function secAtTempo(sec: number, fromBpm: number, toBpm: number): number {
  if (!Number.isFinite(sec) || !(fromBpm > 0) || !(toBpm > 0)) return sec;
  /* 先に掛けてから割る。4.0s × 120 / 100 は 480 / 100 で、4.8 に一番近い値になる
     （比を先に作ると 1.2 の誤差が乗って 4.8 からずれる）。 */
  return (sec * fromBpm) / toBpm;
}

/** ある位置の「元の値」。`bpm` のときに `sec` 秒だった、という事実。 */
type Origin = { sec: number; bpm: number };

/**
 * 直前のテンポ変更で動かした位置の控え。`bpm`（＝今のテンポ）での秒 → 元の値。
 *
 * 掛け算と割り算を変更のたびに重ねると、誤差が少しずつ積もる（↑ を 40 回押して
 * ↓ で 40 回戻すと、4.0s が 3.9999999999999996s になる類。1 サンプルずれれば
 * 書き出した WAV のバイト列が変わる）。重ねずに、毎回「最初に動かす前の値」から
 * 計算し直し、元のテンポへ戻ったときは元の値をそのまま返す。
 *
 * 控えは値で引く（どのクリップのものかは見ない）。「今のテンポで p 秒の位置は、
 * あのテンポでは s 秒だった」は数どうしの関係なので、同じ値なら誰のものでも正しい。
 * 途中でユーザーが動かした位置は、値が変わっているので控えに当たらず、そこが新しい
 * 元の値になる。持ち主ごとに覚えずに済み、テイクの入れ替えや削除でもずれない。
 */
export type BeatMemo = { bpm: number; origins: ReadonlyMap<number, Origin> };

export type BeatMover = {
  /** 位置（秒）を新しいテンポでの秒へ。 */
  move(sec: number): number;
  /** 動かした位置の控え。次のテンポ変更に渡す。 */
  memo: BeatMemo;
};

/**
 * `fromBpm` → `toBpm` の変更 1 回ぶんの「位置を動かす関数」を作る。
 * `memo` は前回の変更の控え（無ければ null）。テンポが食い違う控え（新規・読み込みを
 * 挟んだ等）は使わない。
 */
export function beatMover(memo: BeatMemo | null, fromBpm: number, toBpm: number): BeatMover {
  const known = memo && memo.bpm === fromBpm ? memo.origins : null;
  const origins = new Map<number, Origin>();
  return {
    move(sec) {
      if (!Number.isFinite(sec)) return sec;
      const origin = known?.get(sec) ?? { sec, bpm: fromBpm };
      const at = origin.bpm === toBpm ? origin.sec : secAtTempo(origin.sec, origin.bpm, toBpm);
      /* 丸めで 2 つの位置が同じ値に落ちたら、先のものを残す（どちらも同じ拍）。 */
      if (!origins.has(at)) origins.set(at, origin);
      return at;
    },
    memo: { bpm: toBpm, origins },
  };
}
