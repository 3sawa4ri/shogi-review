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
const { solve, solveDefense } = await import('../js/tsume.js');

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
ok('詰将棋の本手順', r && r.len === 5 && r.solution.join(' ') === 'P*5c 5b5c B*4b 5c4d G*4e', r ? r.answerJa : '解けない');
ok('詰将棋の変化（△同金 ▲4二金打 など）', r && r.variations.some(v => v.line.startsWith('△同金')));
let p = Position.fromSFEN(q1);
for (const m of ['P*5c', '5b5c', 'B*3a']) p = p.play(p.findMove(m));
const alt = solveDefense(p.toSFEN(), 15, 8);
ok('別の詰み手順の判定（▲3一角）', alt && !alt.timeout && alt.d.length > 0);
ok('詰みのない局面', solve(sfens[0], 5, 3) === null);
const long = solve('2l1kS3/3l1g3/1+R7/3p5/9/9/9/9/6K2 b BSPglp 1', 15, 20);
ok('長手数の詰将棋（11手詰）も変化つきで解ける', long && long.len === 11 && long.variations.length > 0, long ? (long.timeout ? '時間切れ' : long.answerJa) : '解けない');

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
ok('棋譜: KIF', kif.moves.join(' ') === '7g7f 3c3d 8h2b+ 3a2b B*4e' && kif.stop === '投了');
const csa = parseKifu('V2.2\nN+a\nN-b\nPI\n+\n+7776FU\n-3334FU\n+8822UM\n-3122GI\n+0045KA\n%TORYO\n');
ok('棋譜: CSA', csa.moves.join(' ') === '7g7f 3c3d 8h2b+ 3a2b B*4e' && csa.info.sente === 'a');
const kyo = parseKifu('手合割：香落ち\n   1 ３四歩(33)\n   2 ７六歩(77)\n');
ok('棋譜: 駒落ちは上手から', kyo.startSfen.startsWith('lnsgkgsn1/') && kyo.moves.join(' ') === '3c3d 7g7f');

console.log(fails ? `\n不合格: ${fails}項目。直してからもう一度実行してください。` : '\n合格: すべてOKです。');
process.exit(fails ? 1 : 0);
