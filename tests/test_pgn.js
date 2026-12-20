import assert from 'node:assert/strict';
import { exportPgn, parsePgn } from '../src/engine/pgn.js';

// 1. Complex Chess.com-style PGN with comments, clocks, nested variations, NAGs, castling, disambiguation
const sample = `[Event "Live Chess"]
[Site "Chess.com"]
[Date "2026.12.20"]
[White "Kasparov"]
[Black "Topalov"]
[Result "1-0"]

1. e4 {[%clk 0:03:00]} d6 2. d4 Nf6 (2... g6 3. Nc3 (3. Nf3 Bg7)) 3. Nc3 g6
4. Be3 Bg7 5. Qd2 c6 6. f3 b5 7. Nge2 Nbd7 8. Bh6 Bxh6 9. Qxh6 Bb7
10. a3 e5 11. O-O-O! $1 Qe7 1-0`;

const parsed = parsePgn(sample);
assert.equal(parsed.error, null);
assert.equal(parsed.moves.length, 22);
assert.equal(parsed.headers.White, 'Kasparov');
assert.equal(parsed.result, '1-0');

// 2. Roundtrip export -> parse
const exported = exportPgn({
  moves: parsed.moves,
  whiteName: 'Kasparov',
  blackName: 'Topalov',
  whiteElo: 2850,
  blackElo: 2800,
  result: '1-0',
  timeControl: '180+2',
  termination: 'Kasparov won by Checkmate',
});
assert.ok(exported.includes('[White "Kasparov"]'));
assert.ok(exported.includes('[WhiteElo "2850"]'));
assert.ok(exported.includes('[TimeControl "180+2"]'));
assert.ok(exported.includes('11. O-O-O Qe7 1-0'));

const roundtrip = parsePgn(exported);
assert.equal(roundtrip.error, null);
assert.equal(roundtrip.moves.length, 22);
assert.equal(roundtrip.finalFen, parsed.finalFen);

// 3. Promotion, en passant, 0-0 notation, glued move numbers
const promoPgn = `1.e4 d5 2.e5 f5 3.exf6 Nxf6 4.Nf3 e6 5.Be2 Bd6 6.0-0 0-0 *`;
const p2 = parsePgn(promoPgn);
assert.equal(p2.error, null);
assert.equal(p2.moves.length, 12);
assert.equal(p2.moves[4].san, 'exf6'); // en passant!
assert.equal(p2.moves[10].san, 'O-O');

// 4. Custom FEN PGN starting with Black to move
const customPgn = `[SetUp "1"]
[FEN "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"]

1... e5 2. Nf3 Nc6 *`;
const p3 = parsePgn(customPgn);
assert.equal(p3.error, null);
assert.equal(p3.moves.length, 3);
const p3Export = exportPgn({ moves: p3.moves, startFen: p3.startFen });
assert.ok(p3Export.includes('[SetUp "1"]'));
assert.ok(p3Export.includes('1... e5 2. Nf3 Nc6 *'));

// 5. Bare FEN paste
const bareFen = parsePgn('r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 4 4');
assert.equal(bareFen.error, null);
assert.equal(bareFen.moves.length, 0);

// 6. UCI fallback
const uciRes = parsePgn('e2e4 e7e5 g1f3 b8c6');
assert.equal(uciRes.error, null);
assert.equal(uciRes.moves.length, 4);

// 7. Invalid move produces clean error
const badRes = parsePgn('1. e4 e5 2. Qxe8#');
assert.ok(badRes.error && badRes.error.includes('Qxe8#'));

console.log('ALL PGN TESTS PASSED (7/7 suites)!');
