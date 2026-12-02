# e2e/fonts — E2E と OGP 生成で使う固定フォント（#205）

アプリ本体は IBM Plex を Google Fonts から読む（`index.html`。ここは変えていない）。
E2E では Google Fonts への要求を `page.route` で横取りし、このディレクトリのファイルを返す
（`e2e/fonts.ts`、全 spec 共通の fixture は `e2e/helpers.ts`）。`pnpm ogp` も同じフォントで撮る。

## なぜ置くか

以前の E2E は、プロキシの奥で Google Fonts の応答が固まって `goto` がタイムアウトするのを避けるため、
フォントの取得を遮断していた。そのためテストは端末ごとの代替フォントで描かれ、手元と CI で字幅が違い
（Deck 右端の余りが 1280px で手元 65px・CI 26px）、本番の IBM Plex でだけ起きる折り返しやはみ出しを
捕まえられなかった。ファイルを固定すると、手元でも CI でも本番と同じ Plex の字幅になる。

Deck のメニュー名やバス名など幅を決めるラベルの多くは日本語で、アプリの日本語フォントは端末任せ
（`"Hiragino Sans","Noto Sans JP",system-ui`）なので、テストでは日本語も Noto Sans JP に固定する。
Deck のメニューの ▾ やパネルの ✕ は Plex にも Noto Sans JP にも無いため、記号として Noto Sans Symbols 2
も置く。日本語と記号は、テスト用のスタイルシートで Plex 各書体と "Hiragino Sans" / "Noto Sans JP" の
名前にも当てている（理由は `e2e/fonts.ts` のコメント）。

## 出どころ（npm の fontsource、すべて SIL Open Font License 1.1）

ファイルは各パッケージの `files/` から無加工でコピーした。

ライセンス文（`OFL-*.txt`）は、fontsource が元にしている Google Fonts のリポジトリ
（`google/fonts` の `ofl/<書体>/OFL.txt`）からそのまま取った。npm パッケージ同梱の `LICENSE` は
著作権表示が欠けているものがある（Noto Sans JP は `Google Inc.` だけで、フォント自身の name テーブルにある
Adobe の著作権と Reserved Font Name 'Source' が無い。Plex は Reserved Font Name "Plex" が無い）ため。

| パッケージ | 版 | ファイル | ライセンス |
| --- | --- | --- | --- |
| `@fontsource/ibm-plex-sans` | 5.3.0 | `ibm-plex-sans-latin-{400,500,600}-normal.woff2` | `OFL-ibm-plex-sans.txt` |
| `@fontsource/ibm-plex-sans-condensed` | 5.3.0 | `ibm-plex-sans-condensed-latin-{600,700}-normal.woff2` | `OFL-ibm-plex-sans-condensed.txt` |
| `@fontsource/ibm-plex-mono` | 5.3.0 | `ibm-plex-mono-latin-{400,500}-normal.woff2` | `OFL-ibm-plex-mono.txt` |
| `@fontsource/noto-sans-jp` | 5.3.1 | `noto-sans-jp-japanese-{400,500,600}-normal.woff2` | `OFL-noto-sans-jp.txt` |
| `@fontsource/noto-sans-symbols-2` | 5.3.0 | `noto-sans-symbols-2-symbols-400-normal.woff2` | `OFL-noto-sans-symbols-2.txt` |

- Plex は `index.html` が Google Fonts に頼んでいる太さだけ、latin サブセットだけ（UI に latin-ext の字は無い）。
- Noto Sans JP は UI の日本語が使う太さ（本文 400・ボタン 500・バス名などの 600）。fontsource の
  `japanese` サブセットは1ファイルに仮名と常用の漢字が入っていて、unicode-range で分かれた小さなファイル
  （百数十個）を選ぶ手間が要らない。
- 合計 約 3.9 MB（woff2 のみ。うち Noto Sans JP が 3.4 MB）。package.json の依存には入れていない。

取り直すときは `npm pack @fontsource/<名前>@<版>` を作業用のディレクトリで展開し、上の表のファイルと
`google/fonts` の `OFL.txt` を差し替える。太さを足したら `e2e/fonts.ts` の表も合わせる。
