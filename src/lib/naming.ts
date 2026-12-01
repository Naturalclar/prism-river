/**
 * アプリが付ける連番の名前（「録音 3」「ドラム 2」…）の次の番号（#181）。
 *
 * カウンタを別に持たず、**今ある名前から数える**。カウンタはページを開くたびに
 * 0 へ戻るので、復元したプロジェクトに「録音 1」があっても次も「録音 1」に
 * なっていた。実物を見れば、復元後も、新規プロジェクトでも、消して空いた
 * あとでも食い違わない。
 */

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
