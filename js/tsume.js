// 王手だけで詰ませる詰将棋ソルバー（攻め方は最短、玉方は最長抵抗）と、変化を含む手順の木。
// 重い計算なので、画面からは tsume-worker.js 経由で呼ぶ。
//
// 木の形（アプリ全体で共通）:
//   攻め方ノード {m: USI, j: 日本語, d: [玉方ノード...]}   d が空 = その手で詰み
//   玉方ノード   {m: USI, j: 日本語, n: 残り手数, a: [攻め方ノード...]}  先頭が本手順
import { Position, toUSI, P, N, L, B, R, promoted } from './shogi.js';

class Timeout extends Error {}

export function solve(sfen, maxPly = 15, timeLimitSec = 20) {
  const ctx = { memo: new Map(), deadline: Date.now() + timeLimitSec * 1000, nodes: 0 };
  let root;
  try { root = Position.fromSFEN(sfen); } catch (e) { return { error: e.message }; }
  try {
    const n = shortest(ctx, root, maxPly);
    if (n == null) return null;
    const tree = buildAtt(ctx, root, n, -1);
    const solution = [];
    let nodes = tree;
    while (nodes.length) {
      solution.push(nodes[0].m);
      if (!nodes[0].d.length) break;
      solution.push(nodes[0].d[0].m);
      nodes = nodes[0].d[0].a;
    }
    return { len: n, answerJa: mainLine(tree).join(' ') + ` まで${n}手詰`, solution, variations: variations(tree), tree };
  } catch (e) {
    if (e instanceof Timeout) return { timeout: true };
    throw e;
  }
}

// 王手をかけたあと（玉方の手番）の局面で、まだ詰ませられるかを調べる（別の詰み手順の判定用）
// 返り値: {len: 攻め方が指した手を含まない残り手数, d: 玉方ノードの配列（先頭が本手順）} / null / {timeout:true}
export function solveDefense(sfen, maxPly = 15, timeLimitSec = 8, prevTo = -1) {
  const ctx = { memo: new Map(), deadline: Date.now() + timeLimitSec * 1000, nodes: 0 };
  let pos;
  try { pos = Position.fromSFEN(sfen); } catch (e) { return { error: e.message }; }
  if (!pos.isCheck()) return null;
  try {
    for (let k = 0; k <= maxPly; k += 2) {
      if (!dfn(ctx, pos, k)) continue;
      return { len: k, d: buildDef(ctx, pos, k, prevTo) };
    }
    return null;
  } catch (e) {
    if (e instanceof Timeout) return { timeout: true };
    throw e;
  }
}

function tick(ctx) {
  if ((++ctx.nodes & 1023) === 0 && Date.now() > ctx.deadline) throw new Timeout();
}

// 王手になる合法手を [手, 指したあとの局面] の組で返す（並びは legalMoves と同じ）。
// 王手になりえない手は指してみる前に除いて、局面を作る回数を減らす。
function checks(pos) {
  const side = pos.turn, ek = pos.kingSq(1 - side);
  if (ek < 0) return [];
  const out = [];
  for (const m of pos.pseudoMoves()) {
    if (!mayCheck(pos, m, ek)) continue;
    const q = pos.play(m);
    if (q.isCheck(side) || !q.isCheck()) continue;
    if (m.from < 0 && m.piece === P && !q.hasLegalMove()) continue; // 打ち歩詰め
    out.push([m, q]);
  }
  return out;
}

// 合法手を [手, 指したあとの局面] の組で返す（並びは legalMoves と同じ）。first なら1つ見つけた時点で返す
function legalNext(pos, first = false) {
  const side = pos.turn, out = [];
  for (const m of pos.pseudoMoves()) {
    const q = pos.play(m);
    if (q.isCheck(side)) continue;
    if (m.from < 0 && m.piece === P && q.isCheck() && !q.hasLegalMove()) continue; // 打ち歩詰め
    out.push([m, q]);
    if (first) break;
  }
  return out;
}

// その手が相手玉 ek に王手をかける可能性があるか（多めに true を返す。最後は指して確かめる）
function mayCheck(pos, m, ek) {
  const kc = ek % 9, kr = Math.floor(ek / 9);
  // 動いた駒の筋を空けて、後ろの駒で王手になる（空き王手）かもしれない
  if (m.from >= 0) {
    const dc = kc - m.from % 9, dr = kr - Math.floor(m.from / 9);
    if (dc === 0 || dr === 0 || Math.abs(dc) === Math.abs(dr)) return true;
  }
  const t = m.from < 0 ? m.piece : (m.promote ? promoted(m.piece) : m.piece);
  let dc = kc - m.to % 9, dr = kr - Math.floor(m.to / 9);
  if (pos.turn === 1) { dc = -dc; dr = -dr; } // 先手の向きにそろえる
  const ac = Math.abs(dc), ar = Math.abs(dr);
  if (ac <= 1 && ar <= 1) return true; // となりのマス
  if (t === N && ac === 1 && dr === -2) return true; // 桂
  if (t === L) return dc === 0 && dr < 0;
  if (t === B || t === 13) return ac === ar;
  if (t === R || t === 14) return dc === 0 || dr === 0;
  return false;
}

