// Android アプリ版（Capacitor）と Windows 版（Electron）だけで使う機能。Web 版では何もしない。
// - ファイルを「ダウンロード/局面復習帳」に保存する（アプリを消してもファイルは残る）
// - 自動バックアップ: 局面が変わったら少し待って、同じファイルに上書きで書き出す
import { store, onChange } from './store.js';

// アプリ版の中で動いているか（Android アプリ版か Windows 版）
const inAndroid = !!(globalThis.Capacitor && globalThis.Capacitor.isNativePlatform && globalThis.Capacitor.isNativePlatform());
const desktop = globalThis.desktopApp || null;
export const inApp = inAndroid || !!desktop;
// 画面に出す名前
export const APP_KIND = desktop ? 'Windows版' : 'アプリ版';

export const AUTO_NAME = '自動バックアップ.json';
export const FOLDER = 'ダウンロード/局面復習帳';

// 文字列をダウンロードフォルダのファイルに保存する（overwrite なら同じ名前のファイルを上書き）
export async function saveFile(name, text, overwrite = false) {
  if (!inApp) throw new Error('アプリ版でのみ使えます');
  if (desktop) return desktop.save(name, text, overwrite);
  return self.Capacitor.nativePromise('Backup', 'save', { name, text, overwrite });
}

let timer = null, busy = false, dirty = false, makeData = null, lastAt = 0;

// 自動バックアップを始める（data は書き出す中身を作る関数）
export function startAutoBackup(data) {
  if (!inApp) return;
  makeData = data;
  onChange(kind => { if (kind === 'positions' || kind === 'quotes' || kind === 'tasks') schedule(); });
  // アプリを閉じる・切り替えるときは待たずに書き出す
  // （一覧からの削除など、知らせが来ない変更もあるので、30分たっていれば変わっていなくても書き出す）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && (dirty || Date.now() - lastAt > 30 * 60 * 1000)) runBackup();
  });
  schedule(5000);
}

// 読み込みなどのあとで、近いうちに書き出す
export function backupSoon() { if (inApp && makeData) schedule(3000); }

// 少し待ってから書き出す（続けて変わったときはまとめて1回にする）
function schedule(ms = 20000) {
  dirty = true;
  clearTimeout(timer);
  timer = setTimeout(runBackup, ms);
}

// 今のデータを自動バックアップのファイルに上書きする
export async function runBackup() {
  if (!inApp || !makeData) return null;
  if (busy) { schedule(); return null; }
  busy = true; dirty = false; clearTimeout(timer);
  try {
    const data = await makeData();
    // 空、または最初から入っている問題しかないときは上書きしない（古いバックアップを守る）
    if (!(data.positions || []).some(p => p.source !== 'legacy')) return null;
    await saveFile(AUTO_NAME, JSON.stringify(data), true);
    const at = lastAt = Date.now();
    await store.kvSet('autoBackupAt', at);
    return at;
  } catch (e) {
    console.warn('自動バックアップに失敗', e);
    dirty = true;
    return null;
  } finally { busy = false; }
}

// アプリの中から新しい版に更新できるか（古い殻のままなら false）
export const canUpdateApp = !!(desktop && desktop.updateCheck);

// 新しい版があるか確かめる（{ latest: 番号, newer: 真偽 }）
export async function checkAppUpdate() {
  return desktop.updateCheck().catch(e => { throw cleanErr(e); });
}

// 新しい版を入れる（onProgress にダウンロードの % を渡す）。終わるとアプリが起動し直す
export async function installAppUpdate(onProgress) {
  return desktop.updateInstall(onProgress).catch(e => { throw cleanErr(e); });
}

// アプリ側のエラーの文言から、画面に出さない前置きを取る
function cleanErr(e) {
  return new Error(String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
}

// 他のアプリから共有された画像を取り出す（File の配列）
export async function takeNativeShared() {
  if (!inAndroid) return [];
  const r = await self.Capacitor.nativePromise('Share', 'take', {});
  return (r && r.files || []).map(f => {
    const bin = atob(f.data), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new File([u], f.name || 'shared.png', { type: f.type || 'image/png' });
  });
}
