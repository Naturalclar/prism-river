import { useRef, type CSSProperties } from "react";
import { engine } from "../audio/instance";
import { BUS_IDS, BUS_INFO, type Snapshot } from "../audio/engine";
import { Clock } from "./Clock";
import { Meters } from "./Meters";

const PLAY = "M3 2l11 6-11 6z";
const PAUSE = "M3 2h4v12H3zM9 2h4v12H9z";

type DeckProps = {
  snap: Snapshot;
  /** 端末内に保存済みプロジェクトがあるときの保存日時。無ければ null。 */
  savedAt: number | null;
  /** 保存・復元・削除の実行中。多重実行を防ぐ。 */
  storeBusy: boolean;
  /** 自動保存（#80）が ON か。 */
  auto: boolean;
  onSave: () => void;
  onRestore: () => void;
  onDiscard: () => void;
  onNew: () => void;
  onToggleAuto: () => void;
};

export function Deck({
  snap,
  savedAt,
  storeBusy,
  auto,
  onSave,
  onRestore,
  onDiscard,
  onNew,
  onToggleAuto,
}: DeckProps) {
  const picker = useRef<HTMLInputElement>(null);
  const projectPicker = useRef<HTMLInputElement>(null);
  const idle = snap.tracks.length === 0;

  return (
    <div className="deck">
      <div className="brand">
        <h1>Prism River</h1>
        <small>Multitrack in the browser</small>
      </div>

      <div className="keys">
        <button
          className={`key${snap.playing ? " lit" : ""}`}
          disabled={idle}
          title="再生 / 一時停止 (Space)"
          aria-label={snap.playing ? "一時停止" : "再生"}
          onClick={() => engine.toggle()}
        >
          <svg viewBox="0 0 16 16">
            <path d={snap.playing ? PAUSE : PLAY} />
          </svg>
        </button>
        <button
          className="key"
          disabled={idle}
          title="停止 (先頭へ戻る)"
          aria-label="停止"
          onClick={() => engine.stop()}
        >
          <svg viewBox="0 0 16 16">
            <path d="M3 3h10v10H3z" />
          </svg>
        </button>
        <button
          className={`key${snap.looping ? " lit" : ""}`}
          disabled={idle}
          title="ループ"
          aria-label="ループ"
          aria-pressed={snap.looping}
          onClick={() => engine.toggleLoop()}
        >
          <svg viewBox="0 0 16 16">
            <path d="M4 4h7v2l3-3-3-3v2H2v5h2V4zm8 8H5v-2l-3 3 3 3v-2h9V9h-2v3z" />
          </svg>
        </button>
        <button
          className={`key${snap.recording ? " rec" : ""}`}
          title={
            snap.recording
              ? snap.recInto
                ? `録音と再生を停止して、${snap.recInto} の新しいテイクにする`
                : "録音と再生を停止してトラックにする"
              : snap.recInto
                ? `${snap.recInto} に録り直す（再生も同時に始まる。別のトラックに録るなら選択を外す）`
                : "マイクから録音（再生も同時に始まる）"
          }
          data-testid="rec"
          aria-label={snap.recording ? "録音を停止" : "マイクから録音"}
          disabled={snap.openingMic}
          aria-pressed={snap.recording}
          onClick={() => engine.toggleRecord()}
        >
          <svg viewBox="0 0 16 16">
            <circle cx="8" cy="8" r="4.5" />
          </svg>
        </button>
        <button
          className={`key${snap.midiRecording ? " rec" : ""}`}
          title={
            snap.midiRecording
              ? "MIDI 録音を停止してトラックにする"
              : "MIDI キーボードから録音（Web MIDI 対応ブラウザのみ）"
          }
          aria-label={snap.midiRecording ? "MIDI 録音を停止" : "MIDI キーボードから録音"}
          disabled={snap.openingMidi}
          aria-pressed={snap.midiRecording}
          onClick={() => engine.toggleMidiRecord()}
        >
          <svg viewBox="0 0 16 16">
            {/* 鍵盤。黒鍵2本を evenodd で抜く。 */}
            <path
              fillRule="evenodd"
              d="M2 3h12v10H2V3zm3.6 1h1v5h-1V4zm3.8 0h1v5h-1V4z"
            />
          </svg>
        </button>
      </div>

      <Clock />

      <div className="pot">
        <label htmlFor="mVol">Master</label>
        <input
          type="range"
          id="mVol"
          min={0}
          max={1.4}
          step={0.01}
          value={snap.masterVol}
          style={{ width: 88 }}
          onChange={(e) => engine.setMaster(e.currentTarget.valueAsNumber)}
        />
        <Meters />
      </div>

      {/* バスのサブミックス音量。トラック側の割り当てはヘッダの 弦/管/鍵盤。 */}
      <div className="pot buses">
        <label>Bus</label>
        {BUS_IDS.map((b) => (
          <div className="buspot" key={b} title={`${BUS_INFO[b].label}バス（${BUS_INFO[b].sister}）`}>
            <span style={{ "--bc": BUS_INFO[b].color } as CSSProperties}>{BUS_INFO[b].label}</span>
            <input
              type="range"
              id={`busvol-${b}`}
              min={0}
              max={1.4}
              step={0.01}
              value={snap.busVol[b]}
              style={{ width: 48 }}
              aria-label={`${BUS_INFO[b].label}バス（${BUS_INFO[b].sister}）の音量`}
              onChange={(e) => engine.setBusVol(b, e.currentTarget.valueAsNumber)}
            />
          </div>
        ))}
      </div>

      <div className="pot">
        <label htmlFor="zoom">Zoom</label>
        <input
          type="range"
          id="zoom"
          min={8}
          max={400}
          step={1}
          value={snap.pxPerSec}
          style={{ width: 76 }}
          onChange={(e) => engine.setPxPerSec(e.currentTarget.valueAsNumber)}
        />
      </div>

      <div className="spacer" />

      <div className="acts">
        <button
          className="ghost"
          title="音声ファイルのほか、音声つき動画（mp4 / mov / webm 等）や MIDI（.mid）、書き出したプロジェクト（.prism）も取り込める"
          onClick={() => picker.current?.click()}
        >
          音声を追加
        </button>
        <button
          className="ghost"
          title="アプリ内でドラムパターンを作ってトラックにする"
          onClick={() => void engine.addDrums()}
        >
          ドラムを追加
        </button>
        <button
          className="ghost"
          title="ピアノロールでノートを打ち込んでトラックにする"
          onClick={() => void engine.addRoll()}
        >
          打ち込みを追加
        </button>
        <button
          className="ghost"
          disabled={idle || snap.exporting}
          onClick={() => void engine.bounce()}
        >
          ミックスを書き出す
        </button>
        {snap.loop && (
          <button className="ghost" disabled={idle || snap.exporting}
            onClick={() => void engine.bounce("selection")}>
            選択範囲をWAVで書き出す（{snap.loop.start.toFixed(2)}–{snap.loop.end.toFixed(2)} 秒）
          </button>
        )}
        <button
          className="ghost"
          disabled={idle || snap.exporting}
          title="実時間で再生しながら録るので、ミックスの長さぶん時間がかかる"
          onClick={() => void engine.bounceWebm()}
        >
          {snap.webmBusy ? "webm 書き出し中 …" : "webm で書き出す"}
        </button>
        <button
          className="ghost"
          disabled={idle || snap.exporting}
          title="WASM（LAME）でオフラインエンコードする。実時間はかからない"
          onClick={() => void engine.bounceMp3()}
        >
          {snap.mp3Busy ? "MP3 書き出し中 …" : "MP3 で書き出す"}
        </button>
        {snap.hasRender && (
          <button className="ghost" onClick={() => engine.audition()}>
            {snap.auditioning ? "試聴を止める" : "レンダーを試聴"}
          </button>
        )}
        <button
          className="ghost"
          disabled={(idle && savedAt === null) || storeBusy}
          title="トラックを全部消してまっさらから始める。端末内の保存データも消える"
          onClick={onNew}
        >
          新規プロジェクト
        </button>
        <button
          className="ghost"
          disabled={storeBusy}
          title="書き出したプロジェクト（.prism）を開く。今のトラックは置き換わる"
          onClick={() => projectPicker.current?.click()}
        >
          プロジェクトを読み込む
        </button>
        <button
          className="ghost"
          disabled={idle || storeBusy}
          title="トラック構成と音声をこの端末のブラウザ内に保存する"
          onClick={onSave}
        >
          プロジェクトを保存
        </button>
        <button
          className="ghost"
          disabled={idle || snap.exporting}
          title="トラック構成と音声を1ファイル（.prism・無圧縮 ZIP）に書き出す。別の端末で開いたりバックアップに使える"
          onClick={() => void engine.exportProjectFile()}
        >
          プロジェクトを書き出す
        </button>
        <button
          className="ghost"
          aria-pressed={auto}
          data-testid="autosave"
          title={
            auto
              ? "編集するたびこの端末のブラウザ内に保存する。リロードしても続きから開く"
              : "自動保存は切ってある。保存は「プロジェクトを保存」を押したときだけ"
          }
          onClick={onToggleAuto}
        >
          自動保存 {auto ? "ON" : "OFF"}
        </button>
        {savedAt !== null && idle && (
          <button className="ghost" disabled={storeBusy} onClick={onRestore}>
            前回を復元
          </button>
        )}
        {savedAt !== null && (
          <button className="ghost" disabled={storeBusy} onClick={onDiscard}>
            保存データを消す
          </button>
        )}
      </div>

      <input
        type="file"
        ref={picker}
        accept="audio/*,video/*,audio/midi,.wav,.mp3,.m4a,.aac,.ogg,.oga,.opus,.flac,.webm,.weba,.mp4,.mov,.m4v,.mkv,.mid,.midi,.prism"
        multiple
        hidden
        data-testid="picker"
        onChange={(e) => {
          const files = e.currentTarget.files;
          if (files) void engine.ingest(files);
          e.currentTarget.value = "";
        }}
      />
      <input
        type="file"
        ref={projectPicker}
        accept=".prism"
        hidden
        data-testid="project-picker"
        onChange={(e) => {
          const files = e.currentTarget.files;
          if (files) void engine.ingest(files);
          e.currentTarget.value = "";
        }}
      />
    </div>
  );
}
