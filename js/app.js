// 画面の切り替えと、ホーム・取り込み・一覧・復習・設定の各画面
import { store, onChange, addPosition, updatePosition } from './store.js';
import { init, addImages, getSettings, saveSettings, progress, runQueue, takeShared } from './pipeline.js';
import { CATEGORIES, DEFAULTS } from './classify.js';
import { PROFILES, clearCache, resetTemplates } from './recognize/reader.js';
import { THEMES, getTheme, setTheme, applyTheme } from './ui/theme.js';
import { engine, npsText } from './engine.js';
import { isDue, dueLabel } from './srs.js';
import { renderProblem } from './views/problem.js';
import { miniBoardSVG } from './ui/board.js';
import { swapScreen } from './ui/fade.js';
import { renderEditor } from './views/editor.js';
import { renderMind, quoteHTML, listSwitch } from './views/mind.js';
import { renderKifu } from './views/kifu.js';
import { loadQuotes, saveQuotes, randomQuote } from './mind.js';
import { esc, catBadge, toast, imageURL, allTags, goto, ls } from './util.js';
import { inApp, APP_KIND, canUpdateApp, checkAppUpdate, installAppUpdate, saveFile, startAutoBackup, runBackup, backupSoon, AUTO_NAME, FOLDER } from './native.js';
import { renderTasks, homeTaskCard, bindHomeTask } from './views/tasks.js';
import { loadTasks, saveTasks, loadDays, saveDays } from './tasks.js';
import { startNotify } from './notify.js';
import { installedModels, restoreModels, importModel, fetchModel, canFetchModel, removeModel, MODEL_URL } from './human.js';
import { syncNow, startSync, getSyncConfig, setSyncConfig, clearSyncConfig, restoreSyncConfig, syncState, testRepo } from './sync.js';

applyTheme();

const main = document.getElementById('main');

// ------------------------------------------------------------ アプリとしてインストール
// Chrome はインストールできる状態になると beforeinstallprompt を出す。これを取っておき、ホームのボタンから出す
let installPrompt = null;
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone === true;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; if ((location.hash || '#home').startsWith('#home')) route(); });
addEventListener('appinstalled', () => { installPrompt = null; toast('ホーム画面にアプリを追加しました'); if ((location.hash || '#home').startsWith('#home')) route(); });
function installHTML() {
  if (isStandalone() || ls.get('installHidden')) return '';
  return `<div class="card install"><strong>📲 スマホのアプリとして使う</strong>
    <p class="sub">ホーム画面のアイコンから、ブラウザの枠なしで開けるようになります。ほかのアプリの「シェアする」からこのアプリを選べるのも、インストールしたあとです。</p>
    ${installPrompt ? '<div class="btns"><button class="b pri" id="install">アプリとしてインストール</button></div>'
      : '<p class="sub">Chrome の右上の「︙」から「アプリをインストール」（または「ホーム画面に追加」→「インストール」）を選んでください。</p>'}
    <div class="btns"><button class="b small" id="installHide">表示しない</button></div></div>`;
}
function bindInstall() {
  const b = main.querySelector('#install');
  if (b) b.addEventListener('click', async () => { const pr = installPrompt; installPrompt = null; await pr.prompt(); await pr.userChoice; route(); });
  const h = main.querySelector('#installHide');
  if (h) h.addEventListener('click', () => { ls.set('installHidden', 1); route(); });
}
let cleanup = null;
const STATUS_JA = { reading: '読み取り中', review: '確認待ち', queued: '解析待ち', analyzing: '解析中', ready: '分類済み', error: 'エラー' };

