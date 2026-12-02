import { solve } from '../js/tsume.js';
const t0=Date.now();
const r=solve('+R2s3nl/3gk4/1p1p1pp2/1l2N3p/2pSp4/P2P1P3/KPPs2P1P/L1G4+r1/1N1g3NL b BG3Pbsp 1',9,20);
console.log(r.answerJa, r.variations.map(v=>v.ply+':'+v.line).join(' / '), Date.now()-t0,'ms');
console.log(JSON.stringify(r.tree).length);
console.log(solve('lnsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL b - 1',5,3));
