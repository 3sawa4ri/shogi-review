// 改修のあとに必ず実行する確認テスト。使い方:  node tools/check.mjs
// 画面（ブラウザ）がなくても動く部分だけを確かめる。全部「OK」なら合格。
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let fails = 0;
const ok = (name, cond, detail = '') => {
  console.log(`${cond ? 'OK  ' : 'NG  '} ${name}${detail ? '  ' + detail : ''}`);
  if (!cond) fails++;
};

// 1. すべての JS ファイルが文法的に正しいか
const jsFiles = [];
(function walk(d) {
  for (const f of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, f.name);
    if (f.isDirectory()) walk(p); else if (f.name.endsWith('.js')) jsFiles.push(p);
  }
})(path.join(root, 'js'));
jsFiles.push(path.join(root, 'sw.js'));
let syntaxBad = [];
for (const f of jsFiles) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
  catch (e) { syntaxBad.push(path.relative(root, f) + ': ' + String(e.stderr).split('\n').slice(0, 4).join(' ')); }
}
ok(`JSの文法（${jsFiles.length}ファイル）`, !syntaxBad.length, syntaxBad.join(' / '));

const { Position, toUSI } = await import('../js/shogi.js');
const { ready, solve, solveDefense } = await import('../js/tsume.js');
await ready(fs.readFileSync(path.join(root, 'js/tsume-core.wasm')));

// 2. 合法手の生成（python-shogi の結果 4000局面と一致するか）
const cases = JSON.parse(fs.readFileSync(path.join(root, 'test/cases.json'), 'utf8'));
let bad = 0;
for (const c of cases) {
  const p = Position.fromSFEN(c.sfen);
  const mv = p.legalMoves().map(toUSI).sort().join(' ');
  if (mv !== [...c.moves].sort().join(' ') || p.isCheck() !== c.check) bad++;
}
ok(`合法手の生成（${cases.length}局面）`, bad === 0, bad ? `${bad}局面で不一致` : '');

// 3. SFEN と BOD の読み書き
const sfens = [
  'lnsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL b - 1',
  '+R2s3nl/3gk4/1p1p1pp2/1l2N3p/2pSp4/P2P1P3/KPPs2P1P/L1G4+r1/1N1g3NL b BG3Pbsp 1',
  'l4gsnl/4g1kb1/3p1p1p1/pr1s2p1p/1ppnp4/2SB1PP1P/PP5P1/2G2SGK1/LN2R2NL w 2Pp 1',
];
ok('SFEN の読み書き', sfens.every(s => Position.fromSFEN(s).toSFEN() === s));
ok('BOD の読み書き', sfens.every(s => Position.fromBOD(Position.fromSFEN(s).toBOD()).toSFEN() === s));

