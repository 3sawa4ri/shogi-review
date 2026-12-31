// Waitzkin（旧名: 局面復習帳）Service Worker
// 1. オフラインで使えるようにアプリ一式をキャッシュする
// 2. エンジンのスレッド（SharedArrayBuffer）に必要な「クロスオリジン分離」のヘッダーを付ける
//    （GitHub Pages ではヘッダーを設定できないため、ここで付け足す）
// 3. Android の「共有」から送られた画像を受け取る（manifest の share_target）
// 4. タスク管理の通知を押したときに画面を開く
//
// ファイルを変更したら VER を1つ上げること。
const VER = 'v57';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/store.js', 'js/shogi.js', 'js/tsume.js', 'js/tsume-worker.js', 'js/tsume-core.wasm', 'js/engine.js', 'js/engine-worker.js', 'js/classify.js', 'js/vision.js',
  'js/pipeline.js', 'js/srs.js', 'js/util.js', 'js/mind.js', 'js/native.js', 'js/sync.js', 'js/ui/board.js', 'js/ui/evalgraph.js', 'js/ui/fade.js', 'js/ui/theme.js', 'js/views/problem.js', 'js/views/mate-tree.js', 'js/views/editor.js', 'js/views/mind.js', 'js/views/kifu.js', 'js/kifu.js', 'js/human.js', 'js/human/net.js', 'js/human/file.js', 'js/human/worker.js', 'js/human/kernel.wasm', 'js/tasks.js', 'js/notify.js', 'js/views/tasks.js', 'js/views/task-focus.js', 'js/views/task-week.js', 'js/views/task-log.js', 'js/views/task-read.js', 'js/ui/sleepgraph.js', 'js/ui/dragsort.js',
  'js/recognize/img.js', 'js/recognize/reader.js',
  'engine/yaneuraou.tsuyou.js', 'engine/yaneuraou.tsuyou.wasm', 'engine/yaneuraou.tsuyou.relaxed.wasm', 'engine/yaneuraou.tsuyou.worker.js',
  'engine/eval/nn.bin', 'engine/eval/progress.bin',
  'templates/quest/index.json', 'templates/quest/extra-1.json', 'templates/quest/extra-2.json', 'templates/quest/extra-3.json', 'templates/quest/extra-4.json', 'templates/wars/vectors.json', 'templates/photo/vectors.json', 'templates/book/vectors.json', 'data/legacy.json',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable.png', 'LICENSES.md',
];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open('shell-' + VER);
    // ブラウザの一時保存を通さずに取り直す（古いファイルを新しい版に入れてしまわないように）
    await c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })));
    // 手本の画像（index.json に載っているもの）
    try {
      const list = await (await fetch('templates/quest/index.json')).json();
      await c.addAll(list.map(t => 'templates/quest/' + t.file));
    } catch (err) { /* なくても動く */ }
    await self.skipWaiting();
  })());
});

// 画面からの問い合わせ: 今の版を返す
self.addEventListener('message', e => {
  if (e.data === 'version' && e.source) e.source.postMessage({ type: 'version', ver: VER });
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('shell-') && k !== 'shell-' + VER) await caches.delete(k);
    await self.clients.claim();
  })());
});

function isolate(res) {
  if (!res || res.status === 0 || res.type === 'opaque' || res.type === 'opaqueredirect') return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Embedder-Policy', 'credentialless');
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);

  if (req.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      try {
        const fd = await req.formData();
        const c = await caches.open('share-inbox');
        let i = 0;
        for (const f of fd.getAll('images')) {
          if (!(f instanceof File)) continue;
          const key = new URL(`shared/${Date.now()}-${i++}?name=${encodeURIComponent(f.name || 'shared.png')}`, self.registration.scope);
          await c.put(new Request(key), new Response(f, { headers: { 'Content-Type': f.type || 'image/png' } }));
        }
      } catch (err) { /* 受け取れなかったときもアプリは開く */ }
      return Response.redirect(new URL('./#inbox', self.registration.scope).href, 303);
    })());
    return;
  }
  if (req.method !== 'GET') return;

  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(caches.open('fonts').then(c => c.match(req).then(hit => hit || fetch(req).then(res => { c.put(req, res.clone()); return res; }))));
    return;
  }

  if (url.origin !== location.origin) return;

  e.respondWith((async () => {
    const cache = await caches.open('shell-' + VER);
    const hit = await cache.match(req, { ignoreSearch: true });
    const net = fetch(req).then(res => {
      if (res.ok && req.url.indexOf('/shared/') < 0) cache.put(req, res.clone());
      return res;
    }).catch(() => null);
    // 画面（HTML）は新しいものを優先、ほかはキャッシュを優先
    const res = req.mode === 'navigate' ? ((await net) || hit) : (hit || (await net));
    if (!res) return new Response('オフラインです', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    return isolate(res);
  })());
});

// タスク管理の通知を押したら、開いている画面を前に出してタスクの画面へ（なければ開く）
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const url = new URL('./#tasks', self.registration.scope).href;
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // 「済み」「30分あとで」のボタン: 開いている画面に頼む。閉じていれば、頼みごとを付けて開く
    const ref = (e.notification.data && e.notification.data.ref) || '';
    if (e.action) {
      if (list.length) { list[0].postMessage({ type: 'task-action', action: e.action, ref }); try { await list[0].focus(); } catch (err) { /* 前に出せなくても頼みごとは届く */ } return; }
      await self.clients.openWindow(new URL(`./#tasks?do=${encodeURIComponent(e.action)}&ref=${encodeURIComponent(ref)}`, self.registration.scope).href);
      return;
    }
    for (const c of list) { try { await c.focus(); if ('navigate' in c) await c.navigate(url); return; } catch (err) { /* 次へ */ } }
    await self.clients.openWindow(url);
  })());
});
