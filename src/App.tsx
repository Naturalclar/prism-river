import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from "react";
import { engine, tapper } from "./audio/instance";
import { Deck } from "./components/Deck";
import { Dock } from "./components/Dock";
import { Probe } from "./components/Probe";
import { ContextMenu, type MenuAt } from "./components/ContextMenu";
import { Reel } from "./components/Reel";
import { Rack } from "./components/Rack";
import {
  autoSaveOn,
  clearProject,
  loadProject,
  rackOpenSaved,
  saveProject,
  setAutoSaveOn,
  setRackOpenSaved,
} from "./lib/store";

/**
 * 自動保存の待ち時間（ms）。スライダーを動かしている最中は `touched()` が
 * 毎フレーム飛ぶので、止まってからまとめて1回書く。
 */
const AUTOSAVE_DELAY = 1200;

/* キー入力そのものが操作になる要素か（#151）。文字・数値を打つ input、
   textarea、select、contenteditable では Space / Delete / Backspace を
   その要素に任せる。range / button 等の「押す・つまむ」部品はここに含めず、
   グローバルのショートカットを優先する（ボタンは Enter で押せる）。
   checkbox / radio は Enter で切り替わらず Space が唯一のキーボード操作なので、
   横取りするとキーボードから触れなくなる。右クリックメニューの中も Space＝項目の
   実行なので、メニュー内のキーはメニューに任せる。 */
const KEY_PASSTHROUGH_INPUTS = new Set(["range", "button", "submit", "reset", "file", "color", "image"]);

/* ヘッダ列を畳む幅（#225）。ドックの 1 枚表示（styles.css の 680px）と同じ境目。 */
const NARROW = "(max-width:680px)";

/* 開閉を自分で選んだことが無ければ、開いた時点の幅で決める（#225）。狭い画面は畳む。
   開いた後の幅の変化には付いていかない——ウィンドウの幅を変えている最中に列が開いたり
   閉じたりすると、見ていた所が横に動く。一度押せば、その選択をこの端末で覚える。 */
function initialRackOpen(): boolean {
  return rackOpenSaved() ?? !matchMedia(NARROW).matches;
}

function ownsKeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.closest("[role=menu]")) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) return !KEY_PASSTHROUGH_INPUTS.has(target.type);
  return false;
}

/* その文字のキーか（#159）。文字で見るので QWERTZ 配列（Z と Y の位置が逆）でも Z で効く。
   ラテン文字が取れない配列（キリル文字など）や IME 中は、物理キーの位置で見る。 */
function isLetter(e: KeyboardEvent, letter: string): boolean {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase() === letter;
  return e.code === `Key${letter.toUpperCase()}`;
}

