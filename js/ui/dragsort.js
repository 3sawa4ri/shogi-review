// 長押しして動かす並べ替え（指でもマウスでも）。並べ替えられる行は li[data-sort]、並びは親の ul の中だけ
// onDrop(ul, ids) に、離したときの data-sort の並びを渡す

const HOLD = 400, SLOP = 8;

// root の中の行を、長押しで並べ替えられるようにする
export function bindDragSort(root, onDrop) {
  let timer = null, li = null, dragging = false, x0 = 0, y0 = 0, before = '';
  const ids = ul => [...ul.children].map(x => x.dataset.sort).filter(Boolean);

  // 動かし終える（途中でやめたときも同じ）
  const end = () => {
    clearTimeout(timer);
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', end);
    document.removeEventListener('pointercancel', end);
    const el = li, was = dragging;
    li = null; dragging = false;
    if (!was || !el) return;
    el.classList.remove('dragging');
    // 離した所のチェックやボタンが押されたことにならないようにする
    const stop = e => { e.preventDefault(); e.stopPropagation(); };
    document.addEventListener('click', stop, true);
    setTimeout(() => document.removeEventListener('click', stop, true), 50);
    const now = ids(el.parentElement);
    if (now.join() !== before) onDrop(el.parentElement, now);
  };

  // つかんだ行は動かさず、隣の行のほうを反対側へ移す（つかんだ行を外すと、指の動きが届かなくなるため）
  const move = e => {
    if (!dragging) { if (Math.hypot(e.clientX - x0, e.clientY - y0) > SLOP) end(); return; }
    const ul = li.parentElement;
    for (;;) {
      const p = li.previousElementSibling, n = li.nextElementSibling;
      const mid = el => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
      if (p && p.dataset.sort && e.clientY < mid(p)) ul.insertBefore(p, li.nextSibling);
      else if (n && n.dataset.sort && e.clientY > mid(n)) ul.insertBefore(n, li);
      else break;
    }
  };

  root.addEventListener('pointerdown', e => {
    if (e.button || li || e.target.closest('button, a, select, textarea, input:not([type=checkbox])')) return;
    const el = e.target.closest('li[data-sort]');
    if (!el) return;
    li = el; x0 = e.clientX; y0 = e.clientY; before = ids(el.parentElement).join();
    timer = setTimeout(() => {
      dragging = true;
      el.classList.add('dragging');
      try { if (navigator.vibrate) navigator.vibrate(15); } catch (err) { /* 震えなくてもよい */ }
    }, HOLD);
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
  });
  // 動かしている間は、画面のスクロールと長押しのメニューを止める
  root.addEventListener('touchmove', e => { if (dragging) e.preventDefault(); }, { passive: false });
  root.addEventListener('contextmenu', e => { if (li) e.preventDefault(); });
}
