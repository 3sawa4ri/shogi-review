// 振り返りの画面（#tasks/log: 一日ごとの一覧と睡眠時間、#tasks/habits: 毎日のタスクとプロジェクトの続きぐあい）
import { esc, toast, goto, ls } from '../util.js';
import {
  KINDS, loadTasks, loadDays, getDay, updateDay, updateTask, liveSubs, subRatio, dailyRate, activeDayKey, currentDayKey,
  bedTimeAt, bedHM, fmtDur, dayLabel, pctByDay, prevDay, addDays, sleepBefore, sleptOf, dayPlan, logDays,
} from '../tasks.js';
import { mountSleepGraph, sleepMean } from '../ui/sleepgraph.js';
import { bedPicker, pickedBed } from './tasks.js';
import { takeLastRead } from './task-read.js';

const PAGE = 14; // 一度に出す日数
let shown = PAGE;
let editing = ''; // 時刻を直している日
let writing = ''; // ジャーナリングを書いている、前の日

const segHTML = on => `<div class="chips seg"><a class="chip${on === 'log' ? ' on' : ''}" href="#tasks/log"${on === 'log' ? ' aria-current="page"' : ''}>一日ごと</a><a class="chip${on === 'habits' ? ' on' : ''}" href="#tasks/habits"${on === 'habits' ? ' aria-current="page"' : ''}>毎日・プロジェクト</a></div>`;
const headHTML = on => `<header class="top"><h1>振り返り</h1><a class="b small linkb" href="#tasks/week">週の見直し</a></header>${segHTML(on)}`;

// タスクの印と、読み上げ用の言葉
const MARK = { done: ['✓', 'できた'], open: ['○', 'まだ'], carried: ['→', '次の日へ'], dropped: ['×', 'やめた'] };

// ------------------------------------------------------------ 一日ごと
export async function renderLog(root) {
  const today = await activeDayKey(), tasks = await loadTasks(), days = await loadDays();
  const again = async () => { const y = scrollY; await renderLog(root); scrollTo(0, y); };
  const keys = logDays(tasks, days, today), span = ls.get('sleepSpan', '14') === '30' ? 30 : 14;
  const rows = Array.from({ length: span }, (_, i) => addDays(today, i - span + 1)).map(key => ({ key, sleep: sleepBefore(days, key) }));
  const mean = sleepMean(rows);
  root.innerHTML = `<div class="wrap">
    ${headHTML('log')}
    <h2>睡眠時間 <span class="sub">${mean.n ? `平均 ${fmtDur(mean.ms)}（${mean.n}日分）` : ''}</span></h2>
    <div class="chips" role="group" aria-label="グラフの日数">${[14, 30].map(v => `<button class="chip${v === span ? ' on' : ''}" data-span="${v}" aria-pressed="${v === span}">${v}日</button>`).join('')}</div>
    <div id="sleep"></div>
    ${rows.some(r => r.sleep && r.sleep.planned) ? '<p class="note">うすい棒は、寝た時刻をまだ入れていない日です（決めた就寝の時刻で計算）。下の「時刻を直す」で入れられます。</p>' : ''}
    <h2>一日ごと</h2>
    ${keys.slice(0, shown).map(k => dayHTML(k, today, tasks, days)).join('')}
    ${keys.length > shown ? `<div class="btns" style="margin-top:12px"><button class="b" id="more">前の日をさらに見る（あと${keys.length - shown}日）</button></div>` : ''}
  </div>`;
  mountSleepGraph(root.querySelector('#sleep'), rows);
  bindLog(root.firstElementChild, again);
  // 全文を読んで戻ってきたら、その日のカードを出す
  const back = takeLastRead(), card = back && root.querySelector(`[data-day="${back}"]`);
  if (card) card.scrollIntoView();
}

// 全文を読む画面を開くボタン（文章が欄に収まらないときだけ見せる）
const moreHTML = k => `<button class="b tiny hidden" data-read="${k}" aria-label="${dayLabel(k)}のジャーナリングの続きを読む">続きを読む</button> `;

