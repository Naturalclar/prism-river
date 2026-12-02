import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { engine, tapper } from "../audio/instance";
import { BPM_MAX, BPM_MIN, clampBpm } from "../lib/grid";
import { isSingle, type TempoMap, type TempoTarget } from "../lib/tempomap";

/** これ以下の移動はクリック（＝入力欄へのフォーカス）と見なす。 */
const DRAG_PX = 3;
/** 上下ドラッグで 1 BPM 変わる距離（px）。 */
const PX_PER_BPM = 3;

/**
 * プロジェクトのテンポ（#210）。Logic Pro の LCD のテンポ表示に当たる。
 *
 * - 数値を上下にドラッグで増減（上が速い）
 * - クリックして数字を打ち、Enter か欄の外を押すと確定。Escape で取り消し
 * - フォーカス中は ↑↓ で ±1（Shift で ±10）。小数のテンポからは隣の整数へ
 *
 * - TAP を拍に合わせて 4 回以上叩く（`T` キーでも）と、その間隔から決まる（#217）。
 *   叩いている間は 1 回目から TAP が点灯する（#235。見込みが出る 4 回目より前にも、
 *   叩けていることが分かるように）
 *
 * 小数（92.5 など）も打てる。ドラッグと ↑↓、タップは整数刻み。
 *
 * 正本は Engine（`snap.bpm`）。打っている途中の文字列だけをここで持ち、確定まで
 * Engine には渡さない——「96」を打つ途中の「9」で 40 に丸められないように。
 * ドラッグ中もクリップの移動と同じく DOM を直に書き、離したときだけ渡す。
 * タップも同じで、叩いている間は見込みを欄に出すだけにして、叩き終わりに 1 回渡す
 * （`src/audio/tapper.ts`）。欄を触ったらその場で確定し、見えている値から続ける。
 *
 * 録音中（`locked`）は欄も TAP も押せない（#215）。テンポを変えるとクリップが拍に付いて
 * 動くが、録音中は再生を組み直せないので Engine が断る。打てる・叩けるままにすると、
 * 入れた値が確定の時点で黙って元へ戻る。
 *
 * テンポトラック（#216）に点が 2 つ以上あるときは、欄は**再生位置のテンポ**を出し
 * （位置の数字と同じく毎フレーム DOM に直に書く）、ドラッグ・↑↓・打ち込み・TAP は
 * 再生位置が入っている区間のテンポを変える（Logic Pro と同じ）。区間は操作を**始めた**
 * ときのもの（押したとき・打ち始めたとき・叩き始めたとき。`Engine.tempoTarget`）で、
 * 確定までに再生位置が変わり目を越えても、触っていない区間は変えない。
 * 点が 1 つなら今までと同じ。
 */
/** 録音中に欄と TAP へ出す説明。 */
const LOCKED_TITLE = "録音中はテンポを変えられません（録音を止めてから変えてください）";

const fmt = (v: number) => String(Math.round(v * 100) / 100);
/** 桁数に合わせた欄の幅。6 桁（240.00 まで）で頭打ち（下の style のコメント）。 */
const widthOf = (text: string) => `${Math.min(6, Math.max(3, text.length)) + 1.2}ch`;

