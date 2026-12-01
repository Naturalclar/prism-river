import { useEffect, useRef, useState, type CSSProperties } from "react";
import { GroupPitch } from "./GroupPitch";
import { engine } from "../audio/instance";
import type { Snapshot } from "../audio/engine";
import {
  NO_STRETCH,
  SEMITONE_MAX,
  SEMITONE_MIN,
  semitoneLabel,
  TEMPO_MAX,
  TEMPO_MIN,
  type StretchParams,
} from "../lib/stretch";

/** よく使う倍率。練習用に遅くするのが主な用途なので、遅い側を厚めに置く。 */
const TEMPO_PRESETS = [0.5, 0.75, 0.9, 1, 1.25, 1.5];

export function StretchPanel({ snap }: { snap: Snapshot }) {
  const [resetCount, setResetCount] = useState(0);
  const t = snap.tracks.find((x) => x.id === snap.stretchId);
  if (!t) return null;

  const cur: StretchParams = t.stretch ?? NO_STRETCH;
  const set = (p: Partial<StretchParams>) => void engine.setStretch(t.id, { ...cur, ...p });

  return (
    <div className="fxpanel stretchpanel" data-testid="stretchpanel">
      <div className="fx-top panel-head">
        <b style={{ "--tc": t.color } as CSSProperties} title={t.name}>{t.name}</b>
        <span>移調・テンポ</span>
        <button
          className="tog"
          aria-label="ストレッチを閉じる"
          onClick={() => engine.toggleStretchPanel(t.id)}
        >
          ✕
        </button>
      </div>

      <div className="head-pot">
        <span>TEMPO</span>
        <input
          type="range"
          min={TEMPO_MIN}
          max={TEMPO_MAX}
          step={0.05}
          value={cur.tempo}
          disabled={t.stretching}
          data-testid="stretch-tempo"
          aria-label={`${t.name} のテンポ`}
          onChange={(e) => set({ tempo: e.currentTarget.valueAsNumber })}
        />
        <em data-testid="stretch-tempo-val">{cur.tempo.toFixed(2)}x</em>
      </div>

      <div className="seg-row" role="group" aria-label={`${t.name} のテンポプリセット`}>
        {TEMPO_PRESETS.map((v) => (
          <button
            key={v}
            className="ghost"
            aria-pressed={cur.tempo === v}
            disabled={t.stretching}
            data-testid={`stretch-tempo-${v}`}
            onClick={() => set({ tempo: v })}
          >
            {v}x
          </button>
        ))}
      </div>

      <PitchControls key={`${t.id}/${cur.tempo}/${cur.semitones}/${resetCount}`} id={t.id} current={cur} busy={t.stretching} />
      <div className="seg-row">
        <button
          className="ghost"
          disabled={t.stretching}
          data-testid="stretch-reset"
          onClick={() => {
            setResetCount(count => count + 1);
            set(NO_STRETCH);
          }}
        >
          等倍に戻す
        </button>
        {/* 掛け直しは尺に比例して時間がかかる。押せない理由が分かるようにする。 */}
        <span className="fx-note">{t.stretching ? "計算中…" : "テンポとピッチは独立"}</span>
      </div>
      <GroupPitch tracks={snap.tracks} />
    </div>
  );
}

function PitchControls({ id, current, busy }: { id: string; current: StretchParams; busy: boolean }) {
  const [value, setValue] = useState(current.semitones);
  const [message, setMessage] = useState("");
  const request = useRef(0);
  const side = engine.sideForPlan(`track-pitch-${id}`);
  useEffect(() => () => {
    request.current++;
    engine.stopTrackPitchPreview(id);
  }, [id]);

  function choose(next: number) {
    const sequence = ++request.current;
    setValue(next);
    setMessage("");
    void engine.previewTrackPitch(id, next).catch(error => {
      if (sequence === request.current) setMessage(error instanceof Error ? error.message : String(error));
    });
  }

  function apply() {
    engine.stopTrackPitchPreview(id);
    void engine.setStretch(id, { ...current, semitones: value });
  }

  return <div className="pitch-controls">
    <div className="pitch-stepper">
      <button className="ghost" aria-label="1半音下げる" disabled={busy || value <= SEMITONE_MIN} onClick={() => choose(value - 1)}>−</button>
      <strong>候補 <span data-testid="stretch-pitch-val">{semitoneLabel(value)} 半音</span></strong>
      <button className="ghost" aria-label="1半音上げる" disabled={busy || value >= SEMITONE_MAX} onClick={() => choose(value + 1)}>＋</button>
    </div>
    <input type="range" min={SEMITONE_MIN} max={SEMITONE_MAX} step={1} value={value} disabled={busy}
      data-testid="stretch-pitch" aria-label="移調の候補" aria-valuetext={`${semitoneLabel(value)} 半音`}
      onChange={e => choose(e.currentTarget.valueAsNumber)} />
    <div className="fx-note" role="status">適用中 {semitoneLabel(current.semitones)} 半音
      {side === "preparing" && " ・ 試聴を準備中…"}
      {side === "B" && ` ・ 試聴中 ${semitoneLabel(value)} 半音`}
      {side === "A" && " ・ 適用済みの音を試聴中"}
      {message && ` ・ ${message}`}
    </div>
    <div className="seg-row">
      <button className="ghost" disabled={busy || value === current.semitones} onClick={apply}>このキーを適用</button>
      <button className="ghost" disabled={busy} onClick={() => side ? engine.stopTrackPitchPreview(id) : choose(value)}>
        {side ? "試聴を停止" : "候補を試聴"}
      </button>
      <button className="ghost" disabled={side !== "A" && side !== "B"}
        onClick={() => engine.switchComparison(side === "A" ? "B" : "A")}>
        {side === "A" ? "候補を聴く" : "適用済みの音を聴く"}
      </button>
      <button className="ghost" disabled={busy || value === 0} onClick={() => choose(0)}>移調を0に戻す</button>
    </div>
  </div>;
}
