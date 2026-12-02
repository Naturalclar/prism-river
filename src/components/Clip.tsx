import { useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { engine } from "../audio/instance";
import { CLIP_PAD, LANE_H, type ClipView, type TrackView } from "../audio/engine";
import { clampFades } from "../lib/fade";
import { TakeMenu } from "./TakeMenu";
import { Tiles } from "./Tiles";

const WAVE_H = LANE_H - CLIP_PAD * 2 - 2;
/** テイクの表示を、クリップの左端から内側へ寄せる量（px）。左端のトリムのグリップを避ける。 */
const BADGE_INSET = 9;

/** move＝移動、start / end＝左右端のトリム、fadeIn / fadeOut＝上端のフェード。 */
type DragMode = "move" | "start" | "end" | "fadeIn" | "fadeOut";

/** 左右のフェードのハンドルが重なったら、長い方（必ず縮められる側）を上にする（#157）。 */
const front = (fadeIn: number, fadeOut: number) => (fadeIn >= fadeOut ? "l" : "r");

type Drag = {
  id: number;
  x0: number;
  mode: DragMode;
  off0: number;
  ts0: number;
  dur0: number;
  fi0: number;
  fo0: number;
  moved: boolean;
};

/**
 * クリップ 1 つ（#255 で 1 トラックに複数並ぶ）。波形は Canvas に直接描く。長尺・高ズームでは全幅が
 * canvas の一辺上限を超えるので、Tiles で分割して見えた部分だけ描く。
 * ドラッグ（移動もトリムも）中は DOM を直書きして、離したときだけ React と
 * グラフを組み直す（毎フレーム再レンダーするとオーディオのタイミングに
 * ノイズが乗るため）。
 */
export function Clip({ t, c, pxPerSec }: { t: TrackView; c: ClipView; pxPerSec: number }) {
  const box = useRef<HTMLDivElement>(null);
  const wave = useRef<HTMLDivElement>(null);
  const fadeL = useRef<{ handle: HTMLDivElement | null; shade: HTMLDivElement | null }>({ handle: null, shade: null });
  const fadeR = useRef<{ handle: HTMLDivElement | null; shade: HTMLDivElement | null }>({ handle: null, shade: null });
  const drag = useRef<Drag | null>(null);
  /* テイクのメニュー（#165）。開いているかどうかは UI だけの状態なので React に置く。 */
  const [takeMenu, setTakeMenu] = useState(false);
  const badge = useRef<HTMLButtonElement>(null);

  const w = Math.max(1, Math.round(c.duration * pxPerSec));
  /* トリムで縮んだ直後は保存値が実効長を超え得るので、表示は詰めた値で。 */
  const { fi, fo } = clampFades(c.duration, c.fadeIn, c.fadeOut);

  const paint = (g: CanvasRenderingContext2D, x0: number, tw: number) => {
    const p = engine.peaksFor(t.id, c.id, w);
    if (!p) return;
    const mid = WAVE_H / 2;
    const end = Math.min(w, x0 + tw);
    g.fillStyle = t.color;
    for (let x = x0; x < end; x++) {
      const up = Math.max(1, p.hi[x] * mid);
      const dn = Math.max(1, -p.lo[x] * mid);
      g.fillRect(x, mid - up, 1, up + dn);
    }
    g.globalAlpha = 0.45;
    g.fillRect(x0, mid, end - x0, 1);
  };

  /* クリップの左端を動かす（ドラッグ中の DOM 直書き）。テイクの表示はクリップの
     外に置いてあるので、一緒に連れていく（#187）。 */
  const place = (b: HTMLDivElement, leftPx: number) => {
    b.style.left = `${leftPx}px`;
    if (badge.current) badge.current.style.left = `${leftPx + BADGE_INSET}px`;
  };

  const start = (e: PointerEvent<HTMLElement>, mode: DragMode) => {
    if (e.button !== 0) return;
    /* グリップからの down はクリップ本体の移動ドラッグを始めない。 */
    if (mode !== "move") e.stopPropagation();
    const b = box.current;
    if (!b) return;
    drag.current = { id: e.pointerId, x0: e.clientX, mode, off0: c.offset, ts0: c.trimStart, dur0: c.duration, fi0: fi, fo0: fo, moved: false };
    b.setPointerCapture(e.pointerId);
    b.classList.add("dragging");
  };

  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const b = box.current;
    if (!d || e.pointerId !== d.id || !b) return;
    const dx = e.clientX - d.x0;
    if (Math.abs(dx) > 2) d.moved = true;

    if (d.mode === "move") {
      /* Shift ドラッグはスナップを切る（微調整用）。吸着中は枠色で知らせる。 */
      const r = engine.nudgeOffset(t.id, c.id, d.off0 + dx / pxPerSec, !e.shiftKey);
      if (r) {
        place(b, r.offset * pxPerSec);
        b.classList.toggle("snapped", r.snapped);
      }
    } else if (d.mode === "start") {
      /* トリムも移動と同じで、Shift で吸着を切る（#84）。 */
      const r = engine.trimTo(t.id, c.id, "start", d.ts0 + dx / pxPerSec, !e.shiftKey);
      if (r) {
        place(b, r.offset * pxPerSec);
        b.style.width = `${Math.max(1, Math.round(r.duration * pxPerSec))}px`;
        b.classList.toggle("snapped", r.snapped);
        /* 波形は画面上の位置を保つ。左端が波形を「削って」いくように見せる。 */
        if (wave.current)
          wave.current.style.transform = `translateX(${-(r.trimStart - d.ts0) * pxPerSec}px)`;
      }
    } else if (d.mode === "end") {
      const r = engine.trimTo(t.id, c.id, "end", d.ts0 + d.dur0 + dx / pxPerSec, !e.shiftKey);
      if (r) {
        b.style.width = `${Math.max(1, Math.round(r.duration * pxPerSec))}px`;
        b.classList.toggle("snapped", r.snapped);
      }
    } else if (d.mode === "fadeIn") {
      const r = engine.fadeTo(t.id, c.id, "in", d.fi0 + dx / pxPerSec);
      if (r) {
        const px = r.fadeIn * pxPerSec;
        fadeL.current.handle?.style.setProperty("--fx", `${px}px`);
        b.dataset.front = front(r.fadeIn, r.fadeOut);
        if (fadeL.current.shade) fadeL.current.shade.style.width = `${px}px`;
      }
    } else {
      const r = engine.fadeTo(t.id, c.id, "out", d.fo0 - dx / pxPerSec);
      if (r) {
        const px = r.fadeOut * pxPerSec;
        fadeR.current.handle?.style.setProperty("--fx", `${px}px`);
        b.dataset.front = front(r.fadeIn, r.fadeOut);
        if (fadeR.current.shade) fadeR.current.shade.style.width = `${px}px`;
      }
    }
    engine.emitFrame();
  };

  const up = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    box.current?.releasePointerCapture(d.id);
    box.current?.classList.remove("dragging", "snapped");
    if (wave.current) wave.current.style.transform = "";
    drag.current = null;
    if (!d.moved) {
      /* 動かさずに離した＝クリック。本体ならクリップの選択のトグル（#255。トラックも
         一緒に選ばれる）、グリップなら何もしない。 */
      if (d.mode === "move") {
        if (c.selected) engine.select(null);
        else engine.selectClip(t.id, c.id);
      }
      return;
    }
    if (d.mode === "move") engine.commitOffset(t.id, c.id);
    else if (d.mode === "fadeIn" || d.mode === "fadeOut") engine.commitFade(t.id, c.id);
    else engine.commitTrim(t.id, c.id);
  };

  return (
    <>
      <div
        ref={box}
        className={`clip${t.dimmed ? " off" : ""}${c.selected ? " selected" : t.selected ? " track-picked" : ""}`}
        style={{ "--tc": t.color, left: c.offset * pxPerSec, width: w } as CSSProperties}
        data-testid="clip"
        data-track-id={t.id}
        data-clip-id={c.id}
        aria-selected={c.selected}
        data-front={front(fi, fo)}
        onPointerDown={(e) => start(e, "move")}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        <div className="wave" ref={wave}>
          <Tiles width={w} height={WAVE_H} paint={paint} deps={[t.id, c.id, t.color, w, c.sourceId, c.trimStart]} />
        </div>
        <div
          className="fade-shade l"
          ref={(el) => void (fadeL.current.shade = el)}
          style={{ width: fi * pxPerSec }}
        />
        <div
          className="fade-shade r"
          ref={(el) => void (fadeR.current.shade = el)}
          style={{ width: fo * pxPerSec }}
        />
        {/* 上端の帯（--fade-band）はフェード、その下の左右端はトリム。縦に分けて
            当たり判定を重ねない（#157）。位置と幅は styles.css 側で決める。 */}
        <div className="grip l" data-testid="grip-l" onPointerDown={(e) => start(e, "start")} />
        <div className="grip r" data-testid="grip-r" onPointerDown={(e) => start(e, "end")} />
        <div
          className="fade-handle l"
          data-testid="fade-l"
          ref={(el) => void (fadeL.current.handle = el)}
          style={{ "--fx": `${fi * pxPerSec}px` } as CSSProperties}
          onPointerDown={(e) => start(e, "fadeIn")}
        />
        <div
          className="fade-handle r"
          data-testid="fade-r"
          ref={(el) => void (fadeR.current.handle = el)}
          style={{ "--fx": `${fo * pxPerSec}px` } as CSSProperties}
          onPointerDown={(e) => start(e, "fadeOut")}
        />
        <div className="tag" data-testid="clip-tag">{t.name}</div>
      </div>
      {/* テイクが2つ以上あるときだけ出す（#165）。録り直していないトラックには
          何も足さない。押すと一覧が開き、切り替え・削除ができる。
          クリップの中ではなく隣（同じレーン）に置く（#187）。クリップは
          overflow:hidden なので、中に置くと、表示より短いクリップでは切れて
          テイクがあることに気づけない。 */}
      {t.takeCount > 1 && (
        <button
          className="take-badge"
          data-testid="take-badge"
          /* 右クリックメニューの委譲（App）が、クリップと同じトラック・クリップを拾えるように。 */
          data-track-id={t.id}
          data-clip-id={c.id}
          style={{ left: c.offset * pxPerSec + BADGE_INSET }}
          aria-haspopup="menu"
          ref={badge}
          aria-expanded={takeMenu}
          aria-label={`${t.name} のテイクを選ぶ（いまはテイク ${c.takeIndex + 1} / ${t.takeCount}）`}
          title="テイクを切り替え・削除（選択中は , と . でも前後に送れる）"
          /* クリップ本体の移動ドラッグと選択のトグルを始めない。 */
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setTakeMenu(!takeMenu)}
        >
          テイク {c.takeIndex + 1} / {t.takeCount} <span aria-hidden="true">▾</span>
        </button>
      )}
      {takeMenu && t.takeCount > 1 && badge.current && (
        <TakeMenu t={t} c={c} anchor={badge.current} onClose={() => setTakeMenu(false)} />
      )}
    </>
  );
}
