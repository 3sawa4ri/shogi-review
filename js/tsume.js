// 王手だけで詰ませる詰将棋ソルバー（攻め方は最短、玉方は最長抵抗）と、変化を含む手順の木。
// 重い計算なので、画面からは tsume-worker.js 経由で呼ぶ。
//
// 読み方は2通りを組み合わせる。
//   ・速読み（df-pn）: 有望な手から深く読む。詰む局面ならすぐ証明できるが、詰まないことの確認は苦手
//   ・総当たり: 決めた手数まで全部の手を読む。正確だが、長手数では時間がかかる
// 手数を1手詰・3手詰…と増やしながら、まず速読みで詰みを探し、見つからなければ総当たりで確かめる。
// 総当たりに使える時間を使い切ったら速読みだけで進める（そのときは「より短い詰みがない」ことを
// 確かめきれていないが、長手数の詰みでも変化つきの木を作れる）。
//
// 木の形（アプリ全体で共通）:
//   攻め方ノード {m: USI, j: 日本語, d: [玉方ノード...]}   d が空 = その手で詰み
//   玉方ノード   {m: USI, j: 日本語, n: 残り手数, a: [攻め方ノード...]}  先頭が本手順
//
// 無駄合: 玉方が駒を打って王手を防いでも、その駒を取って玉方に返した局面（王手の駒が合駒のマスへ
// 近づいただけの形）が同じ残り手数で詰むなら、その合駒は無駄合として応手に数えない（柿木義一氏の方式）。
// 全詰連規約案・山田修司氏規約案の「無駄合は応手から除き、手数に含めない」に合わせたもの
import { Position, toUSI, P, N, L, B, R, promoted } from './shogi.js';

class Timeout extends Error {}
class Budget extends Error {}

// 探索の状態。exactUntil までは総当たりも使う（制限時間の半分まで）
function newCtx(timeLimitSec) {
  const now = Date.now();
  return { memo: new Map(), tt: new Map(), kids: new Map(), nodes: 0, limit: Infinity, exact: true,
    deadline: now + timeLimitSec * 1000, exactUntil: now + timeLimitSec * 500 };
}

