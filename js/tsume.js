// 王手だけで詰ませる詰将棋ソルバー（攻め方は最短、玉方は最長抵抗）と、変化を含む手順の木。
// 重い計算なので、画面からは tsume-worker.js 経由で呼ぶ。
//
// 「この局面は n手以内に詰むか」の読みは tsume-core.wasm（元は tools/tsume-core.c。df-pn で最後まで読み切る）が行い、
// ここでは、手数を縮めて最短を確かめることと、答えの木を作ることを受け持つ。
//
// 木の形（アプリ全体で共通）:
//   攻め方ノード {m: USI, j: 日本語, d: [玉方ノード...]}   d が空 = その手で詰み
//   玉方ノード   {m: USI, j: 日本語, n: 残り手数, a: [攻め方ノード...]}  先頭が本手順
//
// 無駄合: 玉方が駒を打って王手を防いでも、その駒を取って玉方に返した局面（王手の駒が合駒のマスへ
// 近づいただけの形）が同じ残り手数で詰むなら、その合駒は無駄合として応手に数えない（柿木義一氏の方式）。
// 全詰連規約案・山田修司氏規約案の「無駄合は応手から除き、手数に含めない」に合わせたもの
import { Position, toUSI, promoted } from './shogi.js';

class Timeout extends Error {}

// ---- 読みの中心（tsume-core.wasm）とのやりとり ----
let core = null, starting = null;

// 読みの中心を用意する。solve などを呼ぶ前に1回待つ。bytes は確認テスト（Node）でファイルの中身を渡すとき用
export function ready(bytes) {
  if (!starting) starting = (async () => {
    const wasm = bytes || await (await fetch(new URL('./tsume-core.wasm', import.meta.url))).arrayBuffer();
    const x = (await WebAssembly.instantiate(wasm, { env: { now: () => Date.now() } })).instance.exports;
    // 読んだ局面の記録に使うメモリ。64MB を取れない端末では半分ずつ減らす
    for (let bits = 21; ; bits--) {
      try {
        const at = x.memory.grow((32 << bits) / 65536) * 65536;
        x.setup(at, bits);
        break;
      } catch (e) { if (bits <= 16) throw e; }
    }
    core = { x, buf: new Int8Array(x.memory.buffer, x.buffer(), 95), moves: new Uint32Array(x.memory.buffer, x.moveList(), 600) };
  })().catch(e => { starting = null; throw e; });
  return starting;
}

// 局面を渡す。読みの中心では攻め方がいつも下から攻めるので、後手が攻め方なら盤を180度回す
function load(pos, or) {
  const att = or ? pos.turn : 1 - pos.turn, b = core.buf;
  for (let i = 0; i < 81; i++) b[i] = att ? -pos.board[80 - i] : pos.board[i];
  for (let t = 1; t <= 7; t++) { b[80 + t] = pos.hands[att][t]; b[87 + t] = pos.hands[1 - att][t]; }
  core.x.load();
  return att;
}

// n手以内に詰むか（or: 攻め方の手番）。詰むなら見つかった手数、詰まないなら null、budget 局面で決まらなければ undefined
const ALL = 0xffffffff;
function prove(ctx, pos, n, or, budget = ALL, until = ctx.deadline) {
  load(pos, or);
  const r = core.x.prove(or ? 1 : 0, n, budget, until);
  if (r < 0 && Date.now() > ctx.deadline) throw new Timeout();
  return r > 0 ? core.x.length() : r === 0 ? null : undefined;
}

// 読みの中心の手の一覧（n個）を、このアプリの手の形に直す
function decode(n, att) {
  const sq = s => { const i = (Math.floor(s / 11) - 2) * 9 + s % 11 - 1; return att ? 80 - i : i; };
  const out = [];
  for (let i = 0; i < n; i++) {
    const v = core.moves[i], from = v & 255;
    out.push({ from: from ? sq(from) : -1, to: sq(v >> 8 & 255), piece: v >> 16 & 15, promote: !!(v >> 20 & 1) });
  }
  return out;
}

