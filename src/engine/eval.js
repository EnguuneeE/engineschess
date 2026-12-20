import {
  WHITE, BLACK, EMPTY,
  PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING,
  sq0x88To64,
} from './constants.js';

// PeSTO tapered evaluation tables (from White's perspective, a8 = 0 .. h1 = 63)
const MG_VALUE = [0, 82, 337, 365, 477, 1025, 0];
const EG_VALUE = [0, 94, 281, 297, 512, 936, 0];
const GAME_PHASE_INC = [0, 0, 1, 1, 2, 4, 0];

const MG_PAWN_TABLE = [
    0,   0,   0,   0,   0,   0,  0,   0,
   98, 134,  61,  95,  68, 126, 34, -11,
   -6,   7,  26,  31,  65,  56, 25, -20,
  -14,  13,   6,  21,  23,  12, 17, -23,
  -27,  -2,  -5,  12,  17,   6, 10, -25,
  -26,  -4,  -4, -10,   3,   3, 33, -12,
  -35,  -1, -20, -23, -15,  24, 38, -22,
    0,   0,   0,   0,   0,   0,  0,   0,
];

const EG_PAWN_TABLE = [
    0,   0,   0,   0,   0,   0,   0,   0,
  178, 173, 158, 134, 147, 132, 165, 187,
   94, 100,  85,  67,  56,  53,  82,  84,
   32,  24,  13,   5,  -2,   4,  17,  17,
   13,   9,  -3,  -7,  -7,  -8,   3,  -1,
    4,   7,  -6,   1,   0,  -5,  -1,  -8,
   13,   8,   8,  10,  13,   0,   2,  -7,
    0,   0,   0,   0,   0,   0,   0,   0,
];

const MG_KNIGHT_TABLE = [
 -167, -89, -34, -49,  61, -97, -15, -107,
  -73, -41,  72,  36,  23,  62,   7,  -17,
  -47,  60,  37,  65,  84, 129,  73,   44,
   -9,  17,  19,  53,  37,  69,  18,   22,
  -13,   4,  16,  13,  28,  19,  21,   -8,
  -23,  -9,  12,  10,  19,  17,  25,  -16,
  -29, -53, -12,  -3,  -1,  18, -14,  -19,
 -105, -21, -58, -33, -17, -28, -19,  -23,
];

const EG_KNIGHT_TABLE = [
  -58, -38, -13, -28, -31, -27, -63, -99,
  -25,  -8, -25,  -2,  -9, -25, -24, -52,
  -24, -20,  10,   9,  -1,  -9, -19, -41,
  -17,   3,  22,  22,  22,  11,   8, -18,
  -18,  -6,  16,  25,  16,  17,   4, -18,
  -23,  -3,  -1,  15,  10,  -3, -20, -22,
  -42, -20, -10,  -5,  -2, -20, -23, -44,
  -29, -51, -23, -15, -22, -18, -50, -64,
];

const MG_BISHOP_TABLE = [
  -29,   4, -82, -37, -25, -42,   7,  -8,
  -26,  16, -18, -13,  30,  59,  18, -47,
  -16,  37,  43,  40,  35,  50,  37,  -2,
   -4,   5,  19,  50,  37,  37,   7,  -2,
   -6,  13,  13,  26,  34,  12,  10,   4,
    0,  15,  15,  15,  14,  27,  18,  10,
    4,  15,  16,   0,   7,  21,  33,   1,
  -33,  -3, -14, -21, -13, -12, -39, -21,
];

const EG_BISHOP_TABLE = [
  -14, -21, -11,  -8,  -7,  -9, -17, -24,
   -8,  -4,   7, -12,  -3, -13,  -4, -14,
    2,  -8,   0,  -1,  -2,   6,   0,   4,
   -3,   9,  12,   9,  14,  10,   3,   2,
   -6,   3,  13,  19,   7,  10,  -3,  -9,
  -12,  -3,   8,  10,  13,   3,  -7, -15,
  -14, -18,  -7,  -1,   4,  -9, -15, -27,
  -23,  -9, -23,  -5,  -9, -16,  -5, -17,
];

const MG_ROOK_TABLE = [
   32,  42,  32,  51, 63,  9,  31,  43,
   27,  32,  58,  62, 80, 67,  26,  44,
   -5,  19,  26,  36, 17, 45,  61,  16,
  -24, -11,   7,  26, 24, 35,  -8, -20,
  -36, -26, -12,  -1,  9, -7,   6, -23,
  -45, -25, -16, -17,  3,  0,  -5, -33,
  -44, -16, -20,  -9, -1, 11,  -6, -71,
  -19, -13,   1,  17, 16,  7, -37, -26,
];

