# Waitzkin（旧名: 局面復習帳） 引き継ぎシート

> 画面に出るアプリ名は **Waitzkin**（ジョッシュ・ウェイツキン『習得への情熱』への非公式・私用のオマージュ。2026-12-08 に改名）。
> 保存フォルダ（ダウンロード/局面復習帳、%APPDATA%\局面復習帳）・リポジトリ名・URL・アプリのIDは旧名のまま変えない（変えるとデータや上書きインストールが切れる）。

将棋の画面のスクショ・書籍の図面・実物の盤の写真から局面を読み取り、思考エンジンで
「詰将棋／必至／逃れ／次の一手／課題局面／分類なし」に自動で分けて、間隔をあけて復習するアプリ。
Android の Chrome でインストールして使う PWA（サーバーなし、データは端末の中だけ）。
2026-12-07 から、同じ中身を Android アプリ（APK）にした「アプリ版」が本命（下の「Android アプリ版」）。

- 最終更新: 2026-12-02（作成: Claude）ウォーズ・実物の写真に対応、手番の扱いを追加
- 公開URL: https://3sawa4ri.github.io/shogi-review/ ／ リポジトリ: https://github.com/3sawa4ri/shogi-review
- 作業の決まりは AGENTS.md、確認テストは `node tools/check.mjs`、ローカルLLM（Inkling 2 Mini）での改修手順は docs/inkling/
- 前身: 「詰めチャレ復習帳」（その1問目は data/legacy.json から自動で引き継ぐ）

作業を頼むときは、このファイルと、変更したいファイルの全文を一緒に渡し、**1回の依頼で1つの変更**にする。

---

## 1. できること

| 機能 | 中身 |
|---|---|
| 取り込み | 画像を選ぶ／ほかのアプリの「共有」からこのアプリを選ぶ（share_target）／手で入力 |
| 読み取り | 盤の四隅を見つけて正面から見た形に補正し、81マスを駒の手本と照合。アプリの画面では駒台と枚数も読む |
| 確認・修正 | 自信のないマスは点線。駒パレット・持ち駒の増減・手番・180度回転・SFEN貼り付けで直せる。直した結果を手本として覚える |
| 自動分類 | やねうら王（WASM）＋つようら王11micro で MultiPV 解析し、6種類に分ける。詰将棋は変化つきの手順の木を作る |
| 解く | 盤をタップして指す。詰将棋は玉方の応手を「本手順／ランダムな変化」で切り替え、変化ごとに解き直せる |
| 復習 | 分類別・タグ別。Leitner 方式（正解で 1→3→7→14→30日、間違えると翌日） |
| その他 | タグ・メモ、分類の手動変更、SFEN／BOD のコピー、バックアップの書き出し・読み込み、オフライン動作 |

### 画像の種類（PROFILES, js/recognize/reader.js）
| id | 名前 | 盤の探し方 | 持ち駒 | 手番 | 状況（2026-12-02） |
|---|---|---|---|---|---|
| quest | 将棋クエスト | 細い罫線の投影 | 自動（赤い数字） | 下側（先手）の手番 | サンプルで全マス・持ち駒・手番一致 |
| wars | 将棋ウォーズ | 細い罫線の投影 | 自動（黄色の数字、駒の右横） | 最後に動いた駒の光るマスから判定 | 3枚で学習。未学習の駒（先手の香・馬など）は要確認になる |
| kiou | 棋桜 | 細い罫線の投影 | 自動 | 人が選ぶ | 手本なし（サンプル待ち） |
| book | 書籍・図面 | 細い罫線の網目→直線検出→微調整 | 手入力 | 人が選ぶ | 3枚で学習。別の図面で約85〜90%正解。薄い印刷にも対応 |
| photo | 実物の盤の写真 | 直線検出（遠近対応） | 手入力 | 人が選ぶ | 3枚で学習。別の写真で約85%正解 |
| other | その他の画面 | 細い罫線の投影 | 自動 | 人が選ぶ | |