// ------------------------------------------------------------ 画面の切り替え
// fade: 別の画面へ移るとき true（同じ画面の描き直しでは、ちらつかないようにフェードしない）
async function route(fade = false) {
  const h = location.hash.slice(1) || 'home';
  const [path, qs] = h.split('?');
  const q = new URLSearchParams(qs || '');
  const [name, arg] = path.split('/');
  document.querySelectorAll('nav.tabs a').forEach(a => {
    const tab = name === 'tasks' && ['log', 'habits', 'week', 'read'].includes(arg) ? 'log' : { edit: 'inbox', new: 'inbox', kifu: 'inbox', p: 'list', mind: 'list', review: 'home' }[name] || name;
    const on = a.dataset.tab === tab;
    a.classList.toggle('on', on);
    // 読み上げ機能向けに、今いる画面のタブを伝える
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  const draw = () => drawScreen(name, arg, q);
  if (fade) await swapScreen(main, draw); else await draw();
  updateBadge();
}

// 画面の中身を描く
async function drawScreen(name, arg, q) {
  if (cleanup) { try { cleanup(); } catch (e) { /* 何もしない */ } cleanup = null; }
  window.scrollTo(0, 0);
  try {
    if (name === 'inbox') await renderInbox();
    else if (name === 'edit') await renderEditor(main, arg);
    else if (name === 'new') await renderEditor(main, null);
    else if (name === 'list') await renderList(q);
    else if (name === 'p') cleanup = await renderProblem(main, arg);
    else if (name === 'review') await renderReview(q);
    else if (name === 'settings') { await renderSettings(); if (arg === 'human') main.querySelector('#human').scrollIntoView(); }
    else if (name === 'mind') await renderMind(main, arg, q);
    else if (name === 'kifu') cleanup = await renderKifu(main);
    else if (name === 'tasks') cleanup = await renderTasks(main, arg, q);
    else await renderHome();
  } catch (e) {
    console.error(e);
    main.innerHTML = `<div class="wrap"><div class="alert err">画面を表示できませんでした: ${esc(e.message)}</div></div>`;
  }
}

async function updateBadge() {
  const all = await store.all('positions');
  const n = all.filter(p => p.status === 'review' || p.status === 'error').length;
  const a = document.querySelector('nav.tabs a[data-tab="inbox"] .badge');
  a.textContent = n; a.classList.toggle('hidden', !n);
}

// ------------------------------------------------------------ ホーム
async function renderHome() {
  const all = await store.all('positions');
  const ready = all.filter(p => p.status === 'ready');
  const due = ready.filter(isDue);
  const marked = ready.filter(p => p.bookmark).length;
  const pending = all.filter(p => p.status !== 'ready').length;
  const tags = new Map();
  for (const p of ready) for (const t of p.tags || []) tags.set(t, (tags.get(t) || 0) + 1);
  const rq = randomQuote(await loadQuotes());
  main.innerHTML = `<div class="wrap">
    <header class="top"><img src="icons/icon-192.png" alt=""><h1>Waitzkin</h1></header>
    ${installHTML()}
    ${await homeTaskCard()}
    <p class="sub" id="eng">${engineLine()}</p>
    <a class="big" href="#review"><span>今日の復習<br><span style="font-size:14px;opacity:.8">間隔をあけて出し直す問題</span></span><strong>${due.length}</strong></a>
    <a class="big bm" href="#review?b=1&all=1"><span>★ ブクマした問題<br><span style="font-size:14px;opacity:.8">${marked ? '期限に関係なく、まとめて解き直す' : '解く画面の「☆ ブクマ」で印を付けた問題'}</span></span><strong>${marked}</strong></a>
    <a class="mindcard" href="#mind"><span class="sub">マインドセット</span>${rq ? quoteHTML(rq) : '<span class="sub">心に残った言葉を集めておくと、ここにランダムで1つ出ます。</span>'}<span class="sub more">一覧を開く ›</span></a>
    ${pending ? `<p class="sub"><a href="#inbox">取り込み中・確認待ちが${pending}件あります</a></p>` : ''}
    <h2>分類ごと</h2>
    <div class="tiles">${CATEGORIES.map(c => {
      const list = ready.filter(p => p.category === c), d = list.filter(isDue).length;
      return `<a class="tile" href="#review?c=${encodeURIComponent(c)}">${catBadge(c)}<strong>${list.length}</strong><span>${d ? `<span class="due">今日${d}問</span>` : '今日はなし'}</span></a>`;
    }).join('')}</div>
    ${tags.size ? `<h2>タグごと</h2><div class="chips">${[...tags.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => `<a class="chip" href="#review?t=${encodeURIComponent(t)}">${esc(t)} <span class="sub">${n}</span></a>`).join('')}</div>` : ''}
    ${!all.length ? `<h2>はじめに</h2><p>将棋クエストなどの画面で「シェアする」からこのアプリを選ぶか、「取り込み」から画像を選ぶと、局面を読み取って自動で分類します。</p>` : ''}
  </div>`;
  bindInstall();
  bindHomeTask(main);
}

function engineLine() {
  if (engine.status === 'ready') return `エンジン: ${esc(engine.name)}・${esc(engine.kind)}（準備できています）${engine.lastStats && engine.lastStats.nps ? `<br>最後の解析: ${esc(npsText(engine.lastStats, false))}` : ''}`;
  if (engine.status === 'loading') return 'エンジンを準備しています…';
  if (engine.status === 'error') return `エンジンを動かせません: ${esc(engine.error)}`;
  return 'エンジン: つようら王11micro（解析のときに読み込みます）';
}

// ------------------------------------------------------------ 取り込み
async function renderInbox() {
  const s = await getSettings();
  const all = (await store.all('positions')).filter(p => p.status !== 'ready').sort((a, b) => b.createdAt - a.createdAt);
  main.innerHTML = `<div class="wrap">
    <header class="top"><h1>取り込み</h1></header>
    <div class="field"><label for="prof">画像の種類</label>
      <select id="prof">${Object.entries(PROFILES).map(([k, v]) => `<option value="${k}"${k === s.defaultProfile ? ' selected' : ''}>${esc(v.name)}</option>`).join('')}</select></div>
    <div class="btns">
      <label class="b pri"><input type="file" id="files" accept="image/*" multiple hidden>画像を選ぶ</label>
      <a class="b" href="#new" style="text-decoration:none">手で入力する</a>
      <a class="b" href="#kifu" style="text-decoration:none">棋譜から問題をつくる</a>
    </div>
    <p class="note">アプリの「シェアする」からこのアプリを選んでも取り込めます。そのときは、ここで選んだ種類で読み取ります。</p>
    <div id="prog"></div>
    <h2>処理中・確認待ち</h2>
    <ul class="list" id="list">${all.length ? '' : '<li class="sub" style="padding:12px 4px">ありません</li>'}</ul>
  </div>`;
  main.querySelector('#prof').addEventListener('change', async e => { s.defaultProfile = e.target.value; await saveSettings(s); });
  main.querySelector('#files').addEventListener('change', async e => {
    const files = [...e.target.files]; e.target.value = '';
    if (!files.length) return;
    await addImages(files, main.querySelector('#prof').value);
    toast(`${files.length}枚を取り込みました`);
    renderInbox();
  });
  const ul = main.querySelector('#list');
  for (const p of all) {
    const li = document.createElement('li');
  const thumb = p.imageId ? await imageURL(p.imageId) : '';
    const target = p.status === 'review' || (p.status === 'error' && p.imageId) ? `#edit/${p.id}` : `#p/${p.id}`;
    li.innerHTML = `<a href="${target}">${thumb ? `<img class="thumb" src="${thumb}" alt="">` : '<span class="thumb"></span>'}<span><span class="t">${esc(STATUS_JA[p.status] || p.status)}</span><br><span class="s">${esc(p.status === 'error' ? p.error || '' : p.status === 'review' ? reviewNote(p) : PROFILES[p.profile] ? PROFILES[p.profile].name : '手入力')}</span></span><span class="r">${p.status === 'review' ? '確認する' : ''}</span></a>`;
    ul.appendChild(li);
  }
  showProgress();
}

function reviewNote(p) {
  const r = p.readInfo || {};
  const n = (r.unsure || []).length;
  if (!r.found) return '盤が見つかりませんでした';
  if (r.turnKnown === false) return '手番を選んでください';
  if ((r.problems || []).length) return r.problems[0];
  return n ? `自信のないところが${n}か所` : '内容を確かめてください';
}

function showProgress() {
  const el = main.querySelector('#prog');
  if (!el) return;
  el.innerHTML = progress.id ? `<div class="alert">解析中: ${esc(progress.step || '')}</div>` : '';
}

// ------------------------------------------------------------ 一覧
async function renderList(q) {
  const cat = q.get('c') || '', tag = q.get('t') || '', word = q.get('q') || '', bm = q.get('b') === '1';
  const all = (await store.all('positions')).filter(p => p.status === 'ready').sort((a, b) => b.createdAt - a.createdAt);
  const tags = await allTags();
  const shown = all.filter(p => (!cat || p.category === cat) && (!tag || (p.tags || []).includes(tag)) && (!bm || p.bookmark) && (!word || (p.note || '').includes(word) || (p.reason || '').includes(word)));
  const qp = (c, t, b) => new URLSearchParams({ ...(c ? { c } : {}), ...(t ? { t } : {}), ...(b ? { b: '1' } : {}) });
  const href = (c, t, b = bm) => `#list?${qp(c, t, b)}`;
  main.innerHTML = `<div class="wrap">
    <header class="top"><h1>一覧</h1><span class="sub">${shown.length}件</span></header>
    ${listSwitch('list')}
    <div class="scroll"><a class="chip${!cat ? ' on' : ''}" href="${href('', tag)}">すべて</a>${CATEGORIES.map(c => `<a class="chip${cat === c ? ' on' : ''}" href="${href(c, tag)}">${esc(c)} <span>${all.filter(p => p.category === c).length}</span></a>`).join('')}<a class="chip${bm ? ' on' : ''}" href="${href(cat, tag, !bm)}" aria-pressed="${bm}">★ ブクマ <span>${all.filter(p => p.bookmark).length}</span></a></div>
    <div class="btns" style="margin:10px 0">
      <select id="tag" aria-label="タグで絞り込む"><option value="">タグ: すべて</option>${tags.map(t => `<option${t === tag ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>
      <a class="b small" style="text-decoration:none" href="#review?${qp(cat, tag, bm)}${bm ? '&all=1' : ''}">この条件で復習</a>
      ${shown.length ? '<button class="b small" id="pick" aria-pressed="false">まとめてタグ付け</button>' : ''}
    </div>
    <div class="card bulk hidden" id="bulk">
      <div class="btns"><span id="bulkN" class="sub">0件を選択中</span><button class="b small" id="bulkAll">表示中をすべて選ぶ</button><button class="b small" id="bulkNone">選択を外す</button></div>
      <div class="btns" style="margin-top:8px"><input type="text" id="bulkTag" list="bulkTags" placeholder="タグ" style="flex:1;min-width:0" autocomplete="off"><datalist id="bulkTags">${tags.map(t => `<option value="${esc(t)}">`).join('')}</datalist><button class="b small pri" id="bulkAdd">付ける</button><button class="b small" id="bulkDel">外す</button></div>
      ${tags.length ? `<div class="scroll" id="bulkPick" style="margin-top:8px">${tags.map(t => `<button class="chip" data-t="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}
    </div>
    <p class="note hidden" id="bulkNote">一覧の行を押すと選べます。タグは横にすべらせて選ぶか、入力すると絞り込めます。終わったら「まとめてタグ付け」をもう一度押します。</p>
    <ul class="list" id="ul">${shown.length ? '' : '<li class="sub" style="padding:12px 4px">該当する局面はありません</li>'}</ul></div>`;
  main.querySelector('#tag').addEventListener('change', e => goto(href(cat, e.target.value)));
  const ul = main.querySelector('#ul');
  // 300件ずつ表示し、残りは「さらに表示」で足す
  let from = 0;
  const more = document.createElement('button');
  more.className = 'b small';
  more.style.margin = '10px 0';
  const page = async () => {
    more.remove();
    const end = Math.min(from + 300, shown.length);
    for (; from < end; from++) await listItem(ul, shown[from]);
    if (from < shown.length) { more.textContent = `さらに表示（残り${shown.length - from}件）`; ul.after(more); }
  };
  more.addEventListener('click', page);
  await page();
  if (shown.length) bindBulk(shown);
}

// 一覧からまとめてタグを付け外しする
function bindBulk(shown) {
  const $ = s => main.querySelector(s);
  const ul = $('#ul'), sel = new Set();
  let picking = false;
  const mark = () => {
    for (const li of ul.children) if (li.dataset.id) { const on = sel.has(li.dataset.id); li.classList.toggle('sel', on); if (picking) li.firstElementChild.setAttribute('aria-pressed', on); else li.firstElementChild.removeAttribute('aria-pressed'); }
    $('#bulkN').textContent = `${sel.size}件を選択中`;
  };
  $('#pick').addEventListener('click', e => {
    picking = !picking;
    e.target.classList.toggle('pri', picking); e.target.setAttribute('aria-pressed', picking);
    $('#bulk').classList.toggle('hidden', !picking); $('#bulkNote').classList.toggle('hidden', !picking); ul.classList.toggle('picking', picking);
    if (!picking) sel.clear();
    mark();
  });
  ul.addEventListener('click', e => {
    if (!picking) return;
    const li = e.target.closest('li[data-id]'); if (!li) return;
    e.preventDefault();
    if (sel.has(li.dataset.id)) sel.delete(li.dataset.id); else sel.add(li.dataset.id);
    mark();
  });
  $('#bulkAll').addEventListener('click', () => { for (const p of shown) sel.add(p.id); mark(); });
  $('#bulkNone').addEventListener('click', () => { sel.clear(); mark(); });
  const pickBox = $('#bulkPick');
  if (pickBox) pickBox.addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (b) $('#bulkTag').value = b.dataset.t; });
  // 入力した文字を含むタグだけを候補に残す
  const narrow = () => {
    if (!pickBox) return;
    const v = $('#bulkTag').value.trim();
    for (const b of pickBox.children) b.hidden = !!v && !b.dataset.t.includes(v);
  };
  $('#bulkTag').addEventListener('input', narrow);
  const apply = async on => {
    const t = $('#bulkTag').value.trim();
    if (!t) { toast('タグを入力するか選んでください'); return; }
    if (!sel.size) { toast('一覧から局面を選んでください'); return; }
    let n = 0;
    for (const id of sel) {
      const p = shown.find(x => x.id === id); if (!p) continue;
      if (on === (p.tags || []).includes(t)) continue;
      const next = await updatePosition(id, { tags: on ? [...(p.tags || []), t] : (p.tags || []).filter(x => x !== t) });
      if (next) { p.tags = next.tags; n++; }
      const tg = ul.querySelector(`li[data-id="${CSS.escape(id)}"] .tg`);
      if (tg) tg.textContent = (p.tags || []).join('・');
    }
    toast(on ? `${n}件に「${t}」を付けました` : `${n}件から「${t}」を外しました`);
  };
  $('#bulkAdd').addEventListener('click', () => apply(true));
  $('#bulkDel').addEventListener('click', () => apply(false));
  $('#bulkTag').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); apply(true); } });
}

// 一覧の1行を作って足す
async function listItem(ul, p) {
  const li = document.createElement('li');
  li.dataset.id = p.id;
  const [dl, dc] = dueLabel(p);
  li.innerHTML = `<a href="#p/${p.id}">${miniBoardSVG(p.sfen)}<span><span class="t">${p.bookmark ? '<span class="star" aria-label="ブクマ済み">★</span> ' : ''}${catBadge(p.category)} <span class="tg">${esc((p.tags || []).join('・'))}</span></span><br><span class="s">${esc(p.reason || '')}</span></span><span class="r${dc ? ' due' : ''}" style="${dc ? 'color:var(--shu);font-weight:700' : ''}">${esc(dl)}<br><span class="s">${(p.history || []).slice(-5).map(x => x.ok ? '○' : '×').join('')}</span></span></a>`;
  ul.appendChild(li);
}

// ------------------------------------------------------------ 復習
async function renderReview(q) {
  const cat = q.get('c') || '', tag = q.get('t') || '', all = q.get('all') === '1', bm = q.get('b') === '1';
  const pool = (await store.all('positions')).filter(p => p.status === 'ready' && (!cat || p.category === cat) && (!tag || (p.tags || []).includes(tag)) && (!bm || p.bookmark));
  // ブクマは印を付けた順、ほかは出題の期限順
  const queue = (all ? pool : pool.filter(isDue)).sort(bm ? (a, b) => a.bookmark - b.bookmark : (a, b) => (a.due || 0) - (b.due || 0)).map(p => p.id);
  const label = [bm && 'ブクマ', cat, tag && `タグ「${tag}」`].filter(Boolean).join('・') || 'すべて';
  const keep = { ...(cat ? { c: cat } : {}), ...(tag ? { t: tag } : {}), ...(bm ? { b: '1' } : {}) };
  if (bm && (!queue.length || q.get('done'))) {
    main.innerHTML = `<div class="wrap"><header class="top"><h1>復習</h1></header>
      ${q.get('done') ? `<p>ブクマした問題をひととおり解きました 🎉</p>` : `<p>ブクマした問題はまだありません。解く画面の「☆ ブクマ」で印を付けると、ここからまとめて解き直せます。</p>`}
      ${pool.length ? `<div class="btns"><a class="b pri" style="text-decoration:none" href="#review?${new URLSearchParams({ ...keep, all: '1' })}">もう一周する（${pool.length}問）</a><a class="b" style="text-decoration:none" href="#list?${new URLSearchParams(keep)}">一覧で見る</a></div>` : ''}</div>`;
    return;
  }
  if (!queue.length) {
    main.innerHTML = `<div class="wrap"><header class="top"><h1>復習</h1></header>
      <p>${esc(label)}の今日の復習は終わりです 🎉</p>
      ${pool.length ? `<div class="btns"><a class="b" style="text-decoration:none" href="#review?${new URLSearchParams({ ...(cat ? { c: cat } : {}), ...(tag ? { t: tag } : {}), all: '1' })}">期限前の問題も解く（${pool.length}問）</a></div>` : ''}
      <h2>ほかの分類</h2><div class="chips">${CATEGORIES.map(c => `<a class="chip" href="#review?c=${encodeURIComponent(c)}">${esc(c)}</a>`).join('')}</div></div>`;
    return;
  }
  let i = 0;
  const show = async () => {
    if (cleanup) { cleanup(); cleanup = null; }
    if (i >= queue.length) { goto(`#review?${new URLSearchParams(bm ? keep : { ...(cat ? { c: cat } : {}), ...(tag ? { t: tag } : {}) })}&done=${Date.now()}`); return; }
    cleanup = await renderProblem(main, queue[i], { review: { index: i, total: queue.length, label, next: () => { i++; swapScreen(main, show); } } });
    window.scrollTo(0, 0);
  };
  await show();
}

// ------------------------------------------------------------ 設定
async function renderSettings() {
  const s = await getSettings();
  const tpl = await store.all('templates');
  const byProf = {};
  for (const t of tpl) byProf[t.profile] = (byProf[t.profile] || 0) + 1;
  const cores = navigator.hardwareConcurrency || 2;
  const fields = [
    ['movetimeMs', '1局面の思考時間（ミリ秒）', 500, 20000, 500],
    ['nextGap', '次の一手: 最善手と次善手の差（点）', 100, 3000, 50],
    ['nextMinEval', '次の一手: 最善手の評価値の下限', -3000, 3000, 50],
    ['closeGap', '課題局面: 上位3手の差（点以内）', 10, 500, 10],
    ['closeMaxAbs', '課題局面: 形勢の偏りの上限（点）', 200, 5000, 100],
    ['visionGap', 'ビジョン: 上位3手の差（点以内）', 20, 600, 10],
    ['visionEdge', 'ビジョン: 優勢・劣勢とみなす評価値（点）', 50, 2000, 50],
    ['visionMaxAbs', 'ビジョン: 形勢の偏りの上限（点）', 500, 8000, 100],
    ['escapeLoseCp', '逃れ: 負けとみなす評価値（以下）', -5000, 0, 100],
    ['hisshiProbeCp', '必至: 追加で調べる評価値（以上）', 500, 10000, 100],
    ['threatMs', '逃れ: 相手の狙いを読む時間（ミリ秒）', 200, 10000, 100],
    ['tsumeMaxPly', '詰将棋: 探す最大手数', 3, 21, 2],
    ['tsumeTimeSec', '詰将棋: 制限時間（秒）', 3, 120, 1],
    ['tsumeDeepSec', '詰みだけ読み直す: 制限時間（秒）', 10, 600, 10],
  ];
  main.innerHTML = `<div class="wrap">
    <header class="top"><h1>設定</h1></header>
    <h2>画面の明るさ</h2>
    <div class="field"><label for="theme">この端末での見え方</label><select id="theme">${Object.entries(THEMES).map(([k, v]) => `<option value="${k}"${k === getTheme() ? ' selected' : ''}>${v}</option>`).join('')}</select></div>
    <h2>エンジン</h2>
    <p class="sub">${engineLine()}</p>
    <div class="grid2">
      <div class="field"><label for="th">スレッド数（この端末のCPU: ${cores}）</label><input type="number" id="th" min="1" max="${Math.max(1, cores - 1)}" value="${s.engine.Threads}"></div>
      <div class="field"><label for="hash">置換表のメモリ（MB）</label><select id="hash">${[16, 32, 64, 128, 256].map(v => `<option${v === s.engine.USI_Hash ? ' selected' : ''}>${v}</option>`).join('')}</select></div>
    </div>
    <label class="btns" style="min-height:44px"><input type="checkbox" id="relaxed"${s.relaxedSimd !== false ? ' checked' : ''} style="width:22px;height:22px"> relaxed SIMD（速い命令）を使う</label>
    <p class="note">切り替えは、アプリを開き直したときから効きます。使えない端末では自動で従来の版になります。</p>
    <div class="btns"><button class="b small" id="warm">エンジンを準備する</button></div>
    <h2 id="human">人間の推定選択率</h2>
    ${await humanHTML()}
    <h2>分類のしきい値</h2>
    <div class="grid2">${fields.map(([k, l, mn, mx, st]) => `<div class="field"><label for="f_${k}">${esc(l)}</label><input type="number" id="f_${k}" data-k="${k}" min="${mn}" max="${mx}" step="${st}" value="${s.classify[k]}"></div>`).join('')}</div>
    <div class="btns"><button class="b small" id="resetCls">初期値に戻す</button><button class="b small" id="reAll">すべて解析し直す</button></div>
    <h2>読み取り</h2>
    <label class="btns" style="min-height:44px"><input type="checkbox" id="auto"${s.autoConfirm ? ' checked' : ''} style="width:22px;height:22px"> 問題がなければ確認なしで解析へ進む</label>
    <p class="sub">覚えた駒の手本: ${Object.entries(PROFILES).filter(([k]) => k !== 'auto').map(([k, v]) => `${esc(v.name)} ${byProf[k] || 0}`).join('・')}</p>
    <div class="btns"><select id="resetProf">${Object.entries(PROFILES).filter(([k]) => k !== 'auto').map(([k, v]) => `<option value="${k}">${esc(v.name)}</option>`).join('')}</select><button class="b small danger" id="resetTpl">この種類の手本を初期化</button></div>
    <h2>バックアップ</h2>
    ${inApp ? `<p class="sub">局面が変わると「${esc(FOLDER)}/${esc(AUTO_NAME)}」に自動で書き出します（アプリを消してもファイルは残ります）。<br>最後の自動バックアップ: <strong id="autoAt">${await autoAtText()}</strong></p>
    <div class="btns"><button class="b small" id="autoNow">今すぐバックアップ</button></div>
    <p class="sub">書き出したファイルも「${esc(FOLDER)}」に入ります。</p>` : '<p class="sub">データはこの端末の中だけにあります。機種変更の前などに書き出してください。</p>'}
    <div class="btns">
      <button class="b small" id="exp">書き出す（画像なし）</button>
      <button class="b small" id="expImg">書き出す（画像つき）</button>
      <label class="b small"><input type="file" id="imp" accept="application/json,.json" hidden>読み込む</label>
    </div>
    <h2>ほかの端末と同期</h2>
    ${await syncHTML()}
    <h2>アプリのバージョン</h2>
    <p class="sub">今のバージョン: <strong id="ver">確かめています…</strong></p>
    ${inApp && !canUpdateApp ? '' : '<div class="btns"><button class="b small" id="chk">更新を確かめる</button></div>'}
    <p class="note" id="chkMsg" aria-live="polite"></p>
    <h2>このアプリについて</h2>
    <p class="sub">思考エンジン: やねうら王（GPLv3）／評価関数: つようら王11micro（MIT、やねうら王プロジェクト）／推定選択率: shogi-human-policy（nyoki-mtl、コードは MIT）。詳しくは <a href="LICENSES.md">LICENSES.md</a>。</p>
  </div>`;
  const $ = x => main.querySelector(x);
  const save = async () => { await saveSettings(s); toast('保存しました'); };
  $('#th').addEventListener('change', e => { s.engine.Threads = Math.max(1, Math.min(cores, +e.target.value || 1)); save(); });
  $('#theme').addEventListener('change', e => setTheme(e.target.value));
  $('#hash').addEventListener('change', e => { s.engine.USI_Hash = +e.target.value; save(); });
  $('#relaxed').addEventListener('change', e => { s.relaxedSimd = e.target.checked; save(); });
  main.querySelectorAll('[data-k]').forEach(inp => inp.addEventListener('change', () => { s.classify[inp.dataset.k] = +inp.value; save(); }));
  $('#resetCls').addEventListener('click', async () => { s.classify = { ...DEFAULTS }; await save(); renderSettings(); });
  $('#reAll').addEventListener('click', async () => {
    for (const p of await store.all('positions')) if (p.status === 'ready' || p.status === 'error') { if (p.sfen) await store.put('positions', { ...p, status: 'queued' }); }
    runQueue(); toast('解析し直しています'); goto('#inbox');
  });
  $('#auto').addEventListener('change', e => { s.autoConfirm = e.target.checked; save(); });
  $('#warm').addEventListener('click', async () => {
    $('#warm').disabled = true;
    try { await engine.init(t => { main.querySelector('.sub').textContent = t; }); toast('エンジンの準備ができました'); }
    catch (e) { toast(e.message); }
    renderSettings();
  });
  let arm = 0;
  $('#resetTpl').addEventListener('click', async e => {
    if (!arm || Date.now() - arm > 4000) { arm = Date.now(); e.target.textContent = 'もう一度押すと初期化します'; return; }
    const prof = $('#resetProf').value;
    try { await resetTemplates(prof); toast('はじめの手本に戻しました'); } catch (err) { toast(err.message); }
    renderSettings();
  });
  showVersion();
  if (!inApp) $('#chk').addEventListener('click', checkUpdate);
  else if (canUpdateApp) $('#chk').addEventListener('click', checkAppUpdateUI);
  if (inApp) $('#autoNow').addEventListener('click', async () => {
    const at = await runBackup();
    toast(at ? 'バックアップしました' : 'バックアップできませんでした（まだ局面がないときは書き出しません）');
    const x = $('#autoAt'); if (x) x.textContent = await autoAtText();
  });
  bindSync();
  bindHuman();
  $('#exp').addEventListener('click', () => exportData(false));
  $('#expImg').addEventListener('click', () => exportData(true));
  $('#imp').addEventListener('change', async e => { const f = e.target.files[0]; e.target.value = ''; if (f) await importData(f); });
}

// 推定選択率のモデルの欄（設定画面）
async function humanHTML() {
  const has = await installedModels();
  const pick = (kind, label) => `<label class="b small"><input type="file" data-hu="${kind}" accept=".safetensors,.zip,application/zip,application/octet-stream" hidden>${label}</label>`;
  const inst = kind => `<p class="sub">モデル: <strong>取り込み済み${has[kind].version ? `（${esc(has[kind].version)}）` : ''}</strong></p><div class="btns"><button class="b small danger" data-hudel="${kind}">モデルを消す</button>${kind === 'furi' ? pick(kind, '新しい版に入れ替える') : ''}</div>`;
  return `<p class="sub">人がどの手を選びそうかを出します。答えの「候補手」の下と「自由に検討」で見られます。計算はこの端末の中だけで行います。</p>
    <h3>レーティング別（R2000・2300・2600・2800）</h3>
    <p class="sub">モデルは <a href="https://github.com/nyoki-mtl/shogi-human-policy" target="_blank" rel="noopener">shogi-human-policy</a>（nyoki-mtl）v0.1.1。</p>
    ${has.base ? inst('base')
      : canFetchModel ? `<div class="btns"><button class="b small pri" id="huGet">モデルを取り込む（約59MB）</button>${pick('base', 'ファイルから取り込む')}</div>`
        : `<p class="sub">1. <a href="${MODEL_URL}">モデルをダウンロード</a>（約59MB）　2. 下のボタンで、そのファイル（policy.safetensors）を選ぶ</p><div class="btns">${pick('base', 'ファイルから取り込む')}</div>`}
    <h3>振り飛車党プロ</h3>
    ${has.furi ? inst('furi') : `<p class="sub">追加学習したモデル（furibisha-policy の zip）を、そのまま選んでください。</p><div class="btns">${pick('furi', 'ファイルから取り込む')}</div>`}
    <p class="note" id="huMsg" aria-live="polite"></p>`;
}

// 推定選択率のモデルの欄のボタン
function bindHuman() {
  const $ = x => main.querySelector(x);
  const say = t => { const m = $('#huMsg'); if (m) m.textContent = t; };
  const redraw = async () => { if (!$('#huMsg')) return; const y = scrollY; await renderSettings(); scrollTo(0, y); };
  const run = async (btn, job) => {
    if (btn) btn.disabled = true;
    try { await job(); toast('モデルを取り込みました'); await redraw(); }
    catch (e) { say('取り込めませんでした: ' + (e.message || e)); if (btn) btn.disabled = false; }
  };
  if ($('#huGet')) $('#huGet').addEventListener('click', e => run(e.target, () => { say('ダウンロードしています…'); return fetchModel(p => say(p < 100 ? `ダウンロードしています…（${p}%）` : '保存しています…')); }));
  main.querySelectorAll('[data-hu]').forEach(el => el.addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) run(null, () => { say('確かめて保存しています…'); return importModel(el.dataset.hu, f); }); }));
  main.querySelectorAll('[data-hudel]').forEach(b => {
    let arm = 0;
    b.addEventListener('click', async () => {
      if (!arm || Date.now() - arm > 4000) { arm = Date.now(); b.textContent = 'もう一度押すと消します'; return; }
      await removeModel(b.dataset.hudel); toast('モデルを消しました'); await redraw();
    });
  });
}

