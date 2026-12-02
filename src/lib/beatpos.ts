/**
 * テンポを変えたときに、タイムライン上の位置（秒）を拍に付けて動かす計算（#215）。
 *
 * クリップの開始位置・ループ区間・再生位置は秒で持っている。テンポを変えたら
 * 「同じ拍」に当たる秒へ読み替える（3 小節目の頭にあったものは 3 小節目の頭）。
 * 動かすのは位置だけで、長さ（クリップの尺・トリム・フェード）はここを通さない。
 *
 * テンポトラック（#216）が入って、テンポは「位置（拍）と BPM の点の並び」になった。
 * 動かし方は区間ごとの同じ規則（`lib/tempomap.ts` の `moveSec`）: 変えた区間より手前の
 * 位置は動かず、変えた区間とそれより後ろの位置は同じ拍へ動く。点が 1 つどうしなら
 * 今までどおりの比の掛け算（`secAtTempo` とビット単位で同じ）。テンポは数でも並びでも
 * 渡せる（数は点が 1 つの並びと同じ）。
 *
 * DOM にも Engine にも依存しない。
 */

import { moveSec, sameTempoMap, sameUpTo, singleTempo, stepAtSec, type TempoMap } from "./tempomap";

const asMap = (t: number | TempoMap): TempoMap => (typeof t === "number" ? singleTempo(t) : t);

/** `fromBpm` での `sec` 秒と同じ拍に当たる、`toBpm` での秒。`新しい秒 = 古い秒 × 古いBPM / 新しいBPM`。 */
export function secAtTempo(sec: number, fromBpm: number, toBpm: number): number {
  if (!Number.isFinite(sec) || !(fromBpm > 0) || !(toBpm > 0)) return sec;
  /* 先に掛けてから割る。4.0s × 120 / 100 は 480 / 100 で、4.8 に一番近い値になる
     （比を先に作ると 1.2 の誤差が乗って 4.8 からずれる）。 */
  return (sec * fromBpm) / toBpm;
}

/** ある位置の「元の値」。テンポ `tempo` のときに `sec` 秒だった、という事実。 */
type Origin = { sec: number; tempo: TempoMap };

/**
 * 直前のテンポ変更で動かした位置の控え。`tempo`（＝今のテンポ）での秒 → 元の値。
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
export type BeatMemo = { tempo: TempoMap; origins: ReadonlyMap<number, Origin> };

export type BeatMover = {
  /** 位置（秒）を新しいテンポでの秒へ。 */
  move(sec: number): number;
  /** 動かした位置の控え。次のテンポ変更に渡す。 */
  memo: BeatMemo;
};

/**
 * `from` → `to` の変更 1 回ぶんの「位置を動かす関数」を作る。テンポは数（BPM）か
 * テンポトラックの並び。`memo` は前回の変更の控え（無ければ null）。テンポが食い違う
 * 控え（新規・読み込みを挟んだ等）は使わない。
 */
export function beatMover(memo: BeatMemo | null, from: number | TempoMap, to: number | TempoMap): BeatMover {
  const fromMap = asMap(from);
  const toMap = asMap(to);
  const known = memo && sameTempoMap(memo.tempo, fromMap) ? memo.origins : null;
  const origins = new Map<number, Origin>();
  return {
    move(sec) {
      if (!Number.isFinite(sec)) return sec;
      const origin = known?.get(sec) ?? { sec, tempo: fromMap };
      /* 控えの並びへ戻る変更（Undo など）なら、控えた元の値へちょうど戻す。下の「手前が
         同じなら動かさない」より先に見る: 位置が今の並びの点の上にちょうどあるとき、
         `sameUpTo` はその点を見ないので true になり、前の変更で 1ulp ずれた値のまま
         残ってしまう（#291 のレビュー）。 */
      const back = sameTempoMap(origin.tempo, toMap);
      /* その位置より手前の区間のテンポが同じ並び（後ろの点を変えた・同じテンポの点を足した
         か消した）なら、その位置は動かない（#291）。並び全体ではなく位置ごとに見る。控えの
         元の値から数え直すと、控えの並びと今の並びで手前の区間の切り方が違うぶん、秒の
         足し方が変わって 1ulp ずれることがある。控えはそのまま持ち越す（元のテンポへ
         戻ったら元の値へちょうど戻るように）。位置は今の並び（`fromMap`）で拍に直して見る:
         `moveSec` が手前の区間を見るのと同じ物差し。 */
      if (!back && sameUpTo(fromMap, toMap, stepAtSec(fromMap, sec))) {
        if (!origins.has(sec)) origins.set(sec, origin);
        return sec;
      }
      const at = back ? origin.sec : moveSec(origin.sec, origin.tempo, toMap);
      /* 丸めで 2 つの位置が同じ値に落ちたら、先のものを残す（どちらも同じ拍）。 */
      if (!origins.has(at)) origins.set(at, origin);
      return at;
    },
    memo: { tempo: toMap, origins },
  };
}
