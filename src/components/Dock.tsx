import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Snapshot } from "../audio/engine";
import { DrumPanel } from "./DrumPanel";
import { FxPanel } from "./FxPanel";
import { RollPanel } from "./RollPanel";
import { StretchPanel } from "./StretchPanel";

type Slot = { testId: string; label: string; target: string | null };

/** ドックに並ぶ順（DOM の順）。target は開いているパネルのトラック ID（閉じていれば null）。 */
function slots(snap: Snapshot): Slot[] {
  const track = (id: string | null) => snap.tracks.find((t) => t.id === id);
  return [
    { testId: "fxpanel", label: "FX", target: track(snap.fxId) ? snap.fxId : null },
    { testId: "drumpanel", label: "ドラム", target: track(snap.drumsId)?.drums ? snap.drumsId : null },
    { testId: "rollpanel", label: "ロール", target: track(snap.rollId)?.roll ? snap.rollId : null },
    { testId: "stretchpanel", label: "移調", target: track(snap.stretchId) ? snap.stretchId : null },
  ];
}

/** ドックの内側の余白（styles.css の .dock の padding と同じ）。 */
const PAD = 8;

/**
 * 編集パネルのドック（#152）。以前は各パネルを position: fixed でタイムラインの上に
 * 浮かせていたため、下のトラックヘッダとクリップを覆い、ロールは FX / ドラムを丸ごと
 * 隠していた。タイムラインと下段の間に並べ、開いた分だけ .stage を縮める。
 * どれが開いているかは Engine のスナップショットが持つので、ここは並べて見せるだけ。
 *
 * パネルは DOM の順（FX → ドラム → ロール → TS）に並ぶので、ドックが横にはみ出すと、
 * いま開いたパネルが見えない右側に置かれ、開いたことが分からない。開いた（または別の
 * トラックへ付け替えた）パネルは、ドックの scrollLeft を直に書いて見える所へ送る。
 * scrollIntoView は縦にページや .reel まで動かしうるので使わない。smooth にもしない
 * （直に書けば動きが無く、reduced motion の設定とも食い違わない）。
 */
export function Dock({ snap }: { snap: Snapshot }) {
  const dock = useRef<HTMLDivElement>(null);
  const list = slots(snap);
  const open = list.filter((s) => s.target !== null);
  const prev = useRef<Slot[]>(list);
  /* はみ出しているか・いま主に見えているパネル。表示だけの状態（オーディオに関わらない）。 */
  const [view, setView] = useState({ overflow: false, current: "" });

  const key = list.map((s) => s.target ?? "-").join("|");
  useLayoutEffect(() => {
    const before = prev.current;
    const now = slots(snap);
    prev.current = now;
    const el = dock.current;
    if (!el) return;
    /* 新しく開いたものを優先。開いたものが無く、付け替えが1枚だけならそれを見せる
       （選択の変更で全部が一斉に付け替わったときは、いまの位置を動かさない）。 */
    const opened = now.filter((s, i) => s.target !== null && before[i].target === null);
    const moved = now.filter((s, i) => s.target !== null && before[i].target !== null && before[i].target !== s.target);
    const to = opened.at(-1) ?? (moved.length === 1 ? moved[0] : undefined);
    if (to) reveal(el, to.testId);
    setView((v) => same(v, measure(el)));
    // key がスナップショットの開閉・付け替えの要約。snap 全体では毎描画走ってしまう。
    // oxlint-disable-next-line exhaustive-deps
  }, [key]);

  useEffect(() => {
    const el = dock.current;
    if (!el) return;
    const update = () => setView((v) => same(v, measure(el)));
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, []);

  return (
    <>
      <div className="dock" data-testid="dock" ref={dock}>
        <FxPanel snap={snap} />
        <DrumPanel snap={snap} />
        <RollPanel snap={snap} />
        <StretchPanel snap={snap} />
      </div>
      {/* はみ出しているとき、何枚開いていて今どれを見ているかの手がかり（#152）。
          狭い画面では1枚ずつ送る作りで、スクロールバーも（オーバーレイで）見えないため。 */}
      {view.overflow && open.length > 1 && (
        <nav className="dock-nav" aria-label="開いているパネル" data-testid="dock-nav">
          {open.map((s, i) => (
            <button
              key={s.testId}
              className="tog"
              aria-current={view.current === s.testId ? "true" : undefined}
              aria-label={`${s.label} パネルへ（${i + 1} / ${open.length}）`}
              onClick={() => {
                const el = dock.current;
                if (el) reveal(el, s.testId);
              }}
            >
              {s.label}
            </button>
          ))}
          <span className="dock-count" aria-hidden="true">
            {Math.max(1, open.findIndex((s) => s.testId === view.current) + 1)} / {open.length}
          </span>
        </nav>
      )}
    </>
  );
}

/** パネルがドックの中で丸ごと見えるよう scrollLeft を最小限だけ動かす。入りきらない幅なら左端を揃える。 */
function reveal(el: HTMLElement, testId: string) {
  const panel = el.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (!panel) return;
  const d = el.getBoundingClientRect();
  const p = panel.getBoundingClientRect();
  const left = p.left - d.left + el.scrollLeft - PAD;
  const right = p.right - d.left + el.scrollLeft + PAD;
  if (left < el.scrollLeft || right - left > el.clientWidth) el.scrollLeft = left;
  else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth;
}

/** はみ出しの有無と、見えている幅がいちばん大きいパネル。 */
function measure(el: HTMLElement) {
  const d = el.getBoundingClientRect();
  let current = "";
  let best = 0;
  for (const p of el.querySelectorAll<HTMLElement>(":scope > [data-testid]")) {
    const r = p.getBoundingClientRect();
    const seen = Math.min(r.right, d.right) - Math.max(r.left, d.left);
    if (seen > best) {
      best = seen;
      current = p.dataset.testid ?? "";
    }
  }
  return { overflow: el.scrollWidth > el.clientWidth + 1, current };
}

/** 変わっていなければ前の値を返し、スクロールのたびの再描画を避ける。 */
function same(a: { overflow: boolean; current: string }, b: { overflow: boolean; current: string }) {
  return a.overflow === b.overflow && a.current === b.current ? a : b;
}
