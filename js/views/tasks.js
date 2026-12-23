// タスク管理の画面（#tasks: 今日の流れ、#tasks/log: 振り返り）
import { esc, toast, goto, ls } from '../util.js';
import {
  KINDS, REMIND_CHOICES, FOCUS_CHOICES, loadTasks, loadDays, getDay, updateDay, addTask, updateTask, deleteTask, setProgress, reorderTasks, moveInOrder, parseTags,
  liveSubs, subRatio, addSub, updateSub, removeSub, moveSub, subToToday,
  getNotifyCfg, setNotifyCfg, dayKey, periodOf, isCurrent, leftovers, sortTasks, bedTimeAt, bedHM, activeDayKey, hm, fmtDur, dayLabel, pctAt, streak, prevDay, dayStart,
} from '../tasks.js';
import { askPermission, reschedule, testNotify } from '../notify.js';

const ADD_HINT = { today: '今日やること', daily: '毎日やること（例: 詰将棋を3問）', project: '続けていくこと（例: 四間飛車の定跡を覚える）', month: '今月やること', year: '今年やること' };

// ホームに出す1行（今日を始めたか、残り時間とタスクの数）
export async function homeTaskCard() {
  const now = Date.now(), key = await activeDayKey(now), day = await getDay(key);
  const tasks = (await loadTasks()).filter(t => isCurrent(t, key));
  const today = tasks.filter(t => t.kind === 'today' && !t.dropped), daily = tasks.filter(t => t.kind === 'daily');
  const done = today.filter(t => t.doneAt).length + daily.filter(t => day.checks && day.checks[t.id]).length;
  const all = today.length + daily.length;
  if (!day.bedAt) return `<a class="taskcard" href="#tasks"><span><strong>今日は何時まで起きていますか？</strong><br><span class="sub">時刻を決めて、今日やることを書き出す</span></span><span class="more">›</span></a>`;
  const left = day.bedAt - now;
  return `<a class="taskcard" href="#tasks"><span><span class="sub">${left > 0 ? `${bedHM(key, day.bedAt)} まで` : '今日はここまで'}</span><br><strong>${left > 0 ? `あと ${fmtDur(left)}` : '振り返りを書く'}</strong></span><span class="sub">${all ? `済み ${done}/${all}` : 'タスクなし'} ›</span></a>`;
}

export async function renderTasks(root, arg) {
  if (arg === 'log') return renderLog(root);
  return renderToday(root);
}

// ------------------------------------------------------------ 今日の画面
let tick = null;
let editing = null; // 直している途中のタスクの id（描き直しても開いたままにする）
let subEditing = null; // 直している途中のサブタスク 'プロジェクトのid:サブタスクのid'

// サブタスクの欄を閉じたプロジェクト（ふだんは開いておき、やることが見えるようにする）
const closedProjects = () => { try { return new Set(JSON.parse(ls.get('taskClosedProjects', '[]'))); } catch (e) { return new Set(); } };
function toggleProject(id) { const c = closedProjects(); if (c.has(id)) c.delete(id); else c.add(id); ls.set('taskClosedProjects', JSON.stringify([...c])); }

// プロジェクトのサブタスクの欄
function subsHTML(t, linked) {
  const subs = liveSubs(t), r = subRatio(t), firstOpen = subs.find(x => !x.doneAt);
  const row = x => {
    const k = `${t.id}:${x.id}`;
    if (subEditing === k) {
      return `<li class="sedit" data-sub="${esc(k)}"><input type="text" class="sTitle" value="${esc(x.title)}" aria-label="サブタスクの名前" autocomplete="off">
        <div class="btns"><button class="b small" data-smove="-1">↑ 上へ</button><button class="b small" data-smove="1">↓ 下へ</button><span style="flex:1"></span>
        <button class="b small pri" data-ssave="1">保存</button><button class="b small" data-scancel="1">やめる</button><button class="b small danger" data-sdel="1">消す</button></div></li>`;
    }
    const isNext = firstOpen && x.id === firstOpen.id;
    return `<li class="srow${x.doneAt ? ' done' : ''}${isNext ? ' next' : ''}" data-sub="${esc(k)}"><label class="chk"><input type="checkbox" data-subcheck="${esc(k)}"${x.doneAt ? ' checked' : ''}><span>${esc(x.title)}${isNext ? ' <span class="nextlab">次の一歩</span>' : ''}</span></label>
      ${x.doneAt ? '' : linked.has(x.id) ? '<span class="ttag on">今日</span>' : `<button class="b tiny" data-subtoday="${esc(k)}" aria-label="「${esc(x.title)}」を今日のタスクに">今日へ</button>`}
      <button class="x" data-subedit="${esc(k)}" aria-label="「${esc(x.title)}」を直す">✎</button></li>`;
  };
  return `<div class="subs">
    ${subs.length ? `<ul class="sl">${subs.map(row).join('')}</ul>` : '<p class="note">やることを小さく分けて書き出すと、次の一歩が見えます。</p>'}
    <form class="addrow" data-addsub="${esc(t.id)}"><input type="text" placeholder="やること（サブタスク）" aria-label="「${esc(t.title)}」のサブタスクを追加" autocomplete="off"><button class="b small">追加</button></form>
    ${r.total && r.pct !== (t.pct || 0) ? `<button class="b small" data-syncpct="${esc(t.id)}" data-v="${r.pct}">％をサブタスクに合わせる（${r.pct}%）</button>` : ''}
  </div>`;
}

