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
export const canUpdateApp = !!(desktop && desktop.updateCheck)
  || (inAndroid && (globalThis.Capacitor.PluginHeaders || []).some(h => h && h.name === 'Updater'));

// Android: GitHub のリリース「android-app」（Actions が main の更新ごとに作り直す）
const ANDROID_RELEASE = 'https://api.github.com/repos/3sawa4ri/shogi-review/releases/tags/android-app';
const APK_NAME = 'waitzkin.apk';

// Android: リリースの情報を取ってくる
async function androidRelease() {
  let res;
  try { res = await fetch(ANDROID_RELEASE, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' }); } catch (e) { throw new Error('確かめられませんでした（通信を確かめてください）'); }
  if (!res.ok) throw new Error('リリースを確かめられませんでした（' + res.status + '）');
  const r = await res.json();
  const asset = (r.assets || []).find(a => a.name === APK_NAME && a.state === 'uploaded');
  if (!asset) throw new Error('新しい版を準備中です。数分後にもう一度押してください');
  const m = String(r.name || '').match(/v(\d+)/);
  return { sha: r.target_commitish || '', ver: m ? m[1] : '', url: asset.browser_download_url, size: asset.size };
}

// Android: このアプリを作ったコミット（Actions が build-info.json に書く。PC で作ったものは空）
async function androidBuiltSha() {
  try { return (await (await fetch('build-info.json', { cache: 'no-store' })).json()).sha || ''; } catch (e) { return ''; }
}

// 新しい版があるか確かめる（{ latest: 番号, newer: 真偽 }）
export async function checkAppUpdate() {
  if (desktop) return desktop.updateCheck().catch(e => { throw cleanErr(e); });
  const [r, sha] = await Promise.all([androidRelease(), androidBuiltSha()]);
  return { latest: r.ver, newer: !sha || sha !== r.sha };
}

// 新しい版を入れる（onProgress にダウンロードの % を渡す）。
// Windows は入れ終わると起動し直す。Android はインストール画面が開くので「更新」を押してもらう
export async function installAppUpdate(onProgress) {
  if (desktop) return desktop.updateInstall(onProgress).catch(e => { throw cleanErr(e); });
  const r = await androidRelease();
  const tick = setInterval(async () => {
    try { const p = await self.Capacitor.nativePromise('Updater', 'progress', {}); if (onProgress) onProgress(p.pct); } catch (e) { /* 進み具合は出せなくてもよい */ }
  }, 500);
  try { await self.Capacitor.nativePromise('Updater', 'install', { url: r.url, size: r.size }); } catch (e) { throw cleanErr(e); } finally { clearInterval(tick); }
}

// アプリ側のエラーの文言から、画面に出さない前置きを取る
function cleanErr(e) {
  return new Error(String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
}

// 推定選択率のモデルを、アプリの中から公式の配布元より取ってこられるか（Web 版は配布元の制限で取れない。古い殻でも false）
export const canGetFile = !!(desktop && desktop.modelFetch)
  || (inAndroid && (globalThis.Capacitor.PluginHeaders || []).some(h => h && h.name === 'Updater' && (h.methods || []).some(m => m.name === 'fetchModel')));

// 推定選択率のモデルを取ってくる（Blob を返す。onProgress にダウンロードの % を渡す）
export async function getModelFile(onProgress) {
  if (desktop) return new Blob([await desktop.modelFetch(onProgress).catch(e => { throw cleanErr(e); })]);
  const cap = globalThis.Capacitor;
  const tick = setInterval(async () => {
    try { const p = await cap.nativePromise('Updater', 'progress', {}); if (onProgress) onProgress(p.pct); } catch (e) { /* 進み具合は出せなくてもよい */ }
  }, 500);
  try {
    const r = await cap.nativePromise('Updater', 'fetchModel', {});
    const res = await fetch(cap.convertFileSrc(r.path));
    if (!res.ok) throw new Error('取ってきたファイルを読めませんでした');
    return await res.blob();
  } catch (e) { throw cleanErr(e); } finally {
    clearInterval(tick);
    cap.nativePromise('Updater', 'clearModel', {}).catch(() => {});
  }
}

// 同期先と鍵の控え（Android アプリ版だけ）。WebView の保存領域が消えても残る場所に置く。
// Web 版・Windows 版・古い殻では何もしない
const canKeep = () => inAndroid && (globalThis.Capacitor.PluginHeaders || []).some(h => h && h.name === 'Keep');

// 控えを書く（null なら消す）
export async function keepSync(cfg) {
  if (!canKeep()) return;
  if (cfg) await globalThis.Capacitor.nativePromise('Keep', 'save', { text: JSON.stringify(cfg) });
  else await globalThis.Capacitor.nativePromise('Keep', 'clear', {});
}

// 控えを読む（なければ null）
export async function keptSync() {
  if (!canKeep()) return null;
  const r = await globalThis.Capacitor.nativePromise('Keep', 'load', {});
  return r && r.text ? JSON.parse(r.text) : null;
}

// 推定選択率のモデルの控え（Android アプリ版と Windows 版）。画面の保存領域（IndexedDB）が消えても残る場所に置く。
// kind は 'base' / 'furi'、meta は {sha, version, size}。Web 版と古い殻では使えない
export const canKeepModel = !!(desktop && desktop.modelKeep)
  || (inAndroid && (globalThis.Capacitor.PluginHeaders || []).some(h => h && h.name === 'Keep' && (h.methods || []).some(m => m.name === 'modelWrite')));
const keepCall = (name, o) => globalThis.Capacitor.nativePromise('Keep', name, o);

// 控えの情報を読む（なければ null）
export async function keptModelMeta(kind) {
  const text = desktop ? await desktop.modelMeta(kind) : (await keepCall('modelMeta', { kind })).text;
  return text ? JSON.parse(text) : null;
}

// 控えの中身を Blob で読む
export async function keptModelFile(kind) {
  if (desktop) return new Blob([await desktop.modelRead(kind)]);
  const res = await fetch(globalThis.Capacitor.convertFileSrc((await keepCall('modelMeta', { kind })).path));
  if (!res.ok) throw new Error('控えを読めませんでした');
  return res.blob();
}

// 控えを書く（Android へは少しずつ渡す）
export async function keepModel(kind, meta, blob) {
  const text = JSON.stringify({ ...meta, size: blob.size });
  if (desktop) return desktop.modelKeep(kind, text, new Uint8Array(await blob.arrayBuffer()));
  const STEP = 1536 * 1024;
  for (let at = 0; at < blob.size; at += STEP) {
    const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob.slice(at, at + STEP)); });
    await keepCall('modelWrite', { kind, data: url.slice(url.indexOf(',') + 1), first: at === 0 });
  }
  await keepCall('modelDone', { kind, text, size: blob.size });
}

// 控えを消す
export async function forgetModel(kind) { if (desktop) await desktop.modelForget(kind); else await keepCall('modelClear', { kind }); }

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
