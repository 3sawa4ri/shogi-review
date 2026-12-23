// 画面（Web 版の JS）に、Windows 版だけの機能を渡す。js/native.js が globalThis.desktopApp を見て使う
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopApp', {
  // 文字列をダウンロード/局面復習帳 のファイルに保存する（overwrite なら同じ名前に上書き）
  save: (name, text, overwrite) => ipcRenderer.invoke('save', { name, text, overwrite: !!overwrite }),
  // 新しい版があるか確かめる（{ latest, newer }）
  updateCheck: () => ipcRenderer.invoke('update-check'),
  // 新しい版を入れて起動し直す（onProgress にダウンロードの % を渡す）
  updateInstall: onProgress => {
    const on = (e, pct) => { if (onProgress) onProgress(pct); };
    ipcRenderer.on('update-progress', on);
    return ipcRenderer.invoke('update-install').finally(() => ipcRenderer.removeListener('update-progress', on));
  },
  // 推定選択率のモデルを取ってくる（中身を Uint8Array で返す。onProgress にダウンロードの % を渡す）
  modelFetch: onProgress => {
    const on = (e, pct) => { if (onProgress) onProgress(pct); };
    ipcRenderer.on('model-progress', on);
    return ipcRenderer.invoke('model-fetch').finally(() => ipcRenderer.removeListener('model-progress', on));
  },
});