// タスクを直す欄（名前・タグ・並べ替え）
function editRowHTML(t) {
  return `<li class="tedit" data-id="${esc(t.id)}">
    <input type="text" class="eTitle" value="${esc(t.title)}" aria-label="名前" autocomplete="off">
    <input type="text" class="eTags" value="${esc((t.tags || []).join(' '))}" placeholder="タグ（空白で区切る）" aria-label="タグ" list="taskTagList" autocomplete="off">
    <div class="btns"><button class="b small" data-move="-1" aria-label="上へ">↑ 上へ</button><button class="b small" data-move="1" aria-label="下へ">↓ 下へ</button>
      <span style="flex:1"></span><button class="b small pri" data-save="1">保存</button><button class="b small" data-cancel="1">やめる</button></div></li>`;
}
async function renderToday(root) {
  const now = Date.now(), key = await activeDayKey(now);
  const [tasks, day, cfg] = [await loadTasks(), await getDay(key), await getNotifyCfg()];
  const cur = tasks.filter(t => isCurrent(t, key));
  const left = leftovers(tasks, key);
  const of = k => sortTasks(cur.filter(t => t.kind === k && !t.dropped));
  const checks = day.checks || {};
  const count = k => { const l = of(k); return `<span class="sub">${l.filter(t => (k === 'daily' ? checks[t.id] : t.doneAt)).length}/${l.length}</span>`; };
  const tagsHTML = t => ((t.tags || []).length ? ` <span class="ttags">${t.tags.map(x => `<span class="ttag">${esc(x)}</span>`).join('')}</span>` : '');
  const editBtn = t => `<button class="x" data-edit="${esc(t.id)}" aria-label="「${esc(t.title)}」を直す">✎</button>`;
  const row = t => {
    if (editing === t.id) return editRowHTML(t);
    const on = t.kind === 'daily' ? !!checks[t.id] : !!t.doneAt;
    const from = t.link && tasks.find(x => x.id === t.link.pid);
    return `<li class="trow${on ? ' done' : ''}" data-id="${esc(t.id)}"><label class="chk"><input type="checkbox" data-check="${esc(t.id)}"${on ? ' checked' : ''}><span>${esc(t.title)}${from ? ` <span class="ttags"><span class="ttag proj">${esc(from.title)}</span></span>` : ''}${tagsHTML(t)}</span></label>${editBtn(t)}${delBtn(t)}</li>`;
  };
  const delBtn = t => `<button class="x" data-del="${esc(t.id)}" aria-label="「${esc(t.title)}」を${t.kind === 'daily' ? 'やめる' : '消す'}">×</button>`;
  const proj = t => {
    if (editing === t.id) return editRowHTML(t);
    const since = t.pct - pctAt(t, dayStart(key)), r = subRatio(t), open = !closedProjects().has(t.id);
    const linked = new Set(cur.filter(x => x.kind === 'today' && x.link && x.link.pid === t.id && !x.dropped).map(x => x.link.sid));
    return `<li class="prow" data-id="${esc(t.id)}"><div class="ph"><span>${esc(t.title)}${tagsHTML(t)}</span><strong>${t.pct || 0}%</strong>${editBtn(t)}${delBtn(t)}</div>
      <input type="range" min="0" max="100" step="5" value="${t.pct || 0}" data-pct="${esc(t.id)}" aria-label="${esc(t.title)}の進み具合">
      <div class="pfoot"><span class="sub">${since > 0 ? `今日 +${since}%` : since < 0 ? `今日 ${since}%` : '今日はまだ'}${t.pct >= 100 ? '・完了' : ''}</span>
        <button class="b tiny" data-toggleproj="${esc(t.id)}" aria-expanded="${open}">${r.total ? `やること ${r.done}/${r.total}` : 'やることを書く'} ${open ? '▾' : '▸'}</button></div>
      ${r.total ? `<div class="sbar" aria-hidden="true"><i style="width:${r.pct}%"></i></div>` : ''}
      ${open ? subsHTML(t, linked) : ''}</li>`;
  };
  const addRow = k => `<form class="addrow" data-add="${k}"><input type="text" placeholder="${esc(ADD_HINT[k])}" aria-label="${esc(KINDS[k])}のタスクを追加" autocomplete="off"><button class="b small">追加</button></form>`;
  const leftKind = { today: '今日', month: '今月', year: '今年' };
  const [, m] = key.split('-');

  root.innerHTML = `<div class="wrap">
    <header class="top"><h1>タスク</h1><a class="b small linkb" href="#tasks/log">振り返り</a></header>
    <div class="daycard" id="daycard">${dayCardHTML(day, cfg, now)}</div>
    ${left.length ? `<div class="card"><strong>前のやり残し</strong>
      <ul class="tl">${left.map(t => `<li class="trow"><span>${esc(t.title)} <span class="sub">${esc(t.kind === 'today' ? dayLabel(t.period) : t.period)}</span></span>
        <span class="btns"><button class="b small" data-carry="${esc(t.id)}">${leftKind[t.kind]}へ</button><button class="b small" data-drop="${esc(t.id)}">やめる</button></span></li>`).join('')}</ul></div>` : ''}
    <h2>今日のタスク ${count('today')}</h2>
    <ul class="tl">${of('today').map(row).join('')}</ul>${addRow('today')}
    <h2>毎日のタスク ${count('daily')}</h2>
    <ul class="tl">${of('daily').map(row).join('')}</ul>${addRow('daily')}
    <h2>プロジェクト</h2>
    <p class="note">今日・明日では終わらないもの。できた／できないではなく、進み具合を％で。</p>
    <ul class="tl">${of('project').map(proj).join('')}</ul>${addRow('project')}
    <h2>今月のタスク <span class="sub">${Number(m)}月</span> ${count('month')}</h2>
    <ul class="tl">${of('month').map(row).join('')}</ul>${addRow('month')}
    <h2>今年のタスク <span class="sub">${key.slice(0, 4)}年</span> ${count('year')}</h2>
    <ul class="tl">${of('year').map(row).join('')}</ul>${addRow('year')}
    <datalist id="taskTagList">${[...new Set(tasks.flatMap(t => t.tags || []))].map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    <h2>今日のひとこと</h2>
    <textarea id="note" class="prose" placeholder="何に没頭できたか、どこで流されたか、明日はどうするか">${esc(day.note || '')}</textarea>
    <p class="note" id="noteMsg" aria-live="polite"></p>
    <h2>通知</h2>
    ${notifyHTML(cfg)}
  </div>`;
  bindToday(root.firstElementChild, key, root);
  // 残り時間の表示を30秒ごとに更新する（描き直したときは前のものを止める）
  clearInterval(tick);
  const iv = tick = setInterval(async () => {
    if (await activeDayKey() !== key) { renderToday(root); return; }
    const el = root.querySelector('#daycard');
    if (el && !el.querySelector('select')) el.innerHTML = dayCardHTML(await getDay(key), await getNotifyCfg(), Date.now());
  }, 30000);
  return () => clearInterval(iv);
}

