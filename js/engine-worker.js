// エンジンの探索スレッド（Web Worker）の入口。時計を画面側とそろえてから、エンジン本体の worker.js を読み込む。
//
// エンジンは時刻を performance.timeOrigin + performance.now() で測る。performance.now() は端末が眠っている間は
// 進まないため、アプリを開いたまま端末が眠ると、眠ったあとに作られた Worker の時刻だけが眠っていた時間のぶん先へ進む。
// 開始時刻は画面側、経過時間は Worker 側で測るので、「もう時間切れ」と見なして読みがすぐ終わってしまう。
// どちらも Date.now() と同じ値になるようにして防ぐ（画面側は js/engine.js の useWallClock）。
Object.defineProperty(performance, 'timeOrigin', { configurable: true, get: () => Date.now() - performance.now() });
importScripts('../engine/yaneuraou.tsuyou.worker.js');