- **手番が分からない画像は、画面で手番を選ぶまで「確定」できない**（自動の解析にも進まない）
- 写真は駒の照合に「線の向きの分布（HOG）」、図面は HOG と「位置を合わせた墨の形」を組み合わせて使う。写真の駒の有無は「盤の地の色と違う画素の割合」でも判定する
- 写真・図面は、見つけた四隅を、補正した盤の上で罫線を探し直して微調整する（refineQuad）
- 詰将棋の本や写真に多い「攻め方の玉がない」形は、編集画面の「詰将棋の形に補う」で、攻め方の玉を隅に置き、残りの駒を玉方の持ち駒にする

---

## 2. ファイル構成

```
index.html              画面の枠（下のタブ）
manifest.webmanifest    アプリ名・アイコン・共有の受け取り（share_target）
sw.js                   オフライン、クロスオリジン分離のヘッダー付与、共有の受け取り
css/app.css             見た目
js/app.js               画面の切り替え。ホーム・取り込み・一覧・復習・設定
js/views/problem.js     解く画面（答え・変化・候補手・タグ・メモ・コピー）
js/views/editor.js      読み取り結果の確認・修正、手入力
js/views/kifu.js        棋譜から問題をつくる画面（#kifu）
js/kifu.js              KIF / CSA の読み込み（駒落ち・局面図つき・Shift_JIS も可）
js/ui/board.js          盤の表示、タップでの指し手入力、駒パレット
js/pipeline.js          取り込み→読み取り→確認→解析の流れ、設定、共有の受け取り
js/classify.js          分類の判定（しきい値 DEFAULTS）
js/engine.js            エンジン（WASM）との USI 通信
js/tsume.js             王手だけの詰将棋ソルバーと変化の木
js/tsume-worker.js      ソルバーを別スレッドで動かす
js/shogi.js             将棋のルール（合法手・王手・SFEN・USI・日本語表記・BOD）
js/recognize/img.js     画像処理の部品（HSV・膨張収縮・連結成分・射影変換）
js/recognize/reader.js  盤の検出・マスの照合・駒台・学習
js/store.js             IndexedDB（positions / images / templates / kv）
js/sync.js              端末どうしの同期（GitHub の非公開リポジトリ）
js/srs.js               復習の間隔
js/util.js              小物（エスケープ、トースト、コピー など）
engine/                 やねうら王 WASM（GPLv3）と評価関数（MIT）
templates/<種類>/       駒の手本の初期データ（quest は PNG、wars・photo は vectors.json）。初回に IndexedDB へ取り込む
data/legacy.json        詰めチャレ復習帳からの引き継ぎ
test/                   検証用（cmp.mjs: 合法手を python-shogi と比較、tsume_test.mjs）
LICENSES.md             ライセンスとエンジンのビルド方法
```

外部ライブラリなし、ビルド工程なし（ES Modules をそのまま読む）。

---

## 3. データ

### 3.1 局面（IndexedDB の positions）
```
{ id, sfen, status, category, manualCategory, reason,
  imageId, profile, quad: [[x,y]×4], readInfo: {unsure, problems, found, handsAuto},
  analysis: {lines, threat, engine, analyzedAt, autoCategory},
  answer: {type: 'tree'|'line'|'candidates', ...},
  tags: [], note, box, due, history: [{at, ok}], source: 'image'|'manual'|'legacy'|'kifu', kifu: {name, ply, played, why, loss},
  createdAt, updatedAt, error }
```
- status: `reading → review（確認待ち）→ queued → analyzing → ready`、失敗は `error`
- quad は「読み取り時の縮小画像（長辺1800px）」の座標
- answer.type
  - `tree`: 詰将棋。`tree` の形は下の 3.2
  - `line`: 必至・逃れ・次の一手・分類なし。`accepted`（正解とする最初の手）、`pv`、`pvJa`
  - `candidates`: 課題局面。`lines`（上位3手）

### 3.2 詰将棋の木
```
攻め方ノード {m: USI, j: 日本語, d: [玉方ノード…]}   d が空 = その手で詰み
玉方ノード   {m: USI, j: 日本語, n: 残り手数, a: [攻め方ノード…]}  先頭が本手順（最長抵抗）
```

### 3.3 表記
- 盤のマス番号 `i = (段-1)*9 + (9-筋)`（0 が9一、80 が1九）。SFEN の並びと同じ
- 駒の値: 先手は正、後手は負。1歩 2香 3桂 4銀 5金 6角 7飛 8玉 9と 10成香 11成桂 12成銀 13馬 14龍
- 指し手は USI（`7g7f`, `2c2b+`, `P*5c`）

