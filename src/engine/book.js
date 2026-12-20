import { ChessBoard } from './chess.js';
import { moveToUci } from './constants.js';

// Opening repertoire defined in UCI move lists so every position key is guaranteed valid
const OPENING_LINES = [
  // Italian Game & Giuoco Piano / Two Knights
  ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'c2c3', 'g8f6', 'd2d3', 'd7d6', 'e1g1', 'e8g8'],
  ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'd2d3', 'f8c5', 'c2c3', 'd7d6', 'e1g1', 'e8g8'],
  ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'f3g5', 'd7d5', 'e4d5', 'c6a5'],

  // Ruy Lopez
  ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5a4', 'g8f6', 'e1g1', 'f8e7', 'f1e1', 'b7b5', 'a4b3', 'd7d6'],
  ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'g8f6', 'e1g1', 'f6e4', 'd2d4', 'f8e7'],

  // Scotch Game
  ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'd2d4', 'e5d4', 'f3d4', 'g8f6', 'b1c3', 'f8b4'],

  // Four Knights
  ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'b1c3', 'g8f6', 'f1b5', 'f8b4', 'e1g1', 'e8g8'],

  // Petrov Defense
  ['e2e4', 'e7e5', 'g1f3', 'g8f6', 'f3e5', 'd7d6', 'e5f3', 'f6e4', 'd2d4', 'd6d5'],

  // Sicilian Defense (Open, Najdorf, Classical, Alapin)
  ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3', 'a7a6', 'f1e2', 'e7e5'],
  ['e2e4', 'c7c5', 'g1f3', 'b8c6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3', 'e7e5'],
  ['e2e4', 'c7c5', 'g1f3', 'e7e6', 'd2d4', 'c5d4', 'f3d4', 'b8c6', 'b1c3', 'd8c7'],
  ['e2e4', 'c7c5', 'c2c3', 'g8f6', 'e4e5', 'f6d5', 'd2d4', 'c5d4'],

  // French Defense
  ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'b1c3', 'g8f6', 'e4e5', 'f6d7', 'f2f4', 'c7c5'],
  ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'e4e5', 'c7c5', 'c2c3', 'b8c6', 'g1f3', 'd8b6'],

  // Caro-Kann Defense
  ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'b1c3', 'd5e4', 'c3e4', 'c8f5', 'e4g3', 'f5g6'],
  ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'e4e5', 'c8f5', 'g1f3', 'e7e6', 'f1e2', 'c6c5'],

  // Scandinavian Defense
  ['e2e4', 'd7d5', 'e4d5', 'd8d5', 'b1c3', 'd5a5', 'd2d4', 'g8f6', 'g1f3', 'c7c6'],

  // Queen's Gambit Declined & Accepted
  ['d2d4', 'd7d5', 'c2c4', 'e7e6', 'b1c3', 'g8f6', 'c1g5', 'f8e7', 'e2e3', 'e8g8', 'g1f3', 'b8d7'],
  ['d2d4', 'd7d5', 'c2c4', 'd5c4', 'g1f3', 'g8f6', 'e2e3', 'e7e6', 'f1c4', 'c7c5'],

  // Slav Defense
  ['d2d4', 'd7d5', 'c2c4', 'c7c6', 'g1f3', 'g8f6', 'b1c3', 'd5c4', 'a2a4', 'c8f5'],

  // London System
  ['d2d4', 'd7d5', 'c1f4', 'g8f6', 'e2e3', 'c7c5', 'c2c3', 'b8c6', 'b1d2', 'e7e6'],
  ['d2d4', 'g8f6', 'c1f4', 'd7d5', 'e2e3', 'e7e6', 'g1f3', 'f8d6', 'f4g3', 'e8g8'],

  // King's Indian Defense
  ['d2d4', 'g8f6', 'c2c4', 'g7g6', 'b1c3', 'f8g7', 'e2e4', 'd7d6', 'g1f3', 'e8g8', 'f1e2', 'e7e5'],

  // Nimzo-Indian / Queen's Indian
  ['d2d4', 'g8f6', 'c2c4', 'e7e6', 'b1c3', 'f8b4', 'e2e3', 'e8g8', 'f1d3', 'd7d5', 'g1f3', 'c7c5'],

  // English Opening
  ['c2c4', 'e7e5', 'b1c3', 'g8f6', 'g1f3', 'b8c6', 'g2g3', 'f8b4', 'f1g2', 'e8g8'],
  ['c2c4', 'c7c5', 'b1c3', 'b8c6', 'g1f3', 'g8f6', 'g2g3', 'g7g6', 'f1g2', 'f8g7'],

  // Reti Opening
  ['g1f3', 'd7d5', 'c2c4', 'e7e6', 'g2g3', 'g8f6', 'f1g2', 'f8e7', 'e1g1', 'e8g8'],
];

let bookMap = null;

function buildBook() {
  const map = new Map();
  for (const line of OPENING_LINES) {
    const b = new ChessBoard();
    for (const uci of line) {
      const key = b.toBookKey();
      const m = b.uciToMove(uci);
      if (!m) break;
      let entries = map.get(key);
      if (!entries) {
        entries = new Map();
        map.set(key, entries);
      }
      entries.set(uci, (entries.get(uci) || 0) + 1);
      b.makeMove(m, false);
    }
  }
  return map;
}

export function isBookMove(board, uci, maxPly = 12) {
  if (board.history.length >= maxPly) return false;
  if (!bookMap) bookMap = buildBook();
  const entries = bookMap.get(board.toBookKey());
  return Boolean(entries && entries.has(uci));
}

export function probeBook(board, maxPly = 10) {
  if (board.history.length >= maxPly) return 0;
  if (!bookMap) bookMap = buildBook();

  const entries = bookMap.get(board.toBookKey());
  if (!entries || entries.size === 0) return 0;

  // Weighted random choice
  let total = 0;
  for (const weight of entries.values()) total += weight;
  let r = Math.random() * total;
  let chosenUci = null;
  for (const [uci, weight] of entries.entries()) {
    r -= weight;
    if (r <= 0) {
      chosenUci = uci;
      break;
    }
  }
  if (!chosenUci) chosenUci = entries.keys().next().value;

  const legal = board.generateLegalMoves();
  for (const m of legal) {
    if (moveToUci(m) === chosenUci) return m;
  }
  return 0;
}
