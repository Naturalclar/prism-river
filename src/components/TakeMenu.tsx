import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { engine } from "../audio/instance";
import type { TrackView } from "../audio/engine";

/**
 * テイクの一覧（#165）。選ぶと切り替わり、× で個別に消せる。クリップの
 * テイク表示から開くメニューと、右クリックメニューの両方がこれを出す。
 *
 * 削除は元に戻せない（録った音そのものが消える）ので、確認を挟む。トラックの
 * 削除に取り消しが入ったら（#159）、こちらも同じ仕組みに寄せる。
 */
export function TakeList({ t, onDone }: { t: TrackView; onDone: () => void }) {
  const remove = (i: number) => {
    const active = i === t.takeIndex ? "（いま使っているテイクです）" : "";
    if (!window.confirm(`${t.name} のテイク ${i + 1} を削除します${active}。元には戻せません。続けますか？`)) return;
    void engine.removeTake(t.id, i);
    onDone();
  };
  const removeOthers = () => {
    const n = t.takeCount - 1;
    if (
      !window.confirm(
        `${t.name} のテイク ${t.takeIndex + 1} だけを残して、他の ${n} つを削除します。元には戻せません。続けますか？`,
      )
    ) {
      return;
    }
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
            aria-checked={i === t.takeIndex}
            className="take-pick"
            data-testid={`take-pick-${i + 1}`}
            onClick={() => {
              void engine.selectTake(t.id, i);
              onDone();
            }}
          >
            <span className="take-mark" aria-hidden="true">
              {i === t.takeIndex ? "●" : ""}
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
export function TakeMenu({ t, anchor, onClose }: { t: TrackView; anchor: HTMLElement; onClose: () => void }) {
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
      <TakeList t={t} onDone={onClose} />
    </div>,
    document.body,
  );
}
