import { useLayoutEffect, useRef } from "react";
import type { Snapshot } from "../audio/engine";
import { engine } from "../audio/instance";

type Cell = { id: string; label: string; value: string; ok?: boolean };

/**
 * 下段のテレメトリ。この数字を出すことがこのツールの主目的なので、
 * UI を作り替えても同等の情報は残すこと。
 *
 * ログはテレメトリの右隣に置いていたが、10セルで約1040px を占めるため
 * 1024px 以下では丸ごと画面外に出て、広い画面でも `…` で切れていた（#150）。
 * 失敗の通知はここにしか出ないので、テレメトリの下に専用の行を設けて折り返す。
 * 最下行にするのは、開いたパネルの位置を旧来（テレメトリに少し重なる高さ）から
 * 上げないため。上に置くと、パネルがその分トラックを余計に覆う。
 */
export function Probe({ snap }: { snap: Snapshot }) {
  const t = snap.telemetry;
  const log = useLogHeight();
  const cells: Cell[] = [
    { id: "sr", label: "Sample rate", value: t.sampleRate },
    { id: "lat", label: "Output latency", value: t.latency },
    { id: "trk", label: "Tracks", value: String(snap.tracks.length) },
    { id: "dec", label: "Decoded", value: t.decoded },
    { id: "ram", label: "RAM (PCM)", value: t.ram },
    { id: "off", label: "Offline render", value: t.offline, ok: t.offlineOk },
    { id: "webm", label: "webm export", value: t.webm, ok: t.webm !== "未実行" },
    { id: "mp3", label: "MP3 encode", value: t.mp3, ok: t.mp3 !== "未実行" },
    { id: "midi", label: "MIDI render", value: t.midi, ok: t.midi !== "未実行" },
    { id: "stretch", label: "Time stretch", value: t.stretch, ok: t.stretch !== "未実行" },
  ];

  return (
    <footer className="foot">
      <dl className="probe">
        {cells.map((c) => (
          <div className="cell" key={c.id}>
            <dt>{c.label}</dt>
            <dd className={c.ok ? "ok" : undefined} data-testid={`probe-${c.id}`}>
              {c.value}
            </dd>
          </div>
        ))}
      </dl>
      {/* 失敗の通知もここに出るので、スクリーンリーダーにも読ませる（#150）。
          role="status" は暗黙で aria-live="polite"。 */}
      <div className="log" role="status" data-testid="log" ref={log}>
        {/* 削除の通知にだけ添える取り消し（#159）。Ctrl+Z / Cmd+Z でも同じ。
            裏の処理の通知が後から来ても取り消しは続くので、削除の通知を残して
            ボタンが何を戻すのかを示す（#192）。文より前に置く: ログは3行で止めて
            残りをスクロールにしているので、後ろに置くと長い通知（自動保存の失敗
            など）に押されて見えない所へ落ち、取り消せることに気づけない。 */}
        {snap.restorable !== null && (
          <span className="log-undo-group">
            {snap.undoNote !== null && (
              <span className="log-undo-note" data-testid="log-undo-note">
                {snap.undoNote}
              </span>
            )}
            <button
              className="log-undo"
              title="Ctrl+Z / ⌘Z"
              aria-label={`${snap.restorable} の削除を元に戻す`}
              onClick={() => engine.restoreRemoved()}
            >
              元に戻す
            </button>
          </span>
        )}
        {snap.message}
      </div>
    </footer>
  );
}

/**
 * ログの行の高さを `--log-h` に書き出す。FX・ドラム・ロールの各パネルは
 * ログの行のすぐ上に fixed で浮かせているが、ログが折り返すと高さが
 * 変わるので、固定値（旧 56px）だとログに被さって読めなくなる（#150）。
 */
function useLogHeight() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const put = () => root.style.setProperty("--log-h", `${el.offsetHeight}px`);
    put();
    const ro = new ResizeObserver(put);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--log-h");
    };
  }, []);
  return ref;
}
