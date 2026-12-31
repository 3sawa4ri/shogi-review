// やねうら王（WebAssembly 版）＋つようら王11micro との通信。
// エンジン本体: engine/yaneuraou.tsuyou.js / .wasm / .worker.js
// 評価関数:     engine/eval/nn.bin と progress.bin
//
// WebAssembly のスレッドには SharedArrayBuffer が必要で、そのためにページが
// 「クロスオリジン分離」されている必要がある（sw.js がヘッダーを付けている）。
//
// analyze() の結果: [{move, cp, mate, depth, seldepth, nodes, pv:[USI...]}]（評価値の高い順）
// 配列の stats に、探索全体の {depth, seldepth, nodes, nps, timeMs}（最後に届いた値）を付ける
// relaxed SIMD（速い命令）に対応した端末では engine/yaneuraou.tsuyou.relaxed.wasm を、
// そうでなければ従来の engine/yaneuraou.tsuyou.wasm を使う（JS 側の2ファイルは共通）。
// 評価値は手番側から見た値。mate は詰みまでの手数（負なら手番側が詰まされる）。

export const MATE_BASE = 32000;
export const score = l => (l.mate != null ? (l.mate > 0 ? MATE_BASE - l.mate : -(MATE_BASE + l.mate)) : (l.cp || 0));

const BASE = new URL('../engine/', import.meta.url).href;

class Engine {
  constructor() {
    this.mod = null;
    this.loading = null;
    this.queue = Promise.resolve();
    this.listener = null;
    this.stale = false; // 時間切れの探索がまだ終わっていない（遅れて来る bestmove を捨てる）
    this.name = '';
    this.options = { Threads: 1, USI_Hash: 64 };
    this.status = 'idle'; // idle | loading | ready | error
    this.error = '';
    this.useRelaxed = true; // relaxed SIMD 版を使う（設定で切れる。読み込みの前に決める）
    this.relaxed = false;   // 実際に relaxed SIMD 版を読み込んだか
    this.lastStats = null;  // 最後の解析の {depth, seldepth, nodes, nps, timeMs}
  }

  // 読み込んだエンジンの種類（画面に出す）
  get kind() { return this.mod ? (this.relaxed ? 'relaxed SIMD' : '通常の SIMD') : ''; }

  supported() {
    return typeof SharedArrayBuffer !== 'undefined' && self.crossOriginIsolated !== false;
  }

  // 設定を変える。読み込み済みなら、解析の合間に（順番待ちに並べて）エンジンへ伝える
  setOptions(o) {
    Object.assign(this.options, o);
    if (!this.mod) return;
    const job = this.queue.then(async () => { await this._applyOptions(); await this._command(['isready'], l => l === 'readyok', 60000); });
    this.queue = job.catch(() => {});
  }

