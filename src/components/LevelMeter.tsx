import { useCallback, useEffect, useRef, type CSSProperties, type RefObject } from "react";
import { engine } from "../audio/instance";
import type { BusId } from "../audio/engine";
import {
  METER_TICKS,
  NO_HOLD,
  formatDb,
  holdPeak,
  isClip,
  meterPos,
  toDb,
  type MeterLevel,
  type PeakHold,
} from "../lib/meter";

/**
 * レベルメーター（#242）。マスター・バス・トラック・録音中の仮レーンで同じ部品を使う。
 *
 * 1 チャンネルは 1 本の帯で、濃い帯が RMS、その先の薄い帯が今のピーク、線が
 * ピークホールド（直近の最大を `PEAK_HOLD_MS` だけ残す）。目盛りは −60〜+6dB で、
 * dB に対して直線。数字は「リセットしてからの最大ピーク」で、0dBFS を超えたら
 * クリップの印が点き、押すまで消えない（再生を止めても残る）。
 *
 * トラックとバスの値は目安（ステレオを (L+R)/2 に畳んで読むので、位相しだいで低く出る。
 * `audio/meters.ts` 参照）。書き出しで潰れるかどうかは、L/R 別に読むマスターで見る。
 *
 * 毎フレーム動くので、README「作りの前提」どおり `engine.onFrame` で DOM を直に
 * 書き換える。React の再描画には乗せない。帯は `transform` で伸ばす——`width` /
 * `height` を書くとトラックの本数ぶんレイアウトが走る。値が変わらないフレーム
 * （停止中・無音）は何も書かない。
 */

export type MeterSource =
  | { kind: "master" }
  | { kind: "bus"; bus: BusId }
  | { kind: "track"; id: string }
  | { kind: "rec" };

/** 帯の位置を書く桁。1/1000 は 100px の帯で 0.1px＝見分けられない差。 */
const STEP = 1000;

/* 数字を出さないメーター（バス）は押す所が無いので、同じ組の「押せるメーター」と
   一緒にリセットする。組の名前 → その組のリセット関数。 */
const groups = new Map<string, Set<() => void>>();

function resetGroup(name: string): void {
  for (const fn of groups.get(name) ?? []) fn();
}

type Channel = {
  el: HTMLElement;
  rms: HTMLElement;
  peak: HTMLElement;
  hold: HTMLElement;
  /* 最後に書いた値。同じなら DOM に触らない。 */
  rmsAt: number;
  peakAt: number;
  holdAt: number;
  over: boolean;
  held: PeakHold;
};

function reader(kind: MeterSource["kind"], id: string): () => MeterLevel | readonly MeterLevel[] | null {
  if (kind === "master") return () => engine.meterMaster();
  if (kind === "bus") return () => engine.meterBus(id as BusId);
  if (kind === "track") return () => engine.meterTrack(id);
  return () => engine.meterRec();
}

/**
 * メーターを動かす。`bars` は `MeterBars` の根、`out` は数字を出す要素（無ければ出さない）。
 * `reset()` で数字とクリップの印を消す。`group` を渡すと、同じ組のメーターが
 * 一緒にリセットされる。
 *
 * `name` は数字のボタンの読み上げ用。`aria-label` を「◯◯ のピーク -3.2 dBFS、クリップあり。
 * 押すとリセット」と書き、見えている数字（とクリップの有無）が支援技術からも読めるように
 * する。書き換えるのは値が変わったときだけで、`aria-live` は付けない——再生中に最大値が
 * 更新されるたびに読み上げられると騒がしいので、フォーカスしたときに今の値が読めれば足りる。
 */
