// ビジョンの対局後に出す、評価値の推移のグラフ・指し手の一覧・KIF のコピー
import { evText } from '../vision.js';
import { toKIF } from '../kifu.js';
import { copyText, esc } from '../util.js';

const W = 360, H = 200, PL = 46, PR = 10, PT = 12, PB = 24;
const CLIP = 1500; // 最初の評価値からこれ以上離れた値は、グラフの端に描く

// 縦軸の範囲と目盛りを決める。evs は挑戦者から見た評価値の列（null は不明）
export function evalScale(evs, a) {
  const lim = v => Math.max(a.base - CLIP, Math.min(a.base + CLIP, v));
  const all = [...evs.filter(v => v != null).map(lim), a.base + a.goal, a.base + (a.lose != null ? a.lose : -a.goal)];
  const lo0 = Math.min(...all), hi0 = Math.max(...all), pad = (hi0 - lo0) * 0.08;
  const lo = lo0 - pad, hi = hi0 + pad;
  const step = [100, 200, 500, 1000].find(s => (hi - lo) / s <= 5) || 1000;
  const ticks = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v || 0);
  return { lo, hi, ticks, clipped: evs.some(v => v != null && lim(v) !== v) };
}

// グラフを box に描く。
//   hist: [{pos, last, usi, ja, ev, mine, rank}]（先頭は最初の局面、ev は挑戦者から見た評価値）
//   a: 解答データ、end: 終わり方（KIF に書く。詰み／中断）、at: 対局を始めた時刻
//   onPick(k): k手目の局面を盤に出す
export function mountEvalGraph(box, { hist, a, end, at, onPick }) {
  const n = hist.length - 1;
  const sc = evalScale(hist.map(h => h.ev), a);
  const x = k => PL + (W - PL - PR) * k / n;
  const y = v => PT + (H - PT - PB) * (sc.hi - Math.max(sc.lo, Math.min(sc.hi, v))) / (sc.hi - sc.lo);
  const known = hist.map((h, k) => ({ k, ev: h.ev, mine: h.mine })).filter(p => p.ev != null);
  const every = [1, 2, 5, 10].find(s => n / s <= 8) || 10;
  const xt = [];
  for (let k = 0; k <= n; k += every) xt.push(k);
  const ref = (v, name) => `<path class="rf" d="M${PL} ${y(v)}H${W - PR}"/><text class="rl" x="${PL + 4}" y="${y(v) - 4}">${name} ${evText(v)}</text>`;
  const diff = k => { // 1手前からの増減（詰みがからむときは出さない）
    const p = k > 0 ? hist[k - 1].ev : null, v = hist[k].ev;
    return p == null || v == null || Math.abs(p) >= 30000 || Math.abs(v) >= 30000 ? '' : (v - p > 0 ? '+' : v === p ? '±' : '') + Math.round(v - p);
  };
  const who = h => h.mine ? 'あなた' : `つようら王${h.rank > 0 ? `・${h.rank + 1}番目の候補` : ''}`;
  box.innerHTML = `<div class="evg">
    <h3>評価値の推移<span class="sub">あなたから見た値</span></h3>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="評価値の推移（${n}手）。値は下の指し手の一覧にもあります">
      ${sc.ticks.map(v => `<path class="gl" d="M${PL} ${y(v)}H${W - PR}"/><text class="tk" x="${PL - 6}" y="${y(v) + 4}" text-anchor="end">${evText(v)}</text>`).join('')}
      ${xt.map(k => `<text class="tk" x="${x(k)}" y="${H - 7}" text-anchor="middle">${k || '開始'}</text>`).join('')}
      ${ref(a.base + a.goal, '目標')}${a.lose != null ? ref(a.base + a.lose, '不正解') : ''}
      <path class="cr"/>
      <polyline class="ln" points="${known.map(p => `${x(p.k)},${y(p.ev)}`).join(' ')}"/>
      ${known.filter(p => p.mine).map(p => `<circle class="pt" cx="${x(p.k)}" cy="${y(p.ev)}" r="4"/>`).join('')}
      <circle class="on" r="6"/>
    </svg>
    <div class="evstep"><button class="b small" data-ev="-1" aria-label="1手前">◀</button><p aria-live="polite"></p><button class="b small" data-ev="1" aria-label="1手先">▶</button></div>
    <p class="note">●はあなたの手です。グラフを押すと、その局面が盤に出ます。${sc.clipped ? '大きく離れた値は端に描いています。' : ''}</p>
    <details><summary>指し手の一覧</summary><table class="cands"><thead><tr><th>手数</th><th>手</th><th>評価値</th><th>増減</th></tr></thead><tbody>${hist.map((h, k) => `<tr><td>${k || '開始'}</td><td>${k ? `${esc(h.ja)}<small>${who(h)}</small>` : ''}</td><td class="num">${h.ev == null ? '—' : evText(h.ev)}</td><td class="num">${diff(k)}</td></tr>`).join('')}</tbody></table></details>
    <div class="btns"><button class="b small" data-kif>KIFをコピー</button></div>
  </div>`;
  const svg = box.querySelector('svg'), out = box.querySelector('.evstep p');
  let cur = n;
  // k手目に印を付け、その手と評価値を文字で出す
  const mark = k => {
    const h = hist[k], on = svg.querySelector('.on');
    svg.querySelector('.cr').setAttribute('d', `M${x(k)} ${PT}V${H - PB}`);
    on.style.display = h.ev == null ? 'none' : '';
    if (h.ev != null) { on.setAttribute('cx', x(k)); on.setAttribute('cy', y(h.ev)); }
    const d = diff(k);
    out.innerHTML = `<strong>${h.ev == null ? '—' : evText(h.ev)}</strong>${d ? `（${d}）` : ''}<br>${k ? `${k}手目 ${esc(h.ja)}<small>${who(h)}</small>` : '最初の局面'}`;
    box.querySelector('[data-ev="-1"]').disabled = k <= 0;
    box.querySelector('[data-ev="1"]').disabled = k >= n;
  };
  const pick = k => { cur = Math.max(0, Math.min(n, k)); mark(cur); onPick(cur); };
  const at2k = e => {
    const r = svg.getBoundingClientRect();
    return Math.max(0, Math.min(n, Math.round(((e.clientX - r.left) / r.width * W - PL) / (W - PL - PR) * n)));
  };
  svg.addEventListener('click', e => pick(at2k(e)));
  svg.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') mark(at2k(e)); });
  svg.addEventListener('pointerleave', () => mark(cur));
  box.querySelectorAll('[data-ev]').forEach(b => b.addEventListener('click', () => pick(cur + +b.dataset.ev)));
  box.querySelector('[data-kif]').addEventListener('click', () => {
    const names = hist[0].pos.turn === 0 ? { sente: 'あなた', gote: 'つようら王' } : { sente: 'つようら王', gote: 'あなた' };
    copyText(toKIF(hist[0].pos, hist.slice(1).map(h => h.usi), { ...names, end, at }), 'KIFをコピーしました');
  });
  mark(cur);
}
