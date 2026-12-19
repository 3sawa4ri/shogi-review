// 盤の表示と操作（解く画面・編集画面で共通）
import { Position, KANJI, HAND_ORDER, base, promoted, sqName, fileOf, rankOf, G, K } from '../shogi.js';

const SHORT = ['', '歩', '香', '桂', '銀', '金', '角', '飛', '玉', 'と', '杏', '圭', '全', '馬', '龍'];

// flip: 盤を反転して見ているとき（先手の駒を逆さに描く）
export function pieceHTML(v, opts = {}) {
  if (!v) return '';
  const t = Math.abs(v), g = v < 0;
  let n = SHORT[t];
  if (t === K && g) n = '王';
  return `<span class="pc${g !== !!opts.flip ? ' g' : ''}${t > 8 ? ' pro' : ''}">${n}</span>`;
}

// mount: 盤を描く要素。onSquare(i) / onHand(side, t) を呼ぶ
export class BoardView {
  constructor(mount, { onSquare, onHand, showAllHands = false } = {}) {
    this.mount = mount;
    this.onSquare = onSquare;
    this.onHand = onHand;
    this.showAllHands = showAllHands;
    this.pos = null;
    this.sel = null;       // {sq} | {hand: t}
    this.last = -1;
    this.unsure = new Set();
    this.flip = false;     // true: 後手側から見る（盤を180度回す）
    mount.classList.add('stage');
    mount.innerHTML = `<div class="hand top"></div>
      <div class="coord"></div>
      <div class="board" role="grid" aria-label="将棋盤"></div>
      <div class="hand bot"></div>
      <div class="overlay"><div></div></div>`;
    this.boardEl = mount.querySelector('.board');
    this.ov = mount.querySelector('.overlay');
    mount.addEventListener('click', e => {
      const h = e.target.closest('[data-hand]');
      if (h && this.onHand) { this.onHand(+h.dataset.side, +h.dataset.hand); return; }
      const s = e.target.closest('.sq');
      if (s && this.onSquare) this.onSquare(+s.dataset.i);
    });
  }

  set(pos) { this.pos = pos; this.render(); }

  // 盤の向きを変える（true で後手側から見る）
  setFlip(f) { this.flip = !!f; this.render(); }

  render() {
    const pos = this.pos, flip = this.flip;
    this.mount.querySelector('.coord').innerHTML = (flip ? [1, 2, 3, 4, 5, 6, 7, 8, 9] : [9, 8, 7, 6, 5, 4, 3, 2, 1]).map(n => `<span>${n}</span>`).join('');
    let h = '';
    for (let k = 0; k < 81; k++) {
      const i = flip ? 80 - k : k;
      const v = pos ? pos.board[i] : 0;
      const cls = ['sq'];
      if (i === this.last) cls.push('last');
      if (this.sel && this.sel.sq === i) cls.push('sel');
      if (this.unsure.has(i)) cls.push('unsure');
      h += `<button class="${cls.join(' ')}" data-i="${i}" aria-label="${fileOf(i)}${'一二三四五六七八九'[rankOf(i) - 1]}">${pieceHTML(v, { flip })}</button>`;
    }
    this.boardEl.innerHTML = h;
    for (const side of [0, 1]) {
      // 手前（下）が自分の持ち駒。反転していなければ先手、反転していれば後手が手前
      const el = this.mount.querySelector((side === 0) !== flip ? '.hand.bot' : '.hand.top');
      let x = `<span class="lab">${side === 0 ? '☗ 持駒' : '☖ 持駒'}</span>`;
      let any = false;
      for (const t of HAND_ORDER) {
        const n = pos ? pos.hands[side][t] : 0;
        if (!n && !this.showAllHands) continue;
        any = true;
        const sel = this.sel && this.sel.hand === t && pos && pos.turn === side;
        x += `<button class="hp${sel ? ' sel' : ''}" data-hand="${t}" data-side="${side}" aria-label="${KANJI[t]}${n}枚">${pieceHTML(side === 0 ? t : -t, { flip })}${n > 1 ? `<b>${n}</b>` : ''}</button>`;
      }
      if (!any) x += '<span class="lab">なし</span>';
      el.innerHTML = x;
    }
  }

  feedback(kind) {
    this.mount.classList.remove('good', 'bad');
    if (kind) this.mount.classList.add(kind);
  }

  showOverlay(html, bind) {
    // 中身の要素ごと作り直す（前回の bind で付けた処理が残って積み重ならないように）
    const old = this.ov.firstElementChild, box = old.cloneNode(false);
    old.replaceWith(box);
    box.innerHTML = html;
    this.ov.classList.add('on');
    bind && bind(box);
  }

  hideOverlay() { this.ov.classList.remove('on'); }
}

