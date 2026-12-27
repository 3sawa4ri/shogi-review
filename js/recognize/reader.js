// 画像から局面を読み取る。
//
// 流れ（どの画像の種類でも同じ）:
//   1. 盤の四隅（quad）を見つける。見つからなければ画面で指で合わせてもらう
//   2. 四隅から「正面から見た盤」に補正する（写真の傾きもここで直る）
//   3. 81マスを切り出し、墨（黒・赤）の量で空きマスか駒かを判定する
//   4. 駒は手本（駒の画像の特徴）と照合する。後手の駒は180度回して照合する
//   5. 駒台（持ち駒）は、アプリの画面なら盤の外の駒を探して読む。書籍・写真は手入力
//   6. 駒数の保存（全40枚）で検算し、自信のないところを返す
//
// 手本は「画像の種類（profile）」ごとに持ち、確定した局面から学習して増えていく。
import * as I from './img.js';
import { store } from '../store.js';
import { Position, base, promoted, TOTAL, HAND_ORDER, P, K, G } from '../shogi.js';

// method: 盤の探し方（wood=画面の木目、paper=白い紙の図面、photo=傾いた写真）
// hands: 持ち駒を画像から読むか / digit: 枚数の数字の色 / turn: 手番の決め方
// frame: 罫線の外側にある盤の縁の幅（マスの幅に対する割合。駒台の駒とつながらないように除く）
// align: 文字の位置ずれを吸収する（写真・図面）/ inkRel: 墨とみなす暗さ（マスの明るさの中央値に対する割合。薄い印刷の図面用に大きめ）/ occupy: 盤の色と違う画素がこの割合以上なら駒がある（写真）
//   turn = bottom（下側＝先手の手番）、lastmove（最後に動いた駒の光るマスから判定）、ask（人に選んでもらう）
export const PROFILES = {
  auto: { name: '自動で判別', auto: true },
  quest: { name: '将棋クエスト', method: 'wood', hands: 'auto', digit: 'red', turn: 'bottom', inkEmpty: 0.035, inset: 0.06, frame: 0.05 },
  wars: { name: '将棋ウォーズ', cleanHand: false, method: 'wood', hands: 'auto', digit: 'yellow', digitAt: 'right', turn: 'lastmove', inkEmpty: 0.035, inset: 0.06, frame: 0.4 },
  kiou: { name: '棋桜', method: 'wood', hands: 'auto', digit: 'red', turn: 'lastmove', inkEmpty: 0.035, inset: 0.06 },
  book: { name: '書籍・図面', method: 'paper', hands: 'manual', digit: 'red', turn: 'ask', inkEmpty: 0.02, inset: 0.12, align: true, feat: 'mix', inkRel: 0.7 },
  photo: { name: '実物の盤の写真', method: 'photo', hands: 'manual', digit: 'red', turn: 'ask', inkEmpty: 0.004, inset: 0.1, align: true, occupy: 0.3, feat: 'hog' },
  other: { name: 'その他の画面', method: 'wood', hands: 'auto', digit: 'red', turn: 'ask', inkEmpty: 0.035, inset: 0.06 },
};

const CW = 48, CH = 52;           // 補正後の1マスの大きさ
const FW = 40, FH = 44;           // 照合用に正規化する大きさ
const LOW_SCORE = 0.55, LOW_MARGIN = 0.04;
const LOW_SCORE_RED = 0.65;       // 赤い文字（成駒）は字の線が少なく取り違えやすいので、自信ありとする基準を上げる（画面の画像だけ）
const CLASH = 0.75;               // 配布した手本の別の駒・別の向きにこれ以上似ていたら、間違った手本とみなす
const MAX_PER_LABEL = 24;         // 1つの駒の手本の上限（古いものから消す）

// ------------------------------------------------------------------ 1. 盤を探す

export function findBoard(img, method) {
  if (method === 'manual') return guessCenter(img);
  const hv = I.hsv(img);
  if (method === 'wood') {
    const q = findWood(img, hv) || findPerspective(img);
    if (q) return q;
  }
  if (method === 'paper') {
    const q = findPaper(img, hv) || findPerspective(img);
    if (q) return q;
  }
  if (method === 'photo') {
    const q = findPerspective(img);
    if (q) return q;
  }
  return guessCenter(img);
}

function guessCenter(img) {
  const s = Math.min(img.w, img.h) * 0.8, cx = img.w / 2, cy = img.h / 2;
  const w = s, h = s * 1.08;
  return { quad: [[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2]], found: false };
}

function findWood(img, hv) {
  let m = I.inRange(hv, [8, 60, 120], [32, 255, 255]);
  const k = Math.max(5, Math.round(Math.min(img.w, img.h) / 70));
  m = I.close(m, img.w, img.h, k);
  const comps = I.components(m, img.w, img.h, 2000).filter(c => c.w > img.w * 0.3 && c.h > img.w * 0.3);
  for (const c of comps.slice(0, 3)) {
    const g = gridIn(hv, c);
    if (g) return g;
  }
  return null;
}

function findPaper(img, hv) {
  // 白い紙に黒い罫線: 罫線はすべて外枠につながっているので、「細い線」の網目のうち最大の塊が盤
  const s = Math.min(1, 900 / Math.max(img.w, img.h));
  const w = Math.max(1, Math.round(img.w * s)), h = Math.max(1, Math.round(img.h * s));
  const sv = downscale(img, w, h), V = I.hsv(sv).V;
  let m = new Uint8Array(w * h);
  const k = 2;
  for (let y = k; y < h - k; y++) for (let x = k; x < w - k; x++) {
    const v = V[y * w + x];
    if ((V[y * w + x - k] + V[y * w + x + k]) / 2 - v > 15 || (V[(y - k) * w + x] + V[(y + k) * w + x]) / 2 - v > 15) m[y * w + x] = 1;
  }
  m = I.close(m, w, h, 3);
  const comps = I.components(m, w, h, 200).filter(c => c.w > w * 0.25 && c.h > c.w * 0.85 && c.h < c.w * 1.35);
  for (const c of comps.slice(0, 3)) {
    const big = { x: Math.round(c.x / s), y: Math.round(c.y / s), w: Math.round(c.w / s), h: Math.round(c.h / s) };
    const g = gridIn(hv, big);
    if (g) return g;
    const q = findPerspective(img, { x: Math.max(0, c.x - 6), y: Math.max(0, c.y - 6), w: Math.min(w, c.w + 12), h: Math.min(h, c.h + 12) });
    if (q) return q;
  }
  return null;
}

function sample(arr, n) {
  const out = [], step = Math.max(1, Math.floor(arr.length / n));
  for (let i = 0; i < arr.length; i += step) out.push(arr[i]);
  return out;
}

function gridIn(hv, c, rels) {
  // 「左右（上下）の画素より暗い、細い線」の数を列（行）ごとに数える。文字や広い暗い所は拾いにくい
  const k = Math.max(2, Math.round(Math.min(hv.w, hv.h) / 400));
  const colP = new Float32Array(c.w), rowP = new Float32Array(c.h);
  const V = (x, y) => hv.V[Math.min(hv.h - 1, Math.max(0, y)) * hv.w + Math.min(hv.w - 1, Math.max(0, x))];
  for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) {
    const X = c.x + x, Y = c.y + y, v = V(X, Y);
    if ((V(X - k, Y) + V(X + k, Y)) / 2 - v > 12) colP[x]++;
    if ((V(X, Y - k) + V(X, Y + k)) / 2 - v > 12) rowP[y]++;
  }
  for (let x = 0; x < c.w; x++) colP[x] /= c.h;
  for (let y = 0; y < c.h; y++) rowP[y] /= c.w;
  const xs = lines10(colP, rels), ys = lines10(rowP, rels);
  if (!xs || !ys) return null;
  const X = xs.map(v => v + c.x), Y = ys.map(v => v + c.y);
  return { quad: [[X[0], Y[0]], [X[9], Y[0]], [X[9], Y[9]], [X[0], Y[9]]], xs: X, ys: Y, found: true };
}

// 傾いた写真用: 罫線を直線として検出（ハフ変換）し、外枠の4本の交点を四隅にする。
// 遠近で罫線の間隔が少しずつ変わることも考える
export function findPerspective(img, region = null) {
  const s = Math.min(1, 900 / Math.max(img.w, img.h));
  const w = Math.max(1, Math.round(img.w * s)), h = Math.max(1, Math.round(img.h * s));
  const small = downscale(img, w, h);
  const hv = I.hsv(small);
  // 盤（木目・黄色）の範囲
  let m = I.inRange(hv, [8, 60, 100], [40, 255, 255]);
  m = I.close(m, w, h, 9);
  const comps = region ? [] : I.components(m, w, h, 500);
  const bb = region || (comps.length && comps[0].w > w * 0.3 ? comps[0] : { x: 0, y: 0, w, h });
  const V = hv.V, k = 2;
  const vx = [], vy = [], hx = [], hy = [];
  for (let y = bb.y; y < bb.y + bb.h; y++) for (let x = bb.x; x < bb.x + bb.w; x++) {
    const v = V[y * w + x];
    const l = V[y * w + Math.max(0, x - k)], r = V[y * w + Math.min(w - 1, x + k)];
    const u = V[Math.max(0, y - k) * w + x], d = V[Math.min(h - 1, y + k) * w + x];
    if ((l + r) / 2 - v > 10) { vx.push(x); vy.push(y); }
    if ((u + d) / 2 - v > 10) { hx.push(y); hy.push(x); } // 横線は座標を入れ替えて同じ処理
  }
  const diag = Math.ceil(Math.hypot(w, h)) + 2;
  const vert = houghLines(vx, vy, diag, bb.y + bb.h / 2, bb.w, null, 0.04);
  if (!vert) return null;
  const vstep = (vert.sel[9] - vert.sel[0]) / 9;
  const hori = houghLines(hx, hy, diag, bb.x + bb.w / 2, bb.h, [vstep * 0.8, vstep * 1.5], 0.08);
  if (!hori) return null;
  const inter = (a, b) => {
    // 縦: x cos a - y sin a = r1、横（入れ替え済み）: y cos b - x sin b = r2
    const A = Math.cos(a.t), B = -Math.sin(a.t), C = -Math.sin(b.t), D = Math.cos(b.t);
    const det = A * D - B * C;
    return [(a.r * D - B * b.r) / det / s, (A * b.r - a.r * C) / det / s];
  };
  return {
    quad: [inter(vert.first, hori.first), inter(vert.last, hori.first), inter(vert.last, hori.last), inter(vert.first, hori.last)],
    found: true, perspective: true,
  };
}

