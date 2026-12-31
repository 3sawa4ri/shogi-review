// 人間の推定選択率: 人がその手を選びそうな確率を、強さ（レーティング）や棋風の別に出す。計算は端末の中だけで行う（js/human/）。
// モデルは2つ。どちらもアプリには入れず、利用者が端末ごとに取り込む（端末の kv に保存。同期・バックアップには入れない）
//   base: nyoki-mtl/shogi-human-policy v0.1.1（将棋倶楽部24の棋譜で学習、約59MB）。公式の配布元から取ってくる
//   furi: 利用者が base に振り飛車党プロ16人の棋譜を追加学習させたもの（形は base と同じ）。個人用なので、ファイルから取り込むだけ
import { store } from './store.js';
import { Position } from './shogi.js';
import { guessPly } from './human/net.js';
import { readModelFile, sha256 } from './human/file.js';
import { canGetFile, getModelFile, canKeepModel, keptModelMeta, keptModelFile, keepModel, forgetModel } from './native.js';
import { esc } from './util.js';

export const RATINGS = [2000, 2300, 2600, 2800]; // 将棋倶楽部24のレーティング（相手も同じ強さとして計算する）
export const MODELS = {
  base: { key: 'humanModel', ratings: RATINGS, cols: RATINGS.map(x => `R${x}`) },
  furi: { key: 'humanModelFuri', ratings: [2800], cols: ['振り飛車党プロ'] }, // 学習も評価も R2800 の設定なので、これだけを使う
};
export const MODEL_URL = 'https://github.com/nyoki-mtl/shogi-human-policy/releases/download/v0.1.1/policy.safetensors';
const MODEL_SHA = '3928c5d9015ff1cfb97a9e5f18bae63aeefe3150c8256ba3d13a248c44be2deb';
const IDLE_MS = 3 * 60 * 1000; // 使わなくなって3分で、計算用のメモリ（1モデルで約60MB）を手放す

// 取り込んであるモデル（{base: {version, …}, furi: {…}}。ないものは入らない）
export async function installedModels() {
  await restoreModels();
  const out = {};
  for (const [k, m] of Object.entries(MODELS)) { const v = await store.kvGet(m.key, null); if (v) out[k] = v; }
  return out;
}

// 控え（アプリ版だけ）の読み書きは1つずつ順番に行う。失敗しても、モデルを使うのには差し支えない
let keepQueue = Promise.resolve();
function keepLater(job) {
  if (canKeepModel) keepQueue = keepQueue.then(job).catch(e => console.warn('モデルの控えを扱えませんでした', e));
}

// 起動後に1回だけ: 端末の保存からモデルが消えていたら控えから戻し、控えがまだなければ裏で作る
let restoring = null;
export function restoreModels() {
  if (!restoring) restoring = canKeepModel ? Promise.all(Object.keys(MODELS).map(k => restoreModel(k).catch(e => console.warn('モデルを控えから戻せませんでした', e)))) : Promise.resolve();
  return restoring;
}

async function restoreModel(kind) {
  const key = MODELS[kind].key, cur = await store.kvGet(key, null), meta = await keptModelMeta(kind);
  if (cur) {
    if (!meta || meta.sha !== cur.sha) keepLater(() => keepModel(kind, { sha: cur.sha, version: cur.version }, cur.blob));
    return;
  }
  if (!meta) return;
  const blob = await keptModelFile(kind);
  if (await sha256(blob) !== meta.sha) throw new Error('控えが壊れています');
  await store.kvSet(key, { version: meta.version, sha: meta.sha, blob, addedAt: Date.now() });
}

// 選んだファイル（safetensors か zip）を確かめて、kind（base / furi）のモデルとして端末に保存する
export async function importModel(kind, file) {
  const m = await readModelFile(file), official = m.sha === MODEL_SHA;
  if (kind === 'base' && !official) throw new Error('ファイルの中身が合いません。v0.1.1 の policy.safetensors を選んでください');
  if (kind === 'furi' && official) throw new Error('これは元のモデル（v0.1.1）です。振り飛車党プロ版のファイルを選んでください');
  const version = kind === 'base' ? 'v0.1.1' : m.version, blob = new Blob([m.blob]);
  await store.kvSet(MODELS[kind].key, { version, sha: m.sha, blob, addedAt: Date.now() });
  keepLater(() => keepModel(kind, { sha: m.sha, version }, blob));
  stop(); cache.clear();
}

// base を公式の配布元から取ってきて保存する（Android アプリ版・Windows 版だけ）
export const canFetchModel = canGetFile;
export async function fetchModel(onProgress) { await importModel('base', await getModelFile(onProgress)); }

