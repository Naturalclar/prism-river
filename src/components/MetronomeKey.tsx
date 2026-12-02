import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { engine } from "../audio/instance";
import { METRONOME_LEVELS, metronomeLevelOf } from "../lib/metronome";

/** 長押しでメニューを出すまでの時間（ms）。OS の長押しと同じくらい。 */
const HOLD_MS = 500;

/**
 * メトロノームのボタン（#213）。押すと ON / OFF（キーボードは `K`）。
 *
 * 音量は Deck に置き場が無い（1280 / 1366 幅で 1 段に収めるのがぎりぎり）ので、
 * このボタンの右クリックメニューに 3 段階で置く。右クリックメニュー（#78）と同じ
 * 見た目（`.ctxmenu`）・同じ閉じ方（外側を押す / Escape）にしてある。`ContextMenu`
 * そのものはトラックの 複製 / 削除 に決め打ちなので使い回していない。
 * 開き方は 右クリック、タッチの長押し、キーボードの ContextMenu キー / Shift+F10。
 * 開閉は表示だけの状態なので、ほかのメニューと同じくローカル state に置く。
 */
export function MetronomeKey({ on, vol }: { on: boolean; vol: number }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  /* 長押しでメニューを出した指を離したときの click を、ON / OFF にしない。 */
  const held = useRef(false);
  const level = metronomeLevelOf(vol);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  const items = () => [...(box.current?.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]") ?? [])];

  /* ボタンの真下に出し、画面端では内側へ寄せる。開いたら、いまの音量の項目へ
     フォーカスを入れる（キーボードで開いてそのまま ↑↓ で選べるように）。 */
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
    (items().find((b) => b.getAttribute("aria-checked") === "true") ?? el).focus();
    /* 開いた瞬間だけ測る。音量を選べば閉じるので、開いている間に項目は変わらない。 */
    // oxlint-disable-next-line exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const down = (e: globalThis.PointerEvent) => {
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

  useEffect(
    () => () => {
      if (hold.current !== null) clearTimeout(hold.current);
    },
    [],
  );

  const endHold = () => {
    if (hold.current !== null) clearTimeout(hold.current);
    hold.current = null;
  };

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    held.current = false;
    endHold();
    /* マウスは右クリックがあるので、長押しはタッチとペンだけ。 */
    if (e.pointerType === "mouse") return;
    hold.current = setTimeout(() => {
      hold.current = null;
      held.current = true;
      setOpen(true);
    }, HOLD_MS);
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" || e.key === "Tab") {
      /* Tab で外へ出すと、閉じたメニューの次の要素がどこか分からなくなる。ボタンへ戻す。 */
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    }
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    if (e.key === "ArrowDown") next = (at + 1) % list.length;
    else if (e.key === "ArrowUp") next = (at - 1 + list.length) % list.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = list.length - 1;
    else return;
    e.preventDefault();
    list[next]?.focus();
  };

  return (
    <div ref={wrap} className="metro-wrap">
      <button
        ref={button}
        className={`key${on ? " lit" : ""}`}
        title="メトロノーム (K)。再生中と録音中に拍を鳴らす。音量は右クリック / 長押し / Shift+F10"
        aria-label="メトロノーム"
        aria-pressed={on}
        /* 押すと ON / OFF だが、音量のメニューも持っていることを伝える。 */
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="metronome"
        onClick={() => {
          if (held.current) {
            held.current = false;
            return;
          }
          if (open) setOpen(false);
          engine.toggleMetronome();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          endHold();
          setOpen(true);
        }}
        onPointerDown={onPointerDown}
        onPointerUp={endHold}
        onPointerLeave={endHold}
        onPointerCancel={endHold}
        onKeyDown={(e) => {
          /* ContextMenu キー / Shift+F10 は contextmenu イベントも飛ばすが、ブラウザと
             OS によって飛ばない（macOS にはどちらも無い）ので、キーでも直に開く。 */
          if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            e.preventDefault();
            setOpen(true);
          } else if (e.key === "Escape" && open) {
            e.preventDefault();
            close(true);
          }
        }}
      >
        {/* メトロノームの箱と振り子。線で描く（.metro-icon が .key svg の塗りを切る）。 */}
        <svg className="metro-icon" viewBox="0 0 16 16">
          <path d="M6 2h4l2.5 12h-9z" />
          <path d="M8 11l3.6-7.2" />
        </svg>
      </button>
      {open && (
        <div
          ref={box}
          className="ctxmenu metro-menu"
          role="menu"
          aria-label="メトロノームの音量"
          data-testid="metronome-menu"
          tabIndex={-1}
          /* 初回は仮の位置。layout effect が描画前に測って置き直す。 */
          style={pos ?? { left: 0, top: 0 }}
          onKeyDown={onMenuKey}
          onContextMenu={(e) => e.preventDefault()}
        >
          {METRONOME_LEVELS.map((l) => (
            <button
              key={l.id}
              role="menuitemradio"
              aria-checked={l.id === level}
              tabIndex={-1}
              data-testid={`metronome-vol-${l.id}`}
              onClick={() => {
                engine.setMetronomeVol(l.gain);
                close(true);
              }}
            >
              <span className="take-mark" aria-hidden="true">
                {l.id === level ? "●" : ""}
              </span>
              音量 {l.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