### 3.4 そのほかの保存
- templates: `{profile, kind: 'piece'|'digit', label, vec, red}`。vec は 40×44（画面）、144次元のHOG（写真・図面）、16×24（数字）。1つの駒につき最大24個
- kv: `settings`（エンジン・しきい値・既定の画像の種類）、`seededLegacy`、`deleted`（消した局面・言葉の {id: 日時}）、`sync`（同期先と鍵）、`syncState`（最後の同期）
- localStorage: `tq-mode`（本手順／ランダム）、`coi-reloaded`

---

## 4. 守ること

1. **ファイルを変えたら sw.js の `VER` を上げる**。新しいファイルを足したら `SHELL` にも足す
2. **IndexedDB のストア名・項目名を変えない**。変えるときは `store.js` の `DB_VER` を上げ、移行処理を書く
3. **sw.js のヘッダー付与（isolate）を消さない**。消すとエンジンが動かなくなる（SharedArrayBuffer が使えない）
4. 外部ライブラリ・ビルド工程を増やさない
5. 画面に出す文字列は `esc()` を通す
6. エンジンを入れ替えたら LICENSES.md を更新する（GPLv3 のため、対応するソースの場所を明記）
7. `js/shogi.js` を直したら `test/cmp.mjs` で合法手の一致を確かめる

---

## 5. 確かめ方

```
python -m http.server 8000      # このフォルダで
```
PC の Chrome で `http://localhost:8000/` を開き、開発者ツールでスマホ表示にする。
最初の1回は自動で再読み込みされる（クロスオリジン分離のため）。

チェックリスト:
- [ ] ホームが表示され、「詰将棋 1」（引き継いだ1問）がある
- [ ] 取り込みで将棋クエストのスクショを選ぶと、確認なしで「詰将棋」に分類される
- [ ] その問題で ▲5三歩打 → ▲4二角打 → 応手に合わせて ▲4五金打／▲5一金打 で「正解！」
- [ ] 「答えを見る」→ 変化「△同金 ▲4二金打」の「解く」→ ▲4二金打 で「変化も正解！」
- [ ] BOD をコピーすると盤面図が得られる
- [ ] 局面を入力 → マスを押すと駒パレットが出て、置ける
- [ ] 開発者ツールで「オフライン」にして再読み込みしても、表示とエンジンが動く
- [ ] `node test/cmp.mjs` が `bad 0`

---

## 6. 分類の判定（js/classify.js）

上から順に当てはまったものに決める。数値は設定画面で変えられる。

1. **詰将棋**: エンジンが詰み（mate>0）を返し、王手だけの詰みが tsume.js で見つかる。
   エンジンが詰みを返さなくても、最善手の評価値が `hisshiProbeCp` 以上なら tsume.js で探す
2. **必至**: エンジンの詰み手順に王手以外の手が入る。または、最善手を指したあと相手番でエンジンが「詰まされる」を返す
3. **逃れ**: 王手されている、または手番をパスすると相手に詰みがある。そのうえ `escapeLoseCp` より上の手が1つだけ
4. **次の一手**: 最善手と次善手の差が `nextGap` 以上、かつ最善手が `nextMinEval` 以上
5. **課題局面**: 1位と3位の差が `closeGap` 以内、かつ形勢が `closeMaxAbs` 以内
6. **分類なし**

注意: 思考時間（`movetimeMs`）で結果が変わる。境目の局面は、時間を延ばして「解析し直す」と安定する。

---

## 7. 既知の制約と、次にやること

- 棋桜の手本がまだない。サンプル画像で読み取りを確かめ、手本を templates/ に追加する
- ウォーズは学習した3枚に出てこない駒・数字（例: 先手の香、馬、「3」）を読み違える。直して確定すると覚える
- 写真は駒の向き・光の具合で読み違いが残る（約85%）。直すほど良くなる
- 書籍・写真の持ち駒は手入力。文字認識（OCR）を足す余地あり
- ウォーズで後手番の自分の対局を見ていて盤が反転している場合は、「盤を180度回す」で直す
- エンジンは端末ごとに速さが違う。遅い端末では思考時間を延ばすと分類が安定する
- 正誤の記録は端末の中だけ。機種変更の前に書き出す

