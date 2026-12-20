import {
  WHITE, BLACK, EMPTY, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING,
  moveFrom, moveTo, moveCaptured, movePromo, moveFlags, FLAG_EP, moveToUci,
} from './constants.js';
import { apexEvaluate } from './apex_eval.js';
import { probeBook } from './book.js';

const INF = 100000;
const MATE_SCORE = 90000;
const MATE_THRESHOLD = 85000;

const TT_EXACT = 1;
const TT_LOWER = 2;
const TT_UPPER = 3;

const SEE_VAL = [0, 100, 320, 330, 500, 900, 20000];
const MVV_VICTIM = [0, 100, 320, 330, 500, 900, 20000];
const LMP_LIMITS = [0, 4, 8, 14, 22];
const FUTILITY_MARGIN = [0, 115, 220, 335];

// Precomputed Stockfish-inspired logarithmic LMR reduction table
const LMR_TABLE = Array.from({ length: 64 }, () => new Int8Array(64));
for (let d = 1; d < 64; d++) {
  for (let m = 1; m < 64; m++) {
    LMR_TABLE[d][m] = Math.max(1, Math.floor(0.75 + (Math.log(d) * Math.log(m)) / 2.25));
  }
}

const KNIGHT_DELTAS = [-33, -31, -18, -14, 14, 18, 31, 33];
const BISHOP_DELTAS = [-17, -15, 15, 17];
const ROOK_DELTAS = [-16, -1, 1, 16];
const QUEEN_DELTAS = [-17, -16, -15, -1, 1, 15, 16, 17];

export const TT_BITS = 21; // 2,097,152 entries (~32 MB lockless SharedArrayBuffer)
export const TT_SIZE = 1 << TT_BITS;
export const TT_MASK = TT_SIZE - 1;
export const TT_BYTES = TT_SIZE * 16;

// Lock-free Shared Transposition Table (uses SharedArrayBuffer in Node SMP, ArrayBuffer in browser Workers)
export class SharedTT {
  constructor(sharedBuffer = null, bits = TT_BITS) {
    this.size = 1 << bits;
    this.mask = this.size - 1;
    const bytes = this.size * 16;
    if (sharedBuffer) {
      this.buffer = sharedBuffer;
    } else if (typeof SharedArrayBuffer !== 'undefined') {
      this.buffer = new SharedArrayBuffer(bytes);
    } else {
      this.buffer = new ArrayBuffer(bytes);
    }
    this.u32 = new Uint32Array(this.buffer);
    this.age = 1;
  }

  clear() {
    this.u32.fill(0);
    this.age = 1;
  }

  newSearch() {
    this.age = (this.age % 62) + 1;
  }

  probe(hi, lo) {
    const base = (lo & this.mask) << 2;
    const u = this.u32;
    const k0 = u[base];
    const k1 = u[base + 1];
    const d1 = u[base + 2];
    const d2 = u[base + 3];
    if (d1 === 0) return null;
    if (((k0 ^ d1) >>> 0) !== hi || ((k1 ^ d2) >>> 0) !== lo) return null;

    const score = (d1 & 0x3ffff) - 131072;
    const flag = (d1 >>> 18) & 3;
    const depth = ((d1 >>> 20) & 0x3f) - 16;
    return { score, flag, depth, move: d2 };
  }

  store(hi, lo, depth, score, flag, move) {
    const base = (lo & this.mask) << 2;
    const u = this.u32;

    // Check replacement policy
    const oldD1 = u[base + 2];
    if (oldD1 !== 0) {
      const oldAge = (oldD1 >>> 26) & 0x3f;
      const oldDepth = ((oldD1 >>> 20) & 0x3f) - 16;
      const oldHi = (u[base] ^ oldD1) >>> 0;
      if (oldAge === this.age && oldHi === hi && oldDepth > depth + 1 && flag !== TT_EXACT) {
        return;
      }
    }

    const encScore = (score + 131072) & 0x3ffff;
    const encDepth = (Math.max(-15, Math.min(47, depth)) + 16) & 0x3f;
    const d1 = (encScore | ((flag & 3) << 18) | (encDepth << 20) | ((this.age & 0x3f) << 26)) >>> 0;
    const d2 = move >>> 0;

    u[base] = (hi ^ d1) >>> 0;
    u[base + 1] = (lo ^ d2) >>> 0;
    u[base + 2] = d1;
    u[base + 3] = d2;
  }
}

// Fast Static Exchange Evaluation (SEE) on 0x88 board
const seeGain = new Int32Array(32);

