import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { engine } from "../audio/instance";
import type { Snapshot } from "../audio/engine";
import { formatLufs, lufsBarPos, type LiveReading } from "../lib/liveloudness";

/**
 * マスターの再生中のラウドネス（#261）。レベルメーター（#242）の脇に置く。
 *
 * Deck は 1280 幅で 1 段に収めるのがぎりぎり（1366 で右の余りが 10px ほどしかない）なので、
 * 横には並べず、マスターの見出し（MASTER）の下に、見出しの幅の中で Momentary（M）と
 * Short-term（S）の 2 行を積む。バーは各行の下端の 2px。押すと小さな箱が開き、
 * Integrated（再生してきた分の累計・リセットできる）と、最後に測った書き出しの
 * Integrated / トゥルーピーク（#243 の申し送り。ログは次の通知で流れて消える）を出す。
 * 箱の作法は拍子（`TimeSigKey`）と同じ: `.ctxmenu` の見た目の dialog で、外側を押す /
 * Escape / フォーカスが外へ出る / 幅が変わる、で閉じる。
 *
 * 数字は毎フレーム変わりうるので、レベルメーターと同じく `engine.onFrame` で DOM を直に
 * 書く（React には流さない）。値は 100ms ごとにしか変わらないので、同じ値なら触らない。
 */
const LUFS_TITLE = "再生中のラウドネス（M＝Momentary 400ms / S＝Short-term 3 秒・LUFS）。押すと Integrated と最後の書き出しの値";

type Cells = { m: string; s: string; i: string; iv: string; sec: string; mAt: number; sAt: number };

const pct = (p: number) => `scaleX(${p.toFixed(3)})`;

