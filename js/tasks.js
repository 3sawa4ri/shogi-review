// タスク管理のデータと、画面や通信を使わない計算（日付の区切り・残り時間・通知の予定）
// 端末内の kv に保存する（同期とバックアップにも入る）
//   tasks     タスクの配列 {id, kind, title, tags:[タグ], order:並び順, period, doneAt, dropped, pct, log:[{at, pct}], subs, link, endedAt, createdAt, updatedAt}
//             subs: プロジェクトのサブタスク [{id, title, doneAt, deleted, createdAt, updatedAt}]（配列の順が並び順。消したものは deleted で残し、同期で消えたことを伝える）
//             link: サブタスクから「今日へ」送った今日のタスクにだけ付く {pid: プロジェクトのid, sid: サブタスクのid}
//             est: 見積もりの分 / due: 締切 'YYYY-MM-DD' / cue: きっかけ（いつ・どこで） / carries: 「今日へ」などで繰り越した回数（どれも任意）
//             was: 繰り越す前の日 ['YYYY-MM-DD']（今日のタスクだけ。振り返りで「その日に決めたこと」を出すため）
//             skipWork: 毎日のタスクを勤務の日は休む / paused: 休ませているプロジェクト / reviewedAt: 週の見直しで「続ける」を選んだ日時
//             kind: today（今日）/ daily（毎日）/ month（今月）/ year（今年）/ project（続けるもの。進み具合を％で）
//             period: today は 'YYYY-MM-DD'（先の日付なら「やる日」を決めたもので、その日になると今日に出る）、month は 'YYYY-MM'、year は 'YYYY'（daily と project はなし）
//   taskDays  1日の記録の配列 {id:'YYYY-MM-DD', wakeAt, bedAt, checks:{毎日のタスクのid: 日時}, note, updatedAt}
//             bedAt は決めた就寝の時刻（予定）、sleptAt は実際に寝た時刻（次の日の始めか、振り返りで入れる。なければ bedAt で代える）
//             note: ジャーナリング
//             work: 勤務の日 / question・answer・answeredAt: 夜に書いた問いと、翌朝の答え / weekReviewAt: 週の見直しをした日時
//             focus: 集中した記録 [{at: 始めた日時, min: 分, ref, title}]
//   taskFocus いま集中しているもの（この端末だけ） {ref, title, startAt, min} または null
//   taskSnooze 「30分あとで」にした通知（この端末だけ） [{at, ref, title}]
//   ref は、タスクなら 't:タスクのid'、サブタスクなら 's:プロジェクトのid:サブタスクのid'
//   taskNotify 通知の設定（この端末だけ。同期しない） {on, v:2, remind:[就寝の何分前。0は就寝の時刻], check:朝と夕の声かけ, focus:集中する長さの分, bed:'HH:MM'}
import { store, newId, emit, markDeleted } from './store.js';

export const KINDS = { today: '今日', daily: '毎日', month: '今月', year: '今年', project: 'プロジェクト' };
// 1日の区切り（夜ふかししても、この時刻までは前の日として扱う）
export const DAY_START_HOUR = 4;
export const NOTIFY_DEFAULT = { on: false, v: 2, remind: [60], check: true, focus: 50, bed: '23:30' };
export const REMIND_CHOICES = [180, 120, 60, 30, 15, 0];
export const FOCUS_CHOICES = [25, 50, 90];
export const EST_CHOICES = [0, 15, 30, 45, 60, 90, 120, 180, 240];
// これだけ繰り越したら、割る・日を決める・やめるを選んでもらう
export const CARRY_LIMIT = 3;
// これだけ動いていないプロジェクトは、週の見直しに出す
export const STALE_DAYS = 7;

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

// 'YYYY-MM-DD' の n 日あと（n は負でもよい）
export function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return ymd(new Date(y, m - 1, d + n));
}

// a から b までの日数
export function daysBetween(a, b) { return Math.round((dayStart(b) - dayStart(a)) / 86400000); }

// 名前の先頭の「30分 」を見積もりとして読む {title, est}
export function parseEst(text) {
  const s = String(text || '').trim(), m = s.match(/^([0-9０-９]{1,3})分[\s　]+(\S.*)$/);
  if (!m) return { title: s, est: 0 };
  const est = Number(m[1].replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)));
  return { title: m[2], est };
}

