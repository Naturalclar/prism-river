import { useEffect, useRef, useState } from "react";
import { engine } from "../audio/instance";

/**
 * トラックヘッダの名前（#236 / #253）。ふだんはトラックを選ぶボタンで、ダブルクリックか、
 * 選択中の Enter でその場の入力欄になる。選択中の Escape は選択を外す。作法はバス名（BusName.tsx・#209）と同じ:
 * Enter / フォーカスが外れたら確定、Escape で取り消し、空で確定したら元の名前のまま
 * （整えるのは Engine.renameTrack）。名前の正本は Engine で、ここが持つのは下書きだけ。
 *
 * 「どのトラックを改名中か」は App が持つ（`editing` / `onEdit`）——右クリックメニューの
 * 「名前を変更」からも同じ入力欄を開くため。
 *
 * 入力欄は文字を打つ input なので、App の ownsKeys が Space / Delete / T / K / , . /
 * Ctrl+D / Ctrl+Z を素通しにする。改名中の Space は空白、Delete は 1 文字消すだけで、
 * 再生やトラックの削除には化けない。
 */
export function TrackName({
  id,
  name,
  selected,
  editing,
  onEdit,
  projectGen,
}: {
  id: string;
  name: string;
  selected: boolean;
  editing: boolean;
  /** 改名を始める（true）/ 終える（false）。 */
  onEdit: (on: boolean) => void;
  projectGen: number;
}) {
  const button = useRef<HTMLButtonElement>(null);
  /* キーボードで閉じたときは、フォーカスをボタンへ戻す（入力欄が消えて body に落ちないように）。 */
  const refocus = useRef(false);

  useEffect(() => {
    if (editing || !refocus.current) return;
    refocus.current = false;
    button.current?.focus();
  }, [editing]);

  if (editing) {
    return (
      <TrackNameInput
        id={id}
        name={name}
        projectGen={projectGen}
        onDone={(focusBack) => {
          refocus.current = focusBack;
          onEdit(false);
        }}
      />
    );
  }
  return (
    /* 名前はボタンにし、キーボードでもトラックを選べるようにする（#236）。Tab で止まり、
       Enter で選ぶ。Space は #151 / #168 の決まりで再生のまま（App.tsx の ownsKeys は
       ボタンを Space の持ち主にしない）。畳んだ帯（Rack.tsx の .strip）と同じく
       名前を aria-label、選択を aria-pressed で伝える。見た目は枠のない名前のまま。 */
    <button
      ref={button}
      type="button"
      className="head-name"
      title={name}
      aria-label={name}
      aria-pressed={selected}
      aria-description="ダブルクリック、または選択中に Enter で名前を変更。Escape で選択を外す"
      onClick={(e) => {
        /* ダブルクリックの 2 回目では選択を切り替えない——選んでいないトラックなら、1 回目で
           選んだまま改名に入る。Enter の click は detail が 0。 */
        if (e.detail > 1) return;
        engine.select(selected ? null : id);
      }}
      onDoubleClick={() => {
        /* 改名するトラックは選んでおく。元から選んでいたトラックは 1 回目のクリックで選択が
         外れているので、ここで選び直す（ダブルクリックの間だけ選択の表示が消える。
         1 回目のクリックを遅らせずにこれを消す方法は無い）。 */
        engine.select(id);
        onEdit(true);
      }}
      onKeyDown={(e) => {
        /* 選択中の Escape は選択を外す（#253）。Enter を改名に使ったので、キーボードで外す
           手段をここに置く。開いているメニューが閉じるのに使った Escape（ContextMenu が
           preventDefault で印を付ける）では外さない。 */
        if (e.key === "Escape") {
          if (!selected || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
          e.preventDefault();
          /* 押しっぱなしのリピートでは外さない——改名を取り消した Escape を押したままにすると、
             戻ってきたボタンにリピートが届いて選択まで外れてしまう（Enter 側と同じ理由）。 */
          if (!e.repeat) engine.select(null);
          return;
        }
        if (e.key !== "Enter") return;
        /* 修飾キーつきの Enter は何もしない。素通しにすると Shift+Enter だけがボタンの既定の
           click になり、選択が切り替わる「偶然の抜け道」になっていた。 */
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) {
          e.preventDefault();
          return;
        }
        /* 選択中の Enter は改名（#253）。ボタンの既定動作（click ＝選択を外す）は止める。
           選んでいないトラックの Enter は今まで通り選択で、もう一度 Enter で改名に入る。
           押しっぱなしのリピートでは開かない——確定の Enter を押したままにすると、
           戻ってきたボタンの上でまた開いてしまう。 */
        if (!selected) return;
        e.preventDefault();
        if (!e.repeat) onEdit(true);
      }}
    >
      {name}
    </button>
  );
}

/**
 * 改名の入力欄。開いている間だけマウントするので、下書きと「開いたときのプロジェクト」は
 * マウント時の値で始まる。
 *
 * 開いている間にプロジェクトが置き換わったら（新規・読み込み・ドロップ・復元。
 * `projectGen` が変わる）、下書きは捨てる——同じ id のトラックが残っていても、
 * そのあとの blur で、読み込んだ名前を前のプロジェクトの下書きで上書きしないように。
 */
function TrackNameInput({
  id,
  name,
  projectGen,
  onDone,
}: {
  id: string;
  name: string;
  projectGen: number;
  onDone: (focusBack: boolean) => void;
}) {
  const [draft, setDraft] = useState(name);
  /* Enter / Escape で閉じたあと、続く blur で二度確定しないための印。 */
  const closed = useRef(false);
  /* 開いたときのプロジェクト。 */
  const openedIn = useRef(projectGen);

  const finish = (commit: boolean, focusBack: boolean) => {
    if (closed.current) return;
    closed.current = true;
    /* 置き換わった直後で、下の effect より先に blur が来た場合も捨てる。 */
    if (commit && openedIn.current === projectGen) engine.renameTrack(id, draft);
    onDone(focusBack);
  };

  useEffect(() => {
    if (openedIn.current === projectGen || closed.current) return;
    closed.current = true;
    onDone(false);
    /* onDone は描画のたびに作り直されるが、見たいのは projectGen の変化だけ。 */
    // oxlint-disable-next-line exhaustive-deps
  }, [projectGen]);

  return (
    <input
      className="head-name head-name-edit"
      /* 開いた直後に打てるよう、入力欄へフォーカスを移す。 */
      autoFocus
      value={draft}
      aria-label={`${name} の新しい名前（空で元の名前のまま）`}
      data-testid="trackname-input"
      onFocus={(e) => e.currentTarget.select()}
      /* 入力中は上限で切らない。40 文字より長い既存の名前（長いファイル名）を少し直す
         だけでも、1 文字打った時点で後ろが黙って消えてキャレットが末尾へ飛んでいた。
         切るのは確定のとき（Engine.renameTrack）で、切ったことはログに出す。 */
      onChange={(e) => setDraft(e.currentTarget.value)}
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
      /* ヘッダのダブルクリックが入力欄の中の単語選択に化けても、ボタン側へは戻らない。 */
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={() => finish(true, false)}
    />
  );
}
