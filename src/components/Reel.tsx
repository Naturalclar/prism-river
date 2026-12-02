import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { engine } from "../audio/instance";
import type { Snapshot } from "../audio/engine";
import { catchLeft, inCatchView } from "../lib/follow";
import { Clip } from "./Clip";
import { Needle } from "./Needle";
import { RecMeter } from "./LevelMeter";
import { RecClip } from "./RecClip";
import { Ruler } from "./Ruler";
import { TempoLane } from "./TempoLane";

/** 止まったときにこれ以上動いていたら「位置が飛んだ」（■・再生の終わり）と読む。一時停止の1フレーム差は含めない。 */
const JUMP_SEC = 0.1;

export function Reel({ snap, rack }: { snap: Snapshot; rack: RefObject<HTMLDivElement | null> }) {
  const reel = useRef<HTMLDivElement>(null);
  const [viewW, setViewW] = useState(800);
  const [viewH, setViewH] = useState(0);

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

  /* ヘッダ列の末尾余白（.rack-list::after・--rack-tail）を実寸で合わせ、ヘッダ列の
     最大 scrollTop を .reel の最大 scrollTop にぴったり揃える（#207）。.reel には
     録音中の仮レーン（ヘッダが無い）と横スクロールバーのぶん余計な高さがあり、
     その有無で必要な余白が変わる。固定値（#149 の 140px）だと仮レーンが無いときに
     ヘッダ列だけが深く送れ、下のヘッダの部品にフォーカス・scrollIntoView が当たると
     行き過ぎ→同期で引き戻され、部品が百数十 px 跳んでいた。 */
  const fitRackTail = useCallback(() => {
    const el = reel.current;
    const list = rack.current;
    if (!el || !list) return;
    const reelMax = el.scrollHeight - el.clientHeight;
    /* ヘッダ自体の高さ（余白を除く）。scrollHeight は中身が表示高さより低いと
       clientHeight になり余白の量と区別できないので、最後のヘッダの下端で測る。 */
    const last = list.lastElementChild;
    const heads = last
      ? last.getBoundingClientRect().bottom - list.getBoundingClientRect().top + list.scrollTop
      : 0;
    const tail = Math.max(0, reelMax + list.clientHeight - heads);
    const value = `${tail}px`;
    if (list.style.getPropertyValue("--rack-tail") !== value) list.style.setProperty("--rack-tail", value);
  }, [rack]);

  useLayoutEffect(() => {
    const el = reel.current;
    if (!el) return;
    /* 高さはプレイヘッドの長さに使う（#183）。横スクロールバーが出入りしても
       clientHeight が変わり、content-box の変化として ResizeObserver に届く。 */
    const measure = () => {
      setViewW(el.clientWidth);
      setViewH(el.clientHeight);
      fitRackTail();
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    /* .reel の中身の高さ（レーン・仮レーン）と、ヘッダ列の表示高さの変化も拾う（#207）。 */
    const lanes = el.querySelector(".lanes");
    if (lanes) ro.observe(lanes);
    if (rack.current) ro.observe(rack.current);
    measure();
    return () => ro.disconnect();
  }, [fitRackTail, rack]);

  /* トラック・仮レーンの出入りは再レンダーで来るので、描画のたびに合わせ直す（#207）。
     値が変わらなければ何も書かないので、余計なレイアウトは起きない。 */
  useLayoutEffect(fitRackTail);

  /* 再生位置への追従（#154）。プレイヘッドが右端の手前まで来たら1画面ぶん
     ページ送りし（Logic の Catch）、ループの折り返しやシークで左へ外れたら
     見える位置へ戻す。毎フレームの判定は engine.onFrame の中で scrollLeft を
     直書きして済ませ、React の再レンダーは起こさない。
     - own: こちら（追従・ズーム）が最後に書いた scrollLeft。scroll イベントで
       これと違う値が来たら、手でスクロールされたと読む
     - manual: 手で横スクロールされた。プレイヘッドが表示範囲に戻ってきたら
       （手で戻した／プレイヘッドが歩いて入ってきた／ループで戻ってきた）か、
       一時停止から再生し直したら解除する。見に行った先から引き戻さないため
     - held: .reel の中でポインタを押している間（クリップ・グリップ・ルーラーの
       ドラッグ、スクロールバーのつまみ）。足元が動くと狙いがずれるので追わない
     - idle: 本当に止まっている。ループの折り返しやシークは halt→play を同期で
       続けるだけなので、止まったフレームの判定はマイクロタスクまで待ち、
       その時点でまだ止まっているかで「再生し直した」と区別する
     - playT: 再生中に最後に見た位置。stopT: 止まってから最後に見た位置。
       止まったときに位置が飛んでいた（再生中の ■ で頭へ・再生し終わって頭へ・
       一時停止中の ■）ら、そこを見せに行く。再生中の ■ は halt(true) が古い
       seekAt のままフレームを出し、seekAt = 0 の後にもう一度出すので、止まった
       最初のフレームの値ではなく再生中の最後の位置と比べる（PR #180 のレビュー）
     「進んでいる」は再生中だけでなく、録音だけが進んでいるとき（トラックが 0 本・
     曲の終わりを越えた・#232）も含む（`engine.isRolling()`）。 */
  /* 録音だけが進んでいるあいだ（#232）にプレイヘッドが届いた所（秒）。録っている所は
     全長（snap.duration）の外へ伸びていくので、レーンの幅をここから 2 画面先まで広げて
     おかないと、追従がページ送りできない（scrollLeft が幅で止まる）。広げ直すのは
     プレイヘッドが広げた幅の 1 画面手前まで来たときだけ（≒ページ送り 1 回に 1 度）で、
     毎フレームの再レンダーにはしない。録音が終われば使わない。 */
  const [recReach, setRecReach] = useState(0);
  const roomRef = useRef(0);
  const follow = useRef({
    own: 0,
    manual: false,
    held: false,
    idle: true,
    queued: false,
    reachQueued: false,
    playT: 0,
    stopT: null as number | null,
    pps: snap.pxPerSec,
  });
  useLayoutEffect(() => {
    follow.current.pps = snap.pxPerSec;
  }, [snap.pxPerSec]);

  useEffect(() => {
    const el = reel.current;
    if (!el) return;
    const f = follow.current;
    /* 止まっている間の判定。同じタスクの中の halt→seekAt 変更→emitFrame を
       全部見終えてから、最終的な位置で1回だけ判断する。 */
    const settle = () => {
      f.queued = false;
      if (engine.isRolling()) return;
      f.idle = true;
      const t = engine.now();
      const from = f.stopT ?? f.playT;
      f.stopT = t;
      /* 一時停止は止めた瞬間の位置（再生中の最後のフレームと1フレーム差以内）に
         留まるので飛んだとは読まない。手で見に行った先からも引き戻さない。 */
      if (Math.abs(t - from) < JUMP_SEC) return;
      /* ■ や再生の終わりは明示的な移動なので、手動スクロール中でも見せに行く。 */
      f.manual = false;
      if (f.held) return;
      const x = t * f.pps;
      const left = el.scrollLeft;
      const w = el.clientWidth;
      /* 画面内に収まっているなら動かさない（右端の帯でのクリックでページ送りしない）。 */
      if (x >= left && x <= left + w) return;
      const next = catchLeft(x, left, w, el.scrollWidth - w);
      if (next === null) return;
      el.scrollLeft = next;
      f.own = el.scrollLeft;
    };
    const onFrame = () => {
      if (!engine.isRolling()) {
        if (!f.queued) {
          f.queued = true;
          queueMicrotask(settle);
        }
        return;
      }
      const t = engine.now();
      f.playT = t;
      f.stopT = null;
      /* 広げるのは、録音だけが進んでいて、録っている所が曲の終わり（全長）を越えたとき。
         サイクル録音の折り返しは halt → play を同期で続け、その間に「再生していない
         録音中」のフレームを 1 つ出す（位置は区間の終わりをわずかに越えている）。それを
         見ると、区間の終わりが曲の終わりなら周ごとに 1 画面ずつ広がる（PR #305 の
         レビュー）。settle と同じく、マイクロタスクまで待って落ち着いた状態で判断する。 */
      if (!engine.isPlaying() && !f.reachQueued && t * f.pps + el.clientWidth > roomRef.current) {
        f.reachQueued = true;
        queueMicrotask(() => {
          f.reachQueued = false;
          if (engine.isPlaying() || !engine.isRolling()) return;
          const at = engine.now();
          if (at > engine.total() && at * f.pps + el.clientWidth > roomRef.current) setRecReach(at);
        });
      }
      if (f.idle) {
        f.idle = false;
        f.manual = false;
      }
      if (f.held) return;
      const x = t * f.pps;
      const left = el.scrollLeft;
      const w = el.clientWidth;
      if (f.manual) {
        if (!inCatchView(x, left, w)) return;
        f.manual = false;
      }
      const next = catchLeft(x, left, w, el.scrollWidth - w);
      if (next === null) return;
      el.scrollLeft = next;
      f.own = el.scrollLeft;
    };
    const press = () => {
      f.held = true;
    };
    const release = () => {
      f.held = false;
    };
    /* クリップのグリップは pointerdown の伝播を止めるので、捕獲フェーズで拾う。 */
    el.addEventListener("pointerdown", press, true);
    addEventListener("pointerup", release);
    addEventListener("pointercancel", release);
    addEventListener("blur", release);
    const off = engine.onFrame(onFrame);
    return () => {
      off();
      el.removeEventListener("pointerdown", press, true);
      removeEventListener("pointerup", release);
      removeEventListener("pointercancel", release);
      removeEventListener("blur", release);
    };
  }, []);

  /* ズームを変えたら、変更前に見ていた位置が画面中央に来るように追従する。 */
  const zoomAnchor = useRef(snap.pxPerSec);
  useEffect(() => {
    if (zoomAnchor.current === snap.pxPerSec) return;
    zoomAnchor.current = snap.pxPerSec;
    const el = reel.current;
    if (!el) return;
    el.scrollLeft = Math.max(0, engine.now() * snap.pxPerSec - el.clientWidth / 2);
    /* 追従（#154）に「手で動かした」と読ませない。 */
    follow.current.own = el.scrollLeft;
  }, [snap.pxPerSec]);

  /* 録音を始めただけでは広げない（届いた所が無い＝0 のときは足さない）。 */
  /* ♪ の録音（#233）も、録音だけが進んで曲の終わりを越えることがある。 */
  const recording = snap.recording || snap.midiRecording;
  const reach = recording && recReach > 0 ? Math.ceil(recReach * snap.pxPerSec) + viewW * 2 : 0;
  const width = Math.max(viewW, Math.ceil(snap.duration * snap.pxPerSec) + 240, reach);
  roomRef.current = width;
  /* 次の録音は、また今の全長から数える。 */
  useEffect(() => {
    if (!recording) setRecReach(0);
  }, [recording]);
  /* 録音先が録音中に消されたら、仮クリップは末尾の仮レーンへ戻す。 */
  const recLane = snap.tracks.some((t) => t.id === snap.recTrackId) ? snap.recTrackId : null;

  /* 録音が始まったら、録音先のレーン（新しいトラックなら末尾の仮レーン）を縦に見える所まで
     送る（#242）。入力レベルはそのレーン / そのトラックのヘッダにしか出ないので、画面の外に
     あると無音録りに気づけない。横には動かさない（再生位置の追従＝#154 の仕事）。
     周ごとに変わる recTakeId ではなく「録音中か」と録音先で見る——サイクル録音の
     折り返しのたびに、手で送った位置から引き戻さないため。 */
  const recShown = snap.recTakeId !== null;
  useEffect(() => {
    const el = reel.current;
    const lane = el?.querySelector<HTMLElement>(".clip.rec")?.closest<HTMLElement>(".lane");
    if (!recShown || !el || !lane) return;
    const view = el.getBoundingClientRect();
    const r = lane.getBoundingClientRect();
    /* 見えている範囲は、貼り付いているルーラーの下から、横スクロールバーの上まで。 */
    const top = view.top + (el.querySelector(".ruler")?.getBoundingClientRect().height ?? 0);
    const bottom = view.top + el.clientHeight;
    if (r.bottom > bottom) el.scrollTop += r.bottom - bottom;
    else if (r.top < top) el.scrollTop -= top - r.top;
  }, [recShown, recLane]);

  return (
    <div
      className="reel"
      ref={reel}
      data-testid="reel"
      onScroll={() => {
        const el = reel.current;
        const f = follow.current;
        if (el && Math.abs(el.scrollLeft - f.own) > 1) f.manual = true;
        if (el) f.own = el.scrollLeft;
        const list = rack.current;
        if (list && list.scrollTop !== reel.current?.scrollTop) list.scrollTop = reel.current?.scrollTop ?? 0;
        engine.emitFrame();
      }}
      onPointerDown={(e) => {
        /* クリップとルーラー以外＝空き地のクリックで選択を解除する。 */
        const el = e.target as Element;
        if (!el.closest(".clip") && !el.closest(".ruler") && !el.closest(".tempo-lane")) engine.select(null);
      }}
    >
      {/* プレイヘッドは縦スクロールしても表示範囲に貼り付ける（#183）。sticky; top:0 は
          本来の位置が上へ流れたときにだけ留まるので、コンテンツの先頭（ルーラーより
          前）に置く。高さ0なのでルーラーやレーンの位置は動かない。 */}
      <Needle pxPerSec={snap.pxPerSec} visible={snap.tracks.length > 0 || recording} height={viewH} />

      <Ruler width={width} pxPerSec={snap.pxPerSec} loop={snap.loop} tempo={snap.tempoMap} sig={snap.timeSig} display={snap.timeDisplay} />
      {/* テンポのレーン（#216）。ルーラーの直下に貼り付く。普段はたたんである（開け閉めは
          プロジェクトメニュー）。左のヘッダ列の見出しも同じ高さだけ伸びる（styles.css）。 */}
      {snap.tempoLane && (
        <TempoLane width={width} pxPerSec={snap.pxPerSec} tempo={snap.tempoMap} sig={snap.timeSig} locked={snap.tempoLocked} />
      )}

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
            {/* 録り直し中の入力レベルはヘッダのメーターに出る（#242）。ヘッダ列を畳んでいる間は
                そのメーターが無いので、レーンに出す（開いている間は CSS で隠す）。 */}
            {recLane === t.id && <RecMeter />}
          </div>
        ))}
        {/* 録音中の仮レーン（#63）。トラックになったら消えて、本物のレーンに変わる。 */}
        {snap.recTakeId !== null && recLane === null && (
          <div className="lane" data-testid="rec-lane">
            <RecClip key={snap.recTakeId} pxPerSec={snap.pxPerSec} />
            {/* まだヘッダが無いので、入力レベルはここに出す（#242）。 */}
            <RecMeter />
          </div>
        )}
      </div>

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