export function solve(sfen, maxPly = 15, timeLimitSec = 20) {
  const ctx = newCtx(timeLimitSec);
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

// 詰みだけを読む（詰むとわかっている局面向け）。総当たりは使わず、速読み（df-pn）に時間をすべて使う。
// まず maxPly 手以内の詰みを読み切り、見つかったら手数を2手ずつ縮められるだけ縮めてから木を作る。
// 縮める読みに使うのは残り時間の半分まで（最短でない手順になることがある）
export function solveDeep(sfen, maxPly = 31, timeLimitSec = 60) {
  const ctx = newCtx(timeLimitSec);
  ctx.exact = false;
  let root;
  try { root = Position.fromSFEN(sfen); } catch (e) { return { error: e.message }; }
  try {
    if (!quick(ctx, root, maxPly, true, INF)) return null;
    const n = maxPly;
    ctx.deadline = Infinity; // 詰みは証明済みなので、木は時間を気にせず作りきる
    const tree = buildAtt(ctx, root, n, -1);
    const solution = mainMoves(tree);
    const len = solution.length;
    return { len, answerJa: mainLine(tree).join(' ') + ` まで${len}手詰`, solution, variations: variations(tree), tree };
  } catch (e) {
    if (e instanceof Timeout) return { timeout: true };
    throw e;
  }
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

// 王手をかけたあと（玉方の手番）の局面で、まだ詰ませられるかを調べる（別の詰み手順の判定用）
// 返り値: {len: 攻め方が指した手を含まない残り手数, d: 玉方ノードの配列（先頭が本手順）} / null / {timeout:true}
export function solveDefense(sfen, maxPly = 15, timeLimitSec = 8, prevTo = -1) {
  const ctx = newCtx(timeLimitSec);
  let pos;
  try { pos = Position.fromSFEN(sfen); } catch (e) { return { error: e.message }; }
  if (!pos.isCheck()) return null;
  try {
    for (let k = 0; k <= maxPly; k += 2) {
      if (!within(ctx, pos, k, false)) continue;
      return { len: k, d: buildDef(ctx, pos, k, prevTo) };
    }
    return null;
  } catch (e) {
    if (e instanceof Timeout) return { timeout: true };
    throw e;
  }
}

// 別の詰み手順の判定で、上の solveDefense が時間切れになったときの読み切り。総当たりは使わず速読み（df-pn）を
// 局面数の上限なしで回し、maxPly 手以内に詰むか詰まないかを決めきる（決まらないまま時間が来たら {timeout:true}）
export function solveDefenseDeep(sfen, maxPly = 15, timeLimitSec = 60, prevTo = -1) {
  const ctx = newCtx(timeLimitSec);
  ctx.exact = false;
  let pos;
  try { pos = Position.fromSFEN(sfen); } catch (e) { return { error: e.message }; }
  if (!pos.isCheck()) return null;
  try {
    if (!quick(ctx, pos, maxPly, false, INF)) return null;
    ctx.deadline = Infinity; // 詰みは証明済みなので、応手の木は時間を気にせず作りきる
    const d = buildDef(ctx, pos, maxPly, prevTo);
    return { len: d.length ? d[0].n : 0, d };
  } catch (e) {
    if (e instanceof Timeout) return { timeout: true };
    throw e;
  }
}

function tick(ctx) {
  if ((++ctx.nodes & 1023) === 0) {
    const now = Date.now();
    if (now > ctx.deadline) throw new Timeout();
    if (ctx.exact && ctx.limit === Infinity && now > ctx.exactUntil) throw new Budget();
  }
  if (ctx.nodes > ctx.limit) throw new Budget();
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
  const side = pos.turn, out = [], block = dropSquares(pos);
  for (const m of pos.pseudoMoves()) {
    if (block && m.from < 0 && !block[m.to]) continue; // 王手を防げない打つ手は指してみるまでもない
    const q = pos.play(m);
    if (q.isCheck(side)) continue;
    if (m.from < 0 && m.piece === P && q.isCheck() && !q.hasLegalMove()) continue; // 打ち歩詰め
    out.push([m, q]);
    if (first) break;
  }
  return out;
}

// 王手されているとき、打って王手を防げる可能性のあるマス（玉から8方向に、最初の駒の手前まで）。
// 王手されていなければ null（どこに打ってもよい）
const RAYS = [[0, -1], [-1, -1], [1, -1], [-1, 0], [1, 0], [0, 1], [-1, 1], [1, 1]];
function dropSquares(pos) {
  const k = pos.kingSq(pos.turn);
  if (k < 0 || !pos.isCheck()) return null;
  const ok = new Uint8Array(81);
  for (const [dc, dr] of RAYS) {
    let c = k % 9 + dc, r = Math.floor(k / 9) + dr;
    while (c >= 0 && c < 9 && r >= 0 && r < 9 && !pos.board[r * 9 + c]) { ok[r * 9 + c] = 1; c += dc; r += dr; }
  }
  return ok;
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

// 総当たり: n手以内に詰ませられるか（攻め方の手番の局面）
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

// 総当たり: 玉方がどう応じても n手以内に詰むか（玉方の手番の局面）
function dfn(ctx, pos, n) {
  const k = pos.key() + '|d';
  const known = recall(ctx, k, n);
  if (known != null) return known;
  let r;
  if (n <= 0) r = mateNow(ctx, pos);
  else {
    const next = legalNext(pos);
    r = true; // 逃げ道がなければ詰み（打ち歩詰めは legalNext 側で除外済み）
    for (const [m, q] of next) {
      if (wasted(m, q, x => dfn(ctx, x, n))) continue;
      if (!att(ctx, q, n - 1)) { r = false; break; }
    }
  }
  remember(ctx, k, n, r);
  return r;
}

// 玉方の手番の局面が、もう詰んでいるか（指せる手が無駄合だけのときも詰みとする）
function mateNow(ctx, pos) {
  const first = legalNext(pos, true);
  if (!first.length) return true;
  if (first[0][0].from >= 0) return false; // 盤の駒を動かす手は打つ手より先に並ぶので、動かす手があれば詰んでいない
  for (const [m, q] of legalNext(pos)) if (!wasted(m, q, x => dfn(ctx, x, 0))) return false;
  return true;
}

// 合駒（打つ手）m のあとの局面 q で、合駒を取ってから玉方に返した局面の一覧（無駄合の判定用）。
// 返した局面は、元の局面で王手の駒（または取った駒）が合駒のマスへ近づいただけの形になる。
// 取った駒だけが王手をかけている取り方に限る（王手の駒が玉に近づく一方なので、判定の読みが必ず終わる）
function returns(m, q) {
  if (m.from >= 0) return [];
  const out = [], seen = new Set();
  for (const [c, r] of checks(q)) {
    if (c.to !== m.to) continue;
    const x = r.clone();
    x.hands[1 - r.turn][m.piece]--; x.hands[r.turn][m.piece]++;
    const y = x.clone();
    y.board[m.to] = r.turn === 0 ? P : -P; // 合駒のマスをふさいでも王手が残るなら、ほかの駒も王手している
    if (y.isCheck()) continue;
    const k = x.key();
    if (!seen.has(k)) { seen.add(k); out.push(x); }
  }
  return out;
}

// 玉方の手 m（指したあと q）が無駄合か。詰むかどうかの確かめ方 test は呼ぶ側の読み方に合わせる
function wasted(m, q, test) {
  return m.from < 0 && returns(m, q).some(test);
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

// n手以内に詰むか（or: 攻め方の手番）。速読みで見つからなければ、時間の許す間は総当たりで確かめる。
// 総当たりの時間を使い切ったあとは、速読みで見つからない詰みは「詰まない」として扱う
function within(ctx, pos, n, or) {
  const full = n < 7; // 短い手数は総当たりがすぐ終わるので、時間を使い切ったあとも総当たりで読む
  if (!full && quick(ctx, pos, n, or, ctx.exact ? QUICK_SMALL : QUICK_BIG)) return true;
  if (!full && !ctx.exact) return false;
  try { return or ? att(ctx, pos, n) : dfn(ctx, pos, n); } catch (e) {
    if (!(e instanceof Budget)) throw e;
    ctx.exact = false;
    return full ? within(ctx, pos, n, or) : quick(ctx, pos, n, or, QUICK_BIG);
  }
}

function shortest(ctx, pos, maxPly) {
  for (let n = 1; n <= maxPly; n += 2) if (within(ctx, pos, n, true)) return n;
  return null;
}

// 速読み（df-pn）: 総当たりが使える間は少しだけ、使い切ったあとは多めに読む。
// 読む量 budget（局面数）の範囲で、n手以内の詰みを証明できたら true
const QUICK_SMALL = 2000, QUICK_BIG = 50000, ALT_BUDGET = 100, INF = 1 << 30;
function quick(ctx, pos, n, or, budget) {
  const k = pos.key() + (or ? '|a' : '|d');
  const known = recall(ctx, k, n);
  if (known != null) return known;
  const save = ctx.limit;
  ctx.limit = Math.min(save, ctx.nodes + budget);
  try { return mid(ctx, pos, k, n, or, INF, INF)[0] === 0; } catch (e) {
    if (e instanceof Budget && ctx.limit !== save) return false;
    throw e;
  } finally { ctx.limit = save; }
}

// df-pn の本体。局面 pos（キー k、残り n手）を、証明数が thpn か反証数が thdn に届くまで読む。
// 証明数 = 詰みを示すのにあと何局面読む必要がありそうか、反証数 = 逃れを示すのに同じく。
// 返り値は [証明数, 反証数]。詰む／詰まないが決まったら recall() 用に記録する
function mid(ctx, pos, k, n, or, thpn, thdn) {
  tick(ctx);
  let kids = null;
  if (n <= 0) {
    if (or || !mateNow(ctx, pos)) { remember(ctx, k, n, false); return [INF, 0]; }
  } else kids = expand(ctx, pos, k, or);
  if (!kids || !kids.length) { remember(ctx, k, n, !or); return or ? [INF, 0] : [0, INF]; }
  const tk = k + '#' + n;
  for (;;) {
    // 攻め方は「いちばん詰みそうな手」、玉方は「いちばん逃れそうな手」を選んで読み進める
    let best = 0, b1 = INF, b2 = INF, bo = 0, sum = 0;
    for (let i = 0; i < kids.length; i++) {
      const v = kidValue(ctx, kids, i, n);
      const x = or ? v[0] : v[1], y = or ? v[1] : v[0];
      if (x < b1) { b2 = b1; b1 = x; best = i; bo = y; } else if (x < b2) b2 = x;
      sum = y === INF ? INF : Math.min(INF - 1, sum + y);
    }
    const pn = or ? b1 : sum, dn = or ? sum : b1;
    if (pn === 0 || dn === 0) { remember(ctx, k, n, pn === 0); ctx.tt.delete(tk); return [pn, dn]; }
    if (pn >= thpn || dn >= thdn) {
      if (ctx.tt.size >= TT_MAX) ctx.tt.clear(); // 途中の見積もりなので、捨てても読み直すだけ
      ctx.tt.set(tk, [pn, dn]);
      return [pn, dn];
    }
    const q = pos.play(kids[best]), c = kids.ck[best];
    if (or) mid(ctx, q, c, n - 1, false, Math.min(thpn, b2 + 1), Math.min(INF - 1, thdn - dn + bo));
    else if (!kids.rk[best]) mid(ctx, q, c, n - 1, true, Math.min(INF - 1, thpn - pn + bo), Math.min(thdn, b2 + 1));
    else {
      // 合駒の手: 「合駒のあと n-1 手で詰む」か「取って返した局面が n 手で詰む（無駄合）」のどちらかを示せばよい。
      // いくつかある道のうち、いちばん詰みそうな道を読み進める
      const ways = [[q, c, n - 1, true], ...returns(kids[best], q).map(x => [x, x.key() + '|d', n, false])];
      let j = 0, p1 = INF, p2 = INF, dsum = 0, dsel = 0;
      ways.forEach(([, wk, wn], i) => {
        const v = value(ctx, wk, wn);
        if (v[0] < p1) { p2 = p1; p1 = v[0]; j = i; dsel = v[1]; } else if (v[0] < p2) p2 = v[0];
        dsum = dsum === INF || v[1] === INF ? INF : Math.min(INF - 1, dsum + v[1]);
      });
      const tp = Math.min(INF - 1, thpn - pn + bo), td = Math.min(thdn, b2 + 1);
      const [wq, wk, wn, wor] = ways[j];
      mid(ctx, wq, wk, wn, wor, Math.min(tp, p2 + 1), Math.max(1, Math.min(INF - 1, td - dsum + dsel)));
    }
  }
}

// 子 i の [証明数, 反証数]。玉方の合駒の手は、取って返した局面（無駄合の判定）で詰んでもよい
function kidValue(ctx, kids, i, n) {
  const v = value(ctx, kids.ck[i], n - 1), rk = kids.rk && kids.rk[i];
  if (!rk) return v;
  let pn = v[0], dn = v[1];
  for (const x of rk) {
    const w = value(ctx, x, n);
    pn = Math.min(pn, w[0]);
    dn = dn === INF || w[1] === INF ? INF : Math.min(INF - 1, dn + w[1]);
  }
  return [pn, dn];
}

// 子の局面への手と、そのキーの一覧（覚えておいて、読み直すときに作り直さない）。
// 端末のメモリを使いすぎないよう、局面そのものは覚えず、多くなりすぎたら捨てる
function expand(ctx, pos, k, or) {
  let kids = ctx.kids.get(k);
  if (kids) return kids;
  const next = or ? checks(pos) : legalNext(pos);
  kids = next.map(([m]) => m);
  kids.ck = next.map(([, q]) => q.key() + (or ? '|d' : '|a'));
  // 玉方の合駒の手には、取って返した局面のキーを添える（無駄合の判定用）
  kids.rk = next.map(([m, q]) => {
    if (or || m.from >= 0) return null;
    const xs = returns(m, q);
    return xs.length ? xs.map(x => x.key() + '|d') : null;
  });
  if (ctx.kids.size >= KIDS_MAX) ctx.kids.clear();
  ctx.kids.set(k, kids);
  return kids;
}
const KIDS_MAX = 20000, TT_MAX = 200000;

// 局面（キー k、残り n手）の [証明数, 反証数]。まだ読んでいなければ [1, 1]
function value(ctx, k, n) {
  const known = recall(ctx, k, n);
  if (known != null) return known ? [0, INF] : [INF, 0];
  return ctx.tt.get(k + '#' + n) || [1, 1];
}

// 詰ませる手の一覧（攻め方ノード）。読みの途中で詰むとわかった手と、速読みですぐ詰むとわかる手を入れる。
// どちらでもない手は木に入れない（解く画面で指されたら、そのときに「別の詰み手順」か確かめる）
function buildAtt(ctx, pos, n, prevTo) {
  const kids = checks(pos);
  const ok = kids.map(([, q]) => recall(ctx, q.key() + '|d', n - 1) === true);
  if (!ok.includes(true)) {
    const i = kids.findIndex(([, q]) => within(ctx, q, n - 1, false));
    if (i >= 0) ok[i] = true;
  }
  const nodes = [];
  kids.forEach(([m, q], i) => {
    if (!ok[i] && !quick(ctx, q, n - 1, false, ALT_BUDGET)) return;
    const d = buildDef(ctx, q, n - 1, m.to);
    nodes.push({ m: toUSI(m), j: pos.moveJa(m, prevTo), d, len: 1 + (d.length ? d[0].n : 0) });
  });
  // 短く詰む手を先頭（本手順）に。詰みだけを読むときは手数が揃っていないことがある
  nodes.sort((a, b) => a.len - b.len);
  for (const x of nodes) delete x.len;
  return nodes;
}

function buildDef(ctx, pos, n, prevTo) {
  const moves = pos.legalMoves();
  if (!moves.length) return [];
  const out = [];
  for (const m of moves) {
    const q = pos.play(m);
    if (wasted(m, q, x => within(ctx, x, n, false))) continue; // 無駄合は応手に入れない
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
