// ジャーナリングを読む画面（#tasks/read?d=日。edit=1 を付けると編集から始める）。文章だけを広く出し、前後の日へめくれる
import { esc, goto } from '../util.js';
import { loadDays, getDay, updateDay, activeDayKey, dayLabel } from '../tasks.js';

let last = ''; // 最後に読んでいた日（一覧へ戻ったとき、その日のカードを出す）
export function takeLastRead() { const k = last; last = ''; return k; }

// 文章を段落に分ける（空の行で段落、ふつうの改行はそのまま）
export function paragraphs(text) {
  return String(text || '').replace(/\r\n?/g, '\n').split(/\n(?:[ \t　]*\n)+/).map(p => p.replace(/^\n+|\s+$/g, '')).filter(p => p.trim());
}

export async function renderRead(root, key, edit = false) {
  // 記録のない日でも、これまでの日なら書き始められる
  if (!/^\d{4}-\d\d-\d\d$/.test(key) || key > await activeDayKey()) { goto('#tasks/log'); return; }
  const cur = await getDay(key), days = [...(await loadDays()).filter(d => (d.note || '').trim() && d.id !== key), cur].sort((a, b) => (a.id < b.id ? -1 : 1));
  const d = cur, i = days.indexOf(cur);
  last = key;
  const note = d.note || '', link = (x, label, cls) => (x ? `<a class="${cls}" href="#tasks/read?d=${x.id}"><span class="sub">${label}</span><br>${dayLabel(x.id)}</a>` : '<span></span>');
  root.innerHTML = `<div class="wrap reader">
    <div class="rbar"><a class="b small linkb" href="#tasks/log">‹ 一覧へ</a><button class="b small" id="rEdit">${edit ? '読む' : '編集する'}</button></div>
    <article>
      <p class="sub">${key.slice(0, 4)}年</p>
      <h1>${dayLabel(key)}</h1>
      ${edit ? `<textarea class="prose" id="rText" aria-label="${dayLabel(key)}のジャーナリング" placeholder="何に没頭できたか、どこで流されたか、明日はどうするか">${esc(note)}</textarea><p class="note" id="rMsg" aria-live="polite"></p>`
        : `<p class="sub rlen">${[...note.replace(/\s/g, '')].length}字</p>${paragraphs(note).map(p => `<p>${esc(p)}</p>`).join('')}`}
      ${!edit && d.question ? `<aside><span class="sub">明日の自分への問い</span><p>${esc(d.question)}</p>${d.answer ? `<span class="sub">次の日の答え</span><p>${esc(d.answer)}</p>` : ''}</aside>` : ''}
    </article>
    <nav class="rnav" aria-label="前後の日">${link(days[i - 1], '‹ 前の日', 'prev')}${link(days[i + 1], '次の日 ›', 'next')}</nav>
  </div>`;
  const t = root.querySelector('#rText');
  let saved = note, timer = null, pending = null;
  // 打つのをやめて少しするか、欄を離れたら保存する
  const save = () => {
    clearTimeout(timer);
    if (t.value === saved) return pending;
    saved = t.value;
    pending = updateDay(key, { note: saved }).then(() => { const m = root.querySelector('#rMsg'); if (m) m.textContent = '保存しました'; });
    return pending;
  };
  if (t) {
    t.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(save, 800); });
    t.addEventListener('change', save);
    t.focus({ preventScroll: true });
  }
  root.querySelector('#rEdit').addEventListener('click', async () => { if (t) await save(); await renderRead(root, key, !edit); scrollTo(0, 0); });
}
