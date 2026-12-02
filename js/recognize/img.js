// 画像処理の部品（外部ライブラリなし）。
// 画像は {w, h, d: Uint8ClampedArray(RGBA)} で扱う。

export async function loadImage(blob, maxSide = 1800) {
  const bmp = await createImageBitmap(blob);
  const sc = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * sc), h = Math.round(bmp.height * sc);
  const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close && bmp.close();
  return { w, h, d: ctx.getImageData(0, 0, w, h).data, scale: sc };
}

// OpenCV と同じ尺度の HSV（H: 0-180, S・V: 0-255）
export function hsv(img) {
  const n = img.w * img.h, H = new Uint8Array(n), S = new Uint8Array(n), V = new Uint8Array(n), d = img.d;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const r = d[j], g = d[j + 1], b = d[j + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), df = mx - mn;
    V[i] = mx;
    S[i] = mx ? Math.round(255 * df / mx) : 0;
    let h = 0;
    if (df) {
      if (mx === r) h = 60 * (((g - b) / df) % 6);
      else if (mx === g) h = 60 * ((b - r) / df + 2);
      else h = 60 * ((r - g) / df + 4);
    }
    if (h < 0) h += 360;
    H[i] = Math.round(h / 2) % 180;
  }
  return { H, S, V, w: img.w, h: img.h };
}

export function inRange(hv, [h0, s0, v0], [h1, s1, v1]) {
  const n = hv.w * hv.h, m = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const h = hv.H[i], s = hv.S[i], v = hv.V[i];
    m[i] = (h >= h0 && h <= h1 && s >= s0 && s <= s1 && v >= v0 && v <= v1) ? 1 : 0;
  }
  return m;
}

// 2値画像の膨張・収縮（正方形の窓）
function runMax(m, w, h, k, horizontal, isMax) {
  const out = new Uint8Array(m.length), r = k >> 1;
  const L = horizontal ? w : h, M = horizontal ? h : w;
  for (let a = 0; a < M; a++) {
    for (let b = 0; b < L; b++) {
      let v = isMax ? 0 : 1;
      for (let o = -r; o <= r; o++) {
        const bb = b + o;
        if (bb < 0 || bb >= L) { if (!isMax) { v = 0; break; } continue; }
        const x = horizontal ? m[a * w + bb] : m[bb * w + a];
        if (isMax && x) { v = 1; break; }
        if (!isMax && !x) { v = 0; break; }
      }
      out[horizontal ? a * w + b : b * w + a] = v;
    }
  }
  return out;
}
export const dilate = (m, w, h, k) => runMax(runMax(m, w, h, k, true, true), w, h, k, false, true);
export const erode = (m, w, h, k) => runMax(runMax(m, w, h, k, true, false), w, h, k, false, false);
export const close = (m, w, h, k) => erode(dilate(m, w, h, k), w, h, k);
export const open = (m, w, h, k) => dilate(erode(m, w, h, k), w, h, k);

// 連結成分: [{x, y, w, h, area}]（area の大きい順）
export function components(m, w, h, minArea = 1) {
  const lab = new Int32Array(m.length);
  const out = [];
  const stack = new Int32Array(m.length);
  let id = 0;
  for (let i = 0; i < m.length; i++) {
    if (!m[i] || lab[i]) continue;
    id++;
    let sp = 0, x0 = w, y0 = h, x1 = 0, y1 = 0, area = 0;
    stack[sp++] = i; lab[i] = id;
    while (sp) {
      const p = stack[--sp], x = p % w, y = (p - x) / w;
      area++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && m[p - 1] && !lab[p - 1]) { lab[p - 1] = id; stack[sp++] = p - 1; }
      if (x < w - 1 && m[p + 1] && !lab[p + 1]) { lab[p + 1] = id; stack[sp++] = p + 1; }
      if (y > 0 && m[p - w] && !lab[p - w]) { lab[p - w] = id; stack[sp++] = p - w; }
      if (y < h - 1 && m[p + w] && !lab[p + w]) { lab[p + w] = id; stack[sp++] = p + w; }
    }
    if (area >= minArea) out.push({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, area });
  }
  return out.sort((a, b) => b.area - a.area);
}

