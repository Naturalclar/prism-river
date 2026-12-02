/**
 * 編集の履歴（Undo / Redo のスタック・#251）。DOM にも Engine にも依存しない。
 *
 * 持つのは「戻す関数 / やり直す関数 / 表示名」の列だけで、値そのものは知らない。
 * 何を控えてどう戻すかは積む側（`Engine`）が関数に閉じ込める——だから音声の実体
 * （`AudioBuffer`）はここを通ってもコピーされず、関数が握っている参照のまま残る。
 *
 * 規則:
 * - 新しい編集を積むと、やり直し側は捨てる（別の枝は持たない）
 * - 上限を超えたら古いものから落とす
 * - スライダーやドラッグのように 1 回の操作で何度も値が変わるものは、同じ `key` で
 *   積むと 1 件にまとまる（戻す先は最初の 1 回の前、やり直す先は最後の値）。
 *   操作の切れ目で `seal()` を呼ぶと、次の同じ `key` は別の 1 件になる。まとめ終えた
 *   1 件が結局なにも変えていなければ（引いて元の値で離した）、その 1 件は残さない
 * - 戻している最中・やり直している最中に積まれたものは無視する（戻す関数は普段の
 *   セッターを呼び直すだけでよい）
 */

export type HistoryEntry = {
  /** メニューとログに出す名前（「音量（ボーカル）」など）。 */
  label: string;
  /**
   * 戻す / やり直す。できたら true。**もう二度とできない**（対象が無くなった等）なら
   * false を返す——その 1 件は捨てる。**今はできない**（計算中など、後でならできる）
   * なら例外を投げる——スタックは動かさず、例外はそのまま呼び出し側へ出す。
   */
  undo(): boolean;
  redo(): boolean;
  /**
   * `key` つきで積む 1 件にだけ意味がある。まとめ終えた時点（`seal()`・次の 1 件・
   * Undo / Redo の直前）で true を返したら、何も変えなかった 1 件として捨てる。
   */
  unchanged?(): boolean;
};

/** 取っておく件数。削除したトラックの音声もこの件数ぶんまで握り続ける。 */
export const HISTORY_LIMIT = 100;

export type HistoryStep<E> = {
  entry: E;
  /** false なら戻せ（やり直せ）なかった。その 1 件は履歴から落ちている。 */
  ok: boolean;
};

export class History<E extends HistoryEntry = HistoryEntry> {
  /** 戻せる編集。末尾が直前のもの。 */
  private past: E[] = [];
  /** やり直せる編集。末尾が、次にやり直すもの。 */
  private future: E[] = [];
  /** 直前に積んだ 1 件に、まだ続きをまとめられる `key`。 */
  private openKey: string | null = null;
  private applying = false;

  constructor(readonly limit = HISTORY_LIMIT) {}

  /**
   * 編集を 1 件積む。`key` を渡すと、直前の 1 件が同じ `key` で、まだ `seal()` されて
   * いなければ、新しく積まずにその 1 件へまとめる。積んだら true（まとめたときも）。
   */
  push(entry: E, key?: string): boolean {
    if (this.applying) return false;
    this.future = [];
    const top = this.past[this.past.length - 1];
    if (key !== undefined && top && this.openKey === key) {
      /* 戻す先は最初の値のまま、やり直す先だけ最後の値に進める。 */
      top.redo = entry.redo;
      return true;
    }
    this.seal();
    this.past.push(entry);
    if (this.past.length > this.limit) this.past.splice(0, this.past.length - this.limit);
    this.openKey = key ?? null;
    return true;
  }

  /** 操作の切れ目（指やキーを離した）。以後、同じ `key` で積んでも別の 1 件になる。 */
  seal(): void {
    if (this.openKey === null) return;
    this.openKey = null;
    /* まとめていた 1 件が、終わってみれば何も変えていないなら残さない。やり直し側は
       積んだ時点で捨ててあり、戻らない（途中の値は確かに書かれたので）。 */
    if (this.past[this.past.length - 1]?.unchanged?.()) this.past.pop();
  }

  /** 直前の編集を戻す。戻すものが無ければ null。 */
  undo(): HistoryStep<E> | null {
    return this.step(this.past, this.future, "undo");
  }

  /** 直前に戻した編集をやり直す。やり直すものが無ければ null。 */
  redo(): HistoryStep<E> | null {
    return this.step(this.future, this.past, "redo");
  }

  private step(from: E[], to: E[], dir: "undo" | "redo"): HistoryStep<E> | null {
    /* 戻す関数の中から呼ばれても、2 件目には進まない。 */
    if (this.applying) return null;
    this.seal();
    const entry = from[from.length - 1];
    if (!entry) return null;
    this.applying = true;
    let ok: boolean;
    try {
      /* 例外（今はできない）ならここで抜けて、スタックは動かさない。 */
      ok = entry[dir]();
    } finally {
      this.applying = false;
    }
    from.pop();
    if (ok) to.push(entry);
    return { entry, ok };
  }

  /** 全部捨てる（新規・読み込み、履歴に載らない編集の前）。 */
  clear(): void {
    this.past = [];
    this.future = [];
    this.openKey = null;
  }

  /** 次に戻す 1 件。 */
  get undoTop(): E | null {
    return this.past[this.past.length - 1] ?? null;
  }

  /** 次にやり直す 1 件。 */
  get redoTop(): E | null {
    return this.future[this.future.length - 1] ?? null;
  }

  get size(): number {
    return this.past.length + this.future.length;
  }

  /** 持っている全件（戻す側 → やり直す側）。握っている実体を数えるときに使う。 */
  entries(): E[] {
    return [...this.past, ...this.future];
  }
}
