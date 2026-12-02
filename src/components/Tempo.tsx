import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { engine } from "../audio/instance";
import { BPM_MAX, BPM_MIN, clampBpm } from "../lib/grid";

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
 * 小数（92.5 など）も打てる。ドラッグと ↑↓ は整数刻み。
 *
 * 正本は Engine（`snap.bpm`）。打っている途中の文字列だけをここで持ち、確定まで
 * Engine には渡さない——「96」を打つ途中の「9」で 40 に丸められないように。
 * ドラッグ中もクリップの移動と同じく DOM を直に書き、離したときだけ渡す。
 */
export function Tempo({ bpm }: { bpm: number }) {
  /** 打っている途中の文字列。null なら Engine の値をそのまま出す。 */
  const [draft, setDraftState] = useState<string | null>(null);
  /* ポインタのハンドラは同じ描画の中で続けて呼ばれるので、打ちかけの有無は ref でも持つ。 */
  const draftRef = useRef<string | null>(null);
  const setDraft = (v: string | null) => {
    draftRef.current = v;
    setDraftState(v);
  };
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<{ y0: number; from: number; to: number; moved: boolean } | null>(null);
  /* Escape で欄を出るときの blur では確定しない。 */
  const cancelled = useRef(false);

  const shown = String(Math.round(bpm * 100) / 100);

  /* ドラッグ中は欄を DOM に直に書いている。その間に別の理由（再生の開始など）で
     描き直しが入ると React が確定値で上書きするので、描画のたびに書き戻す。 */
  useLayoutEffect(() => {
    const d = drag.current;
    if (d?.moved && input.current) input.current.value = String(Math.round(d.to * 100) / 100);
  });

  const commit = (text: string) => {
    setDraft(null);
    const v = Number(text);
    /* 空欄や数でない入力は捨てて、今の値へ戻す。 */
    if (text.trim() === "" || !Number.isFinite(v)) return;
    engine.setBpm(v);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLInputElement>) => {
    if (e.button !== 0) return;
    /* 数字を打っている途中はドラッグにしない。キャレットを置こうとした指のぶれで
       値が動いたり、打ちかけが確定されたりしないように。 */
    if (draftRef.current !== null) return;
    drag.current = { y0: e.clientY, from: bpm, to: bpm, moved: false };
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
    e.currentTarget.value = shown;
    if (apply) engine.setBpm(d.to);
  };

  return (
    <label className="tempo">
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
        title="テンポ（上下にドラッグ、または数字を打って Enter）"
        /* 桁数に合わせて広げる。固定幅だと 133.33 のような小数が欄からはみ出して切れる。
           6 桁（240.00 まで）で頭打ちにする——長く打ち続けても Deck を折り返させない。 */
        style={{ width: `${Math.min(6, Math.max(3, (draft ?? shown).length)) + 1.2}ch` }}
        value={draft ?? shown}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onFocus={(e) => e.currentTarget.select()}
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
            engine.setBpm(up ? Math.floor(bpm) + n : Math.ceil(bpm) - n);
          }
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endDrag(e, true)}
        onPointerCancel={(e) => endDrag(e, false)}
      />
      <span>BPM</span>
    </label>
  );
}
