// 週の見直し（#tasks/week）: 止まっているプロジェクトを順に見て、続ける・休ませる・やめる・次の一手を書く、を選ぶ
import { esc, toast, goto } from '../util.js';
import { loadTasks, loadDays, updateDay, updateTask, addSub, activeDayKey, addDays, dayLabel, dailyRate, isStale, lastMoved, nextSub, pctByDay, fmtDur, sortTasks } from '../tasks.js';

export async function renderWeek(root) {
  const now = Date.now(), key = await activeDayKey(now), tasks = await loadTasks(), days = await loadDays();
  const again = () => renderWeek(root);
  const from = addDays(key, -6), week = days.filter(d => d.id >= from && d.id <= key).sort((a, b) => (a.id < b.id ? -1 : 1));
  const pj = sortTasks(tasks.filter(t => t.kind === 'project' && !t.endedAt));
  const stale = pj.filter(t => isStale(t, now)), paused = pj.filter(t => t.paused), moving = pj.filter(t => !t.paused && !isStale(t, now));
  const todays = tasks.filter(t => t.kind === 'today' && !t.dropped && t.period >= from && t.period <= key);
  const focusMin = week.reduce((n, d) => n + (d.focus || []).reduce((m, x) => m + x.min, 0), 0);
  const daily = sortTasks(tasks.filter(t => t.kind === 'daily' && !t.endedAt));
  const ago = t => Math.floor((now - lastMoved(t)) / 86400000);
  const x = stale[0];
  root.innerHTML = `<div class="wrap">
    <header class="top"><h1>週の見直し</h1><a class="b small linkb" href="#tasks">今日へ</a></header>
    <h2>この7日</h2>
    <p>今日のタスク ${todays.filter(t => t.doneAt).length}/${todays.length}${focusMin ? `・集中 ${fmtDur(focusMin * 60000)}` : ''}</p>
    ${daily.length ? `<ul class="tl">${daily.map(t => { const r = dailyRate(t, days, key, 7); return `<li class="hrow"><span>${esc(t.title)}</span><span class="sub">${r.total ? `${r.total}日中${r.done}日` : 'これから'}</span></li>`; }).join('')}</ul>` : ''}
    ${week.some(d => d.note) ? `<details class="fold"><summary>ジャーナリングを読み返す</summary>${week.filter(d => d.note).map(d => `<p class="dnote"><span class="sub">${dayLabel(d.id)}</span><br>${esc(d.note)}</p>`).join('')}</details>` : ''}
    <h2>止まっているプロジェクト <span class="sub">${stale.length ? `あと${stale.length}件` : ''}</span></h2>
    ${x ? `<div class="card weekcard" data-id="${esc(x.id)}"><strong>${esc(x.title)}</strong> <span class="sub">${x.pct || 0}%・${ago(x)}日動いていません</span>
      ${nextSub(x) ? `<p>次の一歩: ${esc(nextSub(x).title)}</p>` : ''}
      <form class="addrow" id="wNext"><input type="text" placeholder="${nextSub(x) ? 'もっと小さな次の一歩' : '次の一歩（30分で終わるくらい）'}" aria-label="次の一歩" autocomplete="off"><button class="b small">書く</button></form>
      <div class="btns"><button class="b small pri" data-w="keep">このまま続ける</button><button class="b small" data-w="pause">休ませる</button><button class="b small" data-w="end">やめる</button></div></div>`
      : '<p class="sub">7日以上止まっているものはありません。</p>'}
    ${moving.length ? `<h2>動いているプロジェクト</h2><ul class="tl">${moving.map(t => { const d = (t.pct || 0) - pctByDay(t, addDays(key, -7), days); return `<li class="hrow"><span>${esc(t.title)}</span><span class="sub">${t.pct || 0}%（7日で ${d >= 0 ? '+' : ''}${d}%）</span></li>`; }).join('')}</ul>` : ''}
    ${paused.length ? `<h2>休ませているもの</h2><ul class="tl">${paused.map(t => `<li class="trow"><span>${esc(t.title)}</span><button class="b small" data-resume="${esc(t.id)}">再開する</button></li>`).join('')}</ul>` : ''}
    <div class="btns" style="margin-top:20px"><button class="b pri" id="wDone">見直しを終える</button></div>
  </div>`;
  root.querySelectorAll('[data-w]').forEach(b => b.addEventListener('click', async () => {
    const was = { reviewedAt: x.reviewedAt || 0, paused: !!x.paused, endedAt: 0 }, at = Date.now();
    await updateTask(x.id, { keep: { reviewedAt: at }, pause: { paused: true, reviewedAt: at }, end: { endedAt: at } }[b.dataset.w]);
    toast({ keep: `「${x.title}」を続けます`, pause: `「${x.title}」を休ませました`, end: `「${x.title}」をやめました` }[b.dataset.w], { label: '元に戻す', fn: async () => { await updateTask(x.id, was); again(); } });
    again();
  }));
  const f = root.querySelector('#wNext');
  if (f) f.addEventListener('submit', async e => {
    e.preventDefault();
    const v = f.querySelector('input').value.trim();
    if (!v) return;
    // 書いたものを、まだのサブタスクの先頭に置く
    await addSub(x.id, v, true);
    await updateTask(x.id, { reviewedAt: Date.now() });
    toast('次の一歩を書きました'); again();
  });
  root.querySelectorAll('[data-resume]').forEach(b => b.addEventListener('click', async () => { await updateTask(b.dataset.resume, { paused: false, reviewedAt: Date.now() }); again(); }));
  root.querySelector('#wDone').addEventListener('click', async () => { await updateDay(key, { weekReviewAt: Date.now() }); toast('おつかれさまでした。次は7日後に'); goto('#tasks'); });
}
