// 改修のあとに必ず実行する確認テスト。使い方:  node tools/check.mjs
// 画面（ブラウザ）がなくても動く部分だけを確かめる。全部「OK」なら合格。
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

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

console.log(fails ? `\n不合格: ${fails}項目。直してからもう一度実行してください。` : '\n合格: すべてOKです。');
process.exit(fails ? 1 : 0);
