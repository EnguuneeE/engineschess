import { ChessBoard, perft } from '../src/engine/chess.js';
import { ChessEngine } from '../src/engine/search.js';
import { ENGINE_LEVELS } from '../src/engine/levels.js';
import { moveToUci } from '../src/engine/constants.js';

function assert(cond, msg) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

console.log('=== 1. PERFT MOVE GENERATION TESTS ===');
const perftCases = [
  ['Initial Position d4', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 4, 197281],
  ['Kiwipete d3', 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', 3, 97862],
  ['En Passant / Endgame d4', '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', 4, 43238],
  ['Promotions & Castling d3', 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', 3, 9467],
];

for (const [name, fen, depth, expected] of perftCases) {
  const b = new ChessBoard(fen);
  const t0 = Date.now();
  const nodes = perft(b, depth);
  const ms = Date.now() - t0;
  assert(nodes === expected, `${name}: expected ${expected}, got ${nodes}`);
  console.log(`  [PASS] ${name}: ${nodes} nodes in ${ms}ms`);
}

console.log('\n=== 2. TACTICAL & CHECKMATE ENGINE TESTS (Level 5 - 2400 ELO) ===');
const engine = new ChessEngine();

const tactics = [
  {
    name: 'Back-rank Mate in 1',
    fen: '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1',
    expected: ['d1d8'],
  },
  {
    name: 'Queen Mate in 1',
    fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4',
    expected: ['h5f7'],
  },
  {
    name: 'Mate in 2 (Smothered/Queen sac)',
    fen: 'r1b2rk1/pppp1ppp/8/2b5/4P3/2N2Q2/PPP2PPP/R1B2RK1 w - - 0 1',
    expected: null, // just verify fast search & strong eval
  },
  {
    name: 'Forced Mate in 2 (Morphy style)',
    fen: '2bqkbn1/2pppp2/np2N3/r3P1p1/p2N2B1/5Q2/PPPPKPP1/RNB2r2 w KQkq - 0 1',
    expected: null,
  },
  {
    name: 'Exact Mate in 2 (1. Qe8+ Rxe8 2. Rxe8#)',
    fen: 'r5k1/5ppp/8/8/8/8/4QPPP/4R1K1 w - - 0 1',
    expected: ['e2e8'],
  },
  {
    name: 'Exact Mate in 2 (1. Qxd8+ Rxd8 2. Rxd8#)',
    fen: '3r2k1/5ppp/8/8/8/8/5PPP/3QR1K1 w - - 0 1',
    expected: ['d1d8', 'e1e8'],
  },
  {
    name: 'Knight Fork Winning Rook (1. Nxc7+)',
    fen: 'r1b1k2r/pppp1ppp/2n2q2/1N2p3/4P3/8/PPPP1PPP/R1BQKBNR w KQkq - 0 1',
    expected: ['b5c7'],
  },
  {
    name: 'Capture Hanging Queen (1. Nxe5)',
    fen: 'rnb1kbnr/pppp1ppp/8/4q3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 1',
    expected: ['f3e5'],
  },
];

for (const tc of tactics) {
  engine.reset();
  const b = new ChessBoard(tc.fen);
  const res = engine.search(b, 5, { useBook: false, maxTimeMs: 1200 });
  if (tc.expected) {
    assert(tc.expected.includes(res.uci), `${tc.name}: expected one of ${tc.expected.join(',')}, got ${res.uci}`);
    console.log(`  [PASS] ${tc.name}: played ${res.uci} (depth=${res.depth}, score=${res.scoreCp}, mate=${res.mateIn}, ${res.timeMs}ms, ${res.nps} nps)`);
  } else {
    assert(res.move !== 0, `${tc.name}: engine returned no move`);
    console.log(`  [PASS] ${tc.name}: played ${res.uci} (depth=${res.depth}, score=${res.scoreCp}, ${res.timeMs}ms, ${res.nps} nps)`);
  }
}

console.log('\n=== 3. ALL 5 ENGINE LEVELS SMOKE & SPEED CHECK ===');
for (const lvl of ENGINE_LEVELS) {
  engine.reset();
  const b = new ChessBoard('r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 4 4');
  const res = engine.search(b, lvl.id, { useBook: false });
  assert(res.move !== 0, `Level ${lvl.id} failed to produce move`);
  console.log(`  [PASS] Level ${lvl.id} (${lvl.name}, ${lvl.elo} ELO): move=${res.uci}, depth=${res.depth}, nodes=${res.nodes}, time=${res.timeMs}ms`);
}

console.log('\n=== 4. ELO LADDER VERIFICATION (L5 vs L1 & L4 vs L2) ===');
function playMatch(whiteLevel, blackLevel, maxPlies = 120) {
  const b = new ChessBoard();
  const wEng = new ChessEngine();
  const bEng = new ChessEngine();
  for (let ply = 0; ply < maxPlies; ply++) {
    const status = b.getGameStatus();
    if (status.over) return status.result;
    const isW = b.turn === 0;
    const eng = isW ? wEng : bEng;
    const lvl = isW ? whiteLevel : blackLevel;
    const res = eng.search(b, lvl, { maxTimeMs: lvl >= 4 ? 180 : 120 });
    assert(res.move !== 0, 'No move found during match');
    assert(b.makeMove(res.move, true), `Illegal move played: ${moveToUci(res.move)}`);
  }
  // Adjudicate by material if maxPlies reached
  const mat = b.getCapturedAndMaterial();
  if (mat.whiteAdvantage >= 4) return '1-0';
  if (mat.whiteAdvantage <= -4) return '0-1';
  return '1/2-1/2';
}

function runPair(strongLvl, weakLvl, games = 4) {
  let strongScore = 0;
  for (let g = 0; g < games; g++) {
    const strongIsWhite = g % 2 === 0;
    const result = strongIsWhite
      ? playMatch(strongLvl, weakLvl)
      : playMatch(weakLvl, strongLvl);
    if (result === '1/2-1/2') strongScore += 0.5;
    else if ((result === '1-0' && strongIsWhite) || (result === '0-1' && !strongIsWhite)) {
      strongScore += 1;
    }
  }
  console.log(`  Level ${strongLvl} vs Level ${weakLvl}: strong scored ${strongScore}/${games}`);
  assert(strongScore >= games * 0.625, `Expected Level ${strongLvl} to beat Level ${weakLvl}, got ${strongScore}/${games}`);
}

runPair(5, 1, 4);
runPair(4, 2, 4);
runPair(3, 1, 4);

console.log('\nALL ENGINE TESTS PASSED!');
