import { BPM_MAX, BPM_MIN } from "../lib/grid";
import { tapBreaks, tapEstimate, tapFarOutside, tapResetMs, tapSeries } from "../lib/taptempo";
import type { TempoTarget } from "../lib/tempomap";

/** Tapper が Engine から使う分。単体テストでは代わりのものを渡す。 */
export interface TapTarget {
  getSnapshot(): { projectGen: number; tempoLocked: boolean };
  /** いま再生位置が入っているテンポの区間（#216）。叩き始めに控える。 */
  tempoTarget(): TempoTarget;
  /**
   * 控えた区間のテンポを変える。その区間の点が無くなっていれば Engine が断る。`note` は
   * 変えたあとにログへ出す一言（範囲の端に丸めたとき・#235）。
   */
  setBpmAt(target: TempoTarget, v: number, note?: string): void;
  subscribe(fn: () => void): () => void;
}

/**
 * タップテンポ（#217）の「叩いている途中」を持つ。TAP ボタン（Tempo.tsx）と
 * `T` キー（App.tsx）の両方がここへ時刻を渡す。計算は `src/lib/taptempo.ts`。
 *
 * 叩いている間は見込みの BPM を表示に出すだけで、Engine には渡さない。叩き終わり
 * （最後のタップからやり直しの間隔＝次に叩くとやり直しになる時間。叩いている速さに
 * 合わせて 2〜4 秒・#235）で 1 回だけ `setBpm()` する。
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
  /** 欄に出す見込み（`own` があればそれ、無ければ `held`）。どちらも無ければ null。 */
  private estimate: number | null = null;
  /**
   * いまの一連のタップの見込み。4 回そろうまでは null。`raw` は 40〜240 に収める前の値で、
   * 範囲の外だったことを伝えるのに使う（#235）。
   */
  private own: { bpm: number; raw: number } | null = null;
  /**
   * 間をおいて別の速さを叩き始めた（`tapBreaks`）とき、前の一連の見込み（#235）。まだ
   * 確定しない: 新しい一連が 4 回そろえばそちらを 1 回だけ確定し、そろわないまま叩き
   * 終われば、こちらを確定する（叩いた分を黙って捨てない）。区間は前の一連のもの。
   */
  private held: { bpm: number; raw: number; target: TempoTarget } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** 叩き始めたときのプロジェクト。途中でプロジェクトが入れ替わったら確定しない。 */
  private gen = 0;
  /**
   * 叩き始めたときに再生位置が入っていたテンポの区間（#216）。確定は最後のタップから
   * 2〜4 秒後なので、再生中はその間に変わり目を越える。確定の時点の区間ではなく、叩き始めた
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
   * 叩いている途中か（1 回でも叩いて、まだ確定もやり直しもしていない）。見込みが出る
   * 4 回目より前から true なので、1〜3 回目にも叩けていることを TAP の点灯で示せる（#235）。
   */
  getTapping = (): boolean => this.taps.length > 0;

  /**
   * 1 回叩く。`at` はイベントの `timeStamp`（`performance.now()` と同じ時計）。
   * ハンドラの中で時計を読むより、メインスレッドが詰まっていた分だけ正確になる。
   */
  tap(at: number): void {
    /* 録音中はテンポを変えられない（#215）。見込みも出さない。 */
    if (this.engine.getSnapshot().tempoLocked) return;
    /* 前のタップからやり直しの間隔以上あいていたら、前の分はもう叩き終わっている。確定の
       タイマーが先に走っているのが普通だが、メインスレッドが詰まっているとこのタップの
       ほうが先に届く。そのまま並びをやり直すと出ていた見込みが捨てられるので、先に確定する。 */
    const last = this.taps.at(-1);
    if (last !== undefined && at - last >= tapResetMs(this.taps)) this.flush();
    else if (last !== undefined && tapBreaks(this.taps, at - last)) {
      /* 確定の前に、間をおいて別の速さを叩き始めた（#235）。前の見込みは控えに回し、
         新しい一連を数え始める。 */
      if (this.own && this.target) this.held = { ...this.own, target: this.target };
      this.taps = [];
      this.own = null;
      this.target = null;
    }
    const gen = this.engine.getSnapshot().projectGen;
    if (gen !== this.gen) {
      this.taps = [];
      this.held = null;
    }
    this.gen = gen;
    if (!this.taps.length || this.target === null) this.target = this.engine.tempoTarget();
    const wasTapping = this.taps.length > 0 || this.held !== null;
    this.taps = tapSeries([...this.taps, at]);
    this.own = tapEstimate(this.taps);
    /* 叩き始めの 1 回目は見込みが出ないので、点灯のためにここで知らせる。 */
    if (!this.setEstimate(this.own?.bpm ?? this.held?.bpm ?? null) && !wasTapping) this.notify();
    if (this.timer !== null) clearTimeout(this.timer);
    /* 確定はやり直しの間隔だけ待つ（次に叩けば続きになりうる間は、まだ叩き終わって
       いない）。遅いテンポでは確定も遅くなるが、短くすると 1 回の叩きそこねで確定して
       しまう。 */
    this.timer = setTimeout(() => this.flush(), tapResetMs(this.taps));
  }

  /**
   * 叩き終わりにする: 見込みが出ていればプロジェクトのテンポにする。やり直しの間隔が
   * たったときのほか、テンポの欄を触ったときにも呼ぶ（見えている値から操作を始められるように）。
   *
   * #26（BPM の自動検出）が入ったら、検出した値も `engine.setBpm()` へ
   * 渡す。入口は TAP の隣に並べる。
   */
  flush(): void {
    /* 新しい一連の見込みがあればそれ、無ければ控えた前の一連の見込み（#235）。 */
    const pick = this.own && this.target ? { ...this.own, target: this.target } : this.held;
    const sameProject = this.engine.getSnapshot().projectGen === this.gen;
    this.cancel();
    if (!pick || !sameProject) return;
    /* 範囲の外の速さを端に丸めたときは黙らない（#235）。叩いた速さが範囲の外だったのか、
       叩きそこねたのかが、欄の 40 / 240 だけでは分からない。端の値を叩いたときのばらつき
       （241 や 39）では出さない（`tapFarOutside`）。 */
    const note = tapFarOutside(pick.raw)
      ? `叩いた速さは ${pick.raw} BPM 相当でした。テンポは ${BPM_MIN}〜${BPM_MAX} なので ${pick.bpm} にしました。`
      : undefined;
    this.engine.setBpmAt(pick.target, pick.bpm, note);
  }

  /** 叩いた分を捨てる。テンポの欄をドラッグして別の値を入れたときなど。 */
  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.target = null;
    this.own = null;
    this.held = null;
    const wasTapping = this.taps.length > 0;
    this.taps = [];
    /* 点灯（`getTapping`）を消すために、見込みが出ていなくても知らせる。 */
    if (!this.setEstimate(null) && wasTapping) this.notify();
  }

  /** 見込みを変える。変わって知らせたら true。 */
  private setEstimate(v: number | null): boolean {
    if (v === this.estimate) return false;
    this.estimate = v;
    this.notify();
    return true;
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }
}