function downscale(img, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let c = 0; c < 3; c++) {
    const ch = new Float32Array(img.w * img.h);
    for (let i = 0; i < ch.length; i++) ch[i] = img.d[i * 4 + c];
    const r = I.resizeGray(ch, img.w, img.h, w, h);
    for (let i = 0; i < r.length; i++) out[i * 4 + c] = r[i];
  }
  for (let i = 0; i < w * h; i++) out[i * 4 + 3] = 255;
  return { w, h, d: out };
}

function houghLines(xs, ys, diag, mid, length, stepRange, rSpread) {
  const T = [];
  for (let t = -0.3; t <= 0.3001; t += 0.004) T.push(t);
  const acc = new Int32Array(T.length * 2 * diag);
  for (let ti = 0; ti < T.length; ti++) {
    const c = Math.cos(T[ti]), sn = Math.sin(T[ti]), base = ti * 2 * diag + diag;
    for (let i = 0; i < xs.length; i++) acc[base + Math.round(xs[i] * c - ys[i] * sn)]++;
  }
  let mx = 0;
  for (const v of acc) if (v > mx) mx = v;
  const peaks = [];
  const a = acc;
  for (let n = 0; n < 40; n++) {
    let bi = 0, bv = -1;
    for (let i = 0; i < a.length; i++) if (a[i] > bv) { bv = a[i]; bi = i; }
    if (bv < 0.25 * mx) break;
    const ti = Math.floor(bi / (2 * diag)), ri = bi % (2 * diag);
    peaks.push({ t: T[ti], r: ri - diag, v: bv, pos: (ri - diag + mid * Math.sin(T[ti])) / Math.cos(T[ti]) });
    for (let dt = -6; dt <= 6; dt++) for (let dr = -6; dr <= 6; dr++) {
      const tt = ti + dt, rr = ri + dr;
      if (tt >= 0 && tt < T.length && rr >= 0 && rr < 2 * diag) a[tt * 2 * diag + rr] = -1;
    }
  }
  const sel = select10(peaks, length, stepRange, rSpread);
  if (!sel) return null;
  const near = x => peaks.reduce((b, p) => (Math.abs(p.pos - x) < Math.abs(b.pos - x) ? p : b));
  return { sel, first: near(sel[0]), last: near(sel[9]) };
}

// 10本の線を選ぶ。間隔は等比で少しずつ変わってよい（遠近）。票の多い組み合わせを選ぶ
function select10(peaks, length, stepRange, rSpread, n = 10, tol = 0.15) {
  const ps = [...peaks].sort((a, b) => a.pos - b.pos);
  const cs = ps.map(p => p.pos), vs = ps.map(p => p.v);
  const rs = [];
  for (let k = -8; k <= 8; k++) rs.push(1 + rSpread * k / 8);
  let best = null, bscore = -Infinity;
  for (let i = 0; i < cs.length; i++) for (let j = i + n - 1; j < cs.length; j++) {
    const span = cs[j] - cs[i];
    if (span < length * 0.4) continue;
    const step = span / (n - 1);
    if (stepRange && (step < stepRange[0] || step > stepRange[1])) continue;
    for (const r of rs) {
      const g = [];
      if (Math.abs(r - 1) < 1e-9) for (let k = 0; k < n; k++) g.push(cs[i] + step * k);
      else { const s0 = span * (r - 1) / (r ** (n - 1) - 1); for (let k = 0; k < n; k++) g.push(cs[i] + s0 * (r ** k - 1) / (r - 1)); }
      let err = 0, score = 0;
      for (let k = 0; k < n; k++) {
        let bd = Infinity, bv = 0;
        for (let q = 0; q < cs.length; q++) { const d = Math.abs(cs[q] - g[k]); if (d < bd) { bd = d; bv = vs[q]; } }
        const gap = k === 0 ? g[1] - g[0] : k === n - 1 ? g[n - 1] - g[n - 2] : Math.min(g[k] - g[k - 1], g[k + 1] - g[k]);
        err = Math.max(err, bd / gap);
        score += bv;
      }
      if (err > tol) continue;
      score *= 1 - err;
      if (score > bscore) { bscore = score; best = g; }
    }
  }
  return best;
}

// 暗さの投影から、等間隔に並ぶ10本の罫線を探す
function lines10(p, rels = [0.35]) {
  // rels: しきい値を下げながら試す（細い罫線が太い外枠より弱く出ることがあるため。微調整のときだけ使う）
  for (const rel of rels) {
    const r = lines10At(p, rel);
    if (r) return r;
  }
  return null;
}

function lines10At(p, rel) {
  const n = 10;
  if (p.length < 50) return null;
  const mx = Math.max(...p), md = I.median(p), thr = md + rel * (mx - md);
  const cand = [];
  for (let i = 0; i < p.length; i++) if (p[i] > thr) cand.push(i);
  if (cand.length < n) return null;
  const centers = [];
  let run = [cand[0]];
  const flush = () => { let s = 0, w = 0; for (const i of run) { s += i * p[i]; w += p[i]; } centers.push(s / w); };
  for (const i of cand.slice(1)) { if (i - run[run.length - 1] <= 2) run.push(i); else { flush(); run = [i]; } }
  flush();
  if (centers.length < n || centers.length > 60) return null;
  let best = null, bestErr = 1e9;
  for (let i = 0; i < centers.length; i++) for (let j = i + n - 1; j < centers.length; j++) {
    const span = centers[j] - centers[i];
    if (span < p.length * 0.5) continue;
    const step = span / (n - 1);
    let err = 0;
    for (let k = 0; k < n; k++) {
      const g = centers[i] + step * k;
      let d = 1e9;
      for (const c of centers) d = Math.min(d, Math.abs(c - g));
      err = Math.max(err, d / step);
    }
    if (err < bestErr - 1e-6 || (Math.abs(err - bestErr) < 1e-6 && best && span > best[n - 1] - best[0])) {
      bestErr = err; best = Array.from({ length: n }, (_, k) => centers[i] + step * k);
    }
  }
  return best && bestErr <= 0.12 ? best : null;
}

// ------------------------------------------------------------------ 2〜3. 補正とマスの特徴

// 四隅の微調整: 少し広めに補正した盤の上で罫線を探し直し、外枠の位置を合わせる（写真・図面向け）
export function refineQuad(img, quad, rounds = 2) {
  for (let it = 0; it < rounds; it++) {
    const M = 0.45, map = I.cellMapper(quad);
    const ext = [map(-M, -M), map(9 + M, -M), map(9 + M, 9 + M), map(-M, 9 + M)];
    const W = Math.round((9 + 2 * M) * CW), H = Math.round((9 + 2 * M) * CH);
    const e = I.warp(img, ext, W, H);
    const hv = I.hsv(e);
    const g = gridIn(hv, { x: 0, y: 0, w: W, h: H }, [0.35, 0.22, 0.12]);
    if (!g) return quad;
    const u0 = g.xs[0] / CW - M, u9 = g.xs[9] / CW - M, v0 = g.ys[0] / CH - M, v9 = g.ys[9] / CH - M;
    // 大きく外れた結果は使わない
    if (Math.abs(u0) > 0.6 || Math.abs(u9 - 9) > 0.6 || Math.abs(v0) > 0.6 || Math.abs(v9 - 9) > 0.6) return quad;
    quad = [map(u0, v0), map(u9, v0), map(u9, v9), map(u0, v9)];
  }
  return quad;
}

export function rectify(img, quad) {
  return I.warp(img, quad, CW * 9, CH * 9);
}

function cellImage(board, c, r, inset = 0.06) {
  return I.crop(board, c * CW + CW * inset, r * CH + CH * inset, (c + 1) * CW - CW * inset, (r + 1) * CH - CH * inset);
}

