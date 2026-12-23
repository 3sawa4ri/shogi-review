// 推定選択率の計算が、公式の実装（shogi-human-policy v0.1.1 の Python 版）と一致するかを確かめる。
// js/human/net.js か kernel.wasm を変えたときに使う。使い方: node tools/human-check.mjs <policy.safetensors の場所>
// test/human-ref.json は公式の実装で出した値（R2000・2300・2600・2800、自分と相手は同じR、時計は不明、確率0.1%以上の手）
import fs from 'fs';
import { Position } from '../js/shogi.js';
import { HumanNet } from '../js/human/net.js';

const file = process.argv[2];
if (!file) { console.log('使い方: node tools/human-check.mjs <policy.safetensors の場所>'); process.exit(1); }
const net = await HumanNet.create(new Uint8Array(fs.readFileSync(file)).buffer, fs.readFileSync(new URL('../js/human/kernel.wasm', import.meta.url)));
let worst = 0;
for (const c of JSON.parse(fs.readFileSync(new URL('../test/human-ref.json', import.meta.url), 'utf8'))) {
  const ps = [Position.fromSFEN(c.sfen)];
  for (const u of c.moves) { const p = ps[ps.length - 1]; ps.push(p.play(p.findMove(u))); }
  const r = net.predict(ps, +c.sfen.split(' ')[3] + c.moves.length, [2000, 2300, 2600, 2800]);
  c.p.forEach((o, k) => { for (const [u, v] of Object.entries(o)) worst = Math.max(worst, Math.abs(v - r.probs[k][r.moves.indexOf(u)])); });
}
const good = worst < 1e-4;
console.log(`${good ? 'OK' : 'NG'}  公式の実装との差は最大 ${(worst * 100).toFixed(4)} ポイント`);
process.exit(good ? 0 : 1);
