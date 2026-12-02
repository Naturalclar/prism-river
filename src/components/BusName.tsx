import { useEffect, useRef, useState } from "react";
import { engine } from "../audio/instance";
import { limitBusName, type BusId } from "../audio/engine";

/**
 * Deck のバス名（#209）。押すとその場で入力欄になり、Enter / フォーカスが外れたら確定、
 * Escape で取り消す。空で確定すると既定名に戻る（整えるのは Engine.setBusName）。
 * 名前の正本は Engine で、ここが持つのは編集中の下書きだけ。
 *
 * 入力欄の Space / Delete / Ctrl+Z は App の ownsKeys が素通しにするので、再生や
 * トラック削除には化けない。ボタンの Space は他のボタンと同じく再生（#151）で、開くのは
 * Enter かクリック。Deck では長い名前を省略するが、開いた入力欄には全文が入る。
 *
 * 開いている間にプロジェクトが置き換わったら（新規・読み込み・ドロップ・復元。
 * `projectGen` が変わる）、下書きは捨てる——そのあとの blur で、読み込んだ名前を
 * 前のプロジェクトの下書きで上書きしないように。
 */
export function BusName({ bus, name, projectGen }: { bus: BusId; name: string; projectGen: number }) {
  /* null なら表示中。文字列なら編集中の下書き。 */
  const [draft, setDraft] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  /* Enter / Escape で閉じたあと、続く blur で二度確定しないための印。 */
  const closed = useRef(false);
  /* キーボードで閉じたときは、フォーカスをボタンへ戻す（入力欄が消えて body に落ちないように）。 */
  const refocus = useRef(false);
  /* 開いたときのプロジェクト。 */
  const openedIn = useRef(projectGen);

  useEffect(() => {
    if (draft === null || openedIn.current === projectGen) return;
    closed.current = true;
    setDraft(null);
  }, [projectGen, draft]);

  useEffect(() => {
    if (draft !== null || !refocus.current) return;
    refocus.current = false;
    button.current?.focus();
  }, [draft]);

  const finish = (commit: boolean, focusBack: boolean) => {
    if (closed.current || draft === null) return;
    closed.current = true;
    refocus.current = focusBack;
    /* 置き換わった直後で、上の effect より先に blur が来た場合も捨てる。 */
    if (commit && openedIn.current === projectGen) engine.setBusName(bus, draft);
    setDraft(null);
  };

  if (draft !== null) {
    /* 入力欄は打てる幅が要るので、名前の場所から自分のフェーダーの上へ重ねて広げる。
       流れの中には見えない名前を残して幅を保つ——編集中に Deck の並びが動いたり
       2段に折り返したりしない（#195）。 */
    return (
      <>
        <span className="busname" aria-hidden="true" style={{ visibility: "hidden" }}>
          {name}
        </span>
        <input
        className="busname busname-edit"
        /* 押した直後に打てるよう、開いた入力欄へフォーカスを移す。 */
        autoFocus
        value={draft}
        aria-label={`${name} の新しい名前（空で既定の名前に戻す）`}
        data-testid={`busname-input-${bus}`}
        onFocus={(e) => e.currentTarget.select()}
        /* 上限は書記素で数える（store の limitBusName。保存の読み込みと同じ規則）。
           maxLength は UTF-16 の単位なので使わない。変換中は切らない（IME の下書きを壊さない）。 */
        onChange={(e) => {
          const v = e.currentTarget.value;
          setDraft((e.nativeEvent as InputEvent).isComposing ? v : limitBusName(v));
        }}
        onCompositionEnd={(e) => setDraft(limitBusName(e.currentTarget.value))}
        onKeyDown={(e) => {
          /* 日本語入力の変換確定の Enter では確定しない。 */
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter") {
            e.preventDefault();
            finish(true, true);
          } else if (e.key === "Escape") {
            e.preventDefault();
            finish(false, true);
          }
        }}
        onBlur={() => finish(true, false)}
        />
      </>
    );
  }
  return (
    <button
      ref={button}
      type="button"
      className="busname"
      title={`${name}（押して名前を変える）`}
      aria-label={`${name} の名前を変える`}
      data-testid={`busname-${bus}`}
      onClick={() => {
        closed.current = false;
        openedIn.current = projectGen;
        setDraft(name);
      }}
    >
      {name}
    </button>
  );
}