// 時刻を選ぶ欄（0〜47時。24時より後は翌日の時刻）。what は読み上げ用の名前（起床・就寝）
function bedPicker(id, val, what = '就寝') {
  const [h, m] = String(val).split(':').map(Number);
  const hours = Array.from({ length: 48 }, (_, i) => `<option value="${i}"${i === h ? ' selected' : ''}>${i < 24 ? `${i}時` : `${i}時（翌${i - 24}時）`}</option>`).join('');
  const mins = Array.from({ length: 12 }, (_, i) => i * 5).map(x => `<option value="${x}"${x === m ? ' selected' : ''}>${String(x).padStart(2, '0')}分</option>`).join('');
  return `<span class="bedpick"><select id="${id}H" aria-label="${what}の時">${hours}</select><select id="${id}M" aria-label="${what}の分">${mins}</select></span>`;
}

// 起床の時刻の初期値（いまの時刻を5分単位に切り捨て、その日の0時から数えた 'HH:MM'）
const nowHM = (key, now = Date.now()) => bedHM(key, Math.floor(now / 300000) * 300000);

// 起床と就寝の時刻を確かめて返す（おかしければ知らせて null）
function checkTimes(key, wake, bed) {
  const wakeAt = bedTimeAt(key, wake), bedAt = bedTimeAt(key, bed), now = Date.now();
  if (wakeAt > now + 5 * 60000) { toast('起床の時刻が、いまより後になっています'); return null; }
  if (bedAt <= now) { toast('就寝の時刻はもう過ぎています（24時より後は25時・26時…で選べます）'); return null; }
  if (bedAt <= wakeAt) { toast('就寝の時刻を、起床より後にしてください'); return null; }
  return { wakeAt, bedAt };
}

