import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { MAX_COMPARE_SECONDS } from "../audio/comparison";
import { PitchPanel } from "./PitchPanel";
import { engine } from "../audio/instance";
import type { FxTarget, Snapshot } from "../audio/engine";
import { findFx, FX_RANGES, GR_FLOOR_DB, grReading, type FxItem } from "../lib/fx";

const BANDS = [
  ["low", "LOW"],
  ["mid", "MID"],
  ["high", "HIGH"],
] as const;

/* 並びは Logic の Compressor に寄せる（掛かり方 → 時間 → 戻し）。MAKEUP は最後（#247）。 */
const COMP: readonly {
  key: "threshold" | "ratio" | "knee" | "attack" | "release" | "makeup";
  label: string;
  step: number;
  show: (v: number) => string;
}[] = [
  { key: "threshold", label: "THR", step: 1, show: (v) => `${v} dB` },
  { key: "ratio", label: "RATIO", step: 0.5, show: (v) => `${v}:1` },
  { key: "knee", label: "KNEE", step: 1, show: (v) => `${v} dB` },
  { key: "attack", label: "ATK", step: 0.001, show: (v) => `${Math.round(v * 1000)} ms` },
  { key: "release", label: "REL", step: 0.01, show: (v) => `${Math.round(v * 1000)} ms` },
  { key: "makeup", label: "MAKEUP", step: 0.5, show: (v) => (v > 0 ? `+${v} dB` : "0 dB") },
];

/**
 * ヘッダの FX ボタンで開くトラックエフェクトのパネル。開いている間は
 * 選択トラックに追従する（#79）。パラメータは常設ノードに直結しているので、
 * 再生中でも即座に効く。
 *
 * ここはトラック用の外枠（見出し・A/B 比較・音程・Room）。EQ とコンプの段は
 * `FxChainEditor` が「どの FX の配列を編集するか」を引数で受けて描く（#260）。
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

      <FxChainEditor name={t.name} chain={t.fx.chain} target={{ kind: "track", id: t.id }}>
        <label className="head-pot">
          <span>Room</span>
          <input type="range" min={0} max={1} step={0.01} value={t.fx.room}
            aria-label={`${t.name} のルームリバーブ`} data-testid="fx-room"
            onChange={(e) => engine.setRoom(t.id, e.currentTarget.valueAsNumber)} />
          <em>{Math.round(t.fx.room * 100)}%</em>
        </label>
      </FxChainEditor>
    </div>
  );
}

/**
 * FX の配列 1 本ぶんの編集欄（EQ の段とコンプの段）。対象（`target`）と配列
 * （`chain`）を引数で受けるので、トラック以外（バス #244・マスター #245）の
 * パネルからもそのまま使える。`name` は aria-label に入れる持ち主の名前。
 * `children` は EQ の列の末尾に置く（トラックの Room。配列の外の枝なので外から渡す）。
 *
 * 並べ替え・追加の UI（#248 / #249）が入るまでは、種類ごとに最初の 1 つを
 * 決まった場所に描く。そのため、保存としては読めても画面から触れない配列がある:
 * 空の配列は段が 1 つも出ず（足す手段も無い）、同じ種類が 2 つあると 2 つ目は
 * 鳴っているのに出ない。アプリ自身はどちらも書かない（手で書いた保存だけ）ので、
 * 配列をそのまま並べて描く形にするのは #248 / #249 で。
 * 種類を足したときは、ここに段を足す（型では止まらない。`lib/fx.ts` の冒頭の一覧）。
 */
export function FxChainEditor({ name, chain, target, children }: {
  name: string;
  chain: readonly FxItem[];
  target: FxTarget;
  children?: ReactNode;
}) {
  const eq = findFx(chain, "eq3");
  const comp = findFx(chain, "comp");
  return (
    <>
      {/* EQ と Room／コンプの2列（#152）。ドックで横幅が取れるときは2列に並べて
          パネルを低く保つ（スライダーの行を当たり判定どおり 24px にしても伸びすぎない）。
          狭いときは .fx-cols が1列に戻る（styles.css のコンテナクエリ）。 */}
      <div className="fx-cols">
        <div className="fx-col">
          {eq && BANDS.map(([band, label]) => (
            <div className="head-pot" key={band}>
              <span>{label}</span>
              <input
                type="range"
                min={FX_RANGES.eq3[band][0]}
                max={FX_RANGES.eq3[band][1]}
                step={0.5}
                value={eq.params[band]}
                data-testid={`fx-${band}`}
                aria-label={`${name} の EQ ${label}`}
                onChange={(e) => engine.setFxParam(target, eq.id, band, e.currentTarget.valueAsNumber)}
              />
              <em>{eq.params[band]} dB</em>
            </div>
          ))}

          {children}
        </div>
        {comp && (
          <div className="fx-col">
            <div className="fx-top">
              <button
                className="tog"
                aria-pressed={comp.on}
                data-testid="fx-comp"
                aria-label={`${name} のコンプ`}
                onClick={() => engine.toggleFx(target, comp.id)}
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
                  min={FX_RANGES.comp[c.key][0]}
                  max={FX_RANGES.comp[c.key][1]}
                  step={c.step}
                  value={comp.params[c.key]}
                  disabled={!comp.on}
                  data-testid={`fx-${c.key}`}
                  aria-label={`${name} のコンプ ${c.label}`}
                  onChange={(e) => engine.setFxParam(target, comp.id, c.key, e.currentTarget.valueAsNumber)}
                />
                <em>{c.show(comp.params[c.key])}</em>
              </div>
            ))}

            <GrMeter name={name} target={target} />
          </div>
        )}
      </div>
    </>
  );
}

/**
 * コンプのゲインリダクション（#247）。0〜-20dB の細いメーターと数字。値は毎フレーム
 * 変わるので、ほかのメーターと同じく `engine.onFrame` で DOM を直に書く（React の
 * 再描画に乗せない）。停止中・コンプ OFF は Engine が 0 を返す。
 */
function GrMeter({ name, target }: { name: string; target: FxTarget }) {
  const meter = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLElement>(null);
  const label = useRef<HTMLElement>(null);
  const { kind, id } = target;

  useEffect(() => {
    let last = "";
    const draw = () => {
      const r = grReading(engine.compReduction({ kind, id }));
      /* 表示が変わらないフレームでは DOM に触らない（停止中も onFrame は来る）。 */
      if (r.label === last) return;
      last = r.label;
      if (bar.current) bar.current.style.width = `${r.fill * 100}%`;
      if (label.current) label.current.textContent = r.label;
      meter.current?.setAttribute("aria-valuenow", Math.max(GR_FLOOR_DB, r.db).toFixed(1));
      meter.current?.setAttribute("aria-valuetext", r.label);
    };
    /* 数字と aria-valuenow は React に持たせず、ここだけが書く（最初の 1 回もここで）。 */
    draw();
    return engine.onFrame(draw);
  }, [kind, id]);

  return (
    <div className="head-pot fx-gr">
      <span>GR</span>
      <div
        ref={meter}
        className="gr-meter"
        role="meter"
        aria-label={`${name} のコンプのゲインリダクション`}
        aria-valuemin={GR_FLOOR_DB}
        aria-valuemax={0}
        data-testid="fx-gr"
      >
        <i ref={bar} />
      </div>
      <em ref={label} data-testid="fx-gr-value" />
    </div>
  );
}