// 墨（暗い・赤い画素）のマスクを正規化したベクトルにする。
// align=true のときは墨のある範囲に合わせて切り出してから縮める（写真で駒がマスの中でずれても読めるように）
export function feature(cell, align = false, inkRel = 0.6) {
  const n = cell.w * cell.h;
  let ink = new Float32Array(n);
  let redCount = 0;
  const Vs = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const d = cell.d; Vs[i] = Math.max(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]); }
  const thr = inkRel > 0.6 ? I.median(Vs) * inkRel : Math.min(110, I.median(Vs) * inkRel);
  for (let i = 0; i < n; i++) {
    const r = cell.d[i * 4], g = cell.d[i * 4 + 1], b = cell.d[i * 4 + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), df = mx - mn;
    const s = mx ? 255 * df / mx : 0;
    let h = 0; // 色相（度）
    if (df) {
      if (mx === r) h = 60 * (((g - b) / df) % 6);
      else if (mx === g) h = 60 * ((b - r) / df + 2);
      else h = 60 * ((r - g) / df + 4);
      if (h < 0) h += 360;
    }
    const red = (h < 16 || h > 340) && s > 120 && mx > 90;
    if (red) redCount++;
    ink[i] = (mx < thr || red) ? 1 : 0;
  }
  let w = cell.w, hh = cell.h;
  let total = 0;
  for (const x of ink) total += x;
  const inkFrac = total / n;
  if (align && total > 0) {
    let x0 = w, y0 = hh, x1 = -1, y1 = -1;
    for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) if (ink[y * w + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    // 縦横比を保って、少し余白をつける
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const sc = Math.max(bw / FW, bh / FH) * 1.1;
    const W2 = Math.max(1, Math.round(FW * sc)), H2 = Math.max(1, Math.round(FH * sc));
    const ox = Math.round((x0 + x1) / 2 - W2 / 2), oy = Math.round((y0 + y1) / 2 - H2 / 2);
    const sub = new Float32Array(W2 * H2);
    for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) {
      const X = ox + x, Y = oy + y;
      sub[y * W2 + x] = X >= 0 && X < w && Y >= 0 && Y < hh ? ink[Y * w + X] : 0;
    }
    ink = sub; w = W2; hh = H2;
  }
  const v = I.resizeGray(ink, w, hh, FW, FH);
  let mean = 0;
  for (const x of v) mean += x;
  mean /= v.length;
  let nrm = 0;
  for (let i = 0; i < v.length; i++) { v[i] -= mean; nrm += v[i] * v[i]; }
  nrm = Math.sqrt(nrm);
  if (nrm > 0) for (let i = 0; i < v.length; i++) v[i] /= nrm;
  return { vec: v, ink: inkFrac, red: redCount / n };
}

// 写真・図面用の特徴: 線の向きの分布（HOG）。光の当たり方や文字の太さの違いに強い。
// 墨の範囲に合わせて切り出した濃淡画像を 32×36 にし、4×4 の区画ごとに 9 方向の勾配を数える
const HW = 32, HH = 36, HC = 4, HB = 9;
export const HOG_LEN = HC * HC * HB;
export function hogFeature(cell, inkRel = 0.6) {
  const base = feature(cell, false, inkRel);
  const n = cell.w * cell.h, gray = new Float32Array(n);
  for (let i = 0; i < n; i++) gray[i] = 255 - (cell.d[i * 4] * 0.3 + cell.d[i * 4 + 1] * 0.59 + cell.d[i * 4 + 2] * 0.11);
  // 墨の範囲
  const Vs = new Uint8Array(n);
  for (let i = 0; i < n; i++) Vs[i] = Math.max(cell.d[i * 4], cell.d[i * 4 + 1], cell.d[i * 4 + 2]);
  const thr = inkRel > 0.6 ? I.median(Vs) * inkRel : Math.min(110, I.median(Vs) * inkRel);
  let x0 = cell.w, y0 = cell.h, x1 = -1, y1 = -1;
  for (let y = 0; y < cell.h; y++) for (let x = 0; x < cell.w; x++) if (Vs[y * cell.w + x] < thr) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) { x0 = 0; y0 = 0; x1 = cell.w - 1; y1 = cell.h - 1; }
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1, sc = Math.max(bw / HW, bh / HH) * 1.15;
  const W2 = Math.max(2, Math.round(HW * sc)), H2 = Math.max(2, Math.round(HH * sc));
  const ox = Math.round((x0 + x1) / 2 - W2 / 2), oy = Math.round((y0 + y1) / 2 - H2 / 2);
  const sub = new Float32Array(W2 * H2);
  for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) {
    const X = Math.min(cell.w - 1, Math.max(0, ox + x)), Y = Math.min(cell.h - 1, Math.max(0, oy + y));
    sub[y * W2 + x] = gray[Y * cell.w + X];
  }
  const g = I.resizeGray(sub, W2, H2, HW, HH);
  const v = new Float32Array(HOG_LEN);
  const cw = HW / HC, chh = HH / HC;
  for (let y = 1; y < HH - 1; y++) for (let x = 1; x < HW - 1; x++) {
    const gx = g[y * HW + x + 1] - g[y * HW + x - 1], gy = g[(y + 1) * HW + x] - g[(y - 1) * HW + x];
    const mag = Math.hypot(gx, gy);
    if (!mag) continue;
    let ang = Math.atan2(gy, gx); if (ang < 0) ang += Math.PI; // 向きは 0〜180度
    const bin = Math.min(HB - 1, Math.floor(ang / Math.PI * HB));
    const cx = Math.min(HC - 1, Math.floor(x / cw)), cy = Math.min(HC - 1, Math.floor(y / chh));
    v[(cy * HC + cx) * HB + bin] += mag;
  }
  // 区画ごとに正規化してから全体を正規化
  for (let c = 0; c < HC * HC; c++) {
    let s2 = 0; for (let b = 0; b < HB; b++) s2 += v[c * HB + b] ** 2;
    s2 = Math.sqrt(s2) + 1e-6; for (let b = 0; b < HB; b++) v[c * HB + b] = Math.min(0.4, v[c * HB + b] / s2);
  }
  let mean = 0; for (const x of v) mean += x; mean /= v.length;
  let nrm = 0; for (let i = 0; i < v.length; i++) { v[i] -= mean; nrm += v[i] * v[i]; }
  nrm = Math.sqrt(nrm); if (nrm) for (let i = 0; i < v.length; i++) v[i] /= nrm;
  return { vec: v, ink: base.ink, red: base.red };
}

// 種類ごとの特徴の取り方: hog（写真）、ink+align（図面）、ink（画面）
function cellFeature(cell, prof) {
  if (prof.feat === 'hog') return hogFeature(cell);
  if (prof.feat === 'mix') {
    // 線の向き（種類を見分けやすい）と、位置を合わせた墨の形（先手・後手の向きを見分けやすい）を合わせる
    const a = hogFeature(cell, prof.inkRel), b = feature(cell, true, prof.inkRel);
    const v = new Float32Array(HOG_LEN + FW * FH);
    const wa = Math.SQRT1_2, wb = Math.SQRT1_2;
    for (let i = 0; i < HOG_LEN; i++) v[i] = a.vec[i] * wa;
    for (let i = 0; i < FW * FH; i++) v[HOG_LEN + i] = b.vec[i] * wb;
    return { vec: v, ink: a.ink, red: a.red };
  }
  return feature(cell, !!prof.align, prof.inkRel);
}

// 盤の地の色（各マスの四隅の色の中央値）
function boardColor(rb) {
  const R = [], G = [], B = [];
  for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) for (const [dx, dy] of [[5, 5], [CW - 6, 5], [5, CH - 6], [CW - 6, CH - 6]]) {
    const o = ((r * CH + dy) * rb.w + c * CW + dx) * 4;
    R.push(rb.d[o]); G.push(rb.d[o + 1]); B.push(rb.d[o + 2]);
  }
  return [I.median(R), I.median(G), I.median(B)];
}

// マスの中央部で、盤の地の色と違う画素の割合（写真の駒の有無の判定用）
function occupancy(cell, bc) {
  let k = 0, n = 0;
  for (let y = Math.floor(cell.h * 0.2); y < cell.h * 0.8; y++) for (let x = Math.floor(cell.w * 0.2); x < cell.w * 0.8; x++) {
    const o = (y * cell.w + x) * 4;
    const d = Math.abs(cell.d[o] - bc[0]) + Math.abs(cell.d[o + 1] - bc[1]) + Math.abs(cell.d[o + 2] - bc[2]);
    if (d > 90) k++;
    n++;
  }
  return n ? k / n : 0;
}

function rotVec(v) {
  if (v.length === HOG_LEN + FW * FH) {
    const o = new Float32Array(v.length);
    o.set(rotVec(v.subarray(0, HOG_LEN)), 0);
    o.set(rotVec(v.subarray(HOG_LEN)), HOG_LEN);
    return o;
  }
  const o = new Float32Array(v.length);
  if (v.length === HOG_LEN) {
    // HOG は区画の並びだけを逆にする（180度回しても線の向きは同じ）
    const C = HC * HC;
    for (let c = 0; c < C; c++) for (let b = 0; b < HB; b++) o[(C - 1 - c) * HB + b] = v[c * HB + b];
    return o;
  }
  for (let i = 0; i < v.length; i++) o[v.length - 1 - i] = v[i];
  return o;
}

// ------------------------------------------------------------------ 4. 手本

const cache = new Map(); // profile -> [{label, vec, rvec, red}]

// own=true: その種類の手本だけ（学習のとき）。false: なければクエストの手本で代用（読み取りのとき）
export async function templatesFor(profile, own = false) {
  const key = profile + (own ? ':own' : '');
  if (cache.has(key)) return cache.get(key);
  let rows = await store.byIndex('templates', 'profile', profile);
  if (!own && !rows.length && profile !== 'quest' && profile !== 'book' && profile !== 'photo') {
    // アプリの画面はクエストの手本から始める（似ていれば読める）
    rows = await store.byIndex('templates', 'profile', 'quest');
  }
  const list = rows.map(t => ({ id: t.id, label: t.label, kind: t.kind || 'piece', vec: new Float32Array(t.vec), red: t.red || 0, rvec: rotVec(new Float32Array(t.vec)), addedAt: t.addedAt, tag: t.tag || '' }));
  cache.set(key, list);
  return list;
}

export function clearCache() { cache.clear(); }
// 動作確認用（labtest/dbg_hands.py）: 最後に読んだ図面の持ち駒の切り出し結果
export const paperHandsDebug = () => paperHands.debug;

