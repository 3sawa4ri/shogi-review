// 将棋のルール処理: 局面、合法手の生成、王手判定、SFEN・USI・日本語表記・BOD。
// 盤のマス番号 i = (段-1)*9 + (9-筋)。i=0 が9一（左上）、i=80 が1九（右下）。SFEN の並びと同じ。
// 駒は整数: 先手は正、後手は負。1歩 2香 3桂 4銀 5金 6角 7飛 8玉 9と 10成香 11成桂 12成銀 13馬 14龍

export const P = 1, L = 2, N = 3, S = 4, G = 5, B = 6, R = 7, K = 8;
const PROMOTE_TO = [0, 9, 10, 11, 12, 0, 13, 14, 0]; // 成ったあとの駒
const UNPROMOTE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 1, 2, 3, 4, 6, 7]; // 成る前の駒
export const promoted = t => PROMOTE_TO[t];
const SFEN_CH = ['', 'P', 'L', 'N', 'S', 'G', 'B', 'R', 'K'];
export const KANJI = ['', '歩', '香', '桂', '銀', '金', '角', '飛', '玉', 'と', '成香', '成桂', '成銀', '馬', '龍'];
export const BOD_KANJI = ['', '歩', '香', '桂', '銀', '金', '角', '飛', '玉', 'と', '杏', '圭', '全', '馬', '龍'];
export const HAND_ORDER = [R, B, G, S, N, L, P];
export const TOTAL = { 1: 18, 2: 4, 3: 4, 4: 4, 5: 4, 6: 2, 7: 2, 8: 2 };
const ZEN = '０１２３４５６７８９', KAN = '〇一二三四五六七八九';

const GOLD = [[0, -1], [-1, -1], [1, -1], [-1, 0], [1, 0], [0, 1]];
const KING8 = [[0, -1], [-1, -1], [1, -1], [-1, 0], [1, 0], [0, 1], [-1, 1], [1, 1]];
const DIAG = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
const ORTH = [[0, -1], [-1, 0], [1, 0], [0, 1]];
// 先手から見た動き（dc: 列方向、dr: 段方向。dr=-1 が前）
const STEPS = {
  1: [[0, -1]], 2: [], 3: [[-1, -2], [1, -2]], 4: [[0, -1], [-1, -1], [1, -1], [-1, 1], [1, 1]],
  5: GOLD, 6: [], 7: [], 8: KING8, 9: GOLD, 10: GOLD, 11: GOLD, 12: GOLD, 13: ORTH, 14: DIAG,
};
const SLIDES = { 2: [[0, -1]], 6: DIAG, 7: ORTH, 13: DIAG, 14: ORTH };

export const base = t => UNPROMOTE[t];
export const fileOf = i => 9 - (i % 9);
export const rankOf = i => Math.floor(i / 9) + 1;
export const sqOf = (file, rank) => (rank - 1) * 9 + (9 - file);
export const sqName = i => `${fileOf(i)}${String.fromCharCode(96 + rankOf(i))}`;
export const sqFromName = s => sqOf(+s[0], s.charCodeAt(1) - 96);

function canReach(t, dc, dr, dist) {
  // 駒 t（先手の向き）が (dc,dr) の方向へ dist マス動けるか
  if (dist === 1) for (const [a, b] of STEPS[t]) if (a === dc && b === dr) return true;
  const sl = SLIDES[t];
  if (sl) for (const [a, b] of sl) if (a === dc && b === dr) return true;
  return false;
}

export class Position {
  constructor() {
    this.board = new Int8Array(81);
    this.hands = [new Int8Array(9), new Int8Array(9)]; // [先手, 後手][駒種1..7]
    this.turn = 0; // 0: 先手, 1: 後手
  }