### 手本の初期データを作り直すとき
学習用の画像と正解の SFEN を用意し、アプリの `read()` → `learn()` を順に呼んでから、
IndexedDB の templates を種類ごとに `templates/<種類>/vectors.json`（`[{kind, label, vec, red}]`）へ書き出す。
画像には他の人の対局者名などが写るので、リポジトリには入れない。

### 依頼文のテンプレート
```
あなたは「局面復習帳」という PWA を保守しています。
添付の HANDOFF.md を読み、4章「守ること」を必ず守ってください。

【やりたいこと】
（例：タグの一覧で、タグ名を変えられるようにしたい）

【対象ファイル】
（全文を添付）

【お願い】
- 変更箇所を「変更前」「変更後」の形で示してください
- 5章のチェックリストのうち、確かめるべき項目を挙げてください
- sw.js の VER を上げる必要があるかも書いてください
```

## 2026-12-02 の変更
- 編集画面: マスを押すたびに駒選びの処理が積み重なり、1つ選ぶと前に押したマスまで同じ駒になる不具合を修正。
  「置く駒」ツールバー（先手/後手・成駒・消す）で駒を選び、マスを続けて押して置く方式に変更。同じ駒のマスを押すと消える。
- 平手の初期配置ボタン、BOD（柿木形式）の貼り付け（Position.fromBOD）を追加。
- 画像の種類に「自動で判別」(PROFILES.auto) を追加し既定にした。quest/wars/book/photo で読み、自信のないマス＋矛盾×3（盤が見つからなければ+60）が最小のものを採用。read() の結果に profile を含める。
- 白地に赤罫線の盤面図は「書籍・図面」で読む（labtest の diag1: 81マス中8マス違い、主に後手駒の向き）。確定すると手本が増えて次から良くなる。
- ホームに「スマホのアプリとして使う」カード（beforeinstallprompt を保持してボタンで出す。出ないときは Chrome メニューの案内）。display-mode: standalone なら出さない。
- 編集画面の画像部分は touch-action を pan にして、指でスクロールできるようにした（四隅の丸だけが指を奪う）。BoardView.showOverlay は中身の要素を作り直すようにした。
- 棋桜を turn: 'lastmove' に。自動判別のときは画面系（wood）なら種類に関係なく色付きマスを探す。移動元と移動先の両方が強調されている場合は、駒のある方を移動先とみなす。
- 出題: 詰将棋で解答の木にない王手を指したら、tsume.js の solveDefense（玉方手番から詰むか）をワーカーで調べ、詰むなら「別の詰み手順」として正解にして続行。
  不正解の手は盤に指したうえで、つようら王に2秒（multipv 1）読ませて応手を指し、詰まされる手数や評価値と読み筋を表示する（全分類共通）。
- 持ち駒（図面・写真）: 盤上にない駒を数え（missingPieces）、盤の外を探す。図面は盤の右（先手）・左（後手）の縦書きの文字を1文字ずつ切り、
  その画像の盤上の駒を手本にして照合（localTemplates）、漢数字は横画の数で読む（numeralOf、四以上は残りの枚数）。写真は盤の外の白っぽい駒を探し、向きで先後を決める。
  図面で片方の持ち駒しか見つからず残りが3枚以下なら、残りをもう片方の持ち駒にする。labtest の book2・book3・diag1・photo1 で一致、book1 は後手の歩が1枚少ない。
- 編集画面の駒数の確認は、読み取り時の結果ではなく今の盤面で毎回計算する。持ち駒の±を押した駒は「要確認」から外す。
- 将棋クエストの駒台が盤の上下にある画面（詰めチャレの出題画面など）に対応。handBlobs は盤の左右に加えて上下も探し、上が後手・下が先手。学習時の並びは左から 歩→香→桂…。
- 手本の追加配布: templates/<profile>/extra-<番号>.json を、端末ごとに kv の seedExtra:<profile> で一度だけ足す（EXTRA の番号を上げると配布）。
  quest の extra-1 は駒の絵柄が違う画面（labtest の quest2）から作った。作り方は labtest/export_quest_extra.py。