// 駒を判定。返り値 {v: 盤の値（先手+ 後手-, 0=空）, score, margin, sure}
export function matchCell(f, tpls, inkEmpty, occupied = null) {
  if (occupied === false || (occupied == null && f.ink < inkEmpty)) return { v: 0, score: 1, margin: 1, sure: true };
  const best = new Map();
  for (const t of tpls) {
    if (t.kind !== 'piece' || t.vec.length !== f.vec.length) continue;
    for (const [vec, sign] of [[t.vec, 1], [t.rvec, -1]]) {
      let s = 0;
      for (let i = 0; i < vec.length; i++) s += vec[i] * f.vec[i];
      if ((f.red > 0.01) !== (t.red > 0.01)) s -= 0.15; // 赤い文字（成駒）かどうかが違えば減点
      const v = sign * t.label;
      if (s > (best.get(v) ?? -9)) best.set(v, s);
    }
  }
  if (!best.size) return { v: null, score: 0, margin: 0, sure: false };
  const ranked = [...best.entries()].sort((a, b) => b[1] - a[1]);
  const [v, s1] = ranked[0], s2 = ranked[1] ? ranked[1][1] : -1;
  const low = f.red > 0.01 && f.vec.length === FW * FH ? LOW_SCORE_RED : LOW_SCORE;
  return { v, score: s1, margin: s1 - s2, sure: s1 >= low && s1 - s2 >= LOW_MARGIN };
}

// 配布した手本か（人の確定から覚えた手本ではないか）
const shipped = t => /^(seed|extra\d+)$/.test(t.tag || '') || !(t.addedAt > 1);

// 配布した手本と食い違うか: 別の駒、または逆向きの同じ駒によく似ている（f は先手の向き、label は駒番号）
function clashes(f, label, trusted) {
  if (f.vec.length !== FW * FH) return false; // 写真・図面は似方の目盛りが違うので調べない
  const m = matchCell({ ...f, ink: 1 }, trusted, 0);
  return m.v != null && m.v !== label && m.score >= CLASH;
}

// 手本を配布時のものに入れ直す。keepLearned なら、覚えた手本のうち配布時の手本と食い違わないものは残す。
// 返り値: 取り除いた「覚えた手本」の数
export async function resetTemplates(profile, keepLearned = false) {
  const old = await store.byIndex('templates', 'profile', profile);
  const seedKey = `seedExtra:${profile}`, had = await store.kvGet(seedKey, 0);
  const wipe = async () => { for (const t of await store.byIndex('templates', 'profile', profile)) await store.del('templates', t.id); clearCache(); };
  await wipe();
  await store.kvSet(seedKey, 0);
  await seedTemplates(profile);
  const complete = await store.kvGet(seedKey, 0) >= (EXTRA[profile] || 0);
  if (old.some(shipped) && (!complete || !(await templatesFor(profile, true)).length)) {
    // 配布の手本を読めなかったときは、元に戻す
    await wipe();
    for (const t of old) await store.put('templates', t);
    await store.kvSet(seedKey, had);
    throw new Error('駒の手本を読み込めませんでした');
  }
  const learned = old.filter(t => !shipped(t));
  if (!keepLearned) return learned.length;
  const trusted = await templatesFor(profile, true);
  let removed = 0;
  for (const t of learned) {
    if ((t.kind || 'piece') === 'piece' && clashes({ vec: new Float32Array(t.vec), red: t.red || 0 }, t.label, trusted)) { removed++; continue; }
    await store.put('templates', t);
  }
  clearCache();
  return removed;
}

// v54 より前は配布した「と」（将棋クエスト）が逆さまで、v55 より前は成桂・成香の見本がなく、間違った手本を覚えることがあった。端末ごとに1回だけ直す（直す内容を増やしたら番号を上げる）
export async function repairTemplates() {
  if (await store.kvGet('templatesRepaired', 0) >= 2) return 0;
  const n = await resetTemplates('quest', true);
  await store.kvSet('templatesRepaired', 2);
  return n;
}

export async function addTemplate(profile, label, f, kind = 'piece', tag = '') {
  // label は先手の向きの駒番号（後手の駒は回転済みの特徴で渡す）
  const all = await store.byIndex('templates', 'profile', profile);
  const same = all.filter(t => t.label === label && (t.kind || 'piece') === kind).sort((a, b) => a.addedAt - b.addedAt);
  while (same.length >= MAX_PER_LABEL) await store.del('templates', same.shift().id);
  await store.put('templates', { id: `${profile}:${kind}:${label}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`, profile, kind, label, vec: Array.from(f.vec), red: f.red, addedAt: Date.now(), tag });
  cache.delete(profile); cache.delete(profile + ':own');
}

// ------------------------------------------------------------------ 5. 駒台

// 枚数の数字の画素か（クエストは赤、ウォーズは黄色）
function digitPixel(r, g, b, color) {
  if (color === 'yellow') return r > 200 && g > 0.92 * r && b < 0.5 * g; // ウォーズの数字 (255,243,99)。駒の木目 (255,215,99) と区別する
  return r > 150 && g < r * 0.6 && b < r * 0.6;
}

export function handBlobs(img, g, prof) {
  const hv = I.hsv(img);
  const gx0 = Math.min(g.quad[0][0], g.quad[3][0]), gx1 = Math.max(g.quad[1][0], g.quad[2][0]);
  const gy0 = Math.min(g.quad[0][1], g.quad[1][1]), gy1 = Math.max(g.quad[2][1], g.quad[3][1]);
  const cw = (gx1 - gx0) / 9, ch = (gy1 - gy0) / 9, fm = Math.max(4, (prof.frame ?? 0.1) * cw);
  const bx0 = gx0 - fm, bx1 = gx1 + fm, by0 = gy0 - fm, by1 = gy1 + fm;
  const n = img.w * img.h;
  let m = I.inRange(hv, [8, 40, 150], [32, 220, 255]);   // 駒の木目
  for (let i = 0; i < n; i++) {
    const x = i % img.w, y = (i - x) / img.w;
    if (x >= bx0 && x <= bx1 && y >= by0 && y <= by1) m[i] = 0;
    else if (m[i] && digitPixel(img.d[i * 4], img.d[i * 4 + 1], img.d[i * 4 + 2], prof.digit)) m[i] = 0; // 数字は駒に含めない
  }
  m = I.close(m, img.w, img.h, 3);
  // 駒の文字で上下に割れた塊をまとめる
  let comps = I.components(m, img.w, img.h, Math.round(0.04 * cw * ch)).map(c => ({ x0: c.x, y0: c.y, x1: c.x + c.w, y1: c.y + c.h }));
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < comps.length && !merged; i++) for (let j = i + 1; j < comps.length && !merged; j++) {
      const A = comps[i], B = comps[j];
      const ox = Math.min(A.x1, B.x1) - Math.max(A.x0, B.x0);
      const gap = Math.max(A.y0, B.y0) - Math.min(A.y1, B.y1);
      const hh = Math.max(A.y1, B.y1) - Math.min(A.y0, B.y0);
      if (ox > 0.6 * Math.min(A.x1 - A.x0, B.x1 - B.x0) && gap < 0.15 * ch && hh < 1.3 * ch) {
        comps[i] = { x0: Math.min(A.x0, B.x0), y0: Math.min(A.y0, B.y0), x1: Math.max(A.x1, B.x1), y1: Math.max(A.y1, B.y1) };
        comps.splice(j, 1); merged = true;
      }
    }
  }
  const out = [];
  for (const c of comps) {
    const w = c.x1 - c.x0, h = c.y1 - c.y0;
    if (!(w > 0.45 * cw && w < 1.3 * cw && h > 0.55 * ch && h < 1.3 * ch)) continue;
    // 駒台は盤の左右（盤の高さの範囲）か、上下（盤の幅の範囲）にある。左・上が後手、右・下が先手
    if (c.x1 - c.x0 > 0.95 * cw) c.x1 = c.x0 + 0.85 * cw; // 右横の数字の縁がくっついた分を除く
    const cx = (c.x0 + c.x1) / 2, cy = (c.y0 + c.y1) / 2;
    const nearX = (c.x1 <= bx0 + 2 && c.x1 > bx0 - 2.2 * cw) || (c.x0 >= bx1 - 2 && c.x0 < bx1 + 2.2 * cw);
    const nearY = (c.y1 <= by0 + 2 && c.y1 > by0 - 2.2 * ch) || (c.y0 >= by1 - 2 && c.y0 < by1 + 2.2 * ch);
    if (nearX && cy >= gy0 && cy <= gy1) out.push({ box: [c.x0, c.y0, c.x1, c.y1], side: cx < bx0 ? 1 : 0, cx, cy, at: 'side' });
    else if (nearY && cx >= gx0 - 0.5 * cw && cx <= gx1 + 0.5 * cw) out.push({ box: [c.x0, c.y0, c.x1, c.y1], side: cy < by0 ? 1 : 0, cx, cy, at: 'topbottom' });
  }
  return { blobs: out, cw, ch, bx0: gx0, bx1: gx1 }; // 数字は盤の縁にかかってもよいので、罫線の位置を返す
}

