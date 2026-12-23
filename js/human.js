// 人間の推定選択率: レーティング別に、人がその手を選びそうな確率を出す。
// モデルは nyoki-mtl/shogi-human-policy v0.1.1（将棋倶楽部24の棋譜で学習）。計算は端末の中だけで行う（js/human/）。
// モデルのファイル（約59MB）はアプリに入れず、利用者が公式の配布元から取り込む（端末の kv の humanModel に保存。同期・バックアップには入れない）
import { store } from './store.js';
import { Position } from './shogi.js';
import { guessPly } from './human/net.js';
import { canGetFile, getModelFile } from './native.js';
import { esc } from './util.js';

export const RATINGS = [2000, 2300, 2600, 2800]; // 将棋倶楽部24のレーティング（相手も同じ強さとして計算する）
export const MODEL_URL = 'https://github.com/nyoki-mtl/shogi-human-policy/releases/download/v0.1.1/policy.safetensors';
const MODEL_SHA = '3928c5d9015ff1cfb97a9e5f18bae63aeefe3150c8256ba3d13a248c44be2deb';
const IDLE_MS = 3 * 60 * 1000; // 使わなくなって3分で、計算用のメモリ（約60MB）を手放す

export async function hasModel() { return !!(await store.kvGet('humanModel', null)); }

// 選んだファイルを確かめて端末に保存する
export async function importModel(blob) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
  if ([...h].map(x => x.toString(16).padStart(2, '0')).join('') !== MODEL_SHA) throw new Error('ファイルの中身が合いません。v0.1.1 の policy.safetensors を選んでください');
  await store.kvSet('humanModel', { version: 'v0.1.1', blob: new Blob([blob]), addedAt: Date.now() });
  stop();
}

// 公式の配布元から取ってきて保存する（Android アプリ版・Windows 版だけ）
export const canFetchModel = canGetFile;
export async function fetchModel(onProgress) { await importModel(await getModelFile(onProgress)); }

export async function removeModel() { stop(); cache.clear(); await store.del('kv', 'humanModel'); }

let worker = null, seq = 0, idle = null;
const pending = new Map(), cache = new Map();

// 計算用のスレッドを止める（待っているものには失敗を返す）
function stop(msg = '計算を取りやめました') {
  clearTimeout(idle);
  if (worker) worker.terminate();
  worker = null;
  for (const p of pending.values()) p.rej(new Error(msg));
  pending.clear();
}

// 局面の並び（古い順、最後が今の局面）の推定選択率を求める: {moves: [USI], probs: [レーティング順の配列]}
// ply は最初の局面の手数（分からなければ 0。盤の様子から見積もる）
export function humanPolicy(positions, ply = 0) {
  const sfens = positions.map(p => p.toSFEN()), n = (ply || guessPly(positions[0])) + positions.length - 1;
  const key = n + ' ' + sfens.join(' ');
  if (cache.has(key)) return cache.get(key);
  if (!worker) {
    worker = new Worker(new URL('./human/worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = e => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (!pending.size) idle = setTimeout(stop, IDLE_MS);
      if (e.data.error) p.rej(new Error(e.data.error)); else p.res(e.data.result);
    };
    worker.onerror = e => stop(e.message || '推定選択率を計算できませんでした');
  }
  clearTimeout(idle);
  const job = new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    worker.postMessage({ id, sfens, ply: n, ratings: RATINGS });
  });
  cache.set(key, job);
  if (cache.size > 50) cache.delete(cache.keys().next().value);
  job.catch(() => cache.delete(key));
  return job;
}

// 表に出す手を選ぶ: どれかのレーティングで上位3手に入る手と、keep の手（エンジンの候補手など）。強いほうの選択率の高い順
export function pickRows(r, keep = []) {
  const want = new Set(keep.filter(u => r.moves.includes(u)).map(u => r.moves.indexOf(u)));
  for (const p of r.probs) p.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]).slice(0, 3).forEach(x => want.add(x[1]));
  const top = r.probs[r.probs.length - 1];
  return [...want].sort((a, b) => top[b] - top[a]).map(i => ({ move: r.moves[i], p: r.probs.map(q => q[i]) }));
}

const pct = v => (v >= 0.995 ? '&gt;99%' : v >= 0.1 ? `${Math.round(v * 100)}%` : v >= 0.001 ? `${(v * 100).toFixed(1)}%` : '&lt;0.1%');

// レーティング別の表。lines はエンジンの候補手（USI。先頭が最善手）
export function humanTable(pos, r, lines = []) {
  if (!r.moves.length) return '';
  return `<table class="cands human"><thead><tr><th>手</th>${RATINGS.map(x => `<th>R${x}</th>`).join('')}</tr></thead><tbody>${pickRows(r, lines).map(x => {
    const m = pos.findMove(x.move);
    return `<tr><td>${esc(m ? pos.moveJa(m) : x.move)}${x.move === lines[0] ? '<small>最善</small>' : ''}</td>${x.p.map(v => `<td class="num" style="--f:${v.toFixed(3)}">${pct(v)}</td>`).join('')}</tr>`;
  }).join('')}</tbody></table>`;
}

// 入れ物 el に、局面の推定選択率を出す（計算している間に画面が変わったり、stale() が真になったりしたら何もしない）
export async function showHuman(el, positions, { ply = 0, lines = [], stale: old = () => false } = {}) {
  if (!el) return;
  const stale = () => !el.isConnected || old();
  try {
    if (!(await hasModel())) {
      if (!stale()) el.innerHTML = '<p class="note">人間の推定選択率は、<a href="#settings/human">設定</a>でモデルを取り込むと出ます</p>';
      return;
    }
    if (stale()) return;
    if (!el.firstChild) el.innerHTML = '<p class="note">推定選択率を計算しています…</p>';
    const pos = positions[positions.length - 1], r = await humanPolicy(positions, ply);
    if (stale()) return;
    el.innerHTML = humanTable(pos, r, lines) + '<p class="note">その強さの人がこの手を選びそうな確率（将棋倶楽部24のレーティング、相手も同じ強さとして推定）</p>';
  } catch (e) {
    if (!stale()) el.innerHTML = `<p class="note">推定選択率を出せませんでした: ${esc(e.message || e)}</p>`;
  }
}
