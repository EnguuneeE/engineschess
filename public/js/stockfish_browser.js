// Client-side Stockfish 19 (lite-single WebAssembly) UCI manager — works 100% natively on GitHub Pages!
export class BrowserStockfish {
  constructor() {
    this.worker = null;
    this.ready = false;
    this.engineName = 'Stockfish 19';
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
    if (this.worker) this.worker.postMessage(cmd);
  }

  _waitFor(predicate, onLine = null, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(entry);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error('Stockfish WASM timeout'));
      }, timeoutMs);

      const entry = {
        match: predicate,
        onLine,
        resolve: (line) => {
          clearTimeout(timer);
          resolve(line);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      this.waiters.push(entry);
    });
  }

  async ensureStarted() {
    if (this.worker && this.ready) return;
    const workerUrl = new URL('../assets/stockfish/stockfish-19-lite-single.js', import.meta.url);
    this.worker = new Worker(workerUrl);
    this.waiters = [];
    this.lastElo = undefined;

    this.worker.onerror = (err) => {
      const msg = err?.message || 'Stockfish WASM worker failed to load';
      for (const w of this.waiters.splice(0)) {
        if (w.reject) w.reject(new Error(msg));
      }
      this.worker = null;
      this.ready = false;
    };

    this.worker.onmessage = (e) => {
      const line = typeof e.data === 'string' ? e.data : String(e.data || '');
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
    };

    this._send('uci');
    await this._waitFor((l) => l.trim() === 'uciok');
    this._send('setoption name Hash value 32');
    this._send('isready');
    await this._waitFor((l) => l.trim() === 'readyok');
    this.ready = true;
  }

  newGame() {
    return this._enqueue(async () => {
      await this.ensureStarted();
      this._send('ucinewgame');
      this._send('isready');
      await this._waitFor((l) => l.trim() === 'readyok');
    });
  }

  getMove({ fen = null, moves = [], movetime = 420, elo = null }) {
    return this._enqueue(async () => {
      await this.ensureStarted();
      const clampedTime = Math.max(25, Math.min(5000, Number(movetime) || 420));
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

      this._send(`go movetime ${clampedTime}`);
      const bestLine = await this._waitFor(
        (l) => l.startsWith('bestmove '),
        (l) => {
          if (!l.startsWith('info ')) return;
          const dMatch = l.match(/\bdepth\s+(\d+)/);
          if (dMatch) depth = Number(dMatch[1]);
          const cpMatch = l.match(/\bscore\s+cp\s+(-?\d+)/);
          if (cpMatch) { scoreCp = Number(cpMatch[1]); mateIn = null; }
          const mMatch = l.match(/\bscore\s+mate\s+(-?\d+)/);
          if (mMatch) { mateIn = Number(mMatch[1]); scoreCp = null; }
        },
        clampedTime + 10000
      );

      const bestmove = bestLine.split(/\s+/)[1] || null;
      return { bestmove, depth, scoreCp, mateIn, engineName: this.engineName };
    });
  }
}