// その日に休みになっている毎日のタスクか（勤務の日は休むもの）
export function restsOn(t, day) { return !!(t.kind === 'daily' && t.skipWork && day && day.work); }

// 今日の見積もりの合計（まだのものだけ）{min: 分, none: 見積もりのない件数}
export function planLoad(tasks, day) {
  const l = undoneToday(tasks, day);
  return { min: l.reduce((n, t) => n + (t.est || 0), 0), none: l.filter(t => !t.est).length };
}

// やる日を決めた、これからのタスク（日の近い順）
export function upcoming(tasks, key) {
  return sortTasks(tasks.filter(t => t.kind === 'today' && t.period > key && !t.doneAt && !t.dropped)).sort((a, b) => (a.period < b.period ? -1 : a.period > b.period ? 1 : 0));
}

// 締切が3日以内か過ぎていて、今日のタスクに出ていないもの
export function dueSoon(tasks, key) {
  return tasks.filter(t => t.due && !t.doneAt && !t.dropped && !t.endedAt && t.due <= addDays(key, 3) && !(t.kind === 'today' && t.period <= key))
    .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0));
}

// 毎日のタスクの、直近 n 日のうちできた日 {done, total}（作る前の日・休みの日・まだ終わっていない今日は数えない）
export function dailyRate(t, days, key, n = 14) {
  const byId = new Map(days.map(d => [d.id, d])), from = t.createdAt ? currentDayKey(days, t.createdAt) : '';
  let done = 0, total = 0;
  for (let i = 0, k = key; i < n && k >= from; i++, k = prevDay(k)) {
    const d = byId.get(k), on = !!(d && d.checks && d.checks[t.id]);
    if (!on && (k === key || restsOn(t, d))) continue;
    total++; if (on) done++;
  }
  return { done, total };
}

// プロジェクトが最後に動いた日時（％・サブタスク・見直し・作った日のうち、いちばん新しいもの）
export function lastMoved(t) {
  return Math.max(t.createdAt || 0, t.reviewedAt || 0, ...(t.log || []).map(x => x.at), ...liveSubs(t).map(x => x.doneAt || 0));
}

// 7日以上動いていないプロジェクトか（休ませているもの・終えたものは除く）
export function isStale(t, now = Date.now()) {
  return t.kind === 'project' && !t.endedAt && !t.paused && !((t.pct || 0) >= 100) && now - lastMoved(t) >= STALE_DAYS * 86400000;
}

// 週の見直しをすすめる時期か（プロジェクトがあり、前の見直しか使い始めから7日たった）
export function weekDue(tasks, days, now = Date.now()) {
  const pj = tasks.filter(t => t.kind === 'project' && !t.endedAt);
  if (!pj.length) return false;
  const last = Math.max(0, ...days.map(d => d.weekReviewAt || 0)) || Math.min(...pj.map(t => t.createdAt || now));
  return now - last >= STALE_DAYS * 86400000;
}

// 今朝はじめに向き合う問い（直近3日のうち、いちばん新しい記録に書かれた、まだ答えていないもの）
export function openQuestion(days, key) {
  const l = days.filter(d => d.id < key && d.id >= addDays(key, -3) && d.question).sort((a, b) => (a.id < b.id ? 1 : -1));
  return l.length && !l[0].answeredAt ? l[0] : null;
}

// 次のひとつ（今日のまだのもの、なければプロジェクトの次のサブタスク）{ref, title, est, from}
export function nextUp(tasks, day) {
  const t = undoneToday(tasks, day)[0];
  if (t) return { ref: `t:${t.id}`, title: t.title, est: t.est || 0, from: '' };
  const p = sortTasks(tasks.filter(x => x.kind === 'project' && !x.endedAt && !x.doneAt && !x.paused && nextSub(x)))[0];
  if (!p) return null;
  const s = nextSub(p);
  return { ref: `s:${p.id}:${s.id}`, title: s.title, est: s.est || 0, from: p.title };
}