// 選んだ時刻を 'HH:MM' に
function pickedBed(id) {
  const h = document.getElementById(id + 'H'), m = document.getElementById(id + 'M');
  return `${h ? h.value : 23}:${String(m ? m.value : 30).padStart(2, '0')}`;
}

// 選びかけの時刻（決める前にタスクを書いて画面が描き直されても、選んだ時刻を残す）{key, wake, bed, editing}
function getDraft(key) { try { const d = JSON.parse(ls.get('taskTimeDraft', 'null')); return d && d.key === key ? d : null; } catch (e) { return null; } }
function setDraft(d) { ls.set('taskTimeDraft', d ? JSON.stringify(d) : 'null'); }

// 時刻を直す欄（始めたあと）
function editTimesHTML(key, d, draft) {
  return `<div class="timerow"><span>起床</span>${bedPicker('wake2', draft ? draft.wake : d.wakeAt ? bedHM(key, d.wakeAt) : nowHM(key), '起床')}</div>
    <div class="timerow"><span>就寝</span>${bedPicker('bed2', draft ? draft.bed : d.bedAt ? bedHM(key, d.bedAt) : '23:30')}</div>
    <div class="btns"><button class="b pri" id="setBed">決める</button><button class="b" id="cancelBed">やめる</button></div>`;
}

// 上の帯（起きている時間の設定と、残り時間）
function dayCardHTML(day, cfg, now) {
  const draft = getDraft(day.id);
  if (day.bedAt && draft && draft.editing) return editTimesHTML(day.id, day, draft);
  if (!day.bedAt) {
    return `<p class="hello">おはようございます。<br>今日は何時まで起きていますか？</p>
      <div class="timerow"><span>起床</span>${bedPicker('wake', draft ? draft.wake : nowHM(day.id, now), '起床')}</div>
      <div class="timerow"><span>就寝</span>${bedPicker('bed', draft ? draft.bed : cfg.bed || '23:30')}</div>
      <div class="btns"><button class="b pri" id="start">今日を始める</button></div>
      <p class="note">24時より後は「25時（翌1時）」のように選べます。決めたら、今日やることを下に書き出しましょう。</p>`;
  }
  const left = day.bedAt - now, total = Math.max(1, day.bedAt - (day.wakeAt || now));
  const used = Math.min(100, Math.max(0, Math.round((1 - left / total) * 100)));
  const bed = bedHM(day.id, day.bedAt);
  return `<div class="remain"><span class="sub">${left > 0 ? '就寝まで' : `${bed} を過ぎました`}</span><strong>${left > 0 ? fmtDur(left) : '今日はここまで'}</strong></div>
    <div class="prog" aria-hidden="true"><i style="width:${used}%"></i></div>
    <p class="sub">${day.wakeAt ? `起床 ${bedHM(day.id, day.wakeAt)}・` : ''}${bed} まで <button class="b small" id="chgBed">時刻を変える</button></p>`;
}