// 4. 詰将棋ソルバー（詰めチャレ1問目: 5手詰、▲5三歩△同玉▲3一角の別の詰みも認める）
const q1 = '+R2s3nl/3gk4/1p1p1pp2/1l2N3p/2pSp4/P2P1P3/KPPs2P1P/L1G4+r1/1N1g3NL b BG3Pbsp 1';
const r = solve(q1, 9, 20);
// ▲3一角は△4二合が無駄合なので、▲4二角と同じ5手詰。どちらが本手順でもよい
ok('詰将棋の本手順', r && r.len === 5 && /^P\*5c 5b5c B\*(4b|3a) 5c4d G\*4e$/.test(r.solution.join(' ')), r ? r.answerJa : '解けない');
ok('詰将棋の変化（△同金 ▲4二金打 など）', r && r.variations.some(v => v.line.startsWith('△同金')));
let p = Position.fromSFEN(q1);
for (const m of ['P*5c', '5b5c', 'B*3a']) p = p.play(p.findMove(m));
const alt = solveDefense(p.toSFEN(), 15, 8);
ok('別の詰み手順の判定（▲3一角）', alt && !alt.timeout && alt.d.length > 0);
{
  // 読み切り: 詰む手は詰む、詰まない王手は「詰まない」と決めきる
  const deep = solveDefense(p.toSFEN(), 9, 20);
  ok('別の詰み手順の読み切り（▲3一角は詰む）', deep && !deep.timeout && deep.d.length > 0 && deep.len === alt.len, deep ? JSON.stringify({ len: deep.len, t: deep.timeout }) : '詰まないと判定');
  let w = Position.fromSFEN(q1);
  w = w.play(w.findMove('5d4b+'));
  const nd = solveDefense(w.toSFEN(), 11, 20);
  ok('別の詰み手順の読み切り（▲4二桂成は11手以内に詰まない）', w.isCheck() && nd === null, nd && nd.timeout ? '時間切れ' : '');
}
{
  // 解く途中で見つけた別解を木に足すと、答えの欄の「別解」に出る
  const { altLines } = await import(pathToFileURL(path.join(root, 'js/views/mate-tree.js')).href);
  const t = structuredClone(r.tree);
  t[0].d.find(x => x.m === '5b5c').a.push({ m: 'B*3a', j: '▲３一角打', d: alt.d, found: 1 });
  const al = altLines(t);
  ok('別解の一覧（3手目 ▲3一角・見つけた手）', al.some(x => x.ply === 3 && x.found && x.line.startsWith('▲３一角打') && x.path.length === 4));
}
ok('詰みのない局面', solve(sfens[0], 5, 3) === null);
const long = solve('2l1kS3/3l1g3/1+R7/3p5/9/9/9/9/6K2 b BSPglp 1', 15, 20);
ok('長手数の詰将棋（9手詰。最後の△5二合▲同龍は無駄合）も変化つきで解ける', long && long.len === 9 && long.variations.length > 0, long ? (long.timeout ? '時間切れ' : long.answerJa) : '解けない');
// 無駄合: ▲5五飛に△5二〜5四へ何を打っても、取って返せば同じ形で詰む → 1手詰（数えると7手）
const muda = solve('3lkl3/9/3S5/9/2B5R/9/9/9/9 b 4g3s4n2l18p 1', 9, 10);
ok('無駄合は手数に数えない（▲5五飛まで1手詰）', muda && muda.len === 1 && muda.solution.join(' ') === '1e5e', muda ? (muda.timeout ? '時間切れ' : muda.answerJa) : '解けない');
// 合駒を取ると玉に取り返される形では、合駒は無駄合にしない（詰まない）
ok('取り返される合駒は無駄合にしない', solve('3lkl3/1G7/9/9/2B5R/9/9/9/9 b 3g4s4n2l18p 1', 9, 10) === null);
{
  // 解く画面で無駄合の局面に王手したら、玉方の応手は出さず詰み（▲5三龍 のあと）
  let q = Position.fromSFEN('2l1kS3/3l1g3/1+R7/3p5/9/9/9/9/6K2 b BSPglp 1');
  for (const m of long.solution) q = q.play(q.findMove(m));
  const d = solveDefense(q.toSFEN(), 9, 8);
  ok('無駄合しかない局面は詰み（応手を出さない）', d && d.len === 0 && d.d.length === 0);
}

{
  // 後手が攻め方でも（盤を180度回した同じ局面で）同じ手数になる
  const f = Position.fromSFEN(q1), g = new Position();
  for (let i = 0; i < 81; i++) g.board[i] = -f.board[80 - i];
  g.hands = [f.hands[1], f.hands[0]]; g.turn = 1;
  const x = solve(g.toSFEN(), 9, 20);
  ok('後手が攻め方の詰将棋', x && x.len === 5 && x.answerJa.startsWith('△'), x ? x.answerJa : '解けない');
}
{
  // 答えの木の指し手がすべて合法で、本手順の最後が詰みになっているか。長い詰みは制限時間が短くても木ができる
  const s = '9/2+R2s3/+B8/6k2/9/9/7+R1/4+P4/2s2K3 b RNbl 1', t = solve(s, 31, 2);
  const legal = (q, nodes) => nodes.every(a => { const m = q.findMove(a.m); if (!m) return false; const r = q.play(m); return r.isCheck() && a.d.every(d => { const y = r.findMove(d.m); return y && d.n % 2 === 0 && legal(r.play(y), d.a); }); });
  ok('答えの木の指し手がすべて合法（7手詰）', t && t.len === 7 && legal(Position.fromSFEN(s), t.tree), t ? (t.timeout ? '時間切れ' : t.answerJa) : '解けない');
}

