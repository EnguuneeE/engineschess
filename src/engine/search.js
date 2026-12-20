import {
  EMPTY, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING,
  moveFrom, moveTo, moveCaptured, movePromo, moveToUci,
} from './constants.js';
import { evaluate } from './eval.js';
import { probeBook } from './book.js';
import { getLevelById } from './levels.js';

const INF = 100000;
const MATE_SCORE = 90000;
const MATE_THRESHOLD = 85000;

const TT_EXACT = 0;
const TT_LOWER = 1;
const TT_UPPER = 2;

const MVV_LVA_VICTIM = [0, 100, 320, 330, 500, 900, 20000];
const MVV_LVA_ATTACKER = [0, 1, 2, 3, 4, 5, 6];

// Fixed-size Transposition Table using TypedArrays for speed & zero GC pressure
class TranspositionTable {
  constructor(powerOfTwo = 18) {
    this.size = 1 << powerOfTwo; // 262,144 entries
    this.mask = this.size - 1;
    this.keyHi = new Uint32Array(this.size);
    this.keyLo = new Uint32Array(this.size);
    this.score = new Int32Array(this.size);
    this.depth = new Int8Array(this.size);
    this.flag = new Uint8Array(this.size);
    this.move = new Uint32Array(this.size);
    this.age = new Uint8Array(this.size);
    this.currentAge = 1;
  }

  clear() {
    this.age.fill(0);
    this.currentAge = 1;
  }

  newSearch() {
    this.currentAge = (this.currentAge % 250) + 1;
  }

  probe(hi, lo) {
    const idx = lo & this.mask;
    if (this.age[idx] !== 0 && this.keyHi[idx] === hi && this.keyLo[idx] === lo) {
      return {
        score: this.score[idx],
        depth: this.depth[idx],
        flag: this.flag[idx],
        move: this.move[idx],
      };
    }
    return null;
  }

  store(hi, lo, depth, score, flag, move) {
    const idx = lo & this.mask;
    // Replace if empty, old search, or deeper/equal search
    if (
      this.age[idx] === 0 ||
      this.age[idx] !== this.currentAge ||
      depth >= this.depth[idx] ||
      flag === TT_EXACT
    ) {
      this.keyHi[idx] = hi;
      this.keyLo[idx] = lo;
      this.depth[idx] = depth;
      this.score[idx] = score;
      this.flag[idx] = flag;
      if (move !== 0 || this.keyHi[idx] !== hi) {
        this.move[idx] = move;
      }
      this.age[idx] = this.currentAge;
    }
  }
}

export class ChessEngine {
  constructor() {
    this.tt = new TranspositionTable(18);
    this.killers = Array.from({ length: 64 }, () => [0, 0]);
    this.historyTable = new Int32Array(16 * 128);
    this.nodes = 0;
    this.startTime = 0;
    this.deadline = 0;
    this.stopped = false;
    this.config = null;
  }

  reset() {
    this.tt.clear();
    this.historyTable.fill(0);
    for (let i = 0; i < 64; i++) {
      this.killers[i][0] = 0;
      this.killers[i][1] = 0;
    }
  }

  _checkTime() {
    if ((this.nodes & 2047) === 0) {
      if (Date.now() >= this.deadline) {
        this.stopped = true;
      }
    }
    return this.stopped;
  }

  _scoreMove(board, move, ttMove, ply) {
    if (move === ttMove) return 2000000;
    const cap = moveCaptured(move);
    const promo = movePromo(move);
    if (promo) {
      return 1500000 + MVV_LVA_VICTIM[promo];
    }
    if (cap !== EMPTY) {
      const attacker = board.board[moveFrom(move)] & 7;
      const victim = cap & 7;
      return 1000000 + MVV_LVA_VICTIM[victim] * 10 - MVV_LVA_ATTACKER[attacker];
    }
    if (ply < 64) {
      if (move === this.killers[ply][0]) return 900000;
      if (move === this.killers[ply][1]) return 850000;
    }
    const piece = board.board[moveFrom(move)];
    return this.historyTable[(piece << 7) | moveTo(move)];
  }

  _orderMoves(board, moves, ttMove, ply) {
    const len = moves.length;
    const scores = new Int32Array(len);
    for (let i = 0; i < len; i++) {
      scores[i] = this._scoreMove(board, moves[i], ttMove, ply);
    }
    // Simple insertion sort (very fast for typical 25-45 chess moves)
    for (let i = 1; i < len; i++) {
      const m = moves[i];
      const s = scores[i];
      let j = i - 1;
      while (j >= 0 && scores[j] < s) {
        moves[j + 1] = moves[j];
        scores[j + 1] = scores[j];
        j--;
      }
      moves[j + 1] = m;
      scores[j + 1] = s;
    }
    return moves;
  }

