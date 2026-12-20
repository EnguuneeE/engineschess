import {
  WHITE, BLACK, EMPTY, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING,
  moveFrom, moveTo, moveCaptured, movePromo, moveFlags, FLAG_EP, moveToUci,
} from './constants.js';
import { eb2Evaluate } from './eb2_eval.js';
import { SharedTT, see } from './apex_search.js';
import { probeBook } from './book.js';

const INF = 100000;
const MATE_SCORE = 90000;
const MATE_THRESHOLD = 85000;

const TT_EXACT = 1;
const TT_LOWER = 2;
const TT_UPPER = 3;

const MVV_VICTIM = [0, 100, 320, 330, 500, 900, 20000];
const LMP_BASE = [0, 4, 8, 13, 20, 28];
const FUTILITY_MARGIN = [0, 110, 210, 320, 440];

// Tuned Stockfish-inspired Logarithmic LMR Table
const LMR_TABLE = Array.from({ length: 64 }, () => new Int8Array(64));
for (let d = 1; d < 64; d++) {
  for (let m = 1; m < 64; m++) {
    LMR_TABLE[d][m] = Math.max(1, Math.floor(0.85 + (Math.log(d) * Math.log(m)) / 2.15));
  }
}

export const EB2_TT_BITS = 22; // 4,194,304 entries (~64 MB lock-free SharedArrayBuffer in Node SMP!)
export const EB2_TT_BYTES = (1 << EB2_TT_BITS) * 16;

// Lazy incremental pick-best move selector (avoids sorting moves that are never searched!)
function pickBestMove(moves, scores, startIdx) {
  let bestIdx = startIdx;
  let bestScore = scores[startIdx];
  const len = moves.length;
  for (let i = startIdx + 1; i < len; i++) {
    if (scores[i] > bestScore) {
      bestScore = scores[i];
      bestIdx = i;
    }
  }
  if (bestIdx !== startIdx) {
    const tm = moves[startIdx]; moves[startIdx] = moves[bestIdx]; moves[bestIdx] = tm;
    const ts = scores[startIdx]; scores[startIdx] = scores[bestIdx]; scores[bestIdx] = ts;
  }
  return moves[startIdx];
}

export class EngineBot2Searcher {
  constructor(sharedTT, stopArr = null, threadId = 0) {
    this.tt = sharedTT || new SharedTT(null, 20);
    this.stopArr = stopArr;
    this.threadId = threadId;

    this.killers = Array.from({ length: 64 }, () => [0, 0]);
    this.history = new Int32Array(16 * 128);
    this.capHistory = new Int32Array(16 * 128 * 8); // [piece][to][victimType]
    this.counterMoves = new Uint32Array(16 * 128);
    // 1-ply Continuation History (hashed into 64K table for speed & low memory)
    this.contHist = new Int32Array(1 << 16);
    this.evalStack = new Int32Array(64);
    this.moveStack = new Uint32Array(64);
    this.pieceStack = new Uint8Array(64);

    // Pre-allocated score scratch per ply to reduce GC allocations!
    this.scoreBufs = Array.from({ length: 64 }, () => new Int32Array(256));

    this.nodes = 0;
    this.deadline = 0;
    this.stopped = false;
    this.bestMove = 0;
    this.bestScore = 0;
    this.completedDepth = 0;
  }

  resetLocal() {
    this.history.fill(0);
    this.capHistory.fill(0);
    this.counterMoves.fill(0);
    this.contHist.fill(0);
    for (let i = 0; i < 64; i++) {
      this.killers[i][0] = 0;
      this.killers[i][1] = 0;
    }
  }

  _checkStop() {
    if ((this.nodes & 1023) === 0) {
      if (this.stopArr && Atomics.load(this.stopArr, 0) !== 0) {
        this.stopped = true;
      } else if (Date.now() >= this.deadline) {
        this.stopped = true;
      }
    }
    return this.stopped;
  }

  _contIdx(prevPiece, prevTo, piece, to) {
    return (((prevPiece << 11) ^ (prevTo << 7) ^ (piece << 4) ^ to) & 0xffff);
  }

  _updateGravity(arr, idx, delta) {
    const c = Math.max(-450, Math.min(450, delta));
    arr[idx] += c - Math.trunc((arr[idx] * Math.abs(c)) / 16384);
  }

