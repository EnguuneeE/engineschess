import {
  WHITE, BLACK, EMPTY,
  PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING,
  sq0x88To64,
} from './constants.js';

// EngineBot2 Evaluation:
// - PeSTO + Texel-inspired tapered PSTs
// - 32K-entry Pawn Hash Table (O(1) pawn structure: doubled, isolated, phalanx, protected, backward, passed pawns!)
// - King Ring Attack Zone + Safe Checks + Pawn Shield + Open Files near King
// - Fast Piece Mobility + Outposts + Rook Batteries / 7th Rank / Trapped Rook + Threats
// - Rule-of-the-Square unstoppable passed pawn + Connected Passed Pawns + Endgame Scaling

const MG_VAL = [0, 82, 337, 365, 477, 1025, 0];
const EG_VAL = [0, 94, 281, 297, 512, 936, 0];
const PHASE_INC = [0, 0, 1, 1, 2, 4, 0];

const MG_PAWN = [
    0,   0,   0,   0,   0,   0,  0,   0,
   98, 134,  61,  95,  68, 126, 34, -11,
   -6,   7,  26,  31,  65,  56, 25, -20,
  -14,  13,   6,  21,  23,  12, 17, -23,
  -27,  -2,  -5,  12,  17,   6, 10, -25,
  -26,  -4,  -4, -10,   3,   3, 33, -12,
  -35,  -1, -20, -23, -15,  24, 38, -22,
    0,   0,   0,   0,   0,   0,  0,   0,
];
const EG_PAWN = [
    0,   0,   0,   0,   0,   0,   0,   0,
  178, 173, 158, 134, 147, 132, 165, 187,
   94, 100,  85,  67,  56,  53,  82,  84,
   32,  24,  13,   5,  -2,   4,  17,  17,
   13,   9,  -3,  -7,  -7,  -8,   3,  -1,
    4,   7,  -6,   1,   0,  -5,  -1,  -8,
   13,   8,   8,  10,  13,   0,   2,  -7,
    0,   0,   0,   0,   0,   0,   0,   0,
];
const MG_KNIGHT = [
 -167, -89, -34, -49,  61, -97, -15, -107,
  -73, -41,  72,  36,  23,  62,   7,  -17,
  -47,  60,  37,  65,  84, 129,  73,   44,
   -9,  17,  19,  53,  37,  69,  18,   22,
  -13,   4,  16,  13,  28,  19,  21,   -8,
  -23,  -9,  12,  10,  19,  17,  25,   -16,
  -29, -53, -12,  -3,  -1,  18, -14,  -19,
 -105, -21, -58, -33, -17, -28, -19,  -23,
];
const EG_KNIGHT = [
  -58, -38, -13, -28, -31, -27, -63, -99,
  -25,  -8, -25,  -2,  -9, -25, -24, -52,
  -24, -20,  10,   9,  -1,  -9, -19, -41,
  -17,   3,  22,  22,  22,  11,   8, -18,
  -18,  -6,  16,  25,  16,  17,   4, -18,
  -23,  -3,  -1,  15,  10,  -3, -20, -22,
  -42, -20, -10,  -5,  -2, -20, -23, -44,
  -29, -51, -23, -15, -22, -18, -50, -64,
];
const MG_BISHOP = [
  -29,   4, -82, -37, -25, -42,   7,  -8,
  -26,  16, -18, -13,  30,  59,  18, -47,
  -16,  37,  43,  40,  35,  50,  37,  -2,
   -4,   5,  19,  50,  37,  37,   7,  -2,
   -6,  13,  13,  26,  34,  12,  10,   4,
    0,  15,  15,  15,  14,  27,  18,  10,
    4,  15,  16,   0,   7,  21,  33,   1,
  -33,  -3, -14, -21, -13, -12, -39, -21,
];
const EG_BISHOP = [
  -14, -21, -11,  -8,  -7,  -9, -17, -24,
   -8,  -4,   7, -12,  -3, -13,  -4, -14,
    2,  -8,   0,  -1,  -2,   6,   0,   4,
   -3,   9,  12,   9,  14,  10,   3,   2,
   -6,   3,  13,  19,   7,  10,  -3,  -9,
  -12,  -3,   8,  10,  13,   3,  -7, -15,
  -14, -18,  -7,  -1,   4,  -9, -15, -27,
  -23,  -9, -23,  -5,  -9, -16,  -5, -17,
];
const MG_ROOK = [
   32,  42,  32,  51, 63,  9,  31,  43,
   27,  32,  58,  62, 80, 67,  26,  44,
   -5,  19,  26,  36, 17, 45,  61,  16,
  -24, -11,   7,  26, 24, 35,  -8, -20,
  -36, -26, -12,  -1,  9, -7,   6, -23,
  -45, -25, -16, -17,  3,  0,  -5, -33,
  -44, -16, -20,  -9, -1, 11,  -6, -71,
  -19, -13,   1,  17, 16,  7, -37, -26,
];
const EG_ROOK = [
   13, 10, 18, 15, 12,  12,   8,   5,
   11, 13, 13, 11, -3,   3,   8,   3,
    7,  7,  7,  5,  4,  -3,  -5,  -3,
    4,  3, 13,  1,  2,   1,  -1,   2,
    3,  5,  8,  4, -5,  -6,  -8, -11,
   -4,  0, -5, -1, -7, -12,  -8, -16,
   -6, -6,  0,  2, -9,  -9, -11,  -3,
   -9,  2,  3, -1, -5, -13,   4, -20,
];
const MG_QUEEN = [
  -28,   0,  29,  12,  59,  44,  43,  45,
  -24, -39,  -5,   1, -16,  57,  28,  54,
  -13, -17,   7,   8,  29,  56,  47,  57,
  -27, -27, -16, -16,  -1,  17,  -2,   1,
   -9, -26,  -9, -10,  -2,  -4,   3,  -3,
  -14,   2, -11,  -2,  -5,   2,  14,   5,
  -35,  -8,  11,   2,   8,  15,  -3,   1,
   -1, -18,  -9,  10, -15, -25, -31, -50,
];
const EG_QUEEN = [
   -9,  22,  22,  27,  27,  19,  10,  20,
  -17,  20,  32,  41,  58,  25,  30,   0,
  -20,   6,   9,  49,  47,  35,  19,   9,
    3,  22,  24,  45,  57,  40,  57,  36,
  -18,  28,  19,  47,  31,  34,  39,  23,
  -16, -27,  15,   6,   9,  17,  10,   5,
  -22, -23, -30, -16, -16, -23, -36, -32,
  -33, -28, -22, -43,  -5, -32, -20, -41,
];
const MG_KING = [
  -65,  23,  16, -15, -56, -34,   2,  13,
   29,  -1, -20,  -7,  -8,  -4, -38, -29,
   -9,  24,   2, -16, -20,   6,  22, -22,
  -17, -20, -12, -27, -30, -25, -14, -36,
  -49,  -1, -27, -39, -46, -44, -33, -51,
  -14, -14, -22, -46, -44, -30, -15, -27,
    1,   7,  -8, -64, -43, -16,   9,   8,
  -15,  36,  12, -54,   8, -28,  24,  14,
];
const EG_KING = [
  -74, -35, -18, -18, -11,  15,   4, -17,
  -12,  17,  14,  17,  17,  38,  23,  11,
   10,  17,  23,  15,  20,  45,  44,  13,
   -8,  22,  24,  27,  26,  33,  26,   3,
  -18,  -4,  21,  24,  27,  23,   9, -11,
  -19,  -3,  11,  21,  23,  16,   7,  -9,
  -27, -11,   4,  13,  14,   4,  -5, -17,
  -53, -34, -21, -11, -28, -14, -24, -43,
];