- 駒台の駒の切り出し（handCell）で、駒の外の背景と枚数の赤い数字を駒の木の色で塗りつぶしてから照合する（ウォーズは手本との相性で従来どおり: cleanHand: false）。
  盤の上の駒台（後手）の数字は駒の左上に出る。digitCrop の盤の左端による制限は左右の駒台のときだけにした。
  手本のない数字（4〜9）は、ブラウザの字体で描いた数字で補う（synthDigits）。labtest の quest3 で持ち駒すべて一致（extra-2 を作る前から）。

## 勝ちのビジョン／逆転のビジョン（v13）
- 「分類なし」のうち、上位3手の差が visionGap(200)以内で、最善手の評価値が +visionEdge(200)以上なら勝ち、−visionEdge 以下なら逆転。偏りが visionMaxAbs(3000)超は対象外。判定は js/vision.js の visionCheck。課題局面（差80以内・偏り1500以内）の後に判定する。
- 出題は対局形式（problem.js の visionMove）。最初の手は上位3手に入っていること。以後、1手ごとにつようら王が1秒読んで応手。応手の候補は「指したあと挑戦者の評価値が最初+300に届かない手」（自滅しない手）だけに絞り、その中から選ぶ（勝ち=上位3手から等しい確率で1つ、逆転=半分は最善・残りは次善〜5番目）。どの候補手でも+300に届く（最善の応手でも防げない）ときに、最善の応手を盤に指して正解。勝ちは−500で不正解、逆転は詰まされる形で不正解。20手で目標に届かなければ不正解。
- 初回起動時に、保存済みの候補手の評価値から既存の「分類なし」を振り分け直す（pipeline.js migrateVision、解析し直し不要）。手で分類を変えた局面も、保存済みの候補手から対局形式で出題する（answerOf）。
- 数値（+300/−500/20手/1秒/候補手の数）は js/vision.js の定数。


## Android アプリ版（2026-12-07〜）

### なぜ作ったか
Chrome の PWA は、データ（IndexedDB）が Chrome の中にある。2026-12-05、Chrome の保存領域が空になって
溜めた局面がすべて消えた（バックアップなし、復旧できず）。Chrome の操作や自動削除の影響を受けないよう、
Capacitor で同じ HTML/JS を APK に包んだ。Web 版（GitHub Pages）もこれまでどおり動く。

### しくみ
- `android-app/` に Capacitor の Android プロジェクト。`copy-web.mjs` がリポジトリ直下の Web 版を `www/` に写して APK に入れる。
  ビルド手順と npm を使うのはこのフォルダの中だけ（AGENTS.md の例外。Web 版はビルドなしのまま）
- エンジン（WebAssembly のスレッド）に要る SharedArrayBuffer: `MainActivity.java` が配信元 `https://localhost` を
  `Profile#setCrossOriginIsolatedAllowlist` に載せ、各ファイルに `Document-Isolation-Policy` を付ける。
  androidx.webkit 1.18.0 以降、端末の Android System WebView 153 以降が必要
- アプリ版では Service Worker を登録しない（`js/native.js` の `inApp` で判定）
- `BackupPlugin.java`：書き出しと自動バックアップを共有の「ダウンロード/局面復習帳」へ保存（アプリを消しても残る）。
  自動バックアップは局面が変わって20秒後・アプリを閉じたとき・設定の「今すぐバックアップ」で `自動バックアップ.json` を上書き。
  最初から入っている問題（legacy）しかないときは書き出さない。入れ直すと前のファイルに上書きできず「(1)」つきの別名になる
- `SharePlugin.java`：他のアプリの「共有」から画像を受け取る（manifest の SEND / SEND_MULTIPLE）。画面側は `takeShared()`
- 設定のバージョン欄はアプリ版では「アプリ版（sw.js の VER の番号）」。更新は設定の「更新を確かめる」→「更新する」（下の「アプリ内の更新」）
- APK の版の番号（versionCode）は sw.js の VER の数字（build.gradle が読む）。PC で作っても GitHub で作っても同じ

### アプリ内の更新（2026-12-12〜）
- GitHub Actions（`.github/workflows/android-app.yml`）が main の更新ごとに APK を作り、リリース「android-app」の `waitzkin.apk` を差し替える
- 署名は利用者の PC の `debug.keystore`（Android Studio ▶ と同じ鍵）。Secrets の `ANDROID_DEBUG_KEYSTORE` に base64 で預けてある。
  鍵が違うと上書きできない（インストール画面で失敗するだけで、データは消えない）。Actions のログ「鍵を用意する」に鍵の SHA256 が出る
