import type { CSSProperties, RefObject } from "react";
import { engine } from "../audio/instance";
import type { Snapshot } from "../audio/engine";
import { TrackHead } from "./TrackHead";

/**
 * 左のヘッダ列（「Tracks」）。畳むと細い帯になり、そのぶんタイムラインが広がる（#225）。
 * 390px のスマホでは 214px の列が画面の 55% を取り、波形を見る幅が 176px しか残らなかった。
 *
 * 開いていても畳んでいても、行を並べる `.rack-list` は同じ要素のまま中身だけ差し替える。
 * Reel がこの要素に scrollTop を書き（#149 / #170）、末尾余白を実寸で合わせ（#207）、
 * ResizeObserver で見ているので、要素ごと作り直すと同期が外れる。
 */
export function Rack({
  snap,
  open,
  onToggle,
  list,
}: {
  snap: Snapshot;
  open: boolean;
  onToggle: () => void;
  list: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div className={`rack${open ? "" : " folded"}`} data-testid="rack">
      <div className="rack-top">
        <span className="rack-title">Tracks</span>
        {/* 名前は開閉どちらでも同じにし、状態は aria-expanded で伝える。見た目の向き（« / »）と
            title だけが状態で変わる。Space でも開け閉めできるよう data-space-activates を付ける
            （App.tsx の Space＝再生より優先する）。ただしマウス・タッチで押してフォーカスが
            残っただけのときは Space を再生のままにしたい（#151）ので、ポインタで押したことを
            data-pointer に残し、フォーカスが外れたら消す。:focus-visible では見分けられない
            ——キーを押した瞬間にブラウザが :focus-visible を付けるため。 */}
        <button
          type="button"
          className="tog rack-fold"
          aria-expanded={open}
          aria-controls="rack-list"
          aria-label="トラックのヘッダ列"
          title={open ? "ヘッダ列を畳む" : "ヘッダ列を開く"}
          data-testid="rack-fold"
          data-space-activates=""
          onPointerDown={(e) => {
            e.currentTarget.dataset.pointer = "";
          }}
          onBlur={(e) => {
            delete e.currentTarget.dataset.pointer;
          }}
          onClick={onToggle}
        >
          <span aria-hidden="true">{open ? "«" : "»"}</span>
        </button>
      </div>
      <div className="rack-list" id="rack-list" ref={list}>
        {open
          ? snap.tracks.map((t) => (
              <TrackHead
                t={t}
                fxOpen={snap.fxId === t.id}
                drumsOpen={snap.drumsId === t.id}
                rollOpen={snap.rollId === t.id}
                stretchOpen={snap.stretchId === t.id}
                busNames={snap.busNames}
                key={t.id}
              />
            ))
          : snap.tracks.map((t) => {
              /* ドックのパネル（#206）はトラックごとの操作なので、畳んでいても
                 どのトラックのパネルを開いているかは帯で分かるようにする。 */
              const panels = [
                snap.fxId === t.id && "FX",
                snap.drumsId === t.id && "ドラム",
                snap.rollId === t.id && "ロール",
                snap.stretchId === t.id && "移調・テンポ",
              ].filter(Boolean);
              const note = panels.length ? `${panels.join("・")} のパネルを開いています` : undefined;
              return (
                /* data-track-id は右クリックメニュー（App.tsx の closest）がトラックを引くのに使う。 */
                <button
                  type="button"
                  key={t.id}
                  className={`strip${t.selected ? " selected" : ""}${panels.length ? " paneled" : ""}`}
                  style={{ "--tc": t.color } as CSSProperties}
                  data-testid="track-strip"
                  data-track-id={t.id}
                  title={note ? `${t.name}（${note}）` : t.name}
                  aria-label={t.name}
                  aria-pressed={t.selected}
                  aria-description={note}
                  /* ヘッダの名前を押したときと同じく、選んでいるトラックなら選択を外す。 */
                  onClick={() => engine.select(t.selected ? null : t.id)}
                />
              );
            })}
      </div>
    </div>
  );
}
