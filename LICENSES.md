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
- relaxed SIMD 版（`engine/yaneuraou.tsuyou.relaxed.wasm`、2026-12-21 追加）: 上と同じ手順に、次の2か所の変更を加えてビルドしたもの。
  `.js` と `.worker.js` は上の版と同じ内容になるので共通で使う。relaxed SIMD に対応しない環境では上の版を使う。
  - `source/Makefile` の WASM 向け設定（`CPPFLAGS += -msimd128` の次の行）に `CPPFLAGS += -mrelaxed-simd` を追加
  - `source/nnue/simd.h` の `m128_add_dpbusd_epi32()`（`#if STOCKFISH` でない側）を次のように変更（Stockfish 側と同じ命令を使う）
    ```cpp
    #else
        #if defined(__wasm_relaxed_simd__)
        // WASM relaxed SIMD: 入力aは0..127（ClippedReLU後）なのでi7として扱える。
        acc = wasm_i32x4_relaxed_dot_i8x16_i7x16_add(b, a, acc);
        #else
        __m128i product0 = _mm_maddubs_epi16(a, b);
        product0         = _mm_madd_epi16(product0, _mm_set1_epi16(1));
        acc              = _mm_add_epi32(acc, product0);
        #endif
    #endif
    ```

## 評価関数: つようら王11micro（engine/eval/nn.bin, progress.bin）

- 作者: やねうら王プロジェクト（https://yaneurao.fanbox.cc/）
- ライセンス: MIT License
- アーキテクチャ: SFNN_ka2_2048_8_64_progress8（FV_SCALE 24）

## このアプリのそれ以外のコード

- 局面復習帳（js/, css/, sw.js ほか）: 個人用に作成。エンジンとはUSIのテキストで通信するだけで、エンジンのコードは含まない
- フォント: Google Fonts（Shippori Mincho B1, Noto Sans JP、SIL Open Font License）