export function Tempo({ bpm, tempo, locked }: { bpm: number; tempo: TempoMap; locked: boolean }) {
  /* 点が 2 つ以上なら、欄は再生位置のテンポ（区間ごとに変わる）。 */
  const multi = !isSingle(tempo);
  const current = () => (multi ? engine.bpmAtPlayhead() : engine.getSnapshot().bpm);
  /** 打っている途中の文字列。null なら Engine の値をそのまま出す。 */
  const [draft, setDraftState] = useState<string | null>(null);
  /* ポインタのハンドラは同じ描画の中で続けて呼ばれるので、打ちかけの有無は ref でも持つ。 */
  const draftRef = useRef<string | null>(null);
  const setDraft = (v: string | null) => {
    if (v === null) typed.current = null;
    else if (draftRef.current === null) typed.current = engine.tempoTarget();
    draftRef.current = v;
    setDraftState(v);
  };
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<{ y0: number; from: number; to: number; moved: boolean; target: TempoTarget } | null>(null);
  /* 打ち始めたときの区間（#216）。確定（Enter・欄の外）までに再生位置が変わり目を越えても、
     打ち始めた区間のテンポを変える。 */
  const typed = useRef<TempoTarget | null>(null);
  /* Escape で欄を出るときの blur では確定しない。 */
  const cancelled = useRef(false);

  /* 叩いている途中の見込み（まだ Engine に入っていない）。表示だけの値。 */
  const tapped = useSyncExternalStore(tapper.subscribe, tapper.getEstimate);
  /* 叩いている途中か（1 回目から。見込みはまだ出ていなくてもよい）。TAP の点灯に使う。 */
  const tapping = useSyncExternalStore(tapper.subscribe, tapper.getTapping);

  const committed = fmt(multi ? engine.bpmAtPlayhead() : bpm);
  const shown = tapped === null ? committed : String(tapped);
  /* TAP にフォーカスして Enter を押しっぱなしにしているか。リピートの click は数えない。 */
  const held = useRef(false);

  /* ドラッグ中は欄を DOM に直に書いている。その間に別の理由（再生の開始など）で
     描き直しが入ると React が確定値で上書きするので、描画のたびに書き戻す。 */
  useLayoutEffect(() => {
    const d = drag.current;
    if (d?.moved && input.current) input.current.value = String(Math.round(d.to * 100) / 100);
  });

  /* テンポトラックがあるときは、再生位置のテンポを毎フレーム書く（時計の位置と同じく
     React を通さない）。打っている途中・ドラッグ中・叩いている途中は書かない。 */
  useEffect(() => {
    if (!multi) return;
    const paint = () => {
      const el = input.current;
      if (!el || draftRef.current !== null || drag.current?.moved || tapper.getEstimate() !== null) return;
      const text = fmt(engine.bpmAtPlayhead());
      if (el.value === text) return;
      el.value = text;
      el.style.width = widthOf(text);
    };
    paint();
    return engine.onFrame(paint);
  }, [multi, tempo]);

  /* 打っている途中・ドラッグの途中で録音が始まったら、やりかけは捨てる（欄は押せなく
     なるので、blur も pointerup も来ない）。 */
  useEffect(() => {
    if (!locked) return;
    drag.current = null;
    draftRef.current = null;
    setDraftState(null);
  }, [locked]);

  const commit = (text: string) => {
    const target = typed.current ?? engine.tempoTarget();
    setDraft(null);
    const v = Number(text);
    /* 空欄や数でない入力は捨てて、今の値へ戻す。 */
    if (text.trim() === "" || !Number.isFinite(v)) return;
    engine.setBpmAt(target, v);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLInputElement>) => {
    if (e.button !== 0) return;
    /* 数字を打っている途中はドラッグにしない。キャレットを置こうとした指のぶれで
       値が動いたり、打ちかけが確定されたりしないように。 */
    if (draftRef.current !== null) return;
    /* 叩いた見込みが出ていれば先に確定し、その値からドラッグを始める。この描画の
       `bpm` は確定前の値なので、Engine から読み直す。 */
    tapper.flush();
    const from = current();
    /* 押したときの区間を控える。離すまでに再生位置が変わり目を越えても、この区間を変える（#216）。 */
    drag.current = { y0: e.clientY, from, to: from, moved: false, target: engine.tempoTarget() };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLInputElement>) => {
    const d = drag.current;
    if (!d) return;
    const dy = d.y0 - e.clientY;
    if (!d.moved && Math.abs(dy) < DRAG_PX) return;
    if (!d.moved) {
      d.moved = true;
      /* 押した時点で入ったフォーカスは外す。離したあと Space が再生のままになるように。 */
      e.currentTarget.blur();
    }
    const steps = Math.round(dy / PX_PER_BPM);
    /* 動かして元の位置へ戻したら元の値のまま（小数のテンポを整数に丸めない）。 */
    d.to = steps === 0 ? d.from : clampBpm(Math.round(d.from) + steps);
    e.currentTarget.value = String(Math.round(d.to * 100) / 100);
  };

  const endDrag = (e: ReactPointerEvent<HTMLInputElement>, apply: boolean) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (!d.moved) return;
    /* 値が変わらなかった（端で止まった等）ときは React が value を書き直さないので、
       直書きした分は自分で戻す。 */
    /* ドラッグ中に `T` で叩いた分は捨てる。あとから確定して、いま離した値を上書きしない。
       取り消し（pointercancel）でも、ドラッグを始めた時点の値に戻すのでそろえて捨てる。 */
    tapper.cancel();
    e.currentTarget.value = fmt(current());
    if (apply) engine.setBpmAt(d.target, d.to);
  };

  return (
    <span className="tempo-line">
      <label className="tempo" title={locked ? LOCKED_TITLE : undefined}>
        <input
          ref={input}
          type="number"
          inputMode="decimal"
          min={BPM_MIN}
          max={BPM_MAX}
          /* 小数のテンポも正当な値にする（step=1 だと 92.5 が不正な入力扱いになる）。 */
          step="any"
          data-testid="bpm"
          aria-label="テンポ（BPM）"
          disabled={locked}
          title={
            locked
              ? LOCKED_TITLE
              : multi
                ? "再生位置のテンポ（上下にドラッグ、または数字を打って Enter で、再生位置の区間のテンポを変える）"
                : "テンポ（上下にドラッグ、または数字を打って Enter）"
          }
          /* 桁数に合わせて広げる。固定幅だと 133.33 のような小数が欄からはみ出して切れる。
             6 桁（240.00 まで）で頭打ちにする——長く打ち続けても Deck を折り返させない。 */
          style={{ width: widthOf(draft ?? shown) }}
          value={draft ?? shown}
          /* 叩いている途中（まだ確定していない値）の印。 */
          data-tapping={tapped === null ? undefined : ""}
          onChange={(e) => setDraft(e.currentTarget.value)}
          onFocus={(e) => {
            /* 叩いた見込みが出ていれば確定してから入る（↑↓ が見えている値から動くように）。
               確定する値は欄に出ている見込みと同じなので、全選択は外れない。 */
            tapper.flush();
            e.currentTarget.select();
          }}
          onBlur={(e) => {
            if (cancelled.current) {
              cancelled.current = false;
              setDraft(null);
              return;
            }
            if (draftRef.current !== null) commit(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              commit(e.currentTarget.value);
              /* 確定したら欄を出る。入ったままだと Space が再生にならない（#151）。 */
              e.currentTarget.blur();
            } else if (e.key === "Escape") {
              cancelled.current = true;
              e.currentTarget.blur();
            } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              /* ブラウザ任せだと打ちかけの文字列から増減する。確定値から ±1 にそろえる。
                 小数のテンポからは隣の整数へ（92.5 の ↑ は 93、↓ は 92）。 */
              e.preventDefault();
              setDraft(null);
              const up = e.key === "ArrowUp";
              const n = e.shiftKey ? 10 : 1;
              const now = current();
              engine.setBpm(up ? Math.floor(now) + n : Math.ceil(now) - n);
            }
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => endDrag(e, true)}
          onPointerCancel={(e) => endDrag(e, false)}
        />
        <span>BPM</span>
      </label>
      <button
        type="button"
        className="tap"
        data-testid="tap"
        aria-label="タップテンポ"
        disabled={locked}
        /* 叩いている途中の印（#235）。色を変えるだけで大きさは変えない（Deck の幅が詰まって
           いるので、回数の表示などは足さない）。 */
        data-tapping={tapping ? "" : undefined}
        title={locked ? LOCKED_TITLE : "拍に合わせて 4 回以上叩くとテンポになる（T キーでも）"}
        /* ポインタは押した瞬間に数える（click は離したときで、拍から遅れる）。キーボードや
           支援技術からの click（detail が 0）は、対になる pointerdown が無いのでそこで数える。 */
        onPointerDown={(e) => {
          if (e.button === 0) tapper.tap(e.timeStamp);
        }}
        onClick={(e) => {
          if (e.detail === 0 && !held.current) tapper.tap(e.timeStamp);
        }}
        /* Enter を押しっぱなしにすると、リピートのたびに click が来る（33ms おき＝240 に
           なってしまう）。`T` キーと同じく、叩いた数には入れない。 */
        onKeyDown={(e) => {
          held.current = e.repeat;
        }}
        onKeyUp={() => {
          held.current = false;
        }}
        /* 押したままフォーカスが移ると keyup はここへ来ない。残さない。 */
        onBlur={() => {
          held.current = false;
        }}
      >
        TAP
      </button>
    </span>
  );
}