function findLeastValuableAttacker(b, sq, color, removed) {
  // 1. Pawn
  const pawnDir = color === WHITE ? 16 : -16;
  const enemyPawn = color | PAWN;
  const p1 = sq + pawnDir - 1;
  if (!(p1 & 0x88) && !removed[p1] && b[p1] === enemyPawn) return { sq: p1, val: SEE_VAL[PAWN] };
  const p2 = sq + pawnDir + 1;
  if (!(p2 & 0x88) && !removed[p2] && b[p2] === enemyPawn) return { sq: p2, val: SEE_VAL[PAWN] };

  // 2. Knight
  const kn = color | KNIGHT;
  for (let i = 0; i < 8; i++) {
    const t = sq + KNIGHT_DELTAS[i];
    if (!(t & 0x88) && !removed[t] && b[t] === kn) return { sq: t, val: SEE_VAL[KNIGHT] };
  }

  // 3. Bishop (x-raying through removed squares!)
  const bi = color | BISHOP;
  for (let i = 0; i < 4; i++) {
    const d = BISHOP_DELTAS[i];
    let t = sq + d;
    while (!(t & 0x88)) {
      if (!removed[t]) {
        const p = b[t];
        if (p !== EMPTY) {
          if (p === bi) return { sq: t, val: SEE_VAL[BISHOP] };
          break;
        }
      }
      t += d;
    }
  }

  // 4. Rook
  const rk = color | ROOK;
  for (let i = 0; i < 4; i++) {
    const d = ROOK_DELTAS[i];
    let t = sq + d;
    while (!(t & 0x88)) {
      if (!removed[t]) {
        const p = b[t];
        if (p !== EMPTY) {
          if (p === rk) return { sq: t, val: SEE_VAL[ROOK] };
          break;
        }
      }
      t += d;
    }
  }

  // 5. Queen
  const qn = color | QUEEN;
  for (let i = 0; i < 8; i++) {
    const d = QUEEN_DELTAS[i];
    let t = sq + d;
    while (!(t & 0x88)) {
      if (!removed[t]) {
        const p = b[t];
        if (p !== EMPTY) {
          if (p === qn) return { sq: t, val: SEE_VAL[QUEEN] };
          break;
        }
      }
      t += d;
    }
  }

  // 6. King
  const kg = color | KING;
  for (let i = 0; i < 8; i++) {
    const t = sq + QUEEN_DELTAS[i];
    if (!(t & 0x88) && !removed[t] && b[t] === kg) return { sq: t, val: SEE_VAL[KING] };
  }

  return null;
}

const seeRemoved = new Uint8Array(128);

export function see(board, move) {
  const from = moveFrom(move);
  const to = moveTo(move);
  const cap = moveCaptured(move);
  const promo = movePromo(move);
  if (cap === EMPTY && !promo) return 0;

  const b = board.board;
  seeRemoved.fill(0);

  let d = 0;
  let capturedVal = cap !== EMPTY ? SEE_VAL[cap & 7] : 0;
  let attackerType = promo || (b[from] & 7);
  if (promo) capturedVal += SEE_VAL[promo] - SEE_VAL[PAWN];

  seeGain[0] = capturedVal;
  seeRemoved[from] = 1;
  if (moveFlags(move) & FLAG_EP) {
    const epCapSq = board.turn === WHITE ? to + 16 : to - 16;
    seeRemoved[epCapSq] = 1;
  }

  let side = board.turn ^ 8;
  let currentPieceVal = SEE_VAL[attackerType];

  while (d < 30) {
    const lva = findLeastValuableAttacker(b, to, side, seeRemoved);
    if (!lva) break;
    d++;
    seeGain[d] = currentPieceVal - seeGain[d - 1];
    if (Math.max(-seeGain[d - 1], seeGain[d]) < 0) break;
    seeRemoved[lva.sq] = 1;
    currentPieceVal = lva.val;
    side ^= 8;
  }

  while (--d >= 0) {
    seeGain[d] = -Math.max(-seeGain[d], seeGain[d + 1]);
  }
  return seeGain[0];
}

export class ApexSearcher {
  constructor(sharedTT, stopArr = null, threadId = 0) {
    this.tt = sharedTT || new SharedTT();
    this.stopArr = stopArr; // Int32Array(1) over SharedArrayBuffer for instant SMP stop
    this.threadId = threadId;
    this.killers = Array.from({ length: 64 }, () => [0, 0]);
    this.history = new Int32Array(16 * 128);
    this.counterMoves = new Uint32Array(16 * 128);
    this.nodes = 0;
    this.deadline = 0;
    this.stopped = false;
    this.bestMove = 0;
    this.bestScore = 0;
    this.completedDepth = 0;
  }