const EG_ROOK_TABLE = [
   13, 10, 18, 15, 12,  12,   8,   5,
   11, 13, 13, 11, -3,   3,   8,   3,
    7,  7,  7,  5,  4,  -3,  -5,  -3,
    4,  3, 13,  1,  2,   1,  -1,   2,
    3,  5,  8,  4, -5,  -6,  -8, -11,
   -4,  0, -5, -1, -7, -12,  -8, -16,
   -6, -6,  0,  2, -9,  -9, -11,  -3,
   -9,  2,  3, -1, -5, -13,   4, -20,
];

const MG_QUEEN_TABLE = [
  -28,   0,  29,  12,  59,  44,  43,  45,
  -24, -39,  -5,   1, -16,  57,  28,  54,
  -13, -17,   7,   8,  29,  56,  47,  57,
  -27, -27, -16, -16,  -1,  17,  -2,   1,
   -9, -26,  -9, -10,  -2,  -4,   3,  -3,
  -14,   2, -11,  -2,  -5,   2,  14,   5,
  -35,  -8,  11,   2,   8,  15,  -3,   1,
   -1, -18,  -9,  10, -15, -25, -31, -50,
];

const EG_QUEEN_TABLE = [
   -9,  22,  22,  27,  27,  19,  10,  20,
  -17,  20,  32,  41,  58,  25,  30,   0,
  -20,   6,   9,  49,  47,  35,  19,   9,
    3,  22,  24,  45,  57,  40,  57,  36,
  -18,  28,  19,  47,  31,  34,  39,  23,
  -16, -27,  15,   6,   9,  17,  10,   5,
  -22, -23, -30, -16, -16, -23, -36, -32,
  -33, -28, -22, -43,  -5, -32, -20, -41,
];

const MG_KING_TABLE = [
  -65,  23,  16, -15, -56, -34,   2,  13,
   29,  -1, -20,  -7,  -8,  -4, -38, -29,
   -9,  24,   2, -16, -20,   6,  22, -22,
  -17, -20, -12, -27, -30, -25, -14, -36,
  -49,  -1, -27, -39, -46, -44, -33, -51,
  -14, -14, -22, -46, -44, -30, -15, -27,
    1,   7,  -8, -64, -43, -16,   9,   8,
  -15,  36,  12, -54,   8, -28,  24,  14,
];

const EG_KING_TABLE = [
  -74, -35, -18, -18, -11,  15,   4, -17,
  -12,  17,  14,  17,  17,  38,  23,  11,
   10,  17,  23,  15,  20,  45,  44,  13,
   -8,  22,  24,  27,  26,  33,  26,   3,
  -18,  -4,  21,  24,  27,  23,   9, -11,
  -19,  -3,  11,  21,  23,  16,   7,  -9,
  -27, -11,   4,  13,  14,   4,  -5, -17,
  -53, -34, -21, -11, -28, -14, -24, -43,
];

// Center distance for endgame mop-up (0 in center, 6 in corners)
const CENTER_MANHATTAN = new Int8Array(64);
for (let r = 0; r < 8; r++) {
  for (let f = 0; f < 8; f++) {
    const fd = Math.max(3 - f, f - 4);
    const rd = Math.max(3 - r, r - 4);
    CENTER_MANHATTAN[(r << 3) | f] = fd + rd;
  }
}

// Precompute combined piece-square tables: MG_PST[piece][sq64] and EG_PST[piece][sq64]
const MG_TABLES = [null, MG_PAWN_TABLE, MG_KNIGHT_TABLE, MG_BISHOP_TABLE, MG_ROOK_TABLE, MG_QUEEN_TABLE, MG_KING_TABLE];
const EG_TABLES = [null, EG_PAWN_TABLE, EG_KNIGHT_TABLE, EG_BISHOP_TABLE, EG_ROOK_TABLE, EG_QUEEN_TABLE, EG_KING_TABLE];

const MG_PST = Array.from({ length: 16 }, () => new Int16Array(64));
const EG_PST = Array.from({ length: 16 }, () => new Int16Array(64));

for (let type = PAWN; type <= KING; type++) {
  for (let sq = 0; sq < 64; sq++) {
    const flipSq = sq ^ 56; // vertically mirror rank for Black
    MG_PST[WHITE | type][sq] = MG_VALUE[type] + MG_TABLES[type][sq];
    EG_PST[WHITE | type][sq] = EG_VALUE[type] + EG_TABLES[type][sq];
    MG_PST[BLACK | type][sq] = MG_VALUE[type] + MG_TABLES[type][flipSq];
    EG_PST[BLACK | type][sq] = EG_VALUE[type] + EG_TABLES[type][flipSq];
  }
}