  async init(onProgress = () => {}) {
    if (this.mod) return this;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      this.status = 'loading';
      try {
        if (!this.supported()) throw new Error('この画面ではエンジンを動かせません（ページを再読み込みしてください）');
        onProgress('エンジンを読み込んでいます');
        useWallClock();
        await loadScript(BASE + 'yaneuraou.tsuyou.js');
        const factory = self.YaneuraOu_Tsuyou;
        if (!factory) throw new Error('エンジンの読み込みに失敗しました');
        const wasmBinary = await this._loadWasm();
        const mod = await factory({
          wasmBinary,
          // 探索スレッドは、時計をそろえる js/engine-worker.js を通して読み込む
          locateFile: f => (f.endsWith('.worker.js') ? new URL('./engine-worker.js', import.meta.url).href : BASE + f),
          mainScriptUrlOrBlob: BASE + 'yaneuraou.tsuyou.js',
        });
        onProgress('評価関数を読み込んでいます');
        const [nn, pr] = await Promise.all([
          fetch(BASE + 'eval/nn.bin').then(r => { if (!r.ok) throw new Error('評価関数 nn.bin がありません'); return r.arrayBuffer(); }),
          fetch(BASE + 'eval/progress.bin').then(r => { if (!r.ok) throw new Error('progress.bin がありません'); return r.arrayBuffer(); }),
        ]);
        try { mod.FS.mkdir('/eval'); } catch (e) { /* すでにある */ }
        mod.FS.writeFile('/eval/nn.bin', new Uint8Array(nn));
        mod.FS.writeFile('/eval/progress.bin', new Uint8Array(pr));
        mod.addMessageListener(line => this._onLine(line));
        this.mod = mod;
        await this._command(['usi'], l => l === 'usiok', 20000, l => { if (l.startsWith('id name ')) this.name = l.slice(8); });
        mod.postMessage('setoption name EvalDir value /eval');
        mod.postMessage('setoption name BookFile value no_book');
        mod.postMessage('setoption name NetworkDelay value 0');
        mod.postMessage('setoption name NetworkDelay2 value 0');
        await this._applyOptions();
        await this._command(['isready'], l => l === 'readyok', 60000);
        this.status = 'ready';
        onProgress('準備ができました');
        return this;
      } catch (e) {
        this.status = 'error';
        this.error = e.message || String(e);
        this.loading = null;
        throw e;
      }
    })();
    return this.loading;
  }

  // エンジン本体（.wasm）を取ってくる。relaxed SIMD 版がこの端末で使えるかは WebAssembly.validate で確かめる
  async _loadWasm() {
    const get = async f => { const r = await fetch(BASE + f); if (!r.ok) throw new Error('エンジンのファイルを読み込めませんでした'); return r.arrayBuffer(); };
    this.relaxed = false;
    if (this.useRelaxed) {
      try {
        const b = await get('yaneuraou.tsuyou.relaxed.wasm');
        if (WebAssembly.validate(b)) { this.relaxed = true; return b; }
      } catch (e) { /* 従来版にする */ }
    }
    return get('yaneuraou.tsuyou.wasm');
  }

  // スレッドの入れ物（Web Worker）を先に用意しておく。
  // エンジンの本体は画面と同じスレッドで動くため、足りないままスレッド数を増やすと、
  // 新しい Worker の読み込みを待ちながら画面ごと止まってしまう（マルチスレッドで動かない原因）。
  // 名前は engine/yaneuraou.tsuyou.js（Emscripten）の中のもの: R=空きの Worker、Ga=1つ作る、Ua=読み込みを待つ
  async _growPool(n) {
    const P = this.mod && this.mod.PThread;
    if (!P || !Array.isArray(P.R) || typeof P.Ga !== 'function' || typeof P.Ua !== 'function') return;
    const jobs = [];
    while (P.R.length < n) { P.Ga(); jobs.push(P.Ua(P.R[P.R.length - 1])); }
    await Promise.all(jobs);
  }

  async _applyOptions() {
    // 探索スレッドの数＋予備2つ分の空きを用意してから伝える
    await this._growPool((+this.options.Threads || 1) + 2);
    for (const [k, v] of Object.entries(this.options)) this.mod.postMessage(`setoption name ${k} value ${v}`);
  }

  _onLine(line) { if (this.listener) this.listener(line); }

  _command(cmds, done, timeoutMs, onLine) {
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { this.listener = null; rej(new Error('エンジンの応答がありません')); }, timeoutMs);
      this.listener = l => {
        if (onLine) onLine(l);
        if (done(l)) { clearTimeout(timer); this.listener = null; res(l); }
      };
      for (const c of cmds) this.mod.postMessage(c);
    });
  }

  // 解析は1つずつ順番に行う
  analyze(sfen, { multipv = 3, movetimeMs = 3000 } = {}) {
    const job = this.queue.then(() => this._analyze(sfen, multipv, movetimeMs));
    this.queue = job.catch(() => {});
    return job;
  }

  async _analyze(sfen, multipv, movetimeMs) {
    await this.init();
    // 前の解析が時間切れなら、止めて遅れて来る bestmove を受け流してから始める（次の解析の結果と混ざらないように）
    if (this.stale) {
      this.stale = false;
      await this._command(['stop'], l => l.startsWith('bestmove'), 5000).catch(() => {});
    }
    const byDepth = new Map(), latest = new Map();
    const stats = { depth: 0, seldepth: 0, nodes: 0, nps: 0, timeMs: 0 };
    this.mod.postMessage(`setoption name MultiPV value ${multipv}`);
    this.mod.postMessage('usinewgame');
    this.mod.postMessage(`position sfen ${sfen}`);
    const onInfo = l => {
      if (l.startsWith('info')) readStats(l, stats);
      if (!l.startsWith('info') || !l.includes(' pv ') || !l.includes(' score ')) return;
      const d = parseInfo(l);
      if (!d) return;
      if (!byDepth.has(d.depth)) byDepth.set(d.depth, new Map());
      byDepth.get(d.depth).set(d.multipv, d);
      latest.set(d.multipv, d);
    };
    await this._command([`go movetime ${movetimeMs}`], l => l.startsWith('bestmove'), movetimeMs + 30000, onInfo)
      .catch(e => { this.stale = true; throw e; });
    // 候補手がそろっている最も深い反復の結果を使う
    // 同じ深さで候補手がそろっていて、手の重複がない反復のうち最も深いものを使う
    const want = latest.size;
    const uniq = m => new Set([...m.values()].map(d => d.move)).size;
    let chosen = null;
    for (const dep of [...byDepth.keys()].sort((a, b) => b - a)) {
      const m = byDepth.get(dep);
      if (m.size >= want && uniq(m) >= want) { chosen = m; break; }
    }
    // そろった反復がなければ、手ごとに最も深い結果を集める
    const pool = chosen ? [...chosen.values()] : [...byDepth.values()].flatMap(m => [...m.values()]);
    const best = new Map();
    for (const d of pool) {
      const cur = best.get(d.move);
      if (!cur || d.depth > cur.depth) best.set(d.move, d);
    }
    const out = [...best.values()].sort((a, b) => score(b) - score(a)).slice(0, Math.max(want, 1));
    if (!stats.nps && stats.nodes && stats.timeMs) stats.nps = Math.round(stats.nodes * 1000 / stats.timeMs);
    out.stats = stats;
    this.lastStats = { ...stats };
    return out;
  }
}

