// 王手だけで詰ませる詰将棋ソルバー（攻め方は最短、玉方は最長抵抗）と、変化を含む手順の木。
// 重い計算なので、画面からは tsume-worker.js 経由で呼ぶ。
//
// 木の形（アプリ全体で共通）:
//   攻め方ノード {m: USI, j: 日本語, d: [玉方ノード...]}   d が空 = その手で詰み
//   玉方ノード   {m: USI, j: 日本語, n: 残り手数, a: [攻め方ノード...]}  先頭が本手順
import { Position, toUSI, P } from './shogi.js';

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

function checks(pos) {
  const out = [];
  for (const m of pos.legalMoves()) {
    const q = pos.play(m);
    if (q.isCheck()) out.push([m, q]);
  }
  return out;
}

function att(ctx, pos, n) {
  if (n <= 0) return false;
  tick(ctx);
  const k = pos.key() + '|a' + n;
  if (ctx.memo.has(k)) return ctx.memo.get(k);
  let r = false;
  for (const [, q] of checks(pos)) if (dfn(ctx, q, n - 1)) { r = true; break; }
  ctx.memo.set(k, r);
  return r;
}

function dfn(ctx, pos, n) {
  const k = pos.key() + '|d' + n;
  if (ctx.memo.has(k)) return ctx.memo.get(k);
  const moves = pos.legalMoves();
  let r;
  if (!moves.length) r = true; // 打ち歩詰めは legalMoves 側で除外済み
  else if (n <= 0) r = false;
  else {
    r = true;
    for (const m of moves) if (!att(ctx, pos.play(m), n - 1)) { r = false; break; }
  }
  ctx.memo.set(k, r);
  return r;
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