// 5. 勝ち／逆転のビジョン（分類と、対局中の判定・応手の選び方）
const { visionCheck, visionAnswer, pickReply, judge } = await import(pathToFileURL(path.join(root, 'js/vision.js')).href);
const { DEFAULTS } = await import(pathToFileURL(path.join(root, 'js/classify.js')).href);
ok('ビジョン: 優勢で拮抗 → 勝ち', visionCheck([800, 760, 700], DEFAULTS)?.kind === 'win');
ok('ビジョン: 劣勢で拮抗 → 逆転', visionCheck([-600, -650, -700], DEFAULTS)?.kind === 'turn');
ok('ビジョン: 差が大きい／互角／偏りすぎは対象外', !visionCheck([800, 700, 300], DEFAULTS) && !visionCheck([50, 20, 0], DEFAULTS) && !visionCheck([4000, 3990, 3980], DEFAULTS) && !visionCheck([32000, 800, 700], DEFAULTS));
const va = visionAnswer('win', [{ score: 800 }, { score: 700 }, { score: 650 }]);
const ln = (cp, mate = null) => ({ cp, mate });
ok('ビジョン: +300 で正解', judge(va, ln(-1100)).result === 'ok' && judge(va, ln(-1099)).result === null);
ok('ビジョン(勝ち): −500 で不正解', judge(va, ln(-300)).result === 'ng' && judge(va, ln(-301)).result === null);
const ta = visionAnswer('turn', [{ score: -600 }, { score: -650 }, { score: -700 }]);
ok('ビジョン(逆転): 評価が下がっても続行、詰まされたら不正解', judge(ta, ln(2000)).result === null && judge(ta, ln(0, 3)).result === 'ng' && judge(ta, ln(0, -2)).result === 'ok');
const mk = n => Array.from({ length: n }, (_, i) => ({ move: 'm' + i, cp: 0 }));
const seq = (...v) => { let i = 0; return () => v[i++ % v.length]; };
const wa = { kind: 'win', base: 0, goal: 300 }, tu = { kind: 'turn', base: 0, goal: 300 };
ok('応手の選び方（勝ち: 上位3手から1つ）', pickReply(mk(3), wa, seq(0.1)).move === 'm0' && pickReply(mk(3), wa, seq(0.5)).move === 'm1' && pickReply(mk(3), wa, seq(0.99)).move === 'm2' && pickReply(mk(5), wa, seq(0.99)).move === 'm2');
ok('応手の選び方（逆転: 半分は最善、残りは2〜5番目）', pickReply(mk(5), tu, seq(0.4)).move === 'm0' && pickReply(mk(5), tu, seq(0.6, 0)).move === 'm1' && pickReply(mk(5), tu, seq(0.6, 0.99)).move === 'm4' && pickReply(mk(7), tu, seq(0.6, 0.99)).move === 'm4');
const cps = (...v) => v.map((cp, i) => ({ move: 'm' + i, cp }));
ok('応手の選び方: 目標に届く（自滅する）候補手は選ばない', pickReply(cps(0, -400, -500), wa, seq(0.9)).move === 'm0' && pickReply(cps(0, -100, -400), wa, seq(0.99)).move === 'm1' && pickReply(cps(0, -100, -350, -800, -900), tu, seq(0.6, 0.99)).move === 'm1');
ok('応手の選び方: どの候補手でも目標に届くなら null（正解）', pickReply(cps(-300, -500), wa, seq(0.1)) === null && pickReply([{ move: 'm0', mate: -3 }], tu) === null && pickReply(cps(-299), wa) !== null);

// 6. マインドセット（名言）の選び方: 解いた直後は この局面 → タグ → 分類 → 全体、ホームはランダム
const { pickFor, randomQuote } = await import(pathToFileURL(path.join(root, 'js/mind.js')).href);
const qs = [
  { id: 'a', text: '全体', createdAt: 1 },
  { id: 'b', text: '分類', cats: ['詰将棋'], createdAt: 2 },
  { id: 'c', text: 'タグ', tags: ['終盤'], createdAt: 3 },
  { id: 'd', text: '局面', pids: ['p1'], createdAt: 4 },
  { id: 'e', text: '  ', createdAt: 5 },
];
const zero = () => 0;
ok('マインドセット: 近い言葉から選ぶ', pickFor({ id: 'p1', category: '詰将棋', tags: ['終盤'] }, qs, zero).id === 'd'
  && pickFor({ id: 'p2', category: '詰将棋', tags: ['終盤'] }, qs, zero).id === 'c'
  && pickFor({ id: 'p2', category: '詰将棋', tags: [] }, qs, zero).id === 'b'
  && pickFor({ id: 'p2', category: '必至' }, qs, zero).id === 'a'
  && pickFor({ id: 'p2' }, [], zero) === null);
ok('マインドセット: ホームの1件はランダム、空なら出さない', randomQuote(qs, zero).id === 'a' && randomQuote(qs, () => 0.99).id === 'd' && randomQuote([], zero) === null);

// 7. 端末どうしの同期の合わせ方
const { mergeDocs, stableJSON } = await import('../js/sync.js');
const pa = { id: 'x', status: 'ready', tags: ['A'], updatedAt: 300, box: 3, due: 900, history: [{ at: 100, ok: true }, { at: 200, ok: true }] };
const pb = { id: 'x', status: 'ready', tags: ['B'], updatedAt: 250, box: 1, due: 500, history: [{ at: 100, ok: true }, { at: 250, ok: false }] };
const mg = mergeDocs({ positions: [pa], quotes: [], deleted: {} }, { positions: [pb], quotes: [], deleted: {} }).positions[0];
ok('同期: 正誤記録は両方を合わせ、復習の日付は最後に解いたほう、タグは新しく直したほう',
  mg.history.map(h => h.at).join() === '100,200,250' && mg.box === 1 && mg.due === 500 && mg.tags[0] === 'A' && mg.updatedAt === 300);