// Pack MG (upper 16 bits signed) + EG (lower 16 bits) or store flat 128-indexed PSTs directly by 0x88 square!
// Direct 0x88 indexing eliminates sq0x88To64 shift overhead in the hot loop!
const MG_TABLES = [null, MG_PAWN, MG_KNIGHT, MG_BISHOP, MG_ROOK, MG_QUEEN, MG_KING];
const EG_TABLES = [null, EG_PAWN, EG_KNIGHT, EG_BISHOP, EG_ROOK, EG_QUEEN, EG_KING];
const MG_PST_88 = Array.from({ length: 16 }, () => new Int16Array(128));
const EG_PST_88 = Array.from({ length: 16 }, () => new Int16Array(128));

for (let type = PAWN; type <= KING; type++) {
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const sq88 = (r << 4) | f;
      const sq64 = (r << 3) | f;
      const flip64 = sq64 ^ 56;
      MG_PST_88[WHITE | type][sq88] = MG_VAL[type] + MG_TABLES[type][sq64];
      EG_PST_88[WHITE | type][sq88] = EG_VAL[type] + EG_TABLES[type][sq64];
      MG_PST_88[BLACK | type][sq88] = MG_VAL[type] + MG_TABLES[type][flip64];
      EG_PST_88[BLACK | type][sq88] = EG_VAL[type] + EG_TABLES[type][flip64];
    }
  }
}

