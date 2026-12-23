// 推定選択率の計算を画面とは別のスレッドで行う（画面が固まらないように）
import { store } from '../store.js';
import { Position } from '../shogi.js';
import { HumanNet } from './net.js';

let net = null;
// 端末に取り込んだモデルを読み込む（最初の1回だけ）
function load() {
  if (!net) net = (async () => {
    const m = await store.kvGet('humanModel', null);
    if (!m) throw new Error('モデルがまだ取り込まれていません');
    const kernel = await (await fetch(new URL('./kernel.wasm', import.meta.url))).arrayBuffer();
    return HumanNet.create(await m.blob.arrayBuffer(), kernel);
  })().catch(e => { net = null; throw e; });
  return net;
}

self.onmessage = async e => {
  const { id, sfens, ply, ratings } = e.data;
  try {
    self.postMessage({ id, result: (await load()).predict(sfens.map(s => Position.fromSFEN(s)), ply, ratings) });
  } catch (err) {
    self.postMessage({ id, error: err.message || String(err) });
  }
};
