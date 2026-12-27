// 取り込み → 読み取り → 確認 → 解析（分類）までの流れ
//
// 局面の status:
//   reading   画像を読み取り中
//   review    読み取り結果の確認待ち（自信のないマスがある、駒数が合わないなど）
//   queued    解析待ち
//   analyzing 解析中
//   ready     分類済み（復習できる）
//   error     読み取りか解析に失敗
import { inApp, takeNativeShared } from './native.js';
import { store, addPosition, updatePosition, removePosition, newId, emit } from './store.js';
import { read, learn, seedTemplates, repairTemplates } from './recognize/reader.js';
import { classify, findMate, DEFAULTS } from './classify.js';
import { engine, score } from './engine.js';
import { positionsOf } from './kifu.js';
import { visionCheck, visionAnswer, VISION } from './vision.js';
import { Position } from './shogi.js';

export const SETTINGS_DEFAULT = {
  defaultProfile: 'auto',
  autoConfirm: true,       // 読み取りに問題がなければ確認なしで解析へ
  relaxedSimd: true,       // エンジンに relaxed SIMD 版を使う（使えない端末では自動で従来版）
  engine: { Threads: 1, USI_Hash: 64 },
  classify: { ...DEFAULTS },
};

export async function getSettings() {
  const s = await store.kvGet('settings', {});
  // 以前の既定（将棋クエスト）のままなら、自動判別に切り替える（1回だけ）
  if (!s.profileMigrated) { if (!s.defaultProfile || s.defaultProfile === 'quest') s.defaultProfile = 'auto'; s.profileMigrated = true; await store.kvSet('settings', s); }
  return {
    ...SETTINGS_DEFAULT, ...s,
    engine: { ...SETTINGS_DEFAULT.engine, ...(s.engine || {}) },
    classify: { ...SETTINGS_DEFAULT.classify, ...(s.classify || {}) },
  };
}
export async function saveSettings(s) { await store.kvSet('settings', s); engine.useRelaxed = s.relaxedSimd !== false; engine.setOptions(s.engine); }

export async function init() {
  await store.persist();
  for (const prof of ['quest', 'wars', 'photo', 'book']) await seedTemplates(prof);
  try { await repairTemplates(); } catch (e) { console.warn(e); } // 失敗したら次の起動でもう一度
  const s = await getSettings();
  engine.useRelaxed = s.relaxedSimd !== false;
  engine.setOptions(s.engine);
  await migrateVision(s.classify);
  // 前回、途中で閉じたものを戻す
  for (const p of await store.all('positions')) {
    if (p.status === 'reading') await updatePosition(p.id, { status: 'error', error: '読み取りの途中で終了しました。もう一度読み取ってください' });
    if (p.status === 'analyzing') await updatePosition(p.id, { status: 'queued' });
  }
  runQueue();
}

// すでに「分類なし」になっている局面のうち、保存済みの候補手の評価値からビジョン系に当てはまるものを移す（1回だけ・解析し直しは不要）
async function migrateVision(cfg) {
  if (await store.kvGet('visionMigrated', false)) return;
  for (const p of await store.all('positions')) {
    if (p.status !== 'ready' || p.category !== '分類なし' || p.manualCategory) continue;
    const lines = (p.analysis && p.analysis.lines) || [];
    const vi = visionCheck(lines.map(l => l.score), cfg);
    if (!vi) continue;
    await updatePosition(p.id, { category: VISION[vi.kind].category, reason: vi.reason, answer: visionAnswer(vi.kind, lines), analysis: { ...p.analysis, autoCategory: VISION[vi.kind].category } });
  }
  await store.kvSet('visionMigrated', true);
}

