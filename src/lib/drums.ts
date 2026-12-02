/**
 * ドラムパターン（#54）。
 *
 * パターンは「16分音符のステップ × 音色」の格子というプレーンなデータで、
 * ここでは秒への展開だけを行う。音を出すのは `src/audio/drums.ts`。
 *
 * パターンは自分のテンポを持たない（#214）。テンポはプロジェクトに 1 つだけで、
 * 秒に開くときに引数で受け取る。トラックごとに持つと、プロジェクト・ドラム・
 * 打ち込みの 3 か所で食い違えてしまう。
 *
 * 拍子もプロジェクトのもの（#219）。パターンが持つ `stepsPerBar` は「この格子は
 * 1 小節を何ステップとして組んであるか」の控えで、拍子の正本ではない。Engine が
 * 拍子を変えたら `reshapeDrums` で組み直す。控えを持たせてあるのは、パターンだけを
 * 見て格子を描け、保存されたパターンと保存された拍子が食い違っていても（拍子を
 * 変えた直後の保存）読む側で組み直せるようにするため。
 *
 * 格子（`hits` の各行）の長さは 2 通り:
 * - **1 小節ぶん**（`stepsPerBar` 個）: その 1 小節を `bars` 回繰り返す。画面から作る
 *   パターンはこの形
 * - **全長ぶん**（`bars × stepsPerBar` 個）: 繰り返さず、小節ごとに中身が違う。
 *   拍子を変えて小節の区切りが打点とずれたときにこの形になる（4/4 の 2 小節を 3/4 に
 *   すると、同じ 16 分の位置のまま 3 小節 ＝ 36 ステップの格子になる）
 * どちらも「頭から i ステップ目の音」は `行[i % 行の長さ]` で読める。
 *
 * `span` は中身のある長さ（ステップ数）。ふつうは格子の全長と同じで、拍子を変えて
 * 格子が次の小節まで伸びたときだけ、伸ばす前の長さを覚えている（`lib/grid.ts` の
 * `spanOf`）。4/4 に戻すと元の 2 小節に戻るのはこれのおかげ。
 *
 * サンプル音源を同梱しない（制約「権利のあるファイルをコミットしない」）ので、
 * 音は Web Audio の標準ノードで合成する。つまりリポジトリに増えるバイト数は
 * ゼロで、依存も増えない。
 *
 * DOM に依存しないので vitest からそのまま叩ける（`lib/` の他と同じ方針）。
 */

import {
  BARS_MAX,
  BARS_MIN,
  STEPS_PER_WHOLE,
  barsLimit,
  barsToHold,
  clampNum as clamp,
  spanOf,
  stepSec,
  stepsDuration,
  stepsPerBarOf,
  timeSigLabel,
  type TimeSig,
} from "./grid";

/** 音色。増やすなら格子の行が増えるだけで、展開もレンダーも変わらない。 */
export const DRUM_VOICES = ["kick", "snare", "hatClosed", "hatOpen"] as const;
export type DrumVoice = (typeof DRUM_VOICES)[number];

export const VOICE_LABEL: Record<DrumVoice, string> = {
  kick: "キック",
  snare: "スネア",
  hatClosed: "ハイハット",
  hatOpen: "オープンハット",
};

/* 刻みはピアノロール（#55）と共通。2つの格子が別々の時間軸を持つと
   並べたときに拍が合わなくなるので、`lib/grid.ts` を正本にする。 */
export { BARS_MAX, BARS_MIN, stepSec } from "./grid";

/** 4/4 の 1 小節のステップ数。拍子の控えが無い保存（#219 より前）の読み方。 */
const LEGACY_STEPS_PER_BAR = STEPS_PER_WHOLE;

export type DrumHits = Record<DrumVoice, boolean[]>;

export type DrumPattern = {
  /** 何小節ぶん鳴らすか。展開して1本の AudioBuffer にする。 */
  bars: number;
  /** この格子が 1 小節を何ステップとして組んであるか（#219。ファイル頭のコメント）。 */
  stepsPerBar: number;
  /** 中身のある長さ（ステップ数）。格子の全長以下で、最後の小節に掛かる（ファイル頭のコメント）。 */
  span: number;
  /** 行の長さは 1 小節ぶんか全長ぶん（ファイル頭のコメント）。4 行とも同じ長さ。 */
  hits: DrumHits;
};

