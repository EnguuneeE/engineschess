export const WHITE = 0;
export const BLACK = 8;

export const EMPTY = 0;
export const PAWN = 1;
export const KNIGHT = 2;
export const BISHOP = 3;
export const ROOK = 4;
export const QUEEN = 5;
export const KING = 6;

export const WP = WHITE | PAWN;
export const WN = WHITE | KNIGHT;
export const WB = WHITE | BISHOP;
export const WR = WHITE | ROOK;
export const WQ = WHITE | QUEEN;
export const WK = WHITE | KING;

export const BP = BLACK | PAWN;
export const BN = BLACK | KNIGHT;
export const BB = BLACK | BISHOP;
export const BR = BLACK | ROOK;
export const BQ = BLACK | QUEEN;
export const BK = BLACK | KING;

export const CASTLE_WK = 1;
export const CASTLE_WQ = 2;
export const CASTLE_BK = 4;
export const CASTLE_BQ = 8;

export const FLAG_EP = 1;
export const FLAG_PAWN_DOUBLE = 2;
export const FLAG_CASTLE_K = 4;
export const FLAG_CASTLE_Q = 8;

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const PIECE_CHARS = {
  [WP]: 'P', [WN]: 'N', [WB]: 'B', [WR]: 'R', [WQ]: 'Q', [WK]: 'K',
  [BP]: 'p', [BN]: 'n', [BB]: 'b', [BR]: 'r', [BQ]: 'q', [BK]: 'k',
};

export const CHAR_TO_PIECE = {
  P: WP, N: WN, B: WB, R: WR, Q: WQ, K: WK,
  p: BP, n: BN, b: BB, r: BR, q: BQ, k: BK,
};

export const PROMO_CHARS = {
  [KNIGHT]: 'n',
  [BISHOP]: 'b',
  [ROOK]: 'r',
  [QUEEN]: 'q',
};

export const PIECE_TYPE_LETTER = {
  [PAWN]: '',
  [KNIGHT]: 'N',
  [BISHOP]: 'B',
  [ROOK]: 'R',
  [QUEEN]: 'Q',
  [KING]: 'K',
};

export const MATERIAL_VALUES = [0, 1, 3, 3, 5, 9, 0];

export function sq64To0x88(sq64) {
  return ((sq64 & ~7) << 1) | (sq64 & 7);
}

export function sq0x88To64(sq) {
  return ((sq >> 4) << 3) | (sq & 7);
}

export function squareToAlgebraic(sq) {
  const file = String.fromCharCode(97 + (sq & 7));
  const rank = String(8 - (sq >> 4));
  return file + rank;
}

export function algebraicToSquare(str) {
  if (!str || str.length !== 2) return -1;
  const file = str.charCodeAt(0) - 97;
  const rank = 8 - parseInt(str[1], 10);
  if (file < 0 || file > 7 || rank < 0 || rank > 7) return -1;
  return (rank << 4) | file;
}

export function encodeMove(from, to, captured = 0, promo = 0, flags = 0) {
  return (
    (from & 0xff) |
    ((to & 0xff) << 8) |
    ((captured & 0xf) << 16) |
    ((promo & 0xf) << 20) |
    ((flags & 0xf) << 24)
  );
}

export function moveFrom(m) { return m & 0xff; }
export function moveTo(m) { return (m >>> 8) & 0xff; }
export function moveCaptured(m) { return (m >>> 16) & 0xf; }
export function movePromo(m) { return (m >>> 20) & 0xf; }
export function moveFlags(m) { return (m >>> 24) & 0xf; }

export function moveToUci(m) {
  const f = squareToAlgebraic(moveFrom(m));
  const t = squareToAlgebraic(moveTo(m));
  const p = movePromo(m);
  return f + t + (p ? PROMO_CHARS[p] : '');
}
