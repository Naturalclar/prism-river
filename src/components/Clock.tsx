import { useEffect, useRef } from "react";
import { engine } from "../audio/instance";
import { formatTime } from "../lib/time";
import { Tempo } from "./Tempo";

/**
 * 現在位置と全長、プロジェクトのテンポ（#210）。Logic Pro の LCD に当たる。
 *
 * 位置と全長は毎フレーム動くので React の state は経由せず、textContent を直に
 * 書き換える。テンポは編集したときしか変わらないので props で受ける。
 *
 * 右の列にテンポ（上）と全長（下）を重ねる。横に並べると Deck が 1280px 幅で
 * 1段に収まらない（#160）。全長を位置の横から下段へ移した分で、テンポを足しても
 * 幅は増えない。
 */
export function Clock({ bpm }: { bpm: number }) {
  const pos = useRef<HTMLElement>(null);
  const len = useRef<HTMLElement>(null);

  useEffect(
    () =>
      engine.onFrame(() => {
        if (pos.current) pos.current.textContent = formatTime(engine.now());
        if (len.current) len.current.textContent = `/ ${formatTime(engine.total())}`;
      }),
    [],
  );

  return (
    <div className="clock mono">
      <b ref={pos} data-testid="clock-pos">
        00:00.00
      </b>
      <span className="clock-side">
        <Tempo bpm={bpm} />
        <i ref={len}>/ 00:00.00</i>
      </span>
    </div>
  );
}
