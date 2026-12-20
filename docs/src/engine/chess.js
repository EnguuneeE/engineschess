import {
  WHITE, BLACK, EMPTY,
  PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING,
  WP, WN, WB, WR, WQ, WK,
  BP, BN, BB, BR, BQ, BK,
  CASTLE_WK, CASTLE_WQ, CASTLE_BK, CASTLE_BQ,
  FLAG_EP, FLAG_PAWN_DOUBLE, FLAG_CASTLE_K, FLAG_CASTLE_Q,
  START_FEN, PIECE_CHARS, CHAR_TO_PIECE, PIECE_TYPE_LETTER, MATERIAL_VALUES,
  sq0x88To64, squareToAlgebraic, algebraicToSquare,
  encodeMove, moveFrom, moveTo, moveCaptured, movePromo, moveFlags, moveToUci,
} from './constants.js';

// Precomputed attack directions on 0x88 board
const KNIGHT_DELTAS = [-33, -31, -18, -14, 14, 18, 31, 33];
const BISHOP_DELTAS = [-17, -15, 15, 17];
const ROOK_DELTAS = [-16, -1, 1, 16];
const QUEEN_DELTAS = [-17, -16, -15, -1, 1, 15, 16, 17];

// Castling mask per 0x88 square: ANDed with castling rights when a move starts or ends at square
const CASTLE_MASK = new Uint8Array(128).fill(15);
CASTLE_MASK[0x00] = 15 & ~CASTLE_BQ; // a8
CASTLE_MASK[0x04] = 15 & ~(CASTLE_BK | CASTLE_BQ); // e8
CASTLE_MASK[0x07] = 15 & ~CASTLE_BK; // h8
CASTLE_MASK[0x70] = 15 & ~CASTLE_WQ; // a1
CASTLE_MASK[0x74] = 15 & ~(CASTLE_WK | CASTLE_WQ); // e1
CASTLE_MASK[0x77] = 15 & ~CASTLE_WK; // h1

// Deterministic 64-bit Zobrist tables stored as paired Uint32Arrays (hi, lo)
function createZobrist() {
  let seed = 0x9e3779b9;
  const next32 = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };

  // piece (0..15) x sq64 (0..63) -> index = piece * 64 + sq64
  const pieceHi = new Uint32Array(16 * 64);
  const pieceLo = new Uint32Array(16 * 64);
  for (let i = 0; i < 16 * 64; i++) {
    pieceHi[i] = next32();
    pieceLo[i] = next32();
  }

  const castleHi = new Uint32Array(16);
  const castleLo = new Uint32Array(16);
  for (let i = 0; i < 16; i++) {
    castleHi[i] = next32();
    castleLo[i] = next32();
  }

  const epHi = new Uint32Array(9); // 0..7 for files a..h, 8 for none
  const epLo = new Uint32Array(9);
  for (let i = 0; i < 8; i++) {
    epHi[i] = next32();
    epLo[i] = next32();
  }

  const sideHi = next32();
  const sideLo = next32();

  return { pieceHi, pieceLo, castleHi, castleLo, epHi, epLo, sideHi, sideLo };
}

export const ZOBRIST = createZobrist();

export class ChessBoard {
  constructor(fen = START_FEN) {
    this.board = new Uint8Array(128);
    this.turn = WHITE;
    this.castling = 0;
    this.epSquare = -1;
    this.halfMoveClock = 0;
    this.fullMoveNumber = 1;
    this.kingSq = [0x74, 0x04]; // [0] = white king, [1] = black king
    this.hashHi = 0;
    this.hashLo = 0;
    this.history = [];
    this.positionCounts = new Map();
    this.loadFen(fen);
  }

  clone() {
    const copy = new ChessBoard(this.toFen());
    copy.history = this.history.map((h) => ({ ...h }));
    copy.positionCounts = new Map(this.positionCounts);
    return copy;
  }

