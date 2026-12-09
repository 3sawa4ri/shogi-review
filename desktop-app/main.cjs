// Waitzkin（旧名: 局面復習帳）Windows 版（Electron）の本体
// - Web 版のファイル（www/）を app://local/ から配信する。エンジンのスレッド（SharedArrayBuffer）のため、
//   クロスオリジン分離のヘッダー（COOP / COEP）を付ける（Web 版では sw.js が付けているもの）
// - データ（IndexedDB）は Chrome ではなく、このアプリ専用の場所（%APPDATA%\局面復習帳）に保存される
// - 書き出しと自動バックアップは「ダウンロード\局面復習帳」へ
const { app, BrowserWindow, protocol, ipcMain, shell, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');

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
