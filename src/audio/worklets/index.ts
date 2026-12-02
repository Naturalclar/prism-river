import loudnessMeterUrl from "./loudness-meter.ts?worker&url";
import { LOUDNESS_METER } from "./protocol";

/**
 * AudioWorklet のモジュールを読み込む唯一の入口（#261）。
 *
 * このリポジトリで最初の AudioWorklet。ノイズゲート（#262）やクリップ検出（#276）が
 * 足すプロセッサも、ここの `MODULES` に 1 行足して同じ経路で読む——`addModule` は
 * コンテキストとプロセッサごとに 1 回ずつで済み、ノードを作る側は
 * `await loadWorklet(ctx, 名前)` の結果（使えるか）だけ見ればよい。
 *
 * **ビルド**: プロセッサの .ts は `?worker&url` で読み込む。Vite が Worker と同じく
 * 1 本の JS に束ね（import も中に畳む）、その URL を返す。`new URL("./x.ts", import.meta.url)`
 * だと、Vite は `new Worker(...)` の中でしか束ねないので、.ts がそのまま dist に
 * コピーされ、ブラウザが型注釈で構文エラーを出す。返る URL は `base: "./"` に従って
 * 読み込み元のチャンクからの相対で解決されるので、GitHub Pages のサブパスや
 * smashcat.dev のプロキシの下でもそのまま読める。
 *
 * **前提**: `audioWorklet` は安全なコンテキスト（https / localhost）でだけ使える。
 * 読み込むのは同じオリジンのファイルなので、CSP は今は無く、付けるなら `script-src 'self'`
 * で足りる。COOP / COEP（クロスオリジン分離）は要らない——SharedArrayBuffer を使わず、
 * 結果は `MessagePort` で送る（10 回 / 秒で、量も 1 回 2 数値）。
 */
const MODULES = { [LOUDNESS_METER]: loudnessMeterUrl } as const;

export type WorkletName = keyof typeof MODULES;

/**
 * プロセッサ 1 本の読み込みの結果。読めなかったときの理由は 2 つに分ける:
 * `unsupported` はブラウザに `audioWorklet` が無い（安全でないコンテキストを含む）、
 * `failed` は `addModule` が失敗した（ファイルの 404——新しい版を出した後に古いタブが
 * 旧ハッシュのファイルを取りに行ったとき——や、プロセッサの中の例外）。
 */
export type WorkletStatus = "ready" | "unsupported" | "failed";

const loaded = new WeakMap<BaseAudioContext, Map<WorkletName, Promise<WorkletStatus>>>();

/**
 * コンテキストにプロセッサを 1 本登録し、使えるかを返す（reject はしない）。
 * プロセッサごとに別々に読むので、1 本が読めなくてもほかは使える。成功は控えて
 * 2 回目から同じ結果を返し、失敗は控えない（次に呼んだときに読み直す）。
 *
 * 読めなかったときの扱いは使う側が決める。**音の経路に入るプロセッサ（#262 の
 * ノイズゲートなど）は、読めなかったら素通しにする**——音が止まるより、効かない方がよい。
 * 測るだけのもの（再生中のラウドネス）は、表示を「測れない」にする。
 */
export function loadWorklet(ctx: BaseAudioContext, name: WorkletName): Promise<WorkletStatus> {
  let byName = loaded.get(ctx);
  if (!byName) {
    byName = new Map();
    loaded.set(ctx, byName);
  }
  const known = byName.get(name);
  if (known) return known;
  if (!ctx.audioWorklet) return Promise.resolve("unsupported");
  const p = ctx.audioWorklet.addModule(MODULES[name]).then(
    (): WorkletStatus => "ready",
    (err: unknown): WorkletStatus => {
      /* 理由は画面には出し切れないので、コンソールに残す（404 か例外かの見分けに）。 */
      console.warn(`AudioWorklet「${name}」を読み込めませんでした`, err);
      byName.delete(name);
      return "failed";
    },
  );
  byName.set(name, p);
  return p;
}
