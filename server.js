import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ApexSMP } from './src/engine/apex_smp.js';
import { EngineBot2SMP } from './src/engine/eb2_smp.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3456;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon',
};

// Recursively find stockfish*.exe inside ./stockfish
function findStockfishBinary() {
  if (process.env.STOCKFISH_PATH && fs.existsSync(process.env.STOCKFISH_PATH)) {
    return process.env.STOCKFISH_PATH;
  }
  const sfDir = path.join(__dirname, 'stockfish');
  if (!fs.existsSync(sfDir)) return null;

  const stack = [sfDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && /^stockfish.*\.exe$/i.test(entry.name)) {
        return full;
      }
    }
  }
  return null;
}

class StockfishBridge {
  constructor() {
    this.proc = null;
    this.rl = null;
    this.binPath = null;
    this.engineName = 'Stockfish 19';
    this.ready = false;
    this.waiters = [];
    this.queue = Promise.resolve();
    this.lastElo = undefined;
  }

  _enqueue(fn) {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => {});
    return next;
  }

  _send(cmd) {
    if (this.proc && this.proc.stdin.writable) {
      this.proc.stdin.write(`${cmd}\n`);
    }
  }

  _waitFor(predicate, onLine = null, timeoutMs = 12000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(entry);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error('Stockfish response timeout'));
      }, timeoutMs);

      const entry = {
        match: predicate,
        onLine,
        resolve: (line) => {
          clearTimeout(timer);
          resolve(line);
        },
      };
      this.waiters.push(entry);
    });
  }

  async ensureStarted() {
    const found = findStockfishBinary();
    if (!found) {
      return { available: false, error: 'Stockfish binary not found in ./stockfish' };
    }
    if (this.proc && this.ready && this.binPath === found) {
      return { available: true, name: this.engineName, path: this.binPath };
    }

    this.binPath = found;
    this.proc = spawn(found, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.ready = false;
    this.waiters = [];
    this.lastElo = undefined;

    this.rl = readline.createInterface({ input: this.proc.stdout });
    this.rl.on('line', (line) => {
      if (line.startsWith('id name ')) {
        this.engineName = line.slice('id name '.length).trim();
      }
      for (let i = this.waiters.length - 1; i >= 0; i--) {
        const w = this.waiters[i];
        if (w.onLine) w.onLine(line);
        if (w.match(line)) {
          this.waiters.splice(i, 1);
          w.resolve(line);
        }
      }
    });

    this.proc.on('exit', () => {
      this.proc = null;
      this.ready = false;
    });

    this._send('uci');
    await this._waitFor((l) => l.trim() === 'uciok');
    this._send('setoption name Threads value 2');
    this._send('setoption name Hash value 64');
    this._send('isready');
    await this._waitFor((l) => l.trim() === 'readyok');
    this.ready = true;

    return { available: true, name: this.engineName, path: this.binPath };
  }

  status() {
    return this._enqueue(async () => {
      try {
        return await this.ensureStarted();
      } catch (err) {
        return { available: false, error: err.message };
      }
    });
  }

  newGame() {
    return this._enqueue(async () => {
      const st = await this.ensureStarted();
      if (!st.available) return st;
      this._send('ucinewgame');
      this._send('isready');
      await this._waitFor((l) => l.trim() === 'readyok');
      return { ok: true, name: this.engineName };
    });
  }

  getMove({ fen, moves = [], movetime = 450, elo = null }) {
    return this._enqueue(async () => {
      const st = await this.ensureStarted();
      if (!st.available) throw new Error(st.error || 'Stockfish unavailable');

      const clampedTime = Math.max(20, Math.min(5000, Number(movetime) || 450));
      const targetElo = elo ? Math.max(1320, Math.min(3190, Number(elo))) : null;

      if (targetElo !== this.lastElo) {
        if (targetElo) {
          this._send('setoption name UCI_LimitStrength value true');
          this._send(`setoption name UCI_Elo value ${targetElo}`);
        } else {
          this._send('setoption name UCI_LimitStrength value false');
        }
        this._send('isready');
        await this._waitFor((l) => l.trim() === 'readyok');
        this.lastElo = targetElo;
      }

      if (fen) {
        this._send(`position fen ${fen}`);
      } else if (Array.isArray(moves) && moves.length > 0) {
        this._send(`position startpos moves ${moves.join(' ')}`);
      } else {
        this._send('position startpos');
      }

      let depth = 0;
      let scoreCp = null;
      let mateIn = null;
      let pv = [];

      this._send(`go movetime ${clampedTime}`);
      const bestLine = await this._waitFor(
        (l) => l.startsWith('bestmove '),
        (l) => {
          if (!l.startsWith('info ')) return;
          const dMatch = l.match(/\bdepth\s+(\d+)/);
          if (dMatch) depth = Number(dMatch[1]);
          const cpMatch = l.match(/\bscore\s+cp\s+(-?\d+)/);
          if (cpMatch) {
            scoreCp = Number(cpMatch[1]);
            mateIn = null;
          }
          const mMatch = l.match(/\bscore\s+mate\s+(-?\d+)/);
          if (mMatch) {
            mateIn = Number(mMatch[1]);
            scoreCp = null;
          }
          const pvMatch = l.match(/\bpv\s+(.+)$/);
          if (pvMatch) pv = pvMatch[1].trim().split(/\s+/).slice(0, 6);
        },
        clampedTime + 8000
      );

      const bestmove = bestLine.split(/\s+/)[1] || null;
      return {
        bestmove,
        depth,
        scoreCp,
        mateIn,
        pv,
        engineName: this.engineName,
      };
    });
  }

  // Classify a played move using Stockfish 19 MultiPV=2 win-probability delta (Chess.com style)
  classifyMove({ fenBefore, fenAfter, playedUci, isBook = false, isSacrifice = false, ply = 1 }) {
    return this._enqueue(async () => {
      const st = await this.ensureStarted();
      if (!st.available) throw new Error(st.error || 'Stockfish unavailable');

      // Opening book classification for early theory moves
      if (isBook && ply <= 12) {
        return {
          rating: 'book',
          bestUci: playedUci,
          wpLoss: 0,
        };
      }

      // Ensure full strength for accurate move rating
      if (this.lastElo !== null) {
        this._send('setoption name UCI_LimitStrength value false');
        this.lastElo = null;
      }

      const toWinPct = (cp, mate) => {
        if (mate !== null && mate !== undefined) {
          return mate > 0 ? 100 : 0;
        }
        const clamped = Math.max(-1500, Math.min(1500, cp || 0));
        return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
      };

      const evalPos = async (fen, multiPv = 1, movetime = 110) => {
        this._send(`setoption name MultiPV value ${multiPv}`);
        this._send('isready');
        await this._waitFor((l) => l.trim() === 'readyok');

        this._send(`position fen ${fen}`);
        const lines = new Map();
        this._send(`go movetime ${movetime}`);
        const bestLine = await this._waitFor(
          (l) => l.startsWith('bestmove '),
          (l) => {
            if (!l.startsWith('info ') || !l.includes(' pv ')) return;
            const mpvMatch = l.match(/\bmultipv\s+(\d+)/);
            const idx = mpvMatch ? Number(mpvMatch[1]) : 1;
            const cpMatch = l.match(/\bscore\s+cp\s+(-?\d+)/);
            const mMatch = l.match(/\bscore\s+mate\s+(-?\d+)/);
            const pvMatch = l.match(/\bpv\s+([a-h][1-8][a-h][1-8][qrbn]?)/);
            if (!pvMatch) return;
            lines.set(idx, {
              uci: pvMatch[1],
              cp: cpMatch ? Number(cpMatch[1]) : null,
              mate: mMatch ? Number(mMatch[1]) : null,
            });
          },
          movetime + 5000
        );
        const bm = bestLine.split(/\s+/)[1] || null;
        return { bestmove: bm, lines };
      };

      // 1. Evaluate position BEFORE the move with MultiPV=2
      const before = await evalPos(fenBefore, 2, 120);
      const pv1 = before.lines.get(1) || { uci: before.bestmove, cp: 0, mate: null };
      const pv2 = before.lines.get(2) || null;
      const bestUci = pv1.uci || before.bestmove;

      const wpBefore = toWinPct(pv1.cp, pv1.mate);
      const wpSecond = pv2 ? toWinPct(pv2.cp, pv2.mate) : null;

      let wpAfter;
      let afterMateForOpp = false;

      if (playedUci === bestUci) {
        wpAfter = wpBefore;
      } else if (pv2 && playedUci === pv2.uci) {
        wpAfter = wpSecond;
      } else {
        // Evaluate position AFTER the move (from opponent's perspective, so negate!)
        const after = await evalPos(fenAfter, 1, 95);
        const opp = after.lines.get(1) || { cp: 0, mate: null };
        const myCp = opp.cp !== null ? -opp.cp : null;
        const myMate = opp.mate !== null ? -opp.mate : null;
        if (opp.mate !== null && opp.mate > 0) afterMateForOpp = true;
        wpAfter = toWinPct(myCp, myMate);
      }

      // Restore MultiPV to 1 for regular moves
      this._send('setoption name MultiPV value 1');
      this._send('isready');
      await this._waitFor((l) => l.trim() === 'readyok');

      const wpLoss = Math.max(0, wpBefore - wpAfter);
      const isTopMove = playedUci === bestUci;
      const onlyGoodMove = wpSecond !== null && (wpBefore - wpSecond) >= 12.0;

      let rating = 'good';
      const isUniqueMateSac = pv1.mate !== null && pv1.mate > 0 && (!pv2 || pv2.mate === null || pv2.mate > pv1.mate + 1);
      if (isSacrifice && wpLoss <= 2.2 && wpAfter >= 42 && (wpBefore < 96 || isUniqueMateSac)) {
        rating = 'brilliant';
      } else if (isTopMove && onlyGoodMove && wpBefore >= 38 && wpBefore <= 92) {
        rating = 'great';
      } else if (isTopMove || wpLoss <= 0.6) {
        rating = 'best';
      } else if (wpLoss <= 2.6) {
        rating = 'excellent';
      } else if (wpLoss <= 6.2) {
        rating = 'good';
      } else if (wpLoss <= 12.5) {
        rating = 'inaccuracy';
      } else if (wpLoss <= 22.5 && !afterMateForOpp) {
        rating = 'mistake';
      } else {
        rating = 'blunder';
      }

      return {
        rating,
        bestUci,
        wpLoss: Math.round(wpLoss * 10) / 10,
      };
    });
  }

  // Full Chess.com-style Game Review using Stockfish 19 across all plies
  reviewGame({ moves = [] }) {
    return this._enqueue(async () => {
      const st = await this.ensureStarted();
      if (!st.available) throw new Error(st.error || 'Stockfish unavailable');

      if (this.lastElo !== null) {
        this._send('setoption name UCI_LimitStrength value false');
        this.lastElo = null;
      }

      const toWinPct = (cp, mate) => {
        if (mate !== null && mate !== undefined) {
          return mate > 0 ? 100 : 0;
        }
        const clamped = Math.max(-1500, Math.min(1500, cp || 0));
        return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
      };

      const evalPos = async (fen, multiPv = 2, movetime = 70) => {
        this._send(`setoption name MultiPV value ${multiPv}`);
        this._send('isready');
        await this._waitFor((l) => l.trim() === 'readyok');

        this._send(`position fen ${fen}`);
        const lines = new Map();
        this._send(`go movetime ${movetime}`);
        const bestLine = await this._waitFor(
          (l) => l.startsWith('bestmove '),
          (l) => {
            if (!l.startsWith('info ') || !l.includes(' pv ')) return;
            const mpvMatch = l.match(/\bmultipv\s+(\d+)/);
            const idx = mpvMatch ? Number(mpvMatch[1]) : 1;
            const cpMatch = l.match(/\bscore\s+cp\s+(-?\d+)/);
            const mMatch = l.match(/\bscore\s+mate\s+(-?\d+)/);
            const pvMatch = l.match(/\bpv\s+([a-h][1-8][a-h][1-8][qrbn]?)/);
            if (!pvMatch) return;
            lines.set(idx, {
              uci: pvMatch[1],
              cp: cpMatch ? Number(cpMatch[1]) : null,
              mate: mMatch ? Number(mMatch[1]) : null,
            });
          },
          movetime + 5000
        );
        const bm = bestLine.split(/\s+/)[1] || null;
        return { bestmove: bm, lines };
      };

      const perMoveTime = moves.length > 50 ? 45 : moves.length > 25 ? 60 : 80;
      const plies = [];

      // Evaluate each position BEFORE the move (plus final position)
      // Reuse eval(pos[i+1]) as after-eval for move i -> cuts Stockfish calls in HALF!
      const posEvals = [];
      for (let i = 0; i < moves.length; i++) {
        posEvals.push(await evalPos(moves[i].fenBefore, 2, perMoveTime));
      }
      if (moves.length > 0) {
        const lastFen = moves[moves.length - 1].fenAfter;
        posEvals.push(await evalPos(lastFen, 1, perMoveTime));
      }

      // Restore MultiPV to 1
      this._send('setoption name MultiPV value 1');
      this._send('isready');
      await this._waitFor((l) => l.trim() === 'readyok');

      const emptyCounts = () => ({
        brilliant: 0, great: 0, best: 0, excellent: 0, good: 0,
        book: 0, inaccuracy: 0, mistake: 0, blunder: 0,
      });
      const counts = { white: emptyCounts(), black: emptyCounts() };
      const accList = { white: [], black: [] };

      for (let i = 0; i < moves.length; i++) {
        const mv = moves[i];
        const isWhite = mv.color === 0;
        const sideKey = isWhite ? 'white' : 'black';

        const before = posEvals[i];
        const after = posEvals[i + 1];

        const pv1 = before.lines.get(1) || { uci: before.bestmove, cp: 0, mate: null };
        const pv2 = before.lines.get(2) || null;
        const bestUci = pv1.uci || before.bestmove;

        const wpBefore = toWinPct(pv1.cp, pv1.mate);
        const wpSecond = pv2 ? toWinPct(pv2.cp, pv2.mate) : null;

        // After-position eval is from opponent's side to move
        const opp1 = after.lines.get(1) || { cp: 0, mate: null };
        const isCheckmate = mv.san && mv.san.endsWith('#');
        const moverCpAfter = isCheckmate ? 10000 : (opp1.cp !== null ? -opp1.cp : null);
        const moverMateAfter = isCheckmate ? 0 : (opp1.mate !== null ? -opp1.mate : null);
        const afterMateForOpp = !isCheckmate && opp1.mate !== null && opp1.mate > 0;

        let wpAfter;
        if (isCheckmate) {
          wpAfter = 100;
        } else if (mv.uci === bestUci) {
          wpAfter = wpBefore;
        } else if (pv2 && mv.uci === pv2.uci) {
          wpAfter = wpSecond;
        } else {
          wpAfter = toWinPct(moverCpAfter, moverMateAfter);
        }

        const wpLoss = Math.max(0, wpBefore - wpAfter);
        const isTopMove = mv.uci === bestUci || isCheckmate;
        const onlyGoodMove = wpSecond !== null && (wpBefore - wpSecond) >= 12.0;
        const isUniqueMateSac = pv1.mate !== null && pv1.mate > 0 && (!pv2 || pv2.mate === null || pv2.mate > pv1.mate + 1);

        let rating = 'good';
        if (mv.isBook && i < 12) {
          rating = 'book';
        } else if (mv.isSacrifice && wpLoss <= 2.2 && wpAfter >= 42 && (wpBefore < 96 || isUniqueMateSac)) {
          rating = 'brilliant';
        } else if (isTopMove && onlyGoodMove && wpBefore >= 38 && wpBefore <= 92) {
          rating = 'great';
        } else if (isTopMove || wpLoss <= 0.6) {
          rating = 'best';
        } else if (wpLoss <= 2.6) {
          rating = 'excellent';
        } else if (wpLoss <= 6.2) {
          rating = 'good';
        } else if (wpLoss <= 12.5) {
          rating = 'inaccuracy';
        } else if (wpLoss <= 22.5 && !afterMateForOpp) {
          rating = 'mistake';
        } else {
          rating = 'blunder';
        }

        // Chess.com CAPS2-inspired move accuracy (0..100)
        const moveAcc = rating === 'book'
          ? 100
          : Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * wpLoss) - 3.1669));

        counts[sideKey][rating]++;
        accList[sideKey].push(moveAcc);

        // White-perspective evaluation AFTER this move for graph & eval bar
        let evalWhiteCp = null;
        let evalWhiteMate = null;
        if (isCheckmate) {
          evalWhiteCp = isWhite ? 10000 : -10000;
          evalWhiteMate = 0;
        } else {
          const sign = isWhite ? 1 : -1;
          evalWhiteCp = moverCpAfter !== null ? moverCpAfter * sign : null;
          evalWhiteMate = moverMateAfter !== null ? moverMateAfter * sign : null;
        }

        const whiteWinPct = isCheckmate
          ? (isWhite ? 100 : 0)
          : toWinPct(evalWhiteCp, evalWhiteMate);

        plies.push({
          ply: i + 1,
          rating,
          bestUci,
          wpLoss: Math.round(wpLoss * 10) / 10,
          moveAcc: Math.round(moveAcc * 10) / 10,
          evalWhiteCp,
          evalWhiteMate,
          whiteWinPct: Math.round(whiteWinPct * 10) / 10,
        });
      }

      const avg = (arr) => (arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : 0);
      const whiteAccuracy = avg(accList.white);
      const blackAccuracy = avg(accList.black);

      // Estimate Chess.com-style performance Game Rating from accuracy
      const estimateElo = (acc) => {
        if (acc <= 0) return 400;
        const raw = 350 + Math.pow(acc / 100, 2.35) * 2450;
        return Math.round(raw / 50) * 50;
      };

      return {
        whiteAccuracy,
        blackAccuracy,
        whiteGameElo: estimateElo(whiteAccuracy),
        blackGameElo: estimateElo(blackAccuracy),
        counts,
        plies,
      };
    });
  }
}

