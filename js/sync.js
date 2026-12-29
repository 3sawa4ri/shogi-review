// 端末どうしの同期。利用者の GitHub の非公開リポジトリに 1 つの JSON ファイルを置き、各端末がそれと合わせる。
// 利用者が設定でリポジトリと鍵（トークン）を入れたときだけ動く。通信先は api.github.com だけ（AGENTS.md の例外）
// 同期するもの: 解析済みの局面（正誤記録・タグ・メモを含む）、マインドセットの言葉、タスクと1日の記録、消した記録。画像と設定（通知の設定を含む）は同期しない
// 設定は kv の sync = {repo, token, restoredAt?}（Android アプリ版は控えを WebView の外にも置く）、結果は kv の syncState = {at, ok, msg}
import { store, emit, onChange } from './store.js';
import { loadQuotes, saveQuotes } from './mind.js';
import { loadTasks, saveTasks, loadDays, saveDays, mergeSubs } from './tasks.js';
import { keepSync, keptSync } from './native.js';

const API = 'https://api.github.com';
export const SYNC_FILE = 'shogi-lab-sync.json';
const SHARE = new Set(['ready', 'error']);

// ------------------------------------------------------------ 合わせ方（画面や通信を使わない部分）

// 正誤記録のいちばん新しい日時
const lastAns = p => Math.max(0, ...(p.history || []).map(h => h.at || 0));

// 同じ局面の2つの版を1つにまとめる
// 中身（タグ・メモ・解析など）は更新日時が新しいほう、復習の段階と次の日付は最後に解いたほう、正誤記録は両方を合わせる
export function mergePosition(a, b) {
  const base = (a.updatedAt || 0) >= (b.updatedAt || 0) ? a : b;
  const srs = lastAns(a) === lastAns(b) ? base : lastAns(a) > lastAns(b) ? a : b;
  const seen = new Map();
  for (const h of [...(a.history || []), ...(b.history || [])]) seen.set(`${h.at}:${h.ok ? 1 : 0}`, h);
  const history = [...seen.values()].sort((x, y) => (x.at || 0) - (y.at || 0)).slice(-50);
  return { ...base, box: srs.box, due: srs.due, history, updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0) };
}

