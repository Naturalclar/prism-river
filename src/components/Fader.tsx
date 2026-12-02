import { useRef, useState } from "react";
import { faderToGain, formatDb, gainToFader, parseDb } from "../lib/gain";

/*
 * 音量のフェーダー（#241）。トラック・バス・マスターで共通。
 *
 * 正本は Engine の線形倍率（保存の形も同じ）。ここでは表示と操作だけを dB にする:
 * - スライダーの値は「つまみの位置」（0〜1）で、倍率とは `lib/gain.ts` のカーブで行き来する。
 *   0dB 付近が広く、下が詰まる。最下端は −∞（無音）、最上端は +6dB
 * - ダブルクリック、または Alt + クリックで 0dB に戻す
 * - 数字（`DbField`）をクリックして dB を打ち、Enter で確定（テンポの欄と同じ作法）
 *
 * 動かすたびに `onChange` を 1 回呼ぶだけの形にしてある。「押して離すまで」を 1 件に
 * まとめるのは呼び出し先（Engine）の仕事なので、ここでは確定点を作らない。
 */

/** つまみの刻み（位置）。0dB 付近で約 0.07dB、−20dB 付近で約 0.15dB。 */
const STEP = 0.002;

export function GainSlider({
  gain,
  onChange,
  label,
  id,
}: {
  gain: number;
  onChange: (gain: number) => void;
  label: string;
  id?: string;
}) {
  return (
    <input
      type="range"
      id={id}
      min={0}
      max={1}
      step={STEP}
      value={gainToFader(gain)}
      aria-label={label}
      /* 支援技術には位置（0〜1）ではなく dB を読ませる。 */
      aria-valuetext={formatDb(gain)}
      title={`${formatDb(gain)}（ダブルクリック / Alt + クリックで 0dB）`}
      onChange={(e) => onChange(faderToGain(e.currentTarget.valueAsNumber))}
      onDoubleClick={() => onChange(1)}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.altKey) return;
        /* 押した位置へつまみが跳ぶ既定の動きを止めてから 0dB にする。止めないと、
           0dB にした直後に押した位置の値で上書きされる。 */
        e.preventDefault();
        onChange(1);
      }}
      /* つまみが跳ぶのは mousedown の既定の動き。pointerdown の preventDefault で互換の
         mousedown は来ないはずだが、来たときのためにこちらでも止める。 */
      onMouseDown={(e) => {
        if (e.altKey) e.preventDefault();
      }}
    />
  );
}

/**
 * フェーダーの dB の数字。クリックすると欄になり、dB を打って Enter で確定する
 * （`-6` / `-6 dB` / `+1.5` / `-inf`）。Escape で取り消し、欄の外を押すと確定。
 * 読めない文字列は捨てて元の値に戻す。
 *
 * テンポの欄（`Tempo.tsx`）と同じく、打っている途中の文字列だけをここで持ち、確定まで
 * Engine には渡さない——「-12」を打つ途中の「-1」で音量が跳ねないように。
 */
export function DbField({
  gain,
  onChange,
  label,
  testId,
  className,
}: {
  gain: number;
  onChange: (gain: number) => void;
  label: string;
  testId?: string;
  className?: string;
}) {
  /** 打っている途中の文字列。null なら Engine の値をそのまま出す。 */
  const [draft, setDraftState] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  const setDraft = (v: string | null) => {
    draftRef.current = v;
    setDraftState(v);
  };
  /* Escape で欄を出るときの blur では確定しない。 */
  const cancelled = useRef(false);
  /* クリックで入ったときは全選択を保つ（離したときの既定の動きでキャレットが置かれ、
     選択が外れる。打ち始めた数字が今の値の後ろに付いてしまう）。 */
  const entering = useRef(false);

  const commit = (text: string) => {
    setDraft(null);
    const g = parseDb(text);
    if (g !== null) onChange(g);
  };

  return (
    <input
      type="text"
      className={className ? `db ${className}` : "db"}
      inputMode="decimal"
      spellCheck={false}
      autoComplete="off"
      data-testid={testId}
      aria-label={label}
      title="dB を打って Enter（-inf で無音）"
      value={draft ?? formatDb(gain)}
      onChange={(e) => setDraft(e.currentTarget.value)}
      onPointerDown={(e) => {
        entering.current = document.activeElement !== e.currentTarget;
      }}
      onMouseUp={(e) => {
        if (entering.current) e.preventDefault();
        entering.current = false;
      }}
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
        }
      }}
    />
  );
}