const del = mergeDocs({ positions: [], quotes: [{ id: 'q1', updatedAt: 5 }], deleted: { x: 400 } }, { positions: [pa, { id: 'y', updatedAt: 500 }], quotes: [{ id: 'q1', updatedAt: 5 }], deleted: { y: 450 } });
ok('同期: 消した記録が新しければ消え、消したあとに直した局面は残る', del.positions.map(p => p.id).join() === 'y' && del.quotes.length === 1 && del.deleted.x === 400);
ok('同期: キーの順が違っても同じ中身なら同じ文字列', stableJSON({ b: 1, a: [{ d: 2, c: 3 }] }) === stableJSON({ a: [{ c: 3, d: 2 }], b: 1 }));

// 棋譜の読み込み（KIF の「同」「打」「成」、変化は読まない、CSA、駒落ち）
const { parseKifu } = await import('../js/kifu.js');
const kif = parseKifu('手合割：平手\n手数----指手---------消費時間--\n   1 ７六歩(77)   ( 0:01/00:00:01)\n   2 ３四歩(33)\n   3 ２二角成(88)\n   4 同　銀(31)\n   5 ４五角打\n   6 投了\n変化：4手\n   4 同　飛(82)\n');
{
  // 書き出した KIF を読み直すと、同じ局面・同じ手順になる（後手番から、「同」「打」「成」、成駒の移動を含む）
  const { toKIF } = await import('../js/kifu.js');
  const st = Position.fromSFEN(parseKifu(['手合割：平手', '1 ７六歩(77)'].join('\n')).startSfen).play({ from: 56, to: 47, piece: 0, promote: false });
  const mv = '3c3d 8h2b+ 3a2b B*4e B*5e 4e3d 5e9i+ 3d4c+ 9i8i'.split(' ');
  const t = toKIF(st, mv, { sente: 'つようら王', gote: 'あなた', end: '中断', at: 1 }), back = parseKifu(t);
  ok('棋譜: KIF の書き出し', back.startSfen === st.toSFEN() && back.moves.join() === mv.join() && back.stop === '中断' && back.info.gote === 'あなた' && t.includes('同　銀(31)'));
  const { evalScale } = await import('../js/ui/evalgraph.js');
  const g = evalScale([800, -32000, null], { base: 800, goal: 300, lose: -500 });
  ok('ビジョン: グラフの範囲に目標と不正解の線が入り、詰みの値で縮まない', g.lo < 300 && g.hi > 1100 && g.lo > -1500 && g.clipped);
}
ok('棋譜: KIF', kif.moves.join(' ') === '7g7f 3c3d 8h2b+ 3a2b B*4e' && kif.stop === '投了');
const csa = parseKifu('V2.2\nN+a\nN-b\nPI\n+\n+7776FU\n-3334FU\n+8822UM\n-3122GI\n+0045KA\n%TORYO\n');
ok('棋譜: CSA', csa.moves.join(' ') === '7g7f 3c3d 8h2b+ 3a2b B*4e' && csa.info.sente === 'a');
const kyo = parseKifu('手合割：香落ち\n   1 ３四歩(33)\n   2 ７六歩(77)\n');
ok('棋譜: 駒落ちは上手から', kyo.startSfen.startsWith('lnsgkgsn1/') && kyo.moves.join(' ') === '3c3d 7g7f');

// 8. タスク管理（1日の区切り・就寝時刻・やり残し・通知の予定・同期の合わせ方）
const T = await import('../js/tasks.js');
const at = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
ok('タスク: 1日は朝4時で切り替わる', T.dayKey(at(2026, 12, 10, 1)) === '2026-12-09' && T.dayKey(at(2026, 12, 10, 5)) === '2026-12-10' && T.prevDay('2026-12-01') === '2026-11-30');
ok('タスク: 就寝は24時より後も選べる（25時は翌1時）', T.bedTimeAt('2026-12-09', '23:30') === at(2026, 12, 9, 23, 30) && T.bedTimeAt('2026-12-09', '25:00') === at(2026, 12, 10, 1) && T.bedTimeAt('2026-12-31', '33:15') === at(2027, 1, 1, 9, 15)
  && T.bedHM('2026-12-09', at(2026, 12, 10, 1, 5)) === '25:05' && T.bedHM('2026-12-09', at(2026, 12, 9, 23, 30)) === '23:30');
