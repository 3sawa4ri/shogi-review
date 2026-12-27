// 画面の明るさ（端末に合わせる／ライト／ダーク）。色は css の light-dark() が、html の data-theme で切り替わる。
// 端末ごとの設定なので、同期やバックアップには入れない。開いた直後の色のちらつきを防ぐため、
// 最初の反映だけは index.html の先頭の短いスクリプトが行う（保存先のキーはここと同じにする）
const KEY = 'theme';
export const THEMES = { auto: '端末に合わせる', light: 'ライト', dark: 'ダーク' };

// 今の設定（auto / light / dark）
export function getTheme() {
  try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'auto'; } catch (e) { return 'auto'; }
}

// 設定を保存して、すぐ反映する
export function setTheme(v) {
  try { if (v === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, v); } catch (e) { /* 保存できなくても、今の画面には反映する */ }
  applyTheme(v);
}

// 画面に反映する。Android アプリ版では、時刻や電池の表示の色も画面に合わせる
export function applyTheme(v = getTheme()) {
  const root = document.documentElement;
  if (v === 'auto') delete root.dataset.theme; else root.dataset.theme = v;
  const cap = globalThis.Capacitor;
  if (cap && cap.isNativePlatform && cap.isNativePlatform() && cap.nativePromise) {
    cap.nativePromise('SystemBars', 'setStyle', { style: v === 'auto' ? 'DEFAULT' : v.toUpperCase() }).catch(() => {});
  }
}