- 鍵の預け方（PC の PowerShell で1回だけ）:
  `[Convert]::ToBase64String([IO.File]::ReadAllBytes("$env:USERPROFILE\.android\debug.keystore")) | Set-Clipboard`
  → GitHub のリポジトリ → Settings → Secrets and variables → Actions → New repository secret、名前 `ANDROID_DEBUG_KEYSTORE`、値に貼り付け
- 「更新を確かめる」: `js/native.js` がリリースのコミットと、アプリに入っている `build-info.json`（Actions が書く）を比べる。PC で作った APK には build-info.json がないので、いつも「新しい版あり」になる
- 「更新する」: `UpdaterPlugin.java` が APK をアプリのキャッシュに取ってきて、Android のインストール画面を開く（「更新」を押すのは利用者。ストア外のアプリなので省けない）。
  最初の1回は「この提供元のアプリを許可」の画面を開くので、オンにして戻り、もう一度押す
- この仕組みが入る前の APK には UpdaterPlugin がないので、ボタンは出ない。一度だけ PC から ▶ で入れる

### APK の作り方（Windows の PC）
```
cd shogi-review
git pull
cd android-app
npm.cmd install        # 初回と、package.json が変わったときだけ
npm.cmd run sync       # Web 版のファイルを写す（Web 版を変えたら毎回）
```
Android Studio で `android-app/android` を開き、スマホを USB（またはワイヤレス デバッグ）でつないで ▶。
- PowerShell では `npm` が実行ポリシーで止まるので `npm.cmd` を使う。Node.js 24 以上が要る
- **同じ PC でビルドし続ける**（署名が PC ごとに違い、別の PC の APK は上書きできない。入れ直すとデータが消える）
- Android Studio の「AGP Upgrade Assistant」は押さない（Capacitor の版と合わなくなる）
- 入れ直すときは、先に「今すぐバックアップ」→ 入れ直し → 設定の「読み込む」でダウンロード/局面復習帳のファイルを選ぶ

## 端末どうしの同期（2026-12-08〜）

スマホ（アプリ版）・PC（Web 版）・サブスマホで同じ局面と記録を使うためのしくみ。
利用者の GitHub の**非公開**リポジトリに `shogi-lab-sync.json` を1つ置き、各端末がそれと合わせる（`js/sync.js`）。
外部への通信は AGENTS.md の例外。設定で鍵を入れた端末だけが通信する。

### 同期するもの・しないもの
- する: 解析済み（ready / error）の局面（正誤記録・タグ・メモ・解析結果ごと）、マインドセットの言葉、消した記録
- しない: 元の画像（重いので。ほかの端末では一覧のサムネイルが出ないだけで、解くのには困らない）、設定（スレッド数など端末ごとに違う）、駒の手本、読み取り・解析の途中の局面（解析が終わると同期される）

### 合わせ方
- 同じ局面がどちらにもあるとき: タグ・メモなどの中身は `updatedAt` が新しいほう、復習の段階（box）と次の日付（due）は最後に解いたほう、正誤記録（history）は両方を合わせて日時順（最新50件）
- 消したとき: `kv.deleted` に日時を残し、同期ファイルにも載せる。消した日時より後に直された局面は残す
- 書き込みはファイルの sha を添えて行い、ほかの端末が先に書いていたら読み直して合わせ直す（最大4回）
- 中身が変わっていなければ書き込まない（コミットが増えすぎないように）
- いつ: 起動の3秒後、局面や言葉が変わって1分後、アプリを閉じるとき（変更があれば）、2分以上たって開き直したとき、設定の「今すぐ同期」

### はじめ方（利用者向け）
1. GitHub で新しいリポジトリを **Private** で作る（例: `shogi-review-data`）。中身は空でよい
2. 鍵（fine-grained personal access token）を作る: GitHub の右上アイコン → Settings → Developer settings →
   Personal access tokens → Fine-grained tokens → Generate new token
   - Expiration: 選べるいちばん長い期間（切れたら作り直して各端末に貼り直す）
   - Repository access: Only select repositories → 1. のリポジトリだけ
   - Permissions → Repository permissions → **Contents: Read and write**（ほかは不要）
   - できた鍵（`github_pat_…`）をコピー。画面を閉じると二度と表示されない
