import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { MAX_COMPARE_SECONDS } from "../audio/comparison";
import { PitchPanel } from "./PitchPanel";
import { engine } from "../audio/instance";
import type { FxTarget, Snapshot } from "../audio/engine";
import {
  bandOn,
  EQ_BANDS,
  EQ_FREQ_RANGE,
  eqBands,
  findFx,
  formatHz,
  FX_RANGES,
  GR_FLOOR_DB,
  grReading,
  LOG_KNOB_STEPS,
  logKnobPos,
  logKnobValue,
  roundKnob,
  type EqBandId,
  type EqParams,
  type FxItem,
  type FxOf,
} from "../lib/fx";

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
  const eq = findFx(chain, "eq");
  const comp = findFx(chain, "comp");
  return (
    <>
      {/* EQ と Room／コンプの2列（#152）。ドックで横幅が取れるときは2列に並べて
          パネルを低く保つ（スライダーの行を当たり判定どおり 24px にしても伸びすぎない）。
          狭いときは .fx-cols が1列に戻る（styles.css のコンテナクエリ）。 */}
      <div className="fx-cols">
        <div className="fx-col">
          {eq && <EqEditor name={name} eq={eq} target={target} />}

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
 * EQ の段（#246）。上に合成の周波数特性のグラフ、その下にバンドのタブ（HPF / LOW / MID1 /
 * MID2 / HIGH / LPF）。つまみは**選んだバンドの分だけ**出す——6 バンド × 3 本を並べると
 * パネルが縦に伸びて、1440×900 でもドックの中でスクロールし始める（#287 で詰めた高さ）。
 * どのバンドを選んでいるかは表示だけの状態なので、Engine ではなくここで持つ。
 * 既定は LOW（#246 より前の EQ の先頭のつまみ）。
 */
function EqEditor({ name, eq, target }: { name: string; eq: FxOf<"eq">; target: FxTarget }) {
  const [sel, setSel] = useState<EqBandId>("low");
  const band = EQ_BANDS.find((b) => b.id === sel) ?? EQ_BANDS[1];
  const p = eq.params as Record<string, number>;
  const on = bandOn(p[`${band.id}On`]);
  const set = (key: string, v: number) => engine.setFxParam(target, eq.id, key, v);
  const label = `${name} の EQ ${band.label}`;
  const freqKey = `${band.id}Freq`;
  const gainKey = `${band.id}Gain`;
  const qKey = `${band.id}Q`;
  const qRange = FX_RANGES.eq.mid1Q;

  return (
    <>
      <EqGraph name={name} params={eq.params} selected={sel} />
      <div className="eq-tabs" role="tablist" aria-label={`${name} の EQ のバンド`}>
        {EQ_BANDS.map((b) => (
          <button
            key={b.id}
            className="eq-tab"
            role="tab"
            aria-selected={b.id === sel}
            data-off={bandOn(p[`${b.id}On`]) ? undefined : ""}
            title={`${b.name}${bandOn(p[`${b.id}On`]) ? "" : "（OFF）"}`}
            data-testid={`fx-band-${b.id}`}
            onClick={() => setSel(b.id)}
          >
            {b.label}
          </button>
        ))}
      </div>
      {/* 選んだバンドの ON / OFF と、そのバンドが持つつまみ。行の数がバンドで変わっても
          下の Room が上下しないよう、.eq-knobs は 3 行ぶんの高さを取る（styles.css）。 */}
      <div className="eq-knobs" role="tabpanel" aria-label={`${label}（${band.name}）`}>
        <div className="head-pot">
          <span>FREQ</span>
          <input
            type="range"
            min={0}
            max={LOG_KNOB_STEPS}
            step={1}
            value={logKnobPos(p[freqKey], EQ_FREQ_RANGE)}
            disabled={!on}
            data-testid="fx-freq"
            aria-label={`${label} FREQ`}
            aria-valuetext={formatHz(p[freqKey])}
            onChange={(e) => set(freqKey, roundKnob(logKnobValue(e.currentTarget.valueAsNumber, EQ_FREQ_RANGE)))}
          />
          <em>{formatHz(p[freqKey])}</em>
          <button
            className="tog eq-on"
            aria-pressed={on}
            data-testid="fx-band-on"
            aria-label={`${label} の ON / OFF`}
            onClick={() => set(`${band.id}On`, on ? 0 : 1)}
          >
            ON
          </button>
        </div>
        {band.gain && (
          <div className="head-pot">
            <span>GAIN</span>
            <input
              type="range"
              min={FX_RANGES.eq.lowGain[0]}
              max={FX_RANGES.eq.lowGain[1]}
              step={0.5}
              value={p[gainKey]}
              disabled={!on}
              data-testid="fx-gain"
              aria-label={`${label} GAIN`}
              onChange={(e) => set(gainKey, e.currentTarget.valueAsNumber)}
            />
            <em>{p[gainKey]} dB</em>
          </div>
        )}
        {band.q && (
          <div className="head-pot">
            <span>Q</span>
            <input
              type="range"
              min={0}
              max={LOG_KNOB_STEPS}
              step={1}
              value={logKnobPos(p[qKey], qRange)}
              disabled={!on}
              data-testid="fx-q"
              aria-label={`${label} Q`}
              aria-valuetext={p[qKey].toFixed(2)}
              onChange={(e) => set(qKey, roundKnob(logKnobValue(e.currentTarget.valueAsNumber, qRange)))}
            />
            <em>{p[qKey].toFixed(2)}</em>
          </div>
        )}
        {!band.gain && <p className="fx-note eq-slope">12 dB/oct</p>}
      </div>
    </>
  );
}

/* グラフの縦軸（dB）と横軸（Hz）。縦はゲインの範囲（±12dB）に少し余白を持たせ、
   ハイパス / ローパスで落ちていく所は下端で切る。 */
const GRAPH_DB = 18;
const GRAPH_GRID_HZ = [100, 1000, 10000];

/**
 * EQ の合成の周波数特性（#246）。横は 20Hz〜20kHz の対数、縦は ±18dB。カーブは鳴らすのと
 * 同じ設定の BiquadFilterNode の `getFrequencyResponse` から（`engine.eqResponse`）。
 * パラメータが変わったとき・幅が変わったとき・テーマが変わったときだけ描き直す
 * （毎フレームは描かない。値はスナップショットから来るので、変わるのは編集のときだけ）。
 * 選んでいるバンドの周波数に縦の印を描く。点のドラッグで動かすのは段 2。
 */
function EqGraph({ name, params, selected }: { name: string; params: EqParams; selected: EqBandId }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  /* スナップショットは emit のたびに配列を写し直すので、中身で比べて描き直しを決める。 */
  const key = JSON.stringify(params);
  const [themeGen, setThemeGen] = useState(0);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    /* 色はテーマ由来なので、切り替わったら描き直す（Ruler と同じ）。 */
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const bump = () => setThemeGen((g) => g + 1);
    mq.addEventListener("change", bump);
    return () => {
      ro.disconnect();
      mq.removeEventListener("change", bump);
    };
  }, []);

  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext("2d");
    if (!el || !g || width <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const h = el.clientHeight;
    el.width = Math.round(width * dpr);
    el.height = Math.round(h * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, h);

    const css = getComputedStyle(el);
    const line = css.getPropertyValue("--line-strong").trim();
    const accent = css.getPropertyValue("--accent").trim();
    const [lo, hi] = EQ_FREQ_RANGE;
    const xOf = (hz: number) => (Math.log(hz / lo) / Math.log(hi / lo)) * width;
    const yOf = (db: number) => h / 2 - (Math.max(-GRAPH_DB, Math.min(GRAPH_DB, db)) / GRAPH_DB) * (h / 2 - 2);

    /* 目盛り: 0dB と ±12dB の横線、100Hz / 1kHz / 10kHz の縦線。 */
    g.strokeStyle = line;
    g.lineWidth = 1;
    for (const [db, alpha] of [[0, 1], [12, 0.5], [-12, 0.5]] as const) {
      g.globalAlpha = alpha;
      g.beginPath();
      g.moveTo(0, Math.round(yOf(db)) + 0.5);
      g.lineTo(width, Math.round(yOf(db)) + 0.5);
      g.stroke();
    }
    g.globalAlpha = 0.5;
    for (const hz of GRAPH_GRID_HZ) {
      g.beginPath();
      g.moveTo(Math.round(xOf(hz)) + 0.5, 0);
      g.lineTo(Math.round(xOf(hz)) + 0.5, h);
      g.stroke();
    }
    g.globalAlpha = 1;

    /* 1px に 1 点。 */
    const n = Math.max(2, Math.round(width));
    const freqs = new Float32Array(n);
    for (let i = 0; i < n; i++) freqs[i] = lo * (hi / lo) ** (i / (n - 1));
    const mag = engine.eqResponse(params, freqs);
    g.strokeStyle = accent;
    g.lineWidth = 1.5;
    g.beginPath();
    for (let i = 0; i < n; i++) {
      const db = mag[i] > 0 ? 20 * Math.log10(mag[i]) : -GRAPH_DB;
      const x = (i / (n - 1)) * width;
      if (i === 0) g.moveTo(x, yOf(db));
      else g.lineTo(x, yOf(db));
    }
    g.stroke();

    /* 選んでいるバンドの周波数の印。OFF のバンドは薄く。 */
    const band = eqBands(params).find((b) => b.id === selected);
    if (band) {
      const x = Math.round(xOf(band.freq)) + 0.5;
      g.strokeStyle = accent;
      g.globalAlpha = band.on ? 0.8 : 0.3;
      g.setLineDash([2, 2]);
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, h);
      g.stroke();
      g.setLineDash([]);
      g.globalAlpha = 1;
    }
    // oxlint-disable-next-line exhaustive-deps -- params は key（中身）で見ている
  }, [key, selected, width, themeGen]);

  return (
    <canvas
      ref={canvas}
      className="eq-graph"
      role="img"
      aria-label={`${name} の EQ の周波数特性`}
      data-testid="fx-eq-graph"
    />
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