/**
 * 展開後の1発。レンダー側はこれを順に鳴らすだけでよい。
 * `velocity` は 0..1 の強さ（格子は 1 固定、MIDI はノートの強弱が入る・#58）。
 */
export type DrumHit = { voice: DrumVoice; atSec: number; velocity: number };

/** パターン全体のステップ数（`bars × 1 小節のステップ数`）。鳴るのはここまで。 */
export function patternSteps(p: DrumPattern): number {
  return clamp(Math.floor(p.bars), BARS_MIN, barsLimit(p.stepsPerBar)) * p.stepsPerBar;
}

/** 小節ごとに中身が違う（繰り返さない）格子か。 */
export function isUnrolled(p: DrumPattern): boolean {
  return p.hits.kick.length !== p.stepsPerBar;
}

/**
 * 行が持っている小節数。1 小節を繰り返す形では `bars` そのもの。全小節を並べた形では
 * 行の長さぶんで、`bars` より多いことがある: 小節数のスライダーで減らしても行は
 * 切らずに取っておく（`setPatternBars`）ので、戻せば打点も戻る。
 */
export function storedBars(p: DrumPattern): number {
  return isUnrolled(p) ? Math.max(p.bars, Math.floor(p.hits.kick.length / p.stepsPerBar)) : p.bars;
}

/** 格子に出す列数。1 小節ぶんか、鳴る全長ぶん（取っておいてある小節は出さない）。 */
export function gridColumns(p: DrumPattern): number {
  return isUnrolled(p) ? patternSteps(p) : p.stepsPerBar;
}

/** パターン全体の長さ（秒）。`bpm` はプロジェクトのテンポ。 */
export function patternDuration(p: DrumPattern, bpm: number): number {
  return stepsDuration(bpm, patternSteps(p));
}

const emptyRow = (n: number): boolean[] => Array.from({ length: n }, () => false);

const mapHits = (f: (voice: DrumVoice) => boolean[]): DrumHits => ({
  kick: f("kick"),
  snare: f("snare"),
  hatClosed: f("hatClosed"),
  hatOpen: f("hatOpen"),
});

/** 空の格子（1 小節ぶんを `bars` 回繰り返す形）。`stepsPerBar` を省くと 4/4。 */
export function emptyPattern(bars = 2, stepsPerBar = LEGACY_STEPS_PER_BAR): DrumPattern {
  return { bars, stepsPerBar, span: bars * stepsPerBar, hits: mapHits(() => emptyRow(stepsPerBar)) };
}

/** 行が持っているステップ数（取っておいてある小節も含む）。`span` はこの中に収まる。 */
function storedSteps(p: DrumPattern): number {
  return storedBars(p) * p.stepsPerBar;
}

/** 最後の打点の次のステップ（頭から数えて）。1 発も無ければ 0。繰り返しは開いて数える。 */
function contentEnd(p: DrumPattern): number {
  const last = Math.max(...DRUM_VOICES.map((voice) => p.hits[voice].lastIndexOf(true)));
  if (last < 0) return 0;
  /* 1 小節を繰り返す形では、最後の小節の同じ列が最後の打点。 */
  return isUnrolled(p) ? last + 1 : patternSteps(p) - p.stepsPerBar + last + 1;
}

/**
 * 編集のあとで `span` を合わせる。伸びた格子（`span` より先の空いた列）に打点を置いたら、
 * そこまでを中身として覚える（拍子を戻したときに切り捨てない）。打点を消しても
 * 縮めない——長さを決め直すのは小節数のスライダーだけ。
 */
function withSpan(p: DrumPattern, span = p.span): DrumPattern {
  const next = spanOf(Math.max(span, contentEnd(p)), storedBars(p), p.stepsPerBar);
  return next === p.span ? p : { ...p, span: next };
}

/** マス目を 1 つ反転する。格子の外の番号は何もしない（行の長さを崩さない）。 */
export function toggleStep(p: DrumPattern, voice: DrumVoice, step: number): DrumPattern {
  if (!Number.isInteger(step) || step < 0 || step >= gridColumns(p)) return p;
  const row = [...p.hits[voice]];
  row[step] = !row[step];
  return withSpan({ ...p, hits: { ...p.hits, [voice]: row } });
}

/** 画面が見せていた格子の形。押した列が何を指していたかを後から読むのに使う。 */
export type GridShape = { stepsPerBar: number; columns: number; bars: number };