// ref が指すもの {title, est, done}（消えていれば null）
export function findRef(tasks, day, ref) {
  const [k, id, sid] = String(ref || '').split(':'), t = tasks.find(x => x.id === id);
  if (!t) return null;
  if (k === 's') { const s = liveSubs(t).find(x => x.id === sid); return s ? { title: s.title, est: s.est || 0, done: !!s.doneAt } : null; }
  return { title: t.title, est: t.est || 0, done: t.kind === 'daily' ? !!(day && day.checks && day.checks[t.id]) : !!t.doneAt || !!t.dropped };
}

// 今日まだ済んでいないもの（今日のタスクと、今日チェックしていない毎日のタスク）
export function undoneToday(tasks, day, now = (day && day.id) || Date.now()) {
  const checks = (day && day.checks) || {};
  return sortTasks(tasks.filter(t => isCurrent(t, now) && ((t.kind === 'today' && !t.doneAt && !t.dropped) || (t.kind === 'daily' && !checks[t.id] && !restsOn(t, day)))));
}

// プロジェクトの、ある「1日」の終わりまでの最後の％（泊まり勤務で朝4時を越えた分も、その日に数える）
export function pctByDay(t, key, days) {
  let v = 0;
  for (const x of t.log || []) if (currentDayKey(days, x.at) <= key) v = x.pct;
  return v;
}

// 前の日
export function prevDay(key) { return dayKey(dayStart(key) - 12 * 3600000); }

// ------------------------------------------------------------ 振り返り

// これより長い眠りは、間の記録が抜けたものとみなす
export const SLEEP_MAX = 16 * 3600000;

// 寝た時刻（入れていなければ、決めた就寝の時刻）
export const sleptOf = d => (d && (d.sleptAt || d.bedAt)) || 0;

// その日の起床の前の眠り {from, to, ms, planned: 寝た時刻が予定のままか}（記録が足りなければ null）
export function sleepBefore(days, key) {
  const d = days.find(x => x.id === key);
  if (!d || !d.wakeAt) return null;
  const p = days.filter(x => x.id < key && sleptOf(x)).sort((a, b) => (a.id < b.id ? 1 : -1))[0], from = sleptOf(p), ms = d.wakeAt - from;
  return from && ms > 0 && ms <= SLEEP_MAX ? { from, to: d.wakeAt, ms, planned: !p.sleptAt } : null;
}

// 今日を始めるときに、寝た時刻をたずねる前の日（2日前まで。もう入れてあれば null）
export function lastNight(days, key, now = Date.now()) {
  const p = days.filter(d => d.id < key && d.id >= addDays(key, -2) && d.bedAt).sort((a, b) => (a.id < b.id ? 1 : -1))[0];
  return p && !p.sleptAt && p.bedAt <= now ? p : null;
}

// その日に決めたタスクと、どこまでできたか {items: [{title, kind, state, from}], done, total}
// state: done（できた）/ open（まだ・できなかった）/ carried（次の日へ繰り越した）/ dropped（やめた。数に入れない）
export function dayPlan(tasks, days, key) {
  const d = days.find(x => x.id === key), checks = (d && d.checks) || {}, dayOf = at => currentDayKey(days, at);
  const items = [];
  for (const t of sortTasks(tasks.filter(x => x.kind === 'today' || x.was))) {
    const later = (t.was || []).includes(key) && !(t.kind === 'today' && t.period === key);
    if (!later && !(t.kind === 'today' && t.period === key)) continue;
    const p = t.link && tasks.find(x => x.id === t.link.pid);
    items.push({ title: t.title, kind: 'today', state: later ? 'carried' : t.doneAt ? 'done' : t.dropped ? 'dropped' : 'open', from: p ? p.title : '' });
  }
  for (const t of sortTasks(tasks.filter(x => x.kind === 'daily'))) {
    const on = !!checks[t.id];
    if (!on && (!d || restsOn(t, d) || (t.createdAt && dayOf(t.createdAt) > key) || (t.endedAt && dayOf(t.endedAt) <= key))) continue;
    items.push({ title: t.title, kind: 'daily', state: on ? 'done' : 'open', from: '' });
  }
  for (const id of Object.keys(checks)) if (!tasks.some(t => t.id === id)) items.push({ title: '（消したタスク）', kind: 'daily', state: 'done', from: '' });
  const n = items.filter(x => x.state !== 'dropped');
  return { items, done: n.filter(x => x.state === 'done').length, total: n.length };
}