// 同期の欄（設定画面）
async function syncHTML() {
  const cfg = await getSyncConfig();
  if (!cfg) return `<p class="sub">GitHub の非公開リポジトリを使って、スマホ・PC などで同じ局面と記録を使えます（画像と設定は同期しません）。作り方は HANDOFF.md の「端末どうしの同期」。</p>
    <div class="field"><label for="syRepo">リポジトリ（ユーザー名/リポジトリ名）</label><input id="syRepo" placeholder="例: 3sawa4ri/shogi-review-data" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
    <div class="field"><label for="syTok">鍵（トークン）</label><input id="syTok" type="password" autocomplete="off" spellcheck="false"></div>
    <div class="btns"><button class="b small" id="syStart">保存して同期を始める</button></div>
    <p class="note" id="syMsg" aria-live="polite"></p>`;
  return `<p class="sub">同期先: <strong>${esc(cfg.repo)}</strong><br>最後の同期: <strong id="syAt">${await syncStateText()}</strong></p>
    ${cfg.restoredAt ? `<p class="sub">端末の保存が消えていたため、${new Date(cfg.restoredAt).toLocaleString('ja-JP')} に同期先を自動で戻しました。</p>` : ''}
    <p class="sub">開いたとき・記録が変わって1分後・閉じるときに自動で同期します。</p>
    <div class="btns"><button class="b small" id="syNow">今すぐ同期</button><button class="b small danger" id="syStop">この端末の同期をやめる</button></div>
    <p class="note" id="syMsg" aria-live="polite"></p>`;
}

