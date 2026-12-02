import { useEffect, useRef } from "react";
import { engine } from "../audio/instance";
import { formatBars, meterOf, type TimeDisplay } from "../lib/bars";
import type { TimeSig } from "../lib/grid";
import type { TempoMap } from "../lib/tempomap";
import { formatTime } from "../lib/time";
import { Tempo } from "./Tempo";
import { TimeSigKey } from "./TimeSigKey";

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
 * `小節.拍.16分`（`17.1.1`）。読み上げの名前は「位置 ＋ 今の数字」にする——固定の
 * aria-label を付けると数字が読まれなくなる。押すと何が起きるかは説明（title と
 * aria-describedby）の側に置く。全長はどちらの表示でも時間のまま——全長を位置の形
 * （`/ 17.1.1`）で書くと「16 小節ぶん」なのか「17 小節目」なのか読み違えるうえ、
 * 小節表示のあいだも秒の手がかりが 1 つ残る。
 *
 * 拍子（#219）は右の列の下段に置く。左に拍子、右に全長（`4/4   00:04.00`）。上段は
 * テンポと TAP で埋まっていて、下段は全長だけで余っていた。下段は上段が決めた列の幅の
 * 中に収める（LCD を広げない）。位置の `小節.拍.16分` は拍子に従う。
 */
export function Clock({
  bpm,
  tempo,
  sig,
  display,
  tempoLocked,
}: {
  bpm: number;
  /** テンポトラック（#216）。小節表示の位置は区間ごとのテンポで数える。 */
  tempo: TempoMap;
  sig: TimeSig;
  display: TimeDisplay;
  tempoLocked: boolean;
}) {
  const pos = useRef<HTMLButtonElement>(null);
  const len = useRef<HTMLSpanElement>(null);
  const bars = display === "bars";
  const help = bars ? "小節.拍.16分で表示中。押すと時間表示" : "分:秒で表示中。押すと小節・拍の表示";

  useEffect(() => {
    const meter = meterOf(tempo, sig);
    const paint = () => {
      const now = engine.now();
      if (pos.current) pos.current.textContent = bars ? formatBars(now, meter) : formatTime(now);
      if (len.current) len.current.textContent = formatTime(engine.total());
    };
    /* 止まっている間はフレームが来ない。テンポや表示を変えたその場で書き直す。 */
    paint();
    return engine.onFrame(paint);
  }, [tempo, bars, sig]);

  return (
    <div className="clock mono">
      {/* 絶対配置なので LCD の並びと幅には入らない。 */}
      <span id="clock-pos-name" className="clock-sr">
        位置
      </span>
      <span id="clock-pos-help" className="clock-sr">
        {help}
      </span>
      <button
        ref={pos}
        id="clock-pos"
        type="button"
        className="clock-pos"
        data-testid="clock-pos"
        aria-pressed={bars}
        aria-labelledby="clock-pos-name clock-pos"
        aria-describedby="clock-pos-help"
        title={help}
        onClick={() => engine.setTimeDisplay(bars ? "time" : "bars")}
      >
        {bars ? "1.1.1" : "00:00.00"}
      </button>
      <span className="clock-side">
        <Tempo bpm={bpm} tempo={tempo} locked={tempoLocked} />
        <span className="clock-under">
          <TimeSigKey sig={sig} locked={tempoLocked} />
          {/* 全長。「/ 」は読み上げと文字列（`/ 00:04.00`）には残し、画面には出さない:
              拍子と全長を行の左右に分けて置くので区切りは要らず、2 文字ぶんの幅が空く。 */}
          <i>
            <span className="clock-sr">/ </span>
            <span ref={len}>00:00.00</span>
          </i>
        </span>
      </span>
    </div>
  );
}
