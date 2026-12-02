import { CLICK_ACCENT_HZ, CLICK_HZ, clickCursor, planClicks, type ClickAnchor } from "../lib/metronome";

/**
 * メトロノーム（#213）の発音と予約。「どの拍か」は `lib/metronome.ts`、
 * 「タイムラインがいまどこを走っているか」は Engine が決め、ここはその2つから
 * クリックをオーディオ時計に積むだけ。
 *
 * - **時刻はオーディオ時計で予約する。** rAF の `tick()` やタイマーから「いま鳴らす」
 *   と、フレームの揺れがそのまま拍の揺れになる。少し先までの拍を
 *   `OscillatorNode.start(when)` で積み、タイマーは積み足すきっかけにしか使わない。
 * - **出力（`ctx.destination`）へ直に繋ぐ。** マスターを通さないので、レベル
 *   メーターには乗らない。WAV / MP3（`OfflineAudioContext` の別グラフ）にも、実時間の
 *   webm（レンダー結果を `MediaStreamAudioDestinationNode` へ流す別の経路）にも入らない。
 * - 音声ファイルは持たない。短く減衰する正弦波で、小節の頭だけ高くする。
 */

/** 積む時計（`lib/metronome.ts` の `ClickAnchor`）と、それが乗っているコンテキスト。 */
export type ClickClock = ClickAnchor & { ctx: AudioContext };

/** 積み足しの間隔（ms）と、何秒先まで積むか。 */
const TICK_MS = 25;
const AHEAD = 0.15;
/* 裏のタブではタイマーが 1 秒に 1 回まで間引かれる。そのあいだ拍が抜けないよう、
   見えていないときだけ長めに積む（そのぶん停止やテンポ変更では捨てて積み直す）。 */
const AHEAD_HIDDEN = 1.6;
/** クリック 1 つの長さ（秒）。 */
const CLICK_LEN = 0.05;
/** 鳴り出したクリックを覚えておく長さ（秒）。積み直しの猶予（`START_GRACE`）より長く。 */
const REMEMBER = 0.25;

/* `when` は実際に鳴り出す時刻、`at` は拍の時刻（録り始めの拍は `at` が少し過去で、
   `when` は積んだ瞬間）。 */
type Pending = { osc: OscillatorNode; env: GainNode; when: number; at: number; pos: number };

export class Metronome {
  private out: GainNode | null = null;
  private outCtx: AudioContext | null = null;
  private pending: Pending[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private last: ClickClock | null = null;
  /** タイムライン上で、ここまでは積んである。 */
  private cursor = 0;

  /**
   * `read` は「いま鳴らすならこの時計で」を返す。鳴らさない（OFF・停止中）なら null。
   * 状態は Engine が正本なので、ここは写しを持たず、積むたびに読み直す。
   */
  constructor(
    private read: () => ClickClock | null,
    private vol: number,
  ) {
    /* 裏へ回った瞬間に、長い先読みで積んでおく。タイマーが間引かれてからでは遅い。 */
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.sync);
  }

  setVolume(v: number): void {
    this.vol = v;
    if (this.out) this.out.gain.value = v;
  }

