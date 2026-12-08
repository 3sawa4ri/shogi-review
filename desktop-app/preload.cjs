// 画面（Web 版の JS）に、Windows 版だけの機能を渡す。js/native.js が globalThis.desktopApp を見て使う
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopApp', {
  // 文字列をダウンロード/局面復習帳 のファイルに保存する（overwrite なら同じ名前に上書き）
  save: (name, text, overwrite) => ipcRenderer.invoke('save', { name, text, overwrite: !!overwrite }),
});
