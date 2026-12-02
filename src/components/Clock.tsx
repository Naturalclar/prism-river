import { useEffect, useRef } from "react";
import { engine } from "../audio/instance";
import { formatBars, meterOf, type TimeDisplay } from "../lib/bars";
import { formatTime } from "../lib/time";
import { Tempo } from "./Tempo";

/**
 * 現在位置と全長、プロジェクトのテンポ（#210）。Logic Pro の LCD に当たる。
 *
 * 位置と全長は毎フレーム動くので React の state は経由せず、textContent を直に
 * 書き換える。テンポと表示の種類は編集したときしか変わらないので props で受ける。
 *
 * 右の列にテンポ（上）と全長（下）を重ねる。横に並べると Deck が 1280px 幅で
 * 1段に収まらない（#160）。全長を位置の横から下段へ移した分で、テンポを足しても
 * 幅は増えない。
 *
 * 位置の数字そのものが「小節 / 時間」の切り替えボタン（#211）。Logic の LCD と同じで、
 * 切り替え用の部品を別に置かないので Deck の幅は増えない。小節表示のときは
 * `小節.拍.16分`（`17.1.1`）。全長はどちらの表示でも時間のまま——全長を位置の形
 * （`/ 17.1.1`）で書くと「16 小節ぶん」なのか「17 小節目」なのか読み違えるうえ、
 * 小節表示のあいだも秒の手がかりが 1 つ残る。
 */
export function Clock({ bpm, display }: { bpm: number; display: TimeDisplay }) {
  const pos = useRef<HTMLButtonElement>(null);
  const len = useRef<HTMLElement>(null);
  const bars = display === "bars";

  useEffect(() => {
    const meter = meterOf(bpm);
    const paint = () => {
      const now = engine.now();
      if (pos.current) pos.current.textContent = bars ? formatBars(now, meter) : formatTime(now);
      if (len.current) len.current.textContent = `/ ${formatTime(engine.total())}`;
    };
    /* 止まっている間はフレームが来ない。テンポや表示を変えたその場で書き直す。 */
    paint();
    return engine.onFrame(paint);
  }, [bpm, bars]);

  return (
    <div className="clock mono">
      <button
        ref={pos}
        type="button"
        className="clock-pos"
        data-testid="clock-pos"
        aria-pressed={bars}
        aria-label="位置を小節・拍で表示"
        title={bars ? "小節.拍.16分（押すと時間表示）" : "分:秒（押すと小節・拍の表示）"}
        onClick={() => engine.setTimeDisplay(bars ? "time" : "bars")}
      >
        {bars ? "1.1.1" : "00:00.00"}
      </button>
      <span className="clock-side">
        <Tempo bpm={bpm} />
        <i ref={len}>/ 00:00.00</i>
      </span>
    </div>
  );
}