// 4点（左上・右上・右下・左下）から出力の長方形への射影変換で切り出す
export function warp(img, quad, outW, outH) {
  const Hm = homography([[0, 0], [outW, 0], [outW, outH], [0, outH]], quad);
  const out = new Uint8ClampedArray(outW * outH * 4), d = img.d, W = img.w, Hh = img.h;
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const X = x + 0.5, Y = y + 0.5;
      const z = Hm[6] * X + Hm[7] * Y + 1;
      const sx = (Hm[0] * X + Hm[1] * Y + Hm[2]) / z - 0.5;
      const sy = (Hm[3] * X + Hm[4] * Y + Hm[5]) / z - 0.5;
      const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
      const o = (y * outW + x) * 4;
      for (let c = 0; c < 3; c++) {
        const g = (xx, yy) => d[(Math.min(Hh - 1, Math.max(0, yy)) * W + Math.min(W - 1, Math.max(0, xx))) * 4 + c];
        out[o + c] = (g(x0, y0) * (1 - fx) + g(x0 + 1, y0) * fx) * (1 - fy) + (g(x0, y0 + 1) * (1 - fx) + g(x0 + 1, y0 + 1) * fx) * fy;
      }
      out[o + 3] = 255;
    }
  }
  return { w: outW, h: outH, d: out };
}

// dst の点を src の点へ移す射影変換の係数（8個）
export function homography(dst, src) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = dst[i], [u, v] = src[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  return solveLinear(A, b);
}

function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const div = M[c][c] || 1e-12;
    for (let k = c; k <= n; k++) M[c][k] /= div;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c];
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map(r => r[n]);
}

export function crop(img, x0, y0, x1, y1) {
  x0 = Math.max(0, Math.round(x0)); y0 = Math.max(0, Math.round(y0));
  x1 = Math.min(img.w, Math.round(x1)); y1 = Math.min(img.h, Math.round(y1));
  const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0), out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) out.set(img.d.subarray(((y0 + y) * img.w + x0) * 4, ((y0 + y) * img.w + x0 + w) * 4), y * w * 4);
  return { w, h, d: out };
}

export function rotate180(img) {
  const out = new Uint8ClampedArray(img.d.length), n = img.w * img.h;
  for (let i = 0; i < n; i++) out.set(img.d.subarray(i * 4, i * 4 + 4), (n - 1 - i) * 4);
  return { w: img.w, h: img.h, d: out };
}

// 面積平均で縮小（拡大は最近傍）した1チャンネルの配列
export function resizeGray(src, sw, sh, dw, dh) {
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const ya = y * sh / dh, yb = (y + 1) * sh / dh;
    for (let x = 0; x < dw; x++) {
      const xa = x * sw / dw, xb = (x + 1) * sw / dw;
      let s = 0, a = 0;
      for (let yy = Math.floor(ya); yy < Math.ceil(yb); yy++) {
        const wy = Math.min(yb, yy + 1) - Math.max(ya, yy);
        for (let xx = Math.floor(xa); xx < Math.ceil(xb); xx++) {
          const wx = Math.min(xb, xx + 1) - Math.max(xa, xx);
          s += src[Math.min(sh - 1, yy) * sw + Math.min(sw - 1, xx)] * wx * wy; a += wx * wy;
        }
      }
      out[y * dw + x] = a ? s / a : 0;
    }
  }
  return out;
}

export function median(arr) {
  const a = Array.from(arr).sort((x, y) => x - y);
  return a.length ? a[a.length >> 1] : 0;
}

// 画像を Blob（PNG）にする（手本の保存・表示用）
export async function toBlob(img) {
  const cv = new OffscreenCanvas(img.w, img.h);
  cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.d), img.w, img.h), 0, 0);
  return cv.convertToBlob({ type: 'image/png' });
}

// 盤のマス単位の座標 (u, v)（0〜9）を、画像の座標に移す関数を返す
export function cellMapper(quad) {
  const H = homography([[0, 0], [9, 0], [9, 9], [0, 9]], quad);
  return (u, v) => {
    const z = H[6] * u + H[7] * v + 1;
    return [(H[0] * u + H[1] * v + H[2]) / z, (H[3] * u + H[4] * v + H[5]) / z];
  };
}
