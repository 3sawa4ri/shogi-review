// 詰将棋ソルバーを画面とは別のスレッドで動かす（画面が固まらないように）
import { ready, solve, solveDefense } from './tsume.js';

self.onmessage = async e => {
  const { id, sfen, maxPly, timeLimitSec, mode, prevTo } = e.data;
  try {
    await ready();
    const result = mode === 'defense' ? solveDefense(sfen, maxPly, timeLimitSec, prevTo) : solve(sfen, maxPly, timeLimitSec);
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: err.message || String(err) });
  }
};