const night = [{ id: '2026-12-09', wakeAt: at(2026, 12, 9, 7), bedAt: at(2026, 12, 10, 9) }];
ok('タスク: 泊まり勤務で朝4時を越えても、就寝までは同じ1日', T.currentDayKey(night, at(2026, 12, 10, 6)) === '2026-12-09' && T.currentDayKey(night, at(2026, 12, 10, 10)) === '2026-12-10' && T.currentDayKey([], at(2026, 12, 10, 2)) === '2026-12-09');
ok('タスク: 始める日（前の日が終わっていれば、朝4時前でも今の日付）', T.startKeyFor([{ id: '2026-12-09', bedAt: at(2026, 12, 10, 1) }], at(2026, 12, 10, 3)) === '2026-12-10' && T.startKeyFor([], at(2026, 12, 10, 3)) === '2026-12-09' && T.startKeyFor([], at(2026, 12, 10, 9)) === '2026-12-10');
ok('タスク: 並べ替えた順（終わったものは下、並べ替えていないものは作った順で後ろ）', T.sortTasks([{ id: 'a', createdAt: 5 }, { id: 'b', order: 1, createdAt: 1 }, { id: 'c', order: 0, createdAt: 2 }, { id: 'd', order: 2, doneAt: 1 }]).map(t => t.id).join() === 'c,b,a,d'
  && T.moveInOrder(['a', 'b', 'c'], 'c', -1).join() === 'a,c,b' && T.moveInOrder(['a', 'b'], 'a', -1).join() === 'a,b');
ok('タスク: タグの区切り', T.parseTags('#将棋 終盤、終盤,読み ') .join() === '将棋,終盤,読み' && !T.parseTags('  ').length);
const pj = { id: 'p', kind: 'project', title: 'P', createdAt: 1, subs: [{ id: 's1', title: 'A', doneAt: 5 }, { id: 's2', title: 'B', doneAt: 0 }, { id: 's3', title: 'C', deleted: true }, { id: 's4', title: 'D', doneAt: 0 }] };
ok('サブタスク: 済み・全部・次の一歩（消したものは数えない）', T.subRatio(pj).done === 1 && T.subRatio(pj).total === 3 && T.subRatio(pj).pct === 33 && T.nextSub(pj).id === 's2' && T.liveSubs(pj).length === 3);
const ms = T.mergeSubs([{ id: 'a', title: 'A2', updatedAt: 5 }, { id: 'b', updatedAt: 1 }], [{ id: 'b', title: 'B2', doneAt: 9, updatedAt: 6 }, { id: 'c', updatedAt: 2 }, { id: 'a', deleted: true, updatedAt: 3 }], true);
ok('サブタスク: 同期は1件ずつ新しいほう、相手にだけあるものは後ろへ', ms.map(x => x.id).join() === 'a,b,c' && ms[0].title === 'A2' && ms[1].doneAt === 9);
const pl2 = T.planNotifications({ day: { id: '2026-12-09', wakeAt: at(2026, 12, 9, 7), bedAt: at(2026, 12, 9, 23), checks: {} }, tasks: [pj], cfg: { on: true, remind: [], check: true }, now: at(2026, 12, 9, 12) });
ok('通知: 今日のタスクが済んでいれば、プロジェクトの次のサブタスクを「次のひとつ」に（休ませているものは除く）', pl2.length === 1 && pl2[0].body.includes('次のひとつ: B（P）') && pl2[0].ref === 's:p:s2' && T.nextUp([{ ...pj, paused: true }], null) === null);
ok('タスク: 区切りは日のキーでも渡せる', T.periodOf('today', '2026-12-09') === '2026-12-09' && T.periodOf('month', '2026-12-09') === '2026-12' && T.isCurrent({ kind: 'today', period: '2026-12-09' }, '2026-12-09'));
ok('タスク: 時間の書き方', T.fmtDur(312 * 60000) === '5時間12分' && T.fmtDur(120 * 60000) === '2時間' && T.fmtDur(48 * 60000) === '48分');
const now9 = at(2026, 12, 9, 12);
const tk = [
  { id: 'a', kind: 'today', title: 'A', period: '2026-12-09', createdAt: 1 },
  { id: 'b', kind: 'today', title: 'B', period: '2026-12-08', createdAt: 2 },
  { id: 'c', kind: 'today', title: 'C', period: '2026-12-08', doneAt: 5, createdAt: 3 },
  { id: 'd', kind: 'daily', title: 'D', createdAt: 4 },
  { id: 'e', kind: 'month', title: 'E', period: '2026-11', createdAt: 5 },
  { id: 'f', kind: 'project', title: 'F', pct: 40, log: [{ at: at(2026, 12, 1, 9), pct: 10 }, { at: at(2026, 12, 8, 9), pct: 40 }], createdAt: 6 },
];
ok('タスク: やり残しは前の区切りの終わっていないもの', T.leftovers(tk, now9).map(t => t.id).join() === 'b,e');
ok('タスク: 今日まだのもの', T.undoneToday(tk, { checks: {} }, now9).map(t => t.id).join() === 'a,d' && T.undoneToday(tk, { checks: { d: 1 } }, now9).map(t => t.id).join() === 'a');
const nightLog = { log: [{ at: at(2026, 12, 9, 12), pct: 10 }, { at: at(2026, 12, 10, 6), pct: 40 }] };
ok('タスク: プロジェクトの過去の％（泊まり勤務の翌朝6時の分は、始めた日に入る）', T.pctByDay(tk[5], '2026-12-05', []) === 10 && T.pctByDay(tk[5], '2026-11-01', []) === 0 && T.pctByDay(nightLog, '2026-12-09', night) === 40 && T.pctByDay(nightLog, '2026-12-09', []) === 10);
const rt = { id: 'd', kind: 'daily', createdAt: at(2026, 12, 5, 9), skipWork: true };
ok('タスク: 毎日のタスクは「何日中何日」（まだの今日・休みの勤務日・作る前の日は数えない）', (() => { const r = T.dailyRate(rt, [{ id: '2026-12-05', checks: { d: 1 } }, { id: '2026-12-06', checks: {}, work: true }, { id: '2026-12-07', checks: { d: 1 } }], '2026-12-09'); return r.done === 2 && r.total === 3; })()
  && !T.undoneToday([rt], { id: '2026-12-09', work: true }).length && T.undoneToday([rt], { id: '2026-12-09' }).length === 1);