  loadFen(fen = START_FEN) {
    this.board.fill(EMPTY);
    this.history = [];
    this.positionCounts.clear();

    const parts = fen.trim().split(/\s+/);
    const rows = parts[0].split('/');
    for (let r = 0; r < 8; r++) {
      let f = 0;
      for (const ch of rows[r]) {
        if (ch >= '1' && ch <= '8') {
          f += parseInt(ch, 10);
        } else {
          const piece = CHAR_TO_PIECE[ch];
          if (piece) {
            const sq = (r << 4) | f;
            this.board[sq] = piece;
            if ((piece & 7) === KING) {
              this.kingSq[piece & 8 ? 1 : 0] = sq;
            }
          }
          f++;
        }
      }
    }

    this.turn = parts[1] === 'b' ? BLACK : WHITE;

    this.castling = 0;
    const castleStr = parts[2] || '-';
    if (castleStr.includes('K')) this.castling |= CASTLE_WK;
    if (castleStr.includes('Q')) this.castling |= CASTLE_WQ;
    if (castleStr.includes('k')) this.castling |= CASTLE_BK;
    if (castleStr.includes('q')) this.castling |= CASTLE_BQ;

    this.epSquare = parts[3] && parts[3] !== '-' ? algebraicToSquare(parts[3]) : -1;
    this.halfMoveClock = parts[4] ? parseInt(parts[4], 10) || 0 : 0;
    this.fullMoveNumber = parts[5] ? parseInt(parts[5], 10) || 1 : 1;

    this.computeHash();
    this._incRepetition();
  }

  toFen() {
    let fen = '';
    for (let r = 0; r < 8; r++) {
      let empty = 0;
      for (let f = 0; f < 8; f++) {
        const p = this.board[(r << 4) | f];
        if (p === EMPTY) {
          empty++;
        } else {
          if (empty > 0) {
            fen += empty;
            empty = 0;
          }
          fen += PIECE_CHARS[p];
        }
      }
      if (empty > 0) fen += empty;
      if (r < 7) fen += '/';
    }

    fen += this.turn === WHITE ? ' w ' : ' b ';

    let c = '';
    if (this.castling & CASTLE_WK) c += 'K';
    if (this.castling & CASTLE_WQ) c += 'Q';
    if (this.castling & CASTLE_BK) c += 'k';
    if (this.castling & CASTLE_BQ) c += 'q';
    fen += (c || '-') + ' ';

    fen += (this.epSquare !== -1 ? squareToAlgebraic(this.epSquare) : '-') + ' ';
    fen += `${this.halfMoveClock} ${this.fullMoveNumber}`;
    return fen;
  }

  toBookKey() {
    const parts = this.toFen().split(' ');
    return `${parts[0]} ${parts[1]} ${parts[2]} ${parts[3]}`;
  }

