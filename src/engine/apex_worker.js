import { parentPort, workerData } from 'node:worker_threads';
import { ChessBoard } from './chess.js';
import { ApexSearcher, SharedTT } from './apex_search.js';

const { threadId, ttBuffer, stopBuffer } = workerData;
const tt = new SharedTT(ttBuffer);
const stopArr = new Int32Array(stopBuffer);
const searcher = new ApexSearcher(tt, stopArr, threadId);

parentPort.on('message', (msg) => {
  if (msg.type === 'reset') {
    searcher.resetLocal();
    parentPort.postMessage({ type: 'reset_ok' });
    return;
  }

  if (msg.type === 'search') {
    const board = new ChessBoard(msg.fen || undefined);
    if (Array.isArray(msg.uciMoves) && msg.uciMoves.length > 0 && !msg.fen) {
      for (const uci of msg.uciMoves) {
        const m = board.uciToMove(uci);
        if (m) board.makeMove(m, true);
      }
    }
    tt.age = msg.ttAge || 1;
    const res = searcher.search(board, {
      maxTimeMs: msg.maxTimeMs,
      maxDepth: msg.maxDepth || 28,
      useBook: msg.useBook !== false && threadId === 0,
    });
    parentPort.postMessage({
      type: 'done',
      searchId: msg.searchId,
      threadId,
      ...res,
    });
  }
});
