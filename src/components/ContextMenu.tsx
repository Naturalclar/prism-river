import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { engine } from "../audio/instance";
import type { TrackView } from "../audio/engine";
import { TakeList } from "./TakeMenu";

/** `clipId` はクリップ（波形）の上で開いたとき（#255）。ヘッダの上なら無い。 */
export type MenuAt = { x: number; y: number; id: string; clipId?: string };

/**
 * クリップ / トラックヘッダの右クリックメニュー（#78）。段1は 複製 / 名前を変更（#253）/ 削除。
 * 上へ移動 / 下へ移動（#254）もここに置く。「削除」はトラックの削除。
 * 音声のトラックでは「再生ヘッドで分割」、クリップの上で開いたときは「クリップを消す」も
 * 出す（#255。「削除」と紛れないよう別の言葉にしてある）。
 * テイクが2つ以上あるトラックでは、その下にテイクの一覧も出す（#165）——
 * クリップが短くてテイク表示が隠れていても、ここから切り替えられる。
 * 表示だけの状態なので React のローカル state（App）に置き、Engine には
 * 持たせない——オーディオの状態を React に持たせないの逆で、UI だけの状態を
 * オーディオ側に持たせない。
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
  const clip = track?.clips.find((c) => c.id === at.clipId) ?? null;
  /* テイクの一覧の対象: 開いたクリップ。ヘッダで開いたなら、クリップが 1 つのときだけそれ。 */
  const takeClip = clip ?? (track?.clips.length === 1 ? track.clips[0] : null);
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
      data-testid="ctxmenu"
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
        disabled={!move.up}
        onClick={() => {
          engine.nudgeTrack(at.id, -1);
          onClose();
        }}
      >
        上へ移動
      </button>
      <button
        role="menuitem"
        disabled={!move.down}
        onClick={() => {
          engine.nudgeTrack(at.id, 1);
          onClose();
        }}
      >
        下へ移動
      </button>
      {track?.splittable && (
        <>
          <div className="ctx-sep" role="separator" />
          <button
            role="menuitem"
            data-testid="ctx-split"
            disabled={!track.clips.length}
            onClick={() => {
              engine.splitAtPlayhead(at.id, at.clipId ?? null);
              onClose();
            }}
          >
            再生ヘッドで分割
          </button>
          {clip && (
            <button
              role="menuitem"
              data-testid="ctx-remove-clip"
              onClick={() => {
                engine.removeClip(at.id, clip.id);
                onClose();
              }}
            >
              クリップを消す
            </button>
          )}
        </>
      )}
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
          <TakeList t={track} c={takeClip} onDone={onClose} />
        </>
      )}
    </div>
  );
}
