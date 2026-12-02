import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { engine } from "../audio/instance";
import type { ClipView, TrackView } from "../audio/engine";

/**
 * テイクの一覧（#165）。選ぶと切り替わり、× で個別に消せる。クリップの
 * テイク表示から開くメニューと、右クリックメニューの両方がこれを出す。
 *
 * 削除に確認は挟まない（#188）。消した直後はログに「元に戻す」が出て、
 * Ctrl+Z / Cmd+Z でも戻せる——トラックの削除と同じ仕組み（#159）。確認は
 * 毎回出ると操作の流れを止めるうえ、慣れると読まずに押すので守りにならない。
 *
 * 切り替えはクリップ単位（#255）。`c` はどのクリップのテイクを選ぶか。分割したクリップ
 * では、その区間を録っていないテイクは押せない。
 */
export function TakeList({ t, c, onDone }: { t: TrackView; c: ClipView | null; onDone: () => void }) {
  const remove = (i: number) => {
    void engine.removeTake(t.id, i);
    onDone();
  };
  const removeOthers = () => {
    engine.removeOtherTakes(t.id);
    onDone();
  };

  return (
    <>
      {t.takes.map((k, i) => (
        // 並びは番号そのもの。途中のテイクを消すと後ろが詰まるので、番号を鍵にしてよい。
        // oxlint-disable-next-line no-array-index-key
        <div className="take-row" role="none" key={i}>
          <button
            role="menuitemradio"
            aria-checked={i === c?.takeIndex}
            className="take-pick"
            data-testid={`take-pick-${i + 1}`}
            disabled={!c || !c.takeOk[i]}
            title={c && !c.takeOk[i] ? "このクリップの区間を録っていないテイクです" : undefined}
            onClick={() => {
              if (c) void engine.selectTake(t.id, i, c.id);
              onDone();
            }}
          >
            <span className="take-mark" aria-hidden="true">
              {i === c?.takeIndex ? "●" : ""}
            </span>
            テイク {i + 1}
            <em>{k.duration.toFixed(1)}s</em>
          </button>
          <button
            role="menuitem"
            className="take-del danger"
            title={`テイク ${i + 1} を削除`}
            aria-label={`テイク ${i + 1} を削除`}
            data-testid={`take-del-${i + 1}`}
            onClick={() => remove(i)}
          >
            ×
          </button>
        </div>
      ))}
      <button role="menuitem" className="danger" data-testid="take-del-others" onClick={removeOthers}>
        使っているテイク以外をすべて削除
      </button>
    </>
  );
}

/**
 * クリップのテイク表示から開くメニュー。クリップは `overflow:hidden` なので、
 * body へ出して画面座標で置く。
 */
export function TakeMenu({ t, c, anchor, onClose }: { t: TrackView; c: ClipView; anchor: HTMLElement; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  /* 測るまでは画面の外に置く（一瞬だけ左上に出るのを避ける）。 */
  const [pos, setPos] = useState({ left: -9999, top: -9999 });

  /* 画面の外へはみ出すなら内側へ寄せる。下に収まらなければ、表示の上へ出す。 */
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const a = anchor.getBoundingClientRect();
    const below = a.bottom + 4;
    setPos({
      left: Math.max(4, Math.min(a.left, window.innerWidth - r.width - 4)),
      top: below + r.height <= window.innerHeight - 4 ? below : Math.max(4, a.top - r.height - 4),
    });
    el.querySelector<HTMLElement>("[aria-checked=true]")?.focus();
  }, [anchor, t.takeCount]);

  /* 外側クリックと Escape で閉じる（右クリックメニューと同じ作法）。 */
  useEffect(() => {
    const down = (e: PointerEvent) => {
      /* 開いた元の表示は除く。そこは押すと閉じるトグルで、ここでも閉じると
         続く click がもう一度開いてしまう。 */
      const target = e.target as Node;
      if (!box.current?.contains(target) && !anchor.contains(target)) onClose();
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      /* この Escape はメニューが使った印（クリップの選択までは外さない・#255）。 */
      e.preventDefault();
      onClose();
      anchor.focus();
    };
    addEventListener("pointerdown", down, true);
    addEventListener("keydown", key, true);
    return () => {
      removeEventListener("pointerdown", down, true);
      removeEventListener("keydown", key, true);
    };
  }, [onClose, anchor]);

  /* ↑↓ で項目を移る。 */
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...(box.current?.querySelectorAll<HTMLElement>("button") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = (at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  return createPortal(
    <div
      ref={box}
      className="ctxmenu take-menu"
      style={pos}
      role="menu"
      aria-label={`${t.name} のテイク`}
      data-testid="take-menu"
      onKeyDown={onKeyDown}
      /* portal でも React のイベントは Clip / Reel へ伝わる。止めないと、メニューを
         押した瞬間にクリップのドラッグが始まり、Reel が選択を外す。 */
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <TakeList t={t} c={c} onDone={onClose} />
    </div>,
    document.body,
  );
}
