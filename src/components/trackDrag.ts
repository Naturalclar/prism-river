import type { PointerEvent as ReactPointerEvent } from "react";
import { engine } from "../audio/instance";
import { LANE_H } from "../audio/engine";
import { slotAt, slotToIndex } from "../lib/reorder";

/** これより動くまではドラッグと読まない（px）。つかみ所のクリックは選択のまま通す。 */
const DRAG_START = 4;

/** ドラッグの終わりに出る click を捨てる（finish 参照）。 */
function swallow(ev: MouseEvent): void {
  ev.stopPropagation();
  ev.preventDefault();
}

/**
 * トラックヘッダの上下ドラッグでの並べ替え（#254）。つかみ所（`.head-grip`）の
 * pointerdown から呼ぶ。
 *
 * ドラッグ中の表示（つかんでいる行の薄表示・挿入位置の線）は React の state に
 * 持たせず、data 属性を DOM に直に書く——クリップの横ドラッグと同じ作り（README
 * 「作りの前提」）。React が管理していない属性なので、再生中や録音中に来る
 * 再レンダーでも消えない。順番を実際に入れ替えるのは指を離したときの
 * `engine.moveTrack()` 1 回だけ。
 *
 * 行の番号は動かすたびに DOM の並びから数え直す。ドラッグ中に録音が止まって
 * トラックが増えたり、キーで別のトラックが消えたりしても、古い番号で落とさない。
 */
export function startTrackDrag(e: ReactPointerEvent<HTMLElement>, id: string): void {
  /* 主ボタン（左・タッチ・ペン先）だけ。右ボタンはメニューに任せる。 */
  if (e.button !== 0) return;
  const grip = e.currentTarget;
  const head = grip.closest<HTMLElement>(".head");
  const list = head?.parentElement;
  if (!head || !list) return;
  /* 文字の選択やタッチのスクロールを始めさせない。 */
  e.preventDefault();
  const pointerId = e.pointerId;
  const startY = e.clientY;
  let dragging = false;
  /** 落としたときの移動後の番号。null は「動かさない」。 */
  let target: number | null = null;
  let marked: HTMLElement | null = null;

  const mark = (el: HTMLElement | null, where: "before" | "after" | null) => {
    if (marked && marked !== el) delete marked.dataset.drop;
    marked = el;
    if (el && where) el.dataset.drop = where;
    else if (el) delete el.dataset.drop;
  };

  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    if (!dragging) {
      if (Math.abs(ev.clientY - startY) < DRAG_START) return;
      dragging = true;
      head.dataset.dragging = "";
    }
    const heads = [...list.querySelectorAll<HTMLElement>(":scope > .head")];
    const from = heads.indexOf(head);
    if (from < 0) {
      /* つかんでいたトラックが消えた。 */
      target = null;
      mark(null, null);
      return;
    }
    /* 列はレーンと一緒に縦スクロールする（#149）ので、スクロール量を足して中身の座標にする。 */
    const y = ev.clientY - list.getBoundingClientRect().top + list.scrollTop;
    const slot = slotAt(y, LANE_H, heads.length);
    const to = slotToIndex(from, slot, heads.length);
    if (to === from) {
      target = null;
      mark(null, null);
      return;
    }
    target = to;
    /* 線はすき間の下の行の上端に出す。末尾の下だけは最後の行の下端。 */
    if (slot < heads.length) mark(heads[slot], "before");
    else mark(heads[heads.length - 1], "after");
  };

  const finish = (commit: boolean) => {
    grip.removeEventListener("pointermove", move);
    grip.removeEventListener("pointerup", up);
    grip.removeEventListener("pointercancel", cancel);
    grip.removeEventListener("lostpointercapture", cancel);
    removeEventListener("keydown", key, true);
    if (grip.hasPointerCapture(pointerId)) grip.releasePointerCapture(pointerId);
    mark(null, null);
    delete head.dataset.dragging;
    if (!dragging) return;
    /* ドラッグの終わりに出る click を 1 回だけ捨てる。ヘッダの onClick に届くと、
       並べ替えただけで選択が切り替わる。click が出ない終わり方（取り消し）でも
       残らないよう、次のタスクで外す。 */
    addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => removeEventListener("click", swallow, true), 0);
    if (commit && target !== null) engine.moveTrack(id, target);
  };
  const up = (ev: PointerEvent) => {
    if (ev.pointerId === pointerId) finish(true);
  };
  const cancel = (ev: PointerEvent) => {
    if (ev.pointerId === pointerId) finish(false);
  };
  /* Escape でやめる。ドラッグ中だけ横取りし、他のキー（Space の再生など）はそのまま通す。 */
  const key = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape" || !dragging) return;
    ev.preventDefault();
    ev.stopPropagation();
    finish(false);
  };

  /* 捕まえておけば、列の外へ引いても move / up がここへ届く。 */
  grip.setPointerCapture(pointerId);
  grip.addEventListener("pointermove", move);
  grip.addEventListener("pointerup", up);
  grip.addEventListener("pointercancel", cancel);
  grip.addEventListener("lostpointercapture", cancel);
  addEventListener("keydown", key, true);
}
