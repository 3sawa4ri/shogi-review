// 棋譜ファイル（KIF / KIFU / CSA）を読み、開始局面と指し手（USI）の列にする
// 返り値 { startSfen, moves:[USI], info:{sente, gote, title}, stop:'投了など' }
import { Position, sqOf, sqName, sqFromName, fileOf, rankOf, KANJI } from './shogi.js';

const HIRATE = 'lnsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL b - 1';
// 手合割（駒落ちは上手＝後手から指す）
const HANDICAP = {
  '平手': HIRATE,
  '香落ち': 'lnsgkgsn1/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL w - 1',
  '右香落ち': '1nsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL w - 1',
  '角落ち': 'lnsgkgsnl/1r7/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL w - 1',
  '飛車落ち': 'lnsgkgsnl/7b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL w - 1',
  '飛香落ち': 'lnsgkgsn1/7b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL w - 1',
  '二枚落ち': 'lnsgkgsnl/9/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL w - 1',
  '四枚落ち': '1nsgkgsn1/9/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL w - 1',
  '六枚落ち': '2sgkgs2/9/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL w - 1',
  '八枚落ち': '3gkg3/9/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL w - 1',
  '十枚落ち': '4k4/9/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL w - 1',
};
const KIF_PIECE = [['成香', 'L', 1], ['成桂', 'N', 1], ['成銀', 'S', 1], ['歩', 'P'], ['香', 'L'], ['桂', 'N'], ['銀', 'S'], ['金', 'G'], ['角', 'B'], ['飛', 'R'], ['玉', 'K'], ['王', 'K'],
  ['と', 'P', 1], ['杏', 'L', 1], ['圭', 'N', 1], ['全', 'S', 1], ['馬', 'B', 1], ['龍', 'R', 1], ['竜', 'R', 1]];
const CSA_PIECE = { FU: 'P', KY: 'L', KE: 'N', GI: 'S', KI: 'G', KA: 'B', HI: 'R', OU: 'K', TO: 'P', NY: 'L', NK: 'N', NG: 'S', UM: 'B', RY: 'R' };
const CSA_PROMOTED = new Set(['TO', 'NY', 'NK', 'NG', 'UM', 'RY']);
const ZEN = '０１２３４５６７８９';
const KAN = '〇一二三四五六七八九';
const END_WORDS = /^(投了|中断|千日手|持将棋|詰み|切れ負け|反則勝ち|反則負け|入玉勝ち|不戦勝|不戦敗|封じ手)/;

// ファイルの中身を文字列にする（UTF-8 でなければ Shift_JIS とみなす）
export function decodeKifu(buf) {
  const u8 = new Uint8Array(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(u8).replace(/^﻿/, ''); }
  catch (e) { return new TextDecoder('shift_jis').decode(u8); }
}

// 文字列を読む。KIF か CSA かは中身で見分ける
export function parseKifu(text) {
  const s = String(text || '').replace(/\r\n?/g, '\n');
  const csa = /^\s*(V2|PI|P1|N[+-]|[+-]\d{4}[A-Z]{2})/m.test(s) && !/手数[-－]{2,}|^\s*1\s+\S/m.test(s);
  const g = csa ? parseCSA(s) : parseKIF(s);
  if (!g.moves.length) throw new Error('指し手が見つかりませんでした（KIF か CSA の棋譜を選んでください）');
  return g;
}

// 指し手の列から、各手の前の局面（SFEN）を返す。[{ply, sfen, move, moveJa}]（ply は何手目の前か、1から）
export function positionsOf(g) {
  let p = Position.fromSFEN(g.startSfen), prev = -1;
  const out = [];
  g.moves.forEach((u, i) => {
    const m = p.findMove(u);
    out.push({ ply: i + 1, sfen: p.toSFEN(), move: u, moveJa: p.moveJa(m, prev) });
    prev = sqFromName(u.slice(2, 4));
    p = p.play(m);
  });
  out.push({ ply: g.moves.length + 1, sfen: p.toSFEN(), move: '', moveJa: '' }); // 最後の局面
  return out;
}

