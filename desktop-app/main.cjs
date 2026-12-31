// Waitzkin（旧名: 局面復習帳）Windows 版（Electron）の本体
// - Web 版のファイル（www/）を app://local/ から配信する。エンジンのスレッド（SharedArrayBuffer）のため、
//   クロスオリジン分離のヘッダー（COOP / COEP）を付ける（Web 版では sw.js が付けているもの）
// - データ（IndexedDB）は Chrome ではなく、このアプリ専用の場所（%APPDATA%\局面復習帳）に保存される
// - 書き出しと自動バックアップは「ダウンロード\局面復習帳」へ
const { app, BrowserWindow, protocol, ipcMain, shell, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { spawn } = require('node:child_process');

const WWW = path.join(__dirname, 'www');
const ORIGIN = 'app://local';
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml', '.md': 'text/plain; charset=utf-8', '.bin': 'application/octet-stream',
};

// アプリ名を Waitzkin に変えても、データは旧名のフォルダ（%APPDATA%\局面復習帳）のまま使い続ける
app.setPath('userData', path.join(app.getPath('appData'), '局面復習帳'));

// Windows の通知（タスク管理の残り時間など）に、このアプリの名前とアイコンを出すため
if (process.platform === 'win32') app.setAppUserModelId('io.github.sawa4ri.shogireview');

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

// app://local/... のファイルを返す
async function serve(req) {
  const url = new URL(req.url);
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(WWW, rel));
  if (!file.startsWith(WWW + path.sep)) return new Response('', { status: 403 });
  try {
    const body = await fs.readFile(file);
    return new Response(body, {
      headers: {
        'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Cache-Control': 'no-cache',
      },
    });
  } catch (e) { return new Response('', { status: 404 }); }
}

// 同じ名前のファイルがあれば「名前 (1).json」のように別名にする
async function freeName(dir, name) {
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let i = 0; ; i++) {
    const n = i ? `${base} (${i})${ext}` : name;
    try { await fs.access(path.join(dir, n)); } catch (e) { return n; }
  }
}

