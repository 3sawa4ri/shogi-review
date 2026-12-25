// 画面の切り替えと表示のフェード。動かすのは不透明度だけ（配置の計算をやり直さないので軽い）
const OUT_MS = 90, IN_MS = 200, GIVE_UP_MS = 1000;

const wait = ms => new Promise(r => setTimeout(r, ms));
// 端末の設定で「動きを減らす」にしているときや、画面が裏にあるときはフェードしない
const still = () => document.hidden || !Element.prototype.animate || matchMedia('(prefers-reduced-motion:reduce)').matches;

// 要素をふわっと出す
export function fadeIn(el, ms = IN_MS) {
  if (el && !still()) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: 'ease-out' });
}

// 要素をふわっと消してから取り除く
export async function fadeRemove(el) {
  if (!still()) {
    el.style.pointerEvents = 'none';
    el.animate([{ opacity: 0 }], { duration: OUT_MS, easing: 'ease-in', fill: 'forwards' });
    await wait(OUT_MS);
  }
  el.remove();
}

let ticket = 0;
// el の中身を draw で描き替える。前の画面を消してから描き、描けたところで出す。
// 消している間に次の切り替えが来たら、新しいほうだけを描く
export async function swapScreen(el, draw) {
  const tk = ++ticket;
  if (still()) { reveal(el); await draw(); return; }
  el.style.pointerEvents = 'none'; // 消えかけのボタンを続けて押せないように
  el.animate([{ opacity: 0 }], { duration: OUT_MS, easing: 'ease-in', fill: 'forwards' });
  await wait(OUT_MS);
  if (tk !== ticket) return;
  let shown = false;
  const show = () => {
    if (shown) return;
    shown = true;
    mo.disconnect(); clearTimeout(timer);
    if (tk !== ticket) return;
    reveal(el);
    fadeIn(el);
  };
  // 中身が入れ替わったらすぐ出す（残りの読み込みを待たない）。いつまでも描けないときも、消えたままにはしない
  const mo = new MutationObserver(show);
  mo.observe(el, { childList: true });
  const timer = setTimeout(show, GIVE_UP_MS);
  try { await draw(); } finally { show(); }
}

// フェードを取りやめて、普通に見える状態へ戻す
function reveal(el) {
  for (const a of el.getAnimations()) a.cancel();
  el.style.pointerEvents = '';
}