export const shapeOf = (p: DrumPattern): GridShape => ({
  stepsPerBar: p.stepsPerBar,
  columns: gridColumns(p),
  bars: p.bars,
});

/**
 * 画面が `seen` の形の格子を見せていたときに押された列を反転する（#219）。
 *
 * 拍子を変えた直後は、組み直しが載るまで画面に前の形の格子が出ている。そこで
 * 「1 小節を繰り返す形」の 14 列目を押した人は、**全部の小節の 14 列目**を変えた
 * つもりでいる。順番が来たときには格子は全小節を並べた形に組み直されているので、
 * 見えていた形に戻って、指していたステップ（14・30 …）を全部同じ値にする。
 * 形が同じなら `toggleStep` と同じ。
 */
export function toggleStepSeen(p: DrumPattern, voice: DrumVoice, step: number, seen: GridShape): DrumPattern {
  if (seen.stepsPerBar === p.stepsPerBar && seen.columns === gridColumns(p)) return toggleStep(p, voice, step);
  if (!Number.isInteger(step) || step < 0 || step >= seen.columns) return p;
  const total = patternSteps(p);
  const repeats = seen.columns === seen.stepsPerBar ? Math.max(1, Math.floor(seen.bars)) : 1;
  const targets = Array.from({ length: repeats }, (_, k) => step + k * seen.stepsPerBar).filter((i) => i < total);
  if (targets.length === 0) return p;
  const stored = Math.max(storedSteps(p), total);
  const full = unrolled(p, stored);
  const on = !full[voice][targets[0]];
  for (const i of targets) full[voice][i] = on;
  return withSpan(folded(full, p.bars, p.stepsPerBar, p.span));
}

/* ── 拍子と小節数の変更（#219） ───────────────────────────────────────── */

/** 繰り返しを開いて、`length` ステップぶんの行にする。 */
function unrolled(p: DrumPattern, length: number): DrumHits {
  const unroll = isUnrolled(p);
  return mapHits((voice) => {
    const cells = p.hits[voice];
    /* 全小節を並べた形は繰り返さない（行の外は空）。 */
    return Array.from({ length }, (_, i) => (unroll ? cells[i] : cells[i % cells.length]) ?? false);
  });
}

/**
 * 全長ぶんの行（`bars` 小節より長くてもよい）を、パターンの形に畳む。行がちょうど
 * `bars` 小節ぶんで、どの小節も同じ中身なら、1 小節ぶんの行にして「繰り返す」形へ戻す
 * （格子が 1 小節で済み、1 か所の編集が全小節に効く）。そうでなければ全長のまま持つ。
 */
function folded(full: DrumHits, bars: number, stepsPerBar: number, span: number): DrumPattern {
  const rows = full.kick.length / stepsPerBar;
  const periodic =
    rows === bars && DRUM_VOICES.every((voice) => full[voice].every((on, i) => on === full[voice][i % stepsPerBar]));
  return {
    bars,
    stepsPerBar,
    span: spanOf(span, Math.max(bars, rows), stepsPerBar),
    hits: periodic ? mapHits((voice) => full[voice].slice(0, stepsPerBar)) : full,
  };
}

/** 拍子を変えると、上限（`PATTERN_STEPS_MAX`）に掛かって尻が切れるか。切れるときは伝える（Engine）。 */
export function reshapeCuts(p: { span: number; stepsPerBar: number }, stepsPerBar: number): boolean {
  return p.stepsPerBar !== stepsPerBar && p.span > barsLimit(stepsPerBar) * stepsPerBar;
}

/**
 * 拍子が変わったとき、格子を新しい 1 小節のステップ数に組み直す。
 *
 * **打点は頭から数えた 16 分の位置のまま残す**（本人判断・#219）。変わるのは小節の
 * 区切りだけで、中身（`span`）が入りきる小節数まで格子を伸ばす（`barsToHold`）。伸びた
 * 分は空で、鳴っていた音は 1 つも消えない。4/4 の 2 小節（32 ステップ）を 3/4 にすると
 * 3 小節（36 ステップ）になり、最後の 4 ステップが空く。`span` は 32 のまま持ち越す
 * ので、4/4 へ戻すと元の 2 小節に戻る（伸びた分に打点を置いていなければ）。
 *
 * 小節数のスライダーで減らして取っておいてある小節（`storedBars`）も持ち越す。鳴らす
 * 小節数は、鳴っていた長さが入りきる数にする。
 *
 * 同じステップ数なら同じオブジェクトを返す（3/4 ↔ 6/8 は 1 小節 12 ステップで同じ）。
 */
