// js/shogi.js の合法手生成を python-shogi の結果（cases.json）と突き合わせる
import fs from 'fs';
import { Position, toUSI } from '../js/shogi.js';

const cases = JSON.parse(fs.readFileSync(new URL('./cases.json', import.meta.url)));
let bad = 0;
const t0 = Date.now();
for (const c of cases) {
  const p = Position.fromSFEN(c.sfen);
  if (p.toSFEN(+c.sfen.split(' ')[3]) !== c.sfen) { console.log('SFEN mismatch', c.sfen, p.toSFEN()); bad++; continue; }
  const mv = p.legalMoves().map(toUSI).sort();
  const a = new Set(mv), b = new Set(c.moves);
  const miss = c.moves.filter(x => !a.has(x)), extra = mv.filter(x => !b.has(x));
  if (miss.length || extra.length || p.isCheck() !== c.check) {
    bad++;
    if (bad < 6) console.log(c.sfen, 'miss', miss.slice(0, 8), 'extra', extra.slice(0, 8), 'check', p.isCheck(), c.check);
  }
}
console.log('cases', cases.length, 'bad', bad, 'ms', Date.now() - t0);
