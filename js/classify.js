// 局面を「詰将棋／必至／逃れ／次の一手／課題局面／勝ちのビジョン／逆転のビジョン／分類なし」に分ける。
//
// 判定の順番（上から順に当てはまったものに決める）:
//   1. 詰将棋   手番側が王手の連続で詰ませられる（tsume.js で変化まで確かめる）
//   2. 必至     手番側に詰みはあるが王手以外の手が入る（エンジンの詰み手順）。
//               または、最善手を指したあと相手がどう応じても詰む（エンジンで確認）
//   3. 逃れ     手番をパスすると自玉が詰む（または王手されている）うえ、
//               負けにならない手が最善手ひとつだけ
//   4. 次の一手 最善手と次善手の評価値の差が nextGap 以上
//   5. 課題局面 上位3手の評価値の差が closeGap 以内
//   6. 勝ちのビジョン／逆転のビジョン  上位3手の差が visionGap 以内で、手番側が優勢／劣勢（vision.js）
//   7. 分類なし
// しきい値は設定画面で変えられる（DEFAULTS が初期値）。
import { Position } from './shogi.js';
import { engine, score } from './engine.js';
import { allChecks } from './tsume.js';
import { visionCheck, visionAnswer, VISION } from './vision.js';

export const CATEGORIES = ['詰将棋', '必至', '逃れ', '次の一手', '課題局面', '勝ちのビジョン', '逆転のビジョン', '分類なし'];

export const DEFAULTS = {
  movetimeMs: 3000,      // 1局面あたりの思考時間
  multipv: 3,            // 候補手の数（3以上）
  threatMs: 1000,        // 「パスしたら詰むか」を調べる思考時間
  hisshiProbeCp: 2000,   // 最善手の評価値がこれ以上なら、必至かどうかを追加で調べる
  hisshiMs: 1500,        // その確認の思考時間
  escapeLoseCp: -1500,   // 逃れ: これ以下の評価値の手は「負けになる手」とみなす
  nextGap: 400,          // 次の一手: 最善手と次善手の差
  nextMinEval: -300,     // 次の一手: 最善手の評価値がこれ以上（不利すぎる局面は除く）
  closeGap: 80,          // 課題局面: 1位と3位の差がこれ以内
  closeMaxAbs: 1500,     // 課題局面: 形勢がこれ以上傾いていたら除く
  visionGap: 200,        // ビジョン: 1位と3位の差がこれ以内
  visionEdge: 200,       // ビジョン: 最善手の評価値がこれ以上なら勝ち、−これ以下なら逆転
  visionMaxAbs: 3000,    // ビジョン: 形勢がこれ以上傾いていたら除く
  tsumeMaxPly: 15,       // 詰将棋の探索の最大手数
  tsumeTimeSec: 20,      // 詰将棋の探索の制限時間
  tsumeDeepSec: 60,      // 「詰みだけ読み直す」の制限時間
};