// id ごとに合わせる（消した記録のほうが新しければ消す）
function mergeList(a, b, deleted, pick) {
  const m = new Map();
  for (const x of a || []) if (x && x.id) m.set(x.id, x);
  for (const x of b || []) if (x && x.id) m.set(x.id, m.has(x.id) ? pick(m.get(x.id), x) : x);
  return [...m.values()].filter(x => !(deleted[x.id] >= (x.updatedAt || 0))).sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

// 更新日時が新しいほう
const newer = (x, y) => ((x.updatedAt || 0) >= (y.updatedAt || 0) ? x : y);

// 同じタスクの2つの版をまとめる（中身は新しいほう、プロジェクトの進み具合の記録は両方を合わせる、サブタスクは1件ずつ合わせる）
export function mergeTask(a, b) {
  const base = newer(a, b);
  const out = { ...base };
  if ((a.log || []).length || (b.log || []).length) {
    const seen = new Map();
    for (const x of [...(a.log || []), ...(b.log || [])]) seen.set(x.at, x);
    out.log = [...seen.values()].sort((x, y) => x.at - y.at).slice(-400);
    // ％は、最後に記録したものに合わせる（古い％のままの端末でサブタスクなどを直しても、％が戻らないように）
    const last = out.log[out.log.length - 1];
    out.pct = last.pct;
    out.doneAt = last.pct >= 100 ? (base.doneAt || last.at) : 0;
  }
  // サブタスクは1件ずつ、新しく直したほうを残す
  if ((a.subs || []).length || (b.subs || []).length) out.subs = mergeSubs(a.subs, b.subs, base === a);
  return out;
}

// 同じ日の2つの記録をまとめる（中身は新しいほう、集中の記録は両方を合わせる）
export function mergeDay(a, b) {
  const base = newer(a, b);
  if (!(a.focus || []).length && !(b.focus || []).length) return base;
  const seen = new Map();
  for (const x of [...(a.focus || []), ...(b.focus || [])]) seen.set(x.at, x);
  return { ...base, focus: [...seen.values()].sort((x, y) => x.at - y.at) };
}

// 2つの同期データを1つにまとめる
export function mergeDocs(a, b) {
  const deleted = { ...(a.deleted || {}) };
  for (const [id, at] of Object.entries(b.deleted || {})) deleted[id] = Math.max(deleted[id] || 0, at);
  return {
    app: 'shogi-lab', kind: 'sync', version: 1,
    positions: mergeList(a.positions, b.positions, deleted, mergePosition),
    quotes: mergeList(a.quotes, b.quotes, deleted, newer),
    tasks: mergeList(a.tasks, b.tasks, deleted, mergeTask),
    taskDays: mergeList(a.taskDays, b.taskDays, {}, mergeDay),
    deleted,
  };
}

// キーの順をそろえた JSON（中身が同じなら同じ文字列になる）
export function stableJSON(v) {
  if (Array.isArray(v)) return '[' + v.map(x => (x === undefined ? 'null' : stableJSON(x))).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined && typeof v[k] !== 'function').map(k => JSON.stringify(k) + ':' + stableJSON(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}

// ------------------------------------------------------------ GitHub とのやりとり

// 文字列（UTF-8）を base64 に
function toB64(text) {
  const u = new TextEncoder().encode(text);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
// base64 を文字列（UTF-8）に
function fromB64(b64) {
  const bin = atob(String(b64).replace(/\s/g, '')), u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(u);
}

// GitHub の API を呼ぶ
async function gh(cfg, method, path, body) {
  let r;
  try {
    r = await fetch(API + path, {
      method, cache: 'no-store',
      headers: { Authorization: 'Bearer ' + cfg.token, Accept: 'application/vnd.github+json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) { throw new Error('通信できませんでした'); }
  if (r.status === 401) throw new Error('鍵が使えません（期限切れか、まちがい）');
  return r;
}

// 同期ファイルを読む（まだなければ null）
async function readRemote(cfg) {
  const r = await gh(cfg, 'GET', `/repos/${cfg.repo}/contents/${SYNC_FILE}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`読めませんでした（${r.status}）`);
  const j = await r.json();
  let text;
  if (j.encoding === 'base64' && j.content) text = fromB64(j.content);
  else {
    // 1MB を超えると content が空になるので、中身は別に取りに行く
    const b = await gh(cfg, 'GET', `/repos/${cfg.repo}/git/blobs/${j.sha}`);
    if (!b.ok) throw new Error(`読めませんでした（${b.status}）`);
    text = fromB64((await b.json()).content);
  }
  const doc = JSON.parse(text);
  if (doc.app !== 'shogi-lab') throw new Error('同期ファイルの中身がこのアプリのものではありません');
  return { doc, text, sha: j.sha };
}

// 同期ファイルを書く（sha が古ければ false）
async function writeRemote(cfg, text, sha, label) {
  const r = await gh(cfg, 'PUT', `/repos/${cfg.repo}/contents/${SYNC_FILE}`, { message: `同期（${label}）`, content: toB64(text), ...(sha ? { sha } : {}) });
  if (r.status === 409 || r.status === 422) return false;
  if (r.status === 404 || r.status === 403) throw new Error('書き込めませんでした（リポジトリ名と、鍵の「Contents: 読み書き」を確かめてください）');
  if (!r.ok) throw new Error(`書き込めませんでした（${r.status}）`);
  return true;
}

// リポジトリに届くか確かめる
export async function testRepo(cfg) {
  const r = await gh(cfg, 'GET', `/repos/${cfg.repo}`);
  if (r.status === 404) throw new Error('リポジトリが見つかりません（名前と、鍵で選んだリポジトリを確かめてください）');
  if (!r.ok) throw new Error(`確かめられませんでした（${r.status}）`);
  const j = await r.json();
  if (!j.private) throw new Error('公開リポジトリです。非公開（Private）のリポジトリを使ってください');
  return true;
}

// ------------------------------------------------------------ 端末側

export async function getSyncConfig() { return store.kvGet('sync', null); }
export async function setSyncConfig(cfg) {
  await store.kvSet('sync', cfg);
  await keepSync(cfg).catch(e => console.warn('控えを保存できませんでした', e));
}
// 同期をやめる（控えを先に消す。残っていると次の起動で戻ってしまう）
export async function clearSyncConfig() {
  await keepSync(null);
  await store.del('kv', 'sync'); await store.del('kv', 'syncState');
}
// 起動時: 端末の保存が消えて同期先がなくなっていたら、控えから戻す（戻したら true）
export async function restoreSyncConfig() {
  try {
    const cfg = await getSyncConfig();
    if (cfg) { await keepSync(cfg); return false; }
    const kept = await keptSync();
    if (!kept || !kept.repo || !kept.token) return false;
    // 最初から入っている問題は入れ直さない（消したものや直したものを、同期で上書きしないため）
    await store.kvSet('seededLegacy', true);
    await setSyncConfig({ ...kept, restoredAt: Date.now() });
    return true;
  } catch (e) { console.warn('同期先の控えを確かめられませんでした', e); return false; }
}
export async function syncState() { return store.kvGet('syncState', null); }

// この端末の同期データを作る
async function localDoc() {
  const positions = (await store.all('positions')).filter(p => SHARE.has(p.status));
  return { app: 'shogi-lab', kind: 'sync', version: 1, positions, quotes: await loadQuotes(), tasks: await loadTasks(), taskDays: await loadDays(), deleted: await store.kvGet('deleted', {}) };
}

// まとめた結果をこの端末に書き込む（変わった件数を返す）
async function applyLocal(merged) {
  let n = 0;
  const byId = new Map(merged.positions.map(p => [p.id, p]));
  for (const p of merged.positions) {
    const cur = await store.get('positions', p.id);
    // 解析し直し中などの局面は、この端末の作業を優先して触らない
    if (cur && !SHARE.has(cur.status)) continue;
    if (cur && stableJSON(cur) === stableJSON(p)) continue;
    await store.put('positions', p); n++;
  }
  for (const [id, at] of Object.entries(merged.deleted)) {
    if (byId.has(id)) continue;
    const cur = await store.get('positions', id);
    if (cur && SHARE.has(cur.status) && at >= (cur.updatedAt || 0)) {
      await store.del('positions', id);
      if (cur.imageId) await store.del('images', cur.imageId);
      n++;
    }
  }
  await store.kvSet('deleted', merged.deleted);
  const qs = await loadQuotes();
  if (stableJSON([...qs].sort((x, y) => (x.id < y.id ? -1 : 1))) !== stableJSON(merged.quotes)) { await saveQuotes(merged.quotes); n++; }
  const byIdOrder = l => [...l].sort((x, y) => (x.id < y.id ? -1 : 1));
  if (stableJSON(byIdOrder(await loadTasks())) !== stableJSON(merged.tasks)) { await saveTasks(merged.tasks); n++; }
  if (stableJSON(byIdOrder(await loadDays())) !== stableJSON(merged.taskDays)) { await saveDays(merged.taskDays); n++; }
  return n;
}

let busy = null, timer = null, dirty = false, label = 'この端末';

// 今すぐ同期する。{changed: この端末で変わった件数, pushed: 書き込んだか}
export function syncNow() {
  if (busy) return busy;
  busy = (async () => {
    clearTimeout(timer); dirty = false;
    const cfg = await getSyncConfig();
    if (!cfg || !cfg.repo || !cfg.token) return null;
    try {
      for (let i = 0; i < 4; i++) {
        const remote = await readRemote(cfg);
        const merged = mergeDocs(await localDoc(), remote ? remote.doc : {});
        const text = stableJSON(merged);
        const changed = await applyLocal(merged);
        let pushed = false;
        if (!remote || remote.text !== text) {
          pushed = await writeRemote(cfg, text, remote && remote.sha, label);
          if (!pushed) continue; // ほかの端末が先に書いた。読み直して合わせ直す
        }
        await store.kvSet('syncState', { at: Date.now(), ok: true, msg: '' });
        if (changed) emit('synced', { changed });
        return { changed, pushed };
      }
      throw new Error('ほかの端末と同時に書き込みが続きました。少しあとでもう一度試してください');
    } catch (e) {
      await store.kvSet('syncState', { at: Date.now(), ok: false, msg: e.message || String(e) });
      throw e;
    }
  })().finally(() => { busy = null; });
  return busy;
}

// 少し待ってから同期する（続けて変わったときはまとめて1回にする）
function schedule(ms) {
  dirty = true;
  clearTimeout(timer);
  timer = setTimeout(() => syncNow().catch(e => console.warn('同期に失敗', e)), ms);
}

// 自動の同期を始める（起動時・局面が変わって1分後・アプリを閉じるとき・開き直したとき）
export function startSync(name) {
  label = name || label;
  onChange(kind => { if (kind === 'positions' || kind === 'quotes' || kind === 'tasks') schedule(60000); });
  document.addEventListener('visibilitychange', async () => {
    if (!(await getSyncConfig())) return;
    if (document.visibilityState === 'hidden') { if (dirty) syncNow().catch(() => {}); return; }
    const st = await syncState();
    if (!st || Date.now() - st.at > 2 * 60000) schedule(1000);
  });
  window.addEventListener('online', () => schedule(3000));
  schedule(3000);
}
