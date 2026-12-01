import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

/**
 * Deck のボタンをまとめるプルダウン（#160）。12〜13個のボタンが同じ見た目で並び、
 * 1280 幅でも2〜3段に折り返してタイムラインの高さを削っていたので、
 * 追加 / 書き出し / プロジェクト の3つにまとめて Deck を1段に収める。
 *
 * 作法は WAI-ARIA の menu button に寄せる: ボタンは aria-haspopup / aria-expanded を
 * 持ち、開くと最初の項目にフォーカスが入る。↑↓ / Home / End で移り、Enter / Space で
 * 実行、Escape で閉じてボタンへフォーカスを戻す。Tab で外へ出たら閉じる。
 * Space は App の ownsKeys() が [role=menu] の中をメニューに任せる（#168）ので、
 * 項目上の Space が再生／停止に化けない。
 * 開閉は表示だけの状態なので、右クリックメニュー（#78）と同じくローカル state に置く。
 */
export function DeckMenu({
  label,
  testId,
  children,
}: {
  /** ボタンの文言。書き出し中は「webm 書き出し中 …」のように差し替わる。 */
  label: ReactNode;
  testId: string;
  /** role=menuitem / menuitemcheckbox のボタンと role=separator を並べる。 */
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  /* 開いた直後に、先頭と末尾のどちらへフォーカスを入れるか（↑で開いたら末尾）。 */
  const [from, setFrom] = useState<"first" | "last">("first");
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();

  const items = () =>
    [...(box.current?.querySelectorAll<HTMLButtonElement>("[role^=menuitem]") ?? [])].filter(
      (b) => !b.disabled,
    );

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  /* ボタンの真下に出し、画面端では内側へ寄せる。.acts は右端にあるので右揃えが基本。 */
  useLayoutEffect(() => {
    if (!open) return;
    const el = box.current;
    const a = button.current?.getBoundingClientRect();
    if (!el || !a) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(4, Math.min(a.right - r.width, window.innerWidth - r.width - 4)),
      top: a.bottom + 4,
    });
    const list = items();
    /* 押せる項目が無い（トラック0本の書き出し等）ときはメニュー自体に置き、Escape を効かせる。 */
    const target = from === "first" ? list[0] : list[list.length - 1];
    (target ?? el).focus();
  }, [open]);

  /* 外側を押したら閉じる。ボタン自身は除く——そこは押すと閉じるトグルで、ここでも
     閉じると続く click がもう一度開いてしまう（TakeMenu と同じ理由）。 */
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    addEventListener("pointerdown", down, true);
    return () => removeEventListener("pointerdown", down, true);
  }, [open]);

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    }
    const list = items();
    if (list.length === 0) return;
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
    <div
      ref={wrap}
      className="deck-menu-wrap"
      /* Tab などでフォーカスが外へ出たら閉じる。 */
      onBlur={(e) => {
        if (open && !wrap.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={button}
        id={`${id}-btn`}
        className="ghost deck-menu-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? `${id}-menu` : undefined}
        data-testid={testId}
        onClick={() => {
          setFrom("first");
          setOpen((o) => !o);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setFrom(e.key === "ArrowDown" ? "first" : "last");
            setOpen(true);
          } else if (e.key === "Escape" && open) {
            e.preventDefault();
            close(true);
          }
        }}
      >
        {label}
        <span className="caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <div
          ref={box}
          id={`${id}-menu`}
          className="ctxmenu deck-menu"
          role="menu"
          aria-labelledby={`${id}-btn`}
          tabIndex={-1}
          /* 初回は仮の位置。layout effect が描画前に測って置き直す。 */
          style={pos ?? { left: 0, top: 0 }}
          onKeyDown={onMenuKey}
          /* 項目を実行したら閉じてボタンへ戻す。項目自身の onClick が先に走る。 */
          onClick={(e) => {
            const item = (e.target as HTMLElement).closest<HTMLButtonElement>("[role^=menuitem]");
            if (item && !item.disabled) close(true);
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
