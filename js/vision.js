// 「勝ちのビジョン」「逆転のビジョン」の分類と、対局形式の出題で使う判定。
//
//   勝ちのビジョン 手番側が優勢で、上位3手の評価値に差がない局面。
//                 つようら王が上位3手のどれかで応じる。500点下げてしまったら不正解。
//   逆転のビジョン 手番側が劣勢で、上位3手の評価値に差がない局面。
//                 つようら王は半分の確率で次善手〜5番目の候補手で応じる。詰まされたら不正解。
//   どちらも、つようら王は「指したあと挑戦者の評価値が目標（最初より+300）に届かない」候補手の中からだけ選ぶ
//   （自滅する手は選ばない）。どの候補手でも目標に届いてしまう＝最善の応手でも防げない局面になったら正解。
import { score } from './engine.js';

export const VISION = {
  win: { category: '勝ちのビジョン', multipv: 3 },
  turn: { category: '逆転のビジョン', multipv: 5 },
};
export const VISION_GOAL = 300;   // 最初の評価値からこれだけ上がれば正解
export const VISION_LOSE = -500;  // 勝ちのビジョン: 最初からこれだけ下がったら不正解
export const VISION_MAX_MOVES = 20; // 1回の挑戦で指せる手数の上限
export const VISION_MS = 1000;    // つようら王が応手を読む時間

// 評価値のリスト（高い順）から、ビジョン系かどうかを決める。当てはまらなければ null
export function visionCheck(sc, c) {
  if (!sc || sc.length < 3) return null;
  if (sc[0] - sc[2] > c.visionGap) return null;
  if (Math.abs(sc[0]) > c.visionMaxAbs) return null;
  if (sc[0] >= c.visionEdge) return { kind: 'win', reason: `手番側が優勢（${sc[0]}点）で、上位3手の差が${sc[0] - sc[2]}点以内です` };
  if (sc[0] <= -c.visionEdge) return { kind: 'turn', reason: `手番側が劣勢（${sc[0]}点）で、上位3手の差が${sc[0] - sc[2]}点以内です` };
  return null;
}

// 解答データ（answer）を作る。lines は classify の lineView 形式（高い順）
export function visionAnswer(kind, view) {
  return { type: 'vision', kind, base: view[0].score, goal: VISION_GOAL, lose: kind === 'win' ? VISION_LOSE : null, lines: view };
}

// つようら王の応手を選ぶ。lines は応手側から見て評価値の高い順、a は解答データ
//   まず、指したあと挑戦者の評価値が目標に届かない候補手（ゲームが続く手）だけに絞る。
//   その中で 勝ち: 上位3手から等しい確率で1つ／逆転: 半分は最善手、残りは次善手〜5番目から1つ
//   どの候補手でも目標に届いてしまうときは null（挑戦者の正解）
export function pickReply(lines, a, rnd = Math.random) {
  const ok = lines.filter(l => -score(l) < a.base + a.goal);
  if (!ok.length) return null;
  if (ok.length < 2) return ok[0];
  if (a.kind === 'win') { const top = ok.slice(0, 3); return top[Math.floor(rnd() * top.length)]; }
  if (rnd() < 0.5) return ok[0];
  const rest = ok.slice(1, 5);
  return rest[Math.floor(rnd() * rest.length)];
}

// 応手のあとの形勢を判定する。reply は選ばれた応手の読み（応手側から見た評価）。
// 'ok'（正解）／'ng'（不正解）／null（続ける）と、挑戦者から見た評価値を返す
export function judge(a, reply) {
  const ev = -score(reply);
  if (ev >= a.base + a.goal) return { result: 'ok', ev };
  if (reply.mate != null && reply.mate > 0) return { result: 'ng', ev, mated: true };
  if (a.lose != null && ev <= a.base + a.lose) return { result: 'ng', ev };
  return { result: null, ev };
}

// 評価値の表示用
export function evText(v) {
  if (Math.abs(v) >= 30000) return v > 0 ? '勝ち確定' : '詰まされる形';
  return (v > 0 ? '+' : '') + Math.round(v);
}