// 通知の設定の欄
function notifyHTML(cfg) {
  return `<label class="chk"><input type="checkbox" id="nOn"${cfg.on ? ' checked' : ''}>通知を使う</label>
    <div class="${cfg.on ? '' : 'hidden'}" id="nBox">
      <h3>残り時間の知らせ（就寝の何分前）</h3>
      <div class="chips" id="nRem">${REMIND_CHOICES.map(v => `<button class="chip${cfg.remind.includes(v) ? ' on' : ''}" data-v="${v}" aria-pressed="${cfg.remind.includes(v)}">${fmtDur(v * 60000)}前</button>`).join('')}</div>
      <h3>集中の区切り</h3>
      <div class="chips" id="nFoc">${FOCUS_CHOICES.map(v => `<button class="chip${cfg.focus === v ? ' on' : ''}" data-v="${v}" aria-pressed="${cfg.focus === v}">${v ? `${v}分ごと` : 'なし'}</button>`).join('')}</div>
      <p class="note">起床の時刻から区切りごとに、没頭に戻るための一言と、次にやるひとつを知らせます。</p>
      <div class="btns"><button class="b small" id="nTest">試しに通知する</button></div>
      <p class="note" id="nMsg" aria-live="polite">${globalThis.desktopApp ? 'Windows 版は、アプリを開いている間（最小化してもよい）だけ通知します。' : globalThis.Capacitor ? '' : 'このページを開いている間だけ通知します。'}</p>
    </div>`;
}

