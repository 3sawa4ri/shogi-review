// タスク管理の画面（#tasks: 今日の流れ、#tasks/log: 振り返り、#tasks/focus: 集中、#tasks/week: 週の見直し）
import { esc, toast, goto, ls } from '../util.js';
import {
  KINDS, REMIND_CHOICES, FOCUS_CHOICES, EST_CHOICES, CARRY_LIMIT, loadTasks, loadDays, getDay, updateDay, addTask, updateTask, deleteTask, restoreTask, setProgress, reorderTasks, moveInOrder, parseTags,
  liveSubs, subRatio, nextSub, addSub, updateSub, removeSub, moveSub, reorderSubs, subToToday, carryTo, splitTask, completeRef, nextUp, planLoad, upcoming, dueSoon, restsOn, dailyRate, isStale, lastMoved, weekDue, openQuestion, getFocus,
  getNotifyCfg, setNotifyCfg, isCurrent, leftovers, sortTasks, bedTimeAt, bedHM, activeDayKey, currentDayKey, fmtDur, dayLabel, pctByDay, prevDay, addDays, daysBetween,
} from '../tasks.js';
import { askPermission, reschedule, testNotify } from '../notify.js';
import { bindDragSort } from '../ui/dragsort.js';
import { renderFocus, pickFocus } from './task-focus.js';
import { renderWeek } from './task-week.js';

// 追加の入れ先（date は、やる日を決めて置いておくもの）
const DESTS = { today: '今日', date: '日を決めて', daily: '毎日', project: 'プロジェクト', month: '今月', year: '今年' };
const ADD_HINT = { today: '例: 30分 棋譜並べ', date: '例: 道場に行く', daily: '例: 詰将棋を3問', project: '例: 四間飛車の定跡を覚える', month: '今月やること', year: '今年やること' };
const estLabel = v => (v ? fmtDur(v * 60000) : 'なし');

// ホームに出す欄（残り時間とタスクの数、次のひとつ）
export async function homeTaskCard() {
  const now = Date.now(), key = await activeDayKey(now), day = await getDay(key), all = await loadTasks();
  const tasks = all.filter(t => isCurrent(t, key));
  const today = tasks.filter(t => t.kind === 'today' && !t.dropped), daily = tasks.filter(t => t.kind === 'daily' && !restsOn(t, day));
  const done = today.filter(t => t.doneAt).length + daily.filter(t => day.checks && day.checks[t.id]).length;
  const n = today.length + daily.length, left = day.bedAt - now, next = nextUp(all, day), f = await getFocus();
  const head = !day.bedAt
    ? `<a class="tchead" href="#tasks"><span><strong>今日は何時まで起きていますか？</strong><br><span class="sub">時刻を決めて、今日やることを書き出す</span></span><span class="more">›</span></a>`
    : `<a class="tchead" href="#tasks"><span><span class="sub">${left > 0 ? `${bedHM(key, day.bedAt)} まで` : '今日はここまで'}</span><br><strong>${left > 0 ? `あと ${fmtDur(left)}` : '振り返りを書く'}</strong></span><span class="sub">${n ? `済み ${done}/${n}` : 'タスクなし'} ›</span></a>`;
  const line = f ? `<a class="tcnext" href="#tasks/focus">▶ 集中中: ${esc(f.title)}</a>`
    : next ? `<div class="tcnext"><label class="chk"><input type="checkbox" data-homecheck="${esc(next.ref)}"><span><span class="sub">次のひとつ${next.from ? `・${esc(next.from)}` : ''}</span><br>${esc(next.title)}${next.est ? ` <span class="sub">${estLabel(next.est)}</span>` : ''}</span></label><button class="x" data-homefocus="${esc(next.ref)}" aria-label="「${esc(next.title)}」に集中する">▶</button></div>` : '';
  return `<div class="taskcard" id="homeTask">${head}${line}</div>`;
}

// ホームの欄の操作（チェックしたら次のひとつに入れ替える）
export function bindHomeTask(root) {
  const el = root.querySelector('#homeTask');
  if (!el) return;
  const redraw = async () => { const cur = root.querySelector('#homeTask'); if (cur) { cur.outerHTML = await homeTaskCard(); bindHomeTask(root); } };
  const c = el.querySelector('[data-homecheck]'), b = el.querySelector('[data-homefocus]');
  if (c) c.addEventListener('change', async () => {
    const ref = c.dataset.homecheck, key = await activeDayKey();
    await completeRef(ref, key);
    toast('済みにしました', { label: '元に戻す', fn: async () => { await completeRef(ref, key, false); redraw(); } });
    redraw();
  });
  if (b) b.addEventListener('click', () => pickFocus(b.dataset.homefocus));
}

export async function renderTasks(root, arg) {
  if (arg === 'log') return renderLog(root);
  if (arg === 'focus') return renderFocus(root);
  if (arg === 'week') return renderWeek(root);
  return renderToday(root);
}

// ------------------------------------------------------------ 今日の画面
let tick = null;
let editing = null; // 直している途中のタスクの id（描き直しても開いたままにする）
let subEditing = null; // 直している途中のサブタスク 'プロジェクトのid:サブタスクのid'

let splitting = null; // 小さく割っている途中の、やり残しのタスクの id
let addDest = 'today'; // 追加の入れ先
let addDate = ''; // 「日を決めて」で選んだ日

