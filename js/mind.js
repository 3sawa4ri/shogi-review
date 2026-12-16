// マインドセット（名言集）のデータ。端末内の kv（キー quotes）に配列で保存する。リポジトリには同梱しない
// 名言 {id, text, author:著者名, book:著書名, source:出典メモ（ページ・対局など）, note, cats:[分類], tags:[タグ], pids:[局面ID], createdAt, updatedAt}
import { store, newId, emit, markDeleted } from './store.js';

const KEY = 'quotes';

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
  await markDeleted(id);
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
  return { text: '', author: '', book: '', source: '', note: '', cats: [], tags: [], pids: [], ...q };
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

// ホームに出す1件: 集めた言葉からランダムに選ぶ
export function randomQuote(quotes, rnd = Math.random) {
  const qs = quotes.map(normalize).filter(q => q.text.trim());
  return qs.length ? qs[Math.floor(rnd() * qs.length) % qs.length] : null;
}

// 出典の1行（著者名 書名・媒体名 出典メモ）。『』や「」は付けず、書いたとおりに並べる
export function sourceLine(q) {
  const n = normalize(q);
  return [n.author, n.book, n.source].map(x => (x || '').trim()).filter(Boolean).join(' ');
}

// 一度書いたことのある値を、使った回数の多い順に返す（入力候補に使う）
export function usedValues(quotes, key) {
  const m = new Map();
  for (const q of quotes) {
    const v = q[key];
    for (const x of Array.isArray(v) ? v : [v]) if (typeof x === 'string' && x.trim()) m.set(x.trim(), (m.get(x.trim()) || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja')).map(e => e[0]);
}
