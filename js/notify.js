// タスク管理の通知（朝と夕の声かけ・就寝までの残り時間・集中の終わり）
// 「次のひとつ」がある通知には「済み」「30分あとで」のボタンを付ける（Windows 版は通知にボタンを付けられないので、押すとタスクの画面を開くだけ）
// - Android アプリ版: 端末の予約通知（アプリを閉じていても届く）。Capacitor の LocalNotifications を使う
// - Windows 版・Web 版: アプリ（ページ）を開いている間だけ、時刻になったら通知を出す
import { onChange } from './store.js';
import { loadTasks, getDay, getNotifyCfg, planNotifications, activeDayKey, completeRef, snooze, getFocus, getSnoozes, findRef, endFocus } from './tasks.js';
import { toast, goto } from './util.js';

const inAndroid = !!(globalThis.Capacitor && globalThis.Capacitor.isNativePlatform && globalThis.Capacitor.isNativePlatform());
const LN = 'LocalNotifications';
const native = (method, opts = {}) => self.Capacitor.nativePromise(LN, method, opts);
let timers = [];
const ACTIONS = [{ id: 'done', title: '済み' }, { id: 'later', title: '30分あとで' }];

// 通知を出してよいか、利用者に尋ねる（許可されたら true）
export async function askPermission() {
  try {
    if (inAndroid) { const r = await native('requestPermissions'); return r && r.display === 'granted'; }
    if (!('Notification' in globalThis)) return false;
    if (Notification.permission === 'granted') return true;
    return (await Notification.requestPermission()) === 'granted';
  } catch (e) { console.warn(e); return false; }
}

// 通知をひとつ、すぐに出す（Windows 版・Web 版）
async function showNow(n) {
  if (!('Notification' in globalThis) || Notification.permission !== 'granted') return;
  const opt = { body: n.body, icon: 'icons/icon-192.png', tag: 'waitzkin-' + n.id, data: { ref: n.ref || '' } };
  try {
    if (!globalThis.desktopApp && 'serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) { await reg.showNotification(n.title, n.ref ? { ...opt, actions: ACTIONS.map(a => ({ action: a.id, title: a.title })) } : opt); return; }
    }
    const x = new Notification(n.title, opt);
    x.onclick = () => { try { window.focus(); } catch (e) { /* 何もしない */ } location.hash = '#tasks'; x.close(); };
  } catch (e) { console.warn('通知を出せませんでした', e); }
}

// 予定の通知を入れ直す（前の予定は消す）
export async function applyPlan(list) {
  timers.forEach(clearTimeout); timers = [];
  if (inAndroid) {
    try {
      const p = await native('getPending');
      const old = ((p && p.notifications) || []).filter(n => n.id >= 7100 && n.id < 7300).map(n => ({ id: n.id }));
      if (old.length) await native('cancel', { notifications: old });
      if (!list.length) return;
      await native('schedule', {
        notifications: list.map(n => ({
          id: n.id, title: n.title, body: n.body, largeBody: n.body,
          schedule: { at: new Date(n.at).toISOString(), allowWhileIdle: true },
          isExactNotification: false, smallIcon: 'ic_stat_waitzkin', iconColor: '#606b35',
          ...(n.ref ? { actionTypeId: 'task', extra: { ref: n.ref } } : {}),
        })),
      });
    } catch (e) { console.warn('通知の予約に失敗', e); }
    return;
  }
  const now = Date.now();
  for (const n of list) if (n.at > now) timers.push(setTimeout(() => showNow(n), Math.min(n.at - now, 2 ** 31 - 1)));
}

// 今の記録と設定から、今日の通知を入れ直す
export async function reschedule() {
  const cfg = await getNotifyCfg();
  const plan = planNotifications({ day: await getDay(await activeDayKey()), tasks: await loadTasks(), cfg, focus: await getFocus(), snoozes: await getSnoozes() });
  await applyPlan(plan);
  return plan;
}

// 試しにすぐ1つ出す（届くか確かめる用）
export async function testNotify() {
  const n = { id: 7299, at: Date.now() + 3000, title: 'Waitzkin', body: '通知はこのように届きます。' };
  if (inAndroid) {
    try {
      await native('schedule', { notifications: [{ id: n.id, title: n.title, body: n.body, schedule: { at: new Date(n.at).toISOString(), allowWhileIdle: true }, isExactNotification: false, smallIcon: 'ic_stat_waitzkin', iconColor: '#606b35' }] });
      return true;
    } catch (e) { console.warn(e); return false; }
  }
  if (!('Notification' in globalThis) || Notification.permission !== 'granted') return false;
  setTimeout(() => showNow(n), 3000);
  return true;
}

let soon = null;
// 少し待ってから入れ直す（続けて変わったときはまとめて1回）
function rescheduleSoon(ms = 1500) { clearTimeout(soon); soon = setTimeout(() => reschedule().catch(e => console.warn(e)), ms); }

// 通知のボタンが押されたとき（done: 済みにする / later: 30分あとでもう一度 / ほか: タスクの画面を開く）
export async function handleAction(action, ref) {
  const key = await activeDayKey(), x = ref ? findRef(await loadTasks(), await getDay(key), ref) : null;
  if (action === 'done' && x) { const f = await getFocus(); if (f && f.ref === ref) await endFocus(); if (!x.done) await completeRef(ref, key); toast(`「${x.title}」を済みにしました`); }
  else if (action === 'later' && x) { await snooze(ref, x.title); toast(`30分あとに「${x.title}」をもう一度知らせます`); }
  goto('#tasks');
}

// 通知のボタンを使えるようにする
function listenActions() {
  if (inAndroid) {
    native('registerActionTypes', { types: [{ id: 'task', actions: ACTIONS }] }).catch(e => console.warn(e));
    // アプリが閉じていたときに押された分も、ここで受け取れる
    self.Capacitor.addListener(LN, 'localNotificationActionPerformed', e => {
      const n = (e && e.notification) || {};
      handleAction(e && e.actionId, (n.extra && n.extra.ref) || '').catch(err => console.warn(err));
    });
    return;
  }
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', e => {
    if (e.data && e.data.type === 'task-action') handleAction(e.data.action, e.data.ref).catch(err => console.warn(err));
  });
  // 画面が閉じていたときは、Service Worker が #tasks?do=…&ref=… で開く
  const q = new URLSearchParams((location.hash.split('?')[1]) || '');
  if (location.hash.startsWith('#tasks?') && q.get('do')) { history.replaceState(null, '', '#tasks'); handleAction(q.get('do'), q.get('ref')).catch(err => console.warn(err)); }
}

// 起動時に始める（記録・設定が変わったとき、開き直したときに入れ直す）
export function startNotify() {
  try { listenActions(); } catch (e) { console.warn(e); }
  onChange(kind => { if (kind === 'tasks' || kind === 'taskNotify' || kind === 'synced') rescheduleSoon(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') rescheduleSoon(500); });
  rescheduleSoon(2000);
}
