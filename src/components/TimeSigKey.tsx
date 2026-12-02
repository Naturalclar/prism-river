import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { engine } from "../audio/instance";
import {
  TIME_SIG_DENS,
  TIME_SIG_NUM_MAX,
  TIME_SIG_NUM_MIN,
  stepsPerBarOf,
  timeSigLabel,
  type TimeSig,
} from "../lib/grid";

const NUMS = Array.from({ length: TIME_SIG_NUM_MAX - TIME_SIG_NUM_MIN + 1 }, (_, i) => TIME_SIG_NUM_MIN + i);

/**
 * プロジェクトの拍子（#219）。Logic Pro の LCD でテンポと並んでいる拍子に当たる。
 *
 * LCD には今の拍子（`4/4`）だけを出し、押すと分子（1〜16）と分母（2 / 4 / 8 / 16）を
 * 選ぶ小さな箱が開く。LCD に 2 つの欄を常に出す幅は Deck に無い（1280 幅で 1 段に
 * 収めるのがぎりぎり）。箱の見た目と閉じ方は Deck のメニュー（`DeckMenu`）や
 * メトロノームの音量（`MetronomeKey`）と同じ: `.ctxmenu` の見た目、外側を押す / Escape /
 * フォーカスが外へ出る / 幅が変わる、で閉じる。
 *
 * 中身は選択肢の一覧ではなく 2 つの `<select>` なので、role は menu ではなく dialog
 * （モーダルではない）。`<select>` はキーボード（↑↓・文字）でもタッチでも OS の作法の
 * まま選べ、390px 幅でも場所を取らない。選んだ時点でそのまま反映する（確定ボタンは
 * 置かない。テンポの ↑↓ と同じ）。
 *
 * 録音中（`locked`）は押せない（テンポの欄・TAP と同じ・#215）。開いていた箱も閉じる。
 *
 * 正本は Engine（`snap.timeSig`）。ここが持つのは開閉だけ。
 */
/** 録音中にボタンへ出す説明（テンポの欄と同じ言い方）。 */
const LOCKED_TITLE = "録音中は拍子を変えられません（録音を止めてから変えてください）";

export function TimeSigKey({ sig, locked }: { sig: TimeSig; locked: boolean }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const num = useRef<HTMLSelectElement>(null);
  const id = useId();

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  /* ボタンの真下に出し、画面端では内側へ寄せる。開いたら分子の欄へフォーカスを入れる
     （キーボードで開いてそのまま ↑↓ で選べるように）。 */
  useLayoutEffect(() => {
    if (!open) return;
    const el = box.current;
    const a = button.current?.getBoundingClientRect();
    if (!el || !a) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(4, Math.min(a.left, window.innerWidth - r.width - 4)),
      top: a.bottom + 4,
    });
    num.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    /* 位置は開いた瞬間に測るだけなので、幅が変わったら閉じる（DeckMenu と同じ）。 */
    const resize = () => setOpen(false);
    addEventListener("pointerdown", down, true);
    addEventListener("resize", resize);
    return () => {
      removeEventListener("pointerdown", down, true);
      removeEventListener("resize", resize);
    };
  }, [open]);

  /* 開いている間に録音が始まったら閉じる（R キーで録り始められる）。 */
  useEffect(() => {
    if (locked) setOpen(false);
  }, [locked]);

  const label = timeSigLabel(sig);

  return (
    <span
      ref={wrap}
      className="timesig-wrap"
      /* Tab でフォーカスが外の要素へ移ったら閉じる。移り先が無い blur は無視する
         （DeckMenu と同じ理由: Safari はクリックでボタンにフォーカスを移さない）。 */
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        if (open && to && !wrap.current?.contains(to)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        className="timesig"
        data-testid="timesig"
        /* 5 文字の拍子（10/16〜16/16）は字間を詰める（styles.css）。 */
        data-long={label.length >= 5 ? "" : undefined}
        /* 読み上げは「拍子 3/4」。固定の名前だけにすると今の値が読まれない。 */
        aria-label={`拍子 ${label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-pop` : undefined}
        disabled={locked}
        title={locked ? LOCKED_TITLE : "拍子（押して分子と分母を選ぶ）"}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          } else if (e.key === "Escape" && open) {
            e.preventDefault();
            close(true);
          }
        }}
      >
        {label}
      </button>
      {open && !locked && (
        <div
          ref={box}
          id={`${id}-pop`}
          className="ctxmenu timesig-pop"
          role="dialog"
          aria-label="拍子"
          data-testid="timesig-pop"
          /* 初回は仮の位置。layout effect が描画前に測って置き直す。 */
          style={pos ?? { left: 0, top: 0 }}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            close(true);
          }}
        >
          <div className="timesig-row">
            <select
              ref={num}
              data-testid="timesig-num"
              aria-label="拍子の分子（1 小節の拍数）"
              value={sig.num}
              onChange={(e) => engine.setTimeSig({ num: Number(e.currentTarget.value), den: sig.den })}
            >
              {NUMS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <span aria-hidden="true">/</span>
            <select
              data-testid="timesig-den"
              aria-label="拍子の分母（1 拍の音符）"
              value={sig.den}
              onChange={(e) => engine.setTimeSig({ num: sig.num, den: Number(e.currentTarget.value) })}
            >
              {TIME_SIG_DENS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
          {/* テンポの意味は拍子で変わらない（6/8 でも 4 分音符の数）。選んだ結果が
              格子でどうなるかを数で見せる。 */}
          <small className="timesig-note" data-testid="timesig-note">
            1 小節 ＝ 16 分 × {stepsPerBarOf(sig)}。BPM は 4 分音符の数のまま。
          </small>
        </div>
      )}
    </span>
  );
}
