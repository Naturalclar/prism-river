import type { CSSProperties } from "react";
import { engine } from "../audio/instance";
import type { Snapshot } from "../audio/engine";
import {
  BARS_MIN,
  DRUM_VOICES,
  PRESET_LABEL,
  VOICE_LABEL,
  isUnrolled,
  patternBarsMax,
  presetIdsFor,
  storedBars,
} from "../lib/drums";
import { groupStepsOf, timeSigLabel } from "../lib/grid";

/**
 * ドラムの格子（#54）。押すたびにパターンを作り直してトラックを差し替えるので、
 * 見えている格子がそのまま鳴っているものになる。
 *
 * 列数と区切りはプロジェクトの拍子に従う（#219）。ふつうは 1 小節ぶんの列を小節数だけ
 * 繰り返す。拍子を変えて小節の区切りが打点とずれたパターンは、全小節を横に並べる
 * （`lib/drums.ts` の冒頭）。小節の頭（`.bar`）と拍の頭（`.beat`）に印を付ける。
 * 6/8 のような複合拍子は 8 分 3 つごと（3 + 3）にまとめる。
 */
export function DrumPanel({ snap }: { snap: Snapshot }) {
  const t = snap.tracks.find((x) => x.id === snap.drumsId);
  if (!t?.drums) return null;
  const p = t.drums;
  const group = groupStepsOf(snap.timeSig);
  const presets = presetIdsFor(snap.timeSig);
  const cell = (i: number) =>
    `${i % p.stepsPerBar === 0 ? " bar" : ""}${i % p.stepsPerBar % group === 0 ? " beat" : ""}`;

  return (
    <div className="drumpanel" data-testid="drumpanel">
      <div className="fx-top panel-head">
        <b style={{ "--tc": t.color } as CSSProperties} title={t.name}>{t.name}</b>
        <span>Drums</span>
        <button
          className="tog"
          aria-label="ドラムを閉じる"
          onClick={() => engine.toggleDrumPanel(t.id)}
        >
          ✕
        </button>
      </div>

      <div className="drum-grid">
        {DRUM_VOICES.map((voice) => (
          <div className="drum-row" key={voice}>
            <span className="drum-name">{VOICE_LABEL[voice]}</span>
            {p.hits[voice].map((on, i) => (
              <button
                /* 格子の位置が識別子なので index を key にしてよい（並び替わらない）。 */
                key={i}
                className={`drum-step${on ? " on" : ""}${cell(i)}`}
                aria-pressed={on}
                data-testid={`drum-${voice}-${i}`}
                aria-label={`${VOICE_LABEL[voice]} ${i + 1}`}
                onClick={() => engine.toggleDrumStep(t.id, voice, i)}
              />
            ))}
          </div>
        ))}
      </div>

      {/* テンポはプロジェクトのもの（#214）。ここでは変えられないので、
          どのテンポで鳴っているかだけを見せる。変えるのは上の LCD とテンポのレーン（#216）。 */}
      <small className="drum-note" data-testid="drum-tempo">
        {snap.tempoMap.length > 1
          ? "テンポトラックに従う（置いた位置のテンポで鳴る）"
          : `${snap.bpm} BPM（プロジェクトのテンポ）`}
      </small>

      <div className="head-pot">
        <span>小節</span>
        <input
          type="range"
          min={BARS_MIN}
          /* 拍子の変更で 4 小節を超えたパターンは、その長さまで選べる（縮めると戻せない）。 */
          max={patternBarsMax(p)}
          step={1}
          value={p.bars}
          data-testid="drum-bars"
          aria-label={`${t.name} の小節数`}
          onChange={(e) => engine.setDrumBars(t.id, e.currentTarget.valueAsNumber)}
        />
        <em>{p.bars}</em>
      </div>

      {/* 小節数を減らして格子の外へ出た打点は、消さずに取ってある。見えないので、あることを伝える。 */}
      {p.kept && (
        <small className="drum-note" data-testid="drum-kept">
          {storedBars(p) > p.bars
            ? `この先 ${storedBars(p) - p.bars} 小節ぶんの打点を取ってあります（小節数を戻すと出ます。プリセット / クリアで捨てます）。`
            : "格子の先の打点を取ってあります（減らしたときの拍子に戻して小節数を戻すと出ます。プリセット / クリアで捨てます）。"}
        </small>
      )}

      <div className="drum-presets">
        {presets.map((id) => (
          <button
            className="ghost"
            key={id}
            data-testid={`drum-preset-${id}`}
            onClick={() => engine.applyDrumPreset(t.id, id)}
          >
            {PRESET_LABEL[id]}
          </button>
        ))}
      </div>

      <small className="drum-note">
        {timeSigLabel(snap.timeSig)}・{p.stepsPerBar}ステップ＝1小節。
        {isUnrolled(p)
          ? "拍子を変えたので、打点は元の位置のまま全小節を並べている。"
          : "この 1 小節を小節数だけ繰り返す。"}
        {presets.length === 1 && "この拍子のプリセットは無い。"}
        パターンを変えるとトリムとフェードは掛け直しになる。
      </small>
    </div>
  );
}
