// 心構え（名言集）のデータ。端末内の kv（キー quotes）に配列で保存する。リポジトリには同梱しない
// 名言 {id, text, source, note, cats:[分類], tags:[タグ], pids:[局面ID], createdAt, updatedAt}
import { store, newId, emit } from './store.js';

const KEY = 'quotes';
const DAY = 864e5;

// 保存されている名言をすべて読む
export async function loadQuotes() {
  const v = await store.kvGet(KEY, []);
  return Array.isArray(v) ? v : [];
}

// 名言の配列をまとめて保存する
export async function saveQuotes(list) {
  await store.kvSet(KEY, list);
  emit('quotes', list);
}

// 1件を追加または更新する（id がなければ追加）
export async function putQuote(q) {
  const list = await loadQuotes();
  const now = Date.now();
  const i = q.id ? list.findIndex(x => x.id === q.id) : -1;
  const next = normalize({ ...(i >= 0 ? list[i] : { id: newId('q'), createdAt: now }), ...q, updatedAt: now });
  if (i >= 0) list[i] = next; else list.push(next);
  await saveQuotes(list);
  return next;
}

// 1件を消す
export async function deleteQuote(id) {
  await saveQuotes((await loadQuotes()).filter(x => x.id !== id));
}

// 局面との紐づけを付けたり外したりする
export async function linkQuote(id, pid, on) {
  const list = await loadQuotes();
  const q = list.find(x => x.id === id);
  if (!q) return;
  const pids = new Set(q.pids || []);
  if (on) pids.add(pid); else pids.delete(pid);
  q.pids = [...pids]; q.updatedAt = Date.now();
  await saveQuotes(list);
}

// 欠けている項目を補う
export function normalize(q) {
  return { text: '', source: '', note: '', cats: [], tags: [], pids: [], ...q };
}

// 局面に一番近い名言を1つ選ぶ: この局面 → 同じタグ → 同じ分類 → 全体
export function pickFor(p, quotes, rnd = Math.random) {
  const qs = quotes.map(normalize).filter(q => q.text.trim());
  if (!qs.length) return null;
  const tags = p.tags || [];
  const tiers = [
    qs.filter(q => q.pids.includes(p.id)),
    qs.filter(q => q.tags.some(t => tags.includes(t))),
    qs.filter(q => q.cats.includes(p.category)),
    qs,
  ];
  const t = tiers.find(x => x.length);
  return t[Math.floor(rnd() * t.length) % t.length];
}

// 今日の一言: 日付で決まる1件（その日のうちは同じ）
export function todayQuote(quotes, now = Date.now()) {
  const qs = quotes.map(normalize).filter(q => q.text.trim()).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  if (!qs.length) return null;
  const day = Math.floor((now - new Date(now).getTimezoneOffset() * 6e4) / DAY);
  return qs[((day * 7919) % qs.length + qs.length) % qs.length];
}
