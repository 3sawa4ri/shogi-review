// 人間の指し手の推定（nyoki-mtl/shogi-human-policy v0.1.1）の計算。
// 元の実装（Python / PyTorch、MIT License、Copyright (c) 2026 nyoki-mtl）の
// network.py と position.py を JavaScript に書き直したもの。重い行列計算だけ kernel.wasm（tools/human-kernel.c）で行う。
import { Position, fileOf, rankOf, toUSI } from '../shogi.js';

const T = 95, D = 256, HEADS = 8, HD = 32, FF = 384, LAYERS = 10; // 81マス＋持ち駒14種、モデルの大きさ
const FRAME = 48, FRAMES = 8, RAW = FRAME * FRAMES + 3, CUR = 81 * 29 + 14 * 20;
const PIECE = [0, 1, 2, 3, 4, 7, 5, 6, 8, 9, 10, 11, 12, 13, 14]; // shogi.js の駒 → モデルの駒（金・角・飛の順が違う）
const HAND = [1, 2, 3, 4, 6, 7, 5]; // モデルの持ち駒の順（歩香桂銀角飛金）を shogi.js の駒で
const START = 'lnsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL b - 1';

// 手番側から見たモデルのマス番号（1一が0、1二が1…。後手番なら盤を180度回す）
const sqIn = (i, side) => { const q = (fileOf(i) - 1) * 9 + rankOf(i) - 1; return side ? 80 - q : q; };

// 手数が分からない局面のおおよその手数。初期配置から変わったマス・持ち駒・敵陣に入った駒・成駒の数で見積もる。
// 係数は、将棋DB2の実戦31局と、このモデル自身に指させた90局（どちらも150手目まで）に合わせたもの。
// 1980〜2020年代の実戦290局で確かめて、ずれは平均8.6手（290局に合わせ直しても変わらなかった）。110手目以降は平均20手ほど浅い
export function guessPly(pos) {
  const st = Position.fromSFEN(START).board;
  let moved = 0, camp = 0, pro = 0, hand = 0;
  for (let i = 0; i < 81; i++) {
    const v = pos.board[i], a = Math.abs(v);
    if (v !== st[i]) moved++;
    if (a > 8) pro++;
    if (v && a !== 8 && (v > 0 ? i < 27 : i >= 54)) camp++; // 玉は数えない
  }
  for (const h of pos.hands) for (let t = 1; t <= 7; t++) hand += h[t];
  const n = 0.7 * moved + 0.8 * Math.max(0, moved - 30) + 3.5 * camp + 2 * pro + 4.4 * hand;
  return Math.max(1, Math.min(150, Math.round(n)));
}

// 局面の並び（古い順。最後が今の局面）をモデルの入力にする。使うのは最後の8局面と、同じ局面が出た回数
export function encode(positions, ply) {
  const side = positions[positions.length - 1].turn;
  const seen = new Map();
  const reps = positions.map(p => { const k = p.toSFEN(), n = seen.get(k) || 0; seen.set(k, n + 1); return Math.min(n, 3) / 3; });
  const raw = new Float32Array(T * RAW), cur = new Float32Array(CUR);
  for (let f = 0; f < FRAMES; f++) {
    const p = positions[positions.length - 1 - f], rep = p ? reps[positions.length - 1 - f] : 0;
    for (let t = 0; t < T; t++) raw[t * RAW + f * FRAME + 47] = rep;
    if (p) for (let i = 0; i < 81; i++) {
      const v = p.board[i];
      if (!v) continue;
      const q = sqIn(i, side), k = PIECE[Math.abs(v)] - 1 + ((v > 0) === (side === 0) ? 0 : 14);
      raw[q * RAW + f * FRAME + k] = 1;
      if (!f) cur[q * 29 + k] = 1;
    }
    for (let h = 0; h < 14; h++) {
      const n = p ? p.hands[h < 7 ? side : 1 - side][HAND[h % 7]] : 0;
      raw[(81 + h) * RAW + f * FRAME + 28 + n] = 1;
      if (!f) cur[81 * 29 + h * 20 + n] = 1;
    }
    if (!f) {
      for (let q = 0; q < 81; q++) cur[q * 29 + 28] = rep;
      for (let h = 0; h < 14; h++) cur[81 * 29 + h * 20 + 19] = rep;
    }
  }
  const clamp = x => Math.max(0, Math.min(1, x));
  for (let t = 0; t < T; t++) {
    raw[t * RAW + 384] = clamp(ply / 320);
    raw[t * RAW + 385] = clamp((320 - ply + 1) / 320);
    raw[t * RAW + 386] = 1;
  }
  return { raw, cur };
}