3. まず**記録がいちばん多い端末**（SH-54B）で、設定 →「ほかの端末と同期」に `ユーザー名/リポジトリ名` と鍵を入れて「保存して同期を始める」
4. PC・サブスマホでも同じリポジトリ名と鍵を入れる
   - PC: https://3sawa4ri.github.io/shogi-review/ を Chrome か Edge で開く
   - サブスマホ（Android）: アプリ版を入れる（同じ PC の Android Studio でそのスマホに ▶）か、Web 版を開く
- 鍵はその端末の中（IndexedDB の kv）だけに保存し、書き出すバックアップには入れない
- 「この端末の同期をやめる」は鍵を消すだけ。データは端末にもリポジトリにも残る

### 消えてしまった局面を取り戻したいとき
同期のたびにリポジトリにコミットが残る。GitHub で `shogi-lab-sync.json` → History から戻したい版を開き、
Raw をファイルに保存して、設定の「読み込む」で選ぶ（同期ファイルはバックアップと同じ形なので読み込める。
端末にあるほうが記録が新しい局面はそのまま残る）。

## Windows 版（2026-12-08〜）

### なぜ作ったか
PC でも Chrome の保存領域に頼らず、スマホのアプリ版と同じように使うため。データは同期（上の「端末どうしの同期」）でスマホとそろえる。

### しくみ
- `desktop-app/` に Electron の殻。`copy-web.mjs` がリポジトリ直下の Web 版を `www/` に写して中に入れる（中身は変えない）
- `main.cjs` が `app://local/` から www/ を配信し、エンジンに要るクロスオリジン分離のヘッダー（COOP / COEP）を付ける。Service Worker は使わない（`js/native.js` の `inApp` が真になる）
- データ（IndexedDB）は `%APPDATA%\局面復習帳` に入る。Chrome とは別で、アンインストールしても消さない設定
- `preload.cjs` が `window.desktopApp.save()` を渡し、書き出しと自動バックアップは「ダウンロード\局面復習帳」に保存（Android と同じ動き）
- 設定のバージョン欄は「Windows版（番号）」。番号は sw.js の VER
- アプリの外へのリンクはふだんのブラウザで開く

### 配り方
- GitHub Actions（`.github/workflows/windows-app.yml`）が windows-latest でインストーラーを作る
- main に Web 版や desktop-app/ の変更が入るたびに、リリース「windows-app」の exe を差し替える。
  ダウンロード先はいつも同じ: https://github.com/3sawa4ri/shogi-review/releases/download/windows-app/kyokumen-fukushucho-setup.exe
- 署名していないので、初回は「Windows によって PC が保護されました」→「詳細情報」→「実行」が要る
- 新しい版は、設定の「更新を確かめる」→「更新する」で入る（2026-12-12〜）。この仕組みが入る前の版だけは、同じ exe を手で入れ直す（データは残る）

### アプリ内の更新（2026-12-12〜）
- Actions が作るとき、作ったコミットを `desktop-app/build-info.json` に書いてアプリに入れる
- 「更新を確かめる」で `main.cjs` が GitHub のリリース「windows-app」を見て、リリースのコミットが自分と違えば新しい版ありとする
  （番号はリリース名「Windows版（vNN）」から）。手元で作った版（build-info.json なし）はいつも「新しい版あり」になる
- 「更新する」で exe を一時フォルダに取ってきて `/S --updated --force-run` で起動し、アプリは閉じる。
  画面なしで前と同じ場所に上書きし、終わると起動し直す（electron-updater と同じ指定）。ブラウザを通さないので SmartScreen の警告は出にくい
- 外への通信はこのボタンを押したときだけ（AGENTS.md の例外）。古い殻（`desktopApp.updateCheck` がない版）ではボタンを出さない
- Android アプリ版の同じ仕組みは「Android アプリ版」→「アプリ内の更新」

### 手元で動かす
```
cd desktop-app
npm install
npm start          # Web 版を写して起動
npm run dist       # インストーラーを dist/ に作る（Windows の PC で）
```

## 2026-12-08 の追加（マインドセット・まとめてタグ・マルチスレッド・棋譜解析）