// 画面の操作（描き直すたびに新しい枠に付けるので、二重には付かない）
function bindToday(root, key, main) {
  const $ = s => root.querySelector(s);
  const again = () => renderToday(main);
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'start') {
      const bed = pickedBed('bed'), t = checkTimes(key, pickedBed('wake'), bed);
      if (!t) return;
      const cfg = await getNotifyCfg();
      await setNotifyCfg({ ...cfg, bed });
      await updateDay(key, t);
      setDraft(null);
      again(); return;
    }
    if (b.id === 'chgBed') {
      const d = await getDay(key);
      $('#daycard').innerHTML = editTimesHTML(key, d, null);
      setDraft({ key, wake: pickedBed('wake2'), bed: pickedBed('bed2'), editing: true });
      return;
    }
    if (b.id === 'setBed') {
      const t = checkTimes(key, pickedBed('wake2'), pickedBed('bed2'));
      if (!t) return;
      await updateDay(key, t); setDraft(null); again(); return;
    }
    if (b.id === 'cancelBed') { setDraft(null); again(); return; }
    if (b.dataset.edit) { editing = b.dataset.edit; again(); return; }
    // サブタスク
    if (b.dataset.toggleproj) { toggleProject(b.dataset.toggleproj); again(); return; }
    if (b.dataset.subedit) { subEditing = b.dataset.subedit; again(); const i = main.querySelector('li.sedit .sTitle'); if (i) i.focus(); return; }
    if (b.dataset.subtoday) { const [pid, sid] = b.dataset.subtoday.split(':'); const n = await subToToday(pid, sid, key); if (n) toast(`今日のタスクに「${n.title}」を入れました`); again(); return; }
    if (b.dataset.syncpct) { await setProgress(b.dataset.syncpct, Number(b.dataset.v)); again(); return; }
    const se = b.closest('li.sedit');
    if (se) {
      const [pid, sid] = se.dataset.sub.split(':');
      if (b.dataset.scancel) { subEditing = null; again(); return; }
      if (b.dataset.sdel) {
        if (b.dataset.arm !== '1') { b.dataset.arm = '1'; b.textContent = '本当に消す？'; setTimeout(() => { if (b.isConnected) { b.dataset.arm = ''; b.textContent = '消す'; } }, 3000); return; }
        await removeSub(pid, sid); subEditing = null; again(); return;
      }
      const title = se.querySelector('.sTitle').value.trim();
      if (b.dataset.ssave) { if (!title) { toast('名前を入れてください'); return; } await updateSub(pid, sid, { title }); subEditing = null; again(); return; }
      if (b.dataset.smove) { if (title) await updateSub(pid, sid, { title }); await moveSub(pid, sid, Number(b.dataset.smove)); again(); return; }
    }
    const ed = b.closest('li.tedit');
    if (ed) {
      const id = ed.dataset.id;
      if (b.dataset.cancel) { editing = null; again(); return; }
      if (b.dataset.save) {
        const title = ed.querySelector('.eTitle').value.trim();
        if (!title) { toast('名前を入れてください'); return; }
        await updateTask(id, { title, tags: parseTags(ed.querySelector('.eTags').value) });
        editing = null; again(); return;
      }
      if (b.dataset.move) {
        // 名前・タグの書きかけは先に保存してから動かす
        const title = ed.querySelector('.eTitle').value.trim();
        if (title) await updateTask(id, { title, tags: parseTags(ed.querySelector('.eTags').value) });
        const ids = [...ed.closest('ul').children].map(li => li.dataset.id).filter(Boolean);
        await reorderTasks(moveInOrder(ids, id, Number(b.dataset.move)));
        again(); return;
      }
    }
    if (b.dataset.del) {
      // 1回目は確かめ、もう一度押したら消す（毎日のタスクは「やめる」: 記録は残す）
      if (b.dataset.arm !== '1') { b.dataset.arm = '1'; b.textContent = '本当に？'; b.classList.add('arm'); setTimeout(() => { if (b.isConnected) { b.dataset.arm = ''; b.textContent = '×'; b.classList.remove('arm'); } }, 3000); return; }
      const t = (await loadTasks()).find(x => x.id === b.dataset.del);
      // 毎日のタスクと、記録のあるプロジェクトは「やめた」にして振り返りに残す。ほかは消す
      const keep = t && (t.kind === 'daily' || (t.kind === 'project' && (t.log || []).length));
      if (keep) await updateTask(t.id, { endedAt: Date.now() }); else await deleteTask(b.dataset.del);
      again(); return;
    }
    if (b.dataset.carry) { const t = (await loadTasks()).find(x => x.id === b.dataset.carry); if (t) await updateTask(t.id, { period: periodOf(t.kind, key) }); again(); return; }
    if (b.dataset.drop) { await updateTask(b.dataset.drop, { dropped: true }); again(); return; }
    if (b.closest('#nRem')) {
      const cfg = await getNotifyCfg(), v = Number(b.dataset.v);
      cfg.remind = cfg.remind.includes(v) ? cfg.remind.filter(x => x !== v) : [...cfg.remind, v];
      await setNotifyCfg(cfg);
      b.classList.toggle('on'); b.setAttribute('aria-pressed', b.classList.contains('on'));
      return;
    }
    if (b.closest('#nFoc')) {
      const cfg = await getNotifyCfg();
      cfg.focus = Number(b.dataset.v); await setNotifyCfg(cfg);
      root.querySelectorAll('#nFoc .chip').forEach(c => { const on = c === b; c.classList.toggle('on', on); c.setAttribute('aria-pressed', on); });
      return;
    }
    if (b.id === 'nTest') {
      const okp = await askPermission();
      $('#nMsg').textContent = okp && await testNotify() ? '3秒後に通知します' : '通知が許可されていません（端末の設定で、このアプリの通知を許可してください）';
    }
  });
  root.addEventListener('change', async e => {
    const el = e.target;
    // 選びかけの時刻を残す
    if (el.closest('#daycard') && el.tagName === 'SELECT') {
      const edit = !!$('#wake2H');
      setDraft({ key, wake: pickedBed(edit ? 'wake2' : 'wake'), bed: pickedBed(edit ? 'bed2' : 'bed'), editing: edit });
      return;
    }
    if (el.dataset.subcheck) {
      // サブタスクを済ませたら、そこから送った今日のタスクも同じにする
      const [pid, sid] = el.dataset.subcheck.split(':'), at = el.checked ? Date.now() : 0;
      await updateSub(pid, sid, { doneAt: at });
      for (const x of (await loadTasks()).filter(x => x.kind === 'today' && x.link && x.link.sid === sid && x.period === key)) await updateTask(x.id, { doneAt: at });
      again(); return;
    }
    if (el.dataset.check) {
      const t = (await loadTasks()).find(x => x.id === el.dataset.check);
      if (!t) return;
      if (t.kind === 'daily') {
        const d = await getDay(key), checks = { ...(d.checks || {}) };
        if (el.checked) checks[t.id] = Date.now(); else delete checks[t.id];
        await updateDay(key, { checks });
      } else {
        await updateTask(t.id, { doneAt: el.checked ? Date.now() : 0 });
        // サブタスクから送った今日のタスクなら、プロジェクトのサブタスクも済みにする
        if (t.link) { await updateSub(t.link.pid, t.link.sid, { doneAt: el.checked ? Date.now() : 0 }); again(); return; }
      }
      el.closest('li').classList.toggle('done', el.checked);
      updateCounts(root);
      return;
    }
    if (el.dataset.pct) { await setProgress(el.dataset.pct, Number(el.value)); again(); return; }
    if (el.id === 'nOn') {
      const cfg = await getNotifyCfg();
      cfg.on = el.checked;
      if (cfg.on && !(await askPermission())) { cfg.on = false; el.checked = false; toast('通知が許可されていません（端末の設定で許可してください）'); }
      await setNotifyCfg(cfg);
      $('#nBox').classList.toggle('hidden', !cfg.on);
      const plan = await reschedule();
      if (cfg.on) toast(plan.length ? `今日の通知を${plan.length}件予定しました` : '今日を始めると、通知を予定します');
    }
  });
  // 直す欄で Enter を押したら保存する
  root.addEventListener('keydown', e => {
    const box = e.target.closest('li.tedit, li.sedit');
    if (e.key !== 'Enter' || e.isComposing || !box) return;
    e.preventDefault();
    box.querySelector('[data-save], [data-ssave]').click();
  });
  // スライダーを動かしている間は％の表示だけ変える
  root.addEventListener('input', e => {
    const el = e.target;
    if (el.dataset.pct) { const s = el.closest('li').querySelector('.ph strong'); if (s) s.textContent = el.value + '%'; }
  });
  root.addEventListener('submit', async e => {
    e.preventDefault();
    const fs = e.target.closest('form[data-addsub]');
    if (fs) {
      const title = fs.querySelector('input').value.trim();
      if (!title) return;
      await addSub(fs.dataset.addsub, title);
      await again();
      const n = main.querySelector(`form[data-addsub="${fs.dataset.addsub}"] input`); if (n) n.focus();
      return;
    }
    const f = e.target.closest('form[data-add]');
    if (!f) return;
    const inp = f.querySelector('input'), title = inp.value.trim();
    if (!title) return;
    await addTask(f.dataset.add, title, key);
    await again();
    const n = main.querySelector(`form[data-add="${f.dataset.add}"] input`); if (n) n.focus();
  });
  // ひとことは打つのをやめて少ししたら保存する
  let nt = null;
  $('#note').addEventListener('input', () => {
    clearTimeout(nt);
    nt = setTimeout(async () => { await updateDay(key, { note: $('#note').value }); const m = $('#noteMsg'); if (m) m.textContent = '保存しました'; }, 800);
  });
}