  static fromSFEN(sfen) {
    const p = new Position();
    let s = String(sfen).trim().replace(/^position\s+/, '').replace(/^sfen\s+/, '');
    if (s === 'startpos') s = 'lnsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL b - 1';
    const [bd, tn, hd] = s.split(/\s+/);
    const rows = (bd || '').split('/');
    if (rows.length !== 9) throw new Error('SFEN の段の数が9ではありません');
    rows.forEach((row, r) => {
      let c = 0, pro = false;
      for (const ch of row) {
        if (/\d/.test(ch)) { c += +ch; continue; }
        if (ch === '+') { pro = true; continue; }
        const t = SFEN_CH.indexOf(ch.toUpperCase());
        if (t < 1 || c > 8) throw new Error('SFEN に読めない駒があります');
        const v = pro ? PROMOTE_TO[t] : t;
        if (pro && !v) throw new Error('成れない駒に + が付いています');
        p.board[r * 9 + c] = ch === ch.toUpperCase() ? v : -v;
        c++; pro = false;
      }
      if (c !== 9) throw new Error('SFEN の筋の数が9ではありません');
    });
    p.turn = tn === 'w' ? 1 : 0;
    if (hd && hd !== '-') {
      let n = '';
      for (const ch of hd) {
        if (/\d/.test(ch)) { n += ch; continue; }
        const t = SFEN_CH.indexOf(ch.toUpperCase());
        if (t < 1 || t > 7) throw new Error('持ち駒に読めない駒があります');
        p.hands[ch === ch.toUpperCase() ? 0 : 1][t] += n ? +n : 1;
        n = '';
      }
    }
    return p;
  }

  // BOD（柿木形式の局面図）を読む。盤の行（| で囲まれた9マス）と「先手の持駒」「後手の持駒」「後手番」を使う
  static fromBOD(text) {
    const p = new Position();
    const NAMES = { '歩': 1, '香': 2, '桂': 3, '銀': 4, '金': 5, '角': 6, '飛': 7, '玉': 8, '王': 8, 'と': 9, '杏': 10, '圭': 11, '全': 12, '馬': 13, '龍': 14, '竜': 14 };
    const KN = '〇一二三四五六七八九十';
    const lines = String(text).replace(/｜/g, '|').split(/\r?\n/);
    const rows = lines.filter(l => /^\|.*\|/.test(l.trim()) && !/^\|?[-+]+\|?$/.test(l.trim()));
    if (rows.length !== 9) throw new Error('BOD の盤の行が9行ではありません');
    rows.forEach((l, r) => {
      const body = l.trim().slice(1, l.trim().lastIndexOf('|'));
      // 1マスは2文字（先頭が v なら後手、空白なら先手、「・」は空き）
      const cells = [];
      for (let i = 0; i + 1 < body.length + 1 && cells.length < 9; i += 2) cells.push(body.slice(i, i + 2));
      if (cells.length !== 9) throw new Error(`BOD の${r + 1}段目が読めません`);
      cells.forEach((cell, c) => {
        const ch = cell[1], gote = cell[0] === 'v' || cell[0] === 'V';
        if (ch === '・' || ch === ' ' || ch === undefined) return;
        const t = NAMES[ch];
        if (!t) throw new Error(`BOD に読めない駒があります（${ch}）`);
        p.board[r * 9 + c] = gote ? -t : t;
      });
    });
    const hand = (label, side) => {
      const l = lines.find(x => x.startsWith(label));
      if (!l) return;
      const body = l.slice(l.indexOf('：') + 1).trim();
      if (!body || body === 'なし') return;
      for (const tok of body.split(/[\s　]+/).filter(Boolean)) {
        const t = NAMES[tok[0]];
        if (!t || t > 7) continue;
        let n = 1;
        const rest = tok.slice(1);
        if (rest) n = rest === '十' ? 10 : rest.startsWith('十') ? 10 + KN.indexOf(rest[1]) : KN.indexOf(rest[0]);
        p.hands[side][t] += n > 0 ? n : 1;
      }
    };
    hand('先手の持駒', 0); hand('下手の持駒', 0);
    hand('後手の持駒', 1); hand('上手の持駒', 1);
    p.turn = lines.some(l => /^後手番|^上手番/.test(l.trim())) ? 1 : 0;
    return p;
  }

  clone() {
    const p = new Position();
    p.board.set(this.board); p.hands[0].set(this.hands[0]); p.hands[1].set(this.hands[1]); p.turn = this.turn;
    return p;
  }

  toSFEN(ply = 1) {
    const rows = [];
    for (let r = 0; r < 9; r++) {
      let s = '', e = 0;
      for (let c = 0; c < 9; c++) {
        const v = this.board[r * 9 + c];
        if (!v) { e++; continue; }
        if (e) { s += e; e = 0; }
        const t = Math.abs(v), ch = SFEN_CH[base(t)];
        s += (t > 8 ? '+' : '') + (v > 0 ? ch : ch.toLowerCase());
      }
      if (e) s += e;
      rows.push(s);
    }
    let h = '';
    for (const side of [0, 1]) for (const t of HAND_ORDER) {
      const n = this.hands[side][t];
      if (n) h += (n > 1 ? n : '') + (side === 0 ? SFEN_CH[t] : SFEN_CH[t].toLowerCase());
    }
    return `${rows.join('/')} ${this.turn ? 'w' : 'b'} ${h || '-'} ${ply}`;
  }

