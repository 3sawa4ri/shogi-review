// タスク管理のデータと、画面や通信を使わない計算（日付の区切り・残り時間・通知の予定）
// 端末内の kv に保存する（同期とバックアップにも入る）
//   tasks     タスクの配列 {id, kind, title, tags:[タグ], order:並び順, period, doneAt, dropped, pct, log:[{at, pct}], subs, link, endedAt, createdAt, updatedAt}
//             subs: プロジェクトのサブタスク [{id, title, doneAt, deleted, createdAt, updatedAt}]（配列の順が並び順。消したものは deleted で残し、同期で消えたことを伝える）
//             link: サブタスクから「今日へ」送った今日のタスクにだけ付く {pid: プロジェクトのid, sid: サブタスクのid}
//             kind: today（今日）/ daily（毎日）/ month（今月）/ year（今年）/ project（続けるもの。進み具合を％で）
//             period: today は 'YYYY-MM-DD'、month は 'YYYY-MM'、year は 'YYYY'（daily と project はなし）
//   taskDays  1日の記録の配列 {id:'YYYY-MM-DD', wakeAt, bedAt, checks:{毎日のタスクのid: 日時}, note, updatedAt}
//   taskNotify 通知の設定（この端末だけ。同期しない） {on, remind:[就寝の何分前], focus:区切りの分, bed:'HH:MM'}
import { store, newId, emit, markDeleted } from './store.js';

export const KINDS = { today: '今日', daily: '毎日', month: '今月', year: '今年', project: 'プロジェクト' };
// 1日の区切り（夜ふかししても、この時刻までは前の日として扱う）
export const DAY_START_HOUR = 4;
export const NOTIFY_DEFAULT = { on: false, remind: [120, 60, 30], focus: 90, bed: '23:30' };
export const REMIND_CHOICES = [180, 120, 60, 30, 15];
export const FOCUS_CHOICES = [0, 25, 50, 90];

const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// その時刻が属する「1日」（朝4時で切り替わる）
export function dayKey(t = Date.now()) { return ymd(new Date(t - DAY_START_HOUR * 3600000)); }

// 時刻か 'YYYY-MM-DD' を「1日」のキーに（泊まり勤務などで1日が朝4時を越えるときは、キーを渡す）
const keyOf = x => (typeof x === 'string' ? x : dayKey(x));

// いま続いている「1日」: 始めていて、就寝の時刻がまだ来ていない日（日をまたいでも続く）。なければ朝4時区切りの日
export function currentDayKey(days, now = Date.now()) {
  let best = null;
  for (const d of days || []) if (d.wakeAt && d.wakeAt <= now && d.bedAt > now && (!best || d.wakeAt > best.wakeAt)) best = d;
  return best ? best.id : dayKey(now);
}

// 種類ごとの「いまの区切り」（t は時刻か 'YYYY-MM-DD'）
export function periodOf(kind, t = Date.now()) {
  const d = keyOf(t);
  return kind === 'today' ? d : kind === 'month' ? d.slice(0, 7) : kind === 'year' ? d.slice(0, 4) : '';
}

// 'YYYY-MM-DD' の日の始まり（朝4時）の時刻
export function dayStart(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, DAY_START_HOUR).getTime();
}

// 就寝の時刻 'HH:MM' を、その日（key）の0時から数えた時刻にする。24時以降も使える（'25:00' は翌日の1時）
export function bedTimeAt(key, hhmm) {
  const [y, mo, d] = key.split('-').map(Number);
  const [h, m] = String(hhmm).split(':').map(Number);
  return new Date(y, mo - 1, d, h || 0, m || 0).getTime();
}

// 就寝の時刻を、その日の0時から数えた 'HH:MM'（翌日の1時なら '25:00'）に
export function bedHM(key, at) {
  const [y, mo, d] = key.split('-').map(Number);
  const min = Math.round((at - new Date(y, mo - 1, d).getTime()) / 60000);
  return `${Math.floor(min / 60)}:${pad(((min % 60) + 60) % 60)}`;
}

// 時刻を「23:30」の形に
export function hm(t) { const d = new Date(t); return `${d.getHours()}:${pad(d.getMinutes())}`; }

// 長さを「5時間12分」「48分」の形に
export function fmtDur(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(m / 60);
  return h ? `${h}時間${m % 60 ? `${m % 60}分` : ''}` : `${m}分`;
}

// 'YYYY-MM-DD' を「12月9日（水）」に
export function dayLabel(key) {
  const [y, m, d] = key.split('-').map(Number);
  return `${m}月${d}日（${'日月火水木金土'[new Date(y, m - 1, d).getDay()]}）`;
}