  _scoreMoves(board, moves, scores, ttMove, ply) {
    const prevPiece = ply > 0 ? this.pieceStack[ply - 1] : 0;
    const prevTo = ply > 0 ? moveTo(this.moveStack[ply - 1]) : 0;
    const cm = prevPiece ? this.counterMoves[(prevPiece << 7) | prevTo] : 0;
    const k0 = ply < 64 ? this.killers[ply][0] : 0;
    const k1 = ply < 64 ? this.killers[ply][1] : 0;

    const len = moves.length;
    for (let i = 0; i < len; i++) {
      const m = moves[i];
      if (m === ttMove) {
        scores[i] = 30000000;
        continue;
      }
      const promo = movePromo(m);
      const cap = moveCaptured(m);
      const piece = board.board[moveFrom(m)];
      const to = moveTo(m);

      if (promo) {
        scores[i] = 20000000 + MVV_VICTIM[promo] * 10;
      } else if (cap !== EMPTY) {
        const s = see(board, m);
        const vType = cap & 7;
        const ch = this.capHistory[(((piece << 7) | to) << 3) | vType];
        if (s >= 0) {
          scores[i] = 12000000 + MVV_VICTIM[vType] * 10 - (piece & 7) + (ch >> 3);
        } else {
          scores[i] = -6000000 + s + (ch >> 4);
        }
      } else if (m === k0) {
        scores[i] = 9500000;
      } else if (m === k1) {
        scores[i] = 9000000;
      } else if (m === cm) {
        scores[i] = 8500000;
      } else {
        let h = this.history[(piece << 7) | to];
        if (prevPiece) h += this.contHist[this._contIdx(prevPiece, prevTo, piece, to)];
        scores[i] = h;
      }
    }
  }

  _hasNonPawnMaterial(board) {
    const us = board.turn;
    const b = board.board;
    for (let r = 0; r < 8; r++) {
      const base = r << 4;
      for (let f = 0; f < 8; f++) {
        const p = b[base | f];
        if (p !== EMPTY && (p & 8) === us) {
          const t = p & 7;
          if (t !== PAWN && t !== KING) return true;
        }
      }
    }
    return false;
  }

  _quiesce(board, alpha, beta, qPly) {
    this.nodes++;
    if (this._checkStop()) return 0;

    const standPat = eb2Evaluate(board, alpha, beta);
    if (standPat >= beta) return beta;
    if (qPly >= 12) return standPat;
    if (standPat > alpha) alpha = standPat;

    const captures = board.generatePseudoLegalMoves(true);
    const len = captures.length;
    if (len === 0) return alpha;

    const scores = this.scoreBufs[Math.min(63, 48 + qPly)];
    for (let i = 0; i < len; i++) {
      const m = captures[i];
      const cap = moveCaptured(m);
      const promo = movePromo(m);
      scores[i] = (promo ? MVV_VICTIM[promo] * 12 : 0) + (cap ? MVV_VICTIM[cap & 7] * 10 - (board.board[moveFrom(m)] & 7) : 0);
    }

    for (let i = 0; i < len; i++) {
      const m = pickBestMove(captures, scores, i);
      const cap = moveCaptured(m);
      const promo = movePromo(m);

      // Delta pruning
      if (!promo && cap !== EMPTY && standPat + MVV_VICTIM[cap & 7] + 185 < alpha) {
        continue;
      }
      // SEE pruning in quiescence
      if (!promo && see(board, m) < 0) {
        continue;
      }

      if (!board.makeMove(m, false)) continue;
      const score = -this._quiesce(board, -beta, -alpha, qPly + 1);
      board.unmakeMove(false);

      if (this.stopped) return 0;
      if (score >= beta) return beta;
      if (score > alpha) alpha = score;
    }
    return alpha;
  }

