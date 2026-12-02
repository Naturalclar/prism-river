import { clamp } from "./time";

/** クリップの最短の実効長（秒）。これ以上は詰められない。 */
export const MIN_CLIP = 0.05;

export type ClipSpan = {
  /** タイムライン上の開始位置（秒）。 */
  offset: number;
  /** バッファ内のトリム開始（秒）。 */
  trimStart: number;
  /** バッファ内のトリム終了（秒）。 */
  trimEnd: number;
};

/**
 * 左端のトリム。trimStart を動かした分だけ offset も動かして、
 * 残った波形のタイムライン上の位置を保つ（一般的な DAW の挙動）。
 * 戻す方向は offset が 0 を割る手前で止まる。
 */
export function trimStartTo(span: ClipSpan, sec: number): ClipSpan {
  const lo = Math.max(0, span.trimStart - span.offset);
  const next = clamp(sec, lo, span.trimEnd - MIN_CLIP);
  /* 引き算の丸め誤差で offset がごく僅かに負へ落ちるのを 0 に張り付ける。 */
  const offset = Math.max(0, span.offset + (next - span.trimStart));
  return { ...span, trimStart: next, offset };
}

/** 右端のトリム。バッファ全長 `duration` までしか戻せない。 */
export function trimEndTo(span: ClipSpan, duration: number, sec: number): ClipSpan {
  return { ...span, trimEnd: clamp(sec, span.trimStart + MIN_CLIP, duration) };
}

export type TrimFade = { trimStart: number; trimEnd: number; fadeIn: number; fadeOut: number };

/**
 * 「右端まで使っている」とみなす幅（秒）。バッファの長さはサンプル数に丸まり、ストレッチを
 * 通すとさらに数サンプルずれるので、その分の逃げ。1 ms 詰めただけのトリムは聞き分けられない。
 */
const FULL_EPS = 1e-3;

/**
 * 中身は同じで、尻に無音が足されて（または無音が削れて）長さだけ変わったバッファへ、
 * トリムとフェードを持ち越す（#219: 拍子の変更でドラム / 打ち込みの格子が次の小節まで
 * 伸びたとき）。
 *
 * 打点の秒は変わっていないので、値は秒のまま保つ（尺の比率を掛けると、切ってあった
 * 場所が別の拍へずれる）。`scale` はテンポも同時に変わったときの比率（前の BPM ÷ 今の
 * BPM）で、テンポが同じなら 1。
 *
 * 右端だけは扱いが要る: **右端まで使っていて、フェードアウトも無い**クリップは、新しい
 * 右端まで伸ばす（格子が 3 小節になったのにクリップが 2 小節と少しで終わる、とは
 * しない）。右端を詰めてあるか、フェードアウトがあるクリップは今の終わりのまま——
 * 伸ばすとフェードが無音の上へ移り、聞こえ方が変わる。
 */
export function keepTrimOnResize(t: TrimFade, fromDuration: number, toDuration: number, scale = 1): TrimFade {
  const k = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const trimStart = clamp(t.trimStart * k, 0, toDuration);
  const full = t.trimEnd >= fromDuration - FULL_EPS && t.fadeOut <= 0;
  const trimEnd = full ? toDuration : clamp(t.trimEnd * k, trimStart, toDuration);
  const eff = trimEnd - trimStart;
  const fadeIn = clamp(t.fadeIn * k, 0, eff);
  const fadeOut = clamp(t.fadeOut * k, 0, Math.max(0, eff - fadeIn));
  return { trimStart, trimEnd, fadeIn, fadeOut };
}