// 画像を取り込む
export async function addImages(files, profile) {
  const s = await getSettings();
  profile = profile || s.defaultProfile;
  const ids = [];
  for (const f of files) {
    if (!f.type.startsWith('image/')) continue;
    const imageId = newId('img');
    await store.put('images', { id: imageId, blob: f, name: f.name || '', addedAt: Date.now() });
    const p = await addPosition({ id: newId(), imageId, profile, status: 'reading', source: 'image' });
    ids.push(p.id);
  }
  readAll(ids);
  return ids;
}

let reading = Promise.resolve();
function readAll(ids) {
  reading = reading.then(async () => { for (const id of ids) await readOne(id); });
}

export async function readOne(id, opts = {}) {
  const p = await store.get('positions', id);
  if (!p) return;
  const s = await getSettings();
  try {
    await updatePosition(id, { status: 'reading' });
    const im = await store.get('images', p.imageId);
    const r = await read(im.blob, opts.profile || p.profile, { quad: opts.quad });
    const dup = await findDuplicate(r.sfen, id);
    if (dup) r.problems.push('同じ局面がすでに登録されています（不要なら削除してください）');
    // 手番が分からないとき（写真・図面など）は、人が選ぶまで確定しない
    const ok = r.found && r.turnKnown && !r.unsure.length && !r.problems.length && !Position.fromSFEN(r.sfen).validate().length;
    const fields = {
      sfen: r.sfen, quad: r.quad, profile: r.profile || opts.profile || p.profile, // 自動判別のときは判別した種類を残す
      readInfo: { unsure: r.unsure, problems: r.problems, found: r.found, handsAuto: r.handsAuto, turnKnown: r.turnKnown, turnHow: r.turnHow },
      status: ok && s.autoConfirm && !opts.keepReview ? 'queued' : 'review', error: '',
    };
    await updatePosition(id, fields);
    if (fields.status === 'queued') runQueue();
    return r;
  } catch (e) {
    console.error(e);
    await updatePosition(id, { status: 'error', error: e.message || String(e) });
  }
}

// 同じ局面（盤・持ち駒・手番）がすでにあるか
export async function findDuplicate(sfen, exceptId) {
  const key = Position.fromSFEN(sfen).toSFEN();
  for (const q of await store.all('positions')) {
    if (q.id === exceptId || !q.sfen || q.status === 'error') continue;
    try { if (Position.fromSFEN(q.sfen).toSFEN() === key) return q; } catch (e) { /* 壊れた局面は無視 */ }
  }
  return null;
}

// 人が確認・修正した局面で確定する（手本も学習する）
export async function confirm(id, sfen, quad) {
  const p = await store.get('positions', id);
  if (!p) return;
  let learned = 0;
  if (p.imageId && quad) {
    try {
      const im = await store.get('images', p.imageId);
      learned = await learn(im.blob, p.profile, quad, sfen, { handsFromImage: !!(p.readInfo && p.readInfo.handsAuto) });
    } catch (e) { console.error(e); }
  }
  await updatePosition(id, { sfen, quad, status: 'queued', error: '', learned });
  runQueue();
  return learned;
}

export async function addManual(sfen) {
  const p = await addPosition({ id: newId(), sfen: Position.fromSFEN(sfen).toSFEN(), status: 'queued', source: 'manual', profile: '' });
  runQueue();
  return p;
}

// 解析し直す。deep なら詰みだけを読む（エンジンは使わず、ほかの解析結果はそのまま）
export async function reanalyze(id, deep = false) {
  await updatePosition(id, { status: 'queued', deepTsume: deep });
  runQueue();
}