export function LoudnessKey({
  state,
  last,
}: {
  state: Snapshot["liveLoudness"];
  last: Snapshot["lastLoudness"];
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  /* 数字とバーを書く。箱が開いていれば、箱の中の数字も同じ購読で書く。 */
  useEffect(() => {
    const root = wrap.current;
    if (!root) return;
    const shown: Cells = { m: "", s: "", i: "", iv: "", sec: "", mAt: -1, sAt: -1 };
    /* 覚えておく値は、この effect の間だけ（箱を開け閉めすると作り直し、箱の欄も埋まる）。 */
    const text = (key: "m" | "s" | "i" | "sec", value: string) => {
      if (shown[key] === value) return false;
      shown[key] = value;
      for (const el of root.querySelectorAll<HTMLElement>(`[data-lufs=${key}]`)) el.textContent = value;
      return true;
    };
    const bar = (key: "mAt" | "sAt", sel: string, lufs: number | null) => {
      const at = Math.round(lufsBarPos(lufs) * 1000);
      if (shown[key] === at) return;
      shown[key] = at;
      const el = root.querySelector<HTMLElement>(sel);
      if (el) el.style.transform = pct(at / 1000);
    };
    const paint = () => {
      const r: LiveReading | null = engine.loudnessLive();
      const m = formatLufs(r?.momentary ?? null);
      const s = formatLufs(r?.shortTerm ?? null);
      text("m", m);
      text("s", s);
      text("i", r && r.seconds > 0 ? formatLufs(r.integrated) : "—");
      /* 丸める前の値も持たせる（e2e が書き出しの値と 0.1 LU 以内で比べる。表示は小数 1 桁）。 */
      const iv = r && r.seconds > 0 ? String(r.integrated) : "";
      if (iv !== shown.iv) {
        shown.iv = iv;
        for (const el of root.querySelectorAll<HTMLElement>("[data-lufs=i]")) el.dataset.value = iv;
      }
      text("sec", r ? r.seconds.toFixed(1) : "0.0");
      bar("mAt", ".lufs-bar.m i", r?.momentary ?? null);
      bar("sAt", ".lufs-bar.s i", r?.shortTerm ?? null);
    };
    paint();
    return engine.onFrame(paint);
    /* 箱を開いたときも、箱の中の欄を今の値で埋め直す。 */
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const el = box.current;
    const a = button.current?.getBoundingClientRect();
    if (!el || !a) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(4, Math.min(a.left, window.innerWidth - r.width - 4)),
      top: a.bottom + 4,
    });
    el.querySelector<HTMLButtonElement>("button")?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    /* 位置は開いた瞬間に測るだけなので、幅が変わったら閉じる（DeckMenu と同じ）。 */
    const resize = () => setOpen(false);
    addEventListener("pointerdown", down, true);
    addEventListener("resize", resize);
    return () => {
      removeEventListener("pointerdown", down, true);
      removeEventListener("resize", resize);
    };
  }, [open]);

  return (
    <span
      ref={wrap}
      className="lufs-wrap"
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        if (open && to && !wrap.current?.contains(to)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        className="lufs mono"
        data-testid="lufs"
        data-state={state}
        title={LUFS_TITLE}
        /* 名前は固定。再生中は数字が 100ms ごとに変わるので、名前に入れるとフォーカスしたまま
           再生したとき、名前の変化を読み上げるスクリーンリーダーが鳴り続ける。値は箱の表で読む。 */
        aria-label="ラウドネス（押すと Momentary・Short-term・Integrated と最後の書き出しの値）"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-pop` : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          } else if (e.key === "Escape" && open) {
            e.preventDefault();
            close(true);
          }
        }}
      >
        <span className="lufs-row" aria-hidden="true">
          <i>M</i>
          <b data-lufs="m" data-testid="lufs-m">
            —
          </b>
          <span className="lufs-bar m">
            <i />
          </span>
        </span>
        <span className="lufs-row" aria-hidden="true">
          <i>S</i>
          <b data-lufs="s" data-testid="lufs-s">
            —
          </b>
          <span className="lufs-bar s">
            <i />
          </span>
        </span>
      </button>
      {open && (
        <div
          ref={box}
          id={`${id}-pop`}
          className="ctxmenu lufs-pop"
          role="dialog"
          aria-label="ラウドネス"
          data-testid="lufs-pop"
          style={pos ?? { left: 0, top: 0 }}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            close(true);
          }}
        >
          <dl className="lufs-table">
            <dt>Momentary</dt>
            <dd>
              <span className="mono" data-lufs="m">
                —
              </span>{" "}
              LUFS
            </dd>
            <dt>Short-term</dt>
            <dd>
              <span className="mono" data-lufs="s">
                —
              </span>{" "}
              LUFS
            </dd>
            <dt>Integrated</dt>
            <dd>
              <span className="mono" data-lufs="i" data-testid="lufs-i">
                —
              </span>{" "}
              LUFS（再生した <span className="mono" data-lufs="sec">0.0</span> 秒）
            </dd>
          </dl>
          <button type="button" data-testid="lufs-reset" onClick={() => engine.resetLoudness()}>
            Integrated をリセット
          </button>
          {state === "unsupported" && (
            <p className="lufs-note" data-testid="lufs-why">
              このブラウザは AudioWorklet に対応していないため、再生中のラウドネスを測れません。
            </p>
          )}
          {state === "failed" && (
            <p className="lufs-note" data-testid="lufs-why">
              再生中のラウドネスの計測を読み込めませんでした。ページを再読み込みすると直ることがあります。
            </p>
          )}
          <div className="ctx-sep" />
          <p className="lufs-note" data-testid="lufs-last">
            {last ? (
              <>
                最後に測った書き出し:{" "}
                <span className="mono" data-testid="lufs-last-i" data-value={last.integrated}>
                  {formatLufs(last.integrated)} LUFS
                </span>{" "}
                / <span className="mono">TP {formatLufs(last.truePeak)} dBTP</span>
                <br />
                {last.source}
              </>
            ) : (
              "書き出しのラウドネスはまだ測っていません（書き出しか「ラウドネスを測る」で測れます）。"
            )}
          </p>
        </div>
      )}
    </span>
  );
}
