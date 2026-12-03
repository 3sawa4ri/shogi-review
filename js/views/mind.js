// マインドセットの画面（名言の一覧・追加・編集）
import { store } from '../store.js';
import { CATEGORIES } from '../classify.js';
import { loadQuotes, putQuote, deleteQuote, normalize } from '../mind.js';
import { esc, toast, allTags, goto } from '../util.js';

// 名言1件の表示（ホーム・問題画面で共通）
export function quoteHTML(q, { small = false } = {}) {
  if (!q) return '';
  return `<figure class="quote${small ? ' small' : ''}"><blockquote>${esc(q.text)}</blockquote>${q.source ? `<figcaption>— ${esc(q.source)}</figcaption>` : ''}</figure>`;
}

// 一覧タブの切り替え（問題／マインドセット）
export function listSwitch(on) {
  return `<div class="chips seg" role="tablist" aria-label="一覧の切り替え">${[['list', '問題'], ['mind', 'マインドセット']].map(([k, l]) => `<a class="chip${k === on ? ' on' : ''}" role="tab" aria-selected="${k === on}" href="#${k}">${l}</a>`).join('')}</div>`;
}

// 紐づけ先の短い説明
function linkLabel(q) {
  const parts = [...q.cats, ...q.tags.map(t => `#${t}`)];
  if (q.pids.length) parts.push(`局面${q.pids.length}件`);
  return parts.length ? parts.join('・') : 'すべての問題';
}

export async function renderMind(root, arg, q) {
  if (arg) return renderEdit(root, arg === 'new' ? null : arg, q.get('pid') || '');
  const list = (await loadQuotes()).map(normalize).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  root.innerHTML = `<div class="wrap">
    <header class="top"><h1>一覧</h1><span class="sub">${list.length}件</span></header>
    ${listSwitch('mind')}
    <p class="sub">将棋や勝負についての言葉を集めて、分類・タグ・局面に紐づけます。解いた直後と、ホームにランダムで1つ出ます。この端末の中だけに保存されます。</p>
    <div class="btns"><button class="b pri" id="add">言葉を追加</button></div>
    <ul class="list" style="margin-top:12px">${list.length ? list.map(x => `<li><a href="#mind/${esc(x.id)}" style="grid-template-columns:minmax(0,1fr) auto"><span><span class="t">${esc(x.text)}</span><br><span class="s">${esc(x.source ? '— ' + x.source : '出典なし')}・${esc(linkLabel(x))}</span></span><span class="r">直す</span></a></li>`).join('')
      : '<li class="sub" style="padding:12px 4px">まだありません。本や対局で心に残った言葉を、出典つきで短く書き留めてください。</li>'}</ul>
  </div>`;
  root.querySelector('#add').addEventListener('click', () => goto('#mind/new'));
}

async function renderEdit(root, id, pid) {
  const list = await loadQuotes();
  const cur = id ? list.find(x => x.id === id) : null;
  if (id && !cur) { root.innerHTML = '<div class="wrap"><p>この言葉は見つかりませんでした。</p><p><a href="#mind">マインドセットへ</a></p></div>'; return; }
  const q = normalize(cur || { pids: pid ? [pid] : [] });
  const tags = await allTags();
  const positions = (await Promise.all(q.pids.map(x => store.get('positions', x)))).filter(Boolean);
  root.innerHTML = `<div class="wrap">
    <header class="top"><h1>${cur ? '言葉を直す' : '言葉を追加'}</h1></header>
    <div class="field"><label for="qt">言葉</label><textarea id="qt" style="font:700 17px/1.6 var(--mincho)" placeholder="例: 自分の手を信じる">${esc(q.text)}</textarea></div>
    <div class="field"><label for="qs">出典（人・本・対局など）</label><input type="text" id="qs" value="${esc(q.source)}" placeholder="例: 〇〇『△△』p.12"></div>
    <div class="field"><label for="qn">自分のメモ（どんな場面で思い出したいか）</label><textarea id="qn" style="font-family:var(--sans);font-size:15px">${esc(q.note)}</textarea></div>
    <h2>どの問題で出すか</h2>
    <p class="sub">何も選ばなければ、すべての問題で出る候補になります。</p>
    <h3>分類</h3>
    <div class="chips" id="cats">${CATEGORIES.map(c => `<button class="chip${q.cats.includes(c) ? ' on' : ''}" data-c="${esc(c)}" aria-pressed="${q.cats.includes(c)}">${esc(c)}</button>`).join('')}</div>
    <h3>タグ</h3>
    <div class="chips" id="tags">${[...new Set([...tags, ...q.tags])].map(t => `<button class="chip${q.tags.includes(t) ? ' on' : ''}" data-t="${esc(t)}" aria-pressed="${q.tags.includes(t)}">${esc(t)}</button>`).join('') || '<span class="sub">局面にタグをつけると、ここで選べます</span>'}</div>
    ${positions.length ? `<h3>局面</h3><ul class="list">${positions.map(p => `<li><a href="#p/${esc(p.id)}" style="grid-template-columns:minmax(0,1fr) auto"><span><span class="t">${esc(p.category || '')}</span><br><span class="s">${esc(p.reason || '')}</span></span><span class="r">開く</span></a></li>`).join('')}</ul><p class="note">局面の紐づけは、問題画面の「この局面の言葉」で外せます。</p>` : ''}
    <div class="btns" style="margin-top:18px">
      <button class="b pri" id="save">保存</button>
      <a class="b" style="text-decoration:none" href="#mind">やめる</a>
      ${cur ? '<button class="b danger" id="del">削除</button>' : ''}
    </div>
  </div>`;
  const $ = s => root.querySelector(s);
  const toggle = (box, attr) => box.addEventListener('click', e => {
    const b = e.target.closest(`[${attr}]`); if (!b) return;
    b.classList.toggle('on'); b.setAttribute('aria-pressed', b.classList.contains('on'));
  });
  toggle($('#cats'), 'data-c');
  toggle($('#tags'), 'data-t');
  $('#save').addEventListener('click', async () => {
    const text = $('#qt').value.trim();
    if (!text) { toast('言葉を入力してください'); return; }
    await putQuote({
      ...(cur ? { id: cur.id } : {}), text, source: $('#qs').value.trim(), note: $('#qn').value.trim(),
      cats: [...root.querySelectorAll('#cats .on')].map(b => b.dataset.c),
      tags: [...root.querySelectorAll('#tags .on')].map(b => b.dataset.t),
      pids: q.pids,
    });
    toast('保存しました');
    if (pid && !cur) history.back(); else goto('#mind');
  });
  let arm = 0;
  const del = $('#del');
  if (del) del.addEventListener('click', async e => {
    if (!arm || Date.now() - arm > 4000) { arm = Date.now(); e.target.textContent = 'もう一度押すと削除'; return; }
    await deleteQuote(cur.id); toast('削除しました'); goto('#mind');
  });
}
