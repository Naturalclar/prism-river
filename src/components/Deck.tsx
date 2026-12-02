import { useRef, type CSSProperties } from "react";
import { engine } from "../audio/instance";
import { BUS_COLOR, BUS_IDS, type Snapshot } from "../audio/engine";
import type { SaveBlock } from "../lib/store";
import { BusName } from "./BusName";
import { Clock } from "./Clock";
import { DeckMenu } from "./DeckMenu";
import { BusMeter, MasterMeter } from "./LevelMeter";
import { DbField, GainSlider } from "./Fader";
import { MetronomeKey } from "./MetronomeKey";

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
  /**
   * 端末内の保存を確かめられなかったとき（#273）。null でなければ自動保存は止まっている。
   * 保存が使える環境（`nostore` 以外）なら、書き出す / 捨てるの2つを出す。
   */
  unreadable: SaveBlock | null;
  onSave: () => void;
  onRestore: () => void;
  onDiscard: () => void;
  onNew: () => void;
  onToggleAuto: () => void;
  onExportUnreadable: () => void;
  onDiscardUnreadable: () => void;
};

export function Deck({
  snap,
  savedAt,
  storeBusy,
  auto,
  unreadable,
  onSave,
  onRestore,
  onDiscard,
  onNew,
  onToggleAuto,
  onExportUnreadable,
  onDiscardUnreadable,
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
        {/* トラックが無くても押せる: 最初の 1 本を録るときにこそ要る（#213）。 */}
        <MetronomeKey on={snap.metronome} vol={snap.metronomeVol} />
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

      <Clock bpm={snap.bpm} tempo={snap.tempoMap} sig={snap.timeSig} display={snap.timeDisplay} tempoLocked={snap.tempoLocked} />

      {/* dB の数字はラベル「Master」の下の段に置く（#241）。横に並べると Deck が伸びて 1 段に
          収まらず、メーター（#242）の上はピークの数字で埋まっている。 */}
      <div className="pot master-pot">
        <label htmlFor="mVol">Master</label>
        <DbField gain={snap.masterVol} label="Master のフェーダー（dB）" testId="master-db" onChange={(v) => engine.setMaster(v)} />
        <GainSlider id="mVol" gain={snap.masterVol} label="Master の音量" onChange={(v) => engine.setMaster(v)} />
        <MasterMeter />
      </div>

      {/* バスのサブミックス音量。トラック側の割り当てはヘッダのバス名のボタン。
          名前はユーザーが付け、ここで押して改名する（#209）。名前はフェーダーの上の段に
          置く——横に並べると名前の長さだけ Deck が伸び、1段に収まらなくなる（#195）。 */}
      <div className="pot buses">
        <label>Bus</label>
        {BUS_IDS.map((b) => (
          <div className="buspot" key={b} style={{ "--bc": BUS_COLOR[b] } as CSSProperties}>
            <div className="busname-row">
              <BusName bus={b} name={snap.busNames[b]} projectGen={snap.projectGen} />
            </div>
            {/* バスの出口（busGain の後ろ）のレベル（#242）。名前とフェーダーの間の隙間に重ねる。 */}
            <BusMeter bus={b} />
            <GainSlider
              id={`busvol-${b}`}
              gain={snap.busVol[b]}
              label={`${snap.busNames[b]} の音量`}
              onChange={(v) => engine.setBusVol(b, v)}
            />
            {/* dB の数字は、フェーダーに触れている間（ホバー・フォーカス）だけフェーダーの下に出す（#241）。
                常に出すと 1 本あたり 40px ほど Deck が伸び、1280〜1500 幅で 1 段に収まらない（#195）。 */}
            <DbField
              className="busdb"
              gain={snap.busVol[b]}
              label={`${snap.busNames[b]} のフェーダー（dB）`}
              testId={`busdb-${b}`}
              onChange={(v) => engine.setBusVol(b, v)}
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
          onChange={(e) => engine.setPxPerSec(e.currentTarget.valueAsNumber)}
        />
      </div>

      <div className="spacer" />

      {/* 追加 / 書き出し / プロジェクト の3つにまとめて1段に収める（#160）。
          E2E が文言で項目を探すので、項目の文言は元のボタンに揃えてある。 */}
      <div className="acts">
        <DeckMenu label="追加" testId="menu-add">
          <button
            role="menuitem"
            tabIndex={-1}
            title="音声ファイルのほか、音声つき動画（mp4 / mov / webm 等）や MIDI（.mid）、書き出したプロジェクト（.prism）も取り込める"
            onClick={() => picker.current?.click()}
          >
            音声を追加
          </button>
          <button
            role="menuitem"
            tabIndex={-1}
            title="アプリ内でドラムパターンを作ってトラックにする"
            onClick={() => void engine.addDrums()}
          >
            ドラムを追加
          </button>
          <button
            role="menuitem"
            tabIndex={-1}
            title="ピアノロールでノートを打ち込んでトラックにする"
            onClick={() => void engine.addRoll()}
          >
            打ち込みを追加
          </button>
        </DeckMenu>
        {/* 書き出し中・試聴中は閉じたボタンにも出す。どの形式かは項目側の文言
            （「webm 書き出し中 …」等）で分かる。ボタンの文言を「書き出し」と1文字しか
            違えないのは、幅が変わると書き出しのたびに Deck が折り返すから（#160）。 */}
        <DeckMenu
          label={snap.webmBusy || snap.mp3Busy ? "書き出し中" : snap.auditioning ? "試聴中" : "書き出し"}
          testId="menu-export"
        >
          {/* 形式を名前に出す。以前の「ミックスを書き出す」だけ WAV と分からなかった。 */}
          <button role="menuitem" tabIndex={-1} disabled={idle || snap.exporting} onClick={() => void engine.bounce()}>
            WAV で書き出す
          </button>
          {/* ループ範囲が無いときも項目は残して無効にする。出たり消えたりすると
              他の項目の位置が動く（#160）。 */}
          <button
            role="menuitem"
            tabIndex={-1}
            disabled={idle || snap.exporting || !snap.loop}
            title={snap.loop ? undefined : "ループ範囲を選ぶと書き出せる"}
            onClick={() => void engine.bounce("selection")}
          >
            選択範囲を WAV で書き出す
            {snap.loop && `（${snap.loop.start.toFixed(2)}–${snap.loop.end.toFixed(2)} 秒）`}
          </button>
          <button
            role="menuitem"
            tabIndex={-1}
            disabled={idle || snap.exporting}
            title="実時間で再生しながら録るので、ミックスの長さぶん時間がかかる"
            onClick={() => void engine.bounceWebm()}
          >
            {snap.webmBusy ? "webm 書き出し中 …" : "webm で書き出す"}
          </button>
          <button
            role="menuitem"
            tabIndex={-1}
            disabled={idle || snap.exporting}
            title="WASM（LAME）でオフラインエンコードする。実時間はかからない"
            onClick={() => void engine.bounceMp3()}
          >
            {snap.mp3Busy ? "MP3 書き出し中 …" : "MP3 で書き出す"}
          </button>
          {/* 書き出さずに測るだけ（#243）。測るのは書き出しと同じレンダー結果なので
              書き出しの並びに置く——Deck 本体にボタンを足すと 1 段に収まらなくなる（#160）。
              結果はログに出る。 */}
          <div className="ctx-sep" role="separator" />
          <button
            role="menuitem"
            tabIndex={-1}
            disabled={idle || snap.exporting}
            title="書き出さずに、ミックスのラウドネス（Integrated LUFS）とトゥルーピーク（dBTP）を測ってログに出す"
            onClick={() => void engine.measureLoudness()}
          >
            {snap.loudBusy ? "ラウドネスを測定中 …" : "ラウドネスを測る"}
          </button>
          {/* 試聴も書き出した結果を聴く操作なのでここに置く。書き出すまでは無効のまま
              残し、書き出した瞬間にボタンが増えて Deck が折り返すのを避ける（#160）。
              試聴は再生 / 停止でも止まる。 */}
          <div className="ctx-sep" role="separator" />
          <button role="menuitem" tabIndex={-1} disabled={!snap.hasRender} onClick={() => engine.audition()}>
            {snap.auditioning ? "試聴を止める" : "レンダーを試聴"}
          </button>
        </DeckMenu>
        {/* .prism の書き出し中も、閉じたボタンで分かるようにする（#160）。 */}
        <DeckMenu label={snap.projectBusy ? "書き出し中" : "プロジェクト"} testId="menu-project">
          {/* 編集の履歴（#251）。次に戻る / やり直すものの名前を出す。 */}
          <button
            role="menuitem"
            tabIndex={-1}
            data-testid="undo"
            disabled={snap.undoLabel === null}
            title="Ctrl+Z / ⌘Z"
            onClick={() => engine.undo()}
          >
            {snap.undoLabel === null ? "元に戻す" : `元に戻す: ${snap.undoLabel}`}
          </button>
          <button
            role="menuitem"
            tabIndex={-1}
            data-testid="redo"
            disabled={snap.redoLabel === null}
            title="Shift+Ctrl+Z / Shift+⌘Z / Ctrl+Y"
            onClick={() => engine.redo()}
          >
            {snap.redoLabel === null ? "やり直す" : `やり直す: ${snap.redoLabel}`}
          </button>
          <div className="ctx-sep" role="separator" />
          <button
            role="menuitem"
            tabIndex={-1}
            disabled={storeBusy}
            title="書き出したプロジェクト（.prism）を開く。今のトラックは置き換わる"
            onClick={() => projectPicker.current?.click()}
          >
            プロジェクトを読み込む
          </button>
          {/* 「保存」（端末内）と「書き出す」（ファイル）の違いを title を読まずに分かるように（#160）。 */}
          <button
            role="menuitem"
            tabIndex={-1}
            disabled={idle || storeBusy}
            title="トラック構成と音声をこの端末のブラウザ内に保存する"
            onClick={onSave}
          >
            プロジェクトを保存（この端末）
          </button>
          <button
            role="menuitem"
            tabIndex={-1}
            disabled={idle || snap.exporting || snap.projectBusy}
            title="トラック構成と音声を1ファイル（.prism・無圧縮 ZIP）に書き出す。別の端末で開いたりバックアップに使える"
            onClick={() => void engine.exportProjectFile()}
          >
            {snap.projectBusy ? "ファイルに書き出し中 …" : "ファイルに書き出す（.prism）"}
          </button>
          {/* 読めなかった保存（#273）があるときだけ出す。中身を直さずにそのまま持ち出す。 */}
          {unreadable !== null && unreadable.kind !== "nostore" && (
            <button
              role="menuitem"
              tabIndex={-1}
              disabled={storeBusy}
              title={`端末内の保存を読めなかった（${unreadable.reason}）。中身を手を加えずに .prism にまとめて書き出す。直ったビルドで開いたり、手で取り出したりできる`}
              onClick={onExportUnreadable}
            >
              読めなかった保存を書き出す（.prism）
            </button>
          )}
          {/* 読めなかった保存があるうちは止めていると分かるように、ON / OFF ではなく
              「停止中」と出し、押せなくする（設定の ON / OFF 自体は変えない・#273）。 */}
          <button
            role="menuitemcheckbox"
            tabIndex={-1}
            aria-checked={auto && unreadable === null}
            data-testid="autosave"
            disabled={unreadable !== null}
            title={
              unreadable?.kind === "nostore"
                ? "この環境では端末内に保存できないので、自動保存を止めている。作業を残すには「ファイルに書き出す（.prism）」"
                : unreadable !== null
                ? "端末内の保存を読めなかったので、上書きしないよう自動保存を止めている。読めなかった保存を書き出すか捨てると戻る"
                : auto
                  ? "編集するたびこの端末のブラウザ内に保存する。リロードしても続きから開く"
                  : "自動保存は切ってある。保存は「プロジェクトを保存（この端末）」を押したときだけ"
            }
            onClick={onToggleAuto}
          >
            自動保存 {unreadable !== null ? "停止中" : auto ? "ON" : "OFF"}
          </button>
          {/* 拍の格子へのスナップ（#212）。プロジェクトではなくこの端末の設定で、
              自動保存の切り替えと同じ並びに置く（Deck 本体には足さない）。 */}
          <button
            role="menuitemcheckbox"
            tabIndex={-1}
            aria-checked={snap.gridSnap}
            data-testid="gridsnap"
            title={
              snap.gridSnap
                ? "クリップの移動・トリム・ループ範囲を、ルーラーの小節・拍の線に吸着させる（細かさはズームで変わる）。Shift を押している間は吸着しない"
                : "拍の格子への吸着は切ってある。他のクリップの端と 0 秒には今までどおり吸着する"
            }
            onClick={() => engine.setGridSnap(!snap.gridSnap)}
          >
            拍にスナップ {snap.gridSnap ? "ON" : "OFF"}
          </button>
          {/* テンポのレーン（#216）。ルーラーの下に開く。Deck 本体には足さない（幅が無い）。 */}
          <button
            role="menuitemcheckbox"
            tabIndex={-1}
            aria-checked={snap.tempoLane}
            data-testid="tempolane"
            title="ルーラーの下にテンポのレーンを出す。曲の途中でテンポを変える点を足したり動かしたりできる"
            onClick={() => engine.toggleTempoLane()}
          >
            テンポのレーン {snap.tempoLane ? "ON" : "OFF"}
          </button>
          <button
            role="menuitem"
            tabIndex={-1}
            data-testid="tempo-add"
            disabled={snap.tempoLocked}
            title={
              snap.tempoLocked
                ? "録音中はテンポを変えられません（録音を止めてから変えてください）"
                : "再生位置（拍に吸着）にテンポの点を足す。テンポは今のまま。レーンが閉じていれば開く"
            }
            onClick={() => engine.addTempoPointAtPlayhead()}
          >
            再生位置にテンポの点を足す
          </button>
          {savedAt !== null && idle && (
            <button role="menuitem" tabIndex={-1} disabled={storeBusy} onClick={onRestore}>
              前回を復元
            </button>
          )}
          {/* 今のトラックや保存データを消す2つは、区切り線の下に離す（#160）。 */}
          <div className="ctx-sep" role="separator" />
          <button
            role="menuitem"
            tabIndex={-1}
            className="danger"
            disabled={(idle && savedAt === null && unreadable === null) || storeBusy}
            title="トラックを全部消してまっさらから始める。端末内の保存データも消える"
            onClick={onNew}
          >
            新規プロジェクト
          </button>
          {savedAt !== null && unreadable === null && (
            <button role="menuitem" tabIndex={-1} className="danger" disabled={storeBusy} onClick={onDiscard}>
              保存データを消す
            </button>
          )}
          {/* 読めなかった保存では「保存データを消す」の代わりに出す。確認つき（#273）。 */}
          {unreadable !== null && unreadable.kind !== "nostore" && (
            <button
              role="menuitem"
              tabIndex={-1}
              className="danger"
              disabled={storeBusy}
              title="読めなかった保存を消して、まっさらから始める。自動保存は元の設定に戻る"
              onClick={onDiscardUnreadable}
            >
              読めなかった保存を捨てて新しく始める
            </button>
          )}
        </DeckMenu>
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