// 1日分のカード
function dayHTML(k, today, tasks, days) {
  const d = days.find(x => x.id === k) || {}, dayOf = at => currentDayKey(days, at), plan = dayPlan(tasks, days, k), s = sleepBefore(days, k);
  const slept = sleptOf(d), started = d.wakeAt || slept, isToday = k === today;
  // 予定の外で動いたもの: 終えた今月・今年のタスク、サブタスク（今日のタスクとして済ませたものは除く）、プロジェクトの％、集中
  const other = [
    ...tasks.filter(t => (t.kind === 'month' || t.kind === 'year') && t.doneAt && dayOf(t.doneAt) === k).map(t => `${esc(t.title)}（${KINDS[t.kind]}）`),
    ...tasks.filter(t => t.kind === 'project').flatMap(t => liveSubs(t).filter(x => x.doneAt && dayOf(x.doneAt) === k && !tasks.some(y => y.link && y.link.sid === x.id && y.doneAt)).map(x => `${esc(x.title)}（${esc(t.title)}）`)),
  ];
  const moved = tasks.filter(t => t.kind === 'project').map(t => [t, pctByDay(t, k, days) - pctByDay(t, prevDay(k), days)]).filter(x => x[1]);
  const focus = focusLine(d, tasks);
  const li = x => `<li class="${x.state}"><span class="mk" aria-hidden="true">${MARK[x.state][0]}</span><span><span class="tt">${esc(x.title)}</span><span class="sr">（${MARK[x.state][1]}）</span>${x.kind === 'daily' ? ' <span class="ttag">毎日</span>' : ''}${x.from ? ` <span class="ttag">↳ ${esc(x.from)}</span>` : ''}${x.state === 'carried' || x.state === 'dropped' ? ` <span class="sub" aria-hidden="true">${MARK[x.state][1]}</span>` : ''}</span></li>`;
  const times = editing === k ? timesHTML(k, d) : `<dl class="dtimes">
      <div><dt>起床</dt><dd>${d.wakeAt ? bedHM(k, d.wakeAt) : '—'}</dd></div>
      <div><dt>就寝${slept && !d.sleptAt ? '（予定）' : ''}</dt><dd>${slept ? bedHM(k, slept) : '—'}</dd></div>
      <div><dt>睡眠${s && s.planned ? '（予定から）' : ''}</dt><dd>${s ? fmtDur(s.ms) : '—'}</dd></div></dl>
      <button class="b tiny" data-times="${k}">${started ? '時刻を直す' : '時刻を入れる'}</button>`;
  const write = isToday || writing === k;
  return `<section class="card dlog" data-day="${k}">
    <h3><span>${dayLabel(k)}${isToday ? ' <span class="ttag on">今日</span>' : ''}${d.work ? ' <span class="ttag">勤務</span>' : ''}</span>${plan.total ? `<span class="rate"><strong>${plan.done}</strong>/${plan.total}</span>` : ''}</h3>
    ${plan.total ? `<div class="sbar" aria-hidden="true"><i style="width:${Math.round(plan.done / plan.total * 100)}%"></i></div>` : ''}
    <div class="dt">${times}</div>
    <h4>タスク</h4>
    ${plan.items.length ? `<ul class="plan">${plan.items.map(li).join('')}</ul>` : '<p class="sub">決めたタスクはありません。</p>'}
    ${other.length ? `<p class="ex"><span class="sub">ほかに済ませたこと</span> ${other.join('、')}</p>` : ''}
    ${moved.length ? `<p class="ex"><span class="sub">プロジェクト</span> ${moved.map(([t, v]) => `${esc(t.title)} ${v > 0 ? '+' : ''}${v}%`).join('、')}</p>` : ''}
    ${focus ? `<p class="ex"><span class="sub">集中</span> ${focus}</p>` : ''}
    <h4>ジャーナリング</h4>
    ${write ? `<textarea class="prose" data-long data-note="${k}" aria-label="${dayLabel(k)}のジャーナリング" placeholder="何に没頭できたか、どこで流されたか、明日はどうするか">${esc(d.note || '')}</textarea><p class="note" aria-live="polite"></p>${moreHTML(k)}`
      : `${d.note ? `<p class="dnote clamp" data-long>${esc(d.note)}</p>${moreHTML(k)}` : ''}<button class="b tiny" data-write="${k}">${d.note ? '直す' : '書く'}</button>`}
    ${d.question ? `<p class="dnote"><span class="sub">明日の自分への問い</span><br>${esc(d.question)}${d.answer ? `<br><span class="sub">次の日の答え</span><br>${esc(d.answer)}` : ''}</p>` : ''}
  </section>`;
}