  _negamax(board, depth, alpha, beta, ply, allowNull, excludedMove = 0) {
    this.nodes++;
    if (this._checkStop()) return 0;
    if (ply >= 62) return eb2Evaluate(board, alpha, beta);

    if (ply > 0 && !excludedMove) {
      if (board.halfMoveClock >= 100 || board.isDrawByRepetitionInSearch()) {
        return 0;
      }
      const rAlpha = Math.max(alpha, -MATE_SCORE + ply);
      const rBeta = Math.min(beta, MATE_SCORE - ply - 1);
      if (rAlpha >= rBeta) return rAlpha;
    }

    const isPV = (beta - alpha) > 1;
    const inCheck = board.inCheck();

    if (inCheck && ply < 32) {
      depth++;
    }

    if (depth <= 0) {
      return this._quiesce(board, alpha, beta, 0);
    }

    const origAlpha = alpha;
    let ttMove = 0;
    let ttEntry = null;
    let ttScore = -INF;

    if (!excludedMove) {
      ttEntry = this.tt.probe(board.hashHi, board.hashLo);
      if (ttEntry) {
        ttMove = ttEntry.move;
        ttScore = ttEntry.score;
        if (ttScore > MATE_THRESHOLD) ttScore -= ply;
        else if (ttScore < -MATE_THRESHOLD) ttScore += ply;

        if (!isPV && ttEntry.depth >= depth && ply > 0) {
          if (ttEntry.flag === TT_EXACT) return ttScore;
          if (ttEntry.flag === TT_LOWER && ttScore >= beta) return ttScore;
          if (ttEntry.flag === TT_UPPER && ttScore <= alpha) return ttScore;
        }
      }
    }

    let staticEval = -INF;
    let improving = false;

    if (!inCheck) {
      staticEval = eb2Evaluate(board, alpha - 380, beta + 520);
      this.evalStack[ply] = staticEval;
      improving = ply >= 2 && staticEval > this.evalStack[ply - 2];

      if (!excludedMove) {
        // Reverse Futility Pruning (modulated by `improving`!)
        if (!isPV && depth <= 7 && Math.abs(beta) < MATE_THRESHOLD) {
          const margin = 75 * (depth - (improving ? 1 : 0));
          if (staticEval - margin >= beta) {
            return staticEval;
          }
        }

        // Razoring
        if (!isPV && depth <= 2 && Math.abs(alpha) < MATE_THRESHOLD) {
          if (staticEval + 230 * depth < alpha) {
            const qScore = this._quiesce(board, alpha, beta, 0);
            if (qScore <= alpha) return qScore;
          }
        }

        // Adaptive Null-Move Pruning
        if (
          allowNull &&
          !isPV &&
          depth >= 3 &&
          ply > 0 &&
          staticEval >= beta &&
          Math.abs(beta) < MATE_THRESHOLD &&
          this._hasNonPawnMaterial(board)
        ) {
          const R = 3 + (depth >> 2) + Math.min(3, Math.floor((staticEval - beta) / 180));
          this.moveStack[ply] = 0;
          this.pieceStack[ply] = 0;
          board.makeNullMove();
          const nullScore = -this._negamax(board, depth - 1 - R, -beta, -beta + 1, ply + 1, false, 0);
          board.unmakeNullMove();
          if (this.stopped) return 0;
          if (nullScore >= beta && nullScore < MATE_THRESHOLD) {
            return beta;
          }
        }

        // ProbCut (Stockfish-style shallow tactical beta cutoff!)
        if (!isPV && depth >= 5 && Math.abs(beta) < MATE_THRESHOLD) {
          const pcBeta = beta + 200;
          const pcDepth = depth - 4;
          const caps = board.generatePseudoLegalMoves(true);
          for (let i = 0; i < caps.length; i++) {
            const cm = caps[i];
            if (see(board, cm) < pcBeta - staticEval) continue;
            if (!board.makeMove(cm, false)) continue;
            let pcScore = -this._quiesce(board, -pcBeta, -pcBeta + 1, 0);
            if (pcScore >= pcBeta && !this.stopped) {
              pcScore = -this._negamax(board, pcDepth, -pcBeta, -pcBeta + 1, ply + 1, true, 0);
            }
            board.unmakeMove(false);
            if (this.stopped) return 0;
            if (pcScore >= pcBeta) return pcScore;
          }
        }
      }
    } else {
      this.evalStack[ply] = -INF;
    }

    // Internal Iterative Reductions (IIR)
    if (depth >= 4 && !ttMove && !excludedMove) {
      depth--;
    }

    const moves = board.generatePseudoLegalMoves(false);
    const scores = this.scoreBufs[ply];
    this._scoreMoves(board, moves, scores, ttMove, ply);

    let bestScore = -INF;
    let bestMove = 0;
    let legalCount = 0;
    const quietsTried = [];
    const capsTried = [];

    const prevPiece = ply > 0 ? this.pieceStack[ply - 1] : 0;
    const prevTo = ply > 0 ? moveTo(this.moveStack[ply - 1]) : 0;

    for (let i = 0; i < moves.length; i++) {
      const m = pickBestMove(moves, scores, i);
      if (m === excludedMove) continue;

      const movingPiece = board.board[moveFrom(m)];
      const toSq = moveTo(m);
      const cap = moveCaptured(m);
      const promo = movePromo(m);
      const isTactical = cap !== EMPTY || promo !== 0;

      // Pruning in non-PV nodes (when we already have a legal non-mated move)
      if (!isPV && !inCheck && legalCount > 0 && bestScore > -MATE_THRESHOLD) {
        if (!isTactical) {
          // Late Move Pruning (modulated by `improving`)
          if (depth <= 5) {
            const lmpLimit = improving ? LMP_BASE[depth] : (LMP_BASE[depth] >> 1) + 2;
            if (legalCount >= lmpLimit) continue;
          }
          // Futility Pruning
          if (depth <= 4 && staticEval + FUTILITY_MARGIN[depth] <= alpha) {
            continue;
          }
          // Main-search SEE pruning for bad quiet moves
          if (depth <= 5 && see(board, m) < -45 * depth * depth) {
            continue;
          }
        } else if (!promo && depth <= 5 && see(board, m) < -95 * depth) {
          // Main-search SEE pruning for bad captures
          continue;
        }
      }

      // Singular Extensions (Stockfish's crown-jewel tactical search booster!)
      let ext = 0;
      if (
        ply > 0 &&
        depth >= 7 &&
        m === ttMove &&
        !excludedMove &&
        ttEntry &&
        ttEntry.depth >= depth - 3 &&
        ttEntry.flag !== TT_UPPER &&
        Math.abs(ttScore) < MATE_THRESHOLD
      ) {
        const sBeta = Math.max(-MATE_THRESHOLD, ttScore - 2 * depth);
        const sDepth = (depth - 1) >> 1;
        const sScore = this._negamax(board, sDepth, sBeta - 1, sBeta, ply, false, m);
        if (this.stopped) return 0;
        if (sScore < sBeta) {
          ext = (!isPV && sScore < sBeta - 80 && ply < 24) ? 2 : 1;
        } else if (sBeta >= beta) {
          // Multi-cut pruning!
          return sBeta;
        }
      }

      if (!board.makeMove(m, false)) continue;
      legalCount++;

      this.moveStack[ply] = m;
      this.pieceStack[ply] = movingPiece;

      const givesCheck = board.inCheck();

      // Passed pawn pushed to 7th rank extension
      if (ext === 0 && (movingPiece & 7) === PAWN && ply < 26) {
        const r = toSq >> 4;
        if (r === 1 || r === 6) ext = 1;
      }

      const newDepth = depth - 1 + ext;
      let score;

      if (legalCount === 1) {
        score = -this._negamax(board, newDepth, -beta, -alpha, ply + 1, true, 0);
      } else {
        // Tuned Logarithmic Late Move Reductions (LMR)
        let R = 0;
        if (depth >= 3 && legalCount >= 3 && !inCheck && !isTactical && !givesCheck) {
          R = LMR_TABLE[Math.min(63, depth)][Math.min(63, legalCount)];
          if (!isPV) R++;
          if (!improving) R++;
          let h = this.history[(movingPiece << 7) | toSq];
          if (prevPiece) h += this.contHist[this._contIdx(prevPiece, prevTo, movingPiece, toSq)];
          if (h > 5000) R = Math.max(0, R - 1);
          else if (h < -5000) R++;
          R = Math.max(0, Math.min(newDepth - 1, R));
        }

        // PVS zero-window scout
        score = -this._negamax(board, newDepth - R, -alpha - 1, -alpha, ply + 1, true, 0);

        if (score > alpha && R > 0 && !this.stopped) {
          score = -this._negamax(board, newDepth, -alpha - 1, -alpha, ply + 1, true, 0);
        }
        if (score > alpha && score < beta && !this.stopped) {
          score = -this._negamax(board, newDepth, -beta, -alpha, ply + 1, true, 0);
        }
      }

      board.unmakeMove(false);
      if (this.stopped) return 0;

      if (score > bestScore) {
        bestScore = score;
        bestMove = m;
        if (score > alpha) {
          alpha = score;
          if (alpha >= beta) {
            const bonus = depth * depth + depth * 2;
            if (!isTactical) {
              if (ply < 64 && this.killers[ply][0] !== m) {
                this.killers[ply][1] = this.killers[ply][0];
                this.killers[ply][0] = m;
              }
              if (prevPiece) {
                this.counterMoves[(prevPiece << 7) | prevTo] = m;
                this._updateGravity(this.contHist, this._contIdx(prevPiece, prevTo, movingPiece, toSq), bonus);
              }
              this._updateGravity(this.history, (movingPiece << 7) | toSq, bonus);
              for (let q = 0; q < quietsTried.length; q++) {
                const qp = quietsTried[q].p, qt = quietsTried[q].t;
                this._updateGravity(this.history, (qp << 7) | qt, -bonus);
                if (prevPiece) {
                  this._updateGravity(this.contHist, this._contIdx(prevPiece, prevTo, qp, qt), -bonus);
                }
              }
            } else if (cap !== EMPTY) {
              this._updateGravity(this.capHistory, (((movingPiece << 7) | toSq) << 3) | (cap & 7), bonus);
              for (let c = 0; c < capsTried.length; c++) {
                const ce = capsTried[c];
                this._updateGravity(this.capHistory, (((ce.p << 7) | ce.t) << 3) | ce.v, -bonus);
              }
            }
            break;
          }
        }
      }

      if (!isTactical) {
        quietsTried.push({ p: movingPiece, t: toSq });
      } else if (cap !== EMPTY) {
        capsTried.push({ p: movingPiece, t: toSq, v: cap & 7 });
      }
    }

    if (legalCount === 0) {
      return excludedMove ? alpha : (inCheck ? -MATE_SCORE + ply : 0);
    }

    if (!excludedMove) {
      let storeScore = bestScore;
      if (storeScore > MATE_THRESHOLD) storeScore += ply;
      else if (storeScore < -MATE_THRESHOLD) storeScore -= ply;

      let flag = TT_EXACT;
      if (bestScore <= origAlpha) flag = TT_UPPER;
      else if (bestScore >= beta) flag = TT_LOWER;

      this.tt.store(board.hashHi, board.hashLo, depth, storeScore, flag, bestMove);
    }

    return bestScore;
  }

