// 詰将棋ソルバーを画面とは別のスレッドで動かす（画面が固まらないように）
import { solve, solveDefense, solveDefenseDeep, solveDeep } from './tsume.js';

self.onmessage = e => {
  const { id, sfen, maxPly, timeLimitSec, mode, prevTo } = e.data;
  try {
    const result = mode === 'defense' ? solveDefense(sfen, maxPly, timeLimitSec, prevTo)
      : mode === 'defenseDeep' ? solveDefenseDeep(sfen, maxPly, timeLimitSec, prevTo)
      : mode === 'deep' ? solveDeep(sfen, maxPly, timeLimitSec) : solve(sfen, maxPly, timeLimitSec);
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: err.message || String(err) });
  }
};