  resetLocal() {
    this.history.fill(0);
    this.counterMoves.fill(0);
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

  _updateHistory(piece, to, delta) {
    const idx = (piece << 7) | to;
    const clamped = Math.max(-400, Math.min(400, delta));
    // History gravity keeps values bounded cleanly in [-16384, 16384]
    this.history[idx] += clamped - Math.trunc((this.history[idx] * Math.abs(clamped)) / 16384);
  }

  _scoreMove(board, move, ttMove, ply, prevPiece, prevTo) {
    if (move === ttMove) return 20000000;
    const promo = movePromo(move);
    const cap = moveCaptured(move);

    if (promo) {
      return 15000000 + MVV_VICTIM[promo] * 10;
    }
    if (cap !== EMPTY) {
      const s = see(board, move);
      const attacker = board.board[moveFrom(move)] & 7;
      const victim = cap & 7;
      if (s >= 0) {
        return 10000000 + MVV_VICTIM[victim] * 10 - attacker;
      }
      // Losing captures go AFTER quiet moves
      return -5000000 + s;
    }

    if (ply < 64) {
      if (move === this.killers[ply][0]) return 9000000;
      if (move === this.killers[ply][1]) return 8500000;
    }
    if (prevPiece && move === this.counterMoves[(prevPiece << 7) | prevTo]) {
      return 8000000;
    }

    const piece = board.board[moveFrom(move)];
    return this.history[(piece << 7) | moveTo(move)];
  }

  _orderMoves(board, moves, ttMove, ply, prevPiece, prevTo) {
    const len = moves.length;
    const scores = new Int32Array(len);
    for (let i = 0; i < len; i++) {
      scores[i] = this._scoreMove(board, moves[i], ttMove, ply, prevPiece, prevTo);
    }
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

    const standPat = apexEvaluate(board, alpha, beta);
    if (standPat >= beta) return beta;
    if (qPly >= 12) return standPat;
    if (standPat > alpha) alpha = standPat;

    const captures = board.generatePseudoLegalMoves(true);
    if (captures.length === 0) return alpha;

    // Order captures by MVV-LVA first
    const len = captures.length;
    const scores = new Int32Array(len);
    for (let i = 0; i < len; i++) {
      const m = captures[i];
      const cap = moveCaptured(m);
      const promo = movePromo(m);
      scores[i] = (promo ? MVV_VICTIM[promo] * 12 : 0) + (cap ? MVV_VICTIM[cap & 7] * 10 - (board.board[moveFrom(m)] & 7) : 0);
    }
    for (let i = 1; i < len; i++) {
      const m = captures[i];
      const s = scores[i];
      let j = i - 1;
      while (j >= 0 && scores[j] < s) {
        captures[j + 1] = captures[j];
        scores[j + 1] = scores[j];
        j--;
      }
      captures[j + 1] = m;
      scores[j + 1] = s;
    }

    for (let i = 0; i < len; i++) {
      const m = captures[i];
      const cap = moveCaptured(m);
      const promo = movePromo(m);

      // Delta pruning
      if (!promo && cap !== EMPTY && standPat + MVV_VICTIM[cap & 7] + 190 < alpha) {
        continue;
      }
      // SEE pruning: skip losing captures in quiescence!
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

  _negamax(board, depth, alpha, beta, ply, allowNull, prevPiece, prevTo) {
    this.nodes++;
    if (this._checkStop()) return 0;

    if (ply > 0) {
      if (board.halfMoveClock >= 100 || board.isDrawByRepetitionInSearch()) {
        return 0;
      }
      // Mate distance pruning
      const rAlpha = Math.max(alpha, -MATE_SCORE + ply);
      const rBeta = Math.min(beta, MATE_SCORE - ply - 1);
      if (rAlpha >= rBeta) return rAlpha;
    }

    const isPV = (beta - alpha) > 1;
    const inCheck = board.inCheck();

    // Check extension
    if (inCheck && ply < 28) {
      depth++;
    }

    if (depth <= 0) {
      return this._quiesce(board, alpha, beta, 0);
    }

    const origAlpha = alpha;
    let ttMove = 0;

    const ttEntry = this.tt.probe(board.hashHi, board.hashLo);
    if (ttEntry) {
      ttMove = ttEntry.move;
      if (!isPV && ttEntry.depth >= depth && ply > 0) {
        let ttScore = ttEntry.score;
        if (ttScore > MATE_THRESHOLD) ttScore -= ply;
        else if (ttScore < -MATE_THRESHOLD) ttScore += ply;

        if (ttEntry.flag === TT_EXACT) return ttScore;
        if (ttEntry.flag === TT_LOWER && ttScore >= beta) return ttScore;
        if (ttEntry.flag === TT_UPPER && ttScore <= alpha) return ttScore;
      }
    }

    let staticEval = -INF;
    if (!inCheck) {
      staticEval = apexEvaluate(board, alpha - 350, beta + 500);

      // Reverse Futility Pruning (Static Null Move Pruning)
      if (!isPV && depth <= 6 && Math.abs(beta) < MATE_THRESHOLD) {
        if (staticEval - 80 * depth >= beta) {
          return staticEval;
        }
      }

      // Razoring
      if (!isPV && depth <= 2 && Math.abs(alpha) < MATE_THRESHOLD) {
        if (staticEval + 240 * depth < alpha) {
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
        const R = 3 + (depth >> 2) + Math.min(3, Math.floor((staticEval - beta) / 200));
        board.makeNullMove();
        const nullScore = -this._negamax(board, depth - 1 - R, -beta, -beta + 1, ply + 1, false, 0, 0);
        board.unmakeNullMove();
        if (this.stopped) return 0;
        if (nullScore >= beta && nullScore < MATE_THRESHOLD) {
          return beta;
        }
      }
    }

    // Internal Iterative Reductions (IIR)
    if (depth >= 4 && !ttMove) {
      depth--;
    }

    const moves = board.generatePseudoLegalMoves(false);
    this._orderMoves(board, moves, ttMove, ply, prevPiece, prevTo);

    let bestScore = -INF;
    let bestMove = 0;
    let legalCount = 0;
    const quietsTried = [];

    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const movingPiece = board.board[moveFrom(m)];
      const toSq = moveTo(m);
      const isTactical = moveCaptured(m) !== EMPTY || movePromo(m) !== 0;

      // Pruning for quiet moves in non-PV nodes
      if (!isPV && !inCheck && !isTactical && legalCount > 0 && bestScore > -MATE_THRESHOLD) {
        // Late Move Pruning (LMP)
        if (depth <= 4 && legalCount >= LMP_LIMITS[depth]) {
          continue;
        }
        // Futility Pruning
        if (depth <= 3 && staticEval + FUTILITY_MARGIN[depth] <= alpha) {
          continue;
        }
      }

      if (!board.makeMove(m, false)) continue;
      legalCount++;

      const givesCheck = board.inCheck();

      // Passed pawn pushed to 7th rank extension
      let ext = 0;
      if ((movingPiece & 7) === PAWN && ply < 24) {
        const r = toSq >> 4;
        if (r === 1 || r === 6) ext = 1;
      }

      const newDepth = depth - 1 + ext;
      let score;

      if (legalCount === 1) {
        score = -this._negamax(board, newDepth, -beta, -alpha, ply + 1, true, movingPiece, toSq);
      } else {
        // Logarithmic Late Move Reductions (LMR)
        let R = 0;
        if (depth >= 3 && legalCount >= 3 && !inCheck && !isTactical && !givesCheck) {
          R = LMR_TABLE[Math.min(63, depth)][Math.min(63, legalCount)];
          if (!isPV) R++;
          const histVal = this.history[(movingPiece << 7) | toSq];
          if (histVal > 4000) R = Math.max(0, R - 1);
          else if (histVal < -4000) R++;
          R = Math.max(0, Math.min(newDepth - 1, R));
        }

        // Principal Variation Search (zero-window scout)
        score = -this._negamax(board, newDepth - R, -alpha - 1, -alpha, ply + 1, true, movingPiece, toSq);

        if (score > alpha && R > 0 && !this.stopped) {
          score = -this._negamax(board, newDepth, -alpha - 1, -alpha, ply + 1, true, movingPiece, toSq);
        }
        if (score > alpha && score < beta && !this.stopped) {
          score = -this._negamax(board, newDepth, -beta, -alpha, ply + 1, true, movingPiece, toSq);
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
            if (!isTactical) {
              if (ply < 64 && this.killers[ply][0] !== m) {
                this.killers[ply][1] = this.killers[ply][0];
                this.killers[ply][0] = m;
              }
              if (prevPiece) {
                this.counterMoves[(prevPiece << 7) | prevTo] = m;
              }
              const bonus = depth * depth;
              this._updateHistory(movingPiece, toSq, bonus);
              for (let q = 0; q < quietsTried.length; q++) {
                this._updateHistory(quietsTried[q].p, quietsTried[q].t, -bonus);
              }
            }
            break;
          }
        }
      }

      if (!isTactical) {
        quietsTried.push({ p: movingPiece, t: toSq });
      }
    }

    if (legalCount === 0) {
      return inCheck ? -MATE_SCORE + ply : 0;
    }

    let storeScore = bestScore;
    if (storeScore > MATE_THRESHOLD) storeScore += ply;
    else if (storeScore < -MATE_THRESHOLD) storeScore -= ply;

    let flag = TT_EXACT;
    if (bestScore <= origAlpha) flag = TT_UPPER;
    else if (bestScore >= beta) flag = TT_LOWER;

    this.tt.store(board.hashHi, board.hashLo, depth, storeScore, flag, bestMove);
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

  search(board, { maxTimeMs = 1500, maxDepth = 28, useBook = true } = {}) {
    const startTime = Date.now();
    this.deadline = startTime + maxTimeMs;
    this.nodes = 0;
    this.stopped = false;
    this.completedDepth = 0;

    // Decay history slightly between moves
    for (let i = 0; i < this.history.length; i++) {
      this.history[i] >>= 2;
    }

    const legalMoves = board.generateLegalMoves();
    if (legalMoves.length === 0) {
      return { move: 0, uci: null, scoreCp: 0, mateIn: null, depth: 0, nodes: 0, timeMs: 0, pv: [] };
    }
    if (legalMoves.length === 1) {
      const only = legalMoves[0];
      return {
        move: only, uci: moveToUci(only), scoreCp: apexEvaluate(board), mateIn: null,
        depth: 1, nodes: 1, timeMs: 1, pv: [moveToUci(only)],
      };
    }

    if (useBook && this.threadId === 0) {
      const bookMove = probeBook(board, 14);
      if (bookMove) {
        return {
          move: bookMove, uci: moveToUci(bookMove), scoreCp: apexEvaluate(board), mateIn: null,
          depth: 0, nodes: 1, timeMs: 1, pv: [moveToUci(bookMove)], fromBook: true,
        };
      }
    }

    let bestMove = legalMoves[0];
    let bestScore = -INF;

    // Helper threads stagger starting depths slightly for Lazy SMP diversity
    const startDepth = 1 + (this.threadId % 2);
    const depthStep = this.threadId > 0 && (this.threadId % 3 === 0) ? 2 : 1;

    for (let depth = startDepth; depth <= maxDepth; depth += depthStep) {
      let alpha = -INF;
      let beta = INF;
      let delta = 28;

      // Aspiration Windows from depth 5+
      if (depth >= 5 && Math.abs(bestScore) < MATE_THRESHOLD) {
        alpha = bestScore - delta;
        beta = bestScore + delta;
      }

      let iterScore = bestScore;
      let iterBest = bestMove;

      while (true) {
        const ordered = [...legalMoves];
        this._orderMoves(board, ordered, bestMove, 0, 0, 0);

        // Slight move-order shuffle on helper threads for extra SMP tree diversity
        if (this.threadId > 0 && ordered.length > 4) {
          const swapIdx = 1 + ((this.threadId + depth) % Math.min(5, ordered.length - 1));
          const tmp = ordered[1];
          ordered[1] = ordered[swapIdx];
          ordered[swapIdx] = tmp;
        }

        let localAlpha = alpha;
        let localBestScore = -INF;
        let localBestMove = ordered[0];

        for (let i = 0; i < ordered.length; i++) {
          const m = ordered[i];
          const p = board.board[moveFrom(m)];
          const to = moveTo(m);
          board.makeMove(m, false);

          let score;
          if (i === 0) {
            score = -this._negamax(board, depth - 1, -beta, -localAlpha, 1, true, p, to);
          } else {
            score = -this._negamax(board, depth - 1, -localAlpha - 1, -localAlpha, 1, true, p, to);
            if (score > localAlpha && score < beta && !this.stopped) {
              score = -this._negamax(board, depth - 1, -beta, -localAlpha, 1, true, p, to);
            }
          }

          board.unmakeMove(false);
          if (this.stopped && depth > 1) break;

          if (score > localBestScore) {
            localBestScore = score;
            localBestMove = m;
            if (score > localAlpha) {
              localAlpha = score;
            }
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
      if (this.threadId === 0 && Date.now() - startTime > maxTimeMs * 0.58) break;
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