// 王手になる手（or）／王手への応手（!or）の一覧。並びは shogi.js の手の並びに合わせる（同じ手数なら先の手が本手順になる）
function movesOf(pos, or) {
  const att = load(pos, or), order = new Map(pos.pseudoMoves().map((m, i) => [toUSI(m), i]));
  return decode(core.x.list(or ? 1 : 0), att).sort((a, b) => order.get(toUSI(a)) - order.get(toUSI(b)));
}

// 合駒（打つ手）m が無駄合か: 取って玉方に返した局面のどれかが n手以内に詰む
function wasted(ctx, pos, m, n, until, budget) {
  if (m.from >= 0) return false;
  const att = load(pos, false);
  return decode(core.x.shifts(att ? 80 - m.to : m.to), att).some(c => {
    const x = pos.clone(), v = x.board[c.from];
    x.board[c.from] = 0;
    x.board[c.to] = c.promote ? Math.sign(v) * promoted(c.piece) : v;
    return prove(ctx, x, n, false, budget, until) != null;
  });
}

// ---- 解く ----
function newCtx(timeLimitSec) {
  core.x.fresh();
  const now = Date.now();
  return { deadline: now + timeLimitSec * 1000 };
}

// n手以内の詰みがあれば、縮められるだけ縮めた手数を返す（なければ null、決まらなければ undefined）。
// until か budget を使い切ったら、縮める途中でもそこまでの手数を返す
function shortest(ctx, pos, n, or, until = ctx.deadline, budget = ALL) {
  let best = prove(ctx, pos, n, or, budget, until);
  if (best == null) return null;
  while (best >= 2) {
    const r = prove(ctx, pos, best - 2, or, budget, until);
    if (r == null) break;
    best = r;
  }
  return best;
}

// 攻め方の手番の局面を maxPly 手以内で解く
export function solve(sfen, maxPly = 15, timeLimitSec = 20) {
  return run(sfen, timeLimitSec, true, (ctx, root) => {
    const n = findMate(ctx, root, maxPly, true);
    if (n == null) return null;
    const tree = buildAtt(ctx, root, n, -1), solution = mainMoves(tree), len = solution.length;
    return { len, answerJa: mainLine(tree).join(' ') + ` まで${len}手詰`, solution, variations: variations(tree), tree };
  });
}

// 王手をかけたあと（玉方の手番）の局面で、まだ詰ませられるかを調べる（別の詰み手順の判定用）
// 返り値: {len: 攻め方が指した手を含まない残り手数, d: 玉方ノードの配列（先頭が本手順）} / null / {timeout:true}
export function solveDefense(sfen, maxPly = 15, timeLimitSec = 8, prevTo = -1) {
  return run(sfen, timeLimitSec, false, (ctx, pos) => {
    const n = findMate(ctx, pos, maxPly, false);
    if (n == null) return null;
    const d = buildDef(ctx, pos, n, prevTo);
    return { len: d.length ? d[0].n : 0, d };
  });
}

// 局面を読み取って読む。読めない局面は {error}、時間切れは {timeout: true}
function run(sfen, timeLimitSec, or, body) {
  let pos;
  try { pos = Position.fromSFEN(sfen); } catch (e) { return { error: e.message }; }
  if (!or && !pos.isCheck()) return null;
  try { return body(newCtx(timeLimitSec), pos); } catch (e) {
    if (e instanceof Timeout) return { timeout: true };
    throw e;
  }
}