ok('タスク: 名前の先頭の「30分 」は見積もり', T.parseEst('30分 棋譜並べ').est === 30 && T.parseEst('30分 棋譜並べ').title === '棋譜並べ' && T.parseEst('１５分　読む').est === 15 && T.parseEst('30分切れ負けを指す').est === 0);
ok('タスク: 見積もりの合計・これから・締切が近いもの', (() => { const l = [{ id: 'a', kind: 'today', period: '2026-12-09', est: 30 }, { id: 'b', kind: 'today', period: '2026-12-09' }, { id: 'c', kind: 'today', period: '2026-12-15', due: '2026-12-10' }, { id: 'e', kind: 'month', period: '2026-12', due: '2026-12-20' }]; const p = T.planLoad(l, { id: '2026-12-09' }); return p.min === 30 && p.none === 1 && T.upcoming(l, '2026-12-09').map(x => x.id).join() === 'c' && T.dueSoon(l, '2026-12-09').map(x => x.id).join() === 'c' && !T.leftovers(l, '2026-12-09').length; })());
ok('タスク: 7日動いていないプロジェクトと、週の見直しの時期', T.isStale(tk[5], at(2026, 12, 15, 9)) && !T.isStale(tk[5], now9) && !T.isStale({ ...tk[5], paused: true }, at(2026, 12, 15, 9)) && T.weekDue(tk, [], now9) && !T.weekDue(tk, [{ id: 'x', weekReviewAt: at(2026, 12, 5, 9) }], now9) && !T.weekDue([], [], now9));
ok('タスク: ゆうべの問い（答えたら出さない・古いものは出さない）', T.openQuestion([{ id: '2026-12-08', question: 'Q' }], '2026-12-09').id === '2026-12-08' && !T.openQuestion([{ id: '2026-12-08', question: 'Q', answeredAt: 1 }], '2026-12-09') && !T.openQuestion([{ id: '2026-12-01', question: 'Q' }], '2026-12-09'));
const sd = [{ id: '2026-12-06', wakeAt: at(2026, 12, 6, 7), bedAt: at(2026, 12, 6, 23) }, { id: '2026-12-08', wakeAt: at(2026, 12, 8, 7), bedAt: at(2026, 12, 9, 9), sleptAt: at(2026, 12, 9, 9, 30) }, { id: '2026-12-09', wakeAt: at(2026, 12, 9, 15), bedAt: at(2026, 12, 9, 26), checks: { d: 1, zz: 1 } }, { id: '2026-12-10', wakeAt: at(2026, 12, 10, 8, 30) }];
ok('振り返り: 睡眠時間（泊まり明けの昼寝も。寝た時刻がなければ予定から。間の日が抜けたら出さない）', T.sleepBefore(sd, '2026-12-09').ms === 5.5 * 3600000 && !T.sleepBefore(sd, '2026-12-09').planned
  && T.sleepBefore(sd, '2026-12-10').ms === 6.5 * 3600000 && T.sleepBefore(sd, '2026-12-10').planned && !T.sleepBefore(sd, '2026-12-08') && !T.sleepBefore(sd, '2026-12-06'));
