/**
 * AudioWorklet のプロセッサ名とメッセージの形（#261）。メインスレッド側とプロセッサの
 * 両方から import する——名前を文字列で二か所に書くと、片方だけ直して `AudioWorkletNode`
 * の生成が「登録されていない名前」で落ちる。
 */

export const LOUDNESS_METER = "prism-loudness-meter";

/** 再生中のラウドネスのプロセッサへの指示。 */
export type LoudnessMeterCommand =
  /** フレーム `from` から 100ms ごとに数え始める（`Engine.play()` が音を予約した時刻）。 */
  | { type: "run"; from: number }
  /** 数えるのをやめ、数えかけの刻みは捨てる。 */
  | { type: "hold" };

/** プロセッサからの報告。`at` は刻みの頭のフレーム、`energy` はその刻みの全チャンネルの二乗和。 */
export type LoudnessMeterStep = { at: number; energy: number };

/** プロセッサの生成時に渡すもの。`step` は 1 刻みのフレーム数（`stepFrames()`）。 */
export type LoudnessMeterOptions = { step: number };
