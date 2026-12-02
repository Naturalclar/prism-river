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
import { deliverBlob } from "./audio/bounce";
import { missingAudio, packRawSave, UNREADABLE_FILE_NAME } from "./lib/projectfile";
import {
  autoSaveOn,
  clearProject,
  loadProject,
  loadRawSave,
  rackOpenSaved,
  saveProject,
  setAutoSaveOn,
  setRackOpenSaved,
  StoreUnavailableError,
  UnreadableSaveError,
  type SaveBlock,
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

/* テンポのレーンの点（#216）が自分で扱うキー。点にフォーカスがあるときは全体のキー操作に
   使わない（Delete で選択中のトラックを消さない）。Space などほかのキーは今までどおり
   全体のもの（点はボタンなので、Space は再生のまま）。修飾キー付きの矢印（Alt+↑↓ のトラックの
   並べ替え・#254 など）も全体のまま。 */
const TEMPO_POINT_KEYS = new Set(["Delete", "Backspace", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

function ownsKeys(target: EventTarget | null, key?: string, modified = false): boolean {
  if (!(target instanceof HTMLElement)) return false;
  /* 修飾キー付きで全体に回すのは矢印だけ（Alt+↑↓ の並べ替え）。Delete / Backspace は修飾キーが
     付いていても点のもの——⌘+Backspace などで選択中のトラックを消さない。 */
  if (
    key !== undefined &&
    TEMPO_POINT_KEYS.has(key) &&
    !(modified && key.startsWith("Arrow")) &&
    target.closest("[data-tempo-point]")
  )
    return true;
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
  /* 端末内の保存を確かめられなかった（#273）。null なら読めた / 保存が無い。
     これがあるうちは自動保存を書かない——空のプロジェクトで起動した後の最初の編集が、
     読めなかった保存を音声ごと置き換えてしまうため。利用者が「書き出す」「捨てる」
     （または確認つきの手動保存・新規プロジェクト）を選ぶまで続く。リロードしても
     保存は残っているので、また同じ状態で起動する。 */
  const [unreadable, setUnreadable] = useState<SaveBlock | null>(null);
  /* 予約済みの自動保存のタイマーと beforeunload からも見るので ref にも持つ。 */
  const unreadableRef = useRef<SaveBlock | null>(null);
  /* 止めている間に、保存されない編集をしたか（#273）。ページを離れる前に止めるのに使う。 */
  const unsavedEdits = useRef(false);
  const markUnreadable = (block: SaveBlock | null) => {
    unreadableRef.current = block;
    unsavedEdits.current = false;
    setUnreadable(block);
  };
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
    /* 手動保存は利用者が選んだ置き換えなので書いてよいが、読めなかった保存（#273）が
       消えることは先に確かめる。 */
    if (
      unreadable !== null &&
      !window.confirm(
        unreadable.kind === "content"
          ? `端末内の読めなかった保存を、今のトラック ${p.meta.tracks.length} 本で上書きします。` +
              "書き出していなければ、読めなかった保存は取り戻せません。続けますか？"
          : `端末内の保存を確かめられていません。保存すると、前の保存があれば今のトラック ${p.meta.tracks.length} 本で置き換わります。` +
              "続けますか？",
      )
    ) {
      engine.notify("保存をやめました。読めなかった保存はそのままで、自動保存も止めたままです。");
      return;
    }
    setStoreBusy(true);
    try {
      const size = p.blobs.reduce((n, b) => n + b.size, 0);
      await saveProject(p.meta, p.blobs);
      setSavedAt(p.meta.savedAt);
      /* 上書きしたので、読めなかった保存はもう無い。自動保存も戻す（#273）。 */
      markUnreadable(null);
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
        markUnreadable(null);
        if (!openedByItself) engine.notify("保存データが見つかりませんでした。");
        return;
      }
      try {
        await engine.importProject(p.meta, p.blobs);
      } catch (err) {
        /* メタも音声も揃っているのにデコードできない（#189）。中身が読めない保存として扱う。 */
        throw new UnreadableSaveError(err instanceof Error ? err.message : String(err), p.meta.savedAt);
      }
      cancelAutoSave();
      markUnreadable(null);
      engine.notify(
        `${lead}（トラック ${p.meta.tracks.length} 本 / 保存日時 ${new Date(p.meta.savedAt).toLocaleString()}）。` +
          (openedByItself ? "まっさらから始めるなら「保存データを消す」。" : ""),
      );
    } catch (err) {
      /* 壊れた保存データで起動できなくなるのが最悪なので、空のまま立ち上げて
         理由だけ伝える。メタが読めない・音声が欠けている（UnreadableSaveError）だけでなく、
         音声のデコードに失敗した（#189）・IndexedDB を読めなかった場合も、保存が無いとは
         言い切れないので同じく自動保存を止める（#273）。 */
      const reason = err instanceof Error ? err.message : String(err);
      cancelAutoSave();
      if (err instanceof StoreUnavailableError) {
        /* 保存があるかも分からず、書き出しも捨てるもできない。事実だけを伝える。 */
        markUnreadable({ kind: "nostore", reason });
        engine.notify(
          `この環境では端末内に保存できません（${reason}）。自動保存を止めています。` +
            "作業を残すには「ファイルに書き出す（.prism）」を使ってください。",
        );
      } else if (err instanceof UnreadableSaveError) {
        const { decodedAt } = err;
        markUnreadable({ kind: "content", reason, ...(decodedAt !== undefined ? { decodedAt } : {}) });
        engine.notify(
          `復元に失敗しました: ${reason}。` +
            "読めなかった保存を上書きしないよう、自動保存を止めています。" +
            "「プロジェクト」メニューから、.prism に書き出すか、捨てて新しく始めるかを選べます。",
        );
      } else {
        markUnreadable({ kind: "access", reason });
        engine.notify(
          `復元に失敗しました: ${reason}。` +
            "端末内の保存を上書きしないよう、自動保存を止めています。" +
            "一時的な失敗なら、ページを再読み込みすると直ることがあります。",
        );
      }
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
      /* 読めなかった保存（#273）は、取り戻せないことまで言う。 */
      unreadable !== null && unreadable.kind !== "nostore"
        ? "端末内の読めなかった保存も消します（書き出していなければ取り戻せません）"
        : savedAt !== null
          ? "端末内の保存データも消します"
          : "",
    ].filter(Boolean);
    if (parts.length && !window.confirm(`新規プロジェクトを始めると、${parts.join("。")}。続けますか？`)) {
      engine.notify("新規プロジェクトをやめました。今の内容はそのままです。");
      return;
    }
    setStoreBusy(true);
    try {
      cancelAutoSave();
      /* 保存を先に消す。消せなかったときにトラックだけ消えて保存が残る、を避ける。 */
      await clearProject();
      engine.newProject();
      setSavedAt(null);
      markUnreadable(null);
      engine.notify(
        `新規プロジェクトを始めました${n ? `（トラック ${n} 本を消しました）` : ""}。音声を追加するか、「プロジェクトを読み込む」で .prism を開けます。`,
      );
    } catch (err) {
      engine.notify(`新規プロジェクトにできませんでした: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setStoreBusy(false);
    }
  };

  /**
   * 読めなかった保存（#273）を、IndexedDB の中身のまま `.prism` に書き出す。
   * 保存は消さないし、自動保存も止めたまま（書き出せたかを利用者が確かめてから
   * 捨てられるように）。
   */
  const exportUnreadable = async () => {
    if (storeBusy) return;
    setStoreBusy(true);
    try {
      const raw = await loadRawSave();
      if (!raw) {
        engine.notify("端末内の保存が見つかりませんでした（別のタブで消された可能性があります）。", "background");
        return;
      }
      const blob = await packRawSave(raw.json, raw.audio);
      const ok = await deliverBlob(blob, UNREADABLE_FILE_NAME);
      const size = (blob.size / 1048576).toFixed(1);
      /* 欠けているものは書き出せない。手で取り出すときに迷わないよう、数と番号を添える。 */
      const missing = missingAudio(raw.json, raw.audio.map((a) => a.key));
      const gaps = [
        missing.length ? `設定が求める音声のうち ${missing.length} 個（${missing.map((i) => `audio/${i}`).join("、")}）は保存に無く、入っていません` : "",
        raw.skipped ? `音声として読めない値 ${raw.skipped} 個は入れていません` : "",
      ].filter(Boolean);
      engine.notify(
        (ok
          ? `読めなかった保存を書き出しました: ${UNREADABLE_FILE_NAME}（音声 ${raw.audio.length} 個 / ${size}MB / 中身は保存されていたまま）。` +
            "端末内の保存は残してあります。"
          : `読めなかった保存はまとめました（${size}MB）。ただしこのビューではファイル保存が使えません。`) +
          (gaps.length ? `${gaps.join("。")}。` : ""),
        "background",
      );
    } catch (err) {
      engine.notify(
        `読めなかった保存を書き出せませんでした: ${err instanceof Error ? err.message : String(err)}`,
        "background",
      );
    } finally {
      setStoreBusy(false);
    }
  };

  /**
   * 読めなかった保存（#273）を捨てて、まっさらから始める。
   *
   * 消す前に保存を読み直す。一時的な失敗のあとや、別のタブが読める保存を書いたあとは、
   * 今は読めることがある——そのときは捨てずに、その保存を開く道へ切り替える。
   * 読み直しても中身が読めない（同じ保存のまま）と分かったときだけ、確認して消す。
   */
  const discardUnreadable = async () => {
    if (storeBusy || unreadable === null) return;
    const n = engine.exportProject()?.meta.tracks.length ?? 0;
    setStoreBusy(true);
    let now: Awaited<ReturnType<typeof loadProject>>;
    try {
      now = await loadProject();
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      if (!(err instanceof UnreadableSaveError)) {
        setStoreBusy(false);
        engine.notify(
          `端末内の保存を読み直せなかったので、捨てるのはやめました（${reason}）。` +
            "一時的な失敗なら、ページを再読み込みすると直ることがあります。",
        );
        return;
      }
      /* 中身が読めないことを確かめた。下で確認して消す。 */
      setStoreBusy(false);
      await confirmAndDiscard(n);
      return;
    }
    setStoreBusy(false);
    if (!now) {
      /* 別のタブで消されたなど、もう保存が無い。消すものが無いので、今のトラックは残して自動保存を戻す。 */
      setSavedAt(null);
      markUnreadable(null);
      engine.notify("端末内の保存はもうありませんでした。今のトラックはそのままで、自動保存を戻しました。");
      return;
    }
    if (unreadable.decodedAt !== undefined && now.meta.savedAt === unreadable.decodedAt) {
      /* メタも音声も揃っているが、デコードできなかったのと同じ保存（#189）。 */
      await confirmAndDiscard(n);
      return;
    }
    /* 今は読める。捨てずに、それを開く。 */
    const when = new Date(now.meta.savedAt).toLocaleString();
    if (
      n &&
      !window.confirm(
        `端末内の保存は今は読めます（トラック ${now.meta.tracks.length} 本 / 保存日時 ${when}）。捨てずに、これを開きます。` +
          `今のトラック ${n} 本は置き換わります。続けますか？`,
      )
    ) {
      engine.notify("端末内の保存は今は読めますが、開くのをやめました。保存は捨てていません。自動保存は止めたままです。");
      return;
    }
    await restoreInto("端末内の保存が今は読めたので、捨てずに開きました", false);
  };

  /** 中身が読めないと確かめた保存を、確認してから消す（#273）。保存を消してからトラックを消す。 */
  const confirmAndDiscard = async (n: number) => {
    if (
      !window.confirm(
        "端末内の読めなかった保存を捨てて、新しく始めます。書き出していなければ取り戻せません。" +
          (n ? `今のトラック ${n} 本も消えます。` : "") +
          "続けますか？",
      )
    ) {
      engine.notify("読めなかった保存を捨てるのをやめました。自動保存は止めたままです。");
      return;
    }
    setStoreBusy(true);
    try {
      cancelAutoSave();
      /* 先に保存を消す。消せなかったら、トラックも「止めている」状態もそのまま残す。 */
      await clearProject();
      engine.newProject();
      setSavedAt(null);
      markUnreadable(null);
      engine.notify(
        `読めなかった保存を捨てました${n ? `（トラック ${n} 本も消しました）` : ""}。自動保存は元の設定に戻ります。`,
      );
    } catch (err) {
      engine.notify(`読めなかった保存を捨てられませんでした: ${err instanceof Error ? err.message : String(err)}`);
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
      markUnreadable(null);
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
    /* 読めなかった保存があるうち（#273）は予約もしない（伝えるのと離脱の止めは下の effect）。 */
    if (unreadable !== null) return;

    const write = async () => {
      /* 起動時の復元が終わる前と、読めなかった保存があるとき（#273）は書かない。
         タイマーは状態が変わる前に予約されていることがあるので、書く直前にも見る。 */
      if (restoring.current || unreadableRef.current !== null) return;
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
  }, [auto, unreadable]);

  /* 自動保存を止めている間（#273）の編集は、端末に残らない。最初の編集で一度だけ伝え、
     それ以後はページを離れる前に止める（ログは次の文で上書きされるので、それだけでは
     タブを閉じたときに録ったテイクが黙って消える）。自動保存の ON / OFF には関係なく掛ける。 */
  useEffect(() => {
    if (unreadable === null) return;
    const off = engine.onTouched(() => {
      /* 「前回を復元」で読み直している最中の変更は、利用者の編集ではない。トラックが
         0 本になった変更（新規プロジェクト・捨てる・全部消す）は、残すものが無い。 */
      if (restoring.current || engine.getSnapshot().tracks.length === 0) return;
      if (unsavedEdits.current) return;
      unsavedEdits.current = true;
      engine.notify(
        (unreadable.kind === "nostore"
          ? "この環境では端末内に保存できないため、今の編集は保存されません。"
          : "端末内の保存を守るため、自動保存は止めたままです。今の編集は保存されません。") +
          "残すには「ファイルに書き出す（.prism）」" +
          (unreadable.kind === "nostore" ? "を使ってください。" : "か、確認つきの「プロジェクトを保存（この端末）」を使ってください。"),
        "background",
      );
    });
    const onLeave = (e: BeforeUnloadEvent) => {
      if (!unsavedEdits.current || engine.getSnapshot().tracks.length === 0) return;
      e.preventDefault();
      /* 古いブラウザは returnValue が要る。 */
      e.returnValue = "";
    };
    addEventListener("beforeunload", onLeave);
    return () => {
      off();
      removeEventListener("beforeunload", onLeave);
    };
  }, [unreadable]);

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
      if (ownsKeys(e.target, e.key, e.altKey || e.ctrlKey || e.metaKey)) return;
      /* 選択中のクリップ（#255）、クリップを選んでいなければ選択中のトラックを消す。 */
      if (e.code === "Delete" || e.code === "Backspace") {
        e.preventDefault();
        engine.removeSelected();
        return;
      }
      /* 再生ヘッドでクリップを分割（#255）。Logic と同じ Ctrl+T / ⌘T と、修飾キーなしの S。
         Ctrl+T / ⌘T はブラウザの「新しいタブ」なので、多くのブラウザではページに届かない
         （届く環境＝ホーム画面に置いたアプリなどでだけ効く）。どこでも効くのは S。 */
      if (
        (isLetter(e, "t") && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) ||
        (isLetter(e, "s") && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey)
      ) {
        e.preventDefault();
        if (!e.repeat) engine.splitAtPlayhead();
        return;
      }
      /* Escape はクリップの選択だけを外す（#255。トラックの選択は残る）。クリップを選んで
         いなければ横取りしない（トラック名のボタンの Escape・#253 に任せる）。 */
      if (e.key === "Escape" && !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        if (engine.deselectClip()) e.preventDefault();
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
      /* , と . で選択中のクリップ（#255。クリップが 1 つのトラックならトラックの選択でも）の
         テイクを前後に送る（#165）。< > の位置で、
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
        unreadable={unreadable}
        onSave={() => void save()}
        onRestore={() => void restoreInto("前回のプロジェクトを復元しました", false)}
        onNew={() => void newProject()}
        onDiscard={() => void discard()}
        onToggleAuto={toggleAuto}
        onExportUnreadable={() => void exportUnreadable()}
        onDiscardUnreadable={() => void discardUnreadable()}
      />

      <div
        className={`stage${armed ? " armed" : ""}${rackOpen ? "" : " rack-folded"}${snap.tempoLane ? " tempo-open" : ""}`}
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
          /* クリップ（とそのテイクの表示）の上ならクリップを選ぶ（#255）。ヘッダならトラック。 */
          const clipId = hit.getAttribute("data-clip-id");
          if (clipId) engine.selectClip(id, clipId);
          else engine.select(id);
          setMenu({ x: e.clientX, y: e.clientY, id, ...(clipId ? { clipId } : {}) });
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