  key() { return this.toSFEN(1); }

  own(v, side = this.turn) { return side === 0 ? v > 0 : v < 0; }

  kingSq(side) {
    const k = side === 0 ? K : -K;
    for (let i = 0; i < 81; i++) if (this.board[i] === k) return i;
    return -1;
  }

  // byside の駒が i に利いているか
  attacked(i, byside) {
    const c0 = i % 9, r0 = Math.floor(i / 9);
    const sgn = byside === 0 ? 1 : -1;
    for (const [dc, dr] of KING8) {
      let c = c0 + dc, r = r0 + dr, dist = 1;
      while (c >= 0 && c < 9 && r >= 0 && r < 9) {
        const v = this.board[r * 9 + c];
        if (v) {
          if (Math.sign(v) === sgn) {
            // 駒から見た i への向き。後手は向きを反転して先手の表で調べる
            let mc = -dc, mr = -dr;
            if (byside === 1) { mc = -mc; mr = -mr; }
            if (canReach(Math.abs(v), mc, mr, dist)) return true;
          }
          break;
        }
        c += dc; r += dr; dist++;
      }
    }
    // 桂
    const nr = byside === 0 ? r0 + 2 : r0 - 2;
    if (nr >= 0 && nr < 9) for (const dc of [-1, 1]) {
      const c = c0 + dc;
      if (c >= 0 && c < 9 && this.board[nr * 9 + c] === sgn * N) return true;
    }
    return false;
  }

  isCheck(side = this.turn) {
    const k = this.kingSq(side);
    return k >= 0 && this.attacked(k, 1 - side);
  }

  // 合法手の候補（自玉への王手放置は含む）
  pseudoMoves() {
    const out = [], side = this.turn, sgn = side === 0 ? 1 : -1;
    const fwd = side === 0 ? 1 : -1; // 先手の向きの dr を実際の dr にする係数
    for (let i = 0; i < 81; i++) {
      const v = this.board[i];
      if (!v || Math.sign(v) !== sgn) continue;
      const t = Math.abs(v), c0 = i % 9, r0 = Math.floor(i / 9);
      const add = to => this._addMove(out, i, to, t, side);
      for (const [dc, dr] of STEPS[t]) {
        const c = c0 + dc * fwd, r = r0 + dr * fwd;
        if (c < 0 || c > 8 || r < 0 || r > 8) continue;
        const w = this.board[r * 9 + c];
        if (w && Math.sign(w) === sgn) continue;
        add(r * 9 + c);
      }
      const sl = SLIDES[t];
      if (sl) for (const [dc, dr] of sl) {
        let c = c0 + dc * fwd, r = r0 + dr * fwd;
        while (c >= 0 && c < 9 && r >= 0 && r < 9) {
          const w = this.board[r * 9 + c];
          if (w && Math.sign(w) === sgn) break;
          add(r * 9 + c);
          if (w) break;
          c += dc * fwd; r += dr * fwd;
        }
      }
    }
    // 打つ手
    const hand = this.hands[side];
    const pawnFiles = new Array(9).fill(false);
    for (let i = 0; i < 81; i++) if (this.board[i] === sgn * P) pawnFiles[i % 9] = true;
    for (let t = 1; t <= 7; t++) {
      if (!hand[t]) continue;
      for (let i = 0; i < 81; i++) {
        if (this.board[i]) continue;
        const rr = side === 0 ? Math.floor(i / 9) : 8 - Math.floor(i / 9); // 相手陣の奥からの段（0が最奥）
        if ((t === P || t === L) && rr === 0) continue;
        if (t === N && rr <= 1) continue;
        if (t === P && pawnFiles[i % 9]) continue;
        out.push({ from: -1, to: i, piece: t, promote: false });
      }
    }
    return out;
  }

