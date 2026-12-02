/**
 * アプリが付ける連番の名前（「録音 3」「ドラム 2」…）の次の番号（#181）。
 *
 * カウンタを別に持たず、**今ある名前から数える**。カウンタはページを開くたびに
 * 0 へ戻るので、復元したプロジェクトに「録音 1」があっても次も「録音 1」に
 * なっていた。実物を見れば、復元後も、新規プロジェクトでも、消して空いた
 * あとでも食い違わない。
 */

import { graphemes } from "./store";

/**
 * トラック名の長さの上限（見た目の文字数＝書記素クラスタ・#253）。バス名（12）より長いのは、
 * ヘッダの名前は 1 行をまるごと使え、「Vocal (dbl) サビ後半」くらいは書きたいため。
 * 掛かるのは**改名のときだけ**——読み込んだファイル名や保存済みの名前は切らない
 * （開き直しただけで名前が変わると、ログや手元のメモと合わなくなる）。
 */
export const TRACK_NAME_MAX = 40;

/** 上限の文字数で切る（それ以外は変えない）。 */
export function limitTrackName(raw: string): string {
  const parts = graphemes ? graphemes(raw) : Array.from(raw);
  return parts.length <= TRACK_NAME_MAX ? raw : parts.slice(0, TRACK_NAME_MAX).join("");
}

/**
 * 入力されたトラック名を整える（#253）。規則はバス名の `normalizeBusName`（#209）と同じ:
 * 前後の空白を落とし、改行・タブ・連続した空白は空白 1 つに寄せ、上限の文字数で切る。
 * 見える文字が残らなければ `fallback`（改名前の名前）を返す——名前の無いトラックは
 * 画面でも `inspect()` でも指せなくなるため。ゼロ幅スペースなどの書式文字（\p{Cf}）だけの
 * 名前も空として扱うが、文字列からは消さない（ZWJ は絵文字の結合に使う）。
 */
export function normalizeTrackName(raw: string, fallback: string): string {
  const s = limitTrackName(raw.replace(/\s+/g, " ").trim()).trim();
  return s.replace(/[\s\p{Cf}]/gu, "") === "" ? fallback : s;
}

/** `normalizeTrackName` が上限で後ろを切るか（空白を整えたあとの長さで見る）。切ったことを伝えるのに使う。 */
export function trackNameIsCut(raw: string): boolean {
  const s = raw.replace(/\s+/g, " ").trim();
  return limitTrackName(s) !== s;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * `names` のうち「`prefix` 数字」で始まるものの最大の番号 + 1。無ければ 1。
 * 先頭一致で見るので、「録音 2 のコピー」も 2 として数え、「MIDI 録音 5」は
 * `prefix` が「録音」のときは数えない。空いた番号は埋めない（消した「録音 1」の
 * 名前を別の録音が引き継ぐと、ログに残った名前がどちらのことか分からなくなる）。
 */
export function nextNumber(names: Iterable<string>, prefix: string): number {
  const re = new RegExp(`^${escapeRe(prefix)} (\\d+)`);
  let max = 0;
  for (const name of names) {
    const m = re.exec(name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}
