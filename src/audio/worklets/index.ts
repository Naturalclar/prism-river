import loudnessMeterUrl from "./loudness-meter.ts?worker&url";

/**
 * AudioWorklet のモジュールを読み込む唯一の入口（#261）。
 *
 * このリポジトリで最初の AudioWorklet。ノイズゲート（#262）やクリップ検出（#276）が
 * 足すプロセッサも、ここの `MODULES` に 1 行足して同じ経路で読む——`addModule` は
 * コンテキストごとに 1 回ずつで済み、ノードを作る側は `await loadWorklets(ctx)` だけ知ればよい。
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
const MODULES = [loudnessMeterUrl];

const loaded = new WeakMap<BaseAudioContext, Promise<void>>();

/** コンテキストに全部のプロセッサを登録する。2 回目からは同じ Promise を返す。 */
export function loadWorklets(ctx: BaseAudioContext): Promise<void> {
  let p = loaded.get(ctx);
  if (!p) {
    p = ctx.audioWorklet
      ? Promise.all(MODULES.map((url) => ctx.audioWorklet.addModule(url))).then(() => undefined)
      : Promise.reject(new Error("このブラウザは AudioWorklet に対応していません"));
    loaded.set(ctx, p);
  }
  return p;
}