export function reshapeDrums(p: DrumPattern, stepsPerBar: number): DrumPattern {
  if (p.stepsPerBar === stepsPerBar) return p;
  /* 行は中身の全部（`span`）が入る長さ。`span` より先は空（`withSpan`）。 */
  const rows = barsToHold(p.span, stepsPerBar);
  const length = rows * stepsPerBar;
  const full = unrolled(p, Math.min(p.span, storedSteps(p)));
  /* 鳴らすのは、いま鳴っている長さ（減らしてあればそこまで）が入る小節数。 */
  const bars = barsToHold(Math.min(p.span, patternSteps(p)), stepsPerBar);
  /* 伸びた分は空。`barsToHold` が上限（`PATTERN_STEPS_MAX`）で頭打ちになったときだけ、
     入りきらない尻が切れる（`reshapeCuts`）。 */
  return folded(
    mapHits((voice) => Array.from({ length }, (_, i) => full[voice][i] ?? false)),
    bars,
    stepsPerBar,
    Math.min(p.span, length),
  );
}

/** `reshapeDrums` した後の格子のステップ数。組み直しが載る前に長さを先読みするのに使う。 */
export function reshapedSteps(p: DrumPattern, stepsPerBar: number): number {
  if (p.stepsPerBar === stepsPerBar) return patternSteps(p);
  return barsToHold(Math.min(p.span, patternSteps(p)), stepsPerBar) * stepsPerBar;
}

/**
 * そのパターンで選べる小節数の上限。拍子の変更で `BARS_MAX` を超えたぶんはそのまま
 * 持てる。減らしても、行が持っている小節数までは戻せる。
 */
export function patternBarsMax(p: DrumPattern): number {
  return Math.max(BARS_MAX, Math.floor(p.bars), storedBars(p));
}

/**
 * 小節数を変える。**打点は消さない**（スライダーは動かすたびに確定するので、通り過ぎた
 * 値で消えると戻せない）。
 * - 1 小節を繰り返す形: 回数だけが変わる
 * - 全小節を並べた形を減らす: 鳴らす小節数だけを変え、行はそのまま取っておく。戻せば
 *   打点も戻り、拍子を戻しても欠けない
 * - 全小節を並べた形を、行が持っている小節数より増やす: 頭から繰り返して埋める
 *   （1 小節の形で「増やすと繰り返す」のと同じ動き）
 */
export function setPatternBars(p: DrumPattern, bars: number): DrumPattern {
  const next = clamp(Math.round(bars), BARS_MIN, patternBarsMax(p));
  if (!Number.isFinite(next) || next === p.bars) return p;
  const total = next * p.stepsPerBar;
  if (!isUnrolled(p)) return { ...p, bars: next, span: total };
  const stored = storedSteps(p);
  if (total <= stored) return { ...p, bars: next };
  const full = unrolled(p, stored);
  return folded(mapHits((voice) => Array.from({ length: total }, (_, i) => full[voice][i % stored])), next, p.stepsPerBar, total);
}

/* ── プリセット ───────────────────────────────────────────────────────── */

/** `"x"` の位置が発音。読みやすさのためにプリセットは文字列で書く。 */
function specRow(spec: string): boolean[] {
  return Array.from(spec, (ch) => ch === "x");
}

export type PresetId = "empty" | "four" | "eight" | "shuffle";

export const PRESET_LABEL: Record<PresetId, string> = {
  empty: "クリア",
  four: "四つ打ち",
  eight: "8ビート",
  shuffle: "シャッフル",
};

type Beat = Exclude<PresetId, "empty">;
type BeatSpec = Record<DrumVoice, string>;

/**
 * 拍子ごとのプリセット。用意するのは 4/4・3/4・6/8 だけ（本人判断・#219）。
 * それ以外の拍子ではプリセットを出さず、空の格子から始める。
 *
 * 3/4 と 6/8 はどちらも 1 小節 12 ステップだが、拍の取り方が違う（3/4 は 4 分 × 3、
 * 6/8 は 8 分 3 つ × 2）ので、ステップ数ではなく拍子で引く。同じ id でも中身は
 * その拍子の基本の形: 3/4 の「8ビート」は 1 拍目にキック・2 / 3 拍目にスネアのワルツ、
 * 6/8 は 1 つ目にキック・4 つ目にスネアで、どちらもハイハットが 8 分を刻む。
 * 「四つ打ち」「シャッフル」は 4 拍子の言葉なので 4/4 にだけ置く。
 */