// いまの区切りで見せるタスクか（終わった・やめたものも、その区切りの間は見せる）
export function isCurrent(t, now = Date.now()) { // now は時刻か 'YYYY-MM-DD'
  if (t.kind === 'daily' || t.kind === 'project') return !t.endedAt;
  return t.period === periodOf(t.kind, now);
}

// 前の区切りのやり残し（今日・今月・今年のタスクで、終わっていない・やめていないもの）
export function leftovers(tasks, now = Date.now()) {
  return tasks.filter(t => ['today', 'month', 'year'].includes(t.kind) && !t.doneAt && !t.dropped && t.period < periodOf(t.kind, now));
}

// 並べる順（並べ替えた順、まだなら作った順。終わったものは下へ）
const ord = t => (Number.isFinite(t.order) ? t.order : (t.createdAt || 0));
export function sortTasks(list) {
  return [...list].sort((a, b) => (!!a.doneAt - !!b.doneAt) || ord(a) - ord(b));
}

// 並びの中で i 番目を1つ上（dir=-1）か下（dir=1）へ動かした id の並びを返す
export function moveInOrder(ids, id, dir) {
  const out = [...ids], i = out.indexOf(id), j = i + dir;
  if (i < 0 || j < 0 || j >= out.length) return out;
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

// タグを「空白・読点・カンマ」で区切って配列に（重複と先頭の # は取る）
export function parseTags(text) {
  return [...new Set(String(text || '').split(/[\s,、，]+/).map(x => x.replace(/^#/, '').trim()).filter(Boolean))].slice(0, 10);
}

// ------------------------------------------------------------ サブタスク（プロジェクトの「やること」）

// 消していないサブタスク
export function liveSubs(t) { return ((t && t.subs) || []).filter(x => !x.deleted); }

// サブタスクの済み・全部・％
export function subRatio(t) {
  const l = liveSubs(t), done = l.filter(x => x.doneAt).length;
  return { done, total: l.length, pct: l.length ? Math.round((done / l.length) * 100) : 0 };
}

// 次にやるサブタスク（まだのものの先頭）
export function nextSub(t) { return liveSubs(t).find(x => !x.doneAt) || null; }

// 2つの端末のサブタスクを id ごとに合わせる（新しく直したほうを残し、並びは新しいほうの順に、相手にだけあるものを後ろへ）
export function mergeSubs(a, b, aNewer = true) {
  const [first, second] = aNewer ? [a || [], b || []] : [b || [], a || []];
  const m = new Map();
  for (const x of [...first, ...second]) {
    const cur = m.get(x.id);
    if (!cur || (x.updatedAt || 0) > (cur.updatedAt || 0)) m.set(x.id, x);
  }
  const order = [...first.map(x => x.id), ...second.map(x => x.id).filter(id => !first.some(y => y.id === id))];
  return order.map(id => m.get(id));
}

// 今日まだ済んでいないもの（今日のタスクと、今日チェックしていない毎日のタスク）
export function undoneToday(tasks, day, now = (day && day.id) || Date.now()) {
  const checks = (day && day.checks) || {};
  return sortTasks(tasks.filter(t => isCurrent(t, now) && ((t.kind === 'today' && !t.doneAt && !t.dropped) || (t.kind === 'daily' && !checks[t.id]))));
}

// プロジェクトの、ある時刻より前の最後の％
export function pctAt(t, at) {
  let v = 0;
  for (const x of t.log || []) if (x.at <= at) v = x.pct;
  return v;
}

// 毎日のタスクが続いている日数（今日まだなら昨日から数える）
export function streak(t, days, now = Date.now()) {
  const done = new Set(days.filter(d => d.checks && d.checks[t.id]).map(d => d.id));
  let n = 0, k = keyOf(now);
  if (!done.has(k)) k = prevDay(k);
  while (done.has(k)) { n++; k = prevDay(k); }
  return n;
}
export function prevDay(key) { return dayKey(dayStart(key) - 12 * 3600000); }

// ------------------------------------------------------------ 通知の予定

// 集中を保つための声かけ（ジョッシュ・ウェイツキン『習得への情熱』の考え方から）
export const FOCUS_MSGS = [
  ['いま、ひとつのことに入れていますか', '小さな円を描くように、目の前のひとつに絞りましょう。'],
  ['緊張と回復の波', '区切りです。数分だけ立って体を動かし、深く息をしてから戻りましょう。'],
  ['進み具合を記録', 'プロジェクトの％を動かすと、次の一歩が見えます。'],
  ['結果より過程', 'いまの取り組みの質を、ひとつだけ上げてみましょう。'],
  ['スマホを置いて', 'なんとなく画面を見ていたら、ここで手放して、さっきの続きへ。'],
  ['自分のきっかけで入り直す', '決まった小さな手順（深呼吸、水を一口）で、もう一度集中に入りましょう。'],
  ['つまずいた所こそ伸びしろ', 'うまくいかない所に、少し長くとどまってみましょう。'],
  ['雑音ごと受け入れる', '周りの音や気分を追い払わず、そのまま目の前の作業に戻りましょう。'],
];

// 残っているものを短く（「A、B ほか2件」）
function restLine(rest) {
  if (!rest.length) return '';
  const names = rest.slice(0, 2).map(t => t.title).join('、');
  return rest.length > 2 ? `${names} ほか${rest.length - 2}件` : names;
}

// その日の通知の予定を作る [{id, at, title, body}]（id は 7100 台が残り時間、7200 台が集中の区切り）
export function planNotifications({ day, tasks, cfg, now = Date.now() }) {
  if (!cfg || !cfg.on || !day || !day.bedAt || day.bedAt <= now) return [];
  const out = [];
  const rest = undoneToday(tasks, day, day.id || now);
  // 今日のタスクが済んでいたら、プロジェクトの次のサブタスクを「次のひとつ」にする
  const proj = sortTasks(tasks.filter(t => t.kind === 'project' && !t.endedAt && !t.doneAt && nextSub(t)));
  const nextStep = proj.length ? `${nextSub(proj[0]).title}（${proj[0].title}）` : '';
  const restBody = rest.length ? `残り: ${restLine(rest)}` : '今日のタスクはすべて済みました。仕上げと回復の時間に。';
  const remind = [...new Set(cfg.remind || [])].sort((a, b) => b - a);
  remind.forEach((min, i) => {
    const at = day.bedAt - min * 60000;
    if (at > now + 30000) out.push({ id: 7100 + i, at, title: `就寝まで あと${fmtDur(min * 60000)}`, body: restBody });
  });
  out.push({ id: 7199, at: day.bedAt, title: '今日はここまで', body: '今日のひとことを残して、明日の自分へ渡しましょう。' });
  const step = (cfg.focus || 0) * 60000;
  if (step > 0) {
    const near = at => out.some(x => Math.abs(x.at - at) < 10 * 60000);
    const base = Number(String(day.id || '').replace(/\D/g, '')) || 0;
    for (let i = 1, at = (day.wakeAt || now) + step; at < day.bedAt - 15 * 60000 && i <= 60; i++, at += step) {
      if (at <= now + 30000 || near(at)) continue;
      const [title, body] = FOCUS_MSGS[(base + i) % FOCUS_MSGS.length];
      const next = rest.length ? rest[0].title : nextStep;
      out.push({ id: 7200 + i, at, title, body: next ? `${body}\n次のひとつ: ${next}` : body });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

// ------------------------------------------------------------ 保存

export async function loadTasks() { const v = await store.kvGet('tasks', []); return Array.isArray(v) ? v : []; }
export async function saveTasks(list) { await store.kvSet('tasks', list); emit('tasks', null); }
export async function loadDays() { const v = await store.kvGet('taskDays', []); return Array.isArray(v) ? v : []; }
export async function saveDays(list) { await store.kvSet('taskDays', list); emit('tasks', null); }
export async function getNotifyCfg() { return { ...NOTIFY_DEFAULT, ...(await store.kvGet('taskNotify', {})) }; }
export async function setNotifyCfg(cfg) { await store.kvSet('taskNotify', cfg); emit('taskNotify', cfg); }

// タスクを1件足す
export async function addTask(kind, title, key = dayKey()) {
  const now = Date.now();
  const t = { id: newId('t'), kind, title, period: periodOf(kind, key), doneAt: 0, dropped: false, pct: 0, log: [], endedAt: 0, createdAt: now, updatedAt: now };
  await saveTasks([...(await loadTasks()), t]);
  return t;
}

// タスクの一部を変える
export async function updateTask(id, fields) {
  const list = await loadTasks();
  const i = list.findIndex(t => t.id === id);
  if (i < 0) return null;
  list[i] = { ...list[i], ...fields, updatedAt: Date.now() };
  await saveTasks(list);
  return list[i];
}

// プロジェクトの進み具合を記録する（同じ日の記録は最後の値だけ残す）
export async function setProgress(id, pct) {
  const list = await loadTasks();
  const t = list.find(x => x.id === id);
  if (!t) return null;
  const now = Date.now(), k = dayKey(now);
  const log = (t.log || []).filter(x => dayKey(x.at) !== k);
  log.push({ at: now, pct });
  return updateTask(id, { pct, log: log.slice(-400), doneAt: pct >= 100 ? (t.doneAt || now) : 0 });
}

// タスクの並びを ids の順にする（order を 0,1,2… に振り直す）
export async function reorderTasks(ids) {
  const list = await loadTasks(), now = Date.now();
  ids.forEach((id, i) => { const t = list.find(x => x.id === id); if (t && t.order !== i) { t.order = i; t.updatedAt = now; } });
  await saveTasks(list);
}

// サブタスクの並びを変えて保存する（fn は配列を受け取って新しい配列を返す）
async function editSubs(pid, fn) {
  const list = await loadTasks(), t = list.find(x => x.id === pid);
  if (!t) return null;
  t.subs = fn([...(t.subs || [])]);
  t.updatedAt = Date.now();
  await saveTasks(list);
  return t;
}

// サブタスクを足す（後ろに）
export async function addSub(pid, title) {
  const now = Date.now();
  return editSubs(pid, subs => [...subs, { id: newId('s'), title, doneAt: 0, createdAt: now, updatedAt: now }]);
}

// サブタスクの一部を変える
export async function updateSub(pid, sid, fields) {
  return editSubs(pid, subs => subs.map(x => (x.id === sid ? { ...x, ...fields, updatedAt: Date.now() } : x)));
}

// サブタスクを消す（印を残して、ほかの端末にも消えたことを伝える）
export async function removeSub(pid, sid) {
  return editSubs(pid, subs => subs.map(x => (x.id === sid ? { id: x.id, title: x.title, deleted: true, updatedAt: Date.now() } : x)));
}

// サブタスクを1つ上（dir=-1）か下（dir=1）へ。消したものは飛ばして、見えている並びで動かす
export async function moveSub(pid, sid, dir) {
  return editSubs(pid, subs => {
    const live = subs.filter(x => !x.deleted).map(x => x.id);
    const ids = moveInOrder(live, sid, dir), byId = new Map(subs.map(x => [x.id, x]));
    return [...ids.map(id => byId.get(id)), ...subs.filter(x => x.deleted)];
  });
}

// サブタスクを今日のタスクにする（今日のタスクを済ませると、サブタスクも済みになる）
export async function subToToday(pid, sid, key = dayKey()) {
  const tasks = await loadTasks(), t = tasks.find(x => x.id === pid), sub = t && liveSubs(t).find(x => x.id === sid);
  if (!sub) return null;
  const dup = tasks.find(x => x.kind === 'today' && x.link && x.link.sid === sid && x.period === periodOf('today', key) && !x.dropped);
  if (dup) return dup;
  const now = Date.now();
  const n = { id: newId('t'), kind: 'today', title: sub.title, tags: [], period: periodOf('today', key), doneAt: 0, dropped: false, pct: 0, log: [], link: { pid, sid }, endedAt: 0, createdAt: now, updatedAt: now };
  await saveTasks([...tasks, n]);
  return n;
}

// タスクを消す（ほかの端末にも伝わるよう記録する）
export async function deleteTask(id) {
  await markDeleted(id);
  await saveTasks((await loadTasks()).filter(t => t.id !== id));
}

// 1日の記録を読む（なければ空の記録）
// 「今日を始める」ときの日のキー（朝4時前でも、前の日がもう終わっていれば今の日付で始める）
export function startKeyFor(days, now = Date.now()) {
  const k = dayKey(now), d = (days || []).find(x => x.id === k);
  return d && d.bedAt && d.bedAt <= now ? ymd(new Date(now)) : k;
}

// いま続いている「1日」のキー
export async function activeDayKey(now = Date.now()) { return currentDayKey(await loadDays(), now); }

export async function getDay(key = dayKey()) {
  return (await loadDays()).find(d => d.id === key) || { id: key, wakeAt: 0, bedAt: 0, checks: {}, note: '', updatedAt: 0 };
}

// 1日の記録の一部を変える
export async function updateDay(key, fields) {
  const list = await loadDays();
  const i = list.findIndex(d => d.id === key);
  const cur = i >= 0 ? list[i] : { id: key, wakeAt: 0, bedAt: 0, checks: {}, note: '' };
  const next = { ...cur, ...fields, updatedAt: Date.now() };
  if (i >= 0) list[i] = next; else list.push(next);
  await saveDays(list);
  return next;
}
