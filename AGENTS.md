# AGENTS.md — 改修スタッフ（AI・人）向けの決まりごと

このリポジトリは「局面復習帳」。将棋の画面のスクショ・書籍の図面・盤の写真から局面を読み取り、
エンジン（つようら王11micro）で詰将棋／必至／逃れ／次の一手／課題局面に分けて復習する Android 向け PWA。
サーバーなし・ビルドなし。素の JavaScript（ES modules）を GitHub Pages でそのまま配信している。
詳しい仕組みは HANDOFF.md。ここには作業の決まりだけを書く。

## 必ず守ること
1. **1回の作業で1つの変更**。頼まれていないことは直さない（ついでの整理・名前の変更・書式の変更もしない）。
2. 変更したら **`node tools/check.mjs` を実行して「合格」を確かめる**。不合格なら直してから終える。
3. ブラウザに配信するファイル（js/ css/ index.html など）を変えたら、**sw.js の `VER` を1つ上げる**（例 'v9' → 'v10'）。上げないと利用者の端末に新しい版が届かない。
4. 触らないもの: `engine/`（エンジン本体）、`templates/`（駒の手本データ）、`data/`、`test/cases.json`、`LICENSES.md`。
5. 新しいライブラリ・ビルド手順・npm パッケージを足さない。外部サーバーへの通信を足さない。
   （例外: `js/sync.js` の同期だけが api.github.com と通信する。利用者が設定で鍵を入れたときだけ動く。2026-12-08 に利用者が選んだ）
   （例外: アプリ内の更新。Windows 版（`desktop-app/main.cjs`）と Android アプリ版（`js/native.js`・`UpdaterPlugin.java`）は、設定の「更新を確かめる」「更新する」を押したときだけ GitHub のリリース「windows-app」「android-app」に問い合わせ、新しい版を取ってくる。2026-12-12 に利用者が望んだ）
   （例外: 人間の推定選択率のモデル。設定で「モデルを取り込む」を押したときだけ、Windows 版（`desktop-app/main.cjs`）と Android アプリ版（`UpdaterPlugin.java`）が github.com の nyoki-mtl/shogi-human-policy のリリースから取ってくる。2026-12-23 に利用者が望んだ）
   （例外: `android-app/`（Android アプリ版）と `desktop-app/`（Windows 版）の中だけは npm とビルド手順を使う。Web 版はビルドなしのまま）
6. コメントと画面の文言は日本語。画面の文言は短く、利用者向けの言葉で（内部の用語や英語の略語を出さない）。
7. `labtest/`（動作確認用の画像）はコミットしない。
8. 作業は `inkling/<内容>` のブランチで行い、main には直接コミットしない。終わったら、何をどう変えたかを日本語で3〜5行にまとめる。

## ファイルの地図
| ファイル | 役割 |
|---|---|
| index.html / css/app.css | 画面の枠と見た目 |
| sw.js | オフライン用のキャッシュ（VER）と、エンジンを動かすためのヘッダー付与 |
| js/app.js | 画面の切り替え（#home #inbox #list #review #settings）、ホーム・取り込み・一覧・設定 |
| js/views/editor.js | 読み取り結果の確認・修正画面（駒の配置、持ち駒、手番、四隅） |
| js/views/problem.js | 問題を解く画面（正誤判定、別の詰み手順、不正解のときのエンジンの応手） |
| js/ui/board.js | 盤の表示と、タップで指す操作 |
| js/ui/evalgraph.js | ビジョンの対局後の評価値グラフ、指し手の一覧、KIF のコピー |
| js/ui/theme.js | 画面の明るさ（端末に合わせる／ライト／ダーク） |
| js/ui/fade.js | 画面の切り替えと「正解！」などの表示のフェード |
| js/shogi.js | 将棋のルール（合法手、SFEN、BOD、日本語の棋譜） |
| js/tsume.js / js/tsume-worker.js / js/tsume-core.wasm | 詰将棋ソルバー（変化つきの手順の木）。読みの中心は tools/tsume-core.c を WebAssembly にしたもの |
| js/classify.js | エンジンの解析結果から8種類に分類 |
| js/vision.js | 勝ち／逆転のビジョン（分類の条件、つようら王の応手の選び方、正解・不正解の判定） |
| js/engine.js / js/engine-worker.js | エンジン（WASM）との USI のやりとり、探索スレッドの入口（時計を画面側とそろえる） |
| js/pipeline.js | 取り込み→読み取り→確認→解析の流れと設定 |
| js/recognize/reader.js | 画像から盤・駒・持ち駒・手番を読む（種類ごとの設定は PROFILES） |
| js/recognize/img.js | 画像処理の部品（射影変換、色、連結成分など） |
| js/store.js / js/srs.js / js/util.js | 端末内の保存（IndexedDB）、復習の間隔、小物 |
| js/kifu.js / js/views/kifu.js | 棋譜（KIF / CSA）の読み込みと KIF の書き出し、棋譜から問題をつくる画面 |
| js/human.js / js/human/ | 人間の推定選択率（モデルの取り込み、別スレッドでの計算、レーティング別と振り飛車党プロの表） |
| js/sync.js | 端末どうしの同期（GitHub の非公開リポジトリの JSON 1つと合わせる） |
| js/tasks.js / js/notify.js / js/views/tasks.js | タスク管理（データと計算、通知、画面 #tasks） |
| js/views/task-log.js / js/ui/sleepgraph.js / js/views/task-read.js | 振り返り（#tasks/log の一日ごと、#tasks/habits）、睡眠時間のグラフ、ジャーナリングを読む画面（#tasks/read） |
| js/views/task-focus.js / js/views/task-week.js / js/ui/dragsort.js | 集中の画面（#tasks/focus）、週の見直し（#tasks/week）、長押しの並べ替え |
| tools/check.mjs | 確認テスト |

## 手元で画面を見る
```
python -m http.server 8790
```
ブラウザで http://localhost:8790/ を開く（初回は1回自動で読み込み直す。エンジンを動かすための仕組み）。

## 書き方
- インデント2文字、セミコロンあり、シングルクォート。既存のコードの書き方に合わせる。
- 関数の頭に「何をするか」を日本語1行で書く。
- 画像の読み取り（reader.js）を変えるときは、変更前後で読み取り結果がどう変わったかを必ず報告する。