const PRESETS: Record<string, Partial<Record<Beat, BeatSpec>>> = {
  "4/4": {
    four: {
      kick: "x...x...x...x...",
      snare: "................",
      hatClosed: "..x...x...x...x.",
      hatOpen: "................",
    },
    eight: {
      kick: "x.......x.......",
      snare: "....x.......x...",
      hatClosed: "x.x.x.x.x.x.x.x.",
      hatOpen: "................",
    },
    shuffle: {
      kick: "x.....x.....x...",
      snare: "....x.......x...",
      hatClosed: "x..x..x..x..x..x",
      hatOpen: "................",
    },
  },
  "3/4": {
    eight: {
      kick: "x...........",
      snare: "....x...x...",
      hatClosed: "x.x.x.x.x.x.",
      hatOpen: "............",
    },
  },
  "6/8": {
    eight: {
      kick: "x...........",
      snare: "......x.....",
      hatClosed: "x.x.x.x.x.x.",
      hatOpen: "............",
    },
  },
};

const BEATS: readonly Beat[] = ["four", "eight", "shuffle"];

/** その拍子で出すプリセット。「クリア」はどの拍子にもある（最後に並べる）。 */
export function presetIdsFor(sig: TimeSig): PresetId[] {
  const set = PRESETS[timeSigLabel(sig)] ?? {};
  return [...BEATS.filter((id) => set[id]), "empty"];
}

/**
 * 空の格子から始めさせないための下敷き（1 小節ぶん。小節数は呼ぶ側が今の値を引き継ぐ）。
 * その拍子に無いプリセットは null。「クリア」はどの拍子でも空の 1 小節。
 */
export function presetHits(id: PresetId, sig: TimeSig): DrumHits | null {
  if (id === "empty") return emptyPattern(1, stepsPerBarOf(sig)).hits;
  const spec = PRESETS[timeSigLabel(sig)]?.[id];
  return spec ? mapHits((voice) => specRow(spec[voice])) : null;
}

/** 新しいドラムトラックの最初のパターン。プリセットのある拍子はその先頭、無ければ空。 */
export function starterPattern(sig: TimeSig, bars = 2): DrumPattern {
  const hits = presetHits(presetIdsFor(sig)[0], sig);
  return { ...emptyPattern(bars, stepsPerBarOf(sig)), ...(hits ? { hits } : {}) };
}

/**
 * プリセットを当てる。小節数は引き継ぎ、1 小節を繰り返す形になる。無いプリセットは何もしない。
 *
 * 中身の長さ（`span`）は、今の小節数に収まる範囲で引き継ぐ: 拍子の変更で伸びた格子を
 * 「クリア」しても、伸びた分を中身に数えない（4/4 の 2 小節 → 3/4 → クリア → 4/4 は
 * 2 小節）。打点のあるプリセットは最後の小節まで鳴るので、そこまでが中身になる。
 */
export function applyPreset(p: DrumPattern, id: PresetId, sig: TimeSig): DrumPattern {
  const hits = presetHits(id, sig);
  /* 格子がまだ前の拍子の形（組み直し待ち）のときは当てない。行の長さが合わなくなる。 */
  if (!hits || p.stepsPerBar !== stepsPerBarOf(sig)) return p;
  /* 取っておいてあった小節（減らした分）はここで捨てる。`span` は鳴っている範囲に合わせる。 */
  const next = { ...p, hits };
  return withSpan({ ...next, span: spanOf(p.span, p.bars, p.stepsPerBar) });
}

/**
 * 格子を発音イベント列に開く。小節の繰り返しはここで潰すので、レンダー側は
 * ループの仕組みを持たなくてよい（既存の「1トラック＝1 AudioBuffer」に乗る）。
 * `bpm` はプロジェクトのテンポ（#214）。
 */