// 解析の順番待ち（1つずつ）
let running = false;
export const progress = { id: null, step: '' };
export async function runQueue() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const q = (await store.byIndex('positions', 'status', 'queued')).sort((a, b) => a.updatedAt - b.updatedAt);
      if (!q.length) break;
      const p = q[0];
      progress.id = p.id;
      await updatePosition(p.id, { status: 'analyzing' });
      const s = await getSettings();
      if (p.deepTsume) {
        progress.step = '詰みだけを読んでいます'; emit('progress', progress);
        try {
          const r = await findMate(p.sfen, s.classify);
          const base = (p.reason || '').replace(/（詰みだけ読み直し:[^）]*）$/, '');
          if (r.found) {
            const keep = p.manualCategory ? { category: p.category } : { category: r.category };
            await updatePosition(p.id, { ...keep, status: 'ready', deepTsume: false, reason: r.reason, answer: r.answer, error: '', ...(p.analysis ? { analysis: { ...p.analysis, autoCategory: r.category } } : {}) });
          } else {
            const why = r.timeout ? `${r.sec}秒では詰みを見つけられませんでした` : '王手の連続で詰む手順は見つかりませんでした';
            await updatePosition(p.id, { status: p.analysis ? 'ready' : 'error', deepTsume: false, reason: `${base}（詰みだけ読み直し: ${why}）`, error: p.analysis ? '' : why });
          }
        } catch (e) {
          console.error(e);
          await updatePosition(p.id, { status: p.analysis ? 'ready' : 'error', deepTsume: false, error: p.analysis ? '' : (e.message || String(e)) });
        }
        continue;
      }
      try {
        await engine.init(step => { progress.step = step; emit('progress', progress); });
        const r = await classify(p.sfen, s.classify, step => { progress.step = step; emit('progress', progress); });
        if (r.category === 'エラー') {
          await updatePosition(p.id, { status: 'error', error: r.reason });
        } else {
          // 棋譜から拾った局面で、問題にならなかったもの（分類なし）は残さない
          if (p.source === 'kifu' && !p.manualCategory && r.category === '分類なし') { await removePosition(p); kifuJob.dropped++; emit('kifu', kifuJob); continue; }
          const keep = p.manualCategory ? { category: p.category } : { category: r.category };
          await updatePosition(p.id, { ...keep, status: 'ready', reason: r.reason, analysis: { lines: r.lines, threat: r.threat || null, engine: r.engine, nps: r.nps || 0, simd: r.simd || '', analyzedAt: r.analyzedAt, autoCategory: r.category }, answer: r.answer || null, error: '' });
        }
      } catch (e) {
        console.error(e);
        await updatePosition(p.id, { status: 'error', error: e.message || String(e) });
        if (engine.status === 'error') break; // エンジン自体が動かないときは止める
      }
    }
  } finally {
    running = false;
    progress.id = null; progress.step = '';
    emit('progress', progress);
  }
}

// 共有（Android の「共有」から送られた画像）を取り込む
export async function takeShared() {
  if (inApp) {
    // アプリ版: 共有された画像はアプリが受け取っている
    const files = await takeNativeShared();
    if (files.length) await addImages(files);
    return files.length;
  }
  if (!('caches' in self)) return 0;
  const c = await caches.open('share-inbox');
  const keys = await c.keys();
  const files = [];
  for (const k of keys) {
    const r = await c.match(k);
    const b = await r.blob();
    const name = decodeURIComponent(new URL(k.url).searchParams.get('name') || 'shared.png');
    files.push(new File([b], name, { type: b.type || 'image/png' }));
    await c.delete(k);
  }
  if (files.length) await addImages(files);
  return files.length;
}

// ------------------------------------------------------------ 棋譜解析
// 棋譜の各局面をつようら王で短く読み、問題になりそうな局面を拾って解析待ちに入れる。
// 拾ったあとは通常の解析（classify）で分類し、「分類なし」になったものは消す。
export const kifuJob = { running: false, name: '', done: 0, total: 0, added: 0, dup: 0, dropped: 0, error: '', cancel: false };
export const KIFU_DEFAULTS = { side: 'both', ms: 1000, mate: true, next: true, miss: true, lossCp: 300 };

