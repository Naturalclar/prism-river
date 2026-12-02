import { Engine } from "./engine";
import { Tapper } from "./tapper";

/**
 * エンジンはアプリに1つ。React のライフサイクル（StrictMode の二重マウント含む）で
 * AudioContext が増えないよう、モジュールスコープに置いている。
 */
export const engine = new Engine();

/** タップテンポ（#217）の叩いている途中。エンジンと同じ理由でここに 1 つ置く。 */
export const tapper = new Tapper(engine);