// info 行から探索の量（深さ・ノード数など）を拾って stats を更新する
function readStats(line, stats) {
  const t = line.split(/\s+/);
  for (let i = 0; i < t.length; i++) {
    const w = t[i];
    if (w === 'pv' || w === 'string') break;
    if (w === 'depth') stats.depth = Math.max(stats.depth, +t[++i] || 0);
    else if (w === 'seldepth') stats.seldepth = Math.max(stats.seldepth, +t[++i] || 0);
    else if (w === 'nodes') stats.nodes = Math.max(stats.nodes, +t[++i] || 0);
    else if (w === 'nps') stats.nps = +t[++i] || 0;
    else if (w === 'time') stats.timeMs = Math.max(stats.timeMs, +t[++i] || 0);
  }
}

function parseInfo(line) {
  const t = line.split(/\s+/);
  const d = { multipv: 1, cp: null, mate: null, depth: 0, seldepth: 0, nodes: 0, pv: [], bound: false };
  for (let i = 0; i < t.length; i++) {
    const w = t[i];
    if (w === 'multipv') d.multipv = +t[++i];
    else if (w === 'depth') d.depth = +t[++i];
    else if (w === 'seldepth') d.seldepth = +t[++i];
    else if (w === 'nodes') d.nodes = +t[++i];
    else if (w === 'lowerbound' || w === 'upperbound') d.bound = true;
    else if (w === 'score') {
      const kind = t[++i], val = t[++i];
      if (kind === 'cp') d.cp = +val;
      else {
        let v = val.replace('+', '');
        if (v === '' || v === '-') v = val.startsWith('-') ? '-1' : '1';
        d.mate = +v;
      }
    } else if (w === 'pv') { d.pv = t.slice(i + 1); break; }
  }
  if (!d.pv.length || d.bound) return null; // 探索窓の外の値は使わない
  d.move = d.pv[0];
  return d;
}

// NPS（1秒あたりに読んだ局面の数）を画面向けの文字にする
export function npsText(stats, withKind = true) {
  if (!stats || !stats.nps) return '';
  return `NPS ${stats.nps.toLocaleString('ja-JP')}${withKind && engine.kind ? `（${engine.kind}）` : ''}`;
}

// エンジンが画面側で測る時刻を Date.now() にそろえる（理由は js/engine-worker.js の頭に書いた）
function useWallClock() {
  Object.defineProperty(performance, 'timeOrigin', { configurable: true, get: () => Date.now() - performance.now() });
}

function loadScript(src) {
  return new Promise((res, rej) => {
    if ([...document.scripts].some(s => s.src === src)) return res();
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('エンジンのファイルを読み込めませんでした'));
    document.head.appendChild(s);
  });
}

export const engine = new Engine();
