import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { engine } from "../audio/instance";
import type { Snapshot } from "../audio/engine";
import { Clip } from "./Clip";
import { Needle } from "./Needle";
import { RecClip } from "./RecClip";
import { Ruler } from "./Ruler";

export function Reel({ snap, rack }: { snap: Snapshot; rack: RefObject<HTMLDivElement | null> }) {
  const reel = useRef<HTMLDivElement>(null);
  const [viewW, setViewW] = useState(800);

  /* 左のヘッダ列（.rack-list）の縦位置をレーンに揃える（#149）。ヘッダ列は
     overflow:hidden で自分ではスクロールしないので、放っておくとレーンだけが
     縦に動き、見ている波形と別のトラックの S / M / 音量を押せてしまう。
     スクロール量の持ち主は .reel に一本化し、ヘッダ列はそれを写すだけにする。
     毎スクロールの再レンダーを避けるため、scrollTop は DOM に直書きする。 */
  useEffect(() => {
    const el = reel.current;
    const list = rack.current;
    if (!el || !list) return;
    /* ヘッダ列の上のホイールは .reel に流す。overflow:hidden の要素は
       ホイールでは動かないので、流さないと左列の上では何も起きない。 */
    const onWheel = (e: WheelEvent) => {
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      el.scrollBy({ left: e.deltaX * unit, top: e.deltaY * unit });
    };
    /* Tab でヘッダ内の入力にフォーカスが移ると、ブラウザが .rack-list 自体を
       スクロールさせることがある。そのときは逆向きに .reel を合わせる
       （値が揃えば scroll は止まるので往復は収束する）。 */
    const onListScroll = () => {
      if (el.scrollTop !== list.scrollTop) el.scrollTop = list.scrollTop;
    };
    list.addEventListener("wheel", onWheel, { passive: true });
    list.addEventListener("scroll", onListScroll);
    list.scrollTop = el.scrollTop;
    return () => {
      list.removeEventListener("wheel", onWheel);
      list.removeEventListener("scroll", onListScroll);
    };
  }, [rack]);

  useLayoutEffect(() => {
    const el = reel.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth));
    ro.observe(el);
    setViewW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  /* ズームを変えたら、変更前に見ていた位置が画面中央に来るように追従する。 */
  const zoomAnchor = useRef(snap.pxPerSec);
  useEffect(() => {
    if (zoomAnchor.current === snap.pxPerSec) return;
    zoomAnchor.current = snap.pxPerSec;
    const el = reel.current;
    if (!el) return;
    el.scrollLeft = Math.max(0, engine.now() * snap.pxPerSec - el.clientWidth / 2);
  }, [snap.pxPerSec]);

  const width = Math.max(viewW, Math.ceil(snap.duration * snap.pxPerSec) + 240);
  /* 録音先が録音中に消されたら、仮クリップは末尾の仮レーンへ戻す。 */
  const recLane = snap.tracks.some((t) => t.id === snap.recTrackId) ? snap.recTrackId : null;

  return (
    <div
      className="reel"
      ref={reel}
      data-testid="reel"
      onScroll={() => {
        const list = rack.current;
        if (list && list.scrollTop !== reel.current?.scrollTop) list.scrollTop = reel.current?.scrollTop ?? 0;
        engine.emitFrame();
      }}
      onPointerDown={(e) => {
        /* クリップとルーラー以外＝空き地のクリックで選択を解除する。 */
        const el = e.target as Element;
        if (!el.closest(".clip") && !el.closest(".ruler")) engine.select(null);
      }}
    >
      <Ruler width={width} pxPerSec={snap.pxPerSec} loop={snap.loop} />

      <div className="lanes" style={{ width }}>
        {/* ループ区間をレーンにも薄く重ねる（#88）。ルーラーの帯だけだと、
            クリップを見ているときに「どこを繰り返しているか」が視界から外れる。 */}
        {snap.loop && (
          <div
            className="loop-zone"
            data-testid="loop-zone"
            style={{
              left: snap.loop.start * snap.pxPerSec,
              width: (snap.loop.end - snap.loop.start) * snap.pxPerSec,
            }}
          />
        )}
        {snap.tracks.map((t) => (
          <div
            className={`lane${recLane === t.id ? " retaking" : ""}`}
            key={t.id}
            data-testid="lane"
          >
            <Clip t={t} pxPerSec={snap.pxPerSec} />
            {/* 録り直し（#164）は、録音先のレーンに重ねて出す。新しいレーンが
                増えて見えると、別のトラックに録っているように読めてしまう。 */}
            {recLane === t.id && <RecClip key={snap.recTakeId} pxPerSec={snap.pxPerSec} />}
          </div>
        ))}
        {/* 録音中の仮レーン（#63）。トラックになったら消えて、本物のレーンに変わる。 */}
        {snap.recTakeId !== null && recLane === null && (
          <div className="lane" data-testid="rec-lane">
            <RecClip key={snap.recTakeId} pxPerSec={snap.pxPerSec} />
          </div>
        )}
      </div>

      <Needle reel={reel} pxPerSec={snap.pxPerSec} visible={snap.tracks.length > 0} />

      {/* 1本も無いところから録り始めたときは、案内より仮クリップを見せる（#63）。 */}
      {snap.tracks.length === 0 && snap.recTakeId === null && (
        <div className="blank">
          <strong>音声ファイルをここへドロップ</strong>
          <span>
            mp3 / wav / m4a / ogg / flac — 1ファイル＝1トラック
            <br />
            ファイルはこの端末から出ません（サーバー送信なし）
          </span>
        </div>
      )}
    </div>
  );
}
