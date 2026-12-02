# ライセンス

## 思考エンジン: やねうら王（engine/yaneuraou.tsuyou.*）

- 著作権者: やねうらお 氏ほか（https://github.com/yaneurao/YaneuraOu）
- ライセンス: GNU General Public License v3（全文は `engine/COPYING.txt`）
- 対応するソースコード: https://github.com/yaneurao/YaneuraOu のコミット `550a822a8e87ea893f4e78fc40d8f0cd5aefa80e`
- ビルドの方法（このアプリ用に WebAssembly 化したもの）:
  - Emscripten 3.1.43
  - `source/Makefile` の `PTHREAD_POOL_SIZE=32` を `4` に変更（スマホでの起動を軽くするため）
  - `python3 tools/build/nnue_arch_gen.py SFNN_ka2_2048_8_64_progress8 nnue/architectures`
  - `make tournament COMPILER=em++ TARGET_CPU=WASM YANEURAOU_EDITION=YANEURAOU_ENGINE_SFNN_ka2_2048_8_64_progress8 TARGET=../build/wasm/tsuyou/lib/yaneuraou.tsuyou.js EM_EXPORT_NAME=YaneuraOu_Tsuyou EM_INITIAL_MEMORY_SIZE=134217728`

## 評価関数: つようら王11micro（engine/eval/nn.bin, progress.bin）

- 作者: やねうら王プロジェクト（https://yaneurao.fanbox.cc/）
- ライセンス: MIT License
- アーキテクチャ: SFNN_ka2_2048_8_64_progress8（FV_SCALE 24）

## このアプリのそれ以外のコード

- 局面復習帳（js/, css/, sw.js ほか）: 個人用に作成。エンジンとはUSIのテキストで通信するだけで、エンジンのコードは含まない
- フォント: Google Fonts（Shippori Mincho B1, Noto Sans JP、SIL Open Font License）