// 最後の同期の日時と結果を文字にする
async function syncStateText() {
  const st = await syncState();
  if (!st) return 'まだありません';
  return `${new Date(st.at).toLocaleString('ja-JP')}${st.ok ? '' : `（失敗: ${esc(st.msg)}）`}`;
}

// 同期の欄のボタン
function bindSync() {
  const $ = x => main.querySelector(x);
  const say = t => { const m = $('#syMsg'); if (m) m.textContent = t; };
  const run = async () => {
    say('同期しています…');
    try {
      const r = await syncNow();
      say(r && r.changed ? `ほかの端末の変更を${r.changed}件取り込みました` : '同期しました');
    } catch (e) { say('同期できませんでした: ' + e.message); }
    const at = $('#syAt'); if (at) at.innerHTML = await syncStateText();
  };
  if ($('#syStart')) $('#syStart').addEventListener('click', async e => {
    const cfg = { repo: $('#syRepo').value.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/+$/, ''), token: $('#syTok').value.trim() };
    if (!/^[\w.-]+\/[\w.-]+$/.test(cfg.repo) || !cfg.token) { say('リポジトリ名と鍵を入れてください'); return; }
    e.target.disabled = true; say('確かめています…');
    try { await testRepo(cfg); } catch (x) { say(x.message); e.target.disabled = false; return; }
    await setSyncConfig(cfg);
    await renderSettings();
    await run();
  });
  if ($('#syNow')) $('#syNow').addEventListener('click', run);
  let arm = 0;
  if ($('#syStop')) $('#syStop').addEventListener('click', async e => {
    if (!arm || Date.now() - arm > 4000) { arm = Date.now(); e.target.textContent = 'もう一度押すとやめます'; return; }
    try { await clearSyncConfig(); } catch (x) { say('やめられませんでした: ' + (x.message || x)); return; }
    toast('この端末の同期をやめました（データはそのまま残ります）'); renderSettings();
  });
}