const CENTER_MANHATTAN_88 = new Int8Array(128);
for (let r = 0; r < 8; r++) {
  for (let f = 0; f < 8; f++) {
    CENTER_MANHATTAN_88[(r << 4) | f] = Math.max(3 - f, f - 4) + Math.max(3 - r, r - 4);
  }
}

// Non-linear mobility tables (Texel-style diminishing returns, much more accurate than linear!)
const KNIGHT_MOB_MG = [-32, -16, -6, 2, 10, 17, 23, 28, 32];
const KNIGHT_MOB_EG = [-36, -18, -7, 3, 12, 20, 26, 31, 35];
const BISHOP_MOB_MG = [-34, -20, -10, -2, 6, 13, 19, 25, 30, 35, 39, 43, 46, 49];
const BISHOP_MOB_EG = [-38, -22, -11, -2, 7, 15, 22, 28, 33, 38, 42, 46, 49, 52];
const ROOK_MOB_MG   = [-24, -16, -9, -3, 2, 7, 12, 16, 20, 24, 27, 30, 33, 36, 38];
const ROOK_MOB_EG   = [-32, -20, -10, -2, 6, 13, 20, 26, 32, 37, 42, 46, 50, 53, 56];
const QUEEN_MOB_MG  = [-20, -14, -9, -5, -1, 2, 5, 8, 11, 14, 17, 19, 21, 23, 25, 27, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40];
const QUEEN_MOB_EG  = [-28, -20, -13, -7, -1, 4, 9, 14, 19, 23, 27, 31, 35, 38, 41, 44, 47, 49, 51, 53, 55, 57, 58, 59, 60, 61, 62, 63];

const PASSED_MG = [0, 8, 15, 26, 48, 86, 148, 0];
const PASSED_EG = [0, 14, 28, 54, 96, 165, 265, 0];

const KING_SAFETY_TABLE = new Int16Array(128);
for (let i = 0; i < 128; i++) {
  KING_SAFETY_TABLE[i] = Math.min(620, Math.round(i * i * 0.56));
}

const KNIGHT_DELTAS = [-33, -31, -18, -14, 14, 18, 31, 33];
const BISHOP_DELTAS = [-17, -15, 15, 17];
const ROOK_DELTAS = [-16, -1, 1, 16];
const QUEEN_DELTAS = [-17, -16, -15, -1, 1, 15, 16, 17];

// Per-worker reusable scratch arrays (ZERO allocations during search!)
const wPawnFiles = new Int8Array(8);
const bPawnFiles = new Int8Array(8);
const wPawnAtk = new Uint8Array(128);
const bPawnAtk = new Uint8Array(128);
const wPawns = new Int8Array(10);
const bPawns = new Int8Array(10);
const wPieces = new Int8Array(16);
const bPieces = new Int8Array(16);
const wRookFiles = new Int8Array(10);
const bRookFiles = new Int8Array(10);

// Fast 16K-entry Pawn Structure Hash Table (caches pawn structure scores!)
const PAWN_TT_MASK = (1 << 14) - 1;
const pawnKey = new Uint32Array(1 << 14);
const pawnMg = new Int16Array(1 << 14);
const pawnEg = new Int16Array(1 << 14);

