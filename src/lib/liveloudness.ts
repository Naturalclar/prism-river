import { MOMENTARY_STEPS, SHORT_TERM_STEPS, gatedLufs, meanSquareLufs, stepFrames } from "./loudness";

/**
 * 再生中のラウドネス（#261）。Momentary（400ms）・Short-term（3 秒）・Integrated（累計）。
 *
 * 受け取るのは 100ms ごとの「K 特性を掛けたあとの二乗和（全チャンネルを足したもの）」だけ。
 * K 特性はオーディオグラフの `IIRFilterNode`、二乗和は AudioWorklet が取り
 * （`audio/loudnessmeter.ts`）、ここは窓とゲーティングの計算だけを持つ純粋なクラス。
 * 刻みの長さとゲーティングは `loudness.ts`（#243 のオフライン計測）と同じ関数を通すので、
 * 同じ素材を頭から終わりまで鳴らした Integrated は書き出しの値と一致する。
 *
 * 刻みの並びは**途切れたら窓を空にする**（`restart()`）。停止・シーク・ループの折り返しで
 * 再生は 60ms ほど止まり（`Engine.play()` が少し先に予約するため）、その間の無音や、
 * 別の場所の音とつながった窓を Momentary や 400ms ブロックに数えないため。
 * Integrated のブロックは残すので、止めて再生し直しても累計は続く（リセットは手で）。
 */
export type LiveReading = {
  /** 400ms の窓。再生し直してから 400ms 経つまでは null。無音は -Infinity。 */
  momentary: number | null;
  /**
   * 3 秒の窓。再生し直してから 3 秒経つまでは、それまでの長さ（400ms 以上）で出す——
   * 3 秒待たないと数字が出ないと、短い区間のループでは一度も出ない。
   */
  shortTerm: number | null;
  /** 累計（ゲーティング付き）。数えたブロックが無い・全部ゲートで落ちたら -Infinity。 */
  integrated: number;
  /** Integrated に数えたブロックの数 × 100ms（ブロックは 100ms ずつ進むので、おおよその聴いた長さ）。 */
  seconds: number;
};

export class LiveLoudness {
  readonly step: number;
  private readonly ring = new Float64Array(SHORT_TERM_STEPS);
  private head = 0;
  /** 窓を空にしてから受け取った刻みの数。 */
  private count = 0;
  /** Integrated に数える 400ms ブロックの平均二乗。1 時間で 36,000 個（約 290KB）。 */
  private blocks: number[] = [];
  private cached: number | null = null;

  constructor(sampleRate: number) {
    this.step = stepFrames(sampleRate);
  }

  /** 直近 n 刻みの二乗和の平均（＝平均二乗）。 */
  private meanOfLast(n: number): number {
    let e = 0;
    for (let k = 1; k <= n; k++) e += this.ring[(this.head - k + SHORT_TERM_STEPS) % SHORT_TERM_STEPS];
    return e / (n * this.step);
  }

  /** 1 刻み（`step` フレーム）ぶんの二乗和を足す。 */
  push(energy: number): void {
    this.ring[this.head] = energy;
    this.head = (this.head + 1) % SHORT_TERM_STEPS;
    this.count++;
    if (this.count >= MOMENTARY_STEPS) {
      /* 400ms ブロックは 75% 重ねて 100ms ずつ進む（BS.1770）。Momentary の窓と同じもの。 */
      this.blocks.push(this.meanOfLast(MOMENTARY_STEPS));
      this.cached = null;
    }
  }

  /** 刻みの並びが途切れた。窓は空にし、Integrated の累計は残す。 */
  restart(): void {
    this.count = 0;
    this.head = 0;
    this.ring.fill(0);
  }

  /** Integrated の累計を捨てる（数字のリセット）。窓はそのまま。 */
  resetIntegrated(): void {
    this.blocks = [];
    this.cached = null;
  }

  read(): LiveReading {
    const ready = this.count >= MOMENTARY_STEPS;
    if (this.cached === null) this.cached = gatedLufs(this.blocks);
    return {
      momentary: ready ? meanSquareLufs(this.meanOfLast(MOMENTARY_STEPS)) : null,
      shortTerm: ready ? meanSquareLufs(this.meanOfLast(Math.min(this.count, SHORT_TERM_STEPS))) : null,
      integrated: this.cached,
      seconds: this.blocks.length / 10,
    };
  }
}

/** バーの目盛り（LUFS）。−60〜0 を直線で、配信の目安（−23〜−14）が真ん中より右に来る。 */
export const LUFS_BAR_MIN = -60;

/** LUFS → バーの伸び（0〜1）。測れていない・無音は 0。 */
export function lufsBarPos(lufs: number | null): number {
  if (lufs === null || !Number.isFinite(lufs)) return 0;
  return Math.min(1, Math.max(0, (lufs - LUFS_BAR_MIN) / -LUFS_BAR_MIN));
}

/** 表示用。測れていない（止まっている・400ms に満たない）は「—」、無音は「-∞」。 */
export function formatLufs(lufs: number | null): string {
  if (lufs === null) return "—";
  if (!Number.isFinite(lufs)) return "-∞";
  return lufs.toFixed(1);
}