// その日に集中した分を、タスクごとに足した1行（見積もりつき）
function focusLine(d, tasks) {
  const l = d.focus || [], m = new Map();
  if (!l.length) return '';
  for (const x of l) m.set(x.title, { min: ((m.get(x.title) || {}).min || 0) + x.min, ref: x.ref });
  const est = ref => {
    const [kind, id, sid] = String(ref || '').split(':'), t = tasks.find(x => x.id === id), o = kind === 's' ? t && liveSubs(t).find(x => x.id === sid) : t;
    return o && o.est ? `（見積もり ${fmtDur(o.est * 60000)}）` : '';
  };
  return `${fmtDur(l.reduce((n, x) => n + x.min, 0) * 60000)}: ${[...m].map(([title, x]) => `${esc(title)} ${fmtDur(x.min * 60000)}${est(x.ref)}`).join('、')}`;
}

// 起きた時刻・寝た時刻を直す欄（まだ寝ていない日は、起きた時刻だけ）
const canSleep = d => !(d.bedAt > Date.now());
function timesHTML(k, d) {
  const slept = sleptOf(d);
  return `<div class="tform"><div class="timerow"><span>起床</span>${bedPicker('lw', d.wakeAt ? bedHM(k, d.wakeAt) : '7:00', '起床')}</div>
    ${canSleep(d) ? `<div class="timerow"><span>就寝</span>${bedPicker('ls', slept ? bedHM(k, slept) : '23:30', '就寝')}</div>` : ''}
    <div class="btns"><button class="b small pri" data-tsave="${k}">決める</button><button class="b small" data-tcancel="1">やめる</button></div>
    <p class="note">24時より後は「25時（翌1時）」のように選べます。</p></div>`;
}

// 直した時刻を確かめて保存する（保存できたら true）
async function saveTimes(k) {
  const d = await getDay(k), now = Date.now(), wakeAt = bedTimeAt(k, pickedBed('lw')), days = await loadDays();
  const prev = days.filter(x => x.id < k && sleptOf(x)).sort((a, b) => (a.id < b.id ? 1 : -1))[0], next = days.filter(x => x.id > k && x.wakeAt).sort((a, b) => (a.id < b.id ? -1 : 1))[0];
  if (wakeAt > now) { toast('起床の時刻が、いまより後になっています'); return false; }
  if (prev && prev.sleptAt >= wakeAt) { toast('起床の時刻が、前の日の就寝より前になっています'); return false; }
  const f = { wakeAt };
  if (document.getElementById('lsH')) {
    f.sleptAt = bedTimeAt(k, pickedBed('ls'));
    // 今日はまだ寝ていないので、先の時刻なら入れない
    if (f.sleptAt > now) { toast('就寝の時刻が、いまより後になっています'); return false; }
    if (f.sleptAt <= wakeAt) { toast('就寝の時刻を、起床より後にしてください'); return false; }
    if (next && f.sleptAt >= next.wakeAt) { toast('就寝の時刻が、次の日の起床より後になっています'); return false; }
  } else if (d.bedAt <= wakeAt) { toast('起床の時刻を、就寝より前にしてください'); return false; }
  await updateDay(k, f);
  return true;
}