// 振り返りに出す日（新しい順）: 記録のある日と、タスクを決めた日・終えた日。先の日は出さない
export function logDays(tasks, days, today) {
  const dayOf = at => currentDayKey(days, at), s = new Set([today, ...days.map(d => d.id)]);
  for (const t of tasks) {
    if (t.kind === 'today') s.add(t.period);
    for (const k of t.was || []) s.add(k);
    for (const at of [t.doneAt, ...(t.log || []).map(x => x.at), ...liveSubs(t).map(x => x.doneAt)]) if (at) s.add(dayOf(at));
  }
  return [...s].filter(k => k && k <= today).sort().reverse();
}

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

// 通知の予定を作る [{id, at, title, body, ref}]。ref があるものには「済み」「30分あとで」を付ける
// id: 7100台＝就寝の前（7199は就寝の時刻）、7190＝朝、7191＝夕、7250台＝「30分あとで」、7260＝集中の終わり
export function planNotifications({ day, tasks, cfg, now = Date.now(), focus = null, snoozes = [] }) {
  if (!cfg || !cfg.on) return [];
  const out = [];
  const end = focus ? focus.startAt + focus.min * 60000 : 0;
  const next = nextUp(tasks, day), nextLine = next ? `次のひとつ: ${next.title}${next.from ? `（${next.from}）` : ''}` : '';
  const ref = next ? next.ref : '';
  if (end > now) out.push({ id: 7260, at: end, title: `${focus.min}分の区切りです`, body: `${focus.title}\n数分だけ立って体を動かし、深く息をしてから戻りましょう。`, ref: focus.ref });
  snoozes.filter(x => { const f = findRef(tasks, day, x.ref); return x.at > now && f && !f.done; }).slice(0, 8).forEach((x, i) => {
    out.push({ id: 7250 + i, at: x.at, title: '30分たちました', body: `次のひとつ: ${x.title}`, ref: x.ref });
  });
  if (!day || !day.bedAt || day.bedAt <= now) return out.sort((a, b) => a.at - b.at);
  const rest = undoneToday(tasks, day, day.id || now);
  const restBody = rest.length ? `残り: ${restLine(rest)}` : '今日のタスクはすべて済みました。仕上げと回復の時間に。';
  const remind = [...new Set(cfg.remind || [])].sort((a, b) => b - a), before = [];
  remind.forEach((min, i) => {
    const at = day.bedAt - min * 60000;
    if (min) before.push(at);
    if (!min) out.push({ id: 7199, at, title: '今日はここまで', body: 'ジャーナリングを残して、明日の自分へ渡しましょう。', ref: '' });
    else if (at > now + 30000) out.push({ id: 7100 + i, at, title: `就寝まで あと${fmtDur(min * 60000)}`, body: restBody, ref: rest.length ? ref : '' });
  });
  if (cfg.check && day.wakeAt) {
    // 朝は起床の1時間後、夕は起きている時間の3分の2。集中している間と、就寝前の知らせの近くでは出さない
    const base = Number(String(day.id || '').replace(/\D/g, '')) || 0, [title, body] = FOCUS_MSGS[base % FOCUS_MSGS.length];
    const quiet = at => at <= now + 30000 || (focus && at >= focus.startAt && at <= end) || before.some(x => Math.abs(x - at) < 30 * 60000);
    const morning = day.wakeAt + 3600000, evening = day.wakeAt + Math.round((day.bedAt - day.wakeAt) * 2 / 3 / 60000) * 60000;
    if (!quiet(morning) && morning < evening - 3600000) out.push({ id: 7190, at: morning, title: '最初のひとつから', body: nextLine || '今日やることを、ひとつだけ書き出しましょう。', ref });
    if (!quiet(evening) && evening < day.bedAt) out.push({ id: 7191, at: evening, title, body: nextLine ? `${body}\n${nextLine}` : body, ref });
  }
  return out.sort((a, b) => a.at - b.at);
}