- マインドセット: 名言に `author`（著者名）・`book`（著書名）を追加。`source` は「出典メモ」（ページ・場面）として残す。表示は「著者『著書』 出典メモ」。一度書いた値は入力候補（datalist）に出る。タグはその場で新しく足せる。`allTags()` は局面と名言の両方のタグを返す。
- 一覧の「まとめてタグ付け」: 行を選んで、タグを付ける・外す。
- マルチスレッド: エンジンの USI は画面と同じスレッドで動くため、Worker の空きが足りないままスレッド数を増やすと、新しい Worker の読み込みを待って画面ごと止まっていた（元の空きは4つ）。`engine.js` の `_growPool()` で「スレッド数＋2」の Worker を先に読み込んでから `setoption Threads` を送る。Emscripten の内部名（PThread.R / Ga / Ua）に頼っているので、エンジンを作り直したら確かめること。
- 棋譜解析（`#kifu`）: 各局面をつようら王で短く（既定1秒、候補2手）読み、次の局面を拾って `source: 'kifu'`・タグ「棋譜解析」で解析待ちに入れる。
  - 詰み（同じ側の連続する詰みは最初の1局面だけ）、評価値が `hisshiProbeCp` 以上（必至の候補）
  - 次の一手: 最善手と次善手の差が `nextGap` 以上
  - 悪手: 実戦の手で評価値が指定点数以上下がった（手番側の評価値が −1500〜3000 のときだけ）
  - その後の通常の解析で「分類なし」になったものは自動で消す。解析中にアプリを閉じると止まる（続きからはやり直さない）。KI2 形式は未対応。

## タスク管理（2026-12-09〜）

下のタブ「タスク」（#tasks）と、その中の「振り返り」（#tasks/log）。ジョッシュ・ウェイツキン『習得への情熱』の考え方（小さな円を描く、緊張と回復の波、結果より過程、自分のきっかけ）を通知の言葉に使う。

- 朝、起床の時刻（初期値は今）と「今日は何時まで起きているか」を決めて「今日を始める」→ 就寝までの残り時間を上の帯とホームに出す。就寝は0〜47時で選ぶ（25時＝翌1時。泊まり勤務のため）。始めた日は就寝の時刻まで続き（朝4時を越えてもよい）、始めていない・終わったあとは朝4時で切り替わる
- 種類: 今日 / 毎日 / プロジェクト（％で進み具合、日ごとの記録を残す）/ 今月 / 今年。前の区切りのやり残しは「今日へ（今月へ・今年へ）」か「やめる」
- 毎日のタスクとプロジェクトを × で外すと「やめた」になり、振り返りに残る（戻せる）。今日・今月・今年のタスクは消える
- ✎ でタスクの名前・タグ（空白で区切る、小さく表示）を直し、↑↓で並べ替える（order。並べ替えていないものは作った順で後ろ。通知の「次のひとつ」もこの順）。選びかけの起床・就寝の時刻は localStorage の taskTimeDraft に残り、タスクを書いて画面が描き直されても戻らない
- 「今日のひとこと」に1日の振り返りを書く。振り返り画面に、毎日のタスクの直近14日・続いた日数、プロジェクトの7日の伸び、日ごとの記録
- 通知（タスク画面の下で入れる。設定はこの端末だけ）: 就寝の何分前（3時間〜15分前から選ぶ）、就寝の時刻、集中の区切り（25/50/90分ごと、始めた時刻から）。区切りの通知には「次のひとつ」（まだのタスクの先頭）を添える
  - Android アプリ版: `@capacitor/local-notifications` の予約通知。アプリを閉じても届く（正確な時刻の許可は求めないので、数分ずれることがある）。通知の番号は 7100〜7299
  - Windows 版・Web 版: 開いている間だけ（Windows 版は最小化してもよい）
- データ: kv の tasks / taskDays（同期とバックアップに入る）、taskNotify（通知の設定。同期しない）。計算は js/tasks.js（確認テストあり）、通知は js/notify.js、画面は js/views/tasks.js

### アプリ版の更新（この変更のときだけ）
Android アプリ版は通知のための部品が増えたので、PC で `git checkout main` → `git pull` のあと、`cd android-app` → **`npm.cmd install`** → `npm.cmd run sync` → Android Studio で実行先を実機に選んで ▶。