export function useLevelMeter(
  source: MeterSource,
  group?: string,
  name?: string,
): {
  bars: RefObject<HTMLSpanElement | null>;
  out: RefObject<HTMLButtonElement | null>;
  reset: () => void;
} {
  const bars = useRef<HTMLSpanElement>(null);
  const out = useRef<HTMLButtonElement>(null);
  const clear = useRef<() => void>(() => {});
  const relabel = useRef<() => void>(() => {});

  const kind = source.kind;
  const id = source.kind === "bus" ? source.bus : source.kind === "track" ? source.id : "";

  useEffect(() => {
    const root = bars.current;
    if (!root) return;
    const read = reader(kind, id);
    const vertical = root.classList.contains("lm-v");
    const chans: Channel[] = [...root.querySelectorAll<HTMLElement>(".lm-ch")].map((el) => ({
      el,
      rms: el.querySelector<HTMLElement>(".lm-rms") as HTMLElement,
      peak: el.querySelector<HTMLElement>(".lm-peak") as HTMLElement,
      hold: el.querySelector<HTMLElement>(".lm-hold") as HTMLElement,
      rmsAt: 0,
      peakAt: 0,
      holdAt: 0,
      over: false,
      held: NO_HOLD,
    }));
    /* リセットしてからの最大ピーク（線形）と、クリップしたか。 */
    let max = 0;
    let clipped = false;
    let shown = "";
    let lit = false;

    const scale = (el: HTMLElement, p: number) => {
      el.style.transform = vertical ? `scaleY(${p})` : `scaleX(${p})`;
    };

    /* 名前は React が data-name に書く（改名されても、ここを購読し直さずに読める）。 */
    const say = () => {
      const el = out.current;
      if (!el) return;
      const tail = el.dataset.also ? `（${el.dataset.also}）` : "";
      el.setAttribute(
        "aria-label",
        `${el.dataset.name ?? ""} のピーク ${shown} dBFS${lit ? "、クリップあり" : ""}。押すとリセット${tail}`,
      );
    };
    relabel.current = say;

    const label = () => {
      const text = formatDb(toDb(max));
      const el = out.current;
      if (text === shown && clipped === lit) return;
      if (text !== shown) {
        shown = text;
        if (el) el.textContent = text;
      }
      if (clipped !== lit) {
        lit = clipped;
        root.toggleAttribute("data-clip", clipped);
        el?.toggleAttribute("data-clip", clipped);
      }
      say();
    };

    const paint = () => {
      const got = read();
      const now = performance.now();
      for (let i = 0; i < chans.length; i++) {
        const c = chans[i];
        const lv = got === null ? null : "peak" in got ? got : got[i];
        const peakDb = lv ? toDb(lv.peak) : -Infinity;
        /* 鳴っていない間は線を残さない（最後の値が出たままだと、鳴っているように見える）。 */
        c.held = lv ? holdPeak(c.held, peakDb, now) : NO_HOLD;
        const rmsAt = lv ? Math.round(meterPos(toDb(lv.rms)) * STEP) : 0;
        const peakAt = Math.round(meterPos(peakDb) * STEP);
        const holdAt = Math.round(meterPos(c.held.db) * STEP);
        if (rmsAt !== c.rmsAt) {
          c.rmsAt = rmsAt;
          scale(c.rms, rmsAt / STEP);
        }
        if (peakAt !== c.peakAt) {
          c.peakAt = peakAt;
          scale(c.peak, peakAt / STEP);
        }
        if (holdAt !== c.holdAt) {
          /* 線は帯と同じ大きさの箱の縁。箱ごとずらして、縁を値の位置に合わせる。 */
          const off = 100 - holdAt / (STEP / 100);
          c.hold.style.transform = vertical ? `translateY(${off}%)` : `translateX(${-off}%)`;
          if ((holdAt > 0) !== (c.holdAt > 0)) c.el.classList.toggle("held", holdAt > 0);
          c.holdAt = holdAt;
        }
        const over = lv ? isClip(lv.peak) : false;
        if (over !== c.over) {
          c.over = over;
          c.el.classList.toggle("over", over);
        }
        if (lv && lv.peak > max) max = lv.peak;
        if (over) clipped = true;
      }
      label();
    };

    const reset = () => {
      max = 0;
      clipped = false;
      /* 止まっている間はフレームが来ないので、ここで書き直す。 */
      label();
    };
    clear.current = reset;
    const set = group ? (groups.get(group) ?? new Set<() => void>()) : null;
    if (group && set) {
      groups.set(group, set);
      set.add(reset);
    }

    paint();
    const off = engine.onFrame(paint);
    return () => {
      off();
      set?.delete(reset);
    };
  }, [kind, id, group]);

  /* 改名されたら、値が変わるのを待たずに読み上げの名前を直す。 */
  useEffect(() => relabel.current(), [name]);

  const reset = useCallback(() => {
    if (group) resetGroup(group);
    else clear.current();
  }, [group]);

  return { bars, out, reset };
}