  /**
   * 時計を読み直して、予約を合わせる。時計が変わっていれば（シーク・停止・ループの
   * 折り返し・テンポや拍子の変更・再生の組み直し）まだ鳴っていない予約を捨てて積み直し、
   * 同じなら続きだけを積む。何度呼んでもよい。
   */
  sync = (): void => {
    const c = this.read();
    if (!c) {
      /* 止まった後の 2 回目からは何もしない。まだ鳴っていない予約は 1 回目で捨ててあり、
         残っているのは鳴り出したもの。時刻 0 で捨て直すと、それを途中で切る
         （鳴っている途中の stop() はプチッと鳴るうえ、捨てた予約と見分けがつかない）。 */
      if (this.last) this.cancel(this.last.ctx.currentTime);
      this.last = null;
      if (this.timer !== null) clearInterval(this.timer);
      this.timer = null;
      return;
    }
    const now = c.ctx.currentTime;
    const p = this.last;
    if (!p || p.ctx !== c.ctx || p.at !== c.at || p.pos !== c.pos || p.bpm !== c.bpm || p.beatsPerBar !== c.beatsPerBar || p.stepsPerBeat !== c.stepsPerBeat) {
      this.cancel(now);
      this.cursor = clickCursor(c, now);
    } else if (c.end < p.end) {
      /* 終わりが手前に来た（ループを点けた・区間を引いた・曲が短くなった）。 */
      this.cancel(now, c.end);
      this.cursor = Math.min(this.cursor, c.end);
    }
    this.last = c;
    /* 鳴り終えたものを外す。鳴り出したばかりのものは、同じ拍を積み直さないために
       しばらく覚えておく（`planClicks` の taken）。 */
    this.pending = this.pending.filter((x) => x.when + REMEMBER > now);

    const ahead = typeof document !== "undefined" && document.hidden ? AHEAD_HIDDEN : AHEAD;
    /* どの拍をいつ鳴らすか（遅れすぎた拍を捨てるのも）は lib 側の純粋関数。 */
    const plan = planClicks(
      c,
      this.cursor,
      now,
      ahead,
      this.pending.map((x) => x.at),
    );
    for (const k of plan.clicks) this.click(c.ctx, k.when, k.accent, k.pos);
    this.cursor = plan.cursor;
    if (this.timer === null) this.timer = setInterval(this.sync, TICK_MS);
  };

  /** 音量を選んだときの確かめ用に、いますぐ 1 つ鳴らす。 */
  preview(ctx: AudioContext): void {
    this.click(ctx, ctx.currentTime + 0.02, false, null);
  }

  private output(ctx: AudioContext): GainNode {
    if (this.out && this.outCtx === ctx) return this.out;
    const g = ctx.createGain();
    g.gain.value = this.vol;
    /* マスターではなく出力へ。理由はファイル頭のコメント。 */
    g.connect(ctx.destination);
    this.out = g;
    this.outCtx = ctx;
    return g;
  }

  private click(ctx: AudioContext, when: number, accent: boolean, pos: number | null): void {
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.frequency.value = accent ? CLICK_ACCENT_HZ : CLICK_HZ;
    /* 録音だけの時計では、最初の拍（録り始めた瞬間）が積む時点でもう数 ms 過去に
       なっている（どこまでの遅れを鳴らすかは `planClicks`）。過去の時刻の start は
       すぐ鳴るのでそのまま渡し、包絡だけ今に合わせる（過去の時刻に置いたランプは
       途中から始まって、頭が欠ける）。 */
    const t = Math.max(when, ctx.currentTime);
    /* 立ち上がりを 1ms だけ寝かせる（0 から一気に上げるとプチッと鳴る）。 */
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(1, t + 0.001);
    env.gain.exponentialRampToValueAtTime(0.001, t + CLICK_LEN);
    osc.connect(env);
    env.connect(this.output(ctx));
    osc.start(when);
    osc.stop(t + CLICK_LEN + 0.005);
    osc.addEventListener("ended", () => env.disconnect(), { once: true });
    if (pos !== null) this.pending.push({ osc, env, when: t, at: when, pos });
  }

  /**
   * まだ鳴り出していない予約を捨てる（`fromPos` を渡すと、その位置以降だけ）。
   * 鳴り始めたものは切らない——50ms で自分で消えるし、途中で切るとノイズになる。
   */
  private cancel(now: number, fromPos = Number.NEGATIVE_INFINITY): void {
    this.pending = this.pending.filter((x) => {
      if (x.when <= now || x.pos < fromPos) return true;
      try {
        x.osc.stop();
      } catch {
        /* 既に止まっている */
      }
      x.env.disconnect();
      return false;
    });
  }
}