// 今のバージョンを Service Worker に問い合わせて表示する
function showVersion() {
  const el = main.querySelector('#ver');
  if (el && inApp) { appVersion().then(v => { el.textContent = `${APP_KIND}（${v}）`; }); return; }
  const sw = 'serviceWorker' in navigator && navigator.serviceWorker.controller;
  if (!el) return;
  if (!sw) { el.textContent = '不明（ページを再読み込みしてください）'; return; }
  const on = e => {
    if (!e.data || e.data.type !== 'version') return;
    navigator.serviceWorker.removeEventListener('message', on);
    const x = main.querySelector('#ver');
    if (x) x.textContent = String(e.data.ver).replace(/^v/, '');
  };
  navigator.serviceWorker.addEventListener('message', on);
  sw.postMessage('version');
  // 返事がないのは、問い合わせに答えられない古いバージョン
  setTimeout(() => { const x = main.querySelector('#ver'); if (x && x.textContent.startsWith('確かめ')) x.textContent = '14以前（「更新を確かめる」を押してください）'; }, 2000);
}

// 新しいバージョンがあるか確かめ、あれば読み込んで再読み込みを案内する
async function checkUpdate() {
  const btn = main.querySelector('#chk'), msg = main.querySelector('#chkMsg');
  const say = t => { if (msg) msg.textContent = t; };
  if (!('serviceWorker' in navigator)) { say('このブラウザでは確かめられません'); return; }
  btn.disabled = true; say('確かめています…');
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) { say('確かめられませんでした（ページを再読み込みしてください）'); return; }
    await reg.update();
    const w = reg.installing || reg.waiting;
    if (!w) { say('最新のバージョンです'); return; }
    say('新しいバージョンを読み込んでいます…（1分ほどかかることがあります）');
    if (w.state !== 'activated') await new Promise(res => w.addEventListener('statechange', () => { if (w.state === 'activated' || w.state === 'redundant') res(); }));
    if (w.state === 'redundant') { say('読み込めませんでした。通信を確かめて、もう一度押してください'); return; }
    say('新しいバージョンの準備ができました。再読み込みします');
    setTimeout(() => location.reload(), 800);
  } catch (e) {
    say('確かめられませんでした（通信を確かめてください）');
  } finally { btn.disabled = false; }
}

