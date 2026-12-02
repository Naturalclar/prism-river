/**
 * メニューの中のキー移動（WAI-ARIA の menu の作法）。右クリックメニュー（#284）と
 * Deck のメニュー（#160）が同じ動きをするように、行き先の計算だけをここに置く。
 *
 * ↓ / ↑ は端で折り返す（メニューは短いので、反対の端へ回るほうが速い）。Home / End は端へ。
 * `at` は今フォーカスのある項目の位置で、メニューの外（-1）なら ↓ は先頭・↑ は末尾から始まる。
 * 移らないキーは null（呼ぶ側は既定の動作を止めない）。
 */
export function menuStep(key: string, at: number, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case "ArrowDown":
      return at < 0 ? 0 : (at + 1) % count;
    case "ArrowUp":
      return at < 0 ? count - 1 : (at - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