// 折りたたみの開け閉め（端末に覚えておく。はじめは閉じている）
const folds = () => { try { return JSON.parse(ls.get('taskFolds', '{}')) || {}; } catch (e) { return {}; } };
const foldHTML = (id, title, body) => `<details class="fold" data-fold="${id}"${folds()[id] ? ' open' : ''}><summary>${title}</summary>${body}</details>`;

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
    return `<li class="srow${x.doneAt ? ' done' : ''}${isNext ? ' next' : ''}" data-sub="${esc(k)}" data-sort="${esc(x.id)}"><label class="chk"><input type="checkbox" data-subcheck="${esc(k)}"${x.doneAt ? ' checked' : ''}><span>${esc(x.title)}${x.est ? ` <span class="sub">${estLabel(x.est)}</span>` : ''}</span></label>
      ${x.doneAt ? '' : linked.has(x.id) ? '<span class="ttag on">今日</span>' : `<button class="b tiny" data-subtoday="${esc(k)}" aria-label="「${esc(x.title)}」を今日のタスクに">今日へ</button>`}
      <button class="x" data-subedit="${esc(k)}" aria-label="「${esc(x.title)}」を直す">✎</button></li>`;
  };
  return `<div class="subs">
    ${subs.length ? `<ul class="sl" data-pid="${esc(t.id)}">${subs.map(row).join('')}</ul>` : '<p class="note">やることを小さく分けて書き出すと、次の一歩が見えます。</p>'}
    <form class="addrow" data-addsub="${esc(t.id)}"><input type="text" placeholder="やること（サブタスク）" aria-label="「${esc(t.title)}」のサブタスクを追加" autocomplete="off"><button class="b small">追加</button></form>
    ${r.total && r.pct !== (t.pct || 0) ? `<button class="b small" data-syncpct="${esc(t.id)}" data-v="${r.pct}">％をサブタスクに合わせる（${r.pct}%）</button>` : ''}
  </div>`;
}

// タスクを直す欄（key は今日）
function editRowHTML(t, key) {
  const opt = v => `<option value="${v}"${v === (t.est || 0) ? ' selected' : ''}>${estLabel(v)}</option>`;
  const ests = [...new Set([...EST_CHOICES, t.est || 0])].sort((a, b) => a - b);
  return `<li class="tedit" data-id="${esc(t.id)}">
    <input type="text" class="eTitle" value="${esc(t.title)}" aria-label="名前" autocomplete="off">
    <input type="text" class="eTags" value="${esc((t.tags || []).join(' '))}" placeholder="タグ（空白で区切る）" aria-label="タグ" list="taskTagList" autocomplete="off">
    ${t.kind === 'project' ? '' : `<input type="text" class="eCue" value="${esc(t.cue || '')}" placeholder="きっかけ（例: 上着を掛けたら）" aria-label="きっかけ。いつ・どこで" autocomplete="off">
    <label class="ef"><span>見積もり</span><select class="eEst">${ests.map(opt).join('')}</select></label>`}
    ${t.kind === 'today' ? `<label class="ef"><span>やる日</span><input type="date" class="eDate" value="${esc(t.period)}" min="${key}"></label>` : ''}
    ${t.kind === 'daily' ? `<label class="chk"><input type="checkbox" class="eSkip"${t.skipWork ? ' checked' : ''}>勤務の日は休み</label>`
      : `<label class="ef"><span>締切</span><input type="date" class="eDue" value="${esc(t.due || '')}"></label>`}
    ${t.kind === 'project' ? `<label class="chk"><input type="checkbox" class="ePause"${t.paused ? ' checked' : ''}>休ませる</label>` : ''}
    <div class="btns"><button class="b small" data-move="-1" aria-label="上へ">↑</button><button class="b small" data-move="1" aria-label="下へ">↓</button>
      <button class="b small danger" data-del="${esc(t.id)}">${t.kind === 'daily' || t.kind === 'project' ? 'やめる' : '消す'}</button>
      <span style="flex:1"></span><button class="b small" data-cancel="1">閉じる</button><button class="b small pri" data-save="1">保存</button></div></li>`;
}

// 直す欄に書かれた内容（名前が空なら null）
function readEdit(ed, t, key) {
  const q = c => ed.querySelector(c), title = q('.eTitle').value.trim();
  if (!title) return null;
  const f = { title, tags: parseTags(q('.eTags').value) };
  if (q('.eCue')) f.cue = q('.eCue').value.trim();
  if (q('.eEst')) f.est = Number(q('.eEst').value);
  if (q('.eDue')) f.due = q('.eDue').value;
  if (q('.eSkip')) f.skipWork = q('.eSkip').checked;
  if (q('.ePause')) f.paused = q('.ePause').checked;
  const d = q('.eDate') && q('.eDate').value;
  if (d && d !== t.period) f.period = d < key ? key : d;
  return f;
}

// 締切を「締切 12月28日（月）・あと4日」に
function dueHTML(t, key) {
  if (!t.due) return '';
  const n = daysBetween(key, t.due);
  return `<span class="due${n <= 1 ? ' near' : ''}">締切 ${dayLabel(t.due)}・${n > 0 ? `あと${n}日` : n === 0 ? '今日' : `${-n}日過ぎ`}</span>`;
}