// アプリ版: 新しい版があるか確かめ、あればボタンを「更新する」に変える。押すと入れて起動し直す
async function checkAppUpdateUI() {
  const btn = main.querySelector('#chk'), msg = main.querySelector('#chkMsg');
  const say = t => { if (msg) msg.textContent = t; };
  let installing = false;
  btn.disabled = true;
  try {
    if (btn.dataset.ready) {
      installing = true;
      say('新しい版をダウンロードしています…');
      await installAppUpdate(p => say(`新しい版をダウンロードしています…（${p}%）`));
      say(APP_KIND === 'Windows版' ? '新しい版を入れています。終わると自動で起動し直します' : '開いた画面で「更新」を押してください。終わったらアプリを開き直します');
      if (APP_KIND !== 'Windows版') installing = false;
      return;
    }
    say('確かめています…');
    const r = await checkAppUpdate();
    if (!r.newer) { say('最新の版です'); return; }
    btn.dataset.ready = '1'; btn.textContent = '更新する';
    say(`新しい版（${r.latest || '番号不明'}）があります。「更新する」を押すと入れます（データは残ります）`);
  } catch (e) {
    installing = false;
    say(e.message || '確かめられませんでした（通信を確かめてください）');
  } finally { if (!installing) btn.disabled = false; }
}