ok('振り返り: 寝た時刻は、まだ入れていない前の日の分をたずねる', T.lastNight(sd, '2026-12-10', at(2026, 12, 10, 8)).id === '2026-12-09' && !T.lastNight(sd, '2026-12-09', at(2026, 12, 9, 15)) && !T.lastNight(sd, '2026-12-13', at(2026, 12, 13, 8)));
{
  const { paragraphs } = await import(pathToFileURL(path.join(root, 'js/views/task-read.js')).href);
  ok('振り返り: 読む画面は空の行で段落に分け、改行と字下げは残す', paragraphs('　あ\nい\r\n\r\n　\n　う\n\n').join('|') === '　あ\nい|　う' && !paragraphs(' \n').length);
}
const lt = [...tk, { id: 'g', kind: 'today', title: 'G', period: '2026-12-10', was: ['2026-12-08', '2026-12-09'], createdAt: 7 }, { id: 'h', kind: 'today', title: 'H', period: '2026-12-09', dropped: true, createdAt: 8 }, { id: 'i', kind: 'daily', title: 'I', createdAt: at(2026, 12, 10, 9) }];
ok('振り返り: その日に決めたタスクと結果（繰り越しは元の日にも残る・やめたものは数えない）', (() => { const p = T.dayPlan(lt, sd, '2026-12-09'); return p.items.map(x => x.title + ':' + x.state).join() === 'A:open,G:carried,H:dropped,D:done,（消したタスク）:done' && p.done === 2 && p.total === 4; })());
ok('振り返り: 出す日は新しい順で、先の日は出さない', T.logDays(lt, sd, '2026-12-09')[0] === '2026-12-09' && T.logDays(lt, sd, '2026-12-09').includes('2026-12-01'));
const day = { id: '2026-12-09', wakeAt: at(2026, 12, 9, 7), bedAt: at(2026, 12, 9, 23, 30), checks: {} };
const plan = T.planNotifications({ day, tasks: tk, cfg: T.normalizeCfg({ on: true, remind: [120, 60, 30], focus: 90 }), now: day.wakeAt });
ok('通知: 初期設定は朝・夕・就寝前の3件で、次のひとつを押せる', plan.map(n => n.id).join() === '7190,7191,7100' && plan.every(n => n.ref === 't:a') && plan[2].title === '就寝まで あと1時間' && plan[2].body.includes('A'));
const fo = { ref: 't:a', title: 'A', startAt: at(2026, 12, 9, 17, 45), min: 90 };
const plan3 = T.planNotifications({ day, tasks: tk, cfg: { on: true, remind: [0], check: true }, now: at(2026, 12, 9, 17, 46), focus: fo, snoozes: [{ at: at(2026, 12, 9, 20), ref: 't:a', title: 'A' }, { at: at(2026, 12, 9, 20), ref: 't:c', title: 'C' }] });
ok('通知: 集中の終わり・30分あとで（済んだものは除く）・就寝の時刻。集中している間は声をかけない', plan3.map(n => n.id).join() === '7260,7250,7199');
ok('通知: 前の設定の引き継ぎ（選び直した人の選び方は残す）', T.normalizeCfg({ on: true, remind: [30, 180], focus: 0 }).remind.join() === '180,30,0' && T.normalizeCfg(null).remind.join() === '60' && T.normalizeCfg({ v: 2, remind: [] }).remind.length === 0);
ok('通知: 切っているとき・始めていないとき・就寝を過ぎたら出さない', !T.planNotifications({ day, tasks: tk, cfg: { on: false }, now: now9 }).length
  && !T.planNotifications({ day: { id: 'x', checks: {} }, tasks: tk, cfg: { on: true }, now: now9 }).length
  && !T.planNotifications({ day, tasks: tk, cfg: { on: true, remind: [60], check: true }, now: day.bedAt + 1 }).length);
const { mergeTask } = await import('../js/sync.js');
const m1 = mergeTask({ id: 'f', pct: 40, updatedAt: 5, log: [{ at: 1, pct: 10 }, { at: 3, pct: 40 }] }, { id: 'f', pct: 30, updatedAt: 4, log: [{ at: 1, pct: 10 }, { at: 2, pct: 30 }] });
const md = mergeDocs({ tasks: [{ id: 't1', updatedAt: 1 }], taskDays: [{ id: '2026-12-09', note: 'a', updatedAt: 2 }], deleted: {} }, { tasks: [{ id: 't2', updatedAt: 1 }], taskDays: [{ id: '2026-12-09', note: 'b', updatedAt: 3 }], deleted: { t1: 9 } });
const mt = mergeTask({ id: 'p', updatedAt: 5, subs: [{ id: 's1', title: 'x', updatedAt: 5 }] }, { id: 'p', updatedAt: 4, subs: [{ id: 's1', title: 'old', updatedAt: 1 }, { id: 's2', title: 'y', updatedAt: 4 }] });
const mdy = mergeDocs({ taskDays: [{ id: 'd', updatedAt: 1, focus: [{ at: 1, min: 25 }] }] }, { taskDays: [{ id: 'd', updatedAt: 2, note: 'n', focus: [{ at: 5, min: 50 }] }] }).taskDays[0];
ok('同期: 同じ日の集中の記録は両方の端末の分を合わせる', mdy.note === 'n' && mdy.focus.map(x => x.min).join() === '25,50');
const mp = [{ id: 'p', pct: 50, log: [{ at: 1, pct: 30 }, { at: 10, pct: 50 }], updatedAt: 10 }, { id: 'p', pct: 30, log: [{ at: 1, pct: 30 }], subs: [{ id: 's', title: 'x', updatedAt: 20 }], updatedAt: 20 }];
ok('同期: 古い％の端末でサブタスクを直しても、％は最後に記録したもののまま', mergeTask(mp[0], mp[1]).pct === 50 && mergeTask(mp[1], mp[0]).pct === 50 && mergeTask(mp[0], mp[1]).subs.length === 1);
ok('同期: プロジェクトのサブタスクは両方の端末の分を合わせる', mt.subs.map(x => x.title).join() === 'x,y');
ok('同期: タスクは新しいほう、進み具合の記録は両方、消したタスクは消える', m1.pct === 40 && m1.log.map(x => x.at).join() === '1,2,3'
  && md.tasks.map(t => t.id).join() === 't2' && md.taskDays[0].note === 'b');

