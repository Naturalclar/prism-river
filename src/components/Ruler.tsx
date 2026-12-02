import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { engine } from "../audio/instance";
import type { LoopRange } from "../lib/loop";
import {
  barRulerLabel,
  isBarStart,
  isBeatStart,
  meterOf,
  pickBarRulerStep,
  secOfStep,
  stepOfSec,
  type TimeDisplay,
} from "../lib/bars";
import { tempoKey, type TempoMap } from "../lib/tempomap";
import type { TimeSig } from "../lib/grid";
import { clamp, pickRulerStep, rulerLabel, rulerSubdivisions } from "../lib/time";
import { Tiles } from "./Tiles";

const H = 30;
/** これ以下の移動はクリック（＝シーク）と見なす。指のぶれで区間を作らないため。 */
const DRAG_PX = 3;

export function Ruler({
  width,
  pxPerSec,
  loop,
  tempo,
  sig,
  display,
}: {
  width: number;
  pxPerSec: number;
  loop: LoopRange | null;
  /**
   * プロジェクトのテンポ（テンポトラック・#216）。小節表示の目盛りの間隔を決める（#211）。
   * テンポが途中で変わる曲では、小節線は区間ごとの間隔で並ぶ。
   */
  tempo: TempoMap;
  /** プロジェクトの拍子。小節線と拍の線の位置を決める（#219）。 */
  sig: TimeSig;
  /** 目盛りを小節・拍で描くか、分・秒で描くか。時計と共通の設定。 */
  display: TimeDisplay;
}) {
  /* 目盛りの色はテーマ由来なので、切り替わったら世代を上げてタイルを描き直させる。 */
  const [themeGen, setThemeGen] = useState(0);
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const bump = () => setThemeGen((g) => g + 1);
    mq.addEventListener("change", bump);
    return () => mq.removeEventListener("change", bump);
  }, []);

  /* ループ区間のドラッグ（#88）。クリップの移動・トリムと同じで、ドラッグ中は
     React を挟まず帯の style を直に書き、離したときだけ Engine に渡す。 */
  const band = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x0: number; from: number; to: number; moved: boolean } | null>(null);

  const paint = (g: CanvasRenderingContext2D, x0: number, tw: number) => {
    const css = getComputedStyle(document.body);
    const faint = css.getPropertyValue("--text-faint").trim();
    const line = css.getPropertyValue("--line-strong").trim();

    /* 目盛りは読む数値なので、DOM 側の補助テキストと同じ最小 11px にそろえる（#155）。 */
    g.font = '500 11px "IBM Plex Mono", monospace';
    g.textBaseline = "alphabetic";
    if (display === "bars") {
      paintBars(g, x0, tw, faint, line);
      return;
    }
    const step = pickRulerStep(pxPerSec);
    const subs = rulerSubdivisions(step);
    /* タイル左端にかかる前のラベル（幅 60px ほど）も描けるよう 80px ぶん戻って始める。 */
    const i0 = Math.max(0, Math.floor((x0 - 80) / (step * pxPerSec)));
    for (let i = i0; i * step * pxPerSec <= x0 + tw; i++) {
      const s = i * step;
      const x = Math.round(s * pxPerSec) + 0.5;
      g.strokeStyle = line;
      g.beginPath();
      g.moveTo(x, 18);
      g.lineTo(x, H);
      g.stroke();
      g.fillStyle = faint;
      g.fillText(rulerLabel(s, step), x + 4, 14);

      const sub = step / subs;
      for (let k = 1; k < subs; k++) {
        const xx = Math.round((s + sub * k) * pxPerSec) + 0.5;
        if (xx > width) break;
        g.strokeStyle = line;
        g.globalAlpha = 0.5;
        g.beginPath();
        g.moveTo(xx, 24);
        g.lineTo(xx, H);
        g.stroke();
        g.globalAlpha = 1;
      }
    }
  };

  /**
   * 小節・拍の目盛り（#211）。ラベル付きの線は 小節の頭 ＞ 拍の頭 ＞ 16 分 の順に
   * 長く描く（16 分おきにラベルが付くズームでも、どこが拍かが線の長さで分かる）。
   * 補助線は短く薄く描く。
   * 位置は「ステップ番号 × 1 ステップの秒」で毎回出す（足し込むと長尺で誤差が積もる）。
   * テンポトラック（#216）があれば区間ごとの秒（`secOfStep`）。刻みはいちばん速い区間で
   * 決めたものを曲全体で使う（`pickBarRulerStep`）。
   */
  const paintBars = (g: CanvasRenderingContext2D, x0: number, tw: number, faint: string, line: string) => {
    const meter = meterOf(tempo, sig);
    const { major, minor } = pickBarRulerStep(pxPerSec, meter);
    const xAt = (step: number) => Math.round(secOfStep(meter, step) * pxPerSec) + 0.5;
    const stroke = (x: number, top: number, alpha: number) => {
      g.strokeStyle = line;
      g.globalAlpha = alpha;
      g.beginPath();
      g.moveTo(x, top);
      g.lineTo(x, H);
      g.stroke();
      g.globalAlpha = 1;
    };
    /* タイル左端にかかる前のラベルも描けるよう 80px ぶん戻って始める（時間表示と同じ）。 */
    const i0 = Math.max(0, Math.floor(stepOfSec(meter, (x0 - 80) / pxPerSec) / major));
    for (let i = i0; secOfStep(meter, i * major) * pxPerSec <= x0 + tw; i++) {
      const step = i * major;
      const x = xAt(step);
      stroke(x, isBarStart(step, meter) ? 4 : isBeatStart(step, meter) ? 18 : 22, 1);
      g.fillStyle = faint;
      g.fillText(barRulerLabel(step, meter), x + 4, 14);
      if (!minor) continue;
      for (let s = step + minor; s < step + major; s += minor) {
        const xx = xAt(s);
        if (xx > width) break;
        stroke(xx, 24, 0.5);
      }
    }
  };

  /** ドラッグ中の仮表示。確定するまで Engine には入れない。 */
  const preview = (from: number, to: number) => {
    const el = band.current;
    if (!el) return;
    const a = Math.min(from, to);
    const b = Math.max(from, to);
    el.style.display = "block";
    el.style.left = `${a * pxPerSec}px`;
    el.style.width = `${(b - a) * pxPerSec}px`;
  };

  /**
   * 仮表示を今の区間（＝React が持っている値）へ戻す。
   * 区間なし → 短すぎる指定 → 区間なし、のように props が変わらない遷移では
   * React が style を書き直さないので、直書きした分は自分で畳む必要がある。
   */
  const restore = () => {
    const el = band.current;
    if (!el) return;
    if (loop) {
      el.style.display = "block";
      el.style.left = `${loop.start * pxPerSec}px`;
      el.style.width = `${(loop.end - loop.start) * pxPerSec}px`;
    } else {
      el.style.display = "none";
    }
  };

  const secAt = (e: ReactPointerEvent, el: HTMLElement) =>
    (e.clientX - el.getBoundingClientRect().left) / pxPerSec;

  return (
    <div
      className="ruler"
      style={{ width }}
      data-testid="ruler"
      onPointerDown={(e) => {
        /* ×（区間の解除）はボタン自身に任せる。 */
        if ((e.target as Element).closest(".loop-x")) return;
        const at = engine.snapTime(secAt(e, e.currentTarget), !e.shiftKey);
        drag.current = { x0: e.clientX, from: at, to: at, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        if (!d.moved && Math.abs(e.clientX - d.x0) < DRAG_PX) return;
        d.moved = true;
        d.to = engine.snapTime(secAt(e, e.currentTarget), !e.shiftKey);
        preview(d.from, d.to);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        if (!d) return;
        e.currentTarget.releasePointerCapture(e.pointerId);
        /* 動いていなければ今までどおりのシーク。区間には触らない。 */
        if (!d.moved) {
          engine.seek(clamp(secAt(e, e.currentTarget), 0, engine.total()));
          return;
        }
        if (!engine.setLoop(d.from, d.to)) restore();
      }}
      onPointerCancel={() => {
        drag.current = null;
        restore();
      }}
    >
      <Tiles width={width} height={H} paint={paint} deps={[width, pxPerSec, themeGen, tempoKey(tempo), sig.num, sig.den, display]} />

      {/* 帯はドラッグ中も出るので、区間が無いときは display:none で置いておく。 */}
      <div
        className="loop-band"
        data-testid="loop-band"
        ref={band}
        style={
          loop
            ? {
                display: "block",
                left: loop.start * pxPerSec,
                width: (loop.end - loop.start) * pxPerSec,
              }
            : { display: "none" }
        }
      >
        {loop && (
          <button
            type="button"
            className="loop-x"
            data-testid="loop-clear"
            title="ループ範囲を解除"
            aria-label="ループ範囲を解除"
            onClick={() => engine.clearLoop()}
          >
            ×
          </button>
        )}
      </div>
    </div>
  );
}
