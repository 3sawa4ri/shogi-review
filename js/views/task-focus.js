// 集中の画面（#tasks/focus）: ひとつのタスク名と残り時間だけを見せる
import { esc, toast, goto } from '../util.js';
import { FOCUS_CHOICES, loadTasks, getDay, activeDayKey, getNotifyCfg, setNotifyCfg, getFocus, startFocus, endFocus, completeRef, snooze, nextUp, findRef, fmtDur } from '../tasks.js';

let picked = ''; // これから集中するもの（タスクの行の ▶ で選んだもの）
export function pickFocus(ref) { picked = ref; goto('#tasks/focus'); }

// 残り時間を「24:59」の形に
const clock = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

export async function renderFocus(root) {
  let iv = null;
  const stop = () => { clearInterval(iv); document.body.classList.remove('focusing'); };
  // 画面の中身を作る（始める前と、始めたあと）
  const draw = async () => {
    stop();
    const key = await activeDayKey(), day = await getDay(key), tasks = await loadTasks(), f = await getFocus();
    if (f) return drawRunning(f, key);
    const x = picked && findRef(tasks, day, picked), n = x && !x.done ? { ref: picked, title: x.title, est: x.est } : nextUp(tasks, day);
    const cfg = await getNotifyCfg();
    if (!n) {
      root.innerHTML = '<div class="wrap focusview"><p class="fname">いまやることはありません</p><a class="b linkb" href="#tasks">タスクへ</a></div>';
      return;
    }
    const mins = [...new Set([...FOCUS_CHOICES, ...(n.est ? [n.est] : [])])].sort((a, b) => a - b);
    let min = n.est || cfg.focus;
    root.innerHTML = `<div class="wrap focusview">
      <p class="sub">これからひとつだけ</p><p class="fname">${esc(n.title)}</p>
      <div class="chips" role="group" aria-label="集中する長さ">${mins.map(v => `<button class="chip${v === min ? ' on' : ''}" data-min="${v}" aria-pressed="${v === min}">${v}分${v === n.est ? '（見積もり）' : ''}</button>`).join('')}</div>
      <div class="btns"><button class="b pri" id="fStart">集中を始める</button><a class="b linkb" href="#tasks">戻る</a></div>
      ${cfg.on ? '' : '<p class="note">通知を入れておくと、区切りの時刻に知らせます（タスクの画面の下「通知」）。</p>'}</div>`;
    root.querySelectorAll('[data-min]').forEach(b => b.addEventListener('click', () => {
      min = Number(b.dataset.min);
      root.querySelectorAll('[data-min]').forEach(c => { c.classList.toggle('on', c === b); c.setAttribute('aria-pressed', c === b); });
    }));
    root.querySelector('#fStart').addEventListener('click', async () => {
      if (FOCUS_CHOICES.includes(min) && min !== cfg.focus) await setNotifyCfg({ ...cfg, focus: min });
      picked = n.ref;
      await startFocus(n.ref, n.title, min);
      draw();
    });
  };
  const drawRunning = (f, key) => {
    const end = f.startAt + f.min * 60000;
    let over = Date.now() >= end;
    document.body.classList.toggle('focusing', !over);
    root.innerHTML = `<div class="wrap focusview">
      <p class="fname">${esc(f.title)}</p>
      <p class="fclock" role="timer">${over ? '区切りです' : clock(end - Date.now())}</p>
      ${over ? '<p class="note">数分だけ立って体を動かし、深く息をしてから決めましょう。</p>' : ''}
      <div class="btns"><button class="b pri" id="fDone">済ませて終える</button>
        ${over ? '<button class="b" id="fMore">もう一度</button><button class="b" id="fLater">30分あとで</button>' : ''}<button class="b" id="fEnd">ここまでにする</button></div></div>`;
    const on = (id, fn) => { const b = root.querySelector(id); if (b) b.addEventListener('click', fn); };
    // 終えて、かかった時間を知らせてからタスクの画面へ
    const finish = async msg => { const m = await endFocus(); picked = ''; toast(`${msg}${m ? `（${fmtDur(m * 60000)}）` : ''}`); goto('#tasks'); };
    on('#fDone', async () => { await completeRef(f.ref, key); finish(`「${f.title}」を済みにしました`); });
    on('#fEnd', () => finish('ここまでにしました'));
    on('#fLater', async () => { await snooze(f.ref, f.title); finish('30分あとに、もう一度知らせます'); });
    on('#fMore', async () => { await startFocus(f.ref, f.title, f.min); draw(); });
    if (over) return;
    iv = setInterval(() => {
      if (Date.now() >= end) { over = true; draw(); return; }
      const c = root.querySelector('.fclock'); if (c) c.textContent = clock(end - Date.now());
    }, 500);
  };
  await draw();
  return stop;
}
