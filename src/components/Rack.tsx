import type { CSSProperties, RefObject } from "react";
import { engine } from "../audio/instance";
import type { Snapshot } from "../audio/engine";
import { StaleRetry, TrackHead } from "./TrackHead";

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
  renamingId,
  onRename,
}: {
  snap: Snapshot;
  open: boolean;
  onToggle: () => void;
  list: RefObject<HTMLDivElement | null>;
  /** 改名中のトラック（#253）。無ければ null。 */
  renamingId: string | null;
  onRename: (id: string, on: boolean) => void;
}) {
  return (
    <div className={`rack${open ? "" : " folded"}`} data-testid="rack">
      <div className="rack-top">
        <span className="rack-title">Tracks</span>
        {/* 名前は開閉どちらでも同じにし、状態は aria-expanded で伝える。見た目の向き（« / »）と
            title だけが状態で変わる。キーボードでは他のボタンと同じく Enter で開け閉めし、
            Space は常に再生／一時停止のまま（#151 / #168）。 */}
        <button
          type="button"
          className="tog rack-fold"
          aria-expanded={open}
          aria-controls="rack-list"
          aria-label="トラックのヘッダ列"
          title={open ? "ヘッダ列を畳む" : "ヘッダ列を開く"}
          data-testid="rack-fold"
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
                renaming={renamingId === t.id}
                onRename={(on) => onRename(t.id, on)}
                projectGen={snap.projectGen}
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
              const strip = (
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
              if (!t.stale) return strip;
              /* 作り直せていないトラック（#271）。畳んでいても印と作り直すボタンを出す（390px では
                 畳むのが既定で、書き出しを止めたときの文がこの ⚠ を指す）。帯はボタンなので中に
                 ボタンを入れられない。同じ 110px の枠に帯と重ねて置く。 */
              return (
                <div className="strip-stale" key={t.id}>
                  {strip}
                  <StaleRetry id={t.id} name={t.name} />
                </div>
              );
            })}
      </div>
    </div>
  );
}
