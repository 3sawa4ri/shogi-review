// 読み取り結果の確認・修正画面（画像なしで局面を手入力するときも使う）
import { store } from '../store.js';
import { Position, HAND_ORDER, KANJI, TOTAL, base, promoted } from '../shogi.js';
import { BoardView, pieceHTML } from '../ui/board.js';
import { PROFILES } from '../recognize/reader.js';
import { readOne, confirm, addManual } from '../pipeline.js';
import { esc, toast, goto, imageURL } from '../util.js';

export async function renderEditor(root, id) {
  let p = id ? await store.get('positions', id) : null;
  if (id && !p) { root.innerHTML = '<div class="wrap"><p>この局面は見つかりませんでした。</p></div>'; return; }
  const manual = !p || !p.imageId;
  let pos = Position.fromSFEN((p && p.sfen) || '4k4/9/9/9/9/9/9/9/4K4 b - 1');
  let quad = p && p.quad ? p.quad.map(q => [...q]) : null;
  const unsureSq = new Set(((p && p.readInfo && p.readInfo.unsure) || []).filter(u => u.startsWith('sq:')).map(u => +u.slice(3)));
  const unsureHand = ((p && p.readInfo && p.readInfo.unsure) || []).filter(u => u.startsWith('hand:'));
  // 手番: 画像から分からなかったときは、人が選ぶまで確定できない
  let turnChosen = !p || !p.readInfo || p.readInfo.turnKnown !== false;

  root.innerHTML = `<div class="wrap">
    <header class="top"><h1>${manual ? '局面を入力' : '読み取り結果の確認'}</h1></header>
    <div class="cols">
      <section>
        ${manual ? '' : `
        <div class="imgbox" id="imgbox"><canvas id="cv"></canvas></div>
        <p class="note">赤い丸を盤の四隅（外枠の角）に合わせて「この四隅で読み直す」を押すと、写真の傾きも補正して読み直します。</p>
        <div class="btns">
          <select id="prof" aria-label="画像の種類">${Object.entries(PROFILES).map(([k, v]) => `<option value="${k}"${p.profile === k ? ' selected' : ''}>${esc(v.name)}</option>`).join('')}</select>
          <button class="b small" id="reread">この四隅で読み直す</button>
        </div>`}
        <div id="alerts"></div>
      </section>
      <section>
        <div id="stage"></div>
        <p class="note">点線のマスは読み取りに自信がないところです。下で置く駒を選び、マスを押して置いていきます（同じ駒をもう一度押すと消えます）。</p>
        <h3>置く駒</h3>
        <div id="tools"></div>
        <h3>持ち駒</h3>
        <div id="hands"></div>
        <h3>手番</h3>
        <div class="btns" id="turnBox" role="radiogroup" aria-label="手番">
          <button class="b small" data-turn="0" role="radio">☗ 先手番（下側）</button>
          <button class="b small" data-turn="1" role="radio">☖ 後手番（上側）</button>
        </div>
        <p class="note" id="turnNote"></p>
        <div class="btns" style="margin:8px 0">
          <button class="b small" id="rot">盤を180度回す</button>
          <button class="b small" id="tsume">詰将棋の形に補う</button>
          <button class="b small" id="clear">盤を空にする</button>
          <button class="b small" id="hirate">平手の初期配置</button>
        </div>
        <div class="field"><label for="sfen">SFEN または BOD（局面図のテキスト）を貼り付けて「反映」</label><textarea id="sfen" rows="3"></textarea>
          <div class="btns"><button class="b small" id="applySfen">反映</button></div></div>
        <div class="btns" style="margin-top:14px">
          <button class="b pri" id="ok">確定して分類する</button>
          ${p ? '<button class="b danger" id="del">削除</button>' : ''}
        </div>
      </section>
    </div></div>`;
  const $ = s => root.querySelector(s);

  // ---- 盤の編集
  const view = new BoardView($('#stage'));
  view.unsure = unsureSq;
  // 置く駒を選んでから、マスを続けて押して置いていく（同じ駒のマスをもう一度押すと消える）
  let tool = null, toolSide = 0, toolPro = false;
  view.onSquare = i => {
    if (tool == null) { toast('下の「置く駒」から駒を選んでください'); return; }
    let v = 0;
    if (tool !== 0) {
      const t = toolPro && promoted(tool) ? promoted(tool) : tool;
      v = toolSide === 0 ? t : -t;
    }
    pos.board[i] = pos.board[i] === v ? 0 : v;
    view.unsure.delete(i);
    refresh();
  };
  function toolsHTML() {
    const pcs = [1, 2, 3, 4, 5, 6, 7, 8];
    const face = t => {
      const tt = toolPro && promoted(t) ? promoted(t) : t;
      return pieceHTML(toolSide === 0 ? tt : -tt);
    };
    return `<div class="btns" style="margin-bottom:6px">
        <button class="b small${toolSide === 0 ? ' pri' : ''}" data-side="0">☗ 先手</button>
        <button class="b small${toolSide === 1 ? ' pri' : ''}" data-side="1">☖ 後手</button>
        <button class="b small${toolPro ? ' pri' : ''}" data-pro="1">成駒</button>
        <button class="b small${tool === 0 ? ' pri' : ''}" data-tool="0">消す</button>
      </div>
      <div class="palette tools">${pcs.map(t => `<button data-tool="${t}" class="${tool === t ? 'on' : ''}" aria-label="${KANJI[t]}">${face(t)}</button>`).join('')}</div>`;
  }
  function renderTools() { $('#tools').innerHTML = toolsHTML(); }
  $('#tools').addEventListener('click', ev => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.side != null) toolSide = +b.dataset.side;
    else if (b.dataset.pro) toolPro = !toolPro;
    else if (b.dataset.tool != null) tool = +b.dataset.tool;
    renderTools();
  });
  view.onHand = () => {};

  function handsHTML() {
    return [1, 0].map(side => `<div class="sub">${side === 0 ? '☗ 先手' : '☖ 後手'}${unsureHand.some(u => u.startsWith(`hand:${side}:`)) ? ' <span style="color:var(--warn)">（要確認）</span>' : ''}</div>
      <div class="hed">${HAND_ORDER.map(t => `<div><span>${KANJI[t]}</span><span class="cnt"><button data-h="${side}:${t}:-1" aria-label="${KANJI[t]}を減らす">−</button><strong>${pos.hands[side][t]}</strong><button data-h="${side}:${t}:1" aria-label="${KANJI[t]}を増やす">＋</button></span></div>`).join('')}</div>`).join('');
  }
  $('#hands').addEventListener('click', e => {
    const b = e.target.closest('[data-h]'); if (!b) return;
    const [side, t, d] = b.dataset.h.split(':').map(Number);
    pos.hands[side][t] = Math.max(0, Math.min(TOTAL[t], pos.hands[side][t] + d));
    const k = unsureHand.indexOf(`hand:${side}:${t}`); if (k >= 0) unsureHand.splice(k, 1); // 触ったところは確認済み
    refresh();
  });

  function refresh() {
    view.set(pos);
    $('#hands').innerHTML = handsHTML();
    root.querySelectorAll('[data-turn]').forEach(b => {
      const on = turnChosen && +b.dataset.turn === pos.turn;
      b.classList.toggle('pri', on); b.setAttribute('aria-checked', on);
    });
    $('#turnNote').innerHTML = turnChosen
      ? (p && p.readInfo && p.readInfo.turnHow ? `画像から判定: ${esc(p.readInfo.turnHow)}` : '')
      : '<span style="color:var(--shu);font-weight:700">この画像からは手番が分かりません。どちらの手番か選んでください</span>';
    $('#sfen').value = pos.toSFEN();
    const errs = pos.validate();
    // 駒数の確認は、読み取り時の結果ではなく今の盤面で毎回計算する（直したところはすぐ消える）
    const probs = [];
    if (p && p.readInfo && p.readInfo.handsAuto) {
      const cnt = {};
      for (const v of pos.board) if (v) { const t = base(Math.abs(v)); cnt[t] = (cnt[t] || 0) + 1; }
      const short = [];
      for (let t = 1; t <= 7; t++) {
        const n = (cnt[t] || 0) + pos.hands[0][t] + pos.hands[1][t];
        if (n < TOTAL[t]) short.push(`${KANJI[t]}${TOTAL[t] - n}`);
      }
      if (short.length) probs.push(`足りない駒があります（${short.join('・')}枚）。盤上の駒か持ち駒を確かめてください。詰将棋で後手の持ち駒が「残り全部」なら「詰将棋の形に補う」を押してください`);
    }
    const notes = [];
    if (p && p.readInfo && !p.readInfo.found) notes.push('<div class="alert">盤を自動で見つけられませんでした。四隅を合わせて読み直してください。</div>');
    if (p && p.status === 'error' && p.error) notes.push(`<div class="alert err">${esc(p.error)}</div>`);
    if (view.unsure.size > 30) notes.push(`<div class="alert err">読み違いがとても多いようです。上の「画像の種類」が合っているか確かめて、違っていれば選び直してください（選ぶと読み直します）。今の種類: ${esc((PROFILES[p && p.profile] || {}).name || '')}</div>`);
    if (view.unsure.size || unsureHand.length) notes.push(`<div class="alert">自信のないところが${view.unsure.size + unsureHand.length}か所あります（点線・要確認）。確かめてから確定してください。</div>`);
    for (const e of errs) notes.push(`<div class="alert err">${esc(e)}</div>`);
    if (!errs.length) for (const e of probs) notes.push(`<div class="alert">${esc(e)}</div>`);
    if (p && p.readInfo && !p.readInfo.handsAuto && !manual) notes.push('<div class="alert">この種類の画像では持ち駒を自動で読めません。持ち駒を入力してください。</div>');
    $('#alerts').innerHTML = notes.join('');
    $('#ok').disabled = errs.length > 0 || !turnChosen;
    $('#ok').textContent = turnChosen ? '確定して分類する' : '手番を選ぶと確定できます';
  }

  $('#turnBox').addEventListener('click', ev => {
    const b = ev.target.closest('[data-turn]'); if (!b) return;
    pos.turn = +b.dataset.turn; turnChosen = true; refresh();
  });
  // 詰将棋の本などでよくある「攻め方の玉がない」形を補う:
  // 攻め方の玉を遠くの安全なマスに置き、残りの駒をすべて玉方の持ち駒にする
  $('#tsume').addEventListener('click', () => {
    const attacker = pos.turn, defender = 1 - attacker;
    const sgn = attacker === 0 ? 1 : -1;
    let hasKing = false;
    for (let i = 0; i < 81; i++) if (pos.board[i] === sgn * 8) hasKing = true;
    if (!hasKing) {
      const cand = attacker === 0 ? [80, 72, 79, 73, 76] : [0, 8, 1, 7, 4];
      for (const i of cand) {
        if (pos.board[i]) continue;
        pos.board[i] = sgn * 8;
        if (!pos.isCheck(attacker)) break;
        pos.board[i] = 0;
      }
    }
    const used = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
    for (let i = 0; i < 81; i++) { const v = Math.abs(pos.board[i]); if (v && v !== 8) used[base(v)]++; }
    for (let t = 1; t <= 7; t++) used[t] += pos.hands[attacker][t];
    for (let t = 1; t <= 7; t++) pos.hands[defender][t] = Math.max(0, TOTAL[t] - used[t]);
    toast(hasKing ? '残りの駒を玉方の持ち駒にしました' : '攻め方の玉を置き、残りの駒を玉方の持ち駒にしました');
    refresh();
  });
  $('#rot').addEventListener('click', () => {
    const q = new Position();
    for (let i = 0; i < 81; i++) q.board[80 - i] = -pos.board[i];
    q.hands[0].set(pos.hands[1]); q.hands[1].set(pos.hands[0]); q.turn = 1 - pos.turn;
    pos = q; view.unsure = new Set([...view.unsure].map(i => 80 - i)); refresh();
  });
  $('#clear').addEventListener('click', () => { pos = Position.fromSFEN('4k4/9/9/9/9/9/9/9/4K4 b - 1'); view.unsure.clear(); refresh(); });
  $('#applySfen').addEventListener('click', () => {
    const txt = $('#sfen').value;
    try {
      const isBOD = /[|｜]/.test(txt) && /[一二三四五六七八九]/.test(txt);
      pos = isBOD ? Position.fromBOD(txt) : Position.fromSFEN(txt);
      if (isBOD) turnChosen = true;
      view.unsure.clear(); unsureHand.length = 0; refresh(); toast('反映しました');
    } catch (e) { toast(e.message); }
  });
  $('#hirate').addEventListener('click', () => { pos = Position.fromSFEN('startpos'); view.unsure.clear(); unsureHand.length = 0; refresh(); });
  $('#ok').addEventListener('click', async () => {
    $('#ok').disabled = true;
    if (!p) { const np = await addManual(pos.toSFEN()); toast('解析を始めました'); goto(`#p/${np.id}`); return; }
    const n = await confirm(p.id, pos.toSFEN(), quad);
    toast(n ? `確定しました（駒の手本を${n}個覚えました）` : '確定しました。解析を始めます');
    goto('#inbox');
  });
  if (p) {
    let arm = 0;
    $('#del').addEventListener('click', async e => {
      if (!arm || Date.now() - arm > 4000) { arm = Date.now(); e.target.textContent = 'もう一度押すと削除'; return; }
      await store.del('positions', p.id); if (p.imageId) await store.del('images', p.imageId);
      toast('削除しました'); goto('#inbox');
    });
  }

  // ---- 画像と四隅
  if (!manual) {
    const url = await imageURL(p.imageId);
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => {});
    const cv = $('#cv'), box = $('#imgbox');
    const scale = await imageScale(p.imageId, img);  // 読み取り時の縮小率
    cv.width = img.naturalWidth; cv.height = img.naturalHeight;
    const ctx = cv.getContext('2d');
    const handles = [0, 1, 2, 3].map(() => { const h = document.createElement('div'); h.className = 'handle'; box.appendChild(h); return h; });
    const draw = () => {
      ctx.drawImage(img, 0, 0);
      if (!quad) return;
      ctx.strokeStyle = '#c8281a'; ctx.lineWidth = Math.max(3, cv.width / 200);
      ctx.beginPath();
      quad.forEach(([x, y], k) => { const X = x / scale, Y = y / scale; k ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); });
      ctx.closePath(); ctx.stroke();
      // 罫線の目安
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(200,40,26,.55)';
      for (let k = 1; k < 9; k++) {
        const a = lerp(quad[0], quad[1], k / 9), b = lerp(quad[3], quad[2], k / 9), c = lerp(quad[0], quad[3], k / 9), d = lerp(quad[1], quad[2], k / 9);
        ctx.beginPath(); ctx.moveTo(a[0] / scale, a[1] / scale); ctx.lineTo(b[0] / scale, b[1] / scale); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(c[0] / scale, c[1] / scale); ctx.lineTo(d[0] / scale, d[1] / scale); ctx.stroke();
      }
      const r = cv.getBoundingClientRect(), k2 = r.width / cv.width;
      handles.forEach((h, k) => { h.style.left = quad[k][0] / scale * k2 + 'px'; h.style.top = quad[k][1] / scale * k2 + 'px'; });
    };
    if (!quad) { const s = Math.min(img.naturalWidth, img.naturalHeight) * 0.8 * scale; const cx = img.naturalWidth * scale / 2, cy = img.naturalHeight * scale / 2; quad = [[cx - s / 2, cy - s / 2], [cx + s / 2, cy - s / 2], [cx + s / 2, cy + s / 2], [cx - s / 2, cy + s / 2]]; }
    handles.forEach((h, k) => {
      h.addEventListener('pointerdown', e => {
        h.setPointerCapture(e.pointerId);
        const move = ev => {
          const r = cv.getBoundingClientRect(), k2 = cv.width / r.width;
          quad[k] = [Math.max(0, Math.min(cv.width, (ev.clientX - r.left) * k2)) * scale, Math.max(0, Math.min(cv.height, (ev.clientY - r.top) * k2)) * scale];
          draw();
        };
        const up = () => { h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); };
        h.addEventListener('pointermove', move); h.addEventListener('pointerup', up);
      });
    });
    new ResizeObserver(draw).observe(cv);
    draw();
    const reread = async (opts) => {
      $('#reread').disabled = true; toast('読み直しています');
      const r = await readOne(p.id, { keepReview: true, ...opts });
      p = await store.get('positions', p.id);
      if (r) {
        pos = Position.fromSFEN(r.sfen);
        turnChosen = r.turnKnown;
        quad = r.quad.map(q => [...q]);
        view.unsure = new Set(r.unsure.filter(u => u.startsWith('sq:')).map(u => +u.slice(3)));
        unsureHand.length = 0; unsureHand.push(...r.unsure.filter(u => u.startsWith('hand:')));
      }
      $('#reread').disabled = false; draw(); refresh();
    };
    $('#reread').addEventListener('click', () => reread({ quad: quad.map(q => [...q]) }));
    $('#prof').addEventListener('change', e => reread({ profile: e.target.value }));
  }
  renderTools();
  refresh();
}

const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

async function imageScale(imageId, img) {
  // reader の loadImage と同じ規則（長辺1800pxまで縮小）
  const mx = Math.max(img.naturalWidth, img.naturalHeight);
  return Math.min(1, 1800 / mx);
}
