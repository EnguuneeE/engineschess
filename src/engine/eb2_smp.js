import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { ChessBoard } from './chess.js';
import { SharedTT } from './apex_search.js';
import { EB2_TT_BITS, EB2_TT_BYTES } from './eb2_search.js';
import { eb2Evaluate } from './eb2_eval.js';
import { probeBook } from './book.js';
import { moveToUci } from './constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.join(__dirname, 'eb2_worker.js');

export class EngineBot2SMP {
  constructor(numThreads = null) {
    const cpus = os.cpus().length || 4;
    this.numThreads = numThreads || Math.max(2, Math.min(10, Math.floor(cpus / 2)));
    this.ttBuffer = new SharedArrayBuffer(EB2_TT_BYTES);
    this.tt = new SharedTT(this.ttBuffer, EB2_TT_BITS);
    this.stopBuffer = new SharedArrayBuffer(4);
    this.stopArr = new Int32Array(this.stopBuffer);
    this.workers = [];
    this.searchCounter = 0;
    this.started = false;
  }

  start() {
    if (this.started) return;
    this.started = true;
    for (let i = 0; i < this.numThreads; i++) {
      const w = new Worker(WORKER_PATH, {
        workerData: {
          threadId: i,
          ttBuffer: this.ttBuffer,
          stopBuffer: this.stopBuffer,
        },
      });
      this.workers.push(w);
    }
  }

  async reset() {
    this.start();
    this.tt.clear();
    await Promise.all(
      this.workers.map(
        (w) =>
          new Promise((resolve) => {
            const onMsg = (m) => {
              if (m.type === 'reset_ok') {
                w.off('message', onMsg);
                resolve();
              }
            };
            w.on('message', onMsg);
            w.postMessage({ type: 'reset' });
          })
      )
    );
  }

  async search({ fen = null, uciMoves = [], maxTimeMs = 1600, maxDepth = 32, useBook = true } = {}) {
    this.start();

    const board = fen ? new ChessBoard(fen) : new ChessBoard();
    if (!fen && uciMoves.length > 0) {
      for (const uci of uciMoves) {
        const m = board.uciToMove(uci);
        if (m) board.makeMove(m, true);
      }
    }

    if (useBook) {
      const bm = probeBook(board, 16);
      if (bm) {
        return {
          uci: moveToUci(bm),
          scoreCp: eb2Evaluate(board),
          mateIn: null,
          depth: 0,
          nodes: 1,
          nps: 1,
          timeMs: 1,
          threads: this.numThreads,
          pv: [moveToUci(bm)],
          fromBook: true,
        };
      }
    }

    const searchId = ++this.searchCounter;
    this.tt.newSearch();
    Atomics.store(this.stopArr, 0, 0);

    const t0 = Date.now();
    const results = new Array(this.numThreads);

    await new Promise((resolve) => {
      let finished = 0;
      const onDoneMap = this.workers.map((w, idx) => {
        const handler = (msg) => {
          if (msg.type !== 'done' || msg.searchId !== searchId) return;
          w.off('message', handler);
          results[idx] = msg;
          finished++;
          if (idx === 0) Atomics.store(this.stopArr, 0, 1);
          if (finished === this.numThreads) resolve();
        };
        w.on('message', handler);
        return handler;
      });

      for (let i = 0; i < this.numThreads; i++) {
        this.workers[i].postMessage({
          type: 'search',
          searchId,
          fen,
          uciMoves,
          maxTimeMs: i === 0 ? maxTimeMs : maxTimeMs + 120,
          maxDepth,
          ttAge: this.tt.age,
          useBook: false,
        });
      }
    });

    const elapsed = Math.max(1, Date.now() - t0);
    let totalNodes = 0;
    let best = results[0];
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      if (!r) continue;
      totalNodes += r.nodes || 0;
      if (r.uci && (r.depth > best.depth || (r.depth === best.depth && r.mateIn !== null && best.mateIn === null))) {
        best = r;
      }
    }

    return {
      uci: best.uci,
      scoreCp: best.scoreCp,
      mateIn: best.mateIn,
      depth: best.depth,
      nodes: totalNodes,
      nps: Math.round((totalNodes * 1000) / elapsed),
      timeMs: elapsed,
      threads: this.numThreads,
      pv: best.pv || [best.uci],
      fromBook: false,
    };
  }

  shutdown() {
    for (const w of this.workers) {
      w.terminate().catch(() => {});
    }
    this.workers = [];
    this.started = false;
  }
}
