// マインドセットの画面（名言の一覧・追加・編集）
import { store } from '../store.js';
import { CATEGORIES } from '../classify.js';
import { loadQuotes, putQuote, deleteQuote, normalize, sourceLine, usedValues } from '../mind.js';
import { esc, toast, allTags, goto, copyText } from '../util.js';

// 名言1件の表示（ホーム・問題画面で共通）
export function quoteHTML(q, { small = false } = {}) {
  if (!q) return '';
  return `<figure class="quote${small ? ' small' : ''}"><blockquote>${esc(q.text)}</blockquote>${sourceLine(q) ? `<figcaption>— ${esc(sourceLine(q))}</figcaption>` : ''}</figure>`;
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
  const all = (await loadQuotes()).map(normalize).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  // タグ別に絞り込む（名言に付いているタグだけを候補にする）
  const tag = q.get('t') || '';
  const count = new Map();
  for (const x of all) for (const t of x.tags) count.set(t, (count.get(t) || 0) + 1);
  const tags = [...count.keys()].sort((a, b) => a.localeCompare(b, 'ja'));
  const list = tag ? all.filter(x => x.tags.includes(tag)) : all;
  root.innerHTML = `<div class="wrap">
    <header class="top"><h1>一覧</h1><span class="sub">${list.length}件</span></header>
    ${listSwitch('mind')}
    <p class="sub">将棋や勝負についての言葉を集めて、分類・タグ・局面に紐づけます。解いた直後と、ホームにランダムで1つ出ます。この端末の中だけに保存されます。</p>
    ${tags.length ? `<div class="scroll" style="margin:10px 0"><a class="chip${!tag ? ' on' : ''}" href="#mind">すべて <span>${all.length}</span></a>${tags.map(t => `<a class="chip${t === tag ? ' on' : ''}" href="#mind?${new URLSearchParams({ t })}">${esc(t)} <span>${count.get(t)}</span></a>`).join('')}</div>` : ''}
    <div class="btns"><button class="b pri" id="add">言葉を追加</button></div>
    <ul class="list" style="margin-top:12px">${list.length ? list.map(x => `<li><a href="#mind/${esc(x.id)}" style="grid-template-columns:minmax(0,1fr) auto"><span><span class="t">${esc(x.text)}</span><br><span class="s">${esc(sourceLine(x) ? '— ' + sourceLine(x) : '出典なし')}・${esc(linkLabel(x))}</span></span><span class="r">直す</span></a></li>`).join('')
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
  const opts = (id, vals) => `<datalist id="${id}">${vals.map(v => `<option value="${esc(v)}">`).join('')}</datalist>`;
  const tagChip = (t, on) => `<button class="chip${on ? ' on' : ''}" data-t="${esc(t)}" aria-pressed="${on}">${esc(t)}</button>`;
  const positions = (await Promise.all(q.pids.map(x => store.get('positions', x)))).filter(Boolean);
  root.innerHTML = `<div class="wrap">
    <header class="top"><h1>${cur ? '言葉を直す' : '言葉を追加'}</h1></header>
    <div class="field"><label for="qt">言葉</label><textarea id="qt" style="font:700 17px/1.6 var(--mincho)" placeholder="例: 自分の手を信じる">${esc(q.text)}</textarea></div>
    <div class="field"><label for="qa">著者名（自動でタグにもなります）</label><input type="text" id="qa" list="qaList" value="${esc(q.author)}" placeholder="例: 羽生善治" autocomplete="off">${opts('qaList', usedValues(list, 'author'))}</div>
    <div class="field"><label for="qb">書名・媒体名（『』や「」は必要なら自分で付けます）</label><input type="text" id="qb" list="qbList" value="${esc(q.book)}" placeholder="例: 『決断力』、Twitter" autocomplete="off">${opts('qbList', usedValues(list, 'book'))}</div>
    <div class="field"><label for="qs">出典メモ（ページ・対局・場面など）</label><input type="text" id="qs" list="qsList" value="${esc(q.source)}" placeholder="例: p.12" autocomplete="off">${opts('qsList', usedValues(list, 'source'))}</div>
    <div class="btns"><button class="b small" id="cpSrc">出典をコピー</button><span class="sub" id="srcPrev" style="align-self:center;min-width:0;overflow-wrap:anywhere"></span></div>
    <div class="field"><label for="qn">自分のメモ（どんな場面で思い出したいか）</label><textarea id="qn" style="font-family:var(--sans);font-size:15px">${esc(q.note)}</textarea></div>
    <h2>どの問題で出すか</h2>
    <p class="sub">何も選ばなければ、すべての問題で出る候補になります。</p>
    <h3>分類</h3>
    <div class="chips" id="cats">${CATEGORIES.map(c => `<button class="chip${q.cats.includes(c) ? ' on' : ''}" data-c="${esc(c)}" aria-pressed="${q.cats.includes(c)}">${esc(c)}</button>`).join('')}</div>
    <h3>タグ</h3>
    <div class="chips" id="tags">${[...new Set([...q.tags, ...tags])].map(t => tagChip(t, q.tags.includes(t))).join('')}</div>
    <div class="btns" style="margin-top:8px"><input type="text" id="tagIn" list="tagList" placeholder="新しいタグ" style="flex:1;min-width:0" autocomplete="off">${opts('tagList', tags)}<button class="b small" id="tagAdd">追加</button></div>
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
  // 著者名・書名・出典メモを1行にまとめる（入力中の値で。原稿にそのまま貼れるように）
  const srcNow = () => sourceLine({ author: $('#qa').value, book: $('#qb').value, source: $('#qs').value });
  const showSrc = () => { $('#srcPrev').textContent = srcNow(); };
  for (const s of ['#qa', '#qb', '#qs']) $(s).addEventListener('input', showSrc);
  showSrc();
  $('#cpSrc').addEventListener('click', () => {
    const t = srcNow();
    if (!t) { toast('著者名・書名・出典メモがまだ空です'); return; }
    copyText(t, '出典をコピーしました');
  });
  toggle($('#cats'), 'data-c');
  toggle($('#tags'), 'data-t');
  const findTag = t => [...root.querySelectorAll('#tags [data-t]')].find(b => b.dataset.t === t);
  // タグを選んだ状態にする（まだなければ足す）
  const selectTag = v => {
    const old = findTag(v);
    if (old) { old.classList.add('on'); old.setAttribute('aria-pressed', 'true'); }
    else $('#tags').insertAdjacentHTML('afterbegin', tagChip(v, true));
  };
  // 入力欄のタグを足す
  const addTag = () => {
    const v = $('#tagIn').value.trim();
    if (!v) return;
    selectTag(v);
    $('#tagIn').value = '';
  };
  // 著者名を入れたり直したりしたら、その名前をタグにする（前の著者名のタグは外す。自分で外したタグは付け直さない）
  let author = q.author.trim(), authorTag = q.tags.includes(author) ? author : '';
  const tagAuthor = () => {
    const v = $('#qa').value.trim();
    if (v === author) return;
    const old = authorTag && findTag(authorTag);
    if (old) {
      if (tags.includes(authorTag)) { old.classList.remove('on'); old.setAttribute('aria-pressed', 'false'); } else old.remove();
    }
    author = v; authorTag = '';
    if (!v || findTag(v)?.classList.contains('on')) return;
    selectTag(v); authorTag = v;
  };
  $('#qa').addEventListener('change', tagAuthor);
  $('#tagAdd').addEventListener('click', addTag);
  $('#tagIn').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } });
  $('#save').addEventListener('click', async () => {
    tagAuthor();
    addTag(); // 入力欄に残ったタグも足す
    const text = $('#qt').value.trim();
    if (!text) { toast('言葉を入力してください'); return; }
    await putQuote({
      ...(cur ? { id: cur.id } : {}), text, author: $('#qa').value.trim(), book: $('#qb').value.trim(), source: $('#qs').value.trim(), note: $('#qn').value.trim(),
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