  _quiesce(board, alpha, beta, qPly) {
    this.nodes++;
    if (this._checkTime()) return 0;

    const standPat = evaluate(board, this.config.positionalWeight);
    if (standPat >= beta) return beta;
    if (qPly >= this.config.quiescenceDepth) return standPat;
    if (standPat > alpha) alpha = standPat;

    const captures = board.generatePseudoLegalMoves(true);
    if (captures.length === 0) return alpha;

    this._orderMoves(board, captures, 0, 63);

    for (let i = 0; i < captures.length; i++) {
      const m = captures[i];
      // Delta pruning
      const cap = moveCaptured(m);
      const promo = movePromo(m);
      if (!promo && cap !== EMPTY) {
        const gain = MVV_LVA_VICTIM[cap & 7] + 200;
        if (standPat + gain < alpha) continue;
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

  _negamax(board, depth, alpha, beta, ply, allowNull) {
    this.nodes++;
    if (this._checkTime()) return 0;

    // Draw checks inside search
    if (ply > 0) {
      if (board.halfMoveClock >= 100 || board.isDrawByRepetitionInSearch()) {
        return 0;
      }
    }

    const inCheck = board.inCheck();
    // Check extension (limited so search doesn't explode)
    if (inCheck && ply < 18 && this.config.maxDepth >= 4) {
      depth++;
    }

    if (depth <= 0) {
      if (this.config.useQuiescence) {
        return this._quiesce(board, alpha, beta, 0);
      }
      return evaluate(board, this.config.positionalWeight);
    }

    const origAlpha = alpha;
    let ttMove = 0;

    // Transposition Table lookup
    const ttEntry = this.tt.probe(board.hashHi, board.hashLo);
    if (ttEntry) {
      ttMove = ttEntry.move;
      if (ttEntry.depth >= depth && ply > 0) {
        let ttScore = ttEntry.score;
        if (ttScore > MATE_THRESHOLD) ttScore -= ply;
        else if (ttScore < -MATE_THRESHOLD) ttScore += ply;

        if (ttEntry.flag === TT_EXACT) return ttScore;
        if (ttEntry.flag === TT_LOWER && ttScore >= beta) return ttScore;
        if (ttEntry.flag === TT_UPPER && ttScore <= alpha) return ttScore;
      }
    }

    // Null-Move Pruning (enabled for Advanced / Master levels)
    if (
      allowNull &&
      this.config.useNullMove &&
      !inCheck &&
      depth >= 3 &&
      ply > 0 &&
      this._hasNonPawnMaterial(board)
    ) {
      const R = depth >= 6 ? 3 : 2;
      board.makeNullMove();
      const nullScore = -this._negamax(board, depth - 1 - R, -beta, -beta + 1, ply + 1, false);
      board.unmakeNullMove();
      if (this.stopped) return 0;
      if (nullScore >= beta && nullScore < MATE_THRESHOLD) {
        return beta;
      }
    }

    const moves = board.generatePseudoLegalMoves(false);
    this._orderMoves(board, moves, ttMove, ply);

    let bestScore = -INF;
    let bestMove = 0;
    let legalCount = 0;

    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      if (!board.makeMove(m, false)) continue;
      legalCount++;

      let score;
      const isTactical = moveCaptured(m) !== EMPTY || movePromo(m) !== 0;

      if (legalCount === 1) {
        score = -this._negamax(board, depth - 1, -beta, -alpha, ply + 1, true);
      } else {
        // Late Move Reductions (LMR) for quiet late moves
        let reduction = 0;
        if (
          this.config.useLMR &&
          depth >= 3 &&
          legalCount >= 4 &&
          !inCheck &&
          !isTactical &&
          !board.inCheck()
        ) {
          reduction = legalCount >= 10 && depth >= 5 ? 2 : 1;
        }

        // Principal Variation Search (zero-window scout)
        score = -this._negamax(board, depth - 1 - reduction, -alpha - 1, -alpha, ply + 1, true);

        // Re-search at full depth / full window if scout beat alpha
        if (score > alpha && reduction > 0 && !this.stopped) {
          score = -this._negamax(board, depth - 1, -alpha - 1, -alpha, ply + 1, true);
        }
        if (score > alpha && score < beta && !this.stopped) {
          score = -this._negamax(board, depth - 1, -beta, -alpha, ply + 1, true);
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
            if (!isTactical && ply < 64) {
              if (this.killers[ply][0] !== m) {
                this.killers[ply][1] = this.killers[ply][0];
                this.killers[ply][0] = m;
              }
              const piece = board.board[moveFrom(m)];
              const hIdx = (piece << 7) | moveTo(m);
              this.historyTable[hIdx] = Math.min(200000, this.historyTable[hIdx] + depth * depth);
            }
            break;
          }
        }
      }
    }

    if (legalCount === 0) {
      return inCheck ? -MATE_SCORE + ply : 0;
    }

    // Store in TT
    let storeScore = bestScore;
    if (storeScore > MATE_THRESHOLD) storeScore += ply;
    else if (storeScore < -MATE_THRESHOLD) storeScore -= ply;

    let flag = TT_EXACT;
    if (bestScore <= origAlpha) flag = TT_UPPER;
    else if (bestScore >= beta) flag = TT_LOWER;

    this.tt.store(board.hashHi, board.hashLo, depth, storeScore, flag, bestMove);
    return bestScore;
  }

  _extractPV(board, maxLen = 8) {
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

  /**
   * Search best move for the given board & level (1..5).
   * Returns { move, uci, scoreCp, mateIn, depth, nodes, timeMs, nps, pv, fromBook }
   */
  search(board, levelId = 3, options = {}) {
    const level = getLevelById(levelId);
    this.config = { ...level.config, ...(options.configOverride || {}) };
    const onInfo = options.onInfo || null;
    const useBook = options.useBook !== false;

    const startTime = Date.now();
    this.startTime = startTime;
    this.deadline = startTime + (options.maxTimeMs || this.config.maxTimeMs);
    this.nodes = 0;
    this.stopped = false;
    this.tt.newSearch();

    // Decay history table
    for (let i = 0; i < this.historyTable.length; i++) {
      this.historyTable[i] >>= 2;
    }

    const legalMoves = board.generateLegalMoves();
    if (legalMoves.length === 0) {
      return { move: 0, uci: null, scoreCp: 0, mateIn: null, depth: 0, nodes: 0, timeMs: 0, pv: [], fromBook: false };
    }
    if (legalMoves.length === 1) {
      const only = legalMoves[0];
      return {
        move: only,
        uci: moveToUci(only),
        scoreCp: evaluate(board, 1.0),
        mateIn: null,
        depth: 1,
        nodes: 1,
        timeMs: Date.now() - startTime,
        nps: 1,
        pv: [moveToUci(only)],
        fromBook: false,
      };
    }

    // Opening book probe
    if (useBook && this.config.bookPly > 0) {
      const bookMove = probeBook(board, this.config.bookPly);
      if (bookMove) {
        const evalScore = evaluate(board, 1.0);
        return {
          move: bookMove,
          uci: moveToUci(bookMove),
          scoreCp: evalScore,
          mateIn: null,
          depth: 0,
          nodes: 1,
          timeMs: Date.now() - startTime,
          nps: 1,
          pv: [moveToUci(bookMove)],
          fromBook: true,
        };
      }
    }

    const maxDepth = options.maxDepth || this.config.maxDepth;
    let bestMove = legalMoves[0];
    let bestScore = -INF;
    let completedDepth = 0;
    let rootScoredMoves = [];

    // Iterative deepening
    for (let depth = 1; depth <= maxDepth; depth++) {
      const currentScored = [];
      let alpha = -INF;
      const beta = INF;

      // Order root moves: put previous bestMove first
      const ordered = [...legalMoves];
      this._orderMoves(board, ordered, bestMove, 0);

      let iterBestMove = ordered[0];
      let iterBestScore = -INF;

      for (let i = 0; i < ordered.length; i++) {
        const m = ordered[i];
        board.makeMove(m, false);

        let score;
        if (this.config.topCandidatePool > 1) {
          // For lower levels (1-3), evaluate all root moves cleanly so we can pick human-like mistakes
          score = -this._negamax(board, depth - 1, -INF, INF, 1, true);
        } else if (i === 0) {
          score = -this._negamax(board, depth - 1, -beta, -alpha, 1, true);
        } else {
          score = -this._negamax(board, depth - 1, -alpha - 1, -alpha, 1, true);
          if (score > alpha && score < beta && !this.stopped) {
            score = -this._negamax(board, depth - 1, -beta, -alpha, 1, true);
          }
        }

        board.unmakeMove(false);

        if (this.stopped && depth > 1) {
          break;
        }

        currentScored.push({ move: m, score });

        if (score > iterBestScore) {
          iterBestScore = score;
          iterBestMove = m;
        }
        if (this.config.topCandidatePool === 1 && score > alpha) {
          alpha = score;
        }
      }

      if (this.stopped && depth > 1) {
        break;
      }

      bestMove = iterBestMove;
      bestScore = iterBestScore;
      completedDepth = depth;
      rootScoredMoves = currentScored;

      // Store root best move in TT for PV extraction
      this.tt.store(board.hashHi, board.hashLo, depth, bestScore, TT_EXACT, bestMove);

      const elapsed = Math.max(1, Date.now() - startTime);
      const pv = this._extractPV(board, Math.min(8, depth + 2));
      if (pv.length === 0) pv.push(moveToUci(bestMove));

      if (onInfo) {
        onInfo({
          depth: completedDepth,
          scoreCp: bestScore,
          mateIn: this._scoreToMate(bestScore),
          nodes: this.nodes,
          nps: Math.round((this.nodes * 1000) / elapsed),
          timeMs: elapsed,
          pv,
        });
      }

      // Stop early if forced mate found
      if (Math.abs(bestScore) > MATE_THRESHOLD) break;
      // Stop if we've used > 55% of time budget (next iteration would likely exceed)
      if (Date.now() - startTime > (options.maxTimeMs || this.config.maxTimeMs) * 0.55) {
        break;
      }
    }

    // Apply ELO-calibrated humanization ONLY when root moves were scored with full windows (topCandidatePool > 1)
    let finalMove = bestMove;
    let finalScore = bestScore;

    if (
      this.config.topCandidatePool > 1 &&
      rootScoredMoves.length > 1 &&
      (this.config.evalNoiseCp > 0 || this.config.blunderChance > 0)
    ) {
      rootScoredMoves.sort((a, b) => b.score - a.score);

      // Even weak bots usually take a Mate-in-1 if they see it (except Level 1 sometimes)
      const hasMateIn1 = rootScoredMoves[0].score > MATE_THRESHOLD;
      if (hasMateIn1 && levelId >= 2) {
        finalMove = rootScoredMoves[0].move;
        finalScore = rootScoredMoves[0].score;
      } else if (this.config.blunderChance > 0 && Math.random() < this.config.blunderChance) {
        // Pick a realistic suboptimal move from the middle/top pool
        const maxIdx = Math.min(rootScoredMoves.length - 1, this.config.topCandidatePool + 2);
        const minIdx = Math.min(1, maxIdx);
        const pickIdx = minIdx + Math.floor(Math.random() * (maxIdx - minIdx + 1));
        finalMove = rootScoredMoves[pickIdx].move;
        finalScore = rootScoredMoves[pickIdx].score;
      } else if (this.config.evalNoiseCp > 0) {
        // Add Gaussian-like noise to top candidate scores and pick max
        const poolSize = Math.min(rootScoredMoves.length, Math.max(2, this.config.topCandidatePool));
        let noisyBest = -INF;
        for (let i = 0; i < poolSize; i++) {
          const cand = rootScoredMoves[i];
          // Don't randomly walk into immediate mate unless level 1
          if (cand.score < -MATE_THRESHOLD && levelId >= 2 && rootScoredMoves[0].score > -MATE_THRESHOLD) {
            continue;
          }
          const rand = (Math.random() + Math.random() - 1) * this.config.evalNoiseCp;
          const noisyScore = cand.score + rand;
          if (noisyScore > noisyBest) {
            noisyBest = noisyScore;
            finalMove = cand.move;
            finalScore = cand.score;
          }
        }
      }
    }

    const totalTime = Math.max(1, Date.now() - startTime);
    const pv = finalMove === bestMove ? this._extractPV(board, 8) : [moveToUci(finalMove)];
    if (pv.length === 0) pv.push(moveToUci(finalMove));

    return {
      move: finalMove,
      uci: moveToUci(finalMove),
      scoreCp: finalScore,
      mateIn: this._scoreToMate(finalScore),
      depth: completedDepth,
      nodes: this.nodes,
      timeMs: totalTime,
      nps: Math.round((this.nodes * 1000) / totalTime),
      pv,
      fromBook: false,
    };
  }

  _scoreToMate(score) {
    if (Math.abs(score) < MATE_THRESHOLD) return null;
    const plies = MATE_SCORE - Math.abs(score);
    const moves = Math.max(1, Math.ceil(plies / 2));
    return score > 0 ? moves : -moves;
  }

  /**
   * Quick evaluation for the Chess.com-style live eval bar (from White's perspective)
   */
  evaluateForBar(board, depth = 3, maxTimeMs = 180) {
    const res = this.search(board, 4, {
      maxDepth: depth,
      maxTimeMs,
      useBook: false,
      configOverride: {
        evalNoiseCp: 0,
        blunderChance: 0,
        topCandidatePool: 1,
        useQuiescence: true,
        quiescenceDepth: 6,
      },
    });
    // Convert from side-to-move score to White's perspective
    const sign = board.turn === 0 ? 1 : -1;
    return {
      whiteCp: res.scoreCp * sign,
      whiteMateIn: res.mateIn !== null ? res.mateIn * sign : null,
      bestUci: res.uci,
      depth: res.depth,
      pv: res.pv,
    };
  }
}
