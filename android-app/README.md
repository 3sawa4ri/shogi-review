# 局面復習帳 Android アプリ版（試作）

Web 版（リポジトリ直下の HTML/JS）を、そのまま Android アプリ（APK）の中に入れて動かすための殻です。
Capacitor を使っています。Web 版はこれまでどおりビルドなしで、ここだけが例外です。

## なぜアプリにするのか
Chrome で開く Web 版は、データが Chrome の中に保存されます。Chrome の閲覧データ削除や、空き容量が少ないときの自動削除で消えることがあります。
アプリ版では、データがアプリ専用の領域に入るので、Chrome の操作では消えません。
さらに、局面が変わると「ダウンロード/局面復習帳/自動バックアップ.json」に自動で書き出します。アプリを消してもこのファイルは残るので、入れ直したあと設定の「読み込む」で戻せます。

## 必要なもの（PC）
- Android Studio（最新版）
- Node.js 24 以上
- スマホ側: Android System WebView が 153 以上（Play ストアで「Android System WebView」を更新）

## APK の作り方
```
cd android-app
npm install       # Windows の PowerShell では npm.cmd install
npm run sync      # Web 版のファイルを www/ に写して、Android のプロジェクトに入れる（npm.cmd run sync）
```
Android Studio の Open で `android-app/android` を開き、スマホを USB でつなぎ（開発者向けオプションで USB デバッグをオン）、▶（Run）を押すとインストールされます。

Web 版のファイルを変えたら、`npm run sync` をもう一度実行してからビルドします。

## 気をつけること
- **同じ PC でビルドし続ける**。APK には PC ごとの署名が付き、別の PC でビルドした APK は上書きインストールできません（消して入れ直すとデータが消えます）。
- 入れ直したあとの自動バックアップは「自動バックアップ (1).json」のように別の名前になります（前のアプリが作ったファイルには上書きできないため）。

## 仕組み（改修する人向け）
- `copy-web.mjs` … Web 版のファイルを `www/` に写す
- `android/app/src/main/java/io/github/shogireview/app/MainActivity.java` … エンジンに必要な SharedArrayBuffer を使えるようにする
  （配信元 `https://localhost` を `Profile#setCrossOriginIsolatedAllowlist` に載せ、各ファイルに `Document-Isolation-Policy` ヘッダーを付ける。androidx.webkit 1.18 以降、WebView 153 以降）
- `SharePlugin.java` … 他のアプリの「共有」から画像を受け取る（画面側は `js/pipeline.js` の `takeShared`）
- `@capacitor/local-notifications` … タスク管理の通知（画面側は `js/notify.js`。通知のアイコンは `res/drawable/ic_stat_waitzkin.xml`）
- `BackupPlugin.java` … バックアップのファイルを共有のダウンロードフォルダに保存する（画面側は `js/native.js`）
- アプリ版では Service Worker を登録しない（`js/app.js` の boot）。バージョン欄は www/ の sw.js の VER を読んで「アプリ版（番号）」と出す
- アイコンは `icons/icon-maskable.png` から作った（`android/app/src/main/res/mipmap-*`）
