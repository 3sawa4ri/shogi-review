// データの保存（IndexedDB）。スマホの中だけに保存される。
// ストア:
//   positions  局面 {id, sfen, status, category, ...}  status: reading|review|queued|analyzing|ready|error
//   images     画像 {id, blob, name, addedAt}
//   templates  駒の手本 {id, profile, label, vec(Float32Array), w, h, addedAt}
//   kv         設定など {key, value}
const DB_NAME = 'shogi-lab', DB_VER = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const rq = indexedDB.open(DB_NAME, DB_VER);
    rq.onupgradeneeded = () => {
      const db = rq.result;
      if (!db.objectStoreNames.contains('positions')) {
        const s = db.createObjectStore('positions', { keyPath: 'id' });
        s.createIndex('status', 'status');
        s.createIndex('category', 'category');
      }
      if (!db.objectStoreNames.contains('images')) db.createObjectStore('images', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('templates')) {
        const t = db.createObjectStore('templates', { keyPath: 'id' });
        t.createIndex('profile', 'profile');
      }
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' });
    };
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => rej(rq.error);
  });
  return dbp;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    // 失敗したらトランザクションを取り消し、元のエラーをそのまま返す（黙って消さない）
    Promise.resolve(fn(s)).then(v => { out = v; }, e => {
      try { t.abort(); } catch (x) { /* すでに終わっている */ }
      rej(e);
    });
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('保存できませんでした'));
  });
}

const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const store = {
  get: (s, id) => tx(s, 'readonly', st => req(st.get(id))),
  all: (s) => tx(s, 'readonly', st => req(st.getAll())),
  byIndex: (s, idx, v) => tx(s, 'readonly', st => req(st.index(idx).getAll(v))),
  put: (s, obj) => tx(s, 'readwrite', st => req(st.put(obj))),
  del: (s, id) => tx(s, 'readwrite', st => req(st.delete(id))),
  clear: (s) => tx(s, 'readwrite', st => req(st.clear())),
  async kvGet(key, dflt) { const r = await this.get('kv', key); return r ? r.value : dflt; },
  kvSet(key, value) { return this.put('kv', { key, value }); },
  async persist() { try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) { /* 何もしない */ } },
};

// 局面の更新（部分更新）。変更を画面に知らせる
export async function updatePosition(id, fields) {
  const cur = await store.get('positions', id);
  if (!cur) return null;
  const next = { ...cur, ...fields, updatedAt: Date.now() };
  await store.put('positions', next);
  emit('positions', next);
  return next;
}

export async function addPosition(obj) {
  const now = Date.now();
  const p = { box: 0, due: 0, history: [], tags: [], note: '', createdAt: now, updatedAt: now, ...obj };
  await store.put('positions', p);
  emit('positions', p);
  return p;
}

// 局面を消す（画像も消し、ほかの端末にも消したことが伝わるよう記録する）
export async function removePosition(p) {
  await store.del('positions', p.id);
  if (p.imageId) await store.del('images', p.imageId);
  await markDeleted(p.id);
  emit('positions', { id: p.id, deleted: true });
}

// 消した日時を記録する（同期で使う。キー deleted に {id: 日時}）
export async function markDeleted(id) {
  const m = await store.kvGet('deleted', {});
  m[id] = Date.now();
  await store.kvSet('deleted', m);
}

export function newId(prefix = 'p') {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `${prefix}${ymd}-${Math.random().toString(36).slice(2, 8)}`;
}

// 変更の通知（画面の再描画用）
const listeners = new Set();
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function emit(kind, obj) { for (const f of listeners) { try { f(kind, obj); } catch (e) { console.error(e); } } }