/**
 * メーターの帯。`orient` は帯の伸びる向き（`h` は左→右、`v` は下→上）。
 * 見た目だけの要素なので、読み上げには出さない（数字のボタンが名前を持つ）。
 */
export function MeterBars({
  bars,
  orient,
  channels = 1,
  className,
  testId,
}: {
  bars: RefObject<HTMLSpanElement | null>;
  orient: "h" | "v";
  channels?: number;
  className?: string;
  testId?: string;
}) {
  return (
    <span
      className={`lm lm-${orient}${className ? ` ${className}` : ""}`}
      ref={bars}
      data-testid={testId}
      aria-hidden="true"
    >
      {Array.from({ length: channels }, (_, ch) => (
        <b className="lm-ch" key={ch}>
          <i className="lm-peak" />
          <i className="lm-rms" />
          <i className="lm-hold" />
          {METER_TICKS.map((db) => {
            const at = `${(meterPos(db) * 100).toFixed(2)}%`;
            const style: CSSProperties = orient === "h" ? { left: at } : { bottom: at };
            return <s key={db} className={db === 0 ? "zero" : undefined} style={style} />;
          })}
        </b>
      ))}
    </span>
  );
}

const READ_TITLE = "リセットしてからの最大ピーク（dBFS）。赤は 0dBFS を超えた印。押すとリセット";

/**
 * トラックヘッダのメーター。帯はヘッダの右端に縦に置き（`.head` を基準に絶対配置）、
 * 数字はこの要素を置いた行（PAN の行）の右端に出す。
 */
export function TrackMeter({ id, name }: { id: string; name: string }) {
  const { bars, out, reset } = useLevelMeter({ kind: "track", id }, undefined, name);
  return (
    <>
      <button
        type="button"
        className="lm-read mono"
        ref={out}
        title={READ_TITLE}
        data-name={name}
        data-testid="meter-read"
        onClick={reset}
      >
        -∞
      </button>
      <MeterBars bars={bars} orient="v" className="lm-track" testId="meter-track" />
    </>
  );
}

/** Deck のバスのメーター。数字は出さず、マスターのメーターを押すと一緒にリセットされる。 */
export function BusMeter({ bus }: { bus: BusId }) {
  const { bars } = useLevelMeter({ kind: "bus", bus }, "deck");
  return <MeterBars bars={bars} orient="h" className="lm-bus" testId={`meter-bus-${bus}`} />;
}

/** マスターの L/R。全体が 1 つのボタンで、押すとバスのメーターごとリセットする。 */
export function MasterMeter() {
  const { bars, out, reset } = useLevelMeter({ kind: "master" }, "deck", "マスター");
  return (
    <span className="meter">
      <button
        type="button"
        className="lm-read mono"
        ref={out}
        title={`${READ_TITLE}（バスのメーターも）`}
        data-name="マスター"
        data-also="バスのメーターも"
        data-testid="meter-master-read"
        onClick={reset}
      >
        -∞
      </button>
      <MeterBars bars={bars} orient="h" channels={2} testId="meter-master" />
    </span>
  );
}

/**
 * 録音中のレーンに出す入力レベル。新しいトラックに録っている間はヘッダがまだ無いので、
 * 仮のレーンの左端に出す（横にスクロールしても付いてくる）。
 */
export function RecMeter() {
  const { bars } = useLevelMeter({ kind: "rec" });
  return <MeterBars bars={bars} orient="v" className="lm-lane" testId="meter-rec" />;
}