// 駒台の駒の切り出し。駒の外（駒台の背景）と枚数の赤い数字は、駒の木の色で塗りつぶす（墨と間違えないように）
export function handCell(img, b, cw, ch, clean = true) {
  const c = I.crop(img, b.cx - cw / 2 + cw * 0.06, b.cy - ch / 2 + ch * 0.06, b.cx + cw / 2 - cw * 0.06, b.cy + ch / 2 - ch * 0.06);
  if (!clean) return c;
  const hv = I.hsv(c), n = c.w * c.h;
  const wood = I.inRange(hv, [8, 40, 150], [32, 220, 255]);
  const ws = [];
  for (let i = 0; i < n; i += 3) if (wood[i]) ws.push(i);
  if (ws.length * 3 < n * 0.15) return c;
  const pc = [0, 1, 2].map(k => I.median(ws.map(i => c.d[i * 4 + k])));
  const paint = i => { c.d[i * 4] = pc[0]; c.d[i * 4 + 1] = pc[1]; c.d[i * 4 + 2] = pc[2]; };
  for (let y = 0; y < c.h; y++) {
    let a = -1, z = -1;
    for (let x = 0; x < c.w; x++) if (wood[y * c.w + x]) { if (a < 0) a = x; z = x; }
    for (let x = 0; x < c.w; x++) {
      const i = y * c.w + x;
      if (a < 0 || x < a || x > z) paint(i);
      else { const r = c.d[i * 4], g = c.d[i * 4 + 1], bb = c.d[i * 4 + 2]; if (r > 150 && g < r * 0.6 && bb < r * 0.6) paint(i); }
    }
  }
  return c;
}

// 枚数の数字のあたりを切り出す（駒の右下〜右横。後手は回転して左上のこともある）
function digitCrop(img, b, cw, ch, color, bx0 = -1e9, at = 'overlap') {
  const [x0, y0, x1, y1] = b.box;
  // 盤の左にある駒台では、数字の探索範囲を盤にかからないようにする
  // （盤の上下の駒台では関係ないので制限しない）
  const lim = x => (b.side === 1 && b.at !== 'topbottom' ? Math.min(x, bx0) : x);
  // クエストは駒の右下に重なる。ウォーズは駒の右横
  const regions = at === 'right'
    ? [[x0 + cw * 0.6, y0, lim(x0 + cw * 1.6), y1 + ch * 0.1]]
    : [[x1 - cw * 0.45, y0 + (y1 - y0) * 0.2, lim(x1 + cw * 0.75), y1 + ch * 0.25]];
  if (b.side === 1 && at !== 'right') regions.push([x0 - cw * 0.35, y0 - ch * 0.25, lim(x0 + cw * 0.45), y0 + ch * 0.55]);
  let best = null;
  for (const [a, bb, c, d] of regions) {
    const cr = I.crop(img, a, bb, c, d);
    let cnt = 0;
    for (let i = 0; i < cr.w * cr.h; i++) if (digitPixel(cr.d[i * 4], cr.d[i * 4 + 1], cr.d[i * 4 + 2], color)) cnt++;
    if (cnt > 0.012 * cw * ch && (!best || cnt > best.cnt)) best = { cr, cnt };
  }
  return best ? best.cr : null;
}

function digitFeature(cr, color = 'red') {
  const n = cr.w * cr.h, m = new Float32Array(n);
  let x0 = cr.w, y0 = cr.h, x1 = -1, y1 = -1;
  for (let i = 0; i < n; i++) {
    if (digitPixel(cr.d[i * 4], cr.d[i * 4 + 1], cr.d[i * 4 + 2], color)) {
      m[i] = 1; const x = i % cr.w, y = (i - x) / cr.w;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  // いちばん大きい塊（数字そのもの）だけを使う
  const mm = new Uint8Array(n); for (let i = 0; i < n; i++) mm[i] = m[i] ? 1 : 0;
  const cc = I.components(mm, cr.w, cr.h, 1)[0];
  if (cc) { x0 = cc.x; y0 = cc.y; x1 = cc.x + cc.w - 1; y1 = cc.y + cc.h - 1; }
  const w = x1 - x0 + 1, h = y1 - y0 + 1, sub = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sub[y * w + x] = m[(y0 + y) * cr.w + x0 + x];
  const v = I.resizeGray(sub, w, h, 16, 24);
  let mean = 0; for (const x of v) mean += x; mean /= v.length;
  let nrm = 0; for (let i = 0; i < v.length; i++) { v[i] -= mean; nrm += v[i] * v[i]; }
  nrm = Math.sqrt(nrm); if (nrm) for (let i = 0; i < v.length; i++) v[i] /= nrm;
  return { vec: v, ink: mean, red: 1 };
}

// 手本のない数字のために、ブラウザの字体で 1〜9 を描いて手本を作る（太字・ふつうの2種類）
let synth = null;
function synthDigits() {
  if (synth) return synth;
  synth = [];
  try {
    for (const font of ['bold 64px sans-serif', 'bold 64px serif', '900 64px sans-serif']) {
      for (let d = 1; d <= 9; d++) {
        const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(60, 80) : Object.assign(document.createElement('canvas'), { width: 60, height: 80 });
        const x = cv.getContext('2d');
        x.fillStyle = '#fff'; x.fillRect(0, 0, 60, 80);
        x.fillStyle = '#e0281c'; x.font = font; x.textAlign = 'center'; x.textBaseline = 'middle';
        x.fillText(String(d), 30, 42);
        const im = x.getImageData(0, 0, 60, 80);
        const f = digitFeature({ w: 60, h: 80, d: im.data }, 'red');
        if (f) synth.push({ kind: 'digit', label: d, vec: f.vec, synth: true });
      }
    }
  } catch (e) { /* 描けない環境では使わない */ }
  return synth;
}

function matchDigit(f, tpls) {
  let best = null, bs = -9;
  // 実物の手本を優先し、手本のない数字だけ描いた手本で補う
  const have = new Set(tpls.filter(t => t.kind === 'digit').map(t => t.label));
  tpls = tpls.concat(synthDigits().filter(t => !have.has(t.label)));
  for (const t of tpls) {
    if (t.kind !== 'digit') continue;
    let s = 0;
    for (let i = 0; i < t.vec.length; i++) s += t.vec[i] * f.vec[i];
    if (s > bs) { bs = s; best = t.label; }
  }
  return { n: best, score: bs };
}

// 最後に動いた駒のマス（色が変わっている）を探す。返り値: マス番号 または -1
export function lastMoveSquare(rb, board = null) {
  const vals = [];
  for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) {
    const xs = [], x0 = c * CW, y0 = r * CH;
    // マスの外周の帯（駒の文字を避ける）
    for (let y = 3; y < CH - 3; y++) for (let x = 3; x < CW - 3; x++) {
      if (x > 8 && x < CW - 8 && y > 8 && y < CH - 8) continue;
      const o = ((y0 + y) * rb.w + x0 + x) * 4;
      xs.push(rb.d[o] - rb.d[o + 1]);   // 赤み（R-G）
    }
    vals.push(I.median(xs));
  }
  // 盤の絵柄で赤みは場所によって変わるので、周りのマスとの差で比べる
  const score = vals.map((v, i) => {
    const r = Math.floor(i / 9), c = i % 9, nb = [];
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue;
      const rr = r + dr, cc = c + dc;
      if (rr >= 0 && rr < 9 && cc >= 0 && cc < 9) nb.push(vals[rr * 9 + cc]);
    }
    return v - I.median(nb);
  });
  const sorted = [...score].sort((a, b) => b - a);
  lastMoveSquare.info = { top: sorted[0], second: sorted[1] };
  if (sorted[0] < 20) return -1;
  // 移動元と移動先の両方が強調される画面もある。強調されたマスのうち駒があるのが1つだけなら、それが移動先
  if (board) {
    const hot = score.map((v, i) => [v, i]).filter(([v]) => v >= Math.max(20, sorted[0] * 0.5));
    const withPiece = hot.filter(([, i]) => board[i]);
    if (hot.length <= 3 && withPiece.length === 1) return withPiece[0][1];
  }
  if (sorted[0] - sorted[1] < 10) return -1;
  return score.indexOf(sorted[0]);
}

// ------------------------------------------------------------------ 盤の外の持ち駒（図面・写真）
// 盤上の駒を数えて足りない駒を出し、四隅の外側から駒（図面は文字、写真は実物の駒）を探す。
// どちらの持ち駒かは、駒の向き（後手の駒・文字は逆さ）で決め、迷うときは盤のどちら側にあるかで決める。

// 盤のマス座標 (u, v) の範囲を、1マス CW×CH の画像として切り出す。画像の外は a=0
function warpCells(img, quad, u0, v0, u1, v1, k = 1) {
  const map = I.cellMapper(quad), CW = 48 * k, CH = 52 * k;
  const W = Math.round((u1 - u0) * CW), H = Math.round((v1 - v0) * CH);
  const out = new Uint8ClampedArray(W * H * 4), d = img.d;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const [sx, sy] = map(u0 + (x + 0.5) / CW, v0 + (y + 0.5) / CH);
    const o = (y * W + x) * 4;
    if (sx < 0 || sy < 0 || sx > img.w - 1 || sy > img.h - 1) { out[o] = out[o + 1] = out[o + 2] = 255; out[o + 3] = 0; continue; }
    const X = Math.floor(sx), Y = Math.floor(sy), fx = sx - X, fy = sy - Y;
    const X1 = Math.min(img.w - 1, X + 1), Y1 = Math.min(img.h - 1, Y + 1);
    for (let c = 0; c < 3; c++) {
      out[o + c] = (d[(Y * img.w + X) * 4 + c] * (1 - fx) + d[(Y * img.w + X1) * 4 + c] * fx) * (1 - fy)
        + (d[(Y1 * img.w + X) * 4 + c] * (1 - fx) + d[(Y1 * img.w + X1) * 4 + c] * fx) * fy;
    }
    out[o + 3] = 255;
  }
  return { w: W, h: H, d: out, u0, v0, k };
}