export async function removeModel(kind) {
  stop(); cache.clear();
  await store.del('kv', MODELS[kind].key);
  keepLater(() => forgetModel(kind));
  await keepQueue; // 控えが残って、次の起動で戻ってしまわないように
}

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

// 局面の並び（古い順、最後が今の局面）の推定選択率を求める: {moves: [USI], cols: [列の名前], probs: [列ごとの配列]}
// kinds は使うモデル（'base' / 'furi'）
// ply は最初の局面の手数（分からなければ 0。盤の様子から見積もる）
export function humanPolicy(positions, ply = 0, kinds = ['base']) {
  const sfens = positions.map(p => p.toSFEN()), n = (ply || guessPly(positions[0])) + positions.length - 1;
  const key = [kinds, n, ...sfens].join(' ');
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
    worker.postMessage({ id, sfens, ply: n, models: kinds.map(k => MODELS[k]) });
  });
  cache.set(key, job);
  if (cache.size > 50) cache.delete(cache.keys().next().value);
  job.catch(() => cache.delete(key));
  return job;
}

// 表に出す手を選ぶ: どれかの列で上位3手に入る手と、keep の手（エンジンの候補手など）。いちばん強いレーティングの選択率の高い順
export function pickRows(r, keep = []) {
  const want = new Set(keep.filter(u => r.moves.includes(u)).map(u => r.moves.indexOf(u)));
  for (const p of r.probs) p.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]).slice(0, 3).forEach(x => want.add(x[1]));
  const at = r.cols ? r.cols.lastIndexOf(`R${RATINGS[RATINGS.length - 1]}`) : -1, top = r.probs[at < 0 ? r.probs.length - 1 : at];
  return [...want].sort((a, b) => top[b] - top[a]).map(i => ({ move: r.moves[i], p: r.probs.map(q => q[i]) }));
}

const FURI = MODELS.furi.cols[0];
const pct = v => (v >= 0.995 ? '&gt;99%' : v >= 0.1 ? `${Math.round(v * 100)}%` : v >= 0.001 ? `${(v * 100).toFixed(1)}%` : '&lt;0.1%');

// 推定選択率の表。lines はエンジンの候補手（USI。先頭が最善手）
export function humanTable(pos, r, lines = []) {
  if (!r.moves.length) return '';
  return `<table class="cands human${r.cols.length > 4 ? ' five' : ''}"><thead><tr><th>手</th>${r.cols.map(x => (x === FURI ? '<th class="furi">振り飛車<br>党プロ</th>' : `<th>${x}</th>`)).join('')}</tr></thead><tbody>${pickRows(r, lines).map(x => {
    const m = pos.findMove(x.move);
    return `<tr><td>${esc(m ? pos.moveJa(m) : x.move)}${x.move === lines[0] ? '<small>最善</small>' : ''}</td>${x.p.map((v, i) => `<td class="num${r.cols[i] === FURI ? ' furi' : ''}" style="--f:${v.toFixed(3)}">${pct(v)}</td>`).join('')}</tr>`;
  }).join('')}</tbody></table>`;
}

// 入れ物 el に、局面の推定選択率を出す（計算している間に画面が変わったり、stale() が真になったりしたら何もしない）
export async function showHuman(el, positions, { ply = 0, lines = [], stale: old = () => false } = {}) {
  if (!el) return;
  const stale = () => !el.isConnected || old();
  try {
    const kinds = Object.keys(await installedModels());
    if (!kinds.length) {
      if (!stale()) el.innerHTML = '<p class="note">人間の推定選択率は、<a href="#settings/human">設定</a>でモデルを取り込むと出ます</p>';
      return;
    }
    if (stale()) return;
    if (!el.firstChild) el.innerHTML = '<p class="note">推定選択率を計算しています…</p>';
    const pos = positions[positions.length - 1], r = await humanPolicy(positions, ply, kinds);
    if (stale()) return;
    el.innerHTML = humanTable(pos, r, lines) + `<p class="note">${[
      kinds.includes('base') ? 'その強さの人がこの手を選びそうな確率（将棋倶楽部24のレーティング、相手も同じ強さとして推定）' : '',
      kinds.includes('furi') ? '振り飛車党プロ: プロ級の振り飛車党16人の棋譜から推定' : ''].filter(Boolean).join('。')}</p>`;
  } catch (e) {
    if (!stale()) el.innerHTML = `<p class="note">推定選択率を出せませんでした: ${esc(e.message || e)}</p>`;
  }
}