// 解く画面用: タップで指し手を作る。done(usi) を呼ぶ
export class MoveInput {
  constructor(view, onMove) {
    this.view = view;
    this.onMove = onMove;
    this.enabled = true;
    view.onSquare = i => this.square(i);
    view.onHand = (side, t) => this.hand(side, t);
  }

  hand(side, t) {
    const pos = this.view.pos;
    if (!this.enabled || !pos || side !== pos.turn) return;
    this.view.sel = { hand: t };
    this.view.render();
  }

  square(i) {
    const pos = this.view.pos;
    if (!this.enabled || !pos) return;
    const v = pos.board[i];
    const own = v && pos.own(v);
    if (own) { this.view.sel = { sq: i }; this.view.render(); return; }
    const sel = this.view.sel;
    if (!sel) return;
    let cands;
    if (sel.hand) cands = pos.legalMoves().filter(m => m.from < 0 && m.piece === sel.hand && m.to === i);
    else cands = pos.legalMoves().filter(m => m.from === sel.sq && m.to === i);
    if (!cands.length) { this.view.sel = null; this.view.render(); return; }
    if (cands.length === 2) {
      const t = Math.abs(pos.board[sel.sq]);
      this.view.showOverlay(`<div class="btns"><button class="b pri" data-p="1">成る</button><button class="b" data-p="0">成らない</button></div>`, el => {
        el.querySelectorAll('[data-p]').forEach(b => b.addEventListener('click', () => {
          this.view.hideOverlay();
          this.view.sel = null;
          this.onMove(cands.find(m => m.promote === (b.dataset.p === '1')));
        }));
        el.querySelector('[data-p="1"]').focus();
      });
      void t;
      return;
    }
    this.view.sel = null;
    this.onMove(cands[0]);
  }
}

// 一覧に出す小さな局面図（SVG の文字列）。手番の側を手前にし、持ち駒は盤の上下に文字で書く
export function miniBoardSVG(sfen) {
  let pos;
  try { pos = Position.fromSFEN(sfen); } catch (e) { return '<span class="thumb"></span>'; }
  const flip = pos.turn === 1, C = 12, Y = 12;
  let g = '';
  for (let k = 0; k < 81; k++) {
    const i = flip ? 80 - k : k, v = pos.board[i];
    if (!v) continue;
    const t = Math.abs(v), x = (k % 9) * C + C / 2, y = Y + Math.floor(k / 9) * C + C / 2;
    const n = t === K && v < 0 ? '王' : SHORT[t];
    const up = (v > 0) !== flip; // 手前の側の駒は正立、向こうの側の駒は逆さ
    g += `<text x="${x}" y="${y}"${up ? '' : ` transform="rotate(180 ${x} ${y})"`}${t > 8 ? ' class="pro"' : ''}>${n}</text>`;
  }
  let lines = '';
  for (let k = 1; k < 9; k++) lines += `M${k * C} ${Y}v${9 * C}M0 ${Y + k * C}h${9 * C}`;
  const hand = side => {
    let x = '';
    for (const t of HAND_ORDER) { const n = pos.hands[side][t]; if (n) x += SHORT[t] + (n > 1 ? n : ''); }
    return (side === 0 ? '☗' : '☖') + (x || 'なし');
  };
  const htext = (side, y) => { const s = hand(side); return `<text class="h" x="0" y="${y}"${s.length > 10 ? ` textLength="${9 * C}" lengthAdjust="spacingAndGlyphs"` : ''}>${s}</text>`; };
  const label = `${pos.turn === 0 ? '先手' : '後手'}番の局面`;
  return `<svg class="mini" viewBox="0 0 ${9 * C} ${9 * C + 2 * Y}" role="img" aria-label="${label}">`
    + htext(flip ? 0 : 1, Y - 2)
    + `<rect x="0" y="${Y}" width="${9 * C}" height="${9 * C}" class="bd"/><path d="${lines}" class="ln"/>`
    + `<g class="mp">${g}</g>`
    + htext(flip ? 1 : 0, Y + 9 * C + Y - 2)
    + '</svg>';
}

// 編集用の駒パレット。選ぶと onPick(値) を呼ぶ（0 = 空き）
export function paletteHTML() {
  const pcs = [1, 2, 3, 4, 5, 6, 7, 8];
  const pro = [9, 10, 11, 12, 13, 14];
  const btn = v => `<button data-v="${v}" aria-label="${v > 0 ? '先手' : '後手'}${KANJI[Math.abs(v)]}">${pieceHTML(v)}</button>`;
  return `<div class="palette">
    <div class="row-label">先手</div>${pcs.map(btn).join('')}${pro.map(btn).join('')}<button class="empty" data-v="0">空き</button><button class="empty" data-v="x">閉じる</button>
    <div class="row-label">後手</div>${pcs.map(v => btn(-v)).join('')}${pro.map(v => btn(-v)).join('')}</div>`;
}

export { Position, base, promoted, sqName, G };
