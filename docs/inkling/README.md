# Inkling 2 Mini を改修スタッフにする手順（Windows のデスクトップPC）

## 1. 準備（1回だけ）
1. Git for Windows を入れる: https://git-scm.com/download/win
2. Node.js（LTS）を入れる: https://nodejs.org/ja/download （確認テスト `node tools/check.mjs` に使う）
3. Python が入っていなければ入れる: https://www.python.org/downloads/ （手元で画面を見るのに使う）
4. リポジトリを手元に置く（PowerShell で）:
   ```
   cd $HOME\Documents
   git clone https://github.com/3sawa4ri/shogi-review.git
   ```
5. Strata で Inkling 2 Mini のエージェントを作り、
   - 作業フォルダ（ワークスペース）を `Documents\shogi-review` にする
   - 指示（システムプロンプト）に `docs/inkling/SYSTEM_PROMPT.md` の中身を貼る
   - ファイルの読み書きとコマンドの実行（`node` `git` `python`）を許可する
   （項目の名前は Strata の画面に合わせて読み替えてください）

## 2. 1件の改修の流れ
1. 最新にする: `git checkout main` → `git pull`
2. 作業用のブランチを作る: `git checkout -b inkling/<内容>`（例 inkling/seikai-color）
3. `TASK_TEMPLATE.md` の枠を埋めて Inkling に渡す
4. 終わったら確認: `node tools/check.mjs` が「合格」、`python -m http.server 8790` で http://localhost:8790/ を開いて目で確かめる
5. GitHub に送る: `git add -A` → `git commit -m "<内容>"` → `git push -u origin inkling/<内容>`
6. Claude に「inkling/<内容> のブランチをレビューして main に入れて」と頼む（レビューで直してから公開されます）

`git push` で GitHub のログインを聞かれたら、ブラウザでのログインを選びます（初回だけ）。

## 3. うまくいかないとき
- 確認テストが「不合格」のまま直らない → `git diff` の結果を Claude に貼って相談
- 変更を全部取り消したい → `git checkout main` → `git branch -D inkling/<内容>`
- 画面が古いまま → ブラウザで Ctrl+Shift+R（sw.js の VER を上げたかも確認）