// 重みのファイル（safetensors）を読み、計算の準備をする
export class HumanNet {
  static async create(buf, kernel) {
    const net = new HumanNet();
    const head = Number(new DataView(buf).getBigUint64(0, true));
    const info = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, head)));
    delete info.__metadata__;
    net.mem = new WebAssembly.Memory({ initial: Math.ceil((buf.byteLength + 8 * 1024 * 1024) / 65536) });
    net.top = 128 * 1024; // 下のほうは kernel.wasm の作業場所
    net.gemm = (await WebAssembly.instantiate(kernel, { env: { memory: net.mem } })).instance.exports.gemm;
    net.w = {};
    for (const [name, t] of Object.entries(info)) {
      if (t.dtype !== 'F32') throw new Error('このモデルの形式には対応していません');
      const a = net.alloc(t.shape.reduce((x, y) => x * y, 1));
      new Uint8Array(net.mem.buffer, a.byteOffset, a.byteLength).set(new Uint8Array(buf, 8 + head + t.data_offsets[0], a.byteLength));
      net.w[name] = a;
    }
    // smolgen_w は 64×9025。内積の形で使えるように縦横を入れ替える
    const s = net.w.smolgen_w, src = s.slice();
    for (let i = 0; i < 64; i++) for (let j = 0; j < T * T; j++) s[j * 64 + i] = src[i * T * T + j];
    net.t = {};
    for (const [k, n] of Object.entries({ raw: T * (RAW + 16), cur: CUR, pe: T * 16, x: T * D, q: T * D, k: T * D, v: T * D, qh: T * HD, kh: T * HD, vh: HD * T, att: HEADS * T * T, bias: HEADS * T * T, o: T * HD, mix: T * D, y: T * D, ff: T * FF, comp: T * 32, d1: 128, d2: 512, ctx: 32, ctx2: 32, mod: 4 * D, in: 4, pol: T * D })) net.t[k] = net.alloc(n);
    return net;
  }

  alloc(n) {
    const a = new Float32Array(this.mem.buffer, this.top, n);
    this.top += (n * 4 + 15) & ~15;
    return a;
  }

  // y = x・W + b（x は n 行）
  lin(x, n, name, y) {
    const w = this.w[name + '.weight'], b = this.w[name + '.bias'], d = x.length / n, m = w.length / d;
    this.gemm(x.byteOffset, n, d, w.byteOffset, m, b ? b.byteOffset : 0, y.byteOffset);
  }

  // 行ごとの正規化（mod があればレーティングによる調整 1+scale, shift を加える）
  norm(x, width, name, mod = null, at = 0) {
    const w = this.w[name + '.weight'], b = this.w[name + '.bias'];
    for (let r = 0; r < x.length; r += width) {
      let m = 0, v = 0;
      for (let i = 0; i < width; i++) m += x[r + i];
      m /= width;
      for (let i = 0; i < width; i++) { const z = x[r + i] - m; v += z * z; }
      const s = 1 / Math.sqrt(v / width + 1e-3);
      for (let i = 0; i < width; i++) {
        const y = (x[r + i] - m) * s * w[i] + b[i];
        x[r + i] = mod ? y * (1 + mod[at + i]) + mod[at + width + i] : y;
      }
    }
  }

  // x に fc2(relu(fc1(x))^2) を足す
  ffn(x, fc1, fc2) {
    const { ff, y } = this.t, alpha = (2 * LAYERS) ** -0.25;
    this.lin(x, T, fc1, ff);
    for (let i = 0; i < ff.length; i++) { const v = ff[i]; ff[i] = v > 0 ? v * v : 0; }
    this.lin(ff, T, fc2, y);
    for (let i = 0; i < x.length; i++) x[i] += alpha * y[i];
  }

  // 局面を読み込む（レーティングによらない前半の計算。結果を返す）
  embed({ raw, cur }) {
    const t = this.t;
    t.cur.set(cur);
    this.lin(t.cur, 1, 'ip_emb_preproc', t.pe);
    for (let i = 0; i < T; i++) {
      t.raw.set(raw.subarray(i * RAW, (i + 1) * RAW), i * (RAW + 16));
      t.raw.set(t.pe.subarray(i * 16, (i + 1) * 16), i * (RAW + 16) + RAW);
    }
    this.lin(t.raw, T, 'ip_emb', t.x);
    mish(t.x);
    this.norm(t.x, D, 'ip_emb_ln');
    const mg = this.w.ip_mult_gate, ag = this.w.ip_add_gate;
    for (let i = 0; i < t.x.length; i++) t.x[i] = t.x[i] * mg[i] + ag[i];
    this.ffn(t.x, 'ip_emb_ffn.fc1', 'ip_emb_ffn.fc2');
    this.norm(t.x, D, 'ip_emb_ffn.norm');
    return t.x.slice();
  }

  // embed の結果と、手番側・相手のレーティングから、移動元 q と移動先 k を求める（持ち時間は不明として扱う）
  run(emb, self, opp) {
    const t = this.t, alpha = (2 * LAYERS) ** -0.25, { x } = t;
    x.set(emb);
    t.in.set([(self - 1500) / 1500, (opp - 1500) / 1500, 0, 0]);
    this.lin(t.in.subarray(0, 2), 1, 'rating.context', t.ctx);
    t.in.set([0, 0, 1, 0]); // 時計2人分、レーティングが分かっている印、時計が分かっている印
    this.lin(t.in, 1, 'rating.clock_context', t.ctx2);
    for (let i = 0; i < 32; i++) t.ctx[i] = silu(t.ctx[i] + t.ctx2[i]);
    for (let l = 0; l < LAYERS; l++) {
      const p = `encoder.${l}.`, s = p + 'smolgen.';
      this.lin(t.ctx, 1, `rating.encoder.${l}`, t.mod);
      for (const n of ['q', 'k', 'v']) this.lin(x, T, p + n, t[n]);
      this.lin(x, T, s + 'compress', t.comp);
      this.lin(t.comp, 1, s + 'dense1', t.d1);
      for (let i = 0; i < 128; i++) t.d1[i] = silu(t.d1[i]);
      this.norm(t.d1, 128, s + 'ln1');
      this.lin(t.d1, 1, s + 'dense2', t.d2);
      for (let i = 0; i < 512; i++) t.d2[i] = silu(t.d2[i]);
      this.norm(t.d2, 512, s + 'ln2');
      this.gemm(t.d2.byteOffset, HEADS, 64, this.w.smolgen_w.byteOffset, T * T, 0, t.bias.byteOffset);
      for (let h = 0; h < HEADS; h++) {
        for (let i = 0; i < T; i++) for (let j = 0; j < HD; j++) {
          t.qh[i * HD + j] = t.q[i * D + h * HD + j];
          t.kh[i * HD + j] = t.k[i * D + h * HD + j];
          t.vh[j * T + i] = t.v[i * D + h * HD + j];
        }
        const att = t.att.subarray(h * T * T, (h + 1) * T * T);
        this.gemm(t.qh.byteOffset, T, HD, t.kh.byteOffset, T, 0, att.byteOffset);
        for (let i = 0; i < T; i++) softmax(att, t.bias, i * T, h * T * T + i * T, T, Math.sqrt(HD));
        this.gemm(att.byteOffset, T, T, t.vh.byteOffset, HD, 0, t.o.byteOffset);
        for (let i = 0; i < T; i++) for (let j = 0; j < HD; j++) t.mix[i * D + h * HD + j] = t.o[i * HD + j];
      }
      this.lin(t.mix, T, p + 'out', t.y);
      for (let i = 0; i < x.length; i++) x[i] += alpha * t.y[i];
      this.norm(x, D, p + 'norm1', t.mod, 0);
      this.ffn(x, p + 'ffn_fc1', p + 'ffn_fc2');
      this.norm(x, D, p + 'norm2', t.mod, 2 * D);
    }
    this.lin(x, T, 'ip_pol', t.pol);
    mish(t.pol);
    this.lin(t.pol, T, 'heads.vanilla.q', t.q);
    this.lin(t.pol, T, 'heads.vanilla.k', t.k);
    return t;
  }

  // 今の局面（positions の最後）の全合法手の選択率を、レーティングごとに返す: {moves: [USI], probs: [[レーティング順の確率]…]}
  predict(positions, ply, ratings) {
    const pos = positions[positions.length - 1], legal = pos.legalMoves();
    const moves = legal.map(toUSI);
    if (!legal.length) return { moves, probs: ratings.map(() => []) };
    const emb = this.embed(encode(positions, ply));
    const pf = this.w['heads.vanilla.promo_from'], pt = this.w['heads.vanilla.promo_to'], pb = this.w['heads.vanilla.promo_bias'][0];
    const probs = ratings.map(r => {
      const { q, k } = this.run(emb, r, r);
      const z = legal.map(m => {
        const a = (m.from < 0 ? 81 + HAND.indexOf(m.piece) : sqIn(m.from, pos.turn)) * D, b = sqIn(m.to, pos.turn) * D;
        let s = 0, c = pb;
        for (let i = 0; i < D; i++) { s += q[a + i] * k[b + i]; c += q[a + i] * pf[i] + k[b + i] * pt[i]; }
        return s / Math.sqrt(D) + (m.promote ? c : 0);
      });
      const mx = Math.max(...z), e = z.map(v => Math.exp(v - mx)), sum = e.reduce((u, v) => u + v, 0);
      return e.map(v => v / sum);
    });
    if (!probs.every(p => p.every(Number.isFinite))) throw new Error('推定選択率を計算できませんでした');
    return { moves, probs };
  }
}

const silu = v => v / (1 + Math.exp(-v));
function mish(a) { for (let i = 0; i < a.length; i++) { const v = a[i]; a[i] = v * Math.tanh(v > 20 ? v : Math.log1p(Math.exp(v))); } }
function softmax(a, bias, at, bt, n, div) {
  let mx = -Infinity, s = 0;
  for (let i = 0; i < n; i++) { const v = a[at + i] = a[at + i] / div + bias[bt + i]; if (v > mx) mx = v; }
  for (let i = 0; i < n; i++) s += a[at + i] = Math.exp(a[at + i] - mx);
  for (let i = 0; i < n; i++) a[at + i] /= s;
}