let worker = null, seq = 0;
const pending = new Map();
export function solveInWorker(sfen, maxPly, timeLimitSec, extra = {}) {
  if (!worker) {
    worker = new Worker(new URL('./tsume-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = e => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      e.data.error ? p.rej(new Error(e.data.error)) : p.res(e.data.result);
    };
  }
  const id = ++seq;
  return new Promise((res, rej) => {
    pending.set(id, { res, rej });
    worker.postMessage({ id, sfen, maxPly, timeLimitSec, ...extra });
  });
}

export async function classify(sfen, cfg = {}, onStep = () => {}) {
  const c = { ...DEFAULTS, ...cfg };
  let pos;
  try { pos = Position.fromSFEN(sfen); } catch (e) { return { category: 'エラー', reason: e.message }; }
  sfen = pos.toSFEN();
  const errs = pos.validate();
  if (errs.length) return { category: 'エラー', reason: errs.join('／') };

  const nLegal = pos.legalMoves().length;
  onStep('候補手を読んでいます');
  const lines = await engine.analyze(sfen, { multipv: Math.max(3, c.multipv), movetimeMs: c.movetimeMs });
  if (!lines.length) return { category: 'エラー', reason: 'エンジンが候補手を返しませんでした' };
  const sc = lines.map(score);
  const top = lines[0];
  const view = lines.map(l => lineView(pos, l));
  const base = { lines: view, legal: nLegal, engine: engine.name, nps: (lines.stats && lines.stats.nps) || 0, simd: engine.kind, analyzedAt: Date.now() };

  // 1・2: 手番側に詰みがある
  if (top.mate > 0) {
    onStep('詰み手順と変化を調べています');
    // エンジンの詰み手順が王手の連続なら、設定の最大手数より長くてもその手数までは探す
    const checksOnly = allChecks(sfen, top.pv);
    let limit = Math.min(c.tsumeMaxPly, Math.max(top.mate + 6, 9));
    if (checksOnly) limit = Math.min(31, Math.max(limit, top.mate));
    const t = await solveInWorker(sfen, limit, c.tsumeTimeSec);
    if (t && !t.timeout && !t.error) {
      return { ...base, category: '詰将棋', reason: `王手の連続で${t.len}手で詰みます`, answer: { type: 'tree', ...t } };
    }
    const mates = lines.filter(l => l.mate > 0);
    if (t && t.timeout && checksOnly && top.pv.length === top.mate) {
      return { ...base, category: '詰将棋', reason: `王手の連続で${top.mate}手で詰みます（変化は解くときに調べます）`, answer: spineAnswer(pos, top.pv) };
    }
    return { ...base, category: '必至', reason: `王手以外の手を含めて${top.mate}手で詰みます`, answer: lineAnswer(pos, mates, top) };
  }

  // 1': エンジンが詰みを見つけていないときも、王手だけの詰みを別に探す
  //     （エンジンは鋭い捨て駒の詰みを見逃して評価値が伸びないことがあるので、評価値では絞らない）
  {
    onStep('詰みがないか調べています');
    const t = await solveInWorker(sfen, Math.min(c.tsumeMaxPly, 13), c.tsumeTimeSec);
    if (t && !t.timeout && !t.error) {
      return { ...base, category: '詰将棋', reason: `王手の連続で${t.len}手で詰みます`, answer: { type: 'tree', ...t } };
    }
  }

  // 2': 最善手の評価値が大きいとき、指したあと相手が詰みを逃れられないか
  if (sc[0] >= c.hisshiProbeCp) {
    onStep('必至かどうかを調べています');
    const hits = [];
    for (const l of lines) {
      if (score(l) < c.hisshiProbeCp) continue;
      const m = pos.findMove(l.move);
      if (!m) continue;
      const after = pos.play(m);
      if (after.isCheck()) continue;
      const r = await engine.analyze(after.toSFEN(), { multipv: 1, movetimeMs: c.hisshiMs });
      if (r.length && r[0].mate != null && r[0].mate < 0) hits.push(l);
    }
    if (hits.length) return { ...base, category: '必至', reason: '最善手のあと、相手がどう応じても詰む形になります', answer: lineAnswer(pos, hits, hits[0]) };
  }

  // 3: 逃れ
  let threat = null;
  if (pos.isCheck()) threat = { inCheck: true, pv: [] };
  else {
    onStep('相手の狙いを調べています');
    const flipped = pos.flipTurn();
    if (!flipped.isCheck(1 - flipped.turn)) {
      const r = await engine.analyze(flipped.toSFEN(), { multipv: 1, movetimeMs: c.threatMs });
      if (r.length && r[0].mate > 0) threat = { inCheck: false, mate: r[0].mate, pv: flipped.pvJa(r[0].pv, 15) };
    }
  }
  if (threat) {
    base.threat = threat;
    const ok = lines.filter(l => score(l) > c.escapeLoseCp);
    if (ok.length === 1 && nLegal > 1) {
      const why = threat.inCheck ? '王手されています' : `このままだと${threat.mate}手で詰まされます`;
      return { ...base, category: '逃れ', reason: `${why}。負けにならない手は1つだけです`, answer: lineAnswer(pos, ok, ok[0]) };
    }
  }

  // 4: 次の一手
  if (sc.length >= 2 && sc[0] - sc[1] >= c.nextGap && sc[0] >= c.nextMinEval) {
    return { ...base, category: '次の一手', reason: `最善手と次善手の差が${sc[0] - sc[1]}点あります`, answer: lineAnswer(pos, [top], top) };
  }

  // 5: 課題局面
  if (sc.length >= 3 && sc[0] - sc[2] <= c.closeGap && Math.abs(sc[0]) <= c.closeMaxAbs) {
    return { ...base, category: '課題局面', reason: `上位3手の差が${sc[0] - sc[2]}点以内で拮抗しています`, answer: { type: 'candidates', lines: view } };
  }

  // 6: 勝ちのビジョン／逆転のビジョン
  const vi = visionCheck(sc, c);
  if (vi) return { ...base, category: VISION[vi.kind].category, reason: vi.reason, answer: visionAnswer(vi.kind, view) };

  return { ...base, category: '分類なし', reason: 'どの条件にも当てはまりませんでした', answer: lineAnswer(pos, [top], top) };
}

// 詰みだけを読む（詰むとわかっている局面を、エンジンを使わず詰将棋ソルバーだけで読み直す）。
// 見つかれば詰将棋の分類結果、見つからなければ {found: false}
export async function findMate(sfen, cfg = {}) {
  const c = { ...DEFAULTS, ...cfg };
  const t = await solveInWorker(sfen, 31, c.tsumeDeepSec, { mode: 'deep' });
  if (t && !t.timeout && !t.error) {
    return { found: true, category: '詰将棋', reason: `王手の連続で${t.len}手で詰みます`, answer: { type: 'tree', ...t } };
  }
  return { found: false, timeout: !!(t && t.timeout), sec: c.tsumeDeepSec };
}

function lineView(pos, l) {
  return {
    move: l.move, ja: pos.pvJa([l.move])[0] || l.move, cp: l.cp, mate: l.mate, score: score(l),
    depth: l.depth, pv: l.pv.slice(0, 24), pvJa: pos.pvJa(l.pv, 24),
  };
}

// 変化の木を時間内に作れなかった詰将棋の答え: エンジンの詰み手順だけを本手順にした木。
// 解く画面では、この手順から外れた王手を指すと、その場で詰むかどうかを調べて玉方が応じる
function spineAnswer(pos, pv) {
  const steps = [];
  let p = pos, prevTo = -1;
  for (const u of pv) {
    const m = p.findMove(u);
    steps.push({ m: u, j: p.moveJa(m, prevTo) });
    prevTo = m.to; p = p.play(m);
  }
  let next = [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const { m, j } = steps[i];
    next = i % 2 === 0 ? [{ m, j, d: next }] : [{ m, j, n: steps.length - i, a: next }];
  }
  return { type: 'tree', len: pv.length, answerJa: steps.map(x => x.j).join(' ') + ` まで${pv.length}手詰`, solution: [...pv], variations: [], tree: next };
}

function lineAnswer(pos, accepted, main) {
  return { type: 'line', accepted: accepted.map(l => l.move), pv: main.pv.slice(0, 24), pvJa: pos.pvJa(main.pv, 24) };
}

export function evalLabel(l) {
  if (l.mate != null) return l.mate > 0 ? `${l.mate}手で詰み` : `${-l.mate}手で詰まされる`;
  const v = l.cp || 0;
  return (v > 0 ? '+' : '') + v;
}