// 一日ごとの画面の操作
function bindLog(el, again) {
  let pending = null; // 保存している途中のジャーナリング（描き直す前に待つ）
  el.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    await pending;
    if (b.dataset.read) { goto(`#tasks/read?d=${b.dataset.read}`); return; }
    if (b.dataset.span) { ls.set('sleepSpan', b.dataset.span); again(); return; }
    if (b.id === 'more') { shown += PAGE; again(); return; }
    if (b.dataset.times) { editing = b.dataset.times; again(); return; }
    if (b.dataset.tcancel) { editing = ''; again(); return; }
    if (b.dataset.tsave) { if (await saveTimes(b.dataset.tsave)) { editing = ''; toast('時刻を記録しました'); again(); } return; }
    if (b.dataset.write) { writing = b.dataset.write; await again(); const t = document.querySelector(`[data-note="${writing}"]`); if (t) t.focus({ preventScroll: true }); }
  });
  // 欄に収まらない文章にだけ「続きを読む」を出す（画面の幅が変わったときと、書き足したときも確かめる）
  const check = t => { const b = t.closest('.dlog').querySelector('[data-read]'); if (b) b.classList.toggle('hidden', t.scrollHeight <= t.clientHeight + 2); };
  const ro = new ResizeObserver(l => l.forEach(x => check(x.target)));
  el.querySelectorAll('[data-long]').forEach(t => { check(t); ro.observe(t); t.addEventListener('input', () => check(t)); });
  // ジャーナリングは、打つのをやめて少しするか、欄を離れたら保存する
  el.querySelectorAll('[data-note]').forEach(t => {
    let timer = null, saved = t.value;
    const save = async () => {
      clearTimeout(timer);
      if (t.value === saved) return;
      saved = t.value;
      await (pending = updateDay(t.dataset.note, { note: saved }));
      t.nextElementSibling.textContent = '保存しました';
    };
    t.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(save, 800); });
    t.addEventListener('change', save);
  });
}

// ------------------------------------------------------------ 毎日・プロジェクト
export async function renderHabits(root) {
  const today = await activeDayKey(), tasks = await loadTasks(), days = await loadDays(), byId = new Map(days.map(d => [d.id, d]));
  const daily = tasks.filter(t => t.kind === 'daily' && !t.endedAt), projects = tasks.filter(t => t.kind === 'project' && !t.endedAt);
  const keys = Array.from({ length: 14 }, (_, i) => addDays(today, i - 13)), weekAgo = addDays(today, -7); // 直近14日（古い順）
  const on = (t, k) => !!(byId.get(k) && byId.get(k).checks && byId.get(k).checks[t.id]);
  const rate = t => { const r = dailyRate(t, days, today); return r.total ? `${r.total}日中${r.done}日` : ''; };
  root.innerHTML = `<div class="wrap">
    ${headHTML('habits')}
    <h2>毎日のタスク <span class="sub">直近14日</span></h2>
    ${daily.length ? `<ul class="tl">${daily.map(t => `<li class="hrow"><span>${esc(t.title)} <span class="sub">${rate(t)}</span></span>
      <span class="dots" aria-label="直近14日で${keys.filter(k => on(t, k)).length}日">${keys.map(k => `<i class="${on(t, k) ? 'on' : ''}${k === today ? ' now' : ''}"></i>`).join('')}</span></li>`).join('')}</ul>`
      : '<p class="sub">毎日のタスクはまだありません。</p>'}
    <h2>プロジェクト</h2>
    ${projects.length ? `<ul class="tl">${projects.map(t => { const d = (t.pct || 0) - pctByDay(t, weekAgo, days); return `<li class="hrow"><span>${esc(t.title)}<br><span class="sub">この7日で ${d >= 0 ? '+' : ''}${d}%・記録${(t.log || []).length}回${subRatio(t).total ? `・やること ${subRatio(t).done}/${subRatio(t).total}` : ''}</span></span><span class="pbar"><i style="width:${t.pct || 0}%"></i><b>${t.pct || 0}%</b></span></li>`; }).join('')}</ul>`
      : '<p class="sub">プロジェクトはまだありません。</p>'}
    ${tasks.some(t => t.endedAt) ? `<h2>やめた・終えたもの</h2><ul class="tl">${tasks.filter(t => t.endedAt).sort((a, b) => b.endedAt - a.endedAt).map(t => `<li class="trow"><span>${esc(t.title)} <span class="sub">${KINDS[t.kind]}${t.kind === 'project' ? ` ${t.pct || 0}%` : ''}・${dayLabel(currentDayKey(days, t.endedAt))}</span></span><button class="b small" data-revive="${esc(t.id)}">戻す</button></li>`).join('')}</ul>` : ''}
  </div>`;
  root.querySelectorAll('[data-revive]').forEach(b => b.addEventListener('click', async () => { await updateTask(b.dataset.revive, { endedAt: 0 }); toast('戻しました'); goto('#tasks/habits'); }));
}
