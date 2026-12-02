import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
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
 * - フォーカス中は ↑↓ で ±1（Shift で ±10）
 *
 * 正本は Engine（`snap.bpm`）。打っている途中の文字列だけをここで持ち、確定まで
 * Engine には渡さない——「96」を打つ途中の「9」で 40 に丸められないように。
 * ドラッグ中もクリップの移動と同じく DOM を直に書き、離したときだけ渡す。
 */
export function Tempo({ bpm }: { bpm: number }) {
  /** 打っている途中の文字列。null なら Engine の値をそのまま出す。 */
  const [draft, setDraft] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<{ y0: number; from: number; to: number; moved: boolean } | null>(null);
  /* Escape で欄を出るときの blur では確定しない。 */
  const cancelled = useRef(false);

  const shown = String(Math.round(bpm * 100) / 100);

  const commit = (text: string) => {
    setDraft(null);
    const v = Number(text);
    /* 空欄や数でない入力は捨てて、今の値へ戻す。 */
    if (text.trim() === "" || !Number.isFinite(v)) return;
    engine.setBpm(v);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLInputElement>) => {
    if (e.button !== 0) return;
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
      /* 打ちかけがあれば捨てる。ドラッグは今の値からの増減。 */
      setDraft(null);
      e.currentTarget.blur();
    }
    d.to = clampBpm(Math.round(d.from) + Math.round(dy / PX_PER_BPM));
    e.currentTarget.value = String(d.to);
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
    <label className="tempo" title="テンポ（上下にドラッグ、または数字を打って Enter）">
      <input
        ref={input}
        type="number"
        inputMode="decimal"
        min={BPM_MIN}
        max={BPM_MAX}
        step={1}
        data-testid="bpm"
        aria-label="テンポ（BPM）"
        value={draft ?? shown}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => {
          if (cancelled.current) {
            cancelled.current = false;
            setDraft(null);
            return;
          }
          if (draft !== null) commit(e.currentTarget.value);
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
            /* ブラウザ任せだと打ちかけの文字列から増減する。確定値から ±1 にそろえる。 */
            e.preventDefault();
            setDraft(null);
            const step = (e.shiftKey ? 10 : 1) * (e.key === "ArrowUp" ? 1 : -1);
            engine.setBpm(Math.round(bpm) + step);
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
