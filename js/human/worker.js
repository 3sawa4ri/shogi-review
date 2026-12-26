// 推定選択率の計算を画面とは別のスレッドで行う（画面が固まらないように）
import { store } from '../store.js';
import { Position } from '../shogi.js';
import { HumanNet } from './net.js';

const nets = {};
// 端末に取り込んだモデル（kv のキー）を読み込む（最初の1回だけ）
function load(key) {
  if (!nets[key]) nets[key] = (async () => {
    const m = await store.kvGet(key, null);
    if (!m) throw new Error('モデルがまだ取り込まれていません');
    const kernel = await (await fetch(new URL('./kernel.wasm', import.meta.url))).arrayBuffer();
    return HumanNet.create(await m.blob.arrayBuffer(), kernel);
  })().catch(e => { delete nets[key]; throw e; });
  return nets[key];
}

self.onmessage = async e => {
  const { id, sfens, ply, models } = e.data;
  try {
    const ps = sfens.map(s => Position.fromSFEN(s)), result = { moves: [], cols: [], probs: [] };
    for (const m of models) {
      const r = (await load(m.key)).predict(ps, ply, m.ratings);
      result.moves = r.moves; // 手の並びは局面だけで決まるので、どのモデルでも同じ
      result.cols.push(...m.cols); result.probs.push(...r.probs);
    }
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: err.message || String(err) });
  }
};