// 盤上にない駒の数（本来の枚数 − 盤上の枚数）
function missingPieces(board) {
  const have = {};
  for (const v of board) if (v) { const t = base(Math.abs(v)); have[t] = (have[t] || 0) + 1; }
  const miss = {};
  for (let t = 1; t <= 7; t++) miss[t] = Math.max(0, TOTAL[t] - (have[t] || 0));
  return miss;
}

// 漢数字（一 二 三 十）を横画の数で読む。読めなければ null
function numeralOf(mask, w, h) {
  const rows = [];
  for (let y = 0; y < h; y++) { let k = 0; for (let x = 0; x < w; x++) k += mask[y * w + x]; rows.push(k / w); }
  const cols = [];
  for (let x = 0; x < w; x++) { let k = 0; for (let y = 0; y < h; y++) k += mask[y * w + x]; cols.push(k / h); }
  const mx = Math.max(...rows);
  if (mx < 0.35) return null;
  // 横画の数 = 行ごとの墨の量の山の数（山は最大の半分以上、谷は3割未満）
  let strokes = 0, inS = false;
  for (const r of rows) { if (r >= mx * 0.5 && !inS) { strokes++; inS = true; } else if (r < mx * 0.3) inS = false; }
  const tall = Math.max(...cols) > 0.65; // 縦画
  const mid = rows.filter(r => r >= mx * 0.3 && r < mx * 0.5).length / h; // 横画でも空白でもない行（ほかの字形）
  if (tall && strokes === 1) return 10;
  if (tall || mid > 0.3) return null;
  return strokes >= 1 && strokes <= 3 ? strokes : null;
}

// 文字の範囲だけを残して（周りの文字のかけらは紙の色で消して）余白をつけて切り出す
function glyphCrop(E, x0, y0, x1, y1, pad, bg = 255) {
  const gw = x1 - x0 + 1, gh = y1 - y0 + 1, m = Math.round(Math.max(gw, gh) * pad);
  const c = I.crop(E, x0 - m, y0 - m, x1 + 1 + m, y1 + 1 + m);
  const ox = Math.max(0, Math.round(x0 - m)), oy = Math.max(0, Math.round(y0 - m));
  for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) {
    const X = ox + x, Y = oy + y;
    if (X >= x0 && X <= x1 && Y >= y0 && Y <= y1) continue;
    const o = (y * c.w + x) * 4; c.d[o] = c.d[o + 1] = c.d[o + 2] = bg;
  }
  return c;
}

// 持ち駒の候補の種類ごとの一致度（向きは問わない）。返り値 [{t, score}]（高い順）
function typeScores(f, tpls) {
  const best = {};
  for (const t of tpls) {
    if (t.kind !== 'piece' || t.vec.length !== f.vec.length || t.label > 7) continue;
    for (const vec of [t.vec, t.rvec]) {
      let s = 0;
      for (let i = 0; i < vec.length; i++) s += vec[i] * f.vec[i];
      if (s > (best[t.label] ?? -9)) best[t.label] = s;
    }
  }
  return Object.entries(best).map(([t, score]) => ({ t: +t, score })).sort((a, b) => b.score - a.score);
}

// 盤上の駒をこの画像専用の手本にする（同じ書体・同じ駒なので、持ち駒の照合に強い）
function localTemplates(cells) {
  return cells.filter(c => c.v && Math.abs(c.v) <= 7).map(c => {
    const vec = c.v < 0 ? rotVec(c.f.vec) : c.f.vec;
    return { label: Math.abs(c.v), kind: 'piece', vec, rvec: rotVec(vec), red: c.f.red, local: true };
  });
}

// 図面: 盤の左右にある縦書きの「☗先手 桂歩三」「後手 歩三」を、文字ごとに切って読む
function paperHands(img, quad, prof, tpls, miss) {
  // 文字は盤の駒より小さいので、細かく（1マス96画素で）切り出す
  const E = warpCells(img, quad, -3, -1.5, 12.5, 10.5, 2), W = E.w, H = E.h, CW = 96, CH = 104;
  const ux = u => Math.round((u - E.u0) * CW);
  const Vs = [];
  for (let i = 0; i < W * H; i += 7) if (E.d[i * 4 + 3]) Vs.push(Math.max(E.d[i * 4], E.d[i * 4 + 1], E.d[i * 4 + 2]));
  const bg = I.median(Vs) || 230;
  // 紙の影やページの傾きに負けないよう、周りの明るさと比べて暗い画素を墨とする
  const gray = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) gray[i] = E.d[i * 4 + 3] ? Math.max(E.d[i * 4], E.d[i * 4 + 1], E.d[i * 4 + 2]) : bg;
  const S = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += gray[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row; } }
  const R = Math.round(CW * 0.6);
  const ink = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, r = E.d[i * 4], g = E.d[i * 4 + 1];
    if (!E.d[i * 4 + 3] || r - g > 60) continue; // 画像の外・赤い線は除く
    const xa = Math.max(0, x - R), xb = Math.min(W, x + R + 1), ya = Math.max(0, y - R), yb = Math.min(H, y + R + 1);
    const mean = (S[yb * (W + 1) + xb] - S[ya * (W + 1) + xb] - S[yb * (W + 1) + xa] + S[ya * (W + 1) + xa]) / ((xb - xa) * (yb - ya));
    if (gray[i] < mean * 0.72 && gray[i] < bg * 0.85) ink[i] = 1;
  }
  const out = [];
  const dbg = paperHands.debug = { E, cols: [], items: [] }; // 動作確認用
  // 右（先手側、筋の数字の列より外）と左（後手側）
  for (const [ua, ub, near] of [[9.15, 12.5, 0], [-3, -0.2, 1]]) {
    const xa = ux(ua), xb = ux(ub);
    // 持ち駒の文字は盤の横にある（盤の上下の本文などは見ない）
    const ya = Math.round((-0.6 - E.v0) * CH), yb = Math.round((9.6 - E.v0) * CH);
    const proj = [];
    for (let x = xa; x < xb; x++) { let k = 0; for (let y = ya; y < yb; y++) k += ink[y * W + x]; proj.push(k); }
    // 列を探す
    const cols = [];
    let st = -1, gap = 0;
    for (let i = 0; i <= proj.length; i++) {
      const on = i < proj.length && proj[i] >= 3;
      if (on) { if (st < 0) st = i; gap = 0; } else if (st >= 0 && ++gap > CW * 0.15) { cols.push([xa + st, xa + i - gap]); st = -1; gap = 0; }
    }
    if (st >= 0) cols.push([xa + st, xa + proj.length - 1]);
    for (const [cx0, cx1] of cols) {
      const cw = cx1 - cx0 + 1, cu = E.u0 + (cx0 + cx1) / 2 / CW;
      dbg.cols.push([cx0, cx1, cu]);
      if (cw < CW * 0.3 || cw > CW * 1.5) continue;
      if (near === 0 && cu < 9.9) continue;          // 段の数字（一〜九）の列
      // 縦方向に、墨のある行のかたまりを文字にまとめる
      const runs = [];
      let rs = -1;
      for (let y = ya; y <= yb; y++) {
        let on = false;
        if (y < yb) for (let x = cx0; x <= cx1; x++) if (ink[y * W + x]) { on = true; break; }
        if (on && rs < 0) rs = y; else if (!on && rs >= 0) { runs.push([rs, y - 1]); rs = -1; }
      }
      const glyphs = [];
      let cur = null;
      // 漢数字（二・三）は横画の間が空くので、細い画どうしは離れていてもまとめる
      const thin = r => r[1] - r[0] + 1 < cw * 0.3;
      for (const r of runs) {
        if (cur && r[1] - cur[0] + 1 <= cw * 1.1 && (r[0] - cur[1] < cw * 0.35 || (thin(r) && cur.thin))) { cur[1] = r[1]; cur.thin = cur.thin && thin(r); }
        else { if (cur) glyphs.push(cur); cur = [r[0], r[1]]; cur.thin = thin(r); }
      }
      if (cur) glyphs.push(cur);
      const items = [];
      for (const [gy0, gy1] of glyphs) {
        if (gy1 - gy0 + 1 < 2) continue;
        // 文字の横の範囲
        let gx0 = cx1, gx1 = cx0;
        for (let y = gy0; y <= gy1; y++) for (let x = cx0; x <= cx1; x++) if (ink[y * W + x]) { if (x < gx0) gx0 = x; if (x > gx1) gx1 = x; }
        const gw = gx1 - gx0 + 1, gh = gy1 - gy0 + 1;
        const crop = glyphCrop(E, gx0, gy0, gx1, gy1, 0.22, bg);
        const f = cellFeature(crop, prof);
        const ts = typeScores(f, tpls), top = ts[0] || { t: 0, score: 0 };
        // 盤上にない駒（＝持ち駒になりうる駒）の中で最も似ているもの
        const cand = ts.find(x => miss[x.t] > 0) || { t: 0, score: 0 };
        const mask = new Uint8Array(gw * gh);
        for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) mask[y * gw + x] = ink[(gy0 + y) * W + gx0 + x];
        const square = gh > cw * 0.6 && gw > cw * 0.6;
        const ok = square && cand.t && cand.score >= 0.45 && top.score - cand.score < 0.06;
        const piece = ok ? { t: cand.t, score: cand.score, sure: cand.score >= 0.6 && cand.t === top.t } : null;
        items.push({ y: (gy0 + gy1) / 2, piece, num: piece ? null : numeralOf(mask, gw, gh), score: cand.score });
        dbg.items.push({ box: [gx0, gy0, gx1, gy1], v: top.t, cand: cand.t, score: +cand.score.toFixed(2), piece: !!piece, num: items[items.length - 1].num });
      }
      // 図面では、盤の右が先手（上から下へ読む）、左が後手（文字が逆さで、下から上へ読む）
      if (!items.some(it => it.piece)) continue;
      const side = near;
      const seq = items.sort((a, b) => side === 0 ? a.y - b.y : b.y - a.y);
      for (let k = 0; k < seq.length; k++) {
        const it = seq[k];
        if (!it.piece) continue;
        let n = 1, nk = k + 1, numKnown = true;
        if (nk < seq.length && !seq[nk].piece) {
          const a = seq[nk].num;
          if (a == null) numKnown = false;
          else if (a === 10) { n = 10; if (nk + 1 < seq.length && seq[nk + 1].num && seq[nk + 1].num < 10) n += seq[nk + 1].num; }
          else n = a;
        }
        out.push({ side, t: it.piece.t, n, sure: it.piece.sure && numKnown, numKnown });
      }
    }
  }
  return out;
}