// 開始局面（Position）と指し手（USI）の列から KIF の文字列を作る。end は終わり方（投了・詰み・中断など）、at は始めた時刻
export function toKIF(start, moves, { sente = '', gote = '', end = '中断', at = 0 } = {}) {
  const z = n => String(n).padStart(2, '0'), d = new Date(at);
  const out = at ? [`開始日時：${d.getFullYear()}/${z(d.getMonth() + 1)}/${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}`] : [];
  out.push(start.toBOD().trimEnd(), `先手：${sente}`, `後手：${gote}`, '手数----指手---------消費時間--');
  const row = (k, t) => out.push(`${String(k).padStart(4)} ${t}`);
  let p = start, prev = -1;
  moves.forEach((u, i) => {
    const m = p.findMove(u);
    const dest = m.to === prev ? '同　' : ZEN[fileOf(m.to)] + KAN[rankOf(m.to)];
    const what = m.from < 0 ? `${KANJI[m.piece]}打` : `${KANJI[Math.abs(p.board[m.from])]}${m.promote ? '成' : ''}(${fileOf(m.from)}${rankOf(m.from)})`;
    row(i + 1, `${dest}${what}   ( 0:00/00:00:00)`);
    prev = m.to;
    p = p.play(m);
  });
  row(moves.length + 1, end);
  return out.join('\n') + '\n';
}
const sq = (file, rank) => sqName(sqOf(file, rank));