const stockfish = new StockfishBridge();
const apexEngine = new ApexSMP(8);
const eb2Engine = new EngineBot2SMP(8);
let apexQueue = Promise.resolve();
function enqueueApex(fn) {
  const next = apexQueue.then(fn, fn);
  apexQueue = next.catch(() => {});
  return next;
}
let eb2Queue = Promise.resolve();
function enqueueEb2(fn) {
  const next = eb2Queue.then(fn, fn);
  eb2Queue = next.catch(() => {});
  return next;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 512) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  // Stockfish API endpoints
  if (urlPath === '/api/stockfish/status' && req.method === 'GET') {
    const info = await stockfish.status();
    sendJson(res, 200, info);
    return;
  }

  if (urlPath === '/api/stockfish/newgame' && req.method === 'POST') {
    try {
      const info = await stockfish.newGame();
      sendJson(res, 200, info);
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  if (urlPath === '/api/stockfish/move' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = await stockfish.getMove(body);
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  if (urlPath === '/api/stockfish/classify' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = await stockfish.classifyMove(body);
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  if (urlPath === '/api/stockfish/review' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = await stockfish.reviewGame(body);
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  // APEX TITAN 8-Thread Lazy SMP Engine endpoints
  if (urlPath === '/api/apex/reset' && req.method === 'POST') {
    try {
      await enqueueApex(() => apexEngine.reset());
      sendJson(res, 200, { ok: true, threads: apexEngine.numThreads });
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  if (urlPath === '/api/apex/move' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = await enqueueApex(() =>
        apexEngine.search({
          fen: body.fen || null,
          uciMoves: Array.isArray(body.uciMoves) ? body.uciMoves : [],
          maxTimeMs: Math.max(25, Math.min(5000, Number(body.maxTimeMs) || 1400)),
          useBook: body.useBook !== false,
        })
      );
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  // EngineBot2 8-Thread Lazy SMP Engine endpoints
  if (urlPath === '/api/eb2/reset' && req.method === 'POST') {
    try {
      await enqueueEb2(() => eb2Engine.reset());
      sendJson(res, 200, { ok: true, threads: eb2Engine.numThreads });
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  if (urlPath === '/api/eb2/move' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = await enqueueEb2(() =>
        eb2Engine.search({
          fen: body.fen || null,
          uciMoves: Array.isArray(body.uciMoves) ? body.uciMoves : [],
          maxTimeMs: Math.max(25, Math.min(6000, Number(body.maxTimeMs) || 1600)),
          useBook: body.useBook !== false,
        })
      );
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  // Static files
  let filePath;
  if (urlPath === '/' || urlPath === '/index.html') {
    filePath = path.join(__dirname, 'public', 'index.html');
  } else if (urlPath.startsWith('/src/')) {
    filePath = path.join(__dirname, urlPath);
  } else {
    filePath = path.join(__dirname, 'public', urlPath);
  }

  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(path.resolve(__dirname))) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(resolved, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Chess Engine UI running at http://127.0.0.1:${PORT}`);
});