// 写真: 盤の外に置かれた実物の駒（白っぽく、色の薄いかたまり）を探す
function photoHands(img, quad, prof, tpls, miss) {
  const E = warpCells(img, quad, -3, -3, 12, 12), W = E.w, H = E.h;
  const hv = I.hsv(E);
  const pale = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    if (!E.d[i * 4 + 3]) continue;
    const u = E.u0 + (i % W + 0.5) / CW, v = E.v0 + (Math.floor(i / W) + 0.5) / CH;
    if (u > -0.15 && u < 9.15 && v > -0.15 && v < 9.15) continue; // 盤の中
    if (hv.V[i] > 140 && hv.S[i] < 95) pale[i] = 1;
  }
  const m2 = I.open(pale, W, H, 2);
  const comps = I.components(m2, W, H, Math.round(CW * CH * 0.2));
  const out = [];
  for (const c of comps) {
    const ar = c.h / c.w, area = c.w * c.h / (CW * CH);
    if (ar < 0.8 || ar > 1.8 || area < 0.3 || area > 1.8 || c.area / (c.w * c.h) < 0.45) continue;
    // 駒の外（机など）は駒の地の色で塗りつぶしてから、盤上と同じ特徴で読む
    const cr = I.crop(E, c.x, c.y, c.x + c.w, c.y + c.h);
    const fill = [];
    for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) if (m2[(c.y + y) * W + c.x + x]) fill.push(y * c.w + x);
    const pc = [0, 1, 2].map(ch => I.median(fill.filter((_, k) => k % 5 === 0).map(i => cr.d[i * 4 + ch])));
    for (let y = 0; y < c.h; y++) {
      let a = -1, b = -1;
      for (let x = 0; x < c.w; x++) if (m2[(c.y + y) * W + c.x + x]) { if (a < 0) a = x; b = x; }
      for (let x = 0; x < c.w; x++) if (a < 0 || x < a || x > b) { const o = (y * c.w + x) * 4; cr.d[o] = pc[0]; cr.d[o + 1] = pc[1]; cr.d[o + 2] = pc[2]; }
    }
    const f = cellFeature(cr, prof);
    const m = matchCell(f, tpls.filter(t => t.label <= 7 && miss[t.label] > 0), 0, true);
    if (!m.v || Math.abs(m.v) > 7 || m.score < 0.4) continue;
    const cu = E.u0 + (c.x + c.w / 2) / CW, cv = E.v0 + (c.y + c.h / 2) / CH;
    const near = cv > 9 || (cu > 9 && cv > 4.5) ? 0 : cv < 0 || (cu < 0 && cv < 4.5) ? 1 : null;
    let side = m.v > 0 ? 0 : 1;
    if (!m.sure && near != null) side = near;
    out.push({ side, t: Math.abs(m.v), n: 1, sure: m.sure && (near == null || near === side), numKnown: true });
  }
  return out;
}

// 見つけた持ち駒を、盤上にない駒の数と突き合わせて pos.hands に入れる
function applyOutsideHands(pos, found, unsure, fillRest) {
  const miss = missingPieces(pos.board);
  let got = 0;
  const put = (h, n) => {
    n = Math.min(n, miss[h.t]);
    if (n <= 0) return;
    pos.hands[h.side][h.t] += n; miss[h.t] -= n; got++;
    if (!h.sure || n !== h.n) unsure.push(`hand:${h.side}:${h.t}`);
  };
  // 枚数が読めたものを先に入れ、読めなかったもの（四・五…など）には残りの枚数を回す
  for (const h of found) if (h.numKnown) put(h, h.n);
  for (const h of found) {
    if (h.numKnown) continue;
    const others = found.filter(o => o !== h && o.t === h.t && !o.numKnown).length;
    put(h, others ? 1 : miss[h.t]);
  }
  if (!got) return false;
  // 片方の持ち駒が見つからなかったときは、残りの駒をそちらの持ち駒とみなす（実戦の図面・詰将棋の「残り全部」）
  const has = [0, 1].map(s => pos.hands[s].some(x => x > 0));
  const rest = Object.values(miss).reduce((a, b) => a + b, 0);
  if (fillRest && has[0] !== has[1] && rest <= 3) {
    const s = has[0] ? 1 : 0;
    for (let t = 1; t <= 7; t++) if (miss[t]) { pos.hands[s][t] += miss[t]; miss[t] = 0; unsure.push(`hand:${s}:${t}`); }
  }
  return true;
}

// ------------------------------------------------------------------ 本体

// 返り値: {quad, found, board: Int8Array(81), hands: [[...9],[...9]], sure: bool[81], unsure: [文字列], problems: [文字列], sfen, handsAuto}
// 画像の種類を自動で判別する: いくつかの種類で読んでみて、自信のないマスと駒数の矛盾が最も少ないものを選ぶ
const AUTO_CANDIDATES = ['quest', 'wars', 'book', 'photo'];
export async function read(blob, profileId = 'quest', opts = {}) {
  if (profileId === 'auto' || !PROFILES[profileId] || PROFILES[profileId].auto) {
    const img = opts.img || await I.loadImage(blob);
    let best = null;
    for (const id of AUTO_CANDIDATES) {
      const r = await readAs(blob, id, { ...opts, img, autoTurn: true });
      const score = r.unsure.length + 3 * r.problems.length + (r.found ? 0 : 60);
      if (!best || score < best.score) best = { r, score };
    }
    return best.r;
  }
  return readAs(blob, profileId, opts);
}

async function readAs(blob, profileId, opts) {
  const prof = PROFILES[profileId] || PROFILES.other;
  const img = opts.img || await I.loadImage(blob);
  let g = opts.quad ? { quad: opts.quad, found: true } : findBoard(img, prof.method);
  if (g.found && (prof.method === 'photo' || prof.method === 'paper' || g.perspective)) g = { ...g, quad: refineQuad(img, g.quad) };
  const rb = rectify(img, g.quad);
  const tpls = await templatesFor(profileId);
  const pos = new Position();
  const sure = new Array(81).fill(true), unsure = [];
  const bc = prof.occupy ? boardColor(rb) : null;
  const boardCells = [];
  for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) {
    const cell = cellImage(rb, c, r, prof.inset);
    const f = cellFeature(cell, prof);
    const occ = bc ? (occupancy(cell, bc) >= prof.occupy || f.ink >= 0.03) && f.ink >= prof.inkEmpty : null;
    const m = matchCell(f, tpls, prof.inkEmpty, occ);
    const i = r * 9 + c;
    if (m.v && m.sure) boardCells.push({ v: m.v, f });
    if (m.v == null) { pos.board[i] = 0; sure[i] = false; unsure.push(`sq:${i}`); continue; }
    // 空きと判定したが少し墨がある（薄い印刷の駒かもしれない）マスは確認してもらう
    if (m.v === 0 && !bc && f.ink >= prof.inkEmpty * 0.3) { pos.board[i] = 0; sure[i] = false; unsure.push(`sq:${i}`); continue; }
    pos.board[i] = m.v;
    if (!m.sure) { sure[i] = false; unsure.push(`sq:${i}`); }
  }
  let handsAuto = false;
  const handBoxes = [];
  if (prof.hands === 'auto' && g.found) {
    handsAuto = true;
    const { blobs, cw, ch, bx0 } = handBlobs(img, g, prof);
    for (const b of blobs) {
      const f = feature(handCell(img, b, cw, ch, prof.cleanHand !== false));
      const m = matchCell(f, tpls, prof.inkEmpty);
      if (!m.v) continue;
      const t = base(Math.abs(m.v));
      const looks = m.v > 0 ? 0 : 1;
      if (t === K || Math.abs(m.v) > 8) { unsure.push(`hand:${b.side}:${t}`); continue; }
      let n = 1, dsure = true;
      const dc = digitCrop(img, b, cw, ch, prof.digit, bx0, prof.digitAt);
      if (dc) {
        const df = digitFeature(dc, prof.digit);
        const md = df ? matchDigit(df, tpls) : { n: null, score: 0 };
        if (md.n && md.score >= 0.6) n = md.n; else { n = 2; dsure = false; }
      }
      pos.hands[b.side][t] += n;
      handBoxes.push({ ...b, piece: t, count: n });
      if (!m.sure || !dsure || looks !== b.side) unsure.push(`hand:${b.side}:${t}`);
    }
  }
  // 図面・写真: 盤の外に写っている持ち駒を探す
  let outside = [];
  if (prof.hands === 'manual' && g.found && !opts.noOutsideHands) {
    try {
      const miss = missingPieces(pos.board);
      const all = localTemplates(boardCells).concat(tpls);
      outside = prof.method === 'photo' ? photoHands(img, g.quad, prof, all, miss) : paperHands(img, g.quad, prof, all, miss);
      if (applyOutsideHands(pos, outside, unsure, prof.method === 'paper')) handsAuto = true;
    } catch (e) { console.warn('持ち駒の読み取りに失敗', e); }
  }
  const problems = checkCounts(pos, unsure, handsAuto);
  // 手番
  let turn = 0, turnKnown = false, turnHow = '', lastSq = -1;
  if (opts.turn != null) { turn = opts.turn; turnKnown = true; turnHow = '指定'; }
  else {
    // 最後に動いた駒のマスが色で強調されていれば（ウォーズ・棋桜など）、その駒の持ち主の反対側が手番
    // 自動判別のときは、画面系の画像なら種類に関係なく強調マスを探す
    if (prof.turn === 'lastmove' || (opts.autoTurn && prof.method === 'wood')) {
      lastSq = lastMoveSquare(rb, pos.board);
      if (lastSq >= 0 && pos.board[lastSq]) { turn = pos.board[lastSq] > 0 ? 1 : 0; turnKnown = true; turnHow = '最後に動いた駒（色の付いたマス）から判定'; }
    }
    if (!turnKnown && prof.turn === 'bottom') { turn = 0; turnKnown = true; turnHow = '下側の手番'; }
  }
  pos.turn = turn;
  return {
    quad: g.quad, found: g.found, img, board: Array.from(pos.board), hands: [Array.from(pos.hands[0]), Array.from(pos.hands[1])],
    sure, unsure: [...new Set(unsure)], problems, sfen: pos.toSFEN(), handsAuto, handBoxes, turnKnown, turnHow, lastSq, lastInfo: lastMoveSquare.info, profile: profileId, outsideHands: outside,
  };
}