// 朝いちばんに、ゆうべ書いた問いだけを出す画面
function renderQuestion(root, d) {
  root.innerHTML = `<div class="wrap focusview"><p class="sub">ほかのことを見る前に、この問いへ</p><p class="fname">${esc(d.question)}</p>
    <textarea class="prose" id="qAns" placeholder="いま浮かぶことを、そのまま" aria-label="問いへの答え"></textarea>
    <div class="btns"><button class="b pri" id="qGo">今日へ進む</button></div></div>`;
  root.querySelector('#qGo').addEventListener('click', async () => {
    await updateDay(d.id, { answer: root.querySelector('#qAns').value.trim(), answeredAt: Date.now() });
    renderToday(root);
  });
}

async function renderToday(root) {
  const now = Date.now(), key = await activeDayKey(now);
  const [tasks, days, day, cfg, focus] = [await loadTasks(), await loadDays(), await getDay(key), await getNotifyCfg(), await getFocus()];
  const q = !day.bedAt && openQuestion(days, key);
  if (q) { clearInterval(tick); renderQuestion(root, q); return; }
  const cur = tasks.filter(t => isCurrent(t, key));
  const left = leftovers(tasks, key), later = upcoming(tasks, key), soon = dueSoon(tasks, key);
  const of = k => sortTasks(cur.filter(t => t.kind === k && !t.dropped));
  const checks = day.checks || {};
  const isOn = t => (t.kind === 'daily' ? !!checks[t.id] : !!t.doneAt);
  const count = k => { const l = of(k).filter(t => !restsOn(t, day) || isOn(t)); return `<span class="sub cnt" data-cnt="${k}">${l.filter(isOn).length}/${l.length}</span>`; };
  const tagsHTML = t => ((t.tags || []).length ? ` <span class="ttags">${t.tags.map(x => `<span class="ttag">${esc(x)}</span>`).join('')}</span>` : '');
  const editBtn = t => `<button class="x" data-edit="${esc(t.id)}" aria-label="「${esc(t.title)}」を直す">✎</button>`;
  const goBtn = (ref, title) => `<button class="x go" data-focus="${esc(ref)}" aria-label="「${esc(title)}」に集中する">▶</button>`;
  // 名前の下の小さな1行（きっかけ・見積もり・締切）
  const meta = t => {
    const l = [t.cue ? esc(t.cue) : '', t.est ? estLabel(t.est) : '', dueHTML(t, key)].filter(Boolean);
    return l.length ? `<br><span class="tmeta">${l.join('・')}</span>` : '';
  };
  const row = t => {
    if (editing === t.id) return editRowHTML(t, key);
    const on = isOn(t), rest = !on && restsOn(t, day);
    const from = t.link && tasks.find(x => x.id === t.link.pid);
    return `<li class="trow${on ? ' done' : ''}${rest ? ' rest' : ''}" data-id="${esc(t.id)}" data-sort="${esc(t.id)}"><label class="chk"><input type="checkbox" data-check="${esc(t.id)}"${on ? ' checked' : ''}><span><span class="tt">${esc(t.title)}</span>${rest ? ' <span class="ttag">今日は休み</span>' : ''}${from ? ` <span class="ttags"><span class="ttag proj">${esc(from.title)}</span></span>` : ''}${tagsHTML(t)}${meta(t)}</span></label>${on || rest || t.kind === 'month' || t.kind === 'year' ? '' : goBtn(`t:${t.id}`, t.title)}${editBtn(t)}</li>`;
  };
  const proj = t => {
    if (editing === t.id) return editRowHTML(t, key);
    const since = (t.pct || 0) - pctByDay(t, prevDay(key), days), r = subRatio(t), open = !closedProjects().has(t.id), ns = nextSub(t);
    const linked = new Set(cur.filter(x => x.kind === 'today' && x.link && x.link.pid === t.id && !x.dropped).map(x => x.link.sid));
    return `<li class="prow" data-id="${esc(t.id)}" data-sort="${esc(t.id)}"><div class="ph"><span><span class="tt">${esc(t.title)}</span>${tagsHTML(t)}${meta(t)}</span><strong>${t.pct || 0}%</strong>${editBtn(t)}</div>
      ${ns && !(t.pct >= 100) ? `<div class="nextstep"><span><span class="sub">次の一歩</span><br>${esc(ns.title)}${ns.est ? ` <span class="sub">${estLabel(ns.est)}</span>` : ''}</span>
        ${linked.has(ns.id) ? '<span class="ttag on">今日</span>' : `<button class="b tiny" data-subtoday="${esc(t.id)}:${esc(ns.id)}">今日へ</button>`}${goBtn(`s:${t.id}:${ns.id}`, ns.title)}</div>` : ''}
      <input type="range" min="0" max="100" step="5" value="${t.pct || 0}" data-pct="${esc(t.id)}" aria-label="${esc(t.title)}の進み具合">
      <div class="pfoot"><span class="sub">${since > 0 ? `今日 +${since}%` : since < 0 ? `今日 ${since}%` : isStale(t, now) ? `${Math.floor((now - lastMoved(t)) / 86400000)}日動いていません` : '今日はまだ'}${t.pct >= 100 ? '・完了' : ''}</span>
        <button class="b tiny" data-toggleproj="${esc(t.id)}" aria-expanded="${open}">${r.total ? `やること ${r.done}/${r.total}` : 'やることを書く'} ${open ? '▾' : '▸'}</button></div>
      ${r.total ? `<div class="sbar" aria-hidden="true"><i style="width:${r.pct}%"></i></div>` : ''}
      ${open ? subsHTML(t, linked) : ''}</li>`;
  };
  const leftKind = { today: '今日', month: '今月', year: '今年' };
  // やり残しの1行。何度も繰り越したものは、割る・日を決める・やめるを先に出す
  const leftRow = t => {
    const n = t.carries || 0, many = n >= CARRY_LIMIT, id = esc(t.id);
    if (splitting === t.id) return `<li class="lrow"><span>${esc(t.title)}</span><form class="addrow" data-split="${id}"><input type="text" placeholder="最初の一歩（例: 15分 本を開く）" aria-label="最初の一歩" autocomplete="off"><button class="b small pri">今日へ</button></form></li>`;
    return `<li class="lrow"><span>${esc(t.title)} <span class="sub">${esc(t.kind === 'today' ? dayLabel(t.period) : t.period)}${n ? `・${n}回繰り越し` : ''}</span></span>
      ${many ? '<span class="sub">大きすぎるのかもしれません。小さく割るか、日を決めるか、手放しましょう。</span>' : ''}
      <span class="btns">${many ? `<button class="b small pri" data-splitopen="${id}">小さく割る</button>` : `<button class="b small" data-carry="${id}">${leftKind[t.kind]}へ</button>`}
        ${t.kind === 'today' ? `<label class="b small datepick">日を決める<input type="date" data-later="${id}" min="${addDays(key, 1)}" aria-label="「${esc(t.title)}」をやる日"></label>` : ''}
        <button class="b small" data-drop="${id}">やめる</button>${many ? `<button class="b small" data-carry="${id}">それでも${leftKind[t.kind]}へ</button>` : ''}</span></li>`;
  };
  const [, m] = key.split('-'), active = of('project').filter(t => !t.paused), paused = of('project').filter(t => t.paused);
  const list = l => `<ul class="tl">${l.map(row).join('')}</ul>`;

  root.innerHTML = `<div class="wrap">
    <header class="top"><h1>タスク</h1><a class="b small linkb" href="#tasks/log">振り返り</a></header>
    ${focus ? `<a class="focusbar" href="#tasks/focus">▶ 集中中: ${esc(focus.title)}</a>` : ''}
    <div class="daycard" id="daycard">${dayCardHTML(day, cfg, now, planLoad(tasks, day))}</div>
    <form class="quickadd" id="quick"><div class="addrow"><input type="text" id="qTitle" placeholder="${esc(ADD_HINT[addDest])}" aria-label="やることを追加" autocomplete="off"><button class="b small pri">追加</button></div>
      <div class="qrow"><label>入れ先 <select id="qDest">${Object.entries(DESTS).map(([k, v]) => `<option value="${k}"${k === addDest ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
      <input type="date" id="qDate" class="${addDest === 'date' ? '' : 'hidden'}" value="${addDate > key ? addDate : addDays(key, 1)}" min="${addDays(key, 1)}" aria-label="やる日"></div></form>
    ${weekDue(tasks, days, now) ? '<a class="weekbar" href="#tasks/week"><span>週の見直しの時期です</span><span>›</span></a>' : ''}
    ${left.length ? `<div class="card"><strong>前のやり残し</strong><ul class="tl">${left.map(leftRow).join('')}</ul></div>` : ''}
    ${soon.length ? `<div class="card"><strong>締切が近い</strong><ul class="tl">${soon.map(t => `<li class="trow"><span>${esc(t.title)} <span class="sub">${DESTS[t.kind === 'today' ? 'date' : t.kind] || ''}</span><br>${dueHTML(t, key)}</span>${t.kind === 'today' ? `<button class="b small" data-now="${esc(t.id)}">今日へ</button>` : ''}</li>`).join('')}</ul></div>` : ''}
    <h2>今日のタスク ${count('today')}</h2>
    ${of('today').length ? list(of('today')) : '<p class="note">まだありません。上の欄に書くか、プロジェクトの「今日へ」で入れます。</p>'}
    ${of('daily').length ? `<h2>毎日のタスク ${count('daily')}</h2>${list(of('daily'))}` : ''}
    <h2>プロジェクト</h2>
    ${active.length ? `<ul class="tl">${active.map(proj).join('')}</ul>` : '<p class="note">今日・明日では終わらないもの。できた／できないではなく、進み具合を％で。</p>'}
    ${paused.length ? foldHTML('paused', `休ませているもの <span class="sub">${paused.length}件</span>`, `<ul class="tl">${paused.map(t => (editing === t.id ? editRowHTML(t, key) : `<li class="trow"><span>${esc(t.title)} <span class="sub">${t.pct || 0}%</span></span><button class="b small" data-resume="${esc(t.id)}">再開する</button>${editBtn(t)}</li>`)).join('')}</ul>`) : ''}
    ${later.length ? foldHTML('later', `これから <span class="sub">${later.length}件</span>`, `<ul class="tl">${later.map(t => (editing === t.id ? editRowHTML(t, key) : `<li class="trow"><span>${esc(t.title)}<br><span class="tmeta">${dayLabel(t.period)}${t.due ? `・${dueHTML(t, key)}` : ''}</span></span><button class="b small" data-now="${esc(t.id)}">今日へ</button>${editBtn(t)}</li>`)).join('')}</ul>`) : ''}
    ${foldHTML('month', `今月のタスク <span class="sub">${Number(m)}月</span> ${count('month')}`, list(of('month')))}
    ${foldHTML('year', `今年のタスク <span class="sub">${key.slice(0, 4)}年</span> ${count('year')}`, list(of('year')))}
    <datalist id="taskTagList">${[...new Set(tasks.flatMap(t => t.tags || []))].map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    <h2>今日のひとこと</h2>
    <textarea id="note" class="prose" aria-label="今日のひとこと" placeholder="何に没頭できたか、どこで流されたか、明日はどうするか">${esc(day.note || '')}</textarea>
    <p class="note" id="noteMsg" aria-live="polite"></p>
    ${foldHTML('question', `明日の自分への問い ${day.question ? '<span class="sub">書いてあります</span>' : ''}`, `<p class="note">書きたい日だけ。いちばん大事な問いをひとつ書いて、手放して眠ると、次の日のはじめにこの問いだけが出ます。</p>
      <textarea id="question" class="prose" aria-label="明日の自分への問い" placeholder="例: 終盤で読みを打ち切ってしまうのは、どんなときか">${esc(day.question || '')}</textarea>`)}
    ${foldHTML('notify', `通知 <span class="sub">${cfg.on ? '使う' : '使わない'}</span>`, notifyHTML(cfg))}
  </div>`;
  bindToday(root.firstElementChild, key, root);
  // 残り時間の表示を30秒ごとに更新する（描き直したときは前のものを止める）
  clearInterval(tick);
  const iv = tick = setInterval(async () => {
    if (!root.querySelector('#daycard')) { clearInterval(iv); return; }
    if (await activeDayKey() !== key) { renderToday(root); return; }
    refreshCard(root, key);
  }, 30000);
  return () => clearInterval(tick);
}

// 上の帯だけを書き直す（時刻を選んでいる途中なら触らない）
async function refreshCard(root, key) {
  const day = await getDay(key), html = dayCardHTML(day, await getNotifyCfg(), Date.now(), planLoad(await loadTasks(), day));
  const el = root.querySelector('#daycard');
  if (el && !el.querySelector('select')) el.innerHTML = html;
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
    <label class="chk"><input type="checkbox" id="work2"${(draft ? draft.work : d.work) ? ' checked' : ''}>勤務の日</label>
    <div class="btns"><button class="b pri" id="setBed">決める</button><button class="b" id="cancelBed">やめる</button></div>`;
}

// 上の帯（起きている時間の設定と、残り時間）
function dayCardHTML(day, cfg, now, load) {
  const draft = getDraft(day.id);
  if (day.bedAt && draft && draft.editing) return editTimesHTML(day.id, day, draft);
  if (!day.bedAt) {
    return `<p class="hello">おはようございます。<br>今日は何時まで起きていますか？</p>
      <div class="timerow"><span>起床</span>${bedPicker('wake', draft ? draft.wake : nowHM(day.id, now), '起床')}</div>
      <div class="timerow"><span>就寝</span>${bedPicker('bed', draft ? draft.bed : cfg.bed || '23:30')}</div>
      <label class="chk"><input type="checkbox" id="work"${draft && draft.work ? ' checked' : ''}>勤務の日</label>
      <div class="btns"><button class="b pri" id="start">今日を始める</button></div>
      <p class="note">24時より後は「25時（翌1時）」のように選べます。決めたら、今日やることを書き出しましょう。</p>`;
  }
  const left = day.bedAt - now, total = Math.max(1, day.bedAt - (day.wakeAt || now));
  const used = Math.min(100, Math.max(0, Math.round((1 - left / total) * 100)));
  const bed = bedHM(day.id, day.bedAt), over = load.min * 60000 - left;
  // 見積もりの合計と残り時間を見くらべる
  const plan = left > 0 && load.min ? `<p class="plan${over > 0 ? ' over' : ''}">予定 ${fmtDur(load.min * 60000)}${over > 0 ? `・${fmtDur(over)} はみ出しています。減らすか、日を決めて送りましょう` : `・余り ${fmtDur(-over)}`}${load.none ? `<span class="sub">（見積もりなし ${load.none}件）</span>` : ''}</p>` : '';
  return `<div class="remain"><span class="sub">${left > 0 ? '就寝まで' : `${bed} を過ぎました`}</span><strong>${left > 0 ? fmtDur(left) : '今日はここまで'}</strong></div>
    <div class="prog" aria-hidden="true"><i style="width:${used}%"></i></div>${plan}
    <p class="sub">${day.work ? '勤務の日・' : ''}${day.wakeAt ? `起床 ${bedHM(day.id, day.wakeAt)}・` : ''}${bed} まで <button class="b small" id="chgBed">時刻を変える</button></p>`;
}

// 通知の設定の欄
function notifyHTML(cfg) {
  return `<label class="chk"><input type="checkbox" id="nOn"${cfg.on ? ' checked' : ''}>通知を使う</label>
    <div class="${cfg.on ? '' : 'hidden'}" id="nBox">
      <label class="chk"><input type="checkbox" id="nCheck"${cfg.check ? ' checked' : ''}>朝と夕の声かけ</label>
      <p class="note">起床の1時間後と、起きている時間の3分の2のころに、次のひとつを知らせます。</p>
      <h3>就寝の前</h3>
      <div class="chips" id="nRem">${REMIND_CHOICES.map(v => `<button class="chip${cfg.remind.includes(v) ? ' on' : ''}" data-v="${v}" aria-pressed="${cfg.remind.includes(v)}">${v ? `${fmtDur(v * 60000)}前` : '就寝の時刻'}</button>`).join('')}</div>
      <p class="note">集中の区切りは、▶ から集中を始めたときだけ知らせます。</p>
      <div class="btns"><button class="b small" id="nTest">試しに通知する</button></div>
      <p class="note" id="nMsg" aria-live="polite">${globalThis.desktopApp ? 'Windows 版は、アプリを開いている間（最小化してもよい）だけ通知します。' : globalThis.Capacitor ? '' : 'このページを開いている間だけ通知します。'}</p>
    </div>`;
}

// 画面の操作（描き直すたびに新しい枠に付けるので、二重には付かない）
function bindToday(root, key, main) {
  const $ = s => root.querySelector(s);
  const again = () => renderToday(main);
  // 「元に戻す」のあと、まだタスクの画面にいれば描き直す
  const refresh = () => { if (location.hash === '#tasks' || location.hash.startsWith('#tasks?')) renderToday(main); };
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'start') {
      const bed = pickedBed('bed'), t = checkTimes(key, pickedBed('wake'), bed);
      if (!t) return;
      const cfg = await getNotifyCfg();
      await setNotifyCfg({ ...cfg, bed });
      await updateDay(key, { ...t, work: $('#work').checked });
      setDraft(null);
      again(); return;
    }
    if (b.id === 'chgBed') {
      const d = await getDay(key);
      $('#daycard').innerHTML = editTimesHTML(key, d, null);
      setDraft({ key, wake: pickedBed('wake2'), bed: pickedBed('bed2'), work: $('#work2').checked, editing: true });
      return;
    }
    if (b.id === 'setBed') {
      const t = checkTimes(key, pickedBed('wake2'), pickedBed('bed2'));
      if (!t) return;
      await updateDay(key, { ...t, work: $('#work2').checked }); setDraft(null); again(); return;
    }
    if (b.id === 'cancelBed') { setDraft(null); again(); return; }
    if (b.dataset.focus) { pickFocus(b.dataset.focus); return; }
    if (b.dataset.resume) { await updateTask(b.dataset.resume, { paused: false, reviewedAt: Date.now() }); again(); return; }
    if (b.dataset.now) { await carryTo(b.dataset.now, key); again(); return; }
    if (b.dataset.splitopen) { splitting = b.dataset.splitopen; await again(); const i = main.querySelector('form[data-split] input'); if (i) i.focus(); return; }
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
        const t = (await loadTasks()).find(x => x.id === pid), old = t && liveSubs(t).find(x => x.id === sid);
        await removeSub(pid, sid); subEditing = null;
        if (old) toast(`「${old.title}」を消しました`, { label: '元に戻す', fn: async () => { await updateSub(pid, sid, { ...old, deleted: false }); refresh(); } });
        again(); return;
      }
      const title = se.querySelector('.sTitle').value.trim();
      if (b.dataset.ssave) { if (!title) { toast('名前を入れてください'); return; } await updateSub(pid, sid, { title }); subEditing = null; again(); return; }
      if (b.dataset.smove) { if (title) await updateSub(pid, sid, { title }); await moveSub(pid, sid, Number(b.dataset.smove)); again(); return; }
    }
    const ed = b.closest('li.tedit');
    if (ed) {
      const id = ed.dataset.id;
      if (b.dataset.cancel) { editing = null; again(); return; }
      const t = (await loadTasks()).find(x => x.id === id), f = t && readEdit(ed, t, key);
      if (b.dataset.save) {
        if (!f) { toast('名前を入れてください'); return; }
        await updateTask(id, f);
        editing = null; again(); return;
      }
      if (b.dataset.move) {
        // 書きかけは先に保存してから動かす（やる日は、保存を押すまで変えない）
        if (f) { delete f.period; delete f.paused; await updateTask(id, f); }
        const ids = [...ed.closest('ul').children].map(li => li.dataset.id).filter(Boolean);
        await reorderTasks(moveInOrder(ids, id, Number(b.dataset.move)));
        again(); return;
      }
    }
    if (b.dataset.del) {
      const t = (await loadTasks()).find(x => x.id === b.dataset.del);
      if (!t) return;
      editing = null;
      // 毎日のタスクと、記録のあるプロジェクトは「やめた」にして振り返りに残す。ほかは消す
      const keep = t.kind === 'daily' || (t.kind === 'project' && ((t.log || []).length || liveSubs(t).some(x => x.doneAt)));
      if (keep) await updateTask(t.id, { endedAt: Date.now() }); else await deleteTask(t.id);
      toast(`「${t.title}」を${keep ? 'やめました' : '消しました'}`, { label: '元に戻す', fn: async () => { if (keep) await updateTask(t.id, { endedAt: 0 }); else await restoreTask(t); refresh(); } });
      again(); return;
    }
    if (b.dataset.carry) { await carryTo(b.dataset.carry, key); again(); return; }
    if (b.dataset.drop) {
      const id = b.dataset.drop;
      await updateTask(id, { dropped: true });
      toast('やめました', { label: '元に戻す', fn: async () => { await updateTask(id, { dropped: false }); refresh(); } });
      again(); return;
    }
    if (b.closest('#nRem')) {
      const cfg = await getNotifyCfg(), v = Number(b.dataset.v);
      cfg.remind = cfg.remind.includes(v) ? cfg.remind.filter(x => x !== v) : [...cfg.remind, v];
      await setNotifyCfg(cfg);
      b.classList.toggle('on'); b.setAttribute('aria-pressed', b.classList.contains('on'));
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
    if (el.closest('#daycard')) {
      const edit = !!$('#wake2H');
      setDraft({ key, work: $(edit ? '#work2' : '#work').checked, wake: pickedBed(edit ? 'wake2' : 'wake'), bed: pickedBed(edit ? 'bed2' : 'bed'), editing: edit });
      return;
    }
    if (el.dataset.subcheck) {
      await completeRef(`s:${el.dataset.subcheck}`, key, el.checked);
      again(); return;
    }
    if (el.dataset.check) {
      const t = (await loadTasks()).find(x => x.id === el.dataset.check);
      if (!t) return;
      await completeRef(`t:${t.id}`, key, el.checked);
      // サブタスクから送ったものは、プロジェクトの欄も変わるので描き直す
      if (t.link || restsOn(t, await getDay(key))) { again(); return; }
      const li = el.closest('li');
      li.classList.toggle('done', el.checked);
      updateCounts(root);
      refreshCard(main, key);
      return;
    }
    if (el.dataset.later) { if (el.value > key) { await carryTo(el.dataset.later, el.value, key); toast(`${dayLabel(el.value)}に入れました`); again(); } return; }
    if (el.id === 'qDest') {
      addDest = el.value;
      $('#qDate').classList.toggle('hidden', addDest !== 'date');
      $('#qTitle').placeholder = ADD_HINT[addDest];
      return;
    }
    if (el.id === 'qDate') { addDate = el.value; return; }
    if (el.id === 'nCheck') { await setNotifyCfg({ ...(await getNotifyCfg()), check: el.checked }); return; }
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
  // 折りたたみの開け閉めを覚える（toggle は親へ伝わらないので、降りてくるときに受け取る）
  root.addEventListener('toggle', e => {
    const id = e.target.dataset && e.target.dataset.fold;
    if (id) ls.set('taskFolds', JSON.stringify({ ...folds(), [id]: e.target.open }));
  }, true);
  // 長押しで並べ替える
  bindDragSort(root, async (ul, ids) => {
    if (ul.dataset.pid) await reorderSubs(ul.dataset.pid, ids); else await reorderTasks(ids);
    again();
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
    const sp = e.target.closest('form[data-split]');
    if (sp) {
      const text = sp.querySelector('input').value.trim();
      if (!text) return;
      await splitTask(sp.dataset.split, text, key);
      splitting = null; toast('最初の一歩を今日に入れました'); again(); return;
    }
    if (e.target.id !== 'quick') return;
    const title = $('#qTitle').value.trim();
    if (!title) return;
    if (addDest === 'date') {
      const d = $('#qDate').value;
      if (!d || d <= key) { toast('明日からの日を選んでください'); return; }
      addDate = d;
      await addTask('today', title, d); toast(`${dayLabel(d)}に入れました`);
    } else {
      await addTask(addDest, title, key);
      if (addDest === 'month' || addDest === 'year') toast(`${DESTS[addDest]}のタスクに入れました`);
    }
    await again();
    const n = main.querySelector('#qTitle'); if (n) n.focus();
  });
  // ひとことと問いは、打つのをやめて少ししたら保存する
  for (const [sel, field] of [['#note', 'note'], ['#question', 'question']]) {
    let nt = null;
    const el = $(sel);
    el.addEventListener('input', () => {
      clearTimeout(nt);
      nt = setTimeout(async () => { await updateDay(key, { [field]: field === 'question' ? el.value.trim() : el.value }); const m = $('#noteMsg'); if (m) m.textContent = '保存しました'; }, 800);
    });
  }
}

