import { useLayoutEffect, useRef } from "react";
import type { Snapshot } from "../audio/engine";

type Cell = { id: string; label: string; value: string; ok?: boolean };

/**
 * 下段のテレメトリ。この数字を出すことがこのツールの主目的なので、
 * UI を作り替えても同等の情報は残すこと。
 *
 * ログはテレメトリの右隣に置いていたが、10セルで約1040px を占めるため
 * 1024px 以下では丸ごと画面外に出て、広い画面でも `…` で切れていた（#150）。
 * 失敗の通知はここにしか出ないので、テレメトリとは別の行にして折り返す。
 */
export function Probe({ snap }: { snap: Snapshot }) {
  const t = snap.telemetry;
  const foot = useFootHeight();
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
    <footer className="foot" ref={foot}>
      {/* 失敗の通知もここに出るので、スクリーンリーダーにも読ませる（#150）。 */}
      <div className="log" role="status" aria-live="polite" data-testid="log">
        {snap.message}
      </div>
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
    </footer>
  );
}

/**
 * 下段の高さを `--foot-h` に書き出す。FX・ドラム・ロールの各パネルは
 * 下段のすぐ上に fixed で浮かせているが、ログが折り返すと下段の高さが
 * 変わるので、固定値（旧 56px）だとログに被さって読めなくなる（#150）。
 */
function useFootHeight() {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const put = () => root.style.setProperty("--foot-h", `${el.offsetHeight}px`);
    put();
    const ro = new ResizeObserver(put);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--foot-h");
    };
  }, []);
  return ref;
}