export default function App() {
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot);
  const [armed, setArmed] = useState(false);
  /* 端末内に保存済みプロジェクトがあるか。中身は使わず有無と日時だけ見る。 */
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [storeBusy, setStoreBusy] = useState(false);
  const restoring = useRef(false);
  /* ヘッダ列。縦スクロールを .reel と揃えるため Reel に渡す（#149）。 */
  const rackList = useRef<HTMLDivElement>(null);
  const [auto, setAuto] = useState(autoSaveOn);
  const autoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /* 自動保存の失敗を伝えるのは一度だけ。毎回出すとログが埋まる。 */
  const autoFailed = useRef(false);
  /* ヘッダ列の開閉（#225）。この端末の表示設定なので Engine ではなくここに持つ。 */
  const [rackOpen, setRackOpen] = useState(initialRackOpen);
  const toggleRack = () => {
    const next = !rackOpen;
    setRackOpenSaved(next);
    setRackOpen(next);
  };
  /* 右クリックメニュー（#78）。表示だけの状態なのでここに置く。 */
  const [menu, setMenu] = useState<MenuAt | null>(null);
  /* 改名中のトラック（#253）。ヘッダの名前（ダブルクリック / Enter）と右クリックメニューの
     両方から開くので、ここに持つ。表示だけの状態なので Engine には持たせない。 */
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const rename = (id: string, on: boolean) => {
    if (!on) {
      /* 別のトラックの改名がもう始まっていたら、そちらは閉じない。 */
      setRenamingId((cur) => (cur === id ? null : cur));
      return;
    }
    /* 入力欄はヘッダにあるので、列を畳んでいたら開く（クリップの右クリックから来たとき）。
       一時的に開くだけで、この端末の開閉の設定（#225）は書き換えない。 */
    setRackOpen(true);
    setRenamingId(id);
  };

  /* 改名中のトラックが入力欄ごと消えたら（API からの削除など。入力欄は閉じたことを
     伝えられない）、印も消す。トラックの id は .prism に載るので、残しておくと同じ
     プロジェクトを開き直したときに入力欄が勝手に開く。 */
  useEffect(() => {
    if (renamingId !== null && !snap.tracks.some((t) => t.id === renamingId)) setRenamingId(null);
  }, [snap.tracks, renamingId]);

  /* 起動時に保存データがあれば、そのまま復元して前回の続きから始める（#80）。
     「提案して待つ」をやめたのは、押しそびれたときに戻す手立てが無かったため
     （「前回を復元」はトラックが0本のときしか出ない）。 */
  useEffect(() => {
    if (engine.getSnapshot().tracks.length) return;
    void restoreInto("前回の続きから開きました", true);
    /* 初回マウントのみ。restoreInto は state setter と ref しか触らない。 */
    // oxlint-disable-next-line exhaustive-deps
  }, []);

  const save = async () => {
    const p = engine.exportProject();
    if (!p || storeBusy) return;
    setStoreBusy(true);
    try {
      const size = p.blobs.reduce((n, b) => n + b.size, 0);
      await saveProject(p.meta, p.blobs);
      setSavedAt(p.meta.savedAt);
      /* 結果は IndexedDB を待った後に出る＝裏の処理の通知。待つ間に消したトラックの
         取り消しを終えない（#192）。保存はトラックを変えないので、押したこと自体でも終えない。 */
      engine.notify(
        `プロジェクトを保存しました（トラック ${p.meta.tracks.length} 本 / 音声 ${(size / 1048576).toFixed(1)}MB / この端末のブラウザ内のみ）。`,
        "background",
      );
    } catch (err) {
      engine.notify(`保存に失敗しました: ${err instanceof Error ? err.message : String(err)}`, "background");
    } finally {
      setStoreBusy(false);
    }
  };

  /**
   * 保存データを読み戻す。起動時の自動復元（#80）と「前回を復元」の両方が通る。
   * `openedByItself` は起動時に自分から戻したときで、そうと分かる文言にする。
   */
  const restoreInto = async (lead: string, openedByItself: boolean) => {
    // StrictMode can replay the mount effect before the busy state has rendered.
    if (restoring.current || storeBusy) return;
    restoring.current = true;
    setStoreBusy(true);
    try {
      const p = await loadProject((meta) => {
        setSavedAt(meta.savedAt);
        engine.notify(openedByItself ? "前回のプロジェクトを読み込んでいます …" : "復元中 …");
      });
      if (!p) {
        setSavedAt(null);
        if (!openedByItself) engine.notify("保存データが見つかりませんでした。");
        return;
      }
      await engine.importProject(p.meta, p.blobs);
      cancelAutoSave();
      engine.notify(
        `${lead}（トラック ${p.meta.tracks.length} 本 / 保存日時 ${new Date(p.meta.savedAt).toLocaleString()}）。` +
          (openedByItself ? "まっさらから始めるなら「保存データを消す」。" : ""),
      );
    } catch (err) {
      /* 壊れた保存データで起動できなくなるのが最悪なので、空のまま立ち上げて
         理由だけ伝える。 */
      engine.notify(`復元に失敗しました: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      restoring.current = false;
      setStoreBusy(false);
    }
  };

  /**
   * 新規プロジェクト（#96）。今のトラックを全部消し、端末内の保存データも消す。
   * 自動保存（#80）は 0 本のときは書かないので、消すだけではリロードで前の
   * プロジェクトが戻ってくる——「新しく始める」意図なら保存データごと消す。
   */
  const newProject = async () => {
    if (storeBusy) return;
    const n = engine.exportProject()?.meta.tracks.length ?? 0;
    const parts = [
      n ? `今のトラック ${n} 本を消します` : "",
      savedAt !== null ? "端末内の保存データも消します" : "",
    ].filter(Boolean);
    if (parts.length && !window.confirm(`新規プロジェクトを始めると、${parts.join("。")}。続けますか？`)) {
      engine.notify("新規プロジェクトをやめました。今の内容はそのままです。");
      return;
    }
    setStoreBusy(true);
    try {
      cancelAutoSave();
      engine.newProject();
      await clearProject();
      setSavedAt(null);
      engine.notify(
        `新規プロジェクトを始めました${n ? `（トラック ${n} 本を消しました）` : ""}。音声を追加するか、「プロジェクトを読み込む」で .prism を開けます。`,
      );
    } catch (err) {
      engine.notify(`新規プロジェクトにできませんでした: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setStoreBusy(false);
    }
  };

  const discard = async () => {
    if (storeBusy) return;
    setStoreBusy(true);
    try {
      cancelAutoSave();
      await clearProject();
      setSavedAt(null);
      /* 保存と同じく IndexedDB を待った後の通知なので取り消しは保つ（#192）。 */
      engine.notify("保存データを削除しました。", "background");
    } catch (err) {
      engine.notify(`保存データの削除に失敗しました: ${err instanceof Error ? err.message : String(err)}`, "background");
    } finally {
      setStoreBusy(false);
    }
  };

  function cancelAutoSave() {
    if (autoTimer.current !== null) clearTimeout(autoTimer.current);
    autoTimer.current = null;
  }

  /* 自動保存（#80）。保存対象の編集を受けて、止まってから1回書く。 */
  useEffect(() => {
    if (!auto) return;

    const write = async () => {
      const p = engine.exportProject();
      /* トラックが0本のときは書かない。全部消したことを保存に反映すると、
         誤って消した作業が保存データごと消える。「前回を復元」で戻せる状態を
         残しておく方がよい（意図して消すなら「保存データを消す」がある）。 */
      if (!p) return;
      try {
        await saveProject(p.meta, p.blobs);
        setSavedAt(p.meta.savedAt);
        autoFailed.current = false;
      } catch (err) {
        /* 容量不足などで書けないことは黙って起きる。ここで伝えないと、
           「保存されているつもり」のまま作業を続けることになる。 */
        if (autoFailed.current) return;
        autoFailed.current = true;
        engine.notify(
          `自動保存できませんでした: ${err instanceof Error ? err.message : String(err)}。` +
            "「プロジェクトを保存（この端末）」で手動保存を試すか、不要なトラックを減らしてください。",
          /* 編集の後に裏で走る保存の失敗。削除の取り消しは終えない（#192）。 */
          "background",
        );
      }
    };

    return engine.onTouched(() => {
      if (autoTimer.current !== null) clearTimeout(autoTimer.current);
      autoTimer.current = setTimeout(() => void write(), AUTOSAVE_DELAY);
    });
  }, [auto]);

  /* 自動保存の ON / OFF。切ったら書きかけの予約も取り消す。 */
  const toggleAuto = () => {
    const next = !auto;
    if (!next) cancelAutoSave();
    setAutoSaveOn(next);
    setAuto(next);
    engine.notify(
      next
        ? "自動保存を ON にしました。編集するたび、この端末のブラウザ内に保存します。"
        : "自動保存を OFF にしました。以後は「プロジェクトを保存（この端末）」を押したときだけ保存します。",
    );
  };

  /* Space で再生／一時停止、Delete / Backspace で選択中トラックの削除、T でタップテンポ。
     文字を打つ欄（数値・テキスト入力、select 等）のキー入力だけは横取りしない。
     ボタンやスライダーはクリックするとフォーカスが残るので、以前のように
     input / button 全部を素通しにすると、ミュートを押した直後の Space が
     再生にならずミュートをもう一度押してしまっていた（#151）。
     ボタンのキーボード操作は Enter で残る。 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (ownsKeys(e.target)) return;
      if (e.code === "Delete" || e.code === "Backspace") {
        e.preventDefault();
        engine.removeSelected();
        return;
      }
      /* Ctrl+D / Cmd+D で選択中トラックの複製（#77）。preventDefault で
         ブラウザのブックマーク登録を抑止する。 */
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyD") {
        e.preventDefault();
        engine.duplicateSelected();
        return;
      }
      /* Ctrl+Z / Cmd+Z で直前の編集を元に戻し、Shift 付き（と Ctrl+Y）でやり直す（#251）。
         履歴に何も無ければブラウザに任せる。文字入力欄の Ctrl+Z は ownsKeys で上に
         素通しになり、ブラウザ標準の取り消しのまま。 */
      if ((e.ctrlKey || e.metaKey) && !e.altKey && isLetter(e, "z")) {
        if (e.shiftKey ? engine.redo() : engine.undo()) e.preventDefault();
        return;
      }
      if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && isLetter(e, "y")) {
        if (engine.redo()) e.preventDefault();
        return;
      }
      /* Alt+↑ / Alt+↓ で選択中トラックを 1 つ上 / 下へ（#254）。端ではそれ以上動かない。
         他の修飾キーつきは横取りしない。スライダーにフォーカスがあっても並べ替えを優先し
         （ownsKeys は range を素通しにしない）、Alt+矢印で値が動かないよう止める。
         Deck のメニューボタンは素の ↑↓ でだけ開く（DeckMenu.tsx）ので、そこにフォーカスが
         あっても Alt+矢印は並べ替え。開いたメニューの中では ownsKeys が上で止める。 */
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        if (engine.getSnapshot().tracks.some((t) => t.selected)) {
          e.preventDefault();
          engine.nudgeSelected(e.key === "ArrowUp" ? -1 : 1);
        }
        return;
      }
      /* , と . で選択中トラックのテイクを前後に送る（#165）。< > の位置で、
         JIS / US どちらの配列でも同じ場所にある。修飾キーつきは横取りしない。 */
      if ((e.key === "," || e.key === ".") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        engine.stepTakeOfSelected(e.key === "," ? -1 : 1);
        return;
      }
      /* K でメトロノームの ON / OFF（#213、Logic Pro と同じキー）。修飾キーつきは
         横取りしない（Ctrl+K / Cmd+K はブラウザのもの）。押しっぱなしでは切り替えない。 */
      if (isLetter(e, "k") && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        if (!e.repeat) engine.toggleMetronome();
        return;
      }
      /* T でタップテンポ（#217）。Space は再生のままにして、聴きながら叩けるようにする。
         押しっぱなしのリピートは叩いた回数に数えない。修飾キーつきは横取りしない
         （Ctrl+T などブラウザのもの）。 */
      if (isLetter(e, "t") && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        if (!e.repeat) tapper.tap(e.timeStamp);
        return;
      }
      if (e.code !== "Space") return;
      e.preventDefault();
      engine.toggle();
    };
    /* ボタンは Space の keyup で click が発火するブラウザがあるので、
       keyup 側も止めて二重に押されないようにする（#151）。 */
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space" && !ownsKeys(e.target)) e.preventDefault();
    };
    addEventListener("keydown", onKey);
    addEventListener("keyup", onKeyUp);
    return () => {
      removeEventListener("keydown", onKey);
      removeEventListener("keyup", onKeyUp);
    };
  }, []);

  /* 操作の切れ目を Engine に知らせる（#251）。スライダーは動かしている間ずっと値を
     書くので、押した・離したの間を履歴の 1 件にまとめる。部品より先に受け取るよう
     capture で聞く——離したときに確定する部品（テンポのドラッグなど）の 1 件が、
     その前の操作にまとまらないように。押しっぱなしのリピートは切れ目にしない
     （↑↓ を押し続けた分は 1 件）。 */
  useEffect(() => {
    const cut = () => engine.endGesture();
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.repeat) cut();
    };
    /* 押している間は Undo / Redo を受けない（`Engine.pointerHeld`）。 */
    const onPointerDown = () => {
      cut();
      engine.pointerHeld(true);
    };
    const onPointerUp = () => {
      /* 離してから切る（押している間の切れ目は Engine が受けない）。 */
      engine.pointerHeld(false);
      cut();
    };
    /* pointercancel では切らない: タッチでスライダーを引くと、ブラウザが自分の操作として
       引き取った時点で飛ぶことがあり、そこで切ると 1 回のドラッグが 2 件に割れる。
       押している扱いだけ解く。ウィンドウが裏へ回ったときも、離したのを見逃して
       Undo が効かないままにならないよう解く。 */
    const onLost = () => engine.pointerHeld(false);
    addEventListener("pointerdown", onPointerDown, true);
    addEventListener("pointerup", onPointerUp, true);
    addEventListener("pointercancel", onLost, true);
    addEventListener("blur", onLost);
    addEventListener("keydown", onKeyDown, true);
    addEventListener("keyup", cut, true);
    return () => {
      removeEventListener("pointerdown", onPointerDown, true);
      removeEventListener("pointerup", onPointerUp, true);
      removeEventListener("pointercancel", onLost, true);
      removeEventListener("blur", onLost);
      removeEventListener("keydown", onKeyDown, true);
      removeEventListener("keyup", cut, true);
    };
  }, []);

  /* テーマ切り替え時のルーラーの描き直しは Ruler 自身が matchMedia を購読して行う。 */

  /* ドラッグ＆ドロップ。dragenter/leave は子要素をまたぐたびに飛ぶので深さで数える。 */
  const depth = useDropDepth(setArmed);

  return (
    <>
      <Deck
        snap={snap}
        savedAt={savedAt}
        storeBusy={storeBusy}
        auto={auto}
        onSave={() => void save()}
        onRestore={() => void restoreInto("前回のプロジェクトを復元しました", false)}
        onNew={() => void newProject()}
        onDiscard={() => void discard()}
        onToggleAuto={toggleAuto}
      />

      <div
        className={`stage${armed ? " armed" : ""}${rackOpen ? "" : " rack-folded"}`}
        onContextMenu={(e) => {
          /* クリップ / ヘッダ（data-track-id 持ち）の上でだけ自前メニューを出す。
             委譲にしてあるのは、Reel → Clip とプロップを掘らないため。 */
          /* 文字を打つ欄（ヘッダの改名の入力欄・#253）の上では、ブラウザのメニュー
             （貼り付け / コピー）をそのまま出す。 */
          if (ownsKeys(e.target)) return;
          const hit = (e.target as Element).closest?.("[data-track-id]");
          if (!hit) return;
          e.preventDefault();
          const id = hit.getAttribute("data-track-id");
          if (!id) return;
          engine.select(id);
          setMenu({ x: e.clientX, y: e.clientY, id });
        }}
        onDragEnter={(e) => {
          e.preventDefault();
          if (++depth.current === 1) setArmed(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={() => {
          if (--depth.current <= 0) {
            depth.current = 0;
            setArmed(false);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          depth.current = 0;
          setArmed(false);
          if (e.dataTransfer.files.length) void engine.ingest(e.dataTransfer.files);
        }}
      >
        <Rack
          snap={snap}
          open={rackOpen}
          onToggle={toggleRack}
          list={rackList}
          renamingId={renamingId}
          onRename={rename}
        />

        <Reel snap={snap} rack={rackList} />

        <div className="catch">ドロップして読み込む</div>
      </div>

      {/* 編集パネルのドック（#152）。開閉は Engine のスナップショットが持つ。 */}
      <Dock snap={snap} />
      {menu && (
        <ContextMenu
          at={menu}
          track={snap.tracks.find((t) => t.id === menu.id)}
          onRename={(id) => rename(id, true)}
          move={{
            up: snap.tracks.findIndex((t) => t.id === menu.id) > 0,
            down: snap.tracks.findIndex((t) => t.id === menu.id) >= 0 && snap.tracks.at(-1)?.id !== menu.id,
          }}
          onClose={() => setMenu(null)}
        />
      )}
      <Probe snap={snap} />
    </>
  );
}

function useDropDepth(setArmed: Dispatch<SetStateAction<boolean>>) {
  const depth = useRef(0);
  useEffect(() => {
    /* ウィンドウの外へ抜けた場合は dragleave が届かないことがあるので保険。 */
    const reset = () => {
      depth.current = 0;
      setArmed(false);
    };
    addEventListener("dragend", reset);
    addEventListener("drop", reset);
    return () => {
      removeEventListener("dragend", reset);
      removeEventListener("drop", reset);
    };
  }, [setArmed]);
  return depth;
}
