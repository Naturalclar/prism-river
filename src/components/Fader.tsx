import { useRef, useState, type KeyboardEvent } from "react";
import { faderToGain, formatDb, GAIN_MAX, gainToFader, parseDb, stepDb } from "../lib/gain";

/*
 * 音量のフェーダー（#241）。トラック・バス・マスターで共通。
 *
 * 正本は Engine の線形倍率（保存の形も同じ）。ここでは表示と操作だけを dB にする:
 * - スライダーの値は「つまみの位置」（0〜1）で、倍率とは `lib/gain.ts` のカーブで行き来する。
 *   0dB 付近が広く、下が詰まる。最下端は −∞（無音）、最上端は +6dB
 * - ダブルクリック、または Alt + クリックで 0dB に戻す
 * - 数字（`DbField`）をクリックして dB を打ち、Enter で確定（テンポの欄と同じ作法）
 * - キーは dB で刻む（`dbKey`）。つまみの位置の刻みのままだと、0dB 付近は 1 回 0.07dB で
 *   1dB 動かすのに 15 回かかり、−60dB 付近では 1 回で 0.65dB 跳ぶ
 *
 * 動かすたびに `onChange` を 1 回呼ぶだけの形にしてある。「押して離すまで」を 1 件に
 * まとめるのは呼び出し先（Engine）の仕事なので、ここでは確定点を作らない。
 */

/** つまみの刻み（位置）。マウスで引くときの細かさ。0dB 付近で約 0.07dB、−20dB 付近で約 0.15dB。 */
const STEP = 0.002;

/**
 * キー操作を dB の刻みに直す。扱ったキーなら次の倍率、扱わないキーなら null。
 * - ↑ / → で +1dB、↓ / ← で −1dB（`Shift` で 0.1dB 刻み。細かく合わせる方を修飾キーに
 *   した——大きく動かすのは PageUp / PageDown が受け持つ）
 * - PageUp / PageDown で ±6dB
 * - Home で最小（−∞）、End で最大（+6dB）。ARIA のスライダーと `<input type="range">` の作法どおり
 * - 0dB に戻すのはスライダーだけの `0` キー（`GainSlider`。数字の欄では `0` は入力なので、ここには入れない）
 * 刻みは格子にそろえる（`-1.4 dB` の ↑ は `-1.0 dB`）。−∞ からの ↑ は −60dB（`stepDb`）。
 * 押しっぱなしのリピートも 1 回ずつここを通る。
 */
export function dbKey(e: KeyboardEvent, gain: number): number | null {
  if (e.altKey || e.ctrlKey || e.metaKey) return null;
  const fine = e.shiftKey ? 0.1 : 1;
  switch (e.key) {
    case "ArrowUp":
    case "ArrowRight":
      return stepDb(gain, 1, fine);
    case "ArrowDown":
    case "ArrowLeft":
      return stepDb(gain, -1, fine);
    case "PageUp":
      return stepDb(gain, 1, 6);
    case "PageDown":
      return stepDb(gain, -1, 6);
    case "Home":
      return 0;
    case "End":
      return GAIN_MAX;
    default:
      return null;
  }
}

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
  /* 押した時点の倍率。引いて元の位置へ戻して離したら、ちょうどこの倍率に戻す。 */
  const held = useRef<number | null>(null);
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
      title={`${formatDb(gain)}（ダブルクリック / Alt + クリック / 0 キーで 0dB。↑↓ で 1dB、Shift で 0.1dB、PageUp / PageDown で 6dB、Home で -∞、End で +6dB）`}
      onChange={(e) => {
        /* 保存の倍率（既定の 0.85 など）は、つまみの刻みの上に乗っているとは限らない。
           刻みの位置から倍率を作り直すと、引いて元の位置へ戻しただけでも 0.85 が 0.849… に
           なり、履歴（#251）は「変えた」1 件を残す。押した時点（押していなければ今）の倍率と
           同じ刻みに来たら、その倍率をそのまま使う。 */
        const at = Math.round(e.currentTarget.valueAsNumber / STEP);
        const anchor = held.current ?? gain;
        if (at === Math.round(gainToFader(anchor) / STEP)) {
          if (anchor !== gain) onChange(anchor);
          return;
        }
        onChange(faderToGain(e.currentTarget.valueAsNumber));
      }}
      onDoubleClick={() => onChange(1)}
      onKeyDown={(e) => {
        /* 0dB（ユニティ）へ戻すキー。ダブルクリック / Alt + クリックのキーボード版。 */
        const unity = e.key === "0" && !e.altKey && !e.ctrlKey && !e.metaKey;
        const next = unity ? 1 : dbKey(e, gain);
        if (next === null) return;
        /* ブラウザ既定の位置の刻みでは動かさない。 */
        e.preventDefault();
        if (next !== gain) onChange(next);
      }}
      onPointerDown={(e) => {
        held.current = gain;
        /* 離したら（要素の外で離しても）忘れる。タッチで引いている途中にブラウザが操作を
           引き取ったとき（pointercancel）も忘れる——残すと、あとのポインタを経ない変更が
           同じ刻みに来たときに古い倍率へ戻る。 */
        const forget = () => {
          held.current = null;
          removeEventListener("pointerup", forget, true);
          removeEventListener("pointercancel", forget, true);
        };
        addEventListener("pointerup", forget, true);
        addEventListener("pointercancel", forget, true);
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
        /* 日本語入力の変換を確定する Enter では確定しない（`TrackName.tsx` と同じ）。
           ここで確定すると、変換中の「ー６」が読めずに黙って捨てられていた。 */
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Enter") {
          /* 打っていなければ何も書かない。表示は丸めた値（`-1.4 dB`）なので、それを読み
             直して書くと、押して Enter を押しただけで保存の倍率が変わってしまう
             （0.85 → 0.8511…）。 */
          if (draftRef.current !== null) commit(e.currentTarget.value);
          /* 確定したら欄を出る。入ったままだと Space が再生にならない（#151）。 */
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          cancelled.current = true;
          e.currentTarget.blur();
        } else if (draftRef.current === null && e.key !== "Home" && e.key !== "End"
          && e.key !== "ArrowLeft" && e.key !== "ArrowRight") {
          /* 打っていない間は ↑↓・PageUp / PageDown でスライダーと同じく dB で刻む
             （テンポの欄の ↑↓ と同じ）。打っている途中は文字の編集を優先する。
             ←→・Home / End は欄の中のキャレットの移動のまま（0dB へ戻す 0 キーも入力のまま）。 */
          const next = dbKey(e, gain);
          if (next === null) return;
          e.preventDefault();
          if (next !== gain) onChange(next);
        }
      }}
    />
  );
}
