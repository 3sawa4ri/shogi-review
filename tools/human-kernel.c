// 推定選択率（js/human/net.js）の行列計算。WebAssembly の SIMD で4つずつまとめて計算する。
// 作り直すとき（LLVM 18 で確認）:
//   clang --target=wasm32 -O3 -msimd128 -nostdlib -Wl,--no-entry -Wl,--import-memory -Wl,--export=gemm -Wl,--strip-all -o js/human/kernel.wasm tools/human-kernel.c
#include <wasm_simd128.h>

static float sum(v128_t v) {
  return wasm_f32x4_extract_lane(v, 0) + wasm_f32x4_extract_lane(v, 1) + wasm_f32x4_extract_lane(v, 2) + wasm_f32x4_extract_lane(v, 3);
}

// y[i][j] = x[i]・w[j] + b[j]（x は n×d、w は m×d、y は n×m。b が 0 なら足さない）
void gemm(const float *x, int n, int d, const float *w, int m, const float *b, float *y) {
  int d4 = d & ~3;
  for (int j = 0; j < m; j += 4) {
    int r = m - j < 4 ? m - j : 4;
    const float *w0 = w + (long)j * d, *w1 = r > 1 ? w0 + d : w0, *w2 = r > 2 ? w0 + 2 * d : w0, *w3 = r > 3 ? w0 + 3 * d : w0;
    for (int i = 0; i < n; i++) {
      const float *p = x + (long)i * d;
      v128_t a0 = wasm_f32x4_splat(0), a1 = a0, a2 = a0, a3 = a0;
      int k = 0;
      for (; k < d4; k += 4) {
        v128_t v = wasm_v128_load(p + k);
        a0 = wasm_f32x4_add(a0, wasm_f32x4_mul(v, wasm_v128_load(w0 + k)));
        a1 = wasm_f32x4_add(a1, wasm_f32x4_mul(v, wasm_v128_load(w1 + k)));
        a2 = wasm_f32x4_add(a2, wasm_f32x4_mul(v, wasm_v128_load(w2 + k)));
        a3 = wasm_f32x4_add(a3, wasm_f32x4_mul(v, wasm_v128_load(w3 + k)));
      }
      float s[4] = {sum(a0), sum(a1), sum(a2), sum(a3)};
      for (; k < d; k++) { s[0] += p[k] * w0[k]; s[1] += p[k] * w1[k]; s[2] += p[k] * w2[k]; s[3] += p[k] * w3[k]; }
      for (int t = 0; t < r; t++) y[(long)i * m + j + t] = s[t] + (b ? b[j + t] : 0);
    }
  }
}