// 拾う条件に当てはまるか（scores[i] は i 番目の局面の手番側から見た最善の評価値、second は次善）
export function kifuPicks(ps, res, o, cfg = DEFAULTS) {
  const clamp = v => Math.max(-5000, Math.min(5000, v));
  const sideOK = i => o.side === 'both' || Position.fromSFEN(ps[i].sfen).turn === (o.side === 'b' ? 0 : 1);
  const out = [];
  for (let i = 0; i < ps.length; i++) {
    const r = res[i];
    if (!r || !sideOK(i) || !ps[i].move) continue;
    const why = [];
    const prev = i >= 2 ? res[i - 2] : null; // 同じ側の1つ前の手番
    if (o.mate && r.mate > 0 && !(prev && prev.mate > 0)) why.push('詰み');
    else if (o.mate && r.s1 >= cfg.hisshiProbeCp && r.mate == null && !(prev && prev.s1 >= cfg.hisshiProbeCp)) why.push('勝ち筋');
    if (o.next && r.s2 != null && r.s1 - r.s2 >= cfg.nextGap && r.s1 >= cfg.nextMinEval && r.mate == null) why.push('次の一手');
    let loss = null;
    const nx = res[i + 1];
    if (nx) loss = clamp(r.s1) - clamp(-nx.s1);
    if (o.miss && loss != null && loss >= o.lossCp && r.s1 > -1500 && r.s1 < 3000) why.push('悪手');
    if (why.length) out.push({ i, why, loss });
  }
  return out;
}

// 棋譜を解析する（g は kifu.js の parseKifu の結果）
export async function scanKifu(g, opts = {}) {
  if (kifuJob.running) throw new Error('ほかの棋譜を解析中です');
  const o = { ...KIFU_DEFAULTS, ...opts };
  const s = await getSettings();
  const ps = positionsOf(g);
  Object.assign(kifuJob, { running: true, name: o.name || '棋譜', done: 0, total: ps.length, added: 0, dup: 0, dropped: 0, error: '', cancel: false });
  emit('kifu', kifuJob);
  try {
    await engine.init(step => { progress.step = step; emit('progress', progress); });
    const res = [];
    const sideOK = i => o.side === 'both' || Position.fromSFEN(ps[i].sfen).turn === (o.side === 'b' ? 0 : 1);
    for (let i = 0; i < ps.length; i++) {
      if (kifuJob.cancel) break;
      kifuJob.done = i; emit('kifu', kifuJob);
      // 拾う側の局面と、悪手を調べるためのその次の局面だけ読む
      if (!(sideOK(i) || (o.miss && i > 0 && sideOK(i - 1)))) continue;
      const pos = Position.fromSFEN(ps[i].sfen);
      if (!pos.hasLegalMove()) { res[i] = { s1: -32000, s2: null, mate: -1 }; continue; }
      const lines = await engine.analyze(ps[i].sfen, { multipv: 2, movetimeMs: o.ms });
      if (!lines.length) continue;
      res[i] = { s1: score(lines[0]), s2: lines[1] ? score(lines[1]) : null, mate: lines[0].mate };
    }
    kifuJob.done = ps.length;
    if (kifuJob.cancel) return kifuJob;
    for (const c of kifuPicks(ps, res, o, s.classify)) {
      const x = ps[c.i];
      if (await findDuplicate(x.sfen)) { kifuJob.dup++; continue; }
      const miss = c.why.includes('悪手') ? `実戦の${x.moveJa}は評価値を${c.loss}点下げた手` : '';
      await addPosition({
        id: newId(), sfen: x.sfen, status: 'queued', source: 'kifu', profile: '', tags: ['棋譜解析'],
        note: [`${kifuJob.name} ${x.ply}手目`, miss].filter(Boolean).join('。'),
        kifu: { name: kifuJob.name, ply: x.ply, played: x.move, why: c.why, loss: c.loss },
      });
      kifuJob.added++;
    }
    runQueue();
  } catch (e) {
    console.error(e);
    kifuJob.error = e.message || String(e);
  } finally {
    kifuJob.running = false;
    emit('kifu', kifuJob);
  }
  return kifuJob;
}
