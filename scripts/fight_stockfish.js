import { spawn } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';
import { ChessBoard } from '../src/engine/chess.js';
import { ChessEngine } from '../src/engine/search.js';
import { getLevelById } from '../src/engine/levels.js';
import { START_FEN } from '../src/engine/constants.js';

function getArg(flag, fallback = null) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

const sfPath = getArg('--stockfish');
const levelId = Math.max(1, Math.min(5, Number(getArg('--level', '5')) || 5));
const games = Math.max(1, Number(getArg('--games', '2')) || 2);
const movetime = Math.max(50, Number(getArg('--movetime', '500')) || 500);
const sfElo = getArg('--sf-elo') ? Number(getArg('--sf-elo')) : null;
const pgnOut = getArg('--pgn', 'match_vs_stockfish.pgn');

if (!sfPath) {
  console.log(`Usage:
  node scripts/fight_stockfish.js --stockfish "C:\\path\\to\\stockfish-windows.exe" [options]

Options:
  --level <1-5>       Your engine level (default: 5 = 2400 ELO)
  --games <N>         Number of games alternating colors (default: 2)
  --movetime <ms>     Milliseconds per move for both engines (default: 500)
  --sf-elo <1320-3190> Optional: cap Stockfish 19's ELO via UCI_LimitStrength
  --pgn <file>        Output PGN file (default: match_vs_stockfish.pgn)
`);
  process.exit(1);
}

class UciProcess {
  constructor(binPath) {
    this.proc = spawn(binPath, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.rl = readline.createInterface({ input: this.proc.stdout });
    this.waiters = [];
    this.rl.on('line', (line) => {
      for (let i = this.waiters.length - 1; i >= 0; i--) {
        const w = this.waiters[i];
        if (w.match(line)) {
          this.waiters.splice(i, 1);
          w.resolve(line);
        }
      }
    });
  }

  send(cmd) {
    this.proc.stdin.write(`${cmd}\n`);
  }

  waitFor(predicate) {
    return new Promise((resolve) => {
      this.waiters.push({ match: predicate, resolve });
    });
  }

  async init(limitElo) {
    this.send('uci');
    await this.waitFor((l) => l.trim() === 'uciok');
    if (limitElo) {
      this.send('setoption name UCI_LimitStrength value true');
      this.send(`setoption name UCI_Elo value ${limitElo}`);
    }
    this.send('isready');
    await this.waitFor((l) => l.trim() === 'readyok');
  }

  async newGame() {
    this.send('ucinewgame');
    this.send('isready');
    await this.waitFor((l) => l.trim() === 'readyok');
  }

  async bestMove(uciMoves, timeMs) {
    const movesPart = uciMoves.length > 0 ? ` moves ${uciMoves.join(' ')}` : '';
    this.send(`position startpos${movesPart}`);
    this.send(`go movetime ${timeMs}`);
    const line = await this.waitFor((l) => l.startsWith('bestmove '));
    return line.split(/\s+/)[1];
  }

  quit() {
    this.send('quit');
    this.proc.kill();
  }
}

async function main() {
  const lvl = getLevelById(levelId);
  const sfLabel = sfElo ? `Stockfish 19 (${sfElo} ELO)` : 'Stockfish 19 (Full Strength)';
  const myLabel = `${lvl.name} (${lvl.elo} ELO)`;

  console.log(`\nMatch: ${myLabel} vs ${sfLabel}`);
  console.log(`Games: ${games} | Movetime: ${movetime}ms\n`);

  const sf = new UciProcess(sfPath);
  await sf.init(sfElo);
  const myEngine = new ChessEngine();

  let myWins = 0, sfWins = 0, draws = 0;
  const allPgns = [];

  for (let g = 1; g <= games; g++) {
    const myWhite = g % 2 === 1;
    const whiteName = myWhite ? myLabel : sfLabel;
    const blackName = myWhite ? sfLabel : myLabel;

    console.log(`--- Game ${g}/${games}: ${whiteName} (W) vs ${blackName} (B) ---`);
    await sf.newGame();
    myEngine.reset();

    const board = new ChessBoard(START_FEN);
    const uciMoves = [];
    const sanMoves = [];
    let status = { over: false, result: '*', winner: null, reason: '' };

    while (!status.over && uciMoves.length < 300) {
      const isMyTurn = (board.turn === 0) === myWhite;
      let uci;
      if (isMyTurn) {
        const res = myEngine.search(board, levelId, { maxTimeMs: movetime });
        uci = res.uci;
      } else {
        uci = await sf.bestMove(uciMoves, movetime);
      }

      const move = board.uciToMove(uci);
      if (!move) {
        status = {
          over: true,
          result: board.turn === 0 ? '0-1' : '1-0',
          winner: board.turn === 0 ? 'black' : 'white',
          reason: `Illegal move (${uci})`,
        };
        break;
      }

      const san = board.moveToSan(move);
      board.makeMove(move, true);
      uciMoves.push(uci);
      sanMoves.push(san);

      if (uciMoves.length % 2 === 1) {
        process.stdout.write(`${Math.ceil(uciMoves.length / 2)}. ${san} `);
      } else {
        process.stdout.write(`${san} `);
      }

      status = board.getGameStatus();
    }

    if (!status.over) {
      status = { over: true, result: '1/2-1/2', winner: null, reason: 'Max moves reached' };
    }

    console.log(`\nResult: ${status.result} (${status.reason})\n`);

    if (status.result === '1/2-1/2') draws++;
    else if ((status.result === '1-0' && myWhite) || (status.result === '0-1' && !myWhite)) myWins++;
    else sfWins++;

    // Build PGN
    let pgn = `[Event "CustomEngine vs Stockfish 19"]\n[Round "${g}"]\n`;
    pgn += `[White "${whiteName}"]\n[Black "${blackName}"]\n[Result "${status.result}"]\n\n`;
    const body = [];
    for (let i = 0; i < sanMoves.length; i += 2) {
      body.push(`${(i >> 1) + 1}. ${sanMoves[i]}${sanMoves[i + 1] ? ' ' + sanMoves[i + 1] : ''}`);
    }
    pgn += `${body.join(' ')} ${status.result}\n`;
    allPgns.push(pgn);
  }

  sf.quit();
  fs.writeFileSync(pgnOut, allPgns.join('\n'), 'utf8');

  console.log('=== FINAL MATCH SCORE ===');
  console.log(`${myLabel}: ${myWins} wins, ${draws} draws, ${sfWins} losses`);
  console.log(`PGN saved to: ${pgnOut}`);
}

main().catch((err) => {
  console.error('Match error:', err);
  process.exit(1);
});
