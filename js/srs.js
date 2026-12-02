// 復習の間隔（Leitner 方式）: box 0〜5、正解で1つ上がり、間違えると1に戻る
export const INT = [0, 1, 3, 7, 14, 30];
const DAY = 864e5;

export function next(p, ok) {
  const box = ok ? Math.min((p.box || 0) + 1, 5) : 1;
  const due = Date.now() + INT[box] * DAY;
  const history = [...(p.history || []), { at: Date.now(), ok }].slice(-50);
  return { box, due, history };
}

export function dueLabel(p) {
  const t = p.due || 0;
  if (t <= Date.now()) return ['今日', 'now'];
  return [`${Math.ceil((t - Date.now()) / DAY)}日後`, ''];
}

export const isDue = p => p.status === 'ready' && (p.due || 0) <= Date.now();