// 保存してある通知の設定を、いまの形にそろえる（前の形: 集中の区切りが一日じゅう鳴っていた）
export function normalizeCfg(raw) {
  const c = { ...NOTIFY_DEFAULT, ...(raw || {}) };
  if (!raw || raw.v === 2) return c;
  // 前の初期設定のままなら新しい初期設定に、選び直していた人はその選び方（と就寝の時刻）を残す
  const r = [...(raw.remind || [])].sort((a, b) => b - a);
  c.remind = !raw.remind || r.join() === '120,60,30' ? NOTIFY_DEFAULT.remind : [...r, 0];
  c.focus = FOCUS_CHOICES.includes(raw.focus) ? raw.focus : NOTIFY_DEFAULT.focus;
  c.v = 2;
  return c;
}

// ------------------------------------------------------------ 保存

export async function loadTasks() { const v = await store.kvGet('tasks', []); return Array.isArray(v) ? v : []; }
export async function saveTasks(list) { await store.kvSet('tasks', list); emit('tasks', null); }
export async function loadDays() { const v = await store.kvGet('taskDays', []); return Array.isArray(v) ? v : []; }
export async function saveDays(list) { await store.kvSet('taskDays', list); emit('tasks', null); }
export async function getNotifyCfg() { return normalizeCfg(await store.kvGet('taskNotify', null)); }
export async function setNotifyCfg(cfg) { await store.kvSet('taskNotify', cfg); emit('taskNotify', cfg); }