  _addMove(out, from, to, t, side) {
    const rTo = Math.floor(to / 9), rFrom = Math.floor(from / 9);
    const inZone = r => (side === 0 ? r <= 2 : r >= 6);
    const rr = side === 0 ? rTo : 8 - rTo;
    const promotable = t >= 1 && t <= 7 && t !== G && t !== K;
    const mustPromote = ((t === P || t === L) && rr === 0) || (t === N && rr <= 1);
    if (promotable && (inZone(rTo) || inZone(rFrom))) out.push({ from, to, piece: t, promote: true });
    if (!mustPromote) out.push({ from, to, piece: t, promote: false });
  }

  play(m) {
    // 新しい局面を返す（元の局面は変えない）
    const p = this.clone(), side = this.turn, sgn = side === 0 ? 1 : -1;
    if (m.from < 0) {
      p.hands[side][m.piece]--;
      p.board[m.to] = sgn * m.piece;
    } else {
      const cap = p.board[m.to];
      if (cap) p.hands[side][base(Math.abs(cap))]++;
      const t = Math.abs(p.board[m.from]);
      p.board[m.to] = sgn * (m.promote ? PROMOTE_TO[t] : t);
      p.board[m.from] = 0;
    }
    p.turn = 1 - side;
    return p;
  }

  legalMoves() {
    const out = [], side = this.turn;
    for (const m of this.pseudoMoves()) {
      const q = this.play(m);
      if (q.isCheck(side)) continue;
      if (m.from < 0 && m.piece === P && q.isCheck(q.turn) && !q.hasLegalMove()) continue; // 打ち歩詰め
      out.push(m);
    }
    return out;
  }

  hasLegalMove() {
    const side = this.turn;
    for (const m of this.pseudoMoves()) {
      const q = this.play(m);
      if (!q.isCheck(side)) return true;
    }
    return false;
  }

  findMove(usi) {
    const m = parseUSI(usi);
    if (!m) return null;
    for (const x of this.legalMoves()) if (sameMove(x, m)) return x;
    return null;
  }

  flipTurn() { const p = this.clone(); p.turn = 1 - p.turn; return p; }

  // 駒数などの検査。日本語の問題点の配列を返す
  validate() {
    const errs = [], cnt = {}, kings = [0, 0];
    for (let i = 0; i < 81; i++) {
      const v = this.board[i];
      if (!v) continue;
      const t = base(Math.abs(v));
      cnt[t] = (cnt[t] || 0) + 1;
      if (t === K) kings[v > 0 ? 0 : 1]++;
      const rr = v > 0 ? Math.floor(i / 9) : 8 - Math.floor(i / 9);
      const a = Math.abs(v);
      if (((a === P || a === L) && rr === 0) || (a === N && rr <= 1)) errs.push(`${sqLabel(i)}の${KANJI[a]}は動けない位置にあります`);
    }
    for (const s of [0, 1]) for (let t = 1; t <= 7; t++) cnt[t] = (cnt[t] || 0) + this.hands[s][t];
    for (let t = 1; t <= 8; t++) if ((cnt[t] || 0) > TOTAL[t]) errs.push(`${KANJI[t]}が多すぎます（${cnt[t]}枚）`);
    if (kings[0] !== 1 || kings[1] !== 1) errs.push('玉は先手・後手1枚ずつ必要です');
    for (const s of [0, 1]) {
      const files = new Array(9).fill(0);
      for (let i = 0; i < 81; i++) if (this.board[i] === (s === 0 ? P : -P)) files[i % 9]++;
      if (files.some(n => n > 1)) errs.push(`${s === 0 ? '先手' : '後手'}に二歩があります`);
    }
    if (!errs.length) {
      if (this.isCheck(1 - this.turn)) errs.push('手番でない側の玉に王手がかかっています（手番が逆かもしれません）');
      else if (!this.hasLegalMove()) errs.push('手番側に指せる手がありません（すでに詰んでいます）');
    }
    return errs;
  }

  // 指し手の日本語表記（この局面で指す手）
  moveJa(m, prevTo = -1) {
    const mark = this.turn === 0 ? '▲' : '△';
    const dest = prevTo === m.to ? '同' : `${ZEN[fileOf(m.to)]}${KAN[rankOf(m.to)]}`;
    if (m.from < 0) {
      // 盤上の駒でも同じ所へ動ける場合だけ「打」を付けるのが正式だが、分かりやすさのため常に付ける
      return `${mark}${dest}${KANJI[m.piece]}打`;
    }
    const t = Math.abs(this.board[m.from]);
    let s = `${mark}${dest}${KANJI[t]}${disambig(this, m, t)}`;
    if (m.promote) s += '成';
    else if (t <= 7 && t !== G && t !== K) {
      const inZone = r => (this.turn === 0 ? r <= 3 : r >= 7);
      if (inZone(rankOf(m.to)) || inZone(rankOf(m.from))) s += '不成';
    }
    return s;
  }

