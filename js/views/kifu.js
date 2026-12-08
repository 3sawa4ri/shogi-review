// 棋譜解析の画面: KIF / CSA を読み込み、つようら王で問題になりそうな局面を拾って問題集に足す
import { onChange } from '../store.js';
import { decodeKifu, parseKifu } from '../kifu.js';
import { scanKifu, kifuJob, KIFU_DEFAULTS } from '../pipeline.js';
import { esc, toast, ls } from '../util.js';

let game = null, gameName = '';

// 進み具合の表示
function jobHTML() {
  const j = kifuJob;
  if (j.running) return `<div class="alert">「${esc(j.name)}」を解析中: ${j.done}／${j.total}局面 <button class="b small" id="kStop">やめる</button></div>`;
  if (j.error) return `<div class="alert err">解析できませんでした: ${esc(j.error)}</div>`;
  if (j.name && j.total) {
    if (j.cancel) return `<div class="alert">「${esc(j.name)}」の解析をやめました</div>`;
    return `<div class="alert">「${esc(j.name)}」から${j.added}局面を拾いました${j.dup ? `（登録済み${j.dup}局面は除外）` : ''}。いま分類しています。問題にならなかった局面は自動で外します${j.dropped ? `（${j.dropped}局面を外しました）` : ''}。<a href="#list?t=${encodeURIComponent('棋譜解析')}">一覧で見る</a></div>`;
  }
  return '';
}

export async function renderKifu(root) {
  const o = { ...KIFU_DEFAULTS, ...JSON.parse(ls.get('kifuOpts', '{}')) };
  const sel = (id, label, opts, v) => `<div class="field"><label for="${id}">${label}</label><select id="${id}">${opts.map(([k, l]) => `<option value="${k}"${String(k) === String(v) ? ' selected' : ''}>${l}</option>`).join('')}</select></div>`;
  const chk = (id, label, v) => `<label class="chk"><input type="checkbox" id="${id}"${v ? ' checked' : ''}> ${label}</label>`;
  root.innerHTML = `<div class="wrap">
    <header class="top"><h1>棋譜から問題をつくる</h1></header>
    <p class="sub">KIF か CSA の棋譜を読み込むと、つようら王が1手ずつ読み、詰み・必至・次の一手・悪手の局面を拾って問題集に足します。足した問題には「棋譜解析」のタグが付きます。</p>
    <div class="btns">
      <label class="b pri"><input type="file" id="kfile" accept=".kif,.kifu,.csa,.txt,text/plain" hidden>棋譜ファイルを選ぶ</label>
    </div>
    <details style="margin-top:10px"><summary class="sub">棋譜の文字を貼り付ける</summary>
      <textarea id="ktext" placeholder="KIF か CSA の棋譜"></textarea>
      <div class="btns" style="margin-top:6px"><button class="b small" id="kread">読み込む</button></div>
    </details>
    <div id="kgame"></div>
    <div id="kjob">${jobHTML()}</div>
    <h2>拾い方</h2>
    ${sel('kside', '拾う手番', [['both', '両方'], ['b', '先手（下手）'], ['w', '後手（上手）']], o.side)}
    ${sel('kms', '1局面を読む時間', [[500, '0.5秒'], [1000, '1秒'], [2000, '2秒'], [3000, '3秒']], o.ms)}
    <div class="chips" style="flex-direction:column;align-items:flex-start;gap:4px">
      ${chk('kmate', '詰み・必至（勝ちが決まる局面）', o.mate)}
      ${chk('knext', '次の一手（最善手だけが抜けて良い局面）', o.next)}
      ${chk('kmiss', '実戦で悪手を指した局面', o.miss)}
    </div>
    ${sel('kloss', '悪手とみなす評価値の下がり方', [[200, '200点以上'], [300, '300点以上'], [500, '500点以上'], [800, '800点以上']], o.lossCp)}
    <p class="note">拾った局面は、ふだんの解析で分類します。どの分類にも当てはまらなかった局面は自動で外します。</p>
  </div>`;
  const $ = s => root.querySelector(s);
  const showGame = () => {
    const el = $('#kgame');
    if (!game) { el.innerHTML = ''; return; }
    const who = [game.info.sente && `先手 ${game.info.sente}`, game.info.gote && `後手 ${game.info.gote}`].filter(Boolean).join('・');
    el.innerHTML = `<div class="card"><strong>${esc(gameName)}</strong><p class="sub">${esc(who)}${who ? '・' : ''}${game.moves.length}手${game.stop ? `（${esc(game.stop)}）` : ''}</p>
      <div class="field"><label for="kname">問題につける棋譜の名前</label><input type="text" id="kname" value="${esc(gameName)}"></div>
      <div class="btns"><button class="b pri" id="kgo"${kifuJob.running ? ' disabled' : ''}>解析を始める</button></div>
      <p class="note">目安: ${game.moves.length}局面 × 読む時間。画面を移っても続きます（アプリを閉じると止まります）。</p></div>`;
    $('#kgo').addEventListener('click', start);
  };
  const load = (text, name) => {
    try { game = parseKifu(text); gameName = name || [game.info.sente, game.info.gote].filter(Boolean).join(' 対 ') || '棋譜'; showGame(); }
    catch (e) { game = null; showGame(); toast(e.message); }
  };
  const opts = () => {
    const v = { side: $('#kside').value, ms: +$('#kms').value, mate: $('#kmate').checked, next: $('#knext').checked, miss: $('#kmiss').checked, lossCp: +$('#kloss').value };
    ls.set('kifuOpts', JSON.stringify(v));
    return v;
  };
  const start = () => {
    const v = opts();
    if (!v.mate && !v.next && !v.miss) { toast('拾う局面を1つ以上選んでください'); return; }
    scanKifu(game, { ...v, name: ($('#kname').value || '').trim() || gameName }).catch(e => toast(e.message));
    toast('解析を始めました');
  };
  $('#kfile').addEventListener('change', async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    load(decodeKifu(await f.arrayBuffer()), f.name.replace(/\.[^.]+$/, ''));
  });
  $('#kread').addEventListener('click', () => load($('#ktext').value, ''));
  for (const id of ['#kside', '#kms', '#kmate', '#knext', '#kmiss', '#kloss']) $(id).addEventListener('change', opts);
  showGame();
  const bindJob = () => { const b = $('#kStop'); if (b) b.addEventListener('click', () => { kifuJob.cancel = true; }); };
  bindJob();
  // 進み具合を描き直す
  const off = onChange(kind => {
    if (kind !== 'kifu' && kind !== 'positions') return;
    const el = $('#kjob'); if (!el) return;
    el.innerHTML = jobHTML(); bindJob();
    const go = $('#kgo'); if (go) go.disabled = kifuJob.running;
  });
  return off;
}