// タスクを1件足す（key はその日。先の日を渡すと「やる日」になる）
export async function addTask(kind, text, key = dayKey()) {
  const now = Date.now(), { title, est } = parseEst(text);
  const t = { id: newId('t'), kind, title, est: kind === 'project' ? 0 : est, period: periodOf(kind, key), doneAt: 0, dropped: false, pct: 0, log: [], endedAt: 0, createdAt: now, updatedAt: now };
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
  const now = Date.now(), days = await loadDays(), k = currentDayKey(days, now);
  const log = (t.log || []).filter(x => currentDayKey(days, x.at) !== k);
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

// サブタスクを足す（ふだんは後ろに。first なら、まだのものの先頭に）
export async function addSub(pid, text, first = false) {
  const now = Date.now(), { title, est } = parseEst(text);
  const x = { id: newId('s'), title, est, doneAt: 0, createdAt: now, updatedAt: now };
  return editSubs(pid, subs => { const i = first ? subs.findIndex(y => !y.deleted && !y.doneAt) : -1; subs.splice(i < 0 ? subs.length : i, 0, x); return subs; });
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

// サブタスクの並びを ids の順にする
export async function reorderSubs(pid, ids) {
  return editSubs(pid, subs => [...ids.map(id => subs.find(x => x.id === id)).filter(Boolean), ...subs.filter(x => !ids.includes(x.id))]);
}

// サブタスクを今日のタスクにする（今日のタスクを済ませると、サブタスクも済みになる）
export async function subToToday(pid, sid, key = dayKey()) {
  const tasks = await loadTasks(), t = tasks.find(x => x.id === pid), sub = t && liveSubs(t).find(x => x.id === sid);
  if (!sub) return null;
  const dup = tasks.find(x => x.kind === 'today' && x.link && x.link.sid === sid && !x.dropped && !x.doneAt);
  if (dup) return dup.period === key ? dup : carryTo(dup.id, key);
  const now = Date.now();
  const n = { id: newId('t'), kind: 'today', title: sub.title, est: sub.est || 0, tags: [], period: periodOf('today', key), doneAt: 0, dropped: false, pct: 0, log: [], link: { pid, sid }, endedAt: 0, createdAt: now, updatedAt: now };
  await saveTasks([...tasks, n]);
  return n;
}

// 繰り越す前の日に、いまの日を足す
const wasWith = t => [...new Set([...(t.was || []), t.period])].slice(-60);

// タスクを今の区切り（か、決めた日）へ移す。前のやり残しなら、繰り越した回数を1つ増やす
export async function carryTo(id, key, today = key) {
  const t = (await loadTasks()).find(x => x.id === id);
  if (!t) return null;
  const late = t.period < periodOf(t.kind, today);
  return updateTask(id, { period: periodOf(t.kind, key), carries: (t.carries || 0) + (late ? 1 : 0), ...(late && t.kind === 'today' ? { was: wasWith(t) } : {}) });
}

// 何度も繰り越したタスクを小さく割る: 最初の一歩を今日のタスクにする
// プロジェクトから来たものは、そのプロジェクトのサブタスクとして前に差し込む。ほかは、もとのタスクをプロジェクトに変えてその下に置く
export async function splitTask(id, text, key) {
  const t = (await loadTasks()).find(x => x.id === id), first = parseEst(text);
  if (!t || !first.title) return null;
  const now = Date.now(), sub = { id: newId('s'), title: first.title, est: first.est, doneAt: 0, createdAt: now, updatedAt: now };
  let pid = t.id;
  const parent = t.link && (await loadTasks()).find(x => x.id === t.link.pid && !x.endedAt);
  if (parent) {
    pid = parent.id;
    await editSubs(pid, subs => { const i = subs.findIndex(x => x.id === t.link.sid); subs.splice(i < 0 ? subs.length : i, 0, sub); return subs; });
    await updateTask(t.id, { dropped: true });
  } else await updateTask(t.id, { kind: 'project', period: '', ...(t.kind === 'today' ? { was: wasWith(t) } : {}), est: 0, carries: 0, link: null, subs: [sub], reviewedAt: now });
  return subToToday(pid, sub.id, key);
}

// ref が指すものを済みにする（on が false なら、まだに戻す）。サブタスクと、そこから送った今日のタスクは一緒に動かす
export async function completeRef(ref, key, on = true) {
  const [k, id, sid] = String(ref || '').split(':'), doneAt = on ? Date.now() : 0;
  const t = (await loadTasks()).find(x => x.id === id);
  if (!t) return false;
  if (k === 's') {
    await updateSub(id, sid, { doneAt });
    for (const x of (await loadTasks()).filter(x => x.kind === 'today' && x.link && x.link.sid === sid && !x.dropped && (on ? !x.doneAt : x.period === key))) await updateTask(x.id, { doneAt });
  } else if (t.kind === 'daily') {
    const checks = { ...((await getDay(key)).checks || {}) };
    if (on) checks[id] = doneAt; else delete checks[id];
    await updateDay(key, { checks });
  } else {
    await updateTask(id, { doneAt });
    if (t.link) await updateSub(t.link.pid, t.link.sid, { doneAt });
  }
  return true;
}

// ------------------------------------------------------------ 集中

export async function getFocus() { return store.kvGet('taskFocus', null); }

// 集中を始める（前の集中が残っていれば、先に記録する）
export async function startFocus(ref, title, min) {
  await endFocus();
  await store.kvSet('taskFocus', { ref, title, min, startAt: Date.now() });
  emit('taskNotify', null);
}

// 集中を終えて、かかった分をその日の記録に残す（1分に満たなければ残さない）。残した分を返す
export async function endFocus() {
  const f = await getFocus();
  if (!f) return 0;
  await store.kvSet('taskFocus', null);
  const min = Math.min(f.min, Math.round((Date.now() - f.startAt) / 60000));
  if (min >= 1) {
    const key = currentDayKey(await loadDays(), f.startAt);
    await updateDay(key, { focus: [...((await getDay(key)).focus || []), { at: f.startAt, min, ref: f.ref, title: f.title }] });
  }
  emit('taskNotify', null);
  return min;
}

// 「30分あとで」を入れる（過ぎたものは片づける）
export async function getSnoozes() { const v = await store.kvGet('taskSnooze', []); return Array.isArray(v) ? v : []; }
export async function snooze(ref, title, min = 30) {
  const now = Date.now();
  await store.kvSet('taskSnooze', [...(await getSnoozes()).filter(x => x.at > now && x.ref !== ref), { at: now + min * 60000, ref, title }]);
  emit('taskNotify', null);
}

// タスクを消す（ほかの端末にも伝わるよう記録する）
export async function deleteTask(id) {
  await markDeleted(id);
  await saveTasks((await loadTasks()).filter(t => t.id !== id));
}

// 消したタスクを元に戻す（消した記録より新しくして、同期でも残るようにする）
export async function restoreTask(t) {
  await saveTasks([...(await loadTasks()).filter(x => x.id !== t.id), { ...t, updatedAt: Date.now() + 1 }]);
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