// maxPly 手以内の詰みを探し、最短の手数を返す（なければ null）。最短の確かめに使うのは残り時間の半分まで
function findMate(ctx, pos, maxPly, or) {
  // まず短い手数から少しずつ読む（短い詰みは、手数を広げて読むより早く見つかる）
  for (let n = or ? 1 : 0; n < maxPly; n += 2) {
    const r = prove(ctx, pos, n, or, 20000);
    if (r === undefined) break;
    if (r != null) return r;
  }
  const found = prove(ctx, pos, maxPly, or);
  if (found == null) return null;
  const now = Date.now(), n = shortest(ctx, pos, found, or, now + (ctx.deadline - now) / 2) ?? found;
  // 詰みは証明済みなので、ここから先は時間切れにしない。木を広げるのは制限時間まで（buildAtt / buildDef）
  ctx.wide = ctx.deadline;
  ctx.deadline = Infinity;
  return n;
}

// 本手順の手（USI）の並び
function mainMoves(nodes) {
  const out = [];
  while (nodes.length) {
    out.push(nodes[0].m);
    if (!nodes[0].d.length) break;
    out.push(nodes[0].d[0].m);
    nodes = nodes[0].d[0].a;
  }
  return out;
}

// 詰ませる手の一覧（攻め方ノード）。n手以内に詰むと、少しの読みで確かめられる手を入れる。
// 確かめきれない手は木に入れない（解く画面で指されたら、そのときに「別の詰み手順」か確かめる）。
// 制限時間を過ぎたら、詰む手を1つだけ入れる
const ALT_BUDGET = 300, LATE_BUDGET = 20000;
const late = ctx => Date.now() > ctx.wide;
function buildAtt(ctx, pos, n, prevTo) {
  const kids = movesOf(pos, true).map(m => ({ m, q: pos.play(m) }));
  for (const k of kids) k.len = prove(ctx, k.q, n - 1, false, ALT_BUDGET);
  let ok = kids.filter(k => k.len != null).sort((a, b) => a.len - b.len);
  if (!ok.length) ok = [kids.find(k => prove(ctx, k.q, n - 1, false) != null)];
  const nodes = [];
  for (const { m, q } of ok) {
    if (nodes.length && late(ctx)) break;
    const d = buildDef(ctx, q, n - 1, m.to);
    nodes.push({ m: toUSI(m), j: pos.moveJa(m, prevTo), d, len: 1 + (d.length ? d[0].n : 0) });
  }
  // 短く詰む手を先頭（本手順）に。最短を確かめきれていないときは手数が揃っていないことがある
  nodes.sort((a, b) => a.len - b.len);
  for (const x of nodes) delete x.len;
  return nodes;
}

// 玉方の応手の一覧（玉方ノード）。n: この局面が詰むまでの手数の上限。
// 本手順の続きを先に作る。制限時間を過ぎたら、ほかの応手の続きは空にする（a: [] = 解く画面でその場で確かめる）
function buildDef(ctx, pos, n, prevTo) {
  const out = [];
  for (const m of movesOf(pos, false)) {
    // 無駄合か（応手に入れない）、残り n-1 手以内に詰むかのどちらかに必ず決まる。
    // 制限時間を過ぎたら、読む量を少しずつ増やして先に決まったほうを採る
    const q = pos.play(m);
    let len;
    for (let budget = LATE_BUDGET; len === undefined; budget *= 4) {
      const [until, b] = late(ctx) ? [Infinity, Math.min(budget, ALL)] : [ctx.wide, ALL];
      len = wasted(ctx, pos, m, n, until, b) ? null : shortest(ctx, q, n - 1, true, until, b);
    }
    if (len === null) continue;
    out.push({ m: toUSI(m), j: pos.moveJa(m, prevTo), n: len + 1, a: [], q, to: m.to, drop: m.from < 0 });
  }
  // 本手順: 最長抵抗。同じ長さなら合駒（打）より玉の移動・駒取りを先に
  out.sort((a, b) => (b.n - a.n) || (a.drop - b.drop));
  out.forEach((x, i) => {
    if (i === 0 || !late(ctx)) x.a = buildAtt(ctx, x.q, x.n - 1, x.to);
    delete x.q; delete x.to; delete x.drop;
  });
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
      out.push({ ply: p.length, line: line.join(' '), len: path.length + (d.a.length ? line.length : d.n), path: p });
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