// 9. 人間の推定選択率（モデルがなくても確かめられる部分。数値の照合は tools/human-check.mjs）
{
  const { encode, guessPly } = await import('../js/human/net.js');
  const { pickRows } = await import('../js/human.js');
  const a = Position.fromSFEN(sfens[0]), b = a.play(a.findMove('7g7f'));
  const x = encode([a], 1), y = encode([a, b], 2);
  // 初期配置は先手から見ても後手から見ても同じ形なので、1手前の枠には初期局面の今の枠と同じものが入る
  const frame = (e, f) => { const o = []; for (let t = 0; t < 95; t++) o.push(...e.raw.subarray(t * 387 + f * 48, t * 387 + f * 48 + 48)); return o.join(''); };
  ok('推定選択率: 入力（後手番は盤を回す・履歴を入れる）', frame(x, 0) === frame(y, 1) && frame(x, 0) !== frame(y, 0) && x.cur.reduce((s, v) => s + v, 0) === 54);
  ok('推定選択率: 同じ局面が出た回数', Math.abs(encode([a, b, a], 3).cur[28] - 1 / 3) < 1e-6 && x.cur[28] === 0);
  ok('推定選択率: 手数の見積もり', guessPly(a) === 1 && guessPly(b) <= 3
    && guessPly(Position.fromSFEN('lnkS3R1/1s1g5/pppbpp1p1/9/3P2p1p/PP2K4/2N1P1PPP/2SG3S1/5+r1NL b GNbg2l3p 1')) >= 70); // 終盤の局面は深めに
  const mem = new WebAssembly.Memory({ initial: 4 }), f = new Float32Array(mem.buffer, 131072);
  const { gemm } = (await WebAssembly.instantiate(fs.readFileSync(path.join(root, 'js/human/kernel.wasm')), { env: { memory: mem } })).instance.exports;
  for (let i = 0; i < 100; i++) f[i] = (i * 7) % 11 - 5; // x: 2×7 を 0〜、w: 5×7 を 20〜、b: 5 を 60〜、y を 200〜
  gemm(131072, 2, 7, 131072 + 80, 5, 131072 + 240, 131072 + 800);
  let good = true;
  for (let i = 0; i < 2; i++) for (let j = 0; j < 5; j++) { let s = f[60 + j]; for (let k = 0; k < 7; k++) s += f[i * 7 + k] * f[20 + j * 7 + k]; if (f[200 + i * 5 + j] !== s) good = false; }
  ok('推定選択率: 行列計算（kernel.wasm）', good);
  const rows = pickRows({ moves: ['a', 'b', 'c', 'd', 'e'], probs: [[.5, .3, .1, .06, .04], [.2, .4, .1, .25, .05]] }, ['e', 'z']);
  ok('推定選択率: 表に出す手（どれかの上位3手とエンジンの候補手、強いほうの高い順）', rows.map(r => r.move).join('') === 'bdace');
  const five = pickRows({ moves: ['a', 'b', 'c', 'd'], cols: ['R2000', 'R2800', '振り飛車党プロ'], probs: [[.5, .3, .15, .05], [.4, .5, .08, .02], [.1, .2, .1, .6]] });
  ok('推定選択率: 振り飛車党プロの上位手も出し、並びは R2800 の順', five.map(r => r.move).join('') === 'bacd' && five[3].p[2] === .6);
  const { readModelFile } = await import('../js/human/file.js');
  const err = await readModelFile(new Blob(['ちがうファイル'])).then(() => '', e => e.message);
  ok('推定選択率: 形の違うファイルは受け付けない', err.includes('モデルのファイルではない'));
}

// 駒の手本の向き（将棋クエストの「と」が逆さまに入っていたことがある）
{
  const tpl = k => JSON.parse(fs.readFileSync(path.join(root, `templates/quest/extra-${k}.json`), 'utf8')).find(t => t.label === 9).vec;
  const a = tpl(1), b = tpl(3), dot = (x, y) => x.reduce((s, v, i) => s + v * y[i], 0);
  ok('「と」の手本の向き', dot(a, b) > dot([...a].reverse(), b));
}

console.log(fails ? `\n不合格: ${fails}項目。直してからもう一度実行してください。` : '\n合格: すべてOKです。');
process.exit(fails ? 1 : 0);