  _extractPV(board, maxLen = 10) {
    const pv = [];
    const seen = new Set();
    let count = 0;
    while (count < maxLen) {
      const key = `${board.hashHi}_${board.hashLo}`;
      if (seen.has(key)) break;
      seen.add(key);
      const entry = this.tt.probe(board.hashHi, board.hashLo);
      if (!entry || !entry.move) break;
      const legal = board.generateLegalMoves();
      if (!legal.includes(entry.move)) break;
      pv.push(moveToUci(entry.move));
      board.makeMove(entry.move, false);
      count++;
    }
    while (count > 0) {
      board.unmakeMove(false);
      count--;
    }
    return pv;
  }

  search(board, { maxTimeMs = 1600, maxDepth = 32, useBook = true } = {}) {
    const startTime = Date.now();
    this.deadline = startTime + maxTimeMs;
    this.nodes = 0;
    this.stopped = false;
    this.completedDepth = 0;

    // Gentle history decay between moves
    for (let i = 0; i < this.history.length; i++) this.history[i] >>= 2;
    for (let i = 0; i < this.contHist.length; i++) this.contHist[i] >>= 2;

    const legalMoves = board.generateLegalMoves();
    if (legalMoves.length === 0) {
      return { move: 0, uci: null, scoreCp: 0, mateIn: null, depth: 0, nodes: 0, timeMs: 0, pv: [] };
    }
    if (legalMoves.length === 1) {
      const only = legalMoves[0];
      return {
        move: only, uci: moveToUci(only), scoreCp: eb2Evaluate(board), mateIn: null,
        depth: 1, nodes: 1, timeMs: 1, pv: [moveToUci(only)],
      };
    }

    if (useBook && this.threadId === 0) {
      const bookMove = probeBook(board, 16);
      if (bookMove) {
        return {
          move: bookMove, uci: moveToUci(bookMove), scoreCp: eb2Evaluate(board), mateIn: null,
          depth: 0, nodes: 1, timeMs: 1, pv: [moveToUci(bookMove)], fromBook: true,
        };
      }
    }

    let bestMove = legalMoves[0];
    let bestScore = -INF;

    const startDepth = 1 + (this.threadId % 2);
    const depthStep = this.threadId > 0 && (this.threadId % 3 === 0) ? 2 : 1;

    for (let depth = startDepth; depth <= maxDepth; depth += depthStep) {
      let alpha = -INF;
      let beta = INF;
      let delta = 22;

      if (depth >= 5 && Math.abs(bestScore) < MATE_THRESHOLD) {
        alpha = bestScore - delta;
        beta = bestScore + delta;
      }

      let iterScore = bestScore;
      let iterBest = bestMove;

      while (true) {
        const ordered = [...legalMoves];
        const scores = this.scoreBufs[0];
        this._scoreMoves(board, ordered, scores, bestMove, 0);

        let localAlpha = alpha;
        let localBestScore = -INF;
        let localBestMove = ordered[0];

        for (let i = 0; i < ordered.length; i++) {
          const m = pickBestMove(ordered, scores, i);
          const p = board.board[moveFrom(m)];
          this.moveStack[0] = m;
          this.pieceStack[0] = p;
          board.makeMove(m, false);

          let score;
          if (i === 0) {
            score = -this._negamax(board, depth - 1, -beta, -localAlpha, 1, true, 0);
          } else {
            score = -this._negamax(board, depth - 1, -localAlpha - 1, -localAlpha, 1, true, 0);
            if (score > localAlpha && score < beta && !this.stopped) {
              score = -this._negamax(board, depth - 1, -beta, -localAlpha, 1, true, 0);
            }
          }

          board.unmakeMove(false);
          if (this.stopped && depth > 1) break;

          if (score > localBestScore) {
            localBestScore = score;
            localBestMove = m;
            if (score > localAlpha) localAlpha = score;
          }
          if (localAlpha >= beta) break;
        }

        if (this.stopped && depth > 1) break;

        iterScore = localBestScore;
        iterBest = localBestMove;

        if (iterScore <= alpha) {
          alpha = Math.max(-INF, alpha - delta);
          delta = Math.min(INF, delta * 2);
        } else if (iterScore >= beta) {
          beta = Math.min(INF, beta + delta);
          delta = Math.min(INF, delta * 2);
        } else {
          break;
        }
      }

      if (this.stopped && depth > 1) break;

      bestMove = iterBest;
      bestScore = iterScore;
      this.bestMove = bestMove;
      this.bestScore = bestScore;
      this.completedDepth = depth;
      this.tt.store(board.hashHi, board.hashLo, depth, bestScore, TT_EXACT, bestMove);

      if (Math.abs(bestScore) > MATE_THRESHOLD) break;
      if (this.threadId === 0 && Date.now() - startTime > maxTimeMs * 0.56) break;
    }

    const elapsed = Math.max(1, Date.now() - startTime);
    const pv = this._extractPV(board, 8);
    if (pv.length === 0) pv.push(moveToUci(bestMove));

    const mateIn = Math.abs(bestScore) >= MATE_THRESHOLD
      ? (bestScore > 0 ? Math.max(1, Math.ceil((MATE_SCORE - bestScore) / 2)) : -Math.max(1, Math.ceil((MATE_SCORE + bestScore) / 2)))
      : null;

    return {
      move: bestMove,
      uci: moveToUci(bestMove),
      scoreCp: bestScore,
      mateIn,
      depth: this.completedDepth,
      nodes: this.nodes,
      timeMs: elapsed,
      nps: Math.round((this.nodes * 1000) / elapsed),
      pv,
      fromBook: false,
    };
  }
}
