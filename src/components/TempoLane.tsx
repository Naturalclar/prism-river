import { Fragment, useEffect, useRef, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { engine } from "../audio/instance";
import { meterOf, posOfStep, barPosLabel } from "../lib/bars";
import { clampBpm, type TimeSig } from "../lib/grid";
import { BEAT_RES, beatAtSec, secAtBeat, withPointRemoved, type TempoMap } from "../lib/tempomap";

/** レーンの高さ（px）。線はこの中の `TOP`〜`H - BOTTOM` に描き、上の余白に BPM の数字を置く。 */
const H = 48;
const TOP = 19;
const BOTTOM = 7;
/** 縦の幅がこれより狭い並び（テンポがほぼ同じ）は、この幅に広げて描く（BPM）。 */
const MIN_SPAN = 20;
/** これ以下の移動はクリック（＝選ぶだけ）と見なす。 */
const DRAG_PX = 3;
/** 上下ドラッグで 1 BPM 変わる距離（px）。テンポの欄（`Tempo`）より細かい: レーンは低いので。 */
const PX_PER_BPM = 2;
/** 当たり判定の幅（px）。点の上下いっぱい（レーンの高さ）× この幅。 */
const HIT_W = 24;
/** 区間がこれより短い（px）と、BPM の数字は次の点の数字と重なるので出さない（点の読み上げ名には残る）。 */
const LABEL_MIN_W = 36;

const LOCKED_TITLE = "録音中はテンポを変えられません（録音を止めてから変えてください）";
const fmt = (v: number) => String(Math.round(v * 100) / 100);

type Geo = { x: number; y: number; next: number; bpm: number };

/** 点ごとの描く位置。x は点の秒 × ズーム、y は並びの中のテンポの高さ。 */
function layout(map: TempoMap, pxPerSec: number, width: number): Geo[] {
  let lo = Math.min(...map.map((p) => p.bpm));
  let hi = Math.max(...map.map((p) => p.bpm));
  if (hi - lo < MIN_SPAN) {
    const c = (hi + lo) / 2;
    lo = c - MIN_SPAN / 2;
    hi = c + MIN_SPAN / 2;
  }
  const y = (bpm: number) => TOP + ((hi - bpm) / (hi - lo)) * (H - TOP - BOTTOM);
  const xs = map.map((p) => secAtBeat(map, p.beat) * pxPerSec);
  return map.map((p, i) => ({ x: xs[i], y: y(p.bpm), next: i + 1 < map.length ? xs[i + 1] : width, bpm: p.bpm }));
}

/** 点の当たり判定の左端。曲の頭の点も、タイムラインの左端からはみ出さないよう 0 で止める。 */
const hitLeft = (x: number) => Math.max(0, x - HIT_W / 2);

/**
 * テンポのレーン（#216）。ルーラーの直下に、テンポトラックを段の付いた線で描く。
 * Logic Pro のグローバルトラックの「テンポ」に当たる。普段はたたんである（プロジェクト
 * メニューの「テンポのレーン」で開く）。
 *
 * - 何も無い所をダブルクリック: その拍に点を足す（拍の格子に吸わせる。Shift で吸わせない）。
 *   テンポは足した位置の今のテンポなので、足しただけでは何も変わらない
 * - 点を上下にドラッグ: その点から次の点までのテンポ。左右にドラッグ: 点の位置（拍に吸う）。
 *   曲の頭の点は動かせない。ドラッグ中は DOM を直に書き、離したときだけ Engine に渡す
 *   （クリップの移動・テンポの欄と同じ）
 * - 点はフォーカスできる（押すと選ばれる）。↑↓ でテンポ ±1（Shift で ±10）、←→ で 1 拍
 *   動かす、Delete / Backspace で消す（曲の頭の点は消せない）
 *
 * 正本は Engine（`snap.tempoMap`）。録音中（`locked`）は何も変えられない（テンポの欄と同じ）。
 */
export function TempoLane({
  width,
  pxPerSec,
  tempo,
  sig,
  locked,
}: {
  width: number;
  pxPerSec: number;
  tempo: TempoMap;
  sig: TimeSig;
  locked: boolean;
}) {
  const lane = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    i: number;
    x0: number;
    y0: number;
    axis: "x" | "y" | null;
    bpm: number;
    beat: number;
    pointerId: number;
    /** 掴んだ点を抜いた並び。左右に動かす間の x ↔ 拍はこれで数える（下の `target`）。 */
    without: TempoMap;
  } | null>(null);
  /** 描き直しの後でフォーカスを移す先（足した点の拍・消した点の手前の番号）。 */
  const focusNext = useRef<{ beat: number } | { index: number } | null>(null);

  const meter = meterOf(tempo, sig);
  /** 格子の 1 拍（拍子の分母の音符）を 4 分音符の数で。 */
  const beatUnit = meter.stepsPerBeat / 4;
  const geo = layout(tempo, pxPerSec, width);

  useEffect(() => {
    const want = focusNext.current;
    if (!want || !lane.current) return;
    focusNext.current = null;
    const i = "beat" in want ? tempo.findIndex((p) => p.beat === want.beat) : want.index;
    const el = lane.current.querySelector<HTMLButtonElement>(`[data-tl="point"][data-i="${i}"]`);
    el?.focus();
  });

  /** 並び `map` の形に、レーンの部品を DOM へ直に書く（ドラッグ中の仮表示と、その取り消し）。 */
  const paint = (map: TempoMap) => {
    const el = lane.current;
    if (!el) return;
    const g = layout(map, pxPerSec, width);
    const all = (kind: string) => el.querySelectorAll<HTMLElement>(`[data-tl="${kind}"]`);
    all("seg").forEach((n, i) => {
      if (!g[i]) return;
      n.style.left = `${g[i].x}px`;
      n.style.width = `${Math.max(0, g[i].next - g[i].x)}px`;
      n.style.top = `${g[i].y}px`;
    });
    all("rise").forEach((n) => {
      const i = Number(n.dataset.i);
      if (!g[i] || !g[i - 1]) return;
      n.style.left = `${g[i].x - 1}px`;
      n.style.top = `${Math.min(g[i - 1].y, g[i].y)}px`;
      n.style.height = `${Math.abs(g[i - 1].y - g[i].y) + 2}px`;
    });
    all("label").forEach((n, i) => {
      if (!g[i]) return;
      n.style.left = `${g[i].x + 8}px`;
      n.style.top = `${g[i].y - 15}px`;
      n.style.visibility = g[i].next - g[i].x < LABEL_MIN_W ? "hidden" : "";
      n.textContent = fmt(g[i].bpm);
    });
    all("point").forEach((n, i) => {
      if (!g[i]) return;
      const left = hitLeft(g[i].x);
      n.style.left = `${left}px`;
      const dot = n.firstElementChild as HTMLElement | null;
      if (dot) {
        dot.style.left = `${g[i].x - left - 5}px`;
        dot.style.top = `${g[i].y - 5}px`;
      }
    });
  };

  /** 点 `i` を動かせる範囲（拍）。両隣の点に重ならない所まで。 */
  const range = (i: number, unit: number) => ({
    lo: tempo[i - 1].beat + unit,
    hi: i + 1 < tempo.length ? tempo[i + 1].beat - unit : Number.POSITIVE_INFINITY,
  });

  const snapBeat = (beat: number, free: boolean) => {
    const unit = free ? 1 / BEAT_RES : beatUnit;
    return Math.round(beat / unit) * unit;
  };

  /** ドラッグ中の点の行き先（拍・BPM）。 */
  const target = (d: NonNullable<typeof drag.current>, e: ReactPointerEvent) => {
    if (d.axis === "y") {
      const steps = Math.round((d.y0 - e.clientY) / PX_PER_BPM);
      /* 動かして元の位置へ戻したら元の値のまま（小数のテンポを整数に丸めない）。 */
      return { beat: d.beat, bpm: steps === 0 ? d.bpm : clampBpm(Math.round(d.bpm) + steps) };
    }
    const free = e.shiftKey;
    const unit = free ? 1 / BEAT_RES : beatUnit;
    const { lo, hi } = range(d.i, unit);
    /* 点の秒は手前の点だけで決まり、点が動ける両隣の間は手前の区間のテンポが続く。掴んだ
       点を抜いた並びで x ↔ 拍を数えると、描く並び（点を動かした並び）と同じ秒になり、点が
       カーソルからずれない。今の並びで数えると、元の位置より後ろへ動かしたときに点自身の
       テンポで数えてしまい、隣とテンポが大きく違うほどずれる。 */
    const x = secAtBeat(d.without, d.beat) * pxPerSec + (e.clientX - d.x0);
    const beat = Math.min(hi, Math.max(lo, snapBeat(beatAtSec(d.without, x / pxPerSec), free)));
    return { beat, bpm: d.bpm };
  };

  const preview = (i: number, beat: number, bpm: number) =>
    paint(tempo.map((p, k) => (k === i ? { beat, bpm } : p)));

  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>, i: number) => {
    if (e.button !== 0 || locked) return;
    e.stopPropagation();
    /* Safari はボタンを押してもフォーカスしない。選んだ点に Delete が届くよう自分で移す。 */
    e.currentTarget.focus();
    drag.current = {
      i,
      x0: e.clientX,
      y0: e.clientY,
      axis: null,
      bpm: tempo[i].bpm,
      beat: tempo[i].beat,
      pointerId: e.pointerId,
      without: withPointRemoved(tempo, i),
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x0;
    const dy = e.clientY - d.y0;
    if (d.axis === null) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < DRAG_PX) return;
      /* 最初に大きく動いた向きに決める。曲の頭の点は位置が動かないので、いつも上下。 */
      d.axis = d.i === 0 || Math.abs(dy) >= Math.abs(dx) ? "y" : "x";
    }
    const t = target(d, e);
    preview(d.i, t.beat, t.bpm);
  };

  const endDrag = (e: ReactPointerEvent<HTMLButtonElement>, apply: boolean) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (d.axis === null) return;
    const t = target(d, e);
    /* 直書きした分を今の並びへ戻してから渡す。並びが変われば React が描き直し、変わらな
       ければ（端で止まった・取り消し）このまま元の形が残る。 */
    paint(tempo);
    if (!apply) return;
    if (d.axis === "y") engine.setTempoPointBpm(d.i, t.bpm);
    else engine.moveTempoPoint(d.i, t.beat);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    /* 修飾キー付きの矢印は全体のキー操作のもの（Alt+↑↓ のトラックの並べ替え・#254 など）。
       Delete / Backspace は修飾キー付きでも点を消す（⌘+Backspace など）。 */
    if ((e.altKey || e.ctrlKey || e.metaKey) && e.key.startsWith("Arrow")) return;
    const p = tempo[i];
    let handled = true;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const n = e.shiftKey ? 10 : 1;
      /* 小数のテンポからは隣の整数へ（テンポの欄と同じ）。 */
      engine.setTempoPointBpm(i, e.key === "ArrowUp" ? Math.floor(p.bpm) + n : Math.ceil(p.bpm) - n);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      if (i > 0) engine.moveTempoPoint(i, p.beat + (e.key === "ArrowRight" ? beatUnit : -beatUnit));
    } else if (e.key === "Delete" || e.key === "Backspace") {
      if (i > 0) {
        focusNext.current = { index: i - 1 };
        engine.removeTempoPoint(i);
      }
    } else {
      handled = false;
    }
    if (!handled) return;
    /* 全体のキー操作（Delete でトラックを消す・←→ など）に渡さない。Space は渡す（再生）。 */
    e.preventDefault();
    e.stopPropagation();
  };

  const placeName = (i: number) => (i === 0 ? "曲の頭" : barPosLabel(posOfStep(tempo[i].beat * 4, meter)));

  return (
    <div
      ref={lane}
      className="tempo-lane"
      data-testid="tempo-lane"
      role="group"
      aria-label="テンポのレーン"
      title={locked ? LOCKED_TITLE : "ダブルクリックでテンポの点を足す（拍に吸着。Shift で吸着しない）"}
      style={{ width }}
      onDoubleClick={(e) => {
        if (locked || (e.target as Element).closest(".tl-point")) return;
        const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
        const beat = snapBeat(beatAtSec(tempo, x / pxPerSec), e.shiftKey);
        if (!(beat > 0)) return;
        focusNext.current = { beat: Math.round(beat * BEAT_RES) / BEAT_RES };
        engine.addTempoPoint(beat);
      }}
    >
      {geo.map((g, i) => (
        <Fragment key={i}>
          <div className="tl-seg" data-tl="seg" data-i={i} style={{ left: g.x, width: Math.max(0, g.next - g.x), top: g.y }} />
          {i > 0 && (
            <div
              className="tl-rise"
              data-tl="rise"
              data-i={i}
              style={{ left: g.x - 1, top: Math.min(geo[i - 1].y, g.y), height: Math.abs(geo[i - 1].y - g.y) + 2 }}
            />
          )}
          <span className="tl-label mono" data-tl="label" data-i={i} aria-hidden="true" style={{ left: g.x + 8, top: g.y - 15, visibility: g.next - g.x < LABEL_MIN_W ? "hidden" : undefined }}>
            {fmt(g.bpm)}
          </span>
          <button
            type="button"
            className="tl-point"
            data-tl="point"
            data-i={i}
            data-testid="tempo-point"
            data-tempo-point=""
            data-beat={tempo[i].beat}
            disabled={locked}
            aria-label={`テンポの点 ${placeName(i)}: ${fmt(g.bpm)} BPM`}
            title={
              locked
                ? LOCKED_TITLE
                : i === 0
                  ? "曲の頭のテンポ（上下にドラッグ、↑↓ で ±1・Shift で ±10）"
                  : "上下にドラッグでテンポ、左右で位置（↑↓ でテンポ ±1・Shift で ±10、←→ で 1 拍、Delete で削除）"
            }
            style={{ left: hitLeft(g.x) }}
            onPointerDown={(e) => onPointerDown(e, i)}
            onPointerMove={onPointerMove}
            onPointerUp={(e) => endDrag(e, true)}
            onPointerCancel={(e) => endDrag(e, false)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            <span className="tl-dot" style={{ left: g.x - hitLeft(g.x) - 5, top: g.y - 5 }} />
          </button>
        </Fragment>
      ))}
    </div>
  );
}