  computeHash() {
    let hi = 0;
    let lo = 0;
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const sq = (r << 4) | f;
        const p = this.board[sq];
        if (p !== EMPTY) {
          const idx = (p << 6) | ((r << 3) | f);
          hi = (hi ^ ZOBRIST.pieceHi[idx]) >>> 0;
          lo = (lo ^ ZOBRIST.pieceLo[idx]) >>> 0;
        }
      }
    }
    hi = (hi ^ ZOBRIST.castleHi[this.castling]) >>> 0;
    lo = (lo ^ ZOBRIST.castleLo[this.castling]) >>> 0;
    if (this.epSquare !== -1) {
      const file = this.epSquare & 7;
      hi = (hi ^ ZOBRIST.epHi[file]) >>> 0;
      lo = (lo ^ ZOBRIST.epLo[file]) >>> 0;
    }
    if (this.turn === BLACK) {
      hi = (hi ^ ZOBRIST.sideHi) >>> 0;
      lo = (lo ^ ZOBRIST.sideLo) >>> 0;
    }
    this.hashHi = hi;
    this.hashLo = lo;
  }

  _hashKey() {
    return `${this.hashHi.toString(16)}_${this.hashLo.toString(16)}`;
  }

  _incRepetition() {
    const key = this._hashKey();
    this.positionCounts.set(key, (this.positionCounts.get(key) || 0) + 1);
  }

  _decRepetition() {
    const key = this._hashKey();
    const cur = this.positionCounts.get(key) || 0;
    if (cur <= 1) this.positionCounts.delete(key);
    else this.positionCounts.set(key, cur - 1);
  }

  isSquareAttacked(sq, byColor) {
    const b = this.board;
    // Pawn attacks: if byColor is WHITE, white pawns attack from sq+15 and sq+17
    const pawnDir = byColor === WHITE ? 16 : -16;
    const enemyPawn = byColor | PAWN;
    const p1 = sq + pawnDir - 1;
    if (!(p1 & 0x88) && b[p1] === enemyPawn) return true;
    const p2 = sq + pawnDir + 1;
    if (!(p2 & 0x88) && b[p2] === enemyPawn) return true;

    // Knight attacks
    const enemyKnight = byColor | KNIGHT;
    for (let i = 0; i < 8; i++) {
      const t = sq + KNIGHT_DELTAS[i];
      if (!(t & 0x88) && b[t] === enemyKnight) return true;
    }

    // King attacks
    const enemyKing = byColor | KING;
    for (let i = 0; i < 8; i++) {
      const t = sq + QUEEN_DELTAS[i];
      if (!(t & 0x88) && b[t] === enemyKing) return true;
    }

    // Diagonal sliders (Bishop / Queen)
    const enemyBishop = byColor | BISHOP;
    const enemyQueen = byColor | QUEEN;
    for (let i = 0; i < 4; i++) {
      const d = BISHOP_DELTAS[i];
      let t = sq + d;
      while (!(t & 0x88)) {
        const p = b[t];
        if (p !== EMPTY) {
          if (p === enemyBishop || p === enemyQueen) return true;
          break;
        }
        t += d;
      }
    }

    // Orthogonal sliders (Rook / Queen)
    const enemyRook = byColor | ROOK;
    for (let i = 0; i < 4; i++) {
      const d = ROOK_DELTAS[i];
      let t = sq + d;
      while (!(t & 0x88)) {
        const p = b[t];
        if (p !== EMPTY) {
          if (p === enemyRook || p === enemyQueen) return true;
          break;
        }
        t += d;
      }
    }

    return false;
  }

  inCheck(color = this.turn) {
    return this.isSquareAttacked(this.kingSq[color ? 1 : 0], color ^ 8);
  }

  generatePseudoLegalMoves(capturesOnly = false) {
    const moves = [];
    const b = this.board;
    const us = this.turn;
    const them = us ^ 8;
    const pawnPush = us === WHITE ? -16 : 16;
    const startRank = us === WHITE ? 6 : 1;
    const promoRank = us === WHITE ? 0 : 7;

    for (let r = 0; r < 8; r++) {
      const rowBase = r << 4;
      for (let f = 0; f < 8; f++) {
        const sq = rowBase | f;
        const piece = b[sq];
        if (piece === EMPTY || (piece & 8) !== us) continue;

        const type = piece & 7;
        if (type === PAWN) {
          // Captures
          const cap1 = sq + pawnPush - 1;
          if (!(cap1 & 0x88)) {
            const target = b[cap1];
            if (target !== EMPTY && (target & 8) === them) {
              if ((cap1 >> 4) === promoRank) {
                moves.push(encodeMove(sq, cap1, target, QUEEN, 0));
                moves.push(encodeMove(sq, cap1, target, ROOK, 0));
                moves.push(encodeMove(sq, cap1, target, BISHOP, 0));
                moves.push(encodeMove(sq, cap1, target, KNIGHT, 0));
              } else {
                moves.push(encodeMove(sq, cap1, target, 0, 0));
              }
            } else if (cap1 === this.epSquare) {
              moves.push(encodeMove(sq, cap1, them | PAWN, 0, FLAG_EP));
            }
          }

          const cap2 = sq + pawnPush + 1;
          if (!(cap2 & 0x88)) {
            const target = b[cap2];
            if (target !== EMPTY && (target & 8) === them) {
              if ((cap2 >> 4) === promoRank) {
                moves.push(encodeMove(sq, cap2, target, QUEEN, 0));
                moves.push(encodeMove(sq, cap2, target, ROOK, 0));
                moves.push(encodeMove(sq, cap2, target, BISHOP, 0));
                moves.push(encodeMove(sq, cap2, target, KNIGHT, 0));
              } else {
                moves.push(encodeMove(sq, cap2, target, 0, 0));
              }
            } else if (cap2 === this.epSquare) {
              moves.push(encodeMove(sq, cap2, them | PAWN, 0, FLAG_EP));
            }
          }

          // Quiet pushes (promotions are included in capturesOnly for quiescence!)
          const oneStep = sq + pawnPush;
          if (!(oneStep & 0x88) && b[oneStep] === EMPTY) {
            if ((oneStep >> 4) === promoRank) {
              moves.push(encodeMove(sq, oneStep, 0, QUEEN, 0));
              if (!capturesOnly) {
                moves.push(encodeMove(sq, oneStep, 0, ROOK, 0));
                moves.push(encodeMove(sq, oneStep, 0, BISHOP, 0));
                moves.push(encodeMove(sq, oneStep, 0, KNIGHT, 0));
              }
            } else if (!capturesOnly) {
              moves.push(encodeMove(sq, oneStep, 0, 0, 0));
              if (r === startRank) {
                const twoStep = oneStep + pawnPush;
                if (b[twoStep] === EMPTY) {
                  moves.push(encodeMove(sq, twoStep, 0, 0, FLAG_PAWN_DOUBLE));
                }
              }
            }
          }
        } else if (type === KNIGHT) {
          for (let i = 0; i < 8; i++) {
            const t = sq + KNIGHT_DELTAS[i];
            if (t & 0x88) continue;
            const target = b[t];
            if (target === EMPTY) {
              if (!capturesOnly) moves.push(encodeMove(sq, t, 0, 0, 0));
            } else if ((target & 8) === them) {
              moves.push(encodeMove(sq, t, target, 0, 0));
            }
          }
        } else if (type === KING) {
          for (let i = 0; i < 8; i++) {
            const t = sq + QUEEN_DELTAS[i];
            if (t & 0x88) continue;
            const target = b[t];
            if (target === EMPTY) {
              if (!capturesOnly) moves.push(encodeMove(sq, t, 0, 0, 0));
            } else if ((target & 8) === them) {
              moves.push(encodeMove(sq, t, target, 0, 0));
            }
          }
          // Castling
          if (!capturesOnly) {
            if (us === WHITE && sq === 0x74) {
              if (
                (this.castling & CASTLE_WK) &&
                b[0x75] === EMPTY && b[0x76] === EMPTY &&
                b[0x77] === WR &&
                !this.isSquareAttacked(0x74, BLACK) &&
                !this.isSquareAttacked(0x75, BLACK) &&
                !this.isSquareAttacked(0x76, BLACK)
              ) {
                moves.push(encodeMove(0x74, 0x76, 0, 0, FLAG_CASTLE_K));
              }
              if (
                (this.castling & CASTLE_WQ) &&
                b[0x73] === EMPTY && b[0x72] === EMPTY && b[0x71] === EMPTY &&
                b[0x70] === WR &&
                !this.isSquareAttacked(0x74, BLACK) &&
                !this.isSquareAttacked(0x73, BLACK) &&
                !this.isSquareAttacked(0x72, BLACK)
              ) {
                moves.push(encodeMove(0x74, 0x72, 0, 0, FLAG_CASTLE_Q));
              }
            } else if (us === BLACK && sq === 0x04) {
              if (
                (this.castling & CASTLE_BK) &&
                b[0x05] === EMPTY && b[0x06] === EMPTY &&
                b[0x07] === BR &&
                !this.isSquareAttacked(0x04, WHITE) &&
                !this.isSquareAttacked(0x05, WHITE) &&
                !this.isSquareAttacked(0x06, WHITE)
              ) {
                moves.push(encodeMove(0x04, 0x06, 0, 0, FLAG_CASTLE_K));
              }
              if (
                (this.castling & CASTLE_BQ) &&
                b[0x03] === EMPTY && b[0x02] === EMPTY && b[0x01] === EMPTY &&
                b[0x00] === BR &&
                !this.isSquareAttacked(0x04, WHITE) &&
                !this.isSquareAttacked(0x03, WHITE) &&
                !this.isSquareAttacked(0x02, WHITE)
              ) {
                moves.push(encodeMove(0x04, 0x02, 0, 0, FLAG_CASTLE_Q));
              }
            }
          }
        } else {
          // Sliders: Bishop, Rook, Queen
          const deltas = type === BISHOP ? BISHOP_DELTAS : type === ROOK ? ROOK_DELTAS : QUEEN_DELTAS;
          for (let i = 0; i < deltas.length; i++) {
            const d = deltas[i];
            let t = sq + d;
            while (!(t & 0x88)) {
              const target = b[t];
              if (target === EMPTY) {
                if (!capturesOnly) moves.push(encodeMove(sq, t, 0, 0, 0));
              } else {
                if ((target & 8) === them) {
                  moves.push(encodeMove(sq, t, target, 0, 0));
                }
                break;
              }
              t += d;
            }
          }
        }
      }
    }

    return moves;
  }

  generateLegalMoves(capturesOnly = false) {
    const pseudo = this.generatePseudoLegalMoves(capturesOnly);
    const legal = [];
    for (let i = 0; i < pseudo.length; i++) {
      const m = pseudo[i];
      if (this.makeMove(m, false)) {
        legal.push(m);
        this.unmakeMove(false);
      }
    }
    return legal;
  }

  // Returns true if move is legal; if illegal, unmakes immediately and returns false
  makeMove(move, trackRepetition = true) {
    const from = moveFrom(move);
    const to = moveTo(move);
    const captured = moveCaptured(move);
    const promo = movePromo(move);
    const flags = moveFlags(move);

    const b = this.board;
    const piece = b[from];
    const us = this.turn;
    const them = us ^ 8;

    // Save state
    this.history.push({
      move,
      piece,
      castling: this.castling,
      epSquare: this.epSquare,
      halfMoveClock: this.halfMoveClock,
      fullMoveNumber: this.fullMoveNumber,
      hashHi: this.hashHi,
      hashLo: this.hashLo,
      whiteKing: this.kingSq[0],
      blackKing: this.kingSq[1],
    });

    let hi = this.hashHi;
    let lo = this.hashLo;

    // Clear old ep hash
    if (this.epSquare !== -1) {
      const f = this.epSquare & 7;
      hi = (hi ^ ZOBRIST.epHi[f]) >>> 0;
      lo = (lo ^ ZOBRIST.epLo[f]) >>> 0;
    }
    // Clear old castle hash
    hi = (hi ^ ZOBRIST.castleHi[this.castling]) >>> 0;
    lo = (lo ^ ZOBRIST.castleLo[this.castling]) >>> 0;

    // Remove moving piece from `from`
    const fromIdx = (piece << 6) | sq0x88To64(from);
    hi = (hi ^ ZOBRIST.pieceHi[fromIdx]) >>> 0;
    lo = (lo ^ ZOBRIST.pieceLo[fromIdx]) >>> 0;
    b[from] = EMPTY;

    // Handle captured piece
    if (flags & FLAG_EP) {
      const capSq = us === WHITE ? to + 16 : to - 16;
      const epCapPiece = b[capSq];
      const capIdx = (epCapPiece << 6) | sq0x88To64(capSq);
      hi = (hi ^ ZOBRIST.pieceHi[capIdx]) >>> 0;
      lo = (lo ^ ZOBRIST.pieceLo[capIdx]) >>> 0;
      b[capSq] = EMPTY;
    } else if (captured !== EMPTY) {
      const capIdx = (captured << 6) | sq0x88To64(to);
      hi = (hi ^ ZOBRIST.pieceHi[capIdx]) >>> 0;
      lo = (lo ^ ZOBRIST.pieceLo[capIdx]) >>> 0;
    }

    // Place moved (or promoted) piece at `to`
    const placed = promo ? (us | promo) : piece;
    b[to] = placed;
    const toIdx = (placed << 6) | sq0x88To64(to);
    hi = (hi ^ ZOBRIST.pieceHi[toIdx]) >>> 0;
    lo = (lo ^ ZOBRIST.pieceLo[toIdx]) >>> 0;

    // Update king square & castling rook
    if ((piece & 7) === KING) {
      this.kingSq[us ? 1 : 0] = to;
      if (flags & FLAG_CASTLE_K) {
        const rFrom = us === WHITE ? 0x77 : 0x07;
        const rTo = us === WHITE ? 0x75 : 0x05;
        const rook = us | ROOK;
        b[rFrom] = EMPTY;
        b[rTo] = rook;
        const rfIdx = (rook << 6) | sq0x88To64(rFrom);
        const rtIdx = (rook << 6) | sq0x88To64(rTo);
        hi = (hi ^ ZOBRIST.pieceHi[rfIdx] ^ ZOBRIST.pieceHi[rtIdx]) >>> 0;
        lo = (lo ^ ZOBRIST.pieceLo[rfIdx] ^ ZOBRIST.pieceLo[rtIdx]) >>> 0;
      } else if (flags & FLAG_CASTLE_Q) {
        const rFrom = us === WHITE ? 0x70 : 0x00;
        const rTo = us === WHITE ? 0x73 : 0x03;
        const rook = us | ROOK;
        b[rFrom] = EMPTY;
        b[rTo] = rook;
        const rfIdx = (rook << 6) | sq0x88To64(rFrom);
        const rtIdx = (rook << 6) | sq0x88To64(rTo);
        hi = (hi ^ ZOBRIST.pieceHi[rfIdx] ^ ZOBRIST.pieceHi[rtIdx]) >>> 0;
        lo = (lo ^ ZOBRIST.pieceLo[rfIdx] ^ ZOBRIST.pieceLo[rtIdx]) >>> 0;
      }
    }

    // Update castling rights
    this.castling &= CASTLE_MASK[from] & CASTLE_MASK[to];
    hi = (hi ^ ZOBRIST.castleHi[this.castling]) >>> 0;
    lo = (lo ^ ZOBRIST.castleLo[this.castling]) >>> 0;

    // Update en passant square
    if (flags & FLAG_PAWN_DOUBLE) {
      this.epSquare = (from + to) >> 1;
      const f = this.epSquare & 7;
      hi = (hi ^ ZOBRIST.epHi[f]) >>> 0;
      lo = (lo ^ ZOBRIST.epLo[f]) >>> 0;
    } else {
      this.epSquare = -1;
    }

    // Clocks
    if ((piece & 7) === PAWN || captured !== EMPTY) {
      this.halfMoveClock = 0;
    } else {
      this.halfMoveClock++;
    }
    if (us === BLACK) this.fullMoveNumber++;

    // Toggle turn
    this.turn = them;
    hi = (hi ^ ZOBRIST.sideHi) >>> 0;
    lo = (lo ^ ZOBRIST.sideLo) >>> 0;

    this.hashHi = hi;
    this.hashLo = lo;

    // Legality check: our king must not be left in check
    if (this.isSquareAttacked(this.kingSq[us ? 1 : 0], them)) {
      this.unmakeMove(false);
      return false;
    }

    if (trackRepetition) {
      this._incRepetition();
    }
    return true;
  }

  unmakeMove(trackRepetition = true) {
    const state = this.history.pop();
    if (!state) return;

    if (trackRepetition) {
      this._decRepetition();
    }

    const { move, piece } = state;
    const from = moveFrom(move);
    const to = moveTo(move);
    const captured = moveCaptured(move);
    const flags = moveFlags(move);

    this.turn ^= 8;
    const us = this.turn;
    const b = this.board;

    b[from] = piece;

    if (flags & FLAG_EP) {
      b[to] = EMPTY;
      const capSq = us === WHITE ? to + 16 : to - 16;
      b[capSq] = captured;
    } else {
      b[to] = captured;
    }

    if (flags & FLAG_CASTLE_K) {
      const rFrom = us === WHITE ? 0x77 : 0x07;
      const rTo = us === WHITE ? 0x75 : 0x05;
      b[rFrom] = us | ROOK;
      b[rTo] = EMPTY;
    } else if (flags & FLAG_CASTLE_Q) {
      const rFrom = us === WHITE ? 0x70 : 0x00;
      const rTo = us === WHITE ? 0x73 : 0x03;
      b[rFrom] = us | ROOK;
      b[rTo] = EMPTY;
    }

    this.castling = state.castling;
    this.epSquare = state.epSquare;
    this.halfMoveClock = state.halfMoveClock;
    this.fullMoveNumber = state.fullMoveNumber;
    this.hashHi = state.hashHi;
    this.hashLo = state.hashLo;
    this.kingSq[0] = state.whiteKing;
    this.kingSq[1] = state.blackKing;
  }

  makeNullMove() {
    this.history.push({
      move: 0,
      piece: 0,
      castling: this.castling,
      epSquare: this.epSquare,
      halfMoveClock: this.halfMoveClock,
      fullMoveNumber: this.fullMoveNumber,
      hashHi: this.hashHi,
      hashLo: this.hashLo,
      whiteKing: this.kingSq[0],
      blackKing: this.kingSq[1],
    });

    if (this.epSquare !== -1) {
      const f = this.epSquare & 7;
      this.hashHi = (this.hashHi ^ ZOBRIST.epHi[f]) >>> 0;
      this.hashLo = (this.hashLo ^ ZOBRIST.epLo[f]) >>> 0;
      this.epSquare = -1;
    }
    this.turn ^= 8;
    this.hashHi = (this.hashHi ^ ZOBRIST.sideHi) >>> 0;
    this.hashLo = (this.hashLo ^ ZOBRIST.sideLo) >>> 0;
  }

  unmakeNullMove() {
    const state = this.history.pop();
    if (!state) return;
    this.turn ^= 8;
    this.castling = state.castling;
    this.epSquare = state.epSquare;
    this.halfMoveClock = state.halfMoveClock;
    this.fullMoveNumber = state.fullMoveNumber;
    this.hashHi = state.hashHi;
    this.hashLo = state.hashLo;
    this.kingSq[0] = state.whiteKing;
    this.kingSq[1] = state.blackKing;
  }

  isThreefoldRepetition() {
    return (this.positionCounts.get(this._hashKey()) || 0) >= 3;
  }

  isDrawByRepetitionInSearch() {
    // Check current position against history for 2-fold repetition in search
    let count = 0;
    const len = this.history.length;
    const stop = Math.max(0, len - this.halfMoveClock);
    for (let i = len - 2; i >= stop; i -= 2) {
      if (this.history[i].hashHi === this.hashHi && this.history[i].hashLo === this.hashLo) {
        count++;
        if (count >= 1) return true;
      }
    }
    return false;
  }

  isInsufficientMaterial() {
    let wKnights = 0, bKnights = 0;
    let wBishops = [], bBishops = [];
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const p = this.board[(r << 4) | f];
        if (p === EMPTY) continue;
        const type = p & 7;
        if (type === PAWN || type === ROOK || type === QUEEN) return false;
        if (type === KNIGHT) {
          if (p & 8) bKnights++;
          else wKnights++;
        } else if (type === BISHOP) {
          const sqColor = (r + f) & 1;
          if (p & 8) bBishops.push(sqColor);
          else wBishops.push(sqColor);
        }
      }
    }
    const totalMinors = wKnights + bKnights + wBishops.length + bBishops.length;
    if (totalMinors <= 1) return true; // K vs K, K+N vs K, K+B vs K
    // K+B vs K+B on same color squares
    if (wKnights === 0 && bKnights === 0 && wBishops.length === 1 && bBishops.length === 1) {
      return wBishops[0] === bBishops[0];
    }
    return false;
  }

  getGameStatus() {
    const legalMoves = this.generateLegalMoves();
    if (legalMoves.length === 0) {
      if (this.inCheck()) {
        return {
          over: true,
          result: this.turn === WHITE ? '0-1' : '1-0',
          winner: this.turn === WHITE ? 'black' : 'white',
          reason: 'Checkmate',
        };
      }
      return { over: true, result: '1/2-1/2', winner: null, reason: 'Stalemate' };
    }
    if (this.halfMoveClock >= 100) {
      return { over: true, result: '1/2-1/2', winner: null, reason: '50-Move Rule' };
    }
    if (this.isThreefoldRepetition()) {
      return { over: true, result: '1/2-1/2', winner: null, reason: 'Threefold Repetition' };
    }
    if (this.isInsufficientMaterial()) {
      return { over: true, result: '1/2-1/2', winner: null, reason: 'Insufficient Material' };
    }
    return { over: false, result: '*', winner: null, reason: null };
  }

  moveToSan(move, precomputedLegal = null) {
    const flags = moveFlags(move);
    const from = moveFrom(move);
    const to = moveTo(move);
    const captured = moveCaptured(move);
    const promo = movePromo(move);
    const piece = this.board[from];
    const type = piece & 7;

    let san = '';
    if (flags & FLAG_CASTLE_K) {
      san = 'O-O';
    } else if (flags & FLAG_CASTLE_Q) {
      san = 'O-O-O';
    } else {
      if (type === PAWN) {
        if (captured !== EMPTY) {
          san += String.fromCharCode(97 + (from & 7)) + 'x';
        }
        san += squareToAlgebraic(to);
        if (promo) {
          san += '=' + PIECE_TYPE_LETTER[promo];
        }
      } else {
        san += PIECE_TYPE_LETTER[type];
        // Disambiguation
        const legal = precomputedLegal || this.generateLegalMoves();
        const ambiguous = [];
        for (const other of legal) {
          if (other === move) continue;
          if (moveTo(other) === to && this.board[moveFrom(other)] === piece) {
            ambiguous.push(moveFrom(other));
          }
        }
        if (ambiguous.length > 0) {
          const sameFile = ambiguous.some((sq) => (sq & 7) === (from & 7));
          const sameRank = ambiguous.some((sq) => (sq >> 4) === (from >> 4));
          if (!sameFile) {
            san += String.fromCharCode(97 + (from & 7));
          } else if (!sameRank) {
            san += String(8 - (from >> 4));
          } else {
            san += squareToAlgebraic(from);
          }
        }
        if (captured !== EMPTY) san += 'x';
        san += squareToAlgebraic(to);
      }
    }

    // Check / Checkmate suffix
    if (this.makeMove(move, false)) {
      if (this.inCheck()) {
        const oppMoves = this.generateLegalMoves();
        san += oppMoves.length === 0 ? '#' : '+';
      }
      this.unmakeMove(false);
    }

    return san;
  }

  uciToMove(uci) {
    const legal = this.generateLegalMoves();
    for (const m of legal) {
      if (moveToUci(m) === uci) return m;
    }
    return 0;
  }

  getCapturedAndMaterial() {
    // Compare current counts against starting counts
    const startCounts = {
      [WP]: 8, [WN]: 2, [WB]: 2, [WR]: 2, [WQ]: 1,
      [BP]: 8, [BN]: 2, [BB]: 2, [BR]: 2, [BQ]: 1,
    };
    const current = {
      [WP]: 0, [WN]: 0, [WB]: 0, [WR]: 0, [WQ]: 0,
      [BP]: 0, [BN]: 0, [BB]: 0, [BR]: 0, [BQ]: 0,
    };
    let whiteMat = 0;
    let blackMat = 0;

    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const p = this.board[(r << 4) | f];
        if (p === EMPTY) continue;
        if (current[p] !== undefined) current[p]++;
        const val = MATERIAL_VALUES[p & 7];
        if (p & 8) blackMat += val;
        else whiteMat += val;
      }
    }

    // Pieces captured BY white (missing black pieces), sorted high-to-low
    const capturedByWhite = [];
    for (const p of [BQ, BR, BB, BN, BP]) {
      const diff = Math.max(0, startCounts[p] - current[p]);
      for (let i = 0; i < diff; i++) capturedByWhite.push(p);
    }

    // Pieces captured BY black (missing white pieces), sorted high-to-low
    const capturedByBlack = [];
    for (const p of [WQ, WR, WB, WN, WP]) {
      const diff = Math.max(0, startCounts[p] - current[p]);
      for (let i = 0; i < diff; i++) capturedByBlack.push(p);
    }

    return {
      capturedByWhite,
      capturedByBlack,
      whiteAdvantage: whiteMat - blackMat,
    };
  }
}

export function perft(board, depth) {
  if (depth === 0) return 1;
  const moves = board.generatePseudoLegalMoves(false);
  let nodes = 0;
  for (let i = 0; i < moves.length; i++) {
    if (board.makeMove(moves[i], false)) {
      nodes += depth === 1 ? 1 : perft(board, depth - 1);
      board.unmakeMove(false);
    }
  }
  return nodes;
}
