import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { engine } from "../audio/instance";
import type { TrackView } from "../audio/engine";
import { menuStep } from "../lib/menunav";
import { TakeList } from "./TakeMenu";

export type MenuAt = { x: number; y: number; id: string };

/**
 * クリップ / トラックヘッダの右クリックメニュー（#78）。段1は 複製 / 名前を変更（#253）/ 削除。
 * 上へ移動 / 下へ移動（#254）もここに置く。
 * テイクが2つ以上あるトラックでは、その下にテイクの一覧も出す（#165）——
 * クリップが短くてテイク表示が隠れていても、ここから切り替えられる。
 * 表示だけの状態なので React のローカル state（App）に置き、Engine には
 * 持たせない——オーディオの状態を React に持たせないの逆で、UI だけの状態を
 * オーディオ側に持たせない。
 *
 * キーボードでは WAI-ARIA の menu の作法で動く（#284・Deck のメニュー #160 と揃える）:
 * 開いたら先頭の項目へフォーカスを移し、↑↓（端で折り返す）/ Home / End で移り、
 * Enter / Space で実行（ボタンの既定動作）、Escape と Tab で閉じる。閉じたときにフォーカスが
 * メニューの中にあれば、開いた元（Shift+F10 を押したトラック名など）へ戻す——戻さないと
 * メニューと一緒に消えて body に落ち、キーボードではどこにいるか分からなくなる。
 * 押せない項目（先頭の「上へ移動」など）は aria-disabled にして、矢印では止まる。
 * disabled にすると矢印で飛ばされ、その操作があること自体が読み上げで分からなくなる。
 */
export function ContextMenu({
  at,
  track,
  onRename,
  move,
  onClose,
}: {
  at: MenuAt;
  /** メニューを出したトラック。テイクの一覧に使う（消えていれば undefined）。 */
  track: TrackView | undefined;
  /** 「名前を変更」（#253）。ヘッダの名前をその場の入力欄にする。 */
  onRename: (id: string) => void;
  /** 上 / 下へ動かせるか（#254）。先頭の「上へ」・末尾の「下へ」は押せない。 */
  move: { up: boolean; down: boolean };
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: at.x, top: at.y });
  /* 開いた元。閉じたときにフォーカスを戻す先。 */
  const opener = useRef<Element | null>(null);

  const items = () => [...(box.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? [])];

  /* 開いたら（別のトラックで開き直したときも）先頭の項目へ。 */
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!el.contains(document.activeElement)) opener.current = document.activeElement;
    (items()[0] ?? el).focus();
  }, [at]);

  /* 閉じるときにフォーカスがメニューの中にあれば、開いた元へ戻す。Escape・Tab・項目の実行の
     どれで閉じても同じ。中にあったかは layout effect の後始末で見る（メニューが DOM から外れる
     前に走る）。戻すのは effect の後始末で、DOM の変更が全部済んでから——同じ描画で
     トラックの並べ替え（上へ / 下へ移動）が行を動かすと、先に戻したフォーカスが外れるため。
     その時点でフォーカスが別の所にある（改名の入力欄が取った等）か、開いた元が消えて
     いれば（削除）何もしない。 */
  const hadFocus = useRef(false);
  useLayoutEffect(() => {
    const el = box.current;
    return () => {
      hadFocus.current = !!el?.contains(document.activeElement);
    };
  }, []);
  useEffect(
    () => () => {
      const back = opener.current;
      const lost = document.activeElement === null || document.activeElement === document.body;
      if (hadFocus.current && lost && back instanceof HTMLElement && back.isConnected) back.focus();
    },
    [],
  );

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    /* Tab は閉じて開いた元へ戻す（メニューは DOM の末尾にあるので、Tab の既定の移り先は
       画面の流れと関係ない場所になる）。Escape は下の keydown（capture）が扱う。 */
    if (e.key === "Tab") {
      e.preventDefault();
      onClose();
      return;
    }
    const list = items();
    const next = menuStep(e.key, list.indexOf(document.activeElement as HTMLElement), list.length);
    if (next === null) return;
    e.preventDefault();
    list[next]?.focus();
  };

  /* 外側クリックと Escape で閉じる。capture で聴くので、閉じた上でクリック先の
     操作（選択など）はそのまま通る。 */
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      /* この Escape はメニューが使った、という印。フォーカスの残っている部品（トラック名の
         ボタンは Escape で選択を外す・#253）が同じキーでもう一つ動かないように。 */
      e.preventDefault();
      onClose();
    };
    addEventListener("pointerdown", down, true);
    addEventListener("keydown", key, true);
    return () => {
      removeEventListener("pointerdown", down, true);
      removeEventListener("keydown", key, true);
    };
  }, [onClose]);

  /* 画面端では内側へ寄せる。テイクの一覧で高さが変わるので、実寸を測って決める。 */
  const takes = track && track.takeCount > 1 ? track.takeCount : 0;
  useLayoutEffect(() => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    setPos({
      left: Math.max(0, Math.min(at.x, window.innerWidth - r.width)),
      top: Math.max(0, Math.min(at.y, window.innerHeight - r.height)),
    });
  }, [at.x, at.y, takes]);

  return (
    <div
      ref={box}
      className="ctxmenu"
      style={pos}
      role="menu"
      aria-label={track ? `${track.name} のメニュー` : undefined}
      data-testid="ctxmenu"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      /* 押せない項目（aria-disabled）は、クリックでも Enter / Space でも実行しない。
         項目の onClick より先に capture で止める。 */
      onClickCapture={(e) => {
        const hit = (e.target as Element).closest("[role^=menuitem]");
        if (hit?.getAttribute("aria-disabled") === "true") e.stopPropagation();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        role="menuitem"
        onClick={() => {
          engine.duplicate(at.id);
          onClose();
        }}
      >
        複製
      </button>
      <button
        role="menuitem"
        onClick={() => {
          /* 先に閉じる。入力欄は開いた時にフォーカスを取るので、メニューが残っていると
             その外側クリック扱いの後始末と前後する。 */
          onClose();
          onRename(at.id);
        }}
      >
        名前を変更
      </button>
      {/* 並べ替え（#254）。ドラッグのつかみ所は細いので、同じ操作をここにも置く。 */}
      <button
        role="menuitem"
        aria-disabled={!move.up}
        onClick={() => {
          engine.nudgeTrack(at.id, -1);
          onClose();
        }}
      >
        上へ移動
      </button>
      <button
        role="menuitem"
        aria-disabled={!move.down}
        onClick={() => {
          engine.nudgeTrack(at.id, 1);
          onClose();
        }}
      >
        下へ移動
      </button>
      <button
        role="menuitem"
        className="danger"
        onClick={() => {
          engine.remove(at.id);
          onClose();
        }}
      >
        削除
      </button>
      {track && takes > 0 && (
        <>
          <div className="ctx-sep" role="separator" />
          <TakeList t={track} onDone={onClose} />
        </>
      )}
    </div>
  );
}