ipcMain.handle('save', async (e, { name, text, overwrite }) => {
  if (typeof name !== 'string' || typeof text !== 'string' || /[\\/:*?"<>|]/.test(name)) throw new Error('ファイル名が正しくありません');
  const dir = path.join(app.getPath('downloads'), '局面復習帳');
  await fs.mkdir(dir, { recursive: true });
  const n = overwrite ? name : await freeName(dir, name);
  await fs.writeFile(path.join(dir, n), text, 'utf8');
  return { name: n, path: path.join(dir, n) };
});

// ---- アプリ内の更新（設定の「更新を確かめる」） ----
// GitHub のリリース「windows-app」（Actions が main の更新ごとに作り直す）と、このアプリを作ったコミットを比べる。
// 外への通信は、利用者がボタンを押したときのこの問い合わせとダウンロードだけ（AGENTS.md の例外）
const RELEASE_API = 'https://api.github.com/repos/3sawa4ri/shogi-review/releases/tags/windows-app';
const SETUP_NAME = 'kyokumen-fukushucho-setup.exe';

// このアプリを作ったコミット（Actions が build-info.json に書く。手元で作ったものは空）
async function builtSha() {
  try { return JSON.parse(await fs.readFile(path.join(__dirname, 'build-info.json'), 'utf8')).sha || ''; } catch (e) { return ''; }
}

// リリースの情報を取ってくる
async function fetchRelease() {
  const res = await fetch(RELEASE_API, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Waitzkin' } });
  if (!res.ok) throw new Error('リリースを確かめられませんでした（' + res.status + '）');
  const r = await res.json();
  const asset = (r.assets || []).find(a => a.name === SETUP_NAME && a.state === 'uploaded');
  if (!asset) throw new Error('新しい版を準備中です。数分後にもう一度押してください');
  const m = String(r.name || '').match(/v(\d+)/);
  return { sha: r.target_commitish || '', ver: m ? m[1] : '', url: asset.browser_download_url, size: asset.size };
}

// 新しい版があるか（latest は sw.js の VER の番号）
ipcMain.handle('update-check', async () => {
  const [r, sha] = await Promise.all([fetchRelease(), builtSha()]);
  return { latest: r.ver, newer: !sha || sha !== r.sha };
});

// 新しいインストーラーを取ってきて、上書きで入れてから起動し直す（データは %APPDATA% にあるので残る）
ipcMain.handle('update-install', async e => {
  const r = await fetchRelease();
  const res = await fetch(r.url, { headers: { 'User-Agent': 'Waitzkin' } });
  if (!res.ok || !res.body) throw new Error('ダウンロードできませんでした（' + res.status + '）');
  const dir = path.join(os.tmpdir(), 'waitzkin-update');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, SETUP_NAME);
  const out = await fs.open(file, 'w');
  let got = 0, last = -1;
  try {
    for await (const chunk of res.body) {
      await out.write(chunk);
      got += chunk.length;
      const pct = r.size ? Math.floor(got * 100 / r.size) : 0;
      if (pct !== last) { last = pct; e.sender.send('update-progress', pct); }
    }
  } finally { await out.close(); }
  if (r.size && got !== r.size) throw new Error('ダウンロードが途中で切れました。もう一度押してください');
  // /S: 画面なしで前と同じ場所に入れる。--updated / --force-run: 更新として入れ、終わったら起動する（electron-updater と同じ指定）
  spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
  setTimeout(() => app.quit(), 500);
  return true;
});

// 推定選択率のモデル（nyoki-mtl/shogi-human-policy v0.1.1）を取ってきて画面に渡す。設定で「取り込む」を押したときだけ動く
const MODEL_URL = 'https://github.com/nyoki-mtl/shogi-human-policy/releases/download/v0.1.1/policy.safetensors';
const MODEL_SIZE = 58922020;
ipcMain.handle('model-fetch', async e => {
  const res = await fetch(MODEL_URL, { headers: { 'User-Agent': 'Waitzkin' } });
  if (!res.ok || !res.body) throw new Error('ダウンロードできませんでした（' + res.status + '）');
  const buf = new Uint8Array(MODEL_SIZE);
  let got = 0, last = -1;
  for await (const chunk of res.body) {
    if (got + chunk.length > MODEL_SIZE) throw new Error('ファイルの大きさが合いません');
    buf.set(chunk, got);
    got += chunk.length;
    const pct = Math.floor(got * 100 / MODEL_SIZE);
    if (pct !== last) { last = pct; e.sender.send('model-progress', pct); }
  }
  if (got !== MODEL_SIZE) throw new Error('ダウンロードが途中で切れました。もう一度押してください');
  return buf;
});

// 推定選択率のモデルの控え。画面の保存領域（IndexedDB）が消えたとき、画面側がここから戻す
function keptModel(kind, ext) {
  if (kind !== 'base' && kind !== 'furi') throw new Error('モデルの種類が正しくありません');
  return path.join(app.getPath('userData'), 'kept-models', `${kind}.${ext}`);
}
ipcMain.handle('model-meta', async (e, kind) => {
  try { return await fs.readFile(keptModel(kind, 'json'), 'utf8'); } catch (err) { if (err.code === 'ENOENT') return ''; throw err; }
});
ipcMain.handle('model-read', (e, kind) => fs.readFile(keptModel(kind, 'bin')));
// 中身を書き終えてから情報を書く（途中で止まったら、控えはないものとして扱う）
ipcMain.handle('model-keep', async (e, kind, text, data) => {
  const bin = keptModel(kind, 'bin'), json = keptModel(kind, 'json');
  await fs.mkdir(path.dirname(bin), { recursive: true });
  await fs.writeFile(bin + '.tmp', data);
  await fs.rm(json, { force: true });
  await fs.rename(bin + '.tmp', bin);
  await fs.writeFile(json, text, 'utf8');
});
ipcMain.handle('model-forget', async (e, kind) => {
  await fs.rm(keptModel(kind, 'json'), { force: true });
  await fs.rm(keptModel(kind, 'bin'), { force: true });
});

// 窓を開く
function createWindow() {
  const win = new BrowserWindow({
    width: 1280, height: 900, backgroundColor: '#f4f1e6', autoHideMenuBar: true,
    icon: path.join(WWW, 'icons', 'icon-512.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // アプリの外へのリンクは、ふだんのブラウザで開く
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN)) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  win.loadURL(ORIGIN + '/index.html');
  return win;
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { const w = BrowserWindow.getAllWindows()[0]; if (w) { if (w.isMinimized()) w.restore(); w.focus(); } });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    protocol.handle('app', serve);
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
