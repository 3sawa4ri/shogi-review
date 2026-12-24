// 画面で共通に使う小さな道具
import { store } from './store.js';
import { CATEGORIES } from './classify.js';

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function catBadge(c) {
  const i = CATEGORIES.indexOf(c);
  return `<span class="cat${i >= 0 && i < 7 ? ' c' + i : ''}">${esc(c || '未分類')}</span>`;
}

let toastTimer = null;
// 画面の下に短く知らせる。action = {label, fn} を渡すと、押せるボタンを添えて長めに出す（「元に戻す」など）
export function toast(text, action) {
  let el = document.querySelector('.toast');
  if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = text;
  if (action) {
    const b = document.createElement('button');
    b.className = 'b small'; b.textContent = action.label;
    b.addEventListener('click', () => { clearTimeout(toastTimer); el.remove(); action.fn(); });
    el.append(' ', b);
  }
  el.style.opacity = '1';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, action ? 6000 : 2600);
}

export async function copyText(text, done = 'コピーしました') {
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch (e) {
    // 使えないときは選択できる形で見せる
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast(done); } catch (e2) { toast('コピーできませんでした'); }
    ta.remove();
  }
}

const urls = new Map();
export async function imageURL(imageId) {
  if (urls.has(imageId)) return urls.get(imageId);
  const im = await store.get('images', imageId);
  if (!im) return null;
  const u = URL.createObjectURL(im.blob);
  urls.set(imageId, u);
  return u;
}

// 一度でも使ったタグをすべて返す（局面とマインドセットの両方から）
export async function allTags() {
  const set = new Map();
  for (const p of await store.all('positions')) for (const t of p.tags || []) set.set(t, (set.get(t) || 0) + 1);
  const qs = await store.kvGet('quotes', []);
  for (const q of Array.isArray(qs) ? qs : []) for (const t of q.tags || []) set.set(t, (set.get(t) || 0) + 1);
  return [...set.keys()].sort((a, b) => a.localeCompare(b, 'ja'));
}

export function goto(hash) { if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange')); else location.hash = hash; }

export const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 何もしない */ } },
};
