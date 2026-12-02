import { useEffect, useRef, type CSSProperties } from "react";
import { engine } from "../audio/instance";
import { grReading, nextCompActive } from "../lib/fx";
import { BUS_COLOR, BUS_IDS, type Snapshot, type TrackView } from "../audio/engine";
import { panLabel } from "../lib/time";
import { semitoneLabel } from "../lib/stretch";
import { TrackMeter } from "./LevelMeter";
import { TrackName } from "./TrackName";
import { startTrackDrag } from "./trackDrag";

export function TrackHead({
  t,
  fxOpen,
  drumsOpen,
  rollOpen,
  stretchOpen,
  busNames,
  renaming,
  onRename,
  projectGen,
}: {
  t: TrackView;
  fxOpen: boolean;
  drumsOpen: boolean;
  rollOpen: boolean;
  stretchOpen: boolean;
  busNames: Snapshot["busNames"];
  /** このトラックを改名中か（#253）。どのトラックかは App が持つ。 */
  renaming: boolean;
  onRename: (on: boolean) => void;
  projectGen: number;
}) {
  const semitones = t.stretch?.semitones ?? 0;
  const fxButton = useRef<HTMLButtonElement>(null);
  const id = t.id;

  /* コンプが効いている間だけ FX ボタンに印を点ける（#247）。ヘッダの行は詰まっている
     （#241 / #242 が VOL / PAN の行に手を入れる）ので、要素は足さずにボタンの見た目で表す。
     ゲインリダクションは毎フレーム変わるので、メーターと同じく onFrame で DOM を直に書く。
     点ける / 消すのしきい値は分けてある（nextCompActive。-0.5dB 前後での点滅を防ぐ）。
     支援技術には aria-description で伝えるが、こちらは状態が ANNOUNCE_MS 続いてから
     書き換える（GR が揺れるたびに読み上げが割り込まないように）。タイマーで書くのは、
     停止すると onFrame が来なくなり、フレームを数える作りだと「効いています」が残るため。 */
  useEffect(() => {
    const ANNOUNCE_MS = 400;
    let active = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = engine.onFrame(() => {
      const next = nextCompActive(active, grReading(engine.compReduction({ kind: "track", id })).db);
      if (next === active) return;
      active = next;
      const el = fxButton.current;
      el?.toggleAttribute("data-comp-active", active);
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (active) el?.setAttribute("aria-description", "コンプが効いています");
        else el?.removeAttribute("aria-description");
      }, ANNOUNCE_MS);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [id]);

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
      {/* 並べ替えのつかみ所（#254）。左端の色の帯を上下にドラッグする。名前・ボタン・
          スライダーより前に置き、重なる所では後ろの部品の当たり判定が勝つようにしてある。
          ボタンにはしない: 幅 10px では 24px の判定が取れず、同じ操作はキーボード
          （Alt+↑ / Alt+↓）と右クリックメニューにある。読み上げにも出さない。 */}
      <div
        className="head-grip"
        data-testid="track-grip"
        aria-hidden="true"
        title="上下にドラッグで並べ替え（Alt+↑ / Alt+↓）"
        onPointerDown={(e) => startTrackDrag(e, t.id)}
      />
      {/* 名前は 1 行を幅いっぱいに使う（#161）。S / M / FX / 移調 と同じ行に置くと、
          移調ラベルが伸びるたびに名前が削られ「ドラム 1」でも切れていた。
          削除の ✕ だけはこの行の右端に残す——トグル群から離すと押し間違いも減る。 */}
      <div className="head-row head-title">
        {/* 名前はトラックを選ぶボタン（#236）で、ダブルクリック / 選択中の Enter で
            その場の入力欄になる（#253）。中身は TrackName.tsx。 */}
        <TrackName
          id={t.id}
          name={t.name}
          selected={t.selected}
          editing={renaming}
          onEdit={onRename}
          projectGen={projectGen}
        />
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
          ref={fxButton}
          className="tog fx-toggle"
          aria-pressed={fxOpen}
          title="エフェクト (EQ / コンプ)。コンプが効いている間は枠が点く"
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
      <div className="head-bus">
        {/* ドラム / 打ち込みの作り直しに失敗し、今のテンポ・拍子に合わない音のまま（#271）。押すと
            もう一度作り直す。ボタン行は「移調 +12」と D / R で右端の ✕ の判定まで埋まるので、
            バスの行の頭に置く。文言を入れるとバスの 3 ボタンが詰まって名前が「バ…」に切れるので、
            見た目は ⚠ だけ（--danger の塗り）にし、何のボタンかは aria-label / title で伝える。 */}
        {t.stale && <StaleRetry id={t.id} name={t.name} />}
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
        {/* 出口（pan の後ろ）のレベル（#242）。帯はヘッダの右端に縦に出る。 */}
        <TrackMeter id={t.id} name={t.name} />
      </div>
    </div>
  );
}

/**
 * 作り直せていないトラックの印と、押すと作り直すボタン（#271）。ヘッダと、畳んだヘッダ列の帯
 * （Rack.tsx）の両方に出す。書き出しを止めたときの文が「⚠（作り直す）」を指すので、どちらの
 * 表示でも同じ見た目・同じ名前にする。
 */
export function StaleRetry({ id, name }: { id: string; name: string }) {
  return (
    <button
      type="button"
      className="stale-retry"
      data-testid="stale-retry"
      title="作り直しに失敗したため、今のテンポ・拍子に合わない音のままです。押すと今のテンポ・拍子で作り直します"
      aria-label={`${name} を今のテンポ・拍子で作り直す`}
      aria-description="作り直しに失敗し、今のテンポ・拍子に合わない音のままです"
      onClick={() => engine.retryPattern(id)}
    >
      <span aria-hidden="true">⚠</span>
    </button>
  );
}