function att(ctx, pos, n) {
  if (n <= 0) return false;
  tick(ctx);
  const k = pos.key() + '|a';
  const known = recall(ctx, k, n);
  if (known != null) return known;
  let r = false;
  for (const [, q] of checks(pos)) if (dfn(ctx, q, n - 1)) { r = true; break; }
  remember(ctx, k, n, r);
  return r;
}

function dfn(ctx, pos, n) {
  const k = pos.key() + '|d';
  const known = recall(ctx, k, n);
  if (known != null) return known;
  let r;
  if (n <= 0) r = !legalNext(pos, true).length;
  else {
    const next = legalNext(pos);
    r = true; // 逃げ道がなければ詰み（打ち歩詰めは legalNext 側で除外済み）
    for (const [, q] of next) if (!att(ctx, q, n - 1)) { r = false; break; }
  }
  remember(ctx, k, n, r);
  return r;
}

// 手数を深くして読み直すときに、浅い手数で調べた結果を使い回すための記録。
// 「n手で詰む」ならそれより長い手数でも詰み、「n手では詰まない」ならそれより短い手数でも詰まない。
// そこで局面ごとに、詰むとわかった最短の手数 t と、詰まないとわかった最長の手数 f だけを覚えておく。
function recall(ctx, k, n) {
  const e = ctx.memo.get(k);
  if (!e) return null;
  if (n >= e.t) return true;
  if (n <= e.f) return false;
  return null;
}

// recall() 用に、調べた結果を記録する
function remember(ctx, k, n, r) {
  let e = ctx.memo.get(k);
  if (!e) { e = { t: Infinity, f: -Infinity }; ctx.memo.set(k, e); }
  if (r) e.t = Math.min(e.t, n);
  else e.f = Math.max(e.f, n);
}

function shortest(ctx, pos, maxPly) {
  for (let n = 1; n <= maxPly; n += 2) if (att(ctx, pos, n)) return n;
  return null;
}

function buildAtt(ctx, pos, n, prevTo) {
  const nodes = [];
  for (const [m, q] of checks(pos)) {
    if (!dfn(ctx, q, n - 1)) continue;
    nodes.push({ m: toUSI(m), j: pos.moveJa(m, prevTo), d: buildDef(ctx, q, n - 1, m.to) });
  }
  return nodes;
}

function buildDef(ctx, pos, n, prevTo) {
  const moves = pos.legalMoves();
  if (!moves.length) return [];
  const out = [];
  for (const m of moves) {
    const q = pos.play(m);
    const L = shortest(ctx, q, n - 1);
    out.push({ m: toUSI(m), j: pos.moveJa(m, prevTo), n: L + 1, a: buildAtt(ctx, q, L, m.to), drop: m.from < 0 });
  }
  // 本手順: 最長抵抗。同じ長さなら合駒（打）より玉の移動・駒取りを先に
  out.sort((a, b) => (b.n - a.n) || (a.drop - b.drop));
  for (const x of out) delete x.drop;
  return out;
}

export function mainLine(nodes) {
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

function variations(nodes, path = [], out = []) {
  path = [...path];
  while (nodes.length) {
    const a = nodes[0];
    path.push(a.m);
    if (!a.d.length) break;
    for (const d of a.d.slice(1)) {
      const line = [d.j, ...mainLine(d.a)];
      const p = [...path, d.m];
      out.push({ ply: p.length, line: line.join(' '), len: path.length + line.length, path: p });
      variations(d.a, p, out);
    }
    const d = a.d[0];
    path.push(d.m);
    nodes = d.a;
  }
  return out;
}

// 手順がすべて王手か（長手数で木を作れなかったときの判定用）
export function allChecks(sfen, pv) {
  let p = Position.fromSFEN(sfen);
  for (let i = 0; i < pv.length; i++) {
    const m = p.findMove(pv[i]);
    if (!m) return false;
    p = p.play(m);
    if (i % 2 === 0 && !p.isCheck()) return false;
  }
  return true;
}
