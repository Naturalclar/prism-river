import { TAP_RESET_MS, tapSeries, tapTempo } from "../lib/taptempo";
import type { TempoTarget } from "../lib/tempomap";

/** Tapper が Engine から使う分。単体テストでは代わりのものを渡す。 */
export interface TapTarget {
  getSnapshot(): { projectGen: number; tempoLocked: boolean };
  /** いま再生位置が入っているテンポの区間（#216）。叩き始めに控える。 */
  tempoTarget(): TempoTarget;
  /** 控えた区間のテンポを変える。その区間の点が無くなっていれば Engine が断る。 */
  setBpmAt(target: TempoTarget, v: number): void;
  subscribe(fn: () => void): () => void;
}

/**
 * タップテンポ（#217）の「叩いている途中」を持つ。TAP ボタン（Tempo.tsx）と
 * `T` キー（App.tsx）の両方がここへ時刻を渡す。計算は `src/lib/taptempo.ts`。
 *
 * 叩いている間は見込みの BPM を表示に出すだけで、Engine には渡さない。叩き終わり
 * （最後のタップから 2 秒＝次に叩くとやり直しになる時間）で 1 回だけ `setBpm()` する。
 * テンポの変更はドラム / 打ち込みの再レンダーにつながる（#214）ので、1 打ごとには
 * 走らせない。
 *
 * エンジンと同じくモジュールスコープに 1 つ置く（`instance.ts`）。確定待ちのタイマーを
 * コンポーネントの effect に持たせると、StrictMode の二重マウントやアンマウントで確定が
 * 落ちたり 2 回走ったりする。
 */
export class Tapper {
  /** いま続いている一連のタップの時刻（ms・`performance.now()` と同じ時計）。 */
  private taps: number[] = [];
  /** 叩いている途中の見込み。4 回そろうまでは null。 */
  private estimate: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** 叩き始めたときのプロジェクト。途中でプロジェクトが入れ替わったら確定しない。 */
  private gen = 0;
  /**
   * 叩き始めたときに再生位置が入っていたテンポの区間（#216）。確定は最後のタップから
   * 2 秒後なので、再生中はその間に変わり目を越える。確定の時点の区間ではなく、叩き始めた
   * 区間のテンポにする。
   */
  private target: TempoTarget | null = null;
  private listeners = new Set<() => void>();

  constructor(private readonly engine: TapTarget) {
    /* 叩いている途中で新規プロジェクト・読み込みが入ったら、前のプロジェクトで叩いた
       見込みを新しいプロジェクトの欄に出し続けない。 */
    engine.subscribe(() => {
      const snap = engine.getSnapshot();
      /* 叩いている途中で録音が始まったら、叩いた分は捨てる（録音中はテンポを変えられない
         ので、見込みを出し続けても確定できずに元の値へ戻るだけになる・#215）。 */
      if (this.taps.length && (snap.projectGen !== this.gen || snap.tempoLocked)) this.cancel();
    });
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /** 叩いている途中の見込みの BPM（まだプロジェクトには入っていない）。無ければ null。 */
  getEstimate = (): number | null => this.estimate;

  /**
   * 1 回叩く。`at` はイベントの `timeStamp`（`performance.now()` と同じ時計）。
   * ハンドラの中で時計を読むより、メインスレッドが詰まっていた分だけ正確になる。
   */
  tap(at: number): void {
    /* 録音中はテンポを変えられない（#215）。見込みも出さない。 */
    if (this.engine.getSnapshot().tempoLocked) return;
    /* 前のタップから 2 秒以上あいていたら、前の分はもう叩き終わっている。確定の
       タイマーが先に走っているのが普通だが、メインスレッドが詰まっているとこのタップの
       ほうが先に届く。そのまま並びをやり直すと出ていた見込みが捨てられるので、先に確定する。 */
    const last = this.taps.at(-1);
    if (last !== undefined && at - last >= TAP_RESET_MS) this.flush();
    const gen = this.engine.getSnapshot().projectGen;
    if (gen !== this.gen) this.taps = [];
    this.gen = gen;
    if (!this.taps.length || this.target === null) this.target = this.engine.tempoTarget();
    this.taps = tapSeries([...this.taps, at]);
    this.setEstimate(tapTempo(this.taps));
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), TAP_RESET_MS);
  }

  /**
   * 叩き終わりにする: 見込みが出ていればプロジェクトのテンポにする。2 秒たったとき
   * のほか、テンポの欄を触ったときにも呼ぶ（見えている値から操作を始められるように）。
   *
   * #26（BPM の自動検出）が入ったら、検出した値も `engine.setBpm()` へ
   * 渡す。入口は TAP の隣に並べる。
   */
  flush(): void {
    const bpm = this.estimate;
    const target = this.target;
    const sameProject = this.engine.getSnapshot().projectGen === this.gen;
    this.cancel();
    if (bpm !== null && sameProject && target) this.engine.setBpmAt(target, bpm);
  }

  /** 叩いた分を捨てる。テンポの欄をドラッグして別の値を入れたときなど。 */
  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.taps = [];
    this.target = null;
    this.setEstimate(null);
  }

  private setEstimate(v: number | null): void {
    if (v === this.estimate) return;
    this.estimate = v;
    for (const fn of this.listeners) fn();
  }
}
