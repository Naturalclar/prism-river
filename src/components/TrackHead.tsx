import type { CSSProperties } from "react";
import { engine } from "../audio/instance";
import { BUS_COLOR, BUS_IDS, type Snapshot, type TrackView } from "../audio/engine";
import { panLabel } from "../lib/time";
import { semitoneLabel } from "../lib/stretch";

export function TrackHead({
  t,
  fxOpen,
  drumsOpen,
  rollOpen,
  stretchOpen,
  busNames,
}: {
  t: TrackView;
  fxOpen: boolean;
  drumsOpen: boolean;
  rollOpen: boolean;
  stretchOpen: boolean;
  busNames: Snapshot["busNames"];
}) {
  const semitones = t.stretch?.semitones ?? 0;
  return (
    <div
      className={`head${t.selected ? " selected" : ""}`}
      style={{ "--tc": t.color } as CSSProperties}
      data-testid="track-head"
      data-track-id={t.id}
      onClick={(e) => {
        /* S / M / ✕ やスライダーの操作では選択を動かさない。 */
        if ((e.target as Element).closest("button, input")) return;
        engine.select(t.selected ? null : t.id);
      }}
    >
      {/* 名前は 1 行を幅いっぱいに使う（#161）。S / M / FX / 移調 と同じ行に置くと、
          移調ラベルが伸びるたびに名前が削られ「ドラム 1」でも切れていた。
          削除の ✕ だけはこの行の右端に残す——トグル群から離すと押し間違いも減る。 */}
      <div className="head-row head-title">
        {/* 名前はボタンにし、キーボードでもトラックを選べるようにする（#236）。Tab で止まり、
            Enter で選択を切り替える。Space は #151 / #168 の決まりで再生のまま（App.tsx の
            ownsKeys はボタンを Space の持ち主にしない）。畳んだ帯（Rack.tsx の .strip）と同じく
            名前を aria-label、選択を aria-pressed で伝える。見た目は枠のない名前のまま。 */}
        <button
          type="button"
          className="head-name"
          title={t.name}
          aria-label={t.name}
          aria-pressed={t.selected}
          onClick={() => engine.select(t.selected ? null : t.id)}
        >
          {t.name}
        </button>
        <button
          className="tog"
          title="削除"
          aria-label={`${t.name} を削除`}
          style={{ borderColor: "transparent" }}
          onClick={() => engine.remove(t.id)}
        >
          ✕
        </button>
      </div>

      <div className="head-row head-tools">
        <button
          className="tog"
          aria-pressed={t.solo}
          title="ソロ"
          aria-label={`${t.name} をソロ`}
          onClick={() => engine.toggleSolo(t.id)}
        >
          S
        </button>
        <button
          className="tog x"
          aria-pressed={t.mute}
          title="ミュート"
          aria-label={`${t.name} をミュート`}
          onClick={() => engine.toggleMute(t.id)}
        >
          M
        </button>
        <button
          className="tog"
          aria-pressed={fxOpen}
          title="エフェクト (EQ / コンプ)"
          aria-label={`${t.name} のエフェクト`}
          onClick={() => engine.toggleFxPanel(t.id)}
        >
          FX
        </button>
        <button
          className="tog transpose-toggle"
          aria-pressed={stretchOpen}
          title={`移調 ${semitoneLabel(semitones)} 半音・テンポ調整`}
          aria-label={`${t.name} の移調・テンポ`}
          aria-description={`現在 ${semitoneLabel(semitones)} 半音`}
          onClick={() => engine.toggleStretchPanel(t.id)}
        >
          移調{semitones !== 0 && ` ${semitoneLabel(semitones)}`}
        </button>
        {/* ドラムトラックだけ格子を開き直せるようにする（#54）。 */}
        {t.drums && (
          <button
            className="tog"
            aria-pressed={drumsOpen}
            title="ドラムパターン"
            aria-label={`${t.name} のドラム`}
            onClick={() => engine.toggleDrumPanel(t.id)}
          >
            D
          </button>
        )}
        {/* 打ち込みトラックだけロールを開き直せるようにする（#55）。 */}
        {t.roll && (
          <button
            className="tog"
            aria-pressed={rollOpen}
            title="ピアノロール"
            aria-label={`${t.name} のロール`}
            onClick={() => engine.toggleRollPanel(t.id)}
          >
            R
          </button>
        )}
      </div>

      {/* グループバスの割り当て。もう一度押すと外れて Master 直結に戻る。
          名前はユーザーが付ける（#209）。ボタンは幅が狭いので長い名前は省略し、
          全文は title と aria-label に出す。 */}
      <div className="bus-pick" role="group" aria-label={`${t.name} のバス`}>
        {BUS_IDS.map((b) => (
          <button
            key={b}
            className="bus-seg"
            style={{ "--bc": BUS_COLOR[b] } as CSSProperties}
            aria-pressed={t.bus === b}
            title={busNames[b]}
            aria-label={`${t.name} を「${busNames[b]}」へ`}
            data-testid={`bus-${b}`}
            onClick={() => engine.setBus(t.id, t.bus === b ? null : b)}
          >
            <span>{busNames[b]}</span>
          </button>
        ))}
      </div>

      <div className="head-pot">
        <span>VOL</span>
        <input
          type="range"
          min={0}
          max={1.4}
          step={0.01}
          value={t.vol}
          aria-label={`${t.name} の音量`}
          onChange={(e) => engine.setVol(t.id, e.currentTarget.valueAsNumber)}
        />
        <em>{Math.round(t.vol * 100)}</em>
      </div>

      <div className="head-pot">
        <span>PAN</span>
        <input
          type="range"
          min={-1}
          max={1}
          step={0.02}
          value={t.panv}
          aria-label={`${t.name} のパン`}
          onChange={(e) => engine.setPan(t.id, e.currentTarget.valueAsNumber)}
        />
        <em>{panLabel(t.panv)}</em>
      </div>
    </div>
  );
}