const PASSED_PAWN_MG = [0, 5, 10, 20, 35, 60, 100, 0];
const PASSED_PAWN_EG = [0, 10, 20, 40, 75, 125, 200, 0];

// Scratch arrays to avoid GC allocations during search
const wPawnFiles = new Int8Array(8);
const bPawnFiles = new Int8Array(8);
const wPawnMinRank = new Int8Array(8); // closest to promotion (smallest r, 0..7)
const bPawnMaxRank = new Int8Array(8); // closest to promotion (largest r, 0..7)

export function evaluate(board, positionalWeight = 1.0) {
  const b = board.board;
  let mgWhite = 0, egWhite = 0;
  let mgBlack = 0, egBlack = 0;
  let matWhite = 0, matBlack = 0;
  let gamePhase = 0;

  let wBishops = 0, bBishops = 0;
  wPawnFiles.fill(0);
  bPawnFiles.fill(0);
  wPawnMinRank.fill(8);
  bPawnMaxRank.fill(-1);

  const wRookFiles = [];
  const bRookFiles = [];
  const wPawns = [];
  const bPawns = [];

  for (let r = 0; r < 8; r++) {
    const rowBase = r << 4;
    const row64 = r << 3;
    for (let f = 0; f < 8; f++) {
      const p = b[rowBase | f];
      if (p === EMPTY) continue;
      const sq64 = row64 | f;
      const type = p & 7;
      gamePhase += GAME_PHASE_INC[type];

      if ((p & 8) === WHITE) {
        mgWhite += MG_PST[p][sq64];
        egWhite += EG_PST[p][sq64];
        matWhite += MG_VALUE[type];
        if (type === PAWN) {
          wPawnFiles[f]++;
          if (r < wPawnMinRank[f]) wPawnMinRank[f] = r;
          wPawns.push(sq64);
        } else if (type === BISHOP) {
          wBishops++;
        } else if (type === ROOK) {
          wRookFiles.push(f);
          if (r === 1) { mgWhite += 18; egWhite += 28; }
        }
      } else {
        mgBlack += MG_PST[p][sq64];
        egBlack += EG_PST[p][sq64];
        matBlack += MG_VALUE[type];
        if (type === PAWN) {
          bPawnFiles[f]++;
          if (r > bPawnMaxRank[f]) bPawnMaxRank[f] = r;
          bPawns.push(sq64);
        } else if (type === BISHOP) {
          bBishops++;
        } else if (type === ROOK) {
          bRookFiles.push(f);
          if (r === 6) { mgBlack += 18; egBlack += 28; }
        }
      }
    }
  }

  // Fast path for beginner levels with low positional awareness
  if (positionalWeight < 0.99) {
    const mgPhase = Math.min(24, gamePhase);
    const egPhase = 24 - mgPhase;
    const fullScore = (((mgWhite - mgBlack) * mgPhase + (egWhite - egBlack) * egPhase) / 24) | 0;
    const matScore = matWhite - matBlack;
    const blended = Math.round(matScore * (1 - positionalWeight) + fullScore * positionalWeight);
    return board.turn === WHITE ? blended : -blended;
  }

  // Bishop pair
  if (wBishops >= 2) { mgWhite += 32; egWhite += 48; }
  if (bBishops >= 2) { mgBlack += 32; egBlack += 48; }

  // Pawn structure: doubled, isolated, passed
  for (let f = 0; f < 8; f++) {
    if (wPawnFiles[f] > 1) {
      const pen = (wPawnFiles[f] - 1) * 14;
      mgWhite -= pen;
      egWhite -= pen + 6;
    }
    if (wPawnFiles[f] > 0) {
      const left = f > 0 ? wPawnFiles[f - 1] : 0;
      const right = f < 7 ? wPawnFiles[f + 1] : 0;
      if (left === 0 && right === 0) {
        mgWhite -= 12;
        egWhite -= 16;
      }
    }
    if (bPawnFiles[f] > 1) {
      const pen = (bPawnFiles[f] - 1) * 14;
      mgBlack -= pen;
      egBlack -= pen + 6;
    }
    if (bPawnFiles[f] > 0) {
      const left = f > 0 ? bPawnFiles[f - 1] : 0;
      const right = f < 7 ? bPawnFiles[f + 1] : 0;
      if (left === 0 && right === 0) {
        mgBlack -= 12;
        egBlack -= 16;
      }
    }
  }

  // Passed pawns
  for (let i = 0; i < wPawns.length; i++) {
    const sq64 = wPawns[i];
    const r = sq64 >> 3;
    const f = sq64 & 7;
    let passed = true;
    for (let df = -1; df <= 1; df++) {
      const nf = f + df;
      if (nf >= 0 && nf <= 7 && bPawnMaxRank[nf] >= 0) {
        // Any black pawn ahead of white pawn (row < r) blocks passed status
        for (let rr = 0; rr < r; rr++) {
          if (b[(rr << 4) | nf] === (BLACK | PAWN)) {
            passed = false;
            break;
          }
        }
      }
      if (!passed) break;
    }
    if (passed) {
      const adv = 7 - r;
      mgWhite += PASSED_PAWN_MG[adv];
      egWhite += PASSED_PAWN_EG[adv];
    }
  }

  for (let i = 0; i < bPawns.length; i++) {
    const sq64 = bPawns[i];
    const r = sq64 >> 3;
    const f = sq64 & 7;
    let passed = true;
    for (let df = -1; df <= 1; df++) {
      const nf = f + df;
      if (nf >= 0 && nf <= 7 && wPawnMinRank[nf] <= 7) {
        for (let rr = r + 1; rr < 8; rr++) {
          if (b[(rr << 4) | nf] === (WHITE | PAWN)) {
            passed = false;
            break;
          }
        }
      }
      if (!passed) break;
    }
    if (passed) {
      const adv = r;
      mgBlack += PASSED_PAWN_MG[adv];
      egBlack += PASSED_PAWN_EG[adv];
    }
  }

  // Rooks on open / semi-open files
  for (let i = 0; i < wRookFiles.length; i++) {
    const f = wRookFiles[i];
    if (wPawnFiles[f] === 0) {
      if (bPawnFiles[f] === 0) { mgWhite += 22; egWhite += 12; }
      else { mgWhite += 11; egWhite += 6; }
    }
  }
  for (let i = 0; i < bRookFiles.length; i++) {
    const f = bRookFiles[i];
    if (bPawnFiles[f] === 0) {
      if (wPawnFiles[f] === 0) { mgBlack += 22; egBlack += 12; }
      else { mgBlack += 11; egBlack += 6; }
    }
  }

  // Middlegame King Safety (pawn shield)
  const wkSq = board.kingSq[0];
  const bkSq = board.kingSq[1];
  const wkR = wkSq >> 4;
  const wkF = wkSq & 7;
  if (wkR === 7 && (wkF >= 5 || wkF <= 2)) {
    for (let df = -1; df <= 1; df++) {
      const nf = wkF + df;
      if (nf < 0 || nf > 7) continue;
      if (b[(6 << 4) | nf] === (WHITE | PAWN)) mgWhite += 14;
      else if (b[(5 << 4) | nf] === (WHITE | PAWN)) mgWhite += 7;
      else mgWhite -= 12;
    }
  }
  const bkR = bkSq >> 4;
  const bkF = bkSq & 7;
  if (bkR === 0 && (bkF >= 5 || bkF <= 2)) {
    for (let df = -1; df <= 1; df++) {
      const nf = bkF + df;
      if (nf < 0 || nf > 7) continue;
      if (b[(1 << 4) | nf] === (BLACK | PAWN)) mgBlack += 14;
      else if (b[(2 << 4) | nf] === (BLACK | PAWN)) mgBlack += 7;
      else mgBlack -= 12;
    }
  }

  // Tapered score
  const mgPhase = Math.min(24, gamePhase);
  const egPhase = 24 - mgPhase;
  let score = (((mgWhite - mgBlack) * mgPhase + (egWhite - egBlack) * egPhase) / 24) | 0;

  // Endgame mop-up: push losing king to edge & bring winning king close
  if (gamePhase <= 6) {
    const wk64 = sq0x88To64(wkSq);
    const bk64 = sq0x88To64(bkSq);
    const kingDist = Math.abs(wkR - bkR) + Math.abs(wkF - bkF);
    if (matWhite - matBlack >= 250) {
      score += CENTER_MANHATTAN[bk64] * 12 + (14 - kingDist) * 5;
    } else if (matBlack - matWhite >= 250) {
      score -= CENTER_MANHATTAN[wk64] * 12 + (14 - kingDist) * 5;
    }
  }

  // Tempo bonus
  score += board.turn === WHITE ? 10 : -10;

  return board.turn === WHITE ? score : -score;
}
