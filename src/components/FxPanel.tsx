import type { CSSProperties } from "react";
import { MAX_COMPARE_SECONDS } from "../audio/comparison";
import { PitchPanel } from "./PitchPanel";
import { engine } from "../audio/instance";
import type { Snapshot } from "../audio/engine";

const BANDS = [
  ["low", "LOW"],
  ["mid", "MID"],
  ["high", "HIGH"],
] as const;

const COMP: readonly {
  key: "threshold" | "ratio" | "attack" | "release";
  label: string;
  min: number;
  max: number;
  step: number;
  show: (v: number) => string;
}[] = [
  { key: "threshold", label: "THR", min: -60, max: 0, step: 1, show: (v) => `${v} dB` },
  { key: "ratio", label: "RATIO", min: 1, max: 20, step: 0.5, show: (v) => `${v}:1` },
  { key: "attack", label: "ATK", min: 0.001, max: 0.1, step: 0.001, show: (v) => `${Math.round(v * 1000)} ms` },
  { key: "release", label: "REL", min: 0.05, max: 1, step: 0.01, show: (v) => `${Math.round(v * 1000)} ms` },
];

/**
 * ヘッダの FX ボタンで開くトラックエフェクトのパネル。開いている間は
 * 選択トラックに追従する（#79）。パラメータは常設ノードに直結しているので、
 * 再生中でも即座に効く。
 */
export function FxPanel({ snap }: { snap: Snapshot }) {
  const t = snap.tracks.find((x) => x.id === snap.fxId);
  if (!t) return null;

  return (
    <div className="fxpanel" data-testid="fxpanel">
      <div className="fx-top panel-head">
        <b style={{ "--tc": t.color } as CSSProperties} title={t.name}>{t.name}</b>
        <span>EQ / Comp / Room</span>
        <button
          className="tog"
          aria-label="エフェクトを閉じる"
          onClick={() => engine.toggleFxPanel(t.id)}
        >
          ✕
        </button>
      </div>

      <div className="fx-top">
        {snap.fxComparison === null ? (
          <button className="ghost" disabled={!snap.loop || snap.exporting} onClick={() => void engine.compareFx(t.id)}
            title="ルーラーで比較する区間を指定">
            {snap.loop ? `FXをA/B比較（先頭から最大${MAX_COMPARE_SECONDS}秒）` : "A/B比較には範囲を選択"}
          </button>
        ) : (
          <>
            {(["A", "B"] as const).map((side) => (
              <button key={side} className="ghost" disabled={snap.fxComparison === "preparing"} aria-pressed={snap.fxComparison === side}
                onClick={() => engine.switchComparison(side)}>{side === "A" ? "A: FXなし" : "B: FXあり"}</button>
            ))}
            <button className="ghost" onClick={() => engine.stopComparison()}>比較を停止</button>
          </>
        )}
      </div>

      <PitchPanel key={`${t.id}:${snap.loop?.start}:${snap.loop?.end}`} id={t.id} available={!!snap.loop} />

      {/* EQ と Room／コンプの2列（#152）。ドックで横幅が取れるときは2列に並べて
          パネルを低く保つ（スライダーの行を当たり判定どおり 24px にしても伸びすぎない）。
          狭いときは .fx-cols が1列に戻る（styles.css のコンテナクエリ）。 */}
      <div className="fx-cols">
        <div className="fx-col">
          {BANDS.map(([band, label]) => (
            <div className="head-pot" key={band}>
              <span>{label}</span>
              <input
                type="range"
                min={-12}
                max={12}
                step={0.5}
                value={t.fx.eq[band]}
                data-testid={`fx-${band}`}
                aria-label={`${t.name} の EQ ${label}`}
                onChange={(e) => engine.setEq(t.id, band, e.currentTarget.valueAsNumber)}
              />
              <em>{t.fx.eq[band]} dB</em>
            </div>
          ))}

          <label className="head-pot">
            <span>Room</span>
            <input type="range" min={0} max={1} step={0.01} value={t.fx.room}
              aria-label={`${t.name} のルームリバーブ`} data-testid="fx-room"
              onChange={(e) => engine.setRoom(t.id, e.currentTarget.valueAsNumber)} />
            <em>{Math.round(t.fx.room * 100)}%</em>
          </label>
        </div>
        <div className="fx-col">
          <div className="fx-top">
            <button
              className="tog"
              aria-pressed={t.fx.comp.on}
              data-testid="fx-comp"
              aria-label={`${t.name} のコンプ`}
              onClick={() => engine.toggleComp(t.id)}
            >
              C
            </button>
            <span>Compressor</span>
          </div>

          {COMP.map((c) => (
            <div className="head-pot" key={c.key}>
              <span>{c.label}</span>
              <input
                type="range"
                min={c.min}
                max={c.max}
                step={c.step}
                value={t.fx.comp[c.key]}
                disabled={!t.fx.comp.on}
                data-testid={`fx-${c.key}`}
                aria-label={`${t.name} のコンプ ${c.label}`}
                onChange={(e) => engine.setComp(t.id, c.key, e.currentTarget.valueAsNumber)}
              />
              <em>{c.show(t.fx.comp[c.key])}</em>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
