import readline from 'node:readline';
import { ChessBoard } from './engine/chess.js';
import { ChessEngine } from './engine/search.js';
import { START_FEN } from './engine/constants.js';
import { getLevelById } from './engine/levels.js';

// Parse optional --level <1-5> CLI arg
let levelId = 5;
const lvlFlagIdx = process.argv.indexOf('--level');
if (lvlFlagIdx !== -1 && process.argv[lvlFlagIdx + 1]) {
  levelId = Math.max(1, Math.min(5, Number(process.argv[lvlFlagIdx + 1]) || 5));
}

const board = new ChessBoard(START_FEN);
const engine = new ChessEngine();

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false,
});

function send(line) {
  process.stdout.write(`${line}\n`);
}

rl.on('line', (raw) => {
  const line = raw.trim();
  if (!line) return;
  const tokens = line.split(/\s+/);
  const cmd = tokens[0];

  if (cmd === 'uci') {
    const lvl = getLevelById(levelId);
    send(`id name CustomChessEngine Lvl${lvl.id} (${lvl.elo})`);
    send('id author Custom');
    send('option name Level type spin default 5 min 1 max 5');
    send('uciok');
    return;
  }

  if (cmd === 'isready') {
    send('readyok');
    return;
  }

  if (cmd === 'setoption') {
    const nameIdx = tokens.indexOf('name');
    const valIdx = tokens.indexOf('value');
    if (nameIdx !== -1 && valIdx !== -1) {
      const optName = tokens.slice(nameIdx + 1, valIdx).join(' ').toLowerCase();
      const optVal = tokens.slice(valIdx + 1).join(' ');
      if (optName === 'level') {
        levelId = Math.max(1, Math.min(5, Number(optVal) || 5));
      }
    }
    return;
  }

  if (cmd === 'ucinewgame') {
    board.loadFen(START_FEN);
    engine.reset();
    return;
  }

  if (cmd === 'position') {
    let idx = 1;
    if (tokens[idx] === 'startpos') {
      board.loadFen(START_FEN);
      idx++;
    } else if (tokens[idx] === 'fen') {
      idx++;
      const fenParts = [];
      while (idx < tokens.length && tokens[idx] !== 'moves') {
        fenParts.push(tokens[idx++]);
      }
      board.loadFen(fenParts.join(' '));
    }

    if (tokens[idx] === 'moves') {
      idx++;
      for (; idx < tokens.length; idx++) {
        const m = board.uciToMove(tokens[idx]);
        if (m) board.makeMove(m, true);
      }
    }
    return;
  }

  if (cmd === 'go') {
    let movetime = null;
    let maxDepth = null;
    let wtime = null;
    let btime = null;
    let winc = 0;
    let binc = 0;

    for (let i = 1; i < tokens.length; i++) {
      if (tokens[i] === 'movetime') movetime = Number(tokens[++i]);
      else if (tokens[i] === 'depth') maxDepth = Number(tokens[++i]);
      else if (tokens[i] === 'wtime') wtime = Number(tokens[++i]);
      else if (tokens[i] === 'btime') btime = Number(tokens[++i]);
      else if (tokens[i] === 'winc') winc = Number(tokens[++i]);
      else if (tokens[i] === 'binc') binc = Number(tokens[++i]);
    }

    let timeBudget = movetime;
    if (!timeBudget && (wtime !== null || btime !== null)) {
      const myTime = board.turn === 0 ? (wtime || 10000) : (btime || 10000);
      const myInc = board.turn === 0 ? winc : binc;
      timeBudget = Math.max(80, Math.min(4000, Math.floor(myTime / 28 + myInc * 0.7)));
    }

    const searchOpts = {
      onInfo: (info) => {
        const scoreStr = info.mateIn !== null
          ? `mate ${info.mateIn}`
          : `cp ${info.scoreCp}`;
        send(`info depth ${info.depth} score ${scoreStr} nodes ${info.nodes} nps ${info.nps} time ${info.timeMs} pv ${info.pv.join(' ')}`);
      },
    };
    if (timeBudget) searchOpts.maxTimeMs = timeBudget;
    if (maxDepth) searchOpts.maxDepth = maxDepth;

    const res = engine.search(board, levelId, searchOpts);
    send(`bestmove ${res.uci || '0000'}`);
    return;
  }

  if (cmd === 'quit') {
    process.exit(0);
  }
});
