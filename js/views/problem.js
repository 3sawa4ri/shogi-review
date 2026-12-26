// 局面を解く画面（一覧から開いたとき・復習のとき共通）
import { store, updatePosition, removePosition } from '../store.js';
import { Position, toUSI } from '../shogi.js';
import { BoardView, MoveInput } from '../ui/board.js';
import { CATEGORIES, evalLabel, solveInWorker } from '../classify.js';
import { engine, score, npsText } from '../engine.js';
import { VISION, VISION_MS, VISION_MAX_MOVES, visionAnswer, pickReply, judge, evText } from '../vision.js';
import { next as srsNext, dueLabel } from '../srs.js';
import { reanalyze, getSettings } from '../pipeline.js';
import { loadQuotes, pickFor, linkQuote } from '../mind.js';
import { quoteHTML } from './mind.js';
import { showHuman } from '../human.js';
import { altLines, openMateTree } from './mate-tree.js';
import { mountEvalGraph } from '../ui/evalgraph.js';
import { fadeIn } from '../ui/fade.js';
import { esc, catBadge, toast, copyText, imageURL, allTags, goto, ls } from '../util.js';

export async function renderProblem(root, id, { review = null } = {}) {
  let p = await store.get('positions', id);
  if (!p) { root.innerHTML = '<div class="wrap"><p>この局面は見つかりませんでした。</p></div>'; return; }
  root.innerHTML = `<div class="wrap">
    <header class="top"><h1>${review ? '復習' : '局面'}</h1>${review ? `<span class="sub">${review.index + 1} / ${review.total}</span>` : ''}</header>
    <div class="cols">
      <section>
        <div id="stage"></div>
        <div class="msg" id="msg" aria-live="polite"></div>
        <div class="btns" id="ctrl">
          <button class="b" id="retry">やり直す</button>
          <button class="b" id="show">答えを見る</button>
          <button class="b" id="flip" aria-pressed="false">盤を反転</button>
          <button class="b hidden" id="study">自由に検討</button>
          <button class="b" id="bm" aria-pressed="false">☆ ブクマ</button>
          ${review ? '<button class="b pri" id="next">次の問題</button>' : ''}
        </div>
        <div class="mode hidden" id="modeBox"><span>玉方の応手</span><button class="b small" data-mode="main">本手順</button><button class="b small" data-mode="random">変化もランダムに</button></div>
        <div class="hidden" id="studyBox">
          <div class="mode"><span>検討</span><button class="b small" id="sBack">1手戻る</button><button class="b small" id="sReset">最初の局面</button><button class="b small" id="sEnd">検討をやめる</button></div>
          <div class="mode"><span>つようら王</span><select id="sTime" aria-label="読ませる時間"><option value="3000">3秒</option><option value="10000">10秒</option><option value="30000">30秒</option></select><button class="b small pri" id="sGo">この局面を読ませる</button></div>
          <div id="sOut"></div>
          <div class="mode"><button class="b small" id="sHu" aria-pressed="false">人間の推定選択率を出す</button></div>
          <div id="sHuman"></div>
        </div>
        <div class="ans hidden" id="ans"></div>
        <div id="quote"></div>
      </section>
      <section id="side"></section>
    </div></div>`;
  const $ = s => root.querySelector(s);
  const view = new BoardView($('#stage'));
  let pos, node, practice = false, recorded = false, done = false, busy = false, timer = null, vis = null, learned = false, work = null, left = 0; // left: 続きを確かめていないところ（node が空）での残り手数
  let mode = ls.get('tq-mode', 'main'), alts = [];
  let revealed = false; // 候補手の表を出したか
  let study = null, studyTicket = 0; // 自由に検討しているときの {hist: [{pos, last}]}
  // 後手番から解く問題は、実戦と同じく後手側から見た盤にする（「盤を反転」でいつでも切り替えられる）
  let flip = Position.fromSFEN(p.sfen).turn === 1;
  view.flip = flip;
  const input = new MoveInput(view, m => submit(m));

  const say = (t, kind) => { const m = $('#msg'); m.textContent = t; m.className = 'msg' + (kind ? ' ' + kind : ''); fadeIn(m); view.feedback(kind); };

  function start() {
    clearInterval(timer); timer = null; replyTicket++;
    pos = Position.fromSFEN(p.sfen);
    view.last = -1; view.sel = null;
    view.set(pos);
    // 解く途中で見つかった詰み手順を書き足す答えの写し（詰ませたら保存する）
    work = p.answer && p.answer.type === 'tree' ? structuredClone(p.answer) : null;
    node = work ? work.tree : null;
    practice = false; done = false; busy = false; vis = null; learned = false;
    study = null; studyTicket++;
    $('#studyBox').classList.add('hidden'); $('#show').classList.remove('hidden');
    $('#sOut').innerHTML = '';
    $('#study').classList.toggle('hidden', p.category !== '課題局面' || p.status !== 'ready');
    $('#ans').classList.add('hidden');
    $('#quote').innerHTML = '';
    $('#modeBox').classList.toggle('hidden', !node);
    renderMode();
    if (p.status !== 'ready') {
      input.enabled = false;
      say(p.status === 'error' ? `解析できませんでした: ${p.error || ''}` : p.status === 'review' ? '読み取り結果の確認が必要です' : '解析しています…');
      return;
    }
    input.enabled = true;
    const who = pos.turn === 0 ? '☗先手' : '☖後手';
    const hint = { '詰将棋': '詰ませてください', '必至': '必至をかけてください', '逃れ': '詰みを逃れる手を指してください', '次の一手': '次の一手を指してください', '課題局面': '最善と思う手を指してください' }[p.category] || '最善手を指してください';
    const a = answerOf();
    if (a.type === 'vision') {
      if (revealed) { revealed = false; renderSide(); } // 指し直すときは、候補手と評価値をまた隠す
      const goal = `評価値を${evText(a.goal)}点上げてください`;
      say(a.kind === 'win'
        ? `${who}番です。優勢です。つようら王と交互に指して、${goal}。最初の手は上位3手から。${evText(a.lose)}点まで下がると不正解`
        : `${who}番です。劣勢です。つようら王と交互に指して、${goal}。最初の手は上位3手から。詰まされると不正解`);
      return;
    }
    say(`${who}番です。${hint}`);
  }

  // 解答のデータ。分類を手で変えたときも、ビジョン系なら保存済みの候補手から対局形式にする
  function answerOf() {
    const lines = (p.analysis && p.analysis.lines) || [];
    const k = Object.keys(VISION).find(x => VISION[x].category === p.category);
    if (k && lines.length >= 3) return p.answer && p.answer.type === 'vision' && p.answer.kind === k ? p.answer : visionAnswer(k, lines);
    if (p.answer && p.answer.type === 'vision') return { type: 'candidates', lines: p.answer.lines };
    return p.answer || {};
  }

  function renderMode() {
    root.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('pri', b.dataset.mode === mode));
  }

  function apply(m) {
    view.last = m.to;
    pos = pos.play(m);
    view.set(pos);
  }

  async function submit(m) {
    if (study) { studyMove(m); return; }
    if (done || busy) return;
    const usi = toUSI(m);
    const a = answerOf();
    if (a.type === 'vision') { await visionMove(m, a); return; }
    if (a.type === 'tree' && node) {
      let hit = node.find(x => x.m === usi), alt = false;
      if (!hit) {
        // 解答の木にない手: 王手で、まだ詰ませられるなら別の詰み手順として正解にする
        const before = pos;
        apply(m);
        if (!pos.isCheck()) { wrongMove(); return; }
        busy = true; say('この手でも詰むか確かめています…');
        const rest = node[0] ? (node[0].d.length ? node[0].d[0].n + 1 : 1) : Math.max(1, left);
        const ply = Math.min(31, Math.max(rest + 6, 9)), after = pos, tk = ++replyTicket;
        const stale = () => tk !== replyTicket || pos !== after; // 待っている間に「やり直す」などをした
        let r = null;
        try { r = await solveInWorker(pos.toSFEN(), ply, 8, { mode: 'defense', prevTo: m.to }); } catch (e) { r = { error: e.message }; }
        if (stale()) return;
        if (r && !r.timeout && !r.error) hit = { m: usi, j: before.moveJa(m), d: r.d };
        else {
          // 時間切れか「ply手以内には詰まない」のとき（r が null なら読み切った結果）は、つようら王にも読ませ、もっと長い詰みが見つかれば正解として続ける
          let d = await engineMate(pos, m.to);
          if (stale()) return;
          if (!d) {
            // それでも決まらなければ、時間を延ばして「ply手以内に詰むか詰まないか」を読み切ってから判定する
            const sec = (await getSettings()).tsumeDeepSec || 60;
            let r2 = r;
            if (r) {
              say(`詰むかどうか読み切っています…（${ply}手以内の詰みを、最大${sec}秒）`);
              try { r2 = await solveInWorker(pos.toSFEN(), ply, sec, { mode: 'defense', prevTo: m.to }); } catch (e) { r2 = { error: e.message }; }
              if (stale()) return;
            }
            if (r2 === null) { busy = false; wrongMove(`（この手からは${ply}手以内に詰みません）`); return; }
            if (r2.timeout || r2.error) { busy = false; undecided(sec); return; }
            d = r2.d;
          }
          hit = { m: usi, j: before.moveJa(m), d };
        }
        busy = false;
        alt = true;
        hit.found = Date.now(); // 解く途中で見つけた別解の印（答えの欄・樹形図に出す）
        node.push(hit); learned = true; // 新しく見つかった詰み手順を答えの木に足す（詰ませたら保存）
      } else apply(m);
      if (!hit.d.length) { node = null; finish(true, alt); return; }
      const d = mode === 'random' ? hit.d[Math.floor(Math.random() * hit.d.length)] : hit.d[0];
      busy = true; say(alt ? '別の詰み手順です。これでも詰みます！' : '…', alt ? 'good' : '');
      setTimeout(() => {
        apply(pos.findMove(d.m)); node = d.a; left = d.n - 1; busy = false;
        say(`${alt ? '（別の詰み手順）' : ''}${d === hit.d[0] ? '' : '変化 '}${d.j}。続けてください`);
      }, alt ? 900 : 450);
      return;
    }
    if (a.type === 'candidates') {
      const lines = a.lines || [];
      const k = lines.findIndex(l => l.move === usi);
      apply(m);
      done = true;
      if (k >= 0) {
        say(`候補手の${k + 1}番目です（評価値 ${evalLabel(lines[k])}）`, k === 0 ? 'good' : '');
        if (!recorded && !practice) record(true);
      } else {
        say('エンジンの上位の候補手には入っていません', 'bad');
        if (!recorded && !practice) record(false);
      }
      showAnswer(false);
      return;
    }
    // line（必至・逃れ・次の一手・分類なし）: 最初の1手で判定し、続きを見せる
    const acc = a.accepted || [];
    apply(m);
    if (!acc.includes(usi)) { wrongMove(); return; }
    finish(true);
    if (a.pv && a.pv[0] === usi) playPV(a.pv.slice(1), 1);
  }

  // 別の詰み手順かどうかを読み切れなかったとき: 不正解にはせず、記録もしない
  function undecided(sec) {
    done = true;
    say(`この手で詰むかどうか、${sec}秒では読み切れませんでした（正誤は記録しません）。「自由に検討」で続きを調べるか、「やり直す」で解き直せます`);
    showAnswer(false);
  }

  // 玉方の手番の局面 after を、つようら王に読ませる。玉方が詰まされる読みなら、その応手を玉方ノードの配列で返す。
  // 続きは木に入れず（a が空）、次の手もその場で確かめる
  async function engineMate(after, prevTo) {
    if (!after.legalMoves().length) return [];
    if (!engine.supported()) return null;
    say('つようら王に詰むかどうか読ませています…');
    let lines = [];
    try { lines = await engine.analyze(after.toSFEN(), { multipv: 1, movetimeMs: 3000 }); } catch (e) { lines = []; }
    const l = lines[0];
    if (!l || l.mate == null || l.mate >= 0) return null;
    const rm = after.findMove(l.move);
    if (!rm) return null;
    return [{ m: l.move, j: after.moveJa(rm, prevTo), n: -l.mate, a: [] }];
  }

  // 勝ち／逆転のビジョン: 1手指すたびにつようら王が応手を返し、評価値で正解・不正解を決める
  async function visionMove(m, a) {
    if (!engine.supported()) { say('この画面ではエンジンを動かせません（ページを再読み込みしてください）', 'bad'); return; }
    if (!vis) vis = { n: 0, at: Date.now(), hist: [{ pos, last: view.last, ev: a.base }] }; // hist: 対局後のグラフと KIF のための記録
    if (vis.n === 0 && !a.lines.slice(0, 3).some(l => l.move === toUSI(m))) { apply(m); wrongMove('（エンジンの上位3手に入っていません）'); return; }
    visApply(m, true); vis.n++;
    const after = pos, ticket = ++replyTicket;
    if (!after.legalMoves().length) { vis.hist.at(-1).ev = 32000; vis.end = '詰み'; visionEnd(true, '正解！ 詰ませました'); return; }
    busy = true; say('つようら王が応手を考えています…');
    let lines = [];
    try { lines = await engine.analyze(after.toSFEN(), { multipv: VISION[a.kind].multipv, movetimeMs: VISION_MS }); } catch (e) { lines = []; }
    if (ticket !== replyTicket || pos !== after) return; // やり直したなど
    busy = false;
    if (lines.length) vis.hist.at(-1).ev = -score(lines[0]); // 自分の手の評価値は、つようら王が最善で応じるときの値
    const goal = evText(a.base + a.goal);
    const l = lines.length ? pickReply(lines, a) : null;
    if (!l && lines.length) {
      // どの候補手でも目標に届く＝最善の応手でも防げない。最善の応手を盤に指して正解にする
      const bm = after.findMove(lines[0].move);
      if (bm) {
        const note = `つようら王の最善の応手 ${after.moveJa(bm, view.last)}`;
        visApply(bm, false, -score(lines[0]), 0);
        visionEnd(true, `正解！ ${note}でも評価値が${evText(-score(lines[0]))}になり、目標の${goal}を防げません`);
        return;
      }
    }
    const rm = l && after.findMove(l.move);
    if (!rm) { done = true; say('つようら王が応手を返せませんでした。「やり直す」で解き直せます', 'bad'); return; }
    const k = lines.indexOf(l);
    const note = `つようら王の応手は ${after.moveJa(rm, view.last)}`;
    const j = judge(a, l);
    visApply(rm, false, j.ev, k);
    if (!pos.legalMoves().length) vis.end = '詰み';
    if (j.result === 'ok') visionEnd(true, `正解！ ${note}。評価値が${evText(j.ev)}になり、目標の${goal}に届きました`);
    else if (j.result === 'ng') visionEnd(false, j.mated ? `${note}。詰みを逃れられません` : `${note}。評価値が${evText(j.ev)}まで下がりました（最初より${-a.lose}点以上の悪化）`);
    else if (vis.n >= VISION_MAX_MOVES) visionEnd(false, `${VISION_MAX_MOVES}手指しましたが、評価値が${goal}に届きませんでした`);
    else say(`${note}。続けてください（あと${VISION_MAX_MOVES - vis.n}手）`); // 評価値はヒントになるので、対局中は出さない
  }

  // ビジョンの対局で1手進め、対局後のグラフのために記録する。ev は挑戦者から見た評価値、rank は候補手の何番目か（0から）
  function visApply(m, mine, ev = null, rank = 0) {
    const usi = toUSI(m), ja = pos.moveJa(m, view.last);
    apply(m);
    vis.hist.push({ pos, last: view.last, usi, ja, ev, mine, rank });
  }

  // 対局後のグラフで選んだ手の局面を盤に出す（検討中なら、そこから検討を続ける）
  function visJump(k) {
    clearInterval(timer); timer = null; replyTicket++;
    if (study) { study.hist = vis.hist.slice(0, k + 1); study.ply = knownPly(); studyJump(k); return; }
    const h = vis.hist[k];
    pos = h.pos; view.last = h.last; view.sel = null; view.set(pos);
  }

  function visionEnd(ok, text) {
    done = true; busy = false;
    say(text, ok ? 'good' : 'bad');
    if (!recorded && !practice) record(ok);
    showAnswer(false);
  }

  // 自由に検討: 正誤は付けず、先手・後手どちらの駒も手番どおりに動かせる。今の局面から始める
  function startStudy() {
    clearInterval(timer); timer = null; replyTicket++;
    // 出題の局面から始めるときだけ、棋譜の手数が分かる（途中からなら盤の様子で見積もる）
    study = { hist: [{ pos, last: view.last }], ply: pos.toSFEN() === Position.fromSFEN(p.sfen).toSFEN() ? knownPly() : 0 };
    done = false; busy = false; node = null;
    input.enabled = true; view.sel = null; view.render();
    $('#modeBox').classList.add('hidden');
    $('#study').classList.add('hidden'); $('#show').classList.add('hidden');
    $('#studyBox').classList.remove('hidden');
    $('#sOut').innerHTML = '';
    say('検討中です。盤の駒を自由に動かせます（正誤の記録はしません）');
    studyHuman();
  }

  // 検討をやめる。ビジョンの対局後なら、グラフを残したまま対局の最後の局面に戻る（ほかは最初から解き直す）
  function endStudy() {
    if (!vis || vis.hist.length < 2) { start(); return; }
    study = null; studyTicket++; done = true;
    $('#studyBox').classList.add('hidden');
    $('#sOut').innerHTML = ''; $('#sHuman').innerHTML = '';
    $('#show').classList.remove('hidden');
    say('検討を終えました。「やり直す」で指し直せます');
    showAnswer(false);
    visJump(vis.hist.length - 1);
  }

  // 棋譜から拾った局面なら、その手数（分からなければ 0）
  function knownPly() { return (p.kifu && p.kifu.ply) || 0; }

  function studyMove(m) {
    const ja = pos.moveJa(m, view.last);
    apply(m);
    study.hist.push({ pos, last: view.last });
    studyChanged(ja);
  }

  function studyJump(k) {
    if (!study || k < 0) return;
    study.hist.length = k + 1;
    const h = study.hist[k];
    pos = h.pos; view.last = h.last; view.sel = null; view.set(pos);
    studyChanged('');
  }

  // 局面が変わったら、前の局面の読みは消す（読んでいる途中の結果も捨てる）
  function studyChanged(ja) {
    studyTicket++;
    $('#sOut').innerHTML = '';
    $('#sGo').disabled = false;
    const n = study.hist.length - 1;
    say(`検討中（${n}手進めた局面）${ja ? `：${ja}` : ''}。${pos.turn === 0 ? '☗先手' : '☖後手'}の番です`);
    studyHuman();
  }

  // 検討中の局面の推定選択率（最初の局面からの手順も渡す）。先に自分で考えられるよう、ボタンで出しているときだけ
  let huOn = ls.get('study-human', '') === '1';
  function studyHuman(lines = null) {
    const at = pos, box = $('#sHuman');
    $('#sHu').setAttribute('aria-pressed', String(huOn));
    if (!lines) box.innerHTML = ''; // 前の局面の表を残さない
    if (huOn) showHuman(box, study.hist.map(h => h.pos), { ply: study.ply, lines: lines || [], stale: () => !study || pos !== at || !huOn });
  }

  // 今の局面をつようら王に読ませ、候補手を深さ・ノード数と一緒に出す
  async function studyAnalyze() {
    if (!study) return;
    const out = $('#sOut');
    if (!engine.supported()) { out.innerHTML = '<p class="note">この画面ではエンジンを動かせません（ページを再読み込みしてください）</p>'; return; }
    if (!pos.legalMoves().length) { out.innerHTML = `<p class="note">${pos.isCheck() ? '詰んでいます' : '指せる手がありません'}</p>`; return; }
    const ms = +$('#sTime').value || 3000, at = pos, ticket = ++studyTicket;
    $('#sGo').disabled = true;
    out.innerHTML = `<p class="note">つようら王が読んでいます…（${ms / 1000}秒）</p>`;
    let lines = [];
    try { lines = await engine.analyze(at.toSFEN(), { multipv: 3, movetimeMs: ms }); } catch (e) { lines = []; }
    if (ticket !== studyTicket || !study || pos !== at) return; // 読んでいる間に局面が変わった
    $('#sGo').disabled = false;
    if (!lines.length) { out.innerHTML = '<p class="note">候補手を出せませんでした</p>'; return; }
    const st = lines.stats || {};
    const ev = l => {
      if (l.mate != null) return `${(l.mate > 0) === (at.turn === 0) ? '☗' : '☖'}勝ち（${Math.abs(l.mate)}手詰）`;
      const v = (at.turn === 0 ? 1 : -1) * (l.cp || 0);
      return (v > 0 ? '+' : '') + v;
    };
    out.innerHTML = `<table class="cands"><thead><tr><th>手</th><th>評価値（☗から）</th><th>深さ</th><th>読み筋</th></tr></thead><tbody>${lines.map(l => {
      const pj = at.pvJa(l.pv, 9);
      return `<tr><td>${esc(pj[0] || l.move)}</td><td class="num">${esc(ev(l))}</td><td class="num">${l.depth}</td><td class="pv">${esc(pj.slice(1).join(' '))}</td></tr>`;
    }).join('')}</tbody></table>
      ${st.nps ? `<p class="sub"><strong>${esc(npsText(st))}</strong></p>` : ''}
      <p class="note">読みの深さ ${st.depth || 0}手（いちばん深い読みは ${st.seldepth || 0}手先）・ノード数 ${(st.nodes || 0).toLocaleString('ja-JP')}・${((st.timeMs || ms) / 1000).toFixed(1)}秒</p>
      <p class="note">${esc(engine.name || '')}</p>`;
    studyHuman(lines.map(l => l.move));
  }

  function playPV(pv, startAt) {
    let k = 0;
    clearInterval(timer);
    timer = setInterval(() => {
      if (k >= pv.length || k >= 12) { clearInterval(timer); timer = null; return; }
      const m = pos.findMove(pv[k]);
      if (!m) { clearInterval(timer); timer = null; return; }
      apply(m); k++;
    }, 800);
    void startAt;
  }

  // 不正解の手を指したあと、つようら王に約2秒読ませて相手の応手を盤に指し、どうまずいのかを見せる
  let replyTicket = 0;
  async function wrongMove(extra = '') {
    finish(false);
    const ticket = ++replyTicket, after = pos;
    if (!after.legalMoves().length) { say(`その手は正解ではありません${extra}`, 'bad'); return; }
    if (!engine.supported()) return;
    say(`その手は正解ではありません${extra}。つようら王が応手を考えています…`, 'bad');
    let lines = [];
    try { lines = await engine.analyze(after.toSFEN(), { multipv: 1, movetimeMs: 2000 }); } catch (e) { lines = []; }
    if (ticket !== replyTicket || pos !== after) return; // やり直したなど
    const l = lines[0];
    const m = l && after.findMove(l.move);
    if (!m) { say(`その手は正解ではありません${extra}`, 'bad'); return; }
    const ja = after.moveJa(m, view.last);
    apply(m);
    const me = after.turn === 0 ? '☖後手' : '☗先手'; // 不正解の手を指した側
    let why;
    if (l.mate != null && l.mate > 0) why = `${me}の玉が${l.mate === 1 ? 'この手で' : `${l.mate}手で`}詰まされます`;
    else if (l.mate != null && l.mate < 0) why = `この先は${-l.mate}手で詰みますが、正解の手順より遠回りです`;
    else why = `${me}から見た評価値 ${-(l.cp || 0) > 0 ? '+' : ''}${-(l.cp || 0)}`;
    const pv = after.pvJa(l.pv, 7).slice(1).join(' ');
    say(`その手は正解ではありません${extra}。つようら王の応手は ${ja}。${why}${pv ? `（読み筋: ${pv}）` : ''}`, 'bad');
  }

  function finish(ok, alt = false) {
    done = true;
    if (ok) say(alt ? '正解！（解答とは別の詰み手順です）' : practice ? '変化も正解！' : recorded ? '正解！（記録は最初の挑戦のみ）' : '正解！', 'good');
    else say('その手は正解ではありません', 'bad');
    const keep = learned && work ? { answer: work } : {}; // 新しく見つかった詰み手順を、次回からの正解・別解として残す（その先で間違えても、確かめた手は残す）
    learned = false;
    if (!recorded && !practice) record(ok, keep);
    else if (keep.answer) updatePosition(p.id, keep).then(x => { if (x) p = x; });
    showAnswer(false);
  }

  async function record(ok, extra = {}) {
    recorded = true;
    p = await updatePosition(p.id, { ...srsNext(p, ok), ...extra });
    renderSide();
    showQuote();
  }

  // 解いた直後の一言（この局面 → タグ → 分類 → 全体の順で近い言葉）
  async function showQuote() {
    const q = pickFor(p, await loadQuotes());
    $('#quote').innerHTML = q ? quoteHTML(q) : '';
  }

  function showAnswer(play) {
    const a = answerOf();
    const box = $('#ans');
    box.classList.remove('hidden');
    if (p.status === 'ready' && !study) $('#study').classList.remove('hidden'); // 解答したあとは、どの分類でも自由に検討できる
    if (!a) { box.innerHTML = '答えのデータがありません'; return; }
    if (a.type === 'tree') {
      const vs = a.variations || [];
      const t = work || a; // 解く途中で書き足した別解も出す（保存は非同期のため）
      const al = altLines(t.tree), shown = [...al.filter(x => x.found), ...al.filter(x => !x.found)].slice(0, 30).sort((x, y) => x.ply - y.ply);
      alts = shown;
      box.innerHTML = `${esc(a.answerJa)}` + (vs.length ? `<div class="vars"><span>変化</span>${vs.map((v, i) => `<button class="var" data-var="${i}"><em>${esc(v.ply)}手目</em> ${esc(v.line)}<i>${esc(v.len)}手・解く</i></button>`).join('')}</div>` : '')
        + (shown.length ? `<div class="vars"><span>別解（攻め方の別の詰み手）${al.length > shown.length ? `　ほか${al.length - shown.length}件は樹形図で` : ''}</span>${shown.map((v, i) => v.path
          ? `<button class="var" data-alt="${i}"><em>${esc(v.ply)}手目${v.after ? `（${esc(v.after)}のあと）` : ''}${v.found ? '・見つけた手' : ''}</em> ${esc(v.line)}${v.open ? ' …' : ''}<i>${v.open ? '' : esc(v.len) + '手・'}解く</i></button>`
          : `<div class="var"><em>${esc(v.ply)}手目${v.after ? `（${esc(v.after)}のあと）` : ''}${v.found ? '・見つけた手' : ''}</em> ${esc(v.line)}<i>${esc(v.len)}手</i></div>`).join('')}</div>` : '')
        + '<div class="btns" style="margin-top:10px"><button class="b small" data-tree>樹形図で見る</button></div>';
    } else if (a.type === 'vision') {
      box.innerHTML = `最初の評価値は${esc(evText(a.base))}。目標は${esc(evText(a.base + a.goal))}以上です。<small>上位の候補手は右の表のとおりです</small><div></div>`;
      if (vis && vis.hist.length > 1) mountEvalGraph(box.lastElementChild, { hist: vis.hist, a, end: vis.end || '中断', at: vis.at, onPick: visJump });
    } else if (a.type === 'candidates') {
      box.innerHTML = '上位の候補手は右の表のとおりです。<small>評価値が拮抗しているので、手の意味の違いを比べてみてください</small>';
    } else {
      const first = (a.pvJa || [])[0] || '';
      const others = (a.accepted || []).length > 1 ? `<small>ほかに正解とした手: ${esc((p.analysis.lines || []).filter(l => a.accepted.includes(l.move) && l.move !== a.pv[0]).map(l => l.ja).join('、'))}</small>` : '';
      box.innerHTML = `${esc(first)}<small>読み筋: ${esc((a.pvJa || []).join(' '))}</small>${others}`;
    }
    renderSide(true);
    if (!play) return;
    const keep = learned && work ? { answer: work } : {}; // 途中で見つけた別解は残す
    learned = false;
    if (!recorded && !practice) record(false, keep);
    else if (keep.answer) updatePosition(p.id, keep).then(x => { if (x) p = x; });
    pos = Position.fromSFEN(p.sfen); view.last = -1; view.set(pos); done = true; node = null;
    const pv = a.type === 'tree' ? a.solution : a.type === 'candidates' || a.type === 'vision' ? (a.lines[0] || {}).pv || [] : a.pv || [];
    say('正解手順を再生しています');
    let k = 0;
    clearInterval(timer);
    timer = setInterval(() => {
      if (k >= pv.length || k >= 16) { clearInterval(timer); timer = null; say('再生が終わりました。「やり直す」で解き直せます'); return; }
      const m = pos.findMove(pv[k]);
      if (!m) { clearInterval(timer); timer = null; return; }
      apply(m); k++;
    }, 850);
  }

  // 変化（v = 保存済みの変化）または別解（v = altLines の1件）の局面から解く
  function practiceVar(i, v = (p.answer.variations || [])[i]) {
    if (!v || !v.path) return;
    clearInterval(timer); timer = null;
    pos = Position.fromSFEN(p.sfen);
    work = structuredClone(work || p.answer); learned = false;
    let nodes = work.tree, a = null;
    for (let k = 0; k < v.path.length; k++) {
      const mv = v.path[k];
      if (k % 2 === 0) { a = nodes.find(x => x.m === mv); if (!a) return; } else { const d = a.d.find(x => x.m === mv); if (!d) return; nodes = d.a; left = d.n - 1; }
      apply(pos.findMove(mv));
    }
    node = nodes; practice = true; done = false; busy = false;
    say(i < 0 ? `別解：${v.line.split(' ').slice(0, 2).join(' ')} の局面です。続きを詰ませてください` : `変化：${v.line.split(' ')[0]} と応じた局面です。続きを詰ませてください`);
    $('#stage').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function renderSide(reveal) {
    const opened = reveal && !revealed;
    if (reveal) revealed = true;
    const side = $('#side');
    const h = p.history || [];
    const oks = h.filter(x => x.ok).length;
    const lines = (p.analysis && p.analysis.lines) || [];
    const thr = p.analysis && p.analysis.threat;
    const tags = await allTags();
    const quotes = await loadQuotes();
    const mine = quotes.filter(q => (q.pids || []).includes(p.id)), others = quotes.filter(q => !(q.pids || []).includes(p.id));
    side.innerHTML = `
      <div class="btns" style="margin-bottom:8px">${catBadge(p.category)}<select id="cat" aria-label="分類を変える">${CATEGORIES.map(c => `<option${c === p.category ? ' selected' : ''}>${c}</option>`).join('')}</select>${p.manualCategory ? '<span class="sub">手動で変更</span>' : ''}</div>
      ${p.reason && (revealed || answerOf().type !== 'vision') ? `<p class="sub" style="margin:4px 0 10px">${esc(p.reason)}${p.manualCategory && p.analysis ? `（自動の分類: ${esc(p.analysis.autoCategory)}）` : ''}</p>` : ''}
      <dl class="meta">
        <dt>復習成績</dt><dd>${h.length ? `${oks}/${h.length}回正解（${h.slice(-5).map(x => x.ok ? '○' : '×').join('')}）` : 'まだ解いていません'}</dd>
        <dt>次の出題</dt><dd>${p.status === 'ready' ? esc(dueLabel(p)[0]) + `（${p.box || 0}/5段階）` : '—'}</dd>
        <dt>登録</dt><dd>${new Date(p.createdAt).toLocaleDateString('ja-JP')}${p.profile ? '・' + esc(profileName(p.profile)) : ''}</dd>
      </dl>
      <h2>候補手</h2>
      ${lines.length ? (revealed ? `<table class="cands"><thead><tr><th>手</th><th>評価値</th><th>読み筋</th></tr></thead><tbody>${lines.map(l => `<tr><td>${esc(l.ja)}</td><td class="num">${esc(evalLabel(l))}</td><td class="pv">${esc((l.pvJa || []).slice(1, 9).join(' '))}</td></tr>`).join('')}</tbody></table>${thr ? `<p class="note">相手の狙い: ${thr.inCheck ? '王手がかかっています' : esc((thr.pv || []).join(' '))}</p>` : ''}<p class="note">${esc(p.analysis.engine || '')}${p.analysis.nps ? `・NPS ${p.analysis.nps.toLocaleString('ja-JP')}${p.analysis.simd ? `（${esc(p.analysis.simd)}）` : ''}` : ''}</p>`
        : '<button class="b small" id="reveal">答えを見ずに候補手を表示</button>') : '<p class="sub">まだ解析されていません</p>'}
      ${revealed && p.sfen ? '<h2>人間の推定選択率</h2><div id="human"></div>' : ''}
      <h2>タグ</h2>
      <div class="chips" id="tags">${(p.tags || []).map(t => `<button class="chip on" data-del="${esc(t)}" aria-label="${esc(t)}を外す">${esc(t)}<span class="x">×</span></button>`).join('')}</div>
      <div class="btns" style="margin-top:8px"><input type="text" id="tagIn" list="tagList" placeholder="タグを追加" style="flex:1;min-width:0"><datalist id="tagList">${tags.map(t => `<option value="${esc(t)}">`).join('')}</datalist><button class="b small" id="tagAdd">追加</button></div>
      <h2>メモ</h2>
      <textarea id="note" placeholder="気づいたこと" style="font-family:var(--sans);font-size:15px">${esc(p.note || '')}</textarea>
      <h2>この局面の言葉</h2>
      <div id="qLinks">${mine.map(q => `<div class="qrow">${quoteHTML(q, { small: true })}<button class="b small" data-unlink="${esc(q.id)}" aria-label="この言葉を外す">外す</button></div>`).join('')}</div>
      <div class="btns" style="margin-top:8px">${others.length ? `<select id="qSel" aria-label="紐づける言葉" style="flex:1;min-width:0"><option value="">集めた言葉から選ぶ</option>${others.map(q => `<option value="${esc(q.id)}">${esc(q.text.length > 24 ? q.text.slice(0, 24) + '…' : q.text)}</option>`).join('')}</select>` : ''}<a class="b small" style="text-decoration:none" href="#mind/new?pid=${encodeURIComponent(p.id)}">新しく書く</a></div>
      <h2>書き出し・操作</h2>
      <div class="btns">
        <button class="b small" id="cpSfen">SFENをコピー</button>
        <button class="b small" id="cpBod">BODをコピー</button>
        <button class="b small" id="edit">局面を直す</button>
        <button class="b small" id="re">解析し直す</button>
        <button class="b small" id="reMate">詰みだけ読み直す</button>
        <button class="b small danger" id="del">削除</button>
      </div>
      <div id="imgWrap" style="margin-top:14px"></div>`;
    if (opened) fadeIn(side); // 候補手などが初めて出るとき
    showHuman(side.querySelector('#human'), [Position.fromSFEN(p.sfen)], { ply: knownPly(), lines: lines.map(l => l.move) });
    if (p.imageId) {
      const url = await imageURL(p.imageId);
      if (url) side.querySelector('#imgWrap').innerHTML = `<details><summary class="sub" style="min-height:44px;display:flex;align-items:center;cursor:pointer">元の画像</summary><img src="${url}" alt="取り込んだ画像" style="width:100%;max-width:420px;border-radius:8px"></details>`;
    }
    side.querySelector('#cat').addEventListener('change', async e => { p = await updatePosition(p.id, { category: e.target.value, manualCategory: true }); renderSide(); start(); });
    const rv = side.querySelector('#reveal'); if (rv) rv.addEventListener('click', () => renderSide(true));
    side.querySelector('#tags').addEventListener('click', async e => {
      const b = e.target.closest('[data-del]'); if (!b) return;
      p = await updatePosition(p.id, { tags: (p.tags || []).filter(t => t !== b.dataset.del) }); renderSide();
    });
    const addTag = async () => {
      const v = side.querySelector('#tagIn').value.trim();
      if (!v) return;
      if (!(p.tags || []).includes(v)) p = await updatePosition(p.id, { tags: [...(p.tags || []), v] });
      renderSide();
    };
    side.querySelector('#tagAdd').addEventListener('click', addTag);
    side.querySelector('#tagIn').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } });
    let noteTimer = null;
    side.querySelector('#note').addEventListener('input', e => {
      clearTimeout(noteTimer);
      const v = e.target.value;
      noteTimer = setTimeout(async () => { p = await updatePosition(p.id, { note: v }); }, 600);
    });
    side.querySelector('#qLinks').addEventListener('click', async e => {
      const b = e.target.closest('[data-unlink]'); if (!b) return;
      await linkQuote(b.dataset.unlink, p.id, false); renderSide();
    });
    const qSel = side.querySelector('#qSel');
    if (qSel) qSel.addEventListener('change', async e => { if (e.target.value) { await linkQuote(e.target.value, p.id, true); renderSide(); } });
    side.querySelector('#cpSfen').addEventListener('click', () => copyText(Position.fromSFEN(p.sfen).toSFEN(), 'SFENをコピーしました'));
    side.querySelector('#cpBod').addEventListener('click', () => copyText(Position.fromSFEN(p.sfen).toBOD(), 'BODをコピーしました'));
    side.querySelector('#edit').addEventListener('click', () => goto(`#edit/${p.id}`));
    side.querySelector('#re').addEventListener('click', async () => { await reanalyze(p.id); toast('解析し直しています'); goto('#inbox'); });
    side.querySelector('#reMate').addEventListener('click', async () => { await reanalyze(p.id, true); toast('詰みだけを読み直しています'); goto('#inbox'); });
    let delArm = 0;
    side.querySelector('#del').addEventListener('click', async e => {
      if (!delArm || Date.now() - delArm > 4000) { delArm = Date.now(); e.target.textContent = 'もう一度押すと削除'; return; }
      await removePosition(p);
      toast('削除しました');
      if (review && review.next) review.next(); else goto('#list');
    });
  }

  $('#retry').addEventListener('click', () => { if (p.status === 'ready') start(); });
  $('#show').addEventListener('click', () => { if (p.status === 'ready') showAnswer(true); });
  const flipBtn = $('#flip');
  const showFlip = () => flipBtn.setAttribute('aria-pressed', String(flip));
  flipBtn.addEventListener('click', () => { flip = !flip; view.setFlip(flip); showFlip(); });
  showFlip();
  const bmBtn = $('#bm');
  const showBm = () => { bmBtn.setAttribute('aria-pressed', String(!!p.bookmark)); bmBtn.textContent = p.bookmark ? '★ ブクマ済み' : '☆ ブクマ'; };
  bmBtn.addEventListener('click', async () => {
    const x = await updatePosition(p.id, { bookmark: p.bookmark ? 0 : Date.now() }); // ブクマした時刻（0 は外した）
    if (x) p = x;
    showBm();
    toast(p.bookmark ? 'ブクマしました（ホームから解き直せます）' : 'ブクマを外しました');
  });
  showBm();
  $('#study').addEventListener('click', () => { if (p.status === 'ready') startStudy(); });
  $('#sBack').addEventListener('click', () => { if (study) studyJump(study.hist.length - 2); });
  $('#sReset').addEventListener('click', () => {
    if (!study) return;
    study.hist = [{ pos: Position.fromSFEN(p.sfen), last: -1 }];
    study.ply = knownPly();
    studyJump(0);
  });
  $('#sEnd').addEventListener('click', endStudy);
  $('#sGo').addEventListener('click', studyAnalyze);
  $('#sHu').addEventListener('click', () => { huOn = !huOn; ls.set('study-human', huOn ? '1' : ''); if (study) studyHuman(); });
  if (review) $('#next').addEventListener('click', () => review.next());
  root.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => { mode = b.dataset.mode; ls.set('tq-mode', mode); renderMode(); }));
  $('#ans').addEventListener('click', e => {
    const v = e.target.closest('[data-var]'); if (v) { practiceVar(+v.dataset.var); return; }
    const al = e.target.closest('[data-alt]'); if (al) { practiceVar(-1, alts[+al.dataset.alt]); return; }
    if (e.target.closest('[data-tree]')) { const a = answerOf(); if (a.type === 'tree') openMateTree(p.sfen, (work || a).tree, flip); }
  });

  start();
  renderSide();
  return () => clearInterval(timer);
}

function profileName(id) {
  return { quest: '将棋クエスト', wars: '将棋ウォーズ', kiou: '棋桜', book: '書籍・図面', photo: '実物の写真', other: 'その他' }[id] || id;
}
