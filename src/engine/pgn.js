import { ChessBoard } from './chess.js';
import {
  WHITE, BLACK, START_FEN,
  moveFrom, moveTo, moveToUci,
} from './constants.js';

function escapeHeaderValue(val) {
  return String(val ?? '?').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function formatDateTag(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}.${m}.${d}`;
}

function wrapMovetext(tokens, maxLineLen = 80) {
  const lines = [];
  let current = '';
  for (const tok of tokens) {
    if (!current) {
      current = tok;
    } else if (current.length + 1 + tok.length <= maxLineLen) {
      current += ' ' + tok;
    } else {
      lines.push(current);
      current = tok;
    }
  }
  if (current) lines.push(current);
  return lines.join('\n');
}

/**
 * Exports a game into standard Portable Game Notation (PGN).
 */
export function exportPgn({
  moves = [],
  startFen = START_FEN,
  whiteName = 'White',
  blackName = 'Black',
  whiteElo = null,
  blackElo = null,
  result = '*',
  termination = null,
  timeControl = null,
  event = 'EnginesChess Match',
  site = 'EnginesChess',
  date = new Date(),
} = {}) {
  const headers = [
    ['Event', event],
    ['Site', site],
    ['Date', typeof date === 'string' ? date : formatDateTag(date)],
    ['Round', '-'],
    ['White', whiteName || 'White'],
    ['Black', blackName || 'Black'],
    ['Result', result || '*'],
  ];

  if (whiteElo) headers.push(['WhiteElo', String(whiteElo)]);
  if (blackElo) headers.push(['BlackElo', String(blackElo)]);
  if (timeControl) headers.push(['TimeControl', String(timeControl)]);
  if (termination) headers.push(['Termination', String(termination)]);

  const customStart = startFen && startFen.trim() !== START_FEN;
  if (customStart) {
    headers.push(['SetUp', '1']);
    headers.push(['FEN', startFen.trim()]);
  }

  const headerText = headers
    .map(([k, v]) => `[${k} "${escapeHeaderValue(v)}"]`)
    .join('\n');

  // Determine starting move number & turn from startFen
  const fenParts = (startFen || START_FEN).trim().split(/\s+/);
  let turnIsWhite = (fenParts[1] || 'w') === 'w';
  let fullMoveNum = Math.max(1, parseInt(fenParts[5] || '1', 10) || 1);

  const tokens = [];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const san = typeof m === 'string' ? m : m.san;
    if (turnIsWhite) {
      tokens.push(`${fullMoveNum}.`);
      tokens.push(san);
      turnIsWhite = false;
    } else {
      if (i === 0) {
        tokens.push(`${fullMoveNum}...`);
      }
      tokens.push(san);
      turnIsWhite = true;
      fullMoveNum++;
    }
  }
  tokens.push(result || '*');

  const movetext = wrapMovetext(tokens, 80);
  return `${headerText}\n\n${movetext}\n`;
}

function normalizeSanToken(tok) {
  let s = tok.trim();
  // Strip trailing check/mate/annotation glyphs (!, ?, +, #)
  s = s.replace(/[!?+#]+$/g, '');
  // Normalize zeros to O for castling (0-0 -> O-O, 0-0-0 -> O-O-O)
  if (s === '0-0' || s === 'o-o') return 'O-O';
  if (s === '0-0-0' || s === 'o-o-o') return 'O-O-O';
  // Normalize promotion without '=' (e.g. e8Q -> e8=Q)
  const promoMatch = s.match(/^([a-h](?:x[a-h])?[18])([QRBNqrbn])$/);
  if (promoMatch) {
    s = `${promoMatch[1]}=${promoMatch[2].toUpperCase()}`;
  } else {
    s = s.replace(/=([qrbn])$/, (_, p) => `=${p.toUpperCase()}`);
  }
  return s;
}

function resolveMoveToken(board, rawToken) {
  const legal = board.generateLegalMoves();
  const norm = normalizeSanToken(rawToken);
  if (!norm) return 0;

  // 1. Exact normalized SAN match
  for (const m of legal) {
    const candidate = normalizeSanToken(board.moveToSan(m, legal));
    if (candidate === norm) return m;
  }

  // 2. Fallback: allow missing 'x' or extra disambiguation / capture marker
  const strippedTarget = norm.replace(/x/g, '');
  for (const m of legal) {
    const candidate = normalizeSanToken(board.moveToSan(m, legal)).replace(/x/g, '');
    if (candidate === strippedTarget) return m;
  }

  // 3. Fallback: UCI format (e.g., e2e4, e7e8q)
  const uciClean = rawToken.trim().toLowerCase();
  if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uciClean)) {
    for (const m of legal) {
      if (moveToUci(m) === uciClean) return m;
    }
  }

  return 0;
}

/**
 * Strips {comments}, ; line comments, and nested (variations) from PGN movetext.
 */
function stripPgnAnnotations(text) {
  let out = '';
  let inBrace = false;
  let inLineComment = false;
  let parenDepth = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inLineComment) {
      if (ch === '\n' || ch === '\r') {
        inLineComment = false;
        out += ' ';
      }
      continue;
    }

    if (inBrace) {
      if (ch === '}') {
        inBrace = false;
        out += ' ';
      }
      continue;
    }

    if (ch === '{') {
      inBrace = true;
      continue;
    }
    if (ch === ';' && parenDepth === 0) {
      inLineComment = true;
      continue;
    }
    if (ch === '(') {
      parenDepth++;
      continue;
    }
    if (ch === ')') {
      if (parenDepth > 0) parenDepth--;
      out += ' ';
      continue;
    }

    if (parenDepth === 0) {
      out += ch;
    }
  }
  return out;
}

function looksLikeBareFen(text) {
  const t = text.trim();
  if (t.includes('\n') || t.includes('[')) return false;
  const parts = t.split(/\s+/);
  if (parts.length < 2 || parts.length > 6) return false;
  const ranks = parts[0].split('/');
  if (ranks.length !== 8) return false;
  return /^[rnbqkpRNBQKP1-8]+$/.test(ranks.join('')) && (parts[1] === 'w' || parts[1] === 'b');
}

/**
 * Parses a PGN string (or a bare FEN string) and replays all legal moves.
 */
export function parsePgn(input) {
  if (!input || !input.trim()) {
    return { error: 'Please paste a PGN or FEN first.' };
  }

  const trimmed = input.trim();

  // Convenience: allow pasting a bare FEN string directly
  if (looksLikeBareFen(trimmed)) {
    try {
      const board = new ChessBoard(trimmed);
      return {
        headers: { FEN: trimmed, SetUp: '1' },
        startFen: board.toFen(),
        moves: [],
        finalFen: board.toFen(),
        result: '*',
        error: null,
      };
    } catch {
      return { error: 'Invalid FEN string.' };
    }
  }

  // 1. Parse [Tag "Value"] headers
  const headers = {};
  const headerRegex = /\[\s*([A-Za-z0-9_]+)\s+"((?:\\.|[^"\\])*)"\s*\]/g;
  let lastHeaderEnd = 0;
  let match;
  while ((match = headerRegex.exec(trimmed)) !== null) {
    headers[match[1]] = match[2].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    lastHeaderEnd = headerRegex.lastIndex;
  }

  const rawBody = trimmed.slice(lastHeaderEnd);
  const startFen = headers.FEN ? headers.FEN.trim() : START_FEN;

  let board;
  try {
    board = new ChessBoard(startFen);
  } catch {
    return { error: `Invalid FEN header: "${startFen}"` };
  }

  const cleanBody = stripPgnAnnotations(rawBody);
  // Split into whitespace tokens, separating glued move numbers like "1.e4" or "1...e5"
  const rawTokens = cleanBody
    .replace(/(\d+\.+)/g, ' $1 ')
    .split(/\s+/)
    .filter(Boolean);

  const moves = [];
  let result = headers.Result || '*';
  const RESULT_TOKENS = new Set(['1-0', '0-1', '1/2-1/2', '*', '½-½']);

  for (const tok of rawTokens) {
    // Skip move numbers (e.g. "1.", "12...", "3")
    if (/^\d+\.*$/.test(tok)) continue;
    // Skip NAGs ($1, $2, etc.)
    if (/^\$\d+$/.test(tok)) continue;
    // Stop at result terminator
    if (RESULT_TOKENS.has(tok)) {
      result = tok === '½-½' ? '1/2-1/2' : tok;
      break;
    }

    const moverColor = board.turn;
    const fenBefore = board.toFen();
    const move = resolveMoveToken(board, tok);
    if (!move) {
      return {
        error: `Illegal or unrecognized move "${tok}" at ply ${moves.length + 1}.`,
      };
    }

    const san = board.moveToSan(move);
    const uci = moveToUci(move);
    const from = moveFrom(move);
    const to = moveTo(move);

    if (!board.makeMove(move, true)) {
      return {
        error: `Failed to apply move "${tok}" at ply ${moves.length + 1}.`,
      };
    }

    moves.push({
      move,
      san,
      uci,
      fenBefore,
      fenAfter: board.toFen(),
      from,
      to,
      color: moverColor,
    });
  }

  return {
    headers,
    startFen: board.history.length > 0 ? moves[0].fenBefore : board.toFen(),
    moves,
    finalFen: board.toFen(),
    result,
    error: null,
  };
}
