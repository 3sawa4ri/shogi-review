// 振り返りに出す、睡眠時間のグラフ（1日1本の棒。棒を押すと、寝た時刻と起きた時刻を文字で出す）
import { fmtDur, dayLabel, hm } from '../tasks.js';

const W = 360, H = 168, PL = 34, PR = 6, PT = 14, PB = 22, HOUR = 3600000;

// 縦軸の上端と目盛り（時間）
export function sleepScale(rows) {
  const top = Math.max(8, ...rows.map(r => (r.sleep ? r.sleep.ms / HOUR : 0)));
  const max = Math.ceil(top / 2) * 2, step = max > 10 ? 4 : 2, ticks = [];
  for (let v = 0; v <= max; v += step) ticks.push(v);
  return { max, ticks };
}

// 眠りの平均（記録のある日だけ）{ms, n}
export function sleepMean(rows) {
  const l = rows.filter(r => r.sleep);
  return { n: l.length, ms: l.length ? l.reduce((n, r) => n + r.sleep.ms, 0) / l.length : 0 };
}

// グラフを box に描く。rows: [{key, sleep: {from, to, ms, planned} か null}]（古い順）
export function mountSleepGraph(box, rows) {
  const n = rows.length, sc = sleepScale(rows), mean = sleepMean(rows), slot = (W - PL - PR) / n, bw = Math.min(16, slot - 2);
  const x = i => PL + slot * (i + 0.5), y = h => PT + (H - PT - PB) * (1 - h / sc.max), base = y(0);
  const bar = (r, i) => {
    const t = y(r.sleep.ms / HOUR), rr = Math.min(4, bw / 2, base - t), l = x(i) - bw / 2;
    return `<path class="bar${r.sleep.planned ? ' pl' : ''}" data-i="${i}" d="M${l} ${base}V${t + rr}q0 ${-rr} ${rr} ${-rr}h${bw - rr * 2}q${rr} 0 ${rr} ${rr}V${base}z"/>`;
  };
  const every = n > 14 ? 7 : 3, md = k => `${Number(k.slice(5, 7))}/${Number(k.slice(8))}`;
  box.innerHTML = `<div class="slg">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="直近${n}日の睡眠時間。${mean.n ? `平均 ${fmtDur(mean.ms)}` : '記録はまだありません'}。日ごとの値は下の一覧にもあります">
      ${sc.ticks.map(v => `<path class="gl" d="M${PL} ${y(v)}H${W - PR}"/><text x="${PL - 5}" y="${y(v) + 4}" text-anchor="end">${v}${v === sc.max ? '時間' : ''}</text>`).join('')}
      ${rows.map((r, i) => ((n - 1 - i) % every ? '' : `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${md(r.key)}</text>`)).join('')}
      ${rows.map((r, i) => (r.sleep ? bar(r, i) : '')).join('')}
      ${mean.n > 1 ? `<path class="av" d="M${PL} ${y(mean.ms / HOUR)}H${W - PR}"/>` : ''}
    </svg>
    <div class="evstep"><button class="b small" data-sl="-1" aria-label="前の日">◀</button><p aria-live="polite"></p><button class="b small" data-sl="1" aria-label="次の日">▶</button></div>
  </div>`;
  const svg = box.querySelector('svg'), out = box.querySelector('.evstep p');
  let cur = n - 1;
  for (let i = n - 1; i >= 0; i--) if (rows[i].sleep) { cur = i; break; }
  // i 番目の日に印を付け、その日の眠りを文字で出す
  const mark = i => {
    const { key, sleep: s } = rows[i];
    svg.querySelectorAll('.bar').forEach(b => b.classList.toggle('on', Number(b.dataset.i) === i));
    out.innerHTML = `${dayLabel(key)} <strong>${s ? fmtDur(s.ms) : '記録なし'}</strong><br><span class="sub">${s ? `${hm(s.from)}${s.planned ? '（予定）' : ''} → ${hm(s.to)}` : '前の日の就寝と、この日の起床がそろうと出ます'}</span>`;
    box.querySelector('[data-sl="-1"]').disabled = i <= 0;
    box.querySelector('[data-sl="1"]').disabled = i >= n - 1;
  };
  const at = e => { const r = svg.getBoundingClientRect(); return Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - r.left) / r.width * W - PL) / slot))); };
  const pick = i => { cur = Math.max(0, Math.min(n - 1, i)); mark(cur); };
  svg.addEventListener('click', e => pick(at(e)));
  svg.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') mark(at(e)); });
  svg.addEventListener('pointerleave', () => mark(cur));
  box.querySelectorAll('[data-sl]').forEach(b => b.addEventListener('click', () => pick(cur + Number(b.dataset.sl))));
  mark(cur);
}