export function expandPattern(p: DrumPattern, bpm: number): DrumHit[] {
  const step = stepSec(bpm);
  const total = patternSteps(p);
  const hits: DrumHit[] = [];
  for (let i = 0; i < total; i++) {
    for (const voice of DRUM_VOICES) {
      const r = p.hits[voice];
      if (r[i % r.length]) hits.push({ voice, atSec: i * step, velocity: 1 });
    }
  }
  return hits;
}

/* ── GM パーカッション（#58） ─────────────────────────────────────────── */

/**
 * MIDI チャンネル10 のノート番号を音色に対応づける（GM のドラムマップ）。
 * 音色は4つしか無いので**全部は鳴らせない**。対応が無いものは null を返し、
 * 呼び出し側が本数を数えて伝える（黙って落とさない）。
 */
export function voiceForGmNote(note: number): DrumVoice | null {
  /* 35 アコースティックバスドラム / 36 バスドラム1 */
  if (note === 35 || note === 36) return "kick";
  /* 37 サイドスティック / 38 アコースティックスネア / 39 ハンドクラップ / 40 エレクトリックスネア */
  if (note >= 37 && note <= 40) return "snare";
  /* 42 クローズドハイハット / 44 ペダルハイハット */
  if (note === 42 || note === 44) return "hatClosed";
  /* 46 オープンハイハット。49/51/57/59 のシンバル類も、余韻の長いノイズが
     一番近いので同じ音色を当てる（タム類は近いものが無いので鳴らさない）。 */
  if (note === 46 || note === 49 || note === 51 || note === 57 || note === 59) return "hatOpen";
  return null;
}

/* ── 保存・復元（#18）用の符号化 ─────────────────────────────────────── */

/* 書く項目を並べて書く。古い保存から来た余分な項目（`bpm` など）を、受け取った
   オブジェクトごと書き戻さないため。 */
export function encodeDrumPattern(p: DrumPattern): string {
  return JSON.stringify({ bars: p.bars, stepsPerBar: p.stepsPerBar, span: p.span, hits: p.hits });
}

const isRow = (v: unknown): v is boolean[] => Array.isArray(v) && v.every((x) => typeof x === "boolean");

/**
 * 保存されたパターンを検証して返す。壊れていれば null（呼び出し側で伝える）。
 * 生成トラックには元ファイルが無いので、**このデータが音の正本**になる。
 *
 * #214 より前の保存にはトラックごとの `bpm` が入っている。読み捨てて、
 * プロジェクトのテンポで鳴らす（移行はしない。読み込みが失敗しないことだけ守る）。
 *
 * #219 より前の保存には `stepsPerBar` が無い。4/4（16 ステップ）として読む。
 * 行の長さは 1 小節ぶんか小節の整数倍（全長ぶん）だけを通す。全長ぶんの行では、
 * 小節数は行が持っている小節数まで（行より多い `bars` は行に合わせる。少ないのは
 * スライダーで減らして取ってある状態）。`span` も無ければ（あっても行と合わなければ）
 * 行の全長にする。
 */
export function decodeDrumPattern(json: string): DrumPattern | null {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const p = v as Record<string, unknown>;
  if (typeof p.bars !== "number" || !Number.isFinite(p.bars)) return null;
  const per = p.stepsPerBar === undefined ? LEGACY_STEPS_PER_BAR : p.stepsPerBar;
  /* 1 小節がいちばん長いのは 16/2 の 128 ステップ。 */
  if (typeof per !== "number" || !Number.isInteger(per) || per < 1 || per > STEPS_PER_WHOLE * 8) return null;
  if (typeof p.hits !== "object" || p.hits === null) return null;
  const hits = p.hits as Record<string, unknown>;
  if (!DRUM_VOICES.every((voice) => isRow(hits[voice]))) return null;
  const rows = hits as DrumHits;
  const cols = rows.kick.length;
  if (cols === 0 || cols % per !== 0 || cols / per > barsLimit(per)) return null;
  if (!DRUM_VOICES.every((voice) => rows[voice].length === cols)) return null;
  const bars = clamp(Math.round(p.bars), BARS_MIN, cols === per ? barsLimit(per) : cols / per);
  /* 打点が `span` より先にある保存（手で書き換えた等）は、打点のある所まで広げて読む。 */
  return withSpan({
    bars,
    stepsPerBar: per,
    span: spanOf(p.span, cols === per ? bars : cols / per, per),
    hits: mapHits((voice) => [...rows[voice]]),
  });
}