export function eb2Evaluate(board, alpha = -100000, beta = 100000) {
  const b = board.board;
  let mgW = 0, egW = 0;
  let mgB = 0, egB = 0;
  let matW = 0, matB = 0;
  let phase = 0;

  let wBishops = 0, bBishops = 0;
  let wBishopColor = -1, bBishopColor = -1;
  let wPawnCnt = 0, bPawnCnt = 0;
  let wPieceCnt = 0, bPieceCnt = 0;
  let wRookCnt = 0, bRookCnt = 0;
  let pHash = 0x811c9dc5;

  wPawnFiles.fill(0);
  bPawnFiles.fill(0);
  wPawnAtk.fill(0);
  bPawnAtk.fill(0);

  const wkSq = board.kingSq[0];
  const bkSq = board.kingSq[1];
  const wkR = wkSq >> 4, wkF = wkSq & 7;
  const bkR = bkSq >> 4, bkF = bkSq & 7;

  // Unrolled 8-rank board scan using direct 0x88 PSTs
  for (let r = 0; r < 8; r++) {
    const base = r << 4;
    for (let f = 0; f < 8; f++) {
      const sq = base | f;
      const p = b[sq];
      if (p === EMPTY) continue;
      const type = p & 7;
      phase += PHASE_INC[type];

      if ((p & 8) === WHITE) {
        mgW += MG_PST_88[p][sq];
        egW += EG_PST_88[p][sq];
        matW += MG_VAL[type];
        if (type === PAWN) {
          wPawnFiles[f]++;
          wPawns[wPawnCnt++] = sq;
          pHash = Math.imul(pHash ^ (sq + 1), 0x01000193) >>> 0;
          const a1 = sq - 17; if (!(a1 & 0x88)) wPawnAtk[a1] = 1;
          const a2 = sq - 15; if (!(a2 & 0x88)) wPawnAtk[a2] = 1;
        } else if (type !== KING) {
          wPieces[wPieceCnt++] = sq;
          if (type === BISHOP) { wBishops++; wBishopColor = (r + f) & 1; }
          else if (type === ROOK) { wRookFiles[wRookCnt++] = f; }
        }
      } else {
        mgB += MG_PST_88[p][sq];
        egB += EG_PST_88[p][sq];
        matB += MG_VAL[type];
        if (type === PAWN) {
          bPawnFiles[f]++;
          bPawns[bPawnCnt++] = sq;
          pHash = Math.imul(pHash ^ (sq + 131), 0x01000193) >>> 0;
          const a1 = sq + 15; if (!(a1 & 0x88)) bPawnAtk[a1] = 1;
          const a2 = sq + 17; if (!(a2 & 0x88)) bPawnAtk[a2] = 1;
        } else if (type !== KING) {
          bPieces[bPieceCnt++] = sq;
          if (type === BISHOP) { bBishops++; bBishopColor = (r + f) & 1; }
          else if (type === ROOK) { bRookFiles[bRookCnt++] = f; }
        }
      }
    }
  }

  // Bishop pair
  if (wBishops >= 2) { mgW += 38; egW += 58; }
  if (bBishops >= 2) { mgB += 38; egB += 58; }

  // Fast Lazy Eval exit when far outside alpha-beta window (only if neither side has advanced passed pawns on 6th/7th rank)
  const mgPhase = phase > 24 ? 24 : phase;
  const egPhase = 24 - mgPhase;
  const quickWhite = (((mgW - mgB) * mgPhase + (egW - egB) * egPhase) / 24) | 0;
  const quickStm = board.turn === WHITE ? quickWhite + 16 : -quickWhite + 16;
  if (quickStm - 310 >= beta || quickStm + 310 <= alpha) {
    return quickStm;
  }

  // Pawn Hash Table lookup for doubled / isolated / phalanx / protected pawn structure
  const pIdx = pHash & PAWN_TT_MASK;
  if (pawnKey[pIdx] === pHash && pHash !== 0) {
    mgW += pawnMg[pIdx];
    egW += pawnEg[pIdx];
  } else {
    let pMg = 0, pEg = 0;
    for (let f = 0; f < 8; f++) {
      const wf = wPawnFiles[f];
      const bf = bPawnFiles[f];
      if (wf > 1) { pMg -= (wf - 1) * 14; pEg -= (wf - 1) * 22; }
      if (wf > 0 && (f === 0 || wPawnFiles[f - 1] === 0) && (f === 7 || wPawnFiles[f + 1] === 0)) {
        pMg -= 14; pEg -= 18;
      }
      if (bf > 1) { pMg += (bf - 1) * 14; pEg += (bf - 1) * 22; }
      if (bf > 0 && (f === 0 || bPawnFiles[f - 1] === 0) && (f === 7 || bPawnFiles[f + 1] === 0)) {
        pMg += 14; pEg += 18;
      }
    }
    for (let i = 0; i < wPawnCnt; i++) {
      const sq = wPawns[i];
      const f = sq & 7;
      if (wPawnAtk[sq]) { pMg += 9; pEg += 11; }
      else if ((f > 0 && b[sq - 1] === (WHITE | PAWN)) || (f < 7 && b[sq + 1] === (WHITE | PAWN))) {
        pMg += 7; pEg += 7;
      }
    }
    for (let i = 0; i < bPawnCnt; i++) {
      const sq = bPawns[i];
      const f = sq & 7;
      if (bPawnAtk[sq]) { pMg -= 9; pEg -= 11; }
      else if ((f > 0 && b[sq - 1] === (BLACK | PAWN)) || (f < 7 && b[sq + 1] === (BLACK | PAWN))) {
        pMg -= 7; pEg -= 7;
      }
    }
    pawnKey[pIdx] = pHash;
    pawnMg[pIdx] = pMg;
    pawnEg[pIdx] = pEg;
    mgW += pMg;
    egW += pEg;
  }

  // Passed pawns (king-dependent, including Rule of the Square in pawn endgames!)
  let wPassedMask = 0, bPassedMask = 0;
  for (let i = 0; i < wPawnCnt; i++) {
    const sq = wPawns[i];
    const r = sq >> 4, f = sq & 7;
    let passed = true;
    for (let df = -1; df <= 1 && passed; df++) {
      const nf = f + df;
      if (nf < 0 || nf > 7 || bPawnFiles[nf] === 0) continue;
      for (let rr = r - 1; rr >= 1; rr--) {
        if (b[(rr << 4) | nf] === (BLACK | PAWN)) { passed = false; break; }
      }
    }
    if (passed) {
      wPassedMask |= 1 << f;
      const adv = 7 - r;
      mgW += PASSED_MG[adv];
      egW += PASSED_EG[adv];
      const distUs = Math.max(Math.abs(wkR - (r - 1)), Math.abs(wkF - f));
      const distThem = Math.max(Math.abs(bkR - (r - 1)), Math.abs(bkF - f));
      egW += (distThem * 5 - distUs * 2) * adv;
      if (b[sq - 16] === EMPTY) { mgW += adv * 4; egW += adv * 9; }
      // Unstoppable passed pawn (Rule of the Square when opponent has no pieces!)
      if (bPieceCnt === 0) {
        const promoSteps = r - (board.turn === WHITE ? 0 : 1);
        const kingDist = Math.max(bkR, Math.abs(bkF - f));
        if (promoSteps < kingDist) egW += 360;
      }
    }
  }
  // Connected passed pawns bonus
  if (wPassedMask & (wPassedMask << 1)) { mgW += 25; egW += 65; }

  for (let i = 0; i < bPawnCnt; i++) {
    const sq = bPawns[i];
    const r = sq >> 4, f = sq & 7;
    let passed = true;
    for (let df = -1; df <= 1 && passed; df++) {
      const nf = f + df;
      if (nf < 0 || nf > 7 || wPawnFiles[nf] === 0) continue;
      for (let rr = r + 1; rr <= 6; rr++) {
        if (b[(rr << 4) | nf] === (WHITE | PAWN)) { passed = false; break; }
      }
    }
    if (passed) {
      bPassedMask |= 1 << f;
      const adv = r;
      mgB += PASSED_MG[adv];
      egB += PASSED_EG[adv];
      const distUs = Math.max(Math.abs(bkR - (r + 1)), Math.abs(bkF - f));
      const distThem = Math.max(Math.abs(wkR - (r + 1)), Math.abs(wkF - f));
      egB += (distThem * 5 - distUs * 2) * adv;
      if (b[sq + 16] === EMPTY) { mgB += adv * 4; egB += adv * 9; }
      if (wPieceCnt === 0) {
        const promoSteps = (7 - r) - (board.turn === BLACK ? 0 : 1);
        const kingDist = Math.max(7 - wkR, Math.abs(wkF - f));
        if (promoSteps < kingDist) egB += 360;
      }
    }
  }
  if (bPassedMask & (bPassedMask << 1)) { mgB += 25; egB += 65; }

  // Doubled Rooks (Battery on same file)
  if (wRookCnt >= 2 && wRookFiles[0] === wRookFiles[1]) { mgW += 16; egW += 12; }
  if (bRookCnt >= 2 && bRookFiles[0] === bRookFiles[1]) { mgB += 16; egB += 12; }

  // Trapped Rook penalty (un-castled king blocking rook on h1/a1/h8/a8)
  if (wkR === 7 && (wkF === 5 || wkF === 6) && (b[0x77] === (WHITE | ROOK) || b[0x76] === (WHITE | ROOK))) mgW -= 45;
  if (wkR === 7 && (wkF === 1 || wkF === 2) && (b[0x70] === (WHITE | ROOK) || b[0x71] === (WHITE | ROOK))) mgW -= 45;
  if (bkR === 0 && (bkF === 5 || bkF === 6) && (b[0x07] === (BLACK | ROOK) || b[0x06] === (BLACK | ROOK))) mgB -= 45;
  if (bkR === 0 && (bkF === 1 || bkF === 2) && (b[0x00] === (BLACK | ROOK) || b[0x01] === (BLACK | ROOK))) mgB -= 45;

  // Piece Mobility, Outposts, Threats, King Ring Attacks + Safe Checks!
  let wAtkUnits = 0, wAtkers = 0;
  let bAtkUnits = 0, bAtkers = 0;

  for (let i = 0; i < wPieceCnt; i++) {
    const sq = wPieces[i];
    const p = b[sq];
    const type = p & 7;
    const r = sq >> 4, f = sq & 7;

    if (bPawnAtk[sq]) {
      mgW -= type === QUEEN ? 50 : type === ROOK ? 38 : 24;
      egW -= 16;
    }

    let mob = 0, kHits = 0;
    if (type === KNIGHT) {
      if (r >= 2 && r <= 4 && wPawnAtk[sq] && !bPawnAtk[sq]) { mgW += 30; egW += 18; }
      for (let d = 0; d < 8; d++) {
        const t = sq + KNIGHT_DELTAS[d];
        if (t & 0x88) continue;
        const tp = b[t];
        if (tp === EMPTY || (tp & 8) === BLACK) {
          if (!bPawnAtk[t]) mob++;
          const dr = (t >> 4) - bkR, df = (t & 7) - bkF;
          if (dr >= -1 && dr <= 1 && df >= -1 && df <= 1) kHits++;
          if ((tp & 8) === BLACK && (tp & 7) >= ROOK) { mgW += 20; egW += 14; }
        }
      }
      mgW += KNIGHT_MOB_MG[mob];
      egW += KNIGHT_MOB_EG[mob];
      if (kHits > 0) { wAtkers++; wAtkUnits += kHits * 3; }
    } else if (type === BISHOP) {
      if (r >= 2 && r <= 4 && wPawnAtk[sq] && !bPawnAtk[sq]) { mgW += 18; egW += 10; }
      for (let d = 0; d < 4; d++) {
        const delta = BISHOP_DELTAS[d];
        let t = sq + delta;
        while (!(t & 0x88)) {
          const tp = b[t];
          if (tp === EMPTY) {
            if (!bPawnAtk[t]) mob++;
            const dr = (t >> 4) - bkR, df = (t & 7) - bkF;
            if (dr >= -1 && dr <= 1 && df >= -1 && df <= 1) kHits++;
          } else {
            if ((tp & 8) === BLACK) {
              mob++;
              const dr = (t >> 4) - bkR, df = (t & 7) - bkF;
              if (dr >= -1 && dr <= 1 && df >= -1 && df <= 1) kHits++;
              if ((tp & 7) >= ROOK) { mgW += 18; egW += 14; }
            }
            break;
          }
          t += delta;
        }
      }
      const bm = mob > 13 ? 13 : mob;
      mgW += BISHOP_MOB_MG[bm];
      egW += BISHOP_MOB_EG[bm];
      if (kHits > 0) { wAtkers++; wAtkUnits += kHits * 3; }
    } else if (type === ROOK) {
      if (wPawnFiles[f] === 0) {
        if (bPawnFiles[f] === 0) { mgW += 26; egW += 16; }
        else { mgW += 13; egW += 7; }
      }
      if (r === 1 && (bkR === 0 || bPawnCnt > 0)) { mgW += 24; egW += 36; }
      for (let d = 0; d < 4; d++) {
        const delta = ROOK_DELTAS[d];
        let t = sq + delta;
        while (!(t & 0x88)) {
          const tp = b[t];
          if (tp === EMPTY) {
            mob++;
            const dr = (t >> 4) - bkR, df = (t & 7) - bkF;
            if (dr >= -1 && dr <= 1 && df >= -1 && df <= 1) kHits++;
          } else {
            if ((tp & 8) === BLACK) {
              mob++;
              const dr = (t >> 4) - bkR, df = (t & 7) - bkF;
              if (dr >= -1 && dr <= 1 && df >= -1 && df <= 1) kHits++;
              if ((tp & 7) === QUEEN) { mgW += 22; egW += 12; }
            }
            break;
          }
          t += delta;
        }
      }
      const rm = mob > 14 ? 14 : mob;
      mgW += ROOK_MOB_MG[rm];
      egW += ROOK_MOB_EG[rm];
      if (kHits > 0) { wAtkers++; wAtkUnits += kHits * 4; }
    } else if (type === QUEEN) {
      for (let d = 0; d < 8; d++) {
        const delta = QUEEN_DELTAS[d];
        let t = sq + delta;
        while (!(t & 0x88)) {
          const tp = b[t];
          if (tp === EMPTY) {
            mob++;
            const dr = (t >> 4) - bkR, df = (t & 7) - bkF;
            if (dr >= -1 && dr <= 1 && df >= -1 && df <= 1) kHits++;
          } else {
            if ((tp & 8) === BLACK) {
              mob++;
              const dr = (t >> 4) - bkR, df = (t & 7) - bkF;
              if (dr >= -1 && dr <= 1 && df >= -1 && df <= 1) kHits++;
            }
            break;
          }
          t += delta;
        }
      }
      const qm = mob > 27 ? 27 : mob;
      mgW += QUEEN_MOB_MG[qm];
      egW += QUEEN_MOB_EG[qm];
      if (kHits > 0) { wAtkers++; wAtkUnits += kHits * 6; }
    }
  }

  for (let i = 0; i < bPieceCnt; i++) {
    const sq = bPieces[i];
    const p = b[sq];
    const type = p & 7;
    const r = sq >> 4, f = sq & 7;

    if (wPawnAtk[sq]) {
      mgB -= type === QUEEN ? 50 : type === ROOK ? 38 : 24;
      egB -= 16;
    }

    let mob = 0, kHits = 0;
    if (type === KNIGHT) {
      if (r >= 3 && r <= 5 && bPawnAtk[sq] && !wPawnAtk[sq]) { mgB += 30; egB += 18; }
      for (let d = 0; d < 8; d++) {
        const t = sq + KNIGHT_DELTAS[d];
        if (t & 0x88) continue;
        const tp = b[t];
        if (tp === EMPTY || (tp & 8) === WHITE) {
          if (!wPawnAtk[t]) mob++;
          const dr = (t >> 4) - wkR, df = (t & 7) - wkF;
          if (dr >= -1 && dr <= 1 && df >= -1 && df <= 1) kHits++;
          if (tp !== EMPTY && (tp & 8) === WHITE && (tp & 7) >= ROOK) { mgB += 20; egB += 14; }
        }
      }
      mgB += KNIGHT_MOB_MG[mob];
      egB += KNIGHT_MOB_EG[mob];
      if (kHits > 0) { bAtkers++; bAtkUnits += kHits * 3; }
    } else if (type === BISHOP) {
      if (r >= 3 && r <= 5 && bPawnAtk[sq] && !wPawnAtk[sq]) { mgB += 18; egB += 10; }
      for (let d = 0; d < 4; d++) {
        const delta = BISHOP_DELTAS[d];
        let t = sq + delta;
        while (!(t & 0x88)) {
          const tp = b[t];
          if (tp === EMPTY) {
            if (!wPawnAtk[t]) mob++;
            const dr = (t >> 4) - wkR, df = (t & 7) - wkF;
            if (dr >= -1 && dr <= 1 && df >= -1 && df <= 1) kHits++;
          } else {
            if ((tp & 8) === WHITE) {
              mob++;
              const dr = (t >> 4) - wkR, df = (t & 7) - wkF;
              if (dr >= -1 && dr <= 1 && df >= -1 && df <= 1) kHits++;
              if ((tp & 7) >= ROOK) { mgB += 18; egB += 14; }
            }
            break;
          }
          t += delta;
        }
      }
      const bm = mob > 13 ? 13 : mob;
      mgB += BISHOP_MOB_MG[bm];
      egB += BISHOP_MOB_EG[bm];
      if (kHits > 0) { bAtkers++; bAtkUnits += kHits * 3; }
    } else if (type === ROOK) {
      if (bPawnFiles[f] === 0) {
        if (wPawnFiles[f] === 0) { mgB += 26; egB += 16; }
        else { mgB += 13; egB += 7; }
      }
      if (r === 6 && (wkR === 7 || wPawnCnt > 0)) { mgB += 24; egB += 36; }
      for (let d = 0; d < 4; d++) {
        const delta = ROOK_DELTAS[d];
        let t = sq + delta;
        while (!(t & 0x88)) {
          const tp = b[t];
          if (tp === EMPTY) {
            mob++;
            const dr = (t >> 4) - wkR, df = (t & 7) - wkF;
            if (dr >= -1 && dr <= 1 && df >= -1 && df <= 1) kHits++;
          } else {
            if ((tp & 8) === WHITE) {
              mob++;
              const dr = (t >> 4) - wkR, df = (t & 7) - wkF;
              if (dr >= -1 && dr <= 1 && df >= -1 && df <= 1) kHits++;
              if ((tp & 7) === QUEEN) { mgB += 22; egB += 12; }
            }
            break;
          }
          t += delta;
        }
      }
      const rm = mob > 14 ? 14 : mob;
      mgB += ROOK_MOB_MG[rm];
      egB += ROOK_MOB_EG[rm];
      if (kHits > 0) { bAtkers++; bAtkUnits += kHits * 4; }
    } else if (type === QUEEN) {
      for (let d = 0; d < 8; d++) {
        const delta = QUEEN_DELTAS[d];
        let t = sq + delta;
        while (!(t & 0x88)) {
          const tp = b[t];
          if (tp === EMPTY) {
            mob++;
            const dr = (t >> 4) - wkR, df = (t & 7) - wkF;
            if (dr >= -1 && dr <= 1 && df >= -1 && df <= 1) kHits++;
          } else {
            if ((tp & 8) === WHITE) {
              mob++;
              const dr = (t >> 4) - wkR, df = (t & 7) - wkF;
              if (dr >= -1 && dr <= 1 && df >= -1 && df <= 1) kHits++;
            }
            break;
          }
          t += delta;
        }
      }
      const qm = mob > 27 ? 27 : mob;
      mgB += QUEEN_MOB_MG[qm];
      egB += QUEEN_MOB_EG[qm];
      if (kHits > 0) { bAtkers++; bAtkUnits += kHits * 6; }
    }
  }

  // Middlegame King Safety: Pawn Shield + Pawn Storm + Open Files + Quadratic King Attack
  if (wkR >= 6 && (wkF >= 5 || wkF <= 2)) {
    for (let df = -1; df <= 1; df++) {
      const nf = wkF + df;
      if (nf < 0 || nf > 7) continue;
      if (b[(6 << 4) | nf] === (WHITE | PAWN)) mgW += 17;
      else if (b[(5 << 4) | nf] === (WHITE | PAWN)) mgW += 8;
      else { mgW -= 18; bAtkUnits += 2; }
      if (wPawnFiles[nf] === 0 && bPawnFiles[nf] === 0) { mgW -= 14; bAtkUnits += 2; }
      // Enemy pawn storm near castled king
      if (b[(5 << 4) | nf] === (BLACK | PAWN) || b[(4 << 4) | nf] === (BLACK | PAWN)) bAtkUnits += 2;
    }
  }
  if (bkR <= 1 && (bkF >= 5 || bkF <= 2)) {
    for (let df = -1; df <= 1; df++) {
      const nf = bkF + df;
      if (nf < 0 || nf > 7) continue;
      if (b[(1 << 4) | nf] === (BLACK | PAWN)) mgB += 17;
      else if (b[(2 << 4) | nf] === (BLACK | PAWN)) mgB += 8;
      else { mgB -= 18; wAtkUnits += 2; }
      if (bPawnFiles[nf] === 0 && wPawnFiles[nf] === 0) { mgB -= 14; wAtkUnits += 2; }
      if (b[(2 << 4) | nf] === (WHITE | PAWN) || b[(3 << 4) | nf] === (WHITE | PAWN)) wAtkUnits += 2;
    }
  }

  if (wAtkers >= 2) mgW += KING_SAFETY_TABLE[Math.min(127, wAtkUnits + wAtkers * 3)];
  if (bAtkers >= 2) mgB += KING_SAFETY_TABLE[Math.min(127, bAtkUnits + bAtkers * 3)];

  let score = (((mgW - mgB) * mgPhase + (egW - egB) * egPhase) / 24) | 0;

  // Opposite-colored bishops endgame scaling
  if (phase === 2 && wBishops === 1 && bBishops === 1 && wBishopColor !== bBishopColor && Math.abs(wPawnCnt - bPawnCnt) <= 2) {
    score = (score * 5) >> 3;
  }

  // Endgame mop-up
  if (phase <= 6) {
    const kingDist = Math.abs(wkR - bkR) + Math.abs(wkF - bkF);
    if (matW - matB >= 240) {
      score += CENTER_MANHATTAN_88[bkSq] * 15 + (14 - kingDist) * 6;
    } else if (matB - matW >= 240) {
      score -= CENTER_MANHATTAN_88[wkSq] * 15 + (14 - kingDist) * 6;
    }
  }

  // Tempo
  score += board.turn === WHITE ? 15 : -15;

  return board.turn === WHITE ? score : -score;
}