// 見出しの「済み/全部」だけを書き直す（休みの日のものは数えない）
function updateCounts(root) {
  root.querySelectorAll('[data-cnt]').forEach(s => {
    const box = s.closest('details'), ul = box ? box.querySelector('ul.tl') : s.closest('h2').nextElementSibling;
    if (!ul || ul.tagName !== 'UL') return;
    const rows = [...ul.querySelectorAll('li:not(.rest) > label input[data-check]')];
    s.textContent = `${rows.filter(x => x.checked).length}/${rows.length}`;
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
  const weekAgo = addDays(today, -7);
  // 終えた日時が属する「1日」（泊まり勤務で朝4時を越えた分も、その日に入れる）
  const dayOf = t => currentDayKey(days, t);
  // 日ごとの記録（記録がある日か、何か終えた日）
  const doneOn = k => tasks.filter(t => t.doneAt && dayOf(t.doneAt) === k && t.kind !== 'project');
  // その日に済ませたサブタスク（今日のタスクとして済ませたものは「できたこと」に出るので除く）
  const subsOn = k => tasks.filter(t => t.kind === 'project').flatMap(t => liveSubs(t).filter(x => x.doneAt && dayOf(x.doneAt) === k && !tasks.some(y => y.link && y.link.sid === x.id && y.doneAt)).map(x => [t, x]));
  const rate = t => { const r = dailyRate(t, days, today); return r.total ? `${r.total}日中${r.done}日` : ''; };
  // その日に集中した分を、タスクごとに足す
  const focusOn = d => { const m = new Map(); for (const x of d.focus || []) m.set(x.title, { min: ((m.get(x.title) || {}).min || 0) + x.min, ref: x.ref }); return [...m]; };
  const estOf = ref => { const id = String(ref).split(':')[1], t = tasks.find(x => x.id === id), sub = String(ref).startsWith('s:') && t && liveSubs(t).find(x => `s:${id}:${x.id}` === ref); return (sub ? sub.est : t && !String(ref).startsWith('s:') ? t.est : 0) || 0; };
  const logKeys = [...new Set([...days.map(d => d.id), ...tasks.filter(t => t.doneAt).map(t => dayOf(t.doneAt))])].sort().reverse().slice(0, 60);

  root.innerHTML = `<div class="wrap">
    <header class="top"><h1>振り返り</h1><a class="b small linkb" href="#tasks/week">週の見直し</a><a class="b small linkb" href="#tasks">今日へ</a></header>
    <h2>毎日のタスク <span class="sub">直近14日</span></h2>
    ${daily.length ? `<ul class="tl">${daily.map(t => `<li class="hrow"><span>${esc(t.title)} <span class="sub">${rate(t)}</span></span>
      <span class="dots" aria-label="直近14日で${keys.filter(k => byId.get(k) && byId.get(k).checks && byId.get(k).checks[t.id]).length}日">${keys.map(k => `<i class="${byId.get(k) && byId.get(k).checks && byId.get(k).checks[t.id] ? 'on' : ''}${k === today ? ' now' : ''}"></i>`).join('')}</span></li>`).join('')}</ul>`
      : '<p class="sub">毎日のタスクはまだありません。</p>'}
    <h2>プロジェクト</h2>
    ${projects.length ? `<ul class="tl">${projects.map(t => { const d = (t.pct || 0) - pctByDay(t, weekAgo, days); return `<li class="hrow"><span>${esc(t.title)}<br><span class="sub">この7日で ${d >= 0 ? '+' : ''}${d}%・記録${(t.log || []).length}回${subRatio(t).total ? `・やること ${subRatio(t).done}/${subRatio(t).total}` : ''}</span></span><span class="pbar"><i style="width:${t.pct || 0}%"></i><b>${t.pct || 0}%</b></span></li>`; }).join('')}</ul>`
      : '<p class="sub">プロジェクトはまだありません。</p>'}
    <h2>日ごとの記録</h2>
    ${logKeys.length ? logKeys.map(k => {
      const d = byId.get(k) || {}, done = doneOn(k);
      const todays = tasks.filter(t => t.kind === 'today' && t.period === k && !t.dropped);
      const dn = Object.keys(d.checks || {}).length;
      const moved = tasks.filter(t => t.kind === 'project').map(t => [t, pctByDay(t, k, days) - pctByDay(t, prevDay(k), days)]).filter(x => x[1]);
      return `<details class="dayrow"${k === today ? ' open' : ''}><summary><strong>${dayLabel(k)}</strong>
        <span class="sub">${d.work ? '勤務・' : ''}${d.bedAt ? `${d.wakeAt ? bedHM(k, d.wakeAt) : ''}〜${bedHM(k, d.bedAt)}・` : ''}今日 ${todays.filter(t => t.doneAt).length}/${todays.length}・毎日 ${dn}</span></summary>
        ${done.length ? `<p>できたこと: ${done.map(t => esc(t.title)).join('、')}</p>` : ''}
        ${dn ? `<p>毎日: ${Object.keys(d.checks).map(id => esc((tasks.find(t => t.id === id) || { title: '（消したタスク）' }).title)).join('、')}</p>` : ''}
        ${subsOn(k).length ? `<p>やること: ${subsOn(k).map(([t, x]) => `${esc(x.title)}（${esc(t.title)}）`).join('、')}</p>` : ''}
        ${moved.length ? `<p>プロジェクト: ${moved.map(([t, v]) => `${esc(t.title)} ${v > 0 ? '+' : ''}${v}%`).join('、')}</p>` : ''}
        ${(d.focus || []).length ? `<p>集中 ${fmtDur(d.focus.reduce((n, x) => n + x.min, 0) * 60000)}: ${focusOn(d).map(([title, x]) => `${esc(title)} ${fmtDur(x.min * 60000)}${estOf(x.ref) ? `（見積もり ${estLabel(estOf(x.ref))}）` : ''}`).join('、')}</p>` : ''}
        ${d.question ? `<p>問い: ${esc(d.question)}${d.answer ? `<br>答え: ${esc(d.answer)}` : ''}</p>` : ''}
        ${d.note ? `<p class="dnote">${esc(d.note)}</p>` : ''}
      </details>`;
    }).join('') : '<p class="sub">まだ記録がありません。「タスク」で今日を始めると、ここに残ります。</p>'}
    ${tasks.some(t => t.endedAt) ? `<h2>やめた・終えたもの</h2><ul class="tl">${tasks.filter(t => t.endedAt).sort((a, b) => b.endedAt - a.endedAt).map(t => `<li class="trow"><span>${esc(t.title)} <span class="sub">${KINDS[t.kind]}${t.kind === 'project' ? ` ${t.pct || 0}%` : ''}・${dayLabel(dayOf(t.endedAt))}</span></span><button class="b small" data-revive="${esc(t.id)}">戻す</button></li>`).join('')}</ul>` : ''}
  </div>`;
  root.querySelectorAll('[data-revive]').forEach(b => b.addEventListener('click', async () => { await updateTask(b.dataset.revive, { endedAt: 0 }); toast('戻しました'); goto('#tasks/log'); }));
}