function checkCounts(pos, unsure, handsAuto) {
  const have = {}, kings = [0, 0];
  for (let i = 0; i < 81; i++) {
    const v = pos.board[i];
    if (!v) continue;
    const t = base(Math.abs(v));
    have[t] = (have[t] || 0) + 1;
    if (t === K) kings[v > 0 ? 0 : 1]++;
  }
  for (const s of [0, 1]) for (let t = 1; t <= 7; t++) have[t] = (have[t] || 0) + pos.hands[s][t];
  const problems = [];
  if (handsAuto) {
    for (let t = 1; t <= 7; t++) {
      const diff = TOTAL[t] - (have[t] || 0);
      if (!diff) continue;
      // 片方の駒台にしかなく、枚数が読めていない駒は、残りの枚数から決める
      const holders = [0, 1].filter(s => pos.hands[s][t] > 0);
      const uns = holders.filter(s => unsure.includes(`hand:${s}:${t}`));
      if (holders.length === 1 && uns.length && pos.hands[holders[0]][t] + diff >= 1) {
        pos.hands[holders[0]][t] += diff;
        unsure.splice(unsure.indexOf(`hand:${holders[0]}:${t}`), 1);
        have[t] = TOTAL[t];
        continue;
      }
      problems.push(`${'　歩香桂銀金角飛'[t]}の数が合いません（${have[t] || 0}枚／本来${TOTAL[t]}枚）`);
    }
  } else {
    for (let t = 1; t <= 7; t++) if ((have[t] || 0) > TOTAL[t]) problems.push(`${'　歩香桂銀金角飛'[t]}が多すぎます`);
  }
  if (kings[0] !== 1 || kings[1] !== 1) problems.push('玉の数が合いません');
  return problems;
}

// 人が確定した局面を正解として学習する。返り値: 追加した手本の数
export async function learn(blob, profileId, quad, sfen, opts = {}) {
  const img = opts.img || await I.loadImage(blob);
  const truth = Position.fromSFEN(sfen);
  const rb = rectify(img, quad);
  const tpls = await templatesFor(profileId, true);
  const prof = PROFILES[profileId] || PROFILES.other;
  let added = 0;
  const trusted = tpls.filter(shipped);
  // 画像と正解の盤がほとんど食い違うとき（盤を180度回した、別の局面を貼り付けたなど）は、間違って覚えないよう何もしない
  let known = 0, differ = 0;
  for (let i = 0; i < 81; i++) {
    const v = truth.board[i];
    if (!v) continue;
    const f = cellFeature(cellImage(rb, i % 9, Math.floor(i / 9), prof.inset), prof);
    const m = matchCell(f, tpls, prof.inkEmpty);
    if (!m.sure) continue;
    known++;
    if (m.v !== v) differ++;
  }
  if (known >= 4 && differ > known / 2) return 0;
  for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) {
    const v = truth.board[r * 9 + c];
    if (!v) continue;
    let f = cellFeature(cellImage(rb, c, r, prof.inset), prof);
    const m = matchCell(f, await templatesFor(profileId, true), prof.inkEmpty, true);
    if (m.v === v && m.score > 0.85) continue;
    if (v < 0) f = { ...f, vec: rotVec(f.vec) };
    if (f.ink < prof.inkEmpty || clashes(f, Math.abs(v), trusted)) continue; // 駒が写っていない、または直し漏れ
    await addTemplate(profileId, Math.abs(v), f, 'piece', `${sfen}@${r * 9 + c}`);
    added++;
  }
  // 駒台（アプリの画面のみ）: 外側の端から 歩→香→桂→銀→金→角→飛 の順に並ぶ表示を前提にする
  if (prof.hands === 'auto' && opts.handsFromImage !== false) {
    const g = { quad, found: true };
    const { blobs, cw, ch, bx0 } = handBlobs(img, g, prof);
    for (const side of [0, 1]) {
      // 左右の駒台は外側の端から、上下の駒台は左から 歩→香→桂… の順に並ぶ
      const bs = blobs.filter(b => b.side === side).sort((a, b) => a.at === 'topbottom' ? a.cx - b.cx : side === 1 ? a.cy - b.cy : b.cy - a.cy);
      const kinds = [1, 2, 3, 4, 5, 6, 7].filter(t => truth.hands[side][t] > 0);
      if (bs.length !== kinds.length) continue;
      for (let k = 0; k < bs.length; k++) {
        const t = kinds[k], b = bs[k];
        let f = feature(handCell(img, b, cw, ch, prof.cleanHand !== false));
        const want = side === 0 ? t : -t;
        const m = matchCell(f, await templatesFor(profileId, true), prof.inkEmpty);
        if (!(m.v === want && m.score > 0.85)) {
          if (side === 1) f = { ...f, vec: rotVec(f.vec) };
          if (clashes(f, t, trusted)) continue;
          await addTemplate(profileId, t, f, 'piece', 'hand');
          added++;
        }
        const n = truth.hands[side][t];
        const dc = digitCrop(img, b, cw, ch, prof.digit, bx0, prof.digitAt);
        if (dc && n >= 2) {
          const df = digitFeature(dc, prof.digit);
          if (df) {
            const md = matchDigit(df, await templatesFor(profileId, true));
            if (md.n !== n || md.score < 0.85) { await addTemplate(profileId, n, df, 'digit', 'hand'); added++; }
          }
        }
      }
    }
  }
  return added;
}

// 手本の初期データを読み込む。
//   templates/<profile>/index.json と PNG（画像から特徴を作る）、
//   または templates/<profile>/vectors.json（特徴そのもの）
// 追加の手本（別の駒の絵柄など）。extra-<番号>.json を、まだ入れていない端末にだけ足す
const EXTRA = { quest: 4 };
async function seedExtra(profile) {
  const want = EXTRA[profile] || 0;
  const have = await store.kvGet(`seedExtra:${profile}`, 0);
  let n = 0;
  for (let k = have + 1; k <= want; k++) {
    try {
      const res = await fetch(new URL(`../../templates/${profile}/extra-${k}.json`, import.meta.url));
      if (!res.ok) break;
      for (const t of await res.json()) {
        await store.put('templates', { ...t, id: `${profile}:extra${k}:${n}`, profile, addedAt: 1, tag: `extra${k}` });
        n++;
      }
      await store.kvSet(`seedExtra:${profile}`, k);
    } catch (e) { break; }
  }
  if (n) { cache.delete(profile); cache.delete(profile + ':own'); }
  return n;
}

export async function seedTemplates(profile = 'quest') {
  const existing = await store.byIndex('templates', 'profile', profile);
  if (existing.length) return seedExtra(profile);
  const baseUrl = new URL(`../../templates/${profile}/`, import.meta.url);
  let n = 0;
  try {
    const res = await fetch(new URL('vectors.json', baseUrl));
    if (res.ok) {
      for (const t of await res.json()) {
        await store.put('templates', { ...t, id: `${profile}:seed:${n}`, profile, addedAt: 0, tag: 'seed' });
        n++;
      }
      cache.delete(profile); cache.delete(profile + ':own');
      return n;
    }
  } catch (e) { /* 次の方法へ */ }
  let list;
  try { list = await (await fetch(new URL('index.json', baseUrl))).json(); } catch (e) { return 0; }
  for (const it of list) {
    const blob = await (await fetch(new URL(it.file, baseUrl))).blob();
    const img = await I.loadImage(blob, 4000);
    const f = it.kind === 'digit' ? digitFeature(img) : feature(img);
    if (!f) continue;
    await store.put('templates', { id: `${profile}:seed:${it.file}`, profile, kind: it.kind, label: it.label, vec: Array.from(f.vec), red: f.red, addedAt: 0, tag: 'seed' });
    n++;
  }
  cache.delete(profile); cache.delete(profile + ':own');
  return n + await seedExtra(profile);
}

export { HAND_ORDER, P, G, promoted };