// 見出しの「済み/全部」だけを書き直す
function updateCounts(root) {
  root.querySelectorAll('ul.tl').forEach(ul => {
    const h = ul.previousElementSibling && ul.previousElementSibling.tagName === 'H2' ? ul.previousElementSibling : null;
    const s = h && h.querySelector('span.sub:last-child');
    if (!s || !/^\d+\/\d+$/.test(s.textContent)) return;
    const boxes = ul.querySelectorAll('input[type=checkbox]');
    s.textContent = `${[...boxes].filter(x => x.checked).length}/${boxes.length}`;
  });
}

// ------------------------------------------------------------ 振り返り
async function renderLog(root) {
  const now = Date.now(), today = await activeDayKey(now);
  const tasks = await loadTasks(), days = (await loadDays()).sort((a, b) => (a.id < b.id ? 1 : -1));
  const daily = tasks.filter(t => t.kind === 'daily' && !t.endedAt);
  const projects = tasks.filter(t => t.kind === 'project' && !t.endedAt);
  // 直近14日（古い順）
  const keys = []; for (let k = today, i = 0; i < 14; i++, k = prevDay(k)) keys.unshift(k);
  const byId = new Map(days.map(d => [d.id, d]));
  const weekAgo = dayStart(today) - 6 * 86400000;
  // 日ごとの記録（記録がある日か、何か終えた日）
  const doneOn = k => tasks.filter(t => t.doneAt && dayKey(t.doneAt) === k && t.kind !== 'project');
  // その日に済ませたサブタスク（今日のタスクとして済ませたものは「できたこと」に出るので除く）
  const subsOn = k => tasks.filter(t => t.kind === 'project').flatMap(t => liveSubs(t).filter(x => x.doneAt && dayKey(x.doneAt) === k && !tasks.some(y => y.link && y.link.sid === x.id && y.doneAt)).map(x => [t, x]));
  const logKeys = [...new Set([...days.map(d => d.id), ...tasks.filter(t => t.doneAt).map(t => dayKey(t.doneAt))])].sort().reverse().slice(0, 60);

  root.innerHTML = `<div class="wrap">
    <header class="top"><h1>振り返り</h1><a class="b small linkb" href="#tasks">今日へ</a></header>
    <h2>毎日のタスク <span class="sub">直近14日</span></h2>
    ${daily.length ? `<ul class="tl">${daily.map(t => `<li class="hrow"><span>${esc(t.title)} <span class="sub">${streak(t, days, today) ? `${streak(t, days, today)}日つづけて` : ''}</span></span>
      <span class="dots" aria-label="直近14日で${keys.filter(k => byId.get(k) && byId.get(k).checks && byId.get(k).checks[t.id]).length}日">${keys.map(k => `<i class="${byId.get(k) && byId.get(k).checks && byId.get(k).checks[t.id] ? 'on' : ''}${k === today ? ' now' : ''}"></i>`).join('')}</span></li>`).join('')}</ul>`
      : '<p class="sub">毎日のタスクはまだありません。</p>'}
    <h2>プロジェクト</h2>
    ${projects.length ? `<ul class="tl">${projects.map(t => { const d = (t.pct || 0) - pctAt(t, weekAgo); return `<li class="hrow"><span>${esc(t.title)}<br><span class="sub">この7日で ${d >= 0 ? '+' : ''}${d}%・記録${(t.log || []).length}回${subRatio(t).total ? `・やること ${subRatio(t).done}/${subRatio(t).total}` : ''}</span></span><span class="pbar"><i style="width:${t.pct || 0}%"></i><b>${t.pct || 0}%</b></span></li>`; }).join('')}</ul>`
      : '<p class="sub">プロジェクトはまだありません。</p>'}
    <h2>日ごとの記録</h2>
    ${logKeys.length ? logKeys.map(k => {
      const d = byId.get(k) || {}, done = doneOn(k);
      const todays = tasks.filter(t => t.kind === 'today' && t.period === k && !t.dropped);
      const dn = Object.keys(d.checks || {}).length;
      const moved = tasks.filter(t => t.kind === 'project').map(t => [t, pctAt(t, dayStart(k) + 86400000 - 1) - pctAt(t, dayStart(k) - 1)]).filter(x => x[1]);
      return `<details class="dayrow"${k === today ? ' open' : ''}><summary><strong>${dayLabel(k)}</strong>
        <span class="sub">${d.bedAt ? `${d.wakeAt ? bedHM(k, d.wakeAt) : ''}〜${bedHM(k, d.bedAt)}・` : ''}今日 ${todays.filter(t => t.doneAt).length}/${todays.length}・毎日 ${dn}</span></summary>
        ${done.length ? `<p>できたこと: ${done.map(t => esc(t.title)).join('、')}</p>` : ''}
        ${dn ? `<p>毎日: ${Object.keys(d.checks).map(id => esc((tasks.find(t => t.id === id) || { title: '（消したタスク）' }).title)).join('、')}</p>` : ''}
        ${subsOn(k).length ? `<p>やること: ${subsOn(k).map(([t, x]) => `${esc(x.title)}（${esc(t.title)}）`).join('、')}</p>` : ''}
        ${moved.length ? `<p>プロジェクト: ${moved.map(([t, v]) => `${esc(t.title)} ${v > 0 ? '+' : ''}${v}%`).join('、')}</p>` : ''}
        ${d.note ? `<p class="dnote">${esc(d.note)}</p>` : ''}
      </details>`;
    }).join('') : '<p class="sub">まだ記録がありません。「タスク」で今日を始めると、ここに残ります。</p>'}
    ${tasks.some(t => t.endedAt) ? `<h2>やめた・終えたもの</h2><ul class="tl">${tasks.filter(t => t.endedAt).sort((a, b) => b.endedAt - a.endedAt).map(t => `<li class="trow"><span>${esc(t.title)} <span class="sub">${KINDS[t.kind]}${t.kind === 'project' ? ` ${t.pct || 0}%` : ''}・${dayLabel(dayKey(t.endedAt))}</span></span><button class="b small" data-revive="${esc(t.id)}">戻す</button></li>`).join('')}</ul>` : ''}
  </div>`;
  root.querySelectorAll('[data-revive]').forEach(b => b.addEventListener('click', async () => { await updateTask(b.dataset.revive, { endedAt: 0 }); toast('戻しました'); goto('#tasks/log'); }));
}