  pvJa(usiList, limit = 40) {
    let p = this, prev = -1;
    const out = [];
    for (const u of usiList.slice(0, limit)) {
      const m = p.findMove(u);
      if (!m) break;
      out.push(p.moveJa(m, prev));
      prev = m.to;
      p = p.play(m);
    }
    return out;
  }

  toBOD(title = '') {
    const lines = [];
    if (title) lines.push(`# ${title}`);
    lines.push('後手の持駒：' + handStr(this.hands[1]));
    lines.push('  ９ ８ ７ ６ ５ ４ ３ ２ １');
    lines.push('+---------------------------+');
    for (let r = 0; r < 9; r++) {
      let s = '|';
      for (let c = 0; c < 9; c++) {
        const v = this.board[r * 9 + c];
        s += v ? (v < 0 ? 'v' : ' ') + BOD_KANJI[Math.abs(v)] : ' ・';
      }
      lines.push(s + '|' + KAN[r + 1]);
    }
    lines.push('+---------------------------+');
    lines.push('先手の持駒：' + handStr(this.hands[0]));
    if (this.turn === 1) lines.push('後手番');
    return lines.join('\n') + '\n';
  }
}

function disambig(pos, m, t) {
  // 同じ種類の駒が同じマスに動ける場合の「右・左・上・引・寄・直」
  const side = pos.turn, sgn = side === 0 ? 1 : -1;
  const others = pos.legalMoves().filter(x => x.from >= 0 && x.from !== m.from && x.to === m.to && pos.board[x.from] === sgn * t && x.promote === m.promote);
  if (!others.length) return '';
  const f = sq => (side === 0 ? { c: sq % 9, r: Math.floor(sq / 9) } : { c: 8 - (sq % 9), r: 8 - Math.floor(sq / 9) });
  const a = f(m.from), to = f(m.to);
  const dr = to.r - a.r; // 負なら前進
  const vert = dr < 0 ? '上' : dr > 0 ? '引' : '寄';
  const sameVert = others.filter(x => { const b = f(x.from); const d = to.r - b.r; return Math.sign(d) === Math.sign(dr); });
  if (!sameVert.length) return vert;
  if ((t === G || t === S || t > 8) && a.c === to.c && dr < 0) return '直';
  const allC = [a.c, ...sameVert.map(x => f(x.from).c)];
  // 先手から見て右は列番号が大きい（1筋側）
  const right = a.c === Math.max(...allC), left = a.c === Math.min(...allC);
  const h = right ? '右' : left ? '左' : '';
  return h + (sameVert.length >= 2 || !h ? vert : '');
}

function sqLabel(i) { return `${ZEN[fileOf(i)]}${KAN[rankOf(i)]}`; }

function handStr(h) {
  const out = [];
  for (const t of HAND_ORDER) {
    const n = h[t];
    if (n) out.push(BOD_KANJI[t] + (n > 1 ? kanCount(n) : ''));
  }
  return out.length ? out.join('　') + '　' : 'なし';
}

function kanCount(n) {
  if (n <= 10) return '〇一二三四五六七八九十'[n];
  return '十' + '〇一二三四五六七八九'[n - 10];
}

export function parseUSI(u) {
  if (!u || typeof u !== 'string') return null;
  if (u[1] === '*') {
    const t = SFEN_CH.indexOf(u[0]);
    if (t < 1 || t > 7) return null;
    return { from: -1, to: sqFromName(u.slice(2, 4)), piece: t, promote: false };
  }
  if (!/^[1-9][a-i][1-9][a-i]\+?$/.test(u)) return null;
  return { from: sqFromName(u.slice(0, 2)), to: sqFromName(u.slice(2, 4)), piece: 0, promote: u.endsWith('+') };
}

export function toUSI(m) {
  if (m.from < 0) return `${SFEN_CH[m.piece]}*${sqName(m.to)}`;
  return sqName(m.from) + sqName(m.to) + (m.promote ? '+' : '');
}

export function sameMove(a, b) {
  return a.from === b.from && a.to === b.to && !!a.promote === !!b.promote && (a.from >= 0 || a.piece === b.piece);
}
