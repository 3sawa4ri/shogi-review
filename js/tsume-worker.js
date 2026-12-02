// 詰将棋ソルバーを画面とは別のスレッドで動かす（画面が固まらないように）
import { solve } from './tsume.js';

self.onmessage = e => {
  const { id, sfen, maxPly, timeLimitSec } = e.data;
  try {
    self.postMessage({ id, result: solve(sfen, maxPly, timeLimitSec) });
  } catch (err) {
    self.postMessage({ id, error: err.message || String(err) });
  }
};