// KIF（柿木形式）
function parseKIF(s) {
  const lines = s.split('\n');
  const info = { sente: '', gote: '', title: '' };
  let start = HIRATE;
  const head = (k) => { const l = lines.find(x => x.startsWith(k + '：') || x.startsWith(k + ':')); return l ? l.slice(k.length + 1).trim() : ''; };
  info.sente = head('先手') || head('下手');
  info.gote = head('後手') || head('上手');
  info.title = head('棋戦') || head('表題') || head('開始日時');
  const h = head('手合割');
  if (h && h !== '平手') {
    if (!HANDICAP[h]) throw new Error(`手合割「${h}」には対応していません`);
    start = HANDICAP[h];
  }
  // 局面図（BOD）があればそこから始める
  if (lines.some(l => /^\s*[|｜]/.test(l))) {
    const bod = lines.filter(l => !/^\s*\d+\s/.test(l)).join('\n');
    try { start = Position.fromBOD(bod).toSFEN(); } catch (e) { throw new Error('局面図が読めません: ' + e.message); }
  }
  let p = Position.fromSFEN(start);
  const moves = [];
  let prevTo = null, stop = '';
  for (const raw of lines) {
    if (/^変化[：:]/.test(raw)) break; // 変化（分岐）は読まない
    const m = raw.match(/^\s*(\d+)\s+(\S+)(?:[\s　]+(\S*))?/);
    if (!m) continue;
    let t = m[2].replace(/^[▲△☗☖]/, '');
    if (t.startsWith('同') && m[3] && !/^\(/.test(m[3]) && t === '同') t += m[3]; // 「同　歩(76)」
    if (END_WORDS.test(t)) { stop = t.match(END_WORDS)[1]; break; }
    const usi = kifMove(t, prevTo, p);
    if (!usi) throw new Error(`${m[1]}手目「${t}」が読めません`);
    const mv = p.findMove(usi);
    if (!mv) throw new Error(`${m[1]}手目「${t}」は指せない手です`);
    moves.push(usi);
    prevTo = usi.slice(2, 4);
    p = p.play(mv);
  }
  return { startSfen: start, moves, info, stop };
}

// KIF の1手（例: ７六歩(77)、同　歩(76)、５五角打、２二角成(88)）を USI にする
function kifMove(t, prevTo, pos) {
  t = t.replace(/[\s　]/g, '');
  let to, rest;
  if (t.startsWith('同')) { if (!prevTo) return null; to = prevTo; rest = t.slice(1); }
  else {
    const f = ZEN.indexOf(t[0]) >= 1 ? ZEN.indexOf(t[0]) : +t[0];
    const r = KAN.indexOf(t[1]) >= 1 ? KAN.indexOf(t[1]) : +t[1];
    if (!(f >= 1 && f <= 9 && r >= 1 && r <= 9)) return null;
    to = sq(f, r); rest = t.slice(2);
  }
  const pc = KIF_PIECE.find(([n]) => rest.startsWith(n));
  if (!pc) return null;
  rest = rest.slice(pc[0].length);
  const from = rest.match(/\((\d)(\d)\)/);
  const promote = /^成/.test(rest);
  if (!from || /^打/.test(rest)) {
    if (pc[2] || pc[1] === 'K') return null;
    return `${pc[1]}*${to}`;
  }
  return sq(+from[1], +from[2]) + to + (promote ? '+' : '');
}

// CSA 形式
function parseCSA(s) {
  const info = { sente: '', gote: '', title: '' };
  const items = [];
  for (const line of s.split('\n')) {
    if (line.startsWith("'")) continue;
    for (const x of line.split(',')) if (x.trim()) items.push(x.trim());
  }
  // 開始局面
  const board = Array.from({ length: 9 }, () => Array(9).fill(''));
  const hands = { '+': '', '-': '' };
  let turn = 'b', hasP = false, pi = null;
  for (const x of items) {
    if (x.startsWith('N+')) info.sente = x.slice(2);
    else if (x.startsWith('N-')) info.gote = x.slice(2);
    else if (x.startsWith('$EVENT:')) info.title = x.slice(7);
    else if (x.startsWith('PI')) pi = x.slice(2);
    else if (/^P[1-9]/.test(x)) {
      hasP = true;
      const r = +x[1] - 1, body = x.slice(2);
      for (let c = 0; c < 9; c++) {
        const cell = body.slice(c * 3, c * 3 + 3);
        if (/^[+-][A-Z]{2}$/.test(cell)) board[r][c] = cell;
      }
    } else if (/^P[+-]/.test(x)) {
      hasP = true;
      for (let i = 2; i + 4 <= x.length; i += 4) {
        const k = x.slice(i + 2, i + 4);
        if (x.slice(i, i + 2) === '00' && k !== 'AL') hands[x[1]] += CSA_PIECE[k] ? (x[1] === '+' ? CSA_PIECE[k] : CSA_PIECE[k].toLowerCase()) : '';
      }
    } else if (x === '+' || x === '-') turn = x === '+' ? 'b' : 'w';
  }
  let start = HIRATE;
  if (pi != null) {
    // 平手から駒を除く（例: PI82HI22KA）
    const p = Position.fromSFEN(HIRATE);
    for (let i = 0; i + 4 <= pi.length; i += 4) p.board[sqOf(+pi[i], +pi[i + 1])] = 0;
    start = p.toSFEN().replace(/ [bw] /, ` ${turn} `);
  } else if (hasP) {
    const rows = board.map(row => {
      let out = '', e = 0;
      for (const cell of row) {
        if (!cell) { e++; continue; }
        if (e) { out += e; e = 0; }
        const k = cell.slice(1), ch = CSA_PIECE[k];
        const v = (CSA_PROMOTED.has(k) ? '+' : '') + ch;
        out += cell[0] === '+' ? v : v.toLowerCase();
      }
      return out + (e || '');
    });
    const hd = hands['+'] + hands['-'];
    start = `${rows.join('/')} ${turn} ${hd || '-'} 1`;
  } else start = HIRATE.replace(/ [bw] /, ` ${turn} `);
  let p = Position.fromSFEN(start);
  const moves = [];
  let stop = '';
  for (const x of items) {
    if (x.startsWith('%')) { stop = { '%TORYO': '投了', '%CHUDAN': '中断', '%SENNICHITE': '千日手', '%JISHOGI': '持将棋', '%TSUMI': '詰み', '%TIME_UP': '切れ負け', '%KACHI': '入玉勝ち' }[x] || x; break; }
    const m = x.match(/^([+-])(\d)(\d)(\d)(\d)([A-Z]{2})$/);
    if (!m) continue;
    const [, , f1, r1, f2, r2, k] = m;
    let usi;
    if (f1 === '0') usi = `${CSA_PIECE[k]}*${sq(+f2, +r2)}`;
    else {
      const from = sqOf(+f1, +r1);
      const was = Math.abs(p.board[from]);
      usi = sq(+f1, +r1) + sq(+f2, +r2) + (CSA_PROMOTED.has(k) && was && was < 9 ? '+' : '');
    }
    const mv = p.findMove(usi);
    if (!mv) throw new Error(`${moves.length + 1}手目「${x}」は指せない手です`);
    moves.push(usi);
    p = p.play(mv);
  }
  return { startSfen: Position.fromSFEN(start).toSFEN(), moves, info, stop };
}
