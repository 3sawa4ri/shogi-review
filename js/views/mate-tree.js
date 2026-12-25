// 詰み筋（答えの木）の読み出しと、樹形図の画面（手に触れるとその局面を表示）
// 木の形は tsume.js の冒頭のとおり。攻め方ノードの2つ目以降が「別解」、玉方ノードの2つ目以降が「変化」。
// found: 解く途中で見つけて書き足した手（解く画面が付ける）
import { Position } from '../shogi.js';
import { BoardView } from '../ui/board.js';
import { fadeIn, fadeRemove } from '../ui/fade.js';
import { esc } from '../util.js';

// 本手順の日本語の並び（続きを確かめていないところで止まる）
function mainJa(nodes) {
  const seq = [];
  while (nodes.length) {
    const a = nodes[0];
    seq.push(a.j);
    if (!a.d.length) break;
    seq.push(a.d[0].j);
    nodes = a.d[0].a;
  }
  return seq;
}

// 本手順をたどった先が、続きを確かめていない（玉方の応手のあとに攻め方の手がない）か
function openEnd(nodes) {
  while (nodes.length) {
    const a = nodes[0];
    if (!a.d.length) return false;
    nodes = a.d[0].a;
  }
  return true;
}

// 別解（攻め方の別の詰み手）を木全体から集める。ply: 何手目か、after: 直前の玉方の手、path: 解き始める局面までの手（USI）
export function altLines(tree) {
  const out = [];
  (function walk(nodes, path, prev) {
    nodes.forEach((x, i) => {
      const here = [...path, x.m];
      if (i > 0) {
        const line = mainJa([x]);
        out.push({ ply: here.length, line: line.join(' '), len: path.length + line.length, after: prev, open: openEnd([x]), found: !!x.found, path: x.d.length ? [...here, x.d[0].m] : null });
      }
      for (const d of x.d) walk(d.a, [...here, d.m], d.j);
    });
  })(tree || [], [], '');
  return out;
}

// 樹形図を開く。sfen: 問題の局面、tree: 答えの木、flip: 盤を後手側から見せるか（解く画面に合わせる）
export function openMateTree(sfen, tree, flip = false) {
  const root = Position.fromSFEN(sfen);
  const reg = []; // 樹形図のボタン番号 → {path, nodes, att}
  const dlg = document.createElement('div');
  dlg.className = 'mtree';
  dlg.setAttribute('role', 'dialog');
  dlg.setAttribute('aria-modal', 'true');
  dlg.setAttribute('aria-label', '詰み筋の樹形図');
  dlg.innerHTML = `<div class="mt-in">
      <header><b>詰み筋の樹形図</b><button class="b small" data-close>閉じる</button></header>
      <div class="mt-view"><div class="mt-board"></div><p class="mt-cap" aria-live="polite"></p></div>
      <div class="mt-tree">
        <p class="sub">手に触れると、その局面を表示します。<b class="mt-k a">別解</b>は攻め方の別の詰み手、<b class="mt-k d">変化</b>は玉方の別の応手（「あと◯手」は詰みまでの手数）。詰まない王手は載っていません</p>
        <button class="mt-mv mt-root on" data-k="${reg.push({ path: [] }) - 1}">初めの局面</button>
        ${seq(tree || [], true, [])}
      </div>
    </div>`;
  document.body.appendChild(dlg);
  fadeIn(dlg);
  const view = new BoardView(dlg.querySelector('.mt-board'));
  view.flip = flip;
  const cap = dlg.querySelector('.mt-cap');

  // nodes から本手順を1列に並べ、2つ目以降の手は折りたたんだ枝にする（開いたときに中身を作る）
  function seq(nodes, att, path) {
    let h = '<ol class="mt-seq">';
    while (nodes.length) {
      const x = nodes[0];
      h += `<li>${chip(x, att, path)}</li>`;
      nodes.slice(1).forEach(y => {
        const k = reg.push({ path: [...path, y.m], nodes: att ? y.d : y.a, att: !att }) - 1;
        h += `<li class="mt-br"><details data-k="${k}"><summary><b class="mt-k ${att ? 'a' : 'd'}">${att ? '別解' : '変化'}</b>${chip(y, att, path)}</summary></details></li>`;
      });
      path = [...path, x.m];
      if (att && !x.d.length) { h += '<li class="mt-end">詰み</li>'; break; }
      nodes = att ? x.d : x.a;
      if (!att && !nodes.length) { h += '<li class="mt-end open">続きは解くときに確かめます</li>'; break; }
      att = !att;
    }
    return h + '</ol>';
  }

  // 1手のボタン（手数、指し手、詰みまでの残り手数、見つけた印）
  function chip(x, att, path) {
    const k = reg.push({ path: [...path, x.m] }) - 1;
    const left = att ? (x.d.length ? x.d[0].n + 1 : 1) : x.n;
    return `<button class="mt-mv ${att ? 'a' : 'd'}" data-k="${k}"><em>${path.length + 1}</em>${esc(x.j)}${left ? `<i>あと${left}手</i>` : ''}${x.found ? '<span class="mt-f">見つけた手</span>' : ''}</button>`;
  }

  // path の手を初めの局面から指して、盤に出す
  function show(k) {
    const { path } = reg[k];
    let pos = root, last = -1;
    const ja = [];
    for (const u of path) {
      const m = pos.findMove(u);
      if (!m) break;
      ja.push(pos.moveJa(m, last));
      last = m.to; pos = pos.play(m);
    }
    view.last = last;
    view.set(pos);
    cap.textContent = path.length ? `${path.length}手目 ${ja[ja.length - 1]}（${ja.join(' ')}）` : '初めの局面';
    dlg.querySelectorAll('.mt-mv.on').forEach(b => b.classList.remove('on'));
    dlg.querySelectorAll(`.mt-mv[data-k="${k}"]`).forEach(b => b.classList.add('on'));
  }

  function close() { document.removeEventListener('keydown', onKey); fadeRemove(dlg); }
  function onKey(e) { if (e.key === 'Escape') close(); }
  document.addEventListener('keydown', onKey);
  dlg.addEventListener('click', e => {
    if (e.target === dlg || e.target.closest('[data-close]')) { close(); return; }
    const b = e.target.closest('.mt-mv');
    if (!b) return;
    show(+b.dataset.k);
    const det = b.parentElement.tagName === 'SUMMARY' ? b.parentElement.parentElement : null; // 枝の先頭の手に触れたら枝も開く
    if (det && !det.open) det.open = true;
  });
  dlg.addEventListener('toggle', e => {
    const det = e.target;
    if (!det.open || det.dataset.done) return;
    det.dataset.done = '1';
    const r = reg[+det.dataset.k];
    const box = document.createElement('div');
    box.innerHTML = r.att && !r.nodes.length ? '<ol class="mt-seq"><li class="mt-end">詰み</li></ol>'
      : !r.att && !r.nodes.length ? '<ol class="mt-seq"><li class="mt-end open">続きは解くときに確かめます</li></ol>'
        : seq(r.nodes, r.att, r.path);
    det.appendChild(box.firstElementChild);
  }, true);
  show(0);
  dlg.querySelector('[data-close]').focus();
  return close;
}