// アプリ版の中身の版（sw.js の VER と同じ番号）を返す
async function appVersion() {
  try { const m = (await (await fetch('sw.js')).text()).match(/const VER = 'v?([^']+)'/); return m ? m[1] : '不明'; } catch (e) { return '不明'; }
}

// 最後の自動バックアップの日時を文字にする
async function autoAtText() {
  const at = await store.kvGet('autoBackupAt', 0);
  return at ? new Date(at).toLocaleString('ja-JP') : 'まだありません';
}

// バックアップの中身を作る
async function backupData(withImages) {
  const data = { app: 'shogi-lab', version: 1, exportedAt: Date.now(), positions: await store.all('positions'), templates: await store.all('templates'), settings: await getSettings(), quotes: await loadQuotes(), tasks: await loadTasks(), taskDays: await loadDays(), images: [] };
  if (withImages) for (const im of await store.all('images')) data.images.push({ id: im.id, name: im.name, type: im.blob.type, data: await blobToB64(im.blob) });
  return data;
}

async function exportData(withImages) {
  const data = await backupData(withImages);
  const d = new Date();
  const name = `shogi-lab-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
  if (inApp) {
    try { await saveFile(name, JSON.stringify(data), false); toast(`「${FOLDER}」に書き出しました`); }
    catch (e) { toast('書き出せませんでした: ' + (e.message || e)); }
    return;
  }
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('書き出しました');
}

async function importData(file) {
  try {
    const d = JSON.parse(await file.text());
    if (d.app !== 'shogi-lab') throw new Error('このアプリのバックアップではありません');
    // 同じ局面が端末にあるときは、正誤記録が新しいほうを残す（古いバックアップで記録を巻き戻さない）
    // 記録の新しさが同じなら更新日時で比べる
    const last = x => Math.max(0, ...(x.history || []).map(h => h.at || 0));
    let added = 0, updated = 0, kept = 0;
    for (const p of d.positions || []) {
      const cur = p && p.id ? await store.get('positions', p.id) : null;
      if (cur && (last(cur) > last(p) || (last(cur) === last(p) && (cur.updatedAt || 0) > (p.updatedAt || 0)))) { kept++; continue; }
      await store.put('positions', p);
      if (cur) updated++; else added++;
    }
    // 覚えた手本だけを足す（配布の手本は端末のものを使う。古いバックアップの間違った手本も取り除く）
    const learnedTpl = (d.templates || []).filter(t => t && t.addedAt > 1);
    for (const t of learnedTpl) await store.put('templates', t);
    if (learnedTpl.some(t => t.profile === 'quest')) await resetTemplates('quest', true);
    for (const im of d.images || []) await store.put('images', { id: im.id, name: im.name, blob: b64ToBlob(im.data, im.type), addedAt: Date.now() });
    if (d.settings) await saveSettings(d.settings);
    if (Array.isArray(d.quotes)) {
      // マインドセットの言葉は id ごとに上書きし、端末にだけある言葉は残す
      const byId = new Map((await loadQuotes()).map(x => [x.id, x]));
      for (const x of d.quotes) if (x && x.id) byId.set(x.id, x);
      await saveQuotes([...byId.values()]);
    }
    // タスクと1日の記録も id ごとに、更新日時が新しいほうを残す
    const mergeNewer = (cur, inc) => {
      const m = new Map(cur.map(x => [x.id, x]));
      for (const x of inc) if (x && x.id && !((m.get(x.id) || {}).updatedAt > (x.updatedAt || 0))) m.set(x.id, x);
      return [...m.values()];
    };
    if (Array.isArray(d.tasks)) await saveTasks(mergeNewer(await loadTasks(), d.tasks));
    if (Array.isArray(d.taskDays)) await saveDays(mergeNewer(await loadDays(), d.taskDays));
    clearCache();
    toast(`新しく${added}件、上書き${updated}件を読み込みました${kept ? `（端末のほうが新しい${kept}件はそのまま）` : ''}`);
    backupSoon();
    goto('#home');
  } catch (e) { toast('読み込めませんでした: ' + e.message); }
}

const blobToB64 = b => new Promise(res => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(b); });
function b64ToBlob(s, type) { const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Blob([u], { type }); }

// ------------------------------------------------------------ 起動
async function seedLegacy() {
  if (await store.kvGet('seededLegacy', false)) return;
  try {
    const d = await (await fetch('data/legacy.json')).json();
    for (const x of d.problems || []) {
      if (await store.get('positions', x.id)) continue;
      await addPosition({
        id: x.id, sfen: x.sfen, status: 'ready', category: '詰将棋', source: 'legacy', profile: 'quest',
        reason: `王手の連続で${x.solution.length}手で詰みます（詰めチャレ復習帳から引き継ぎ）`,
        answer: { type: 'tree', len: x.solution.length, answerJa: x.answerJa, solution: x.solution, variations: x.variations, tree: x.tree },
        analysis: null, tags: ['詰めチャレ', x.difficulty].filter(Boolean),
        note: x.point || '', createdAt: x.addedAt || Date.now(),
      });
    }
  } catch (e) { console.warn(e); }
  await store.kvSet('seededLegacy', true);
}

async function boot() {
  // エンジンのスレッドに必要な「クロスオリジン分離」は Service Worker が付ける。最初の1回だけ再読み込みが要る
  // Android アプリ版（Capacitor）ではファイルがアプリの中にあり、ヘッダーもアプリが付けるので Service Worker は使わない
  if (!inApp && 'serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.register('sw.js');
      if (!self.crossOriginIsolated && !ls.get('coi-reloaded', '')) {
        await navigator.serviceWorker.ready;
        ls.set('coi-reloaded', '1');
        location.reload();
        return;
      }
      if (self.crossOriginIsolated) ls.set('coi-reloaded', '');
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w && w.addEventListener('statechange', () => {
          if (w.state === 'activated' && navigator.serviceWorker.controller) showUpdateBar();
        });
      });
    } catch (e) { console.warn(e); }
  }
  await init();
  const restored = await restoreSyncConfig();
  await seedLegacy();
  restoreModels(); // 推定選択率のモデルが消えていたら、控えから戻す（待たない）
  startAutoBackup(() => backupData(false));
  startSync(inApp ? APP_KIND : 'Web版');
  if (restored) toast('端末の保存が消えていたので、同期先を戻しました。まもなく同期します');
  startNotify();
  history.scrollRestoration = 'manual'; // 戻るときに、消えかけの画面が動かないように（どの画面も上端から出す）
  window.addEventListener('hashchange', () => route(true));
  onChange(kind => {
    if (kind === 'progress') { showProgress(); const e = document.getElementById('eng'); if (e) e.innerHTML = engineLine(); }
    if (kind === 'positions') { updateBadge(); if ((location.hash || '').startsWith('#inbox')) debounceInbox(); }
    // 同期でほかの端末の変更が入ったら、ホームと一覧を描き直し、自動バックアップにも反映する
    if (kind === 'synced') {
      updateBadge(); backupSoon();
      const h = location.hash || '#home';
      if (h === '#home' || h.startsWith('#list') || (h.startsWith('#tasks') && !h.startsWith('#tasks/read'))) { if (!typing() && !main.querySelector('.tform')) route(); }
    }
  });
  const shared = await takeShared();
  if (shared) { toast(`共有された画像を${shared}枚取り込みました`); location.hash = '#inbox'; }
  // アプリ版: 開いている最中に共有されたとき
  if (inApp) window.addEventListener('appshared', async () => {
    const n = await takeShared();
    if (n) { toast(`共有された画像を${n}枚取り込みました`); location.hash = '#inbox'; }
  });
  route(true);
}

// 書いている途中か（同期の描き直しで、打ちかけの文字を消さないように）
function typing() { const el = document.activeElement; return !!(el && main.contains(el) && el.matches('input[type=text], textarea') && el.value); }

let inboxTimer = null;
function debounceInbox() { clearTimeout(inboxTimer); inboxTimer = setTimeout(() => { if ((location.hash || '').startsWith('#inbox')) renderInbox(); }, 400); }

function showUpdateBar() {
  if (document.getElementById('upd')) return;
  const bar = document.createElement('div');
  bar.id = 'upd'; bar.className = 'toast'; bar.style.display = 'flex'; bar.style.justifyContent = 'space-between'; bar.style.alignItems = 'center';
  bar.innerHTML = '<span>新しいバージョンがあります</span><button class="b small">更新する</button>';
  bar.querySelector('button').addEventListener('click', () => location.reload());
  document.body.appendChild(bar);
}

boot();
