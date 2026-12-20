import { ChessBoard } from '../engine/chess.js';
import { ChessEngine } from '../engine/search.js';
import { ApexSearcher, SharedTT } from '../engine/apex_search.js';
import { EngineBot2Searcher } from '../engine/eb2_search.js';
import { getLevelById } from '../engine/levels.js';
import { moveToUci } from '../engine/constants.js';

const engine = new ChessEngine();
// Browser-safe 16MB ArrayBuffer TTs for Engine Bot, EngineBot2 & client-side Game Review (works 100% on GitHub Pages!)
const apexTT = new SharedTT(new ArrayBuffer((1 << 19) * 16), 19);
const apex = new ApexSearcher(apexTT, null, 0);
const eb2TT = new SharedTT(new ArrayBuffer((1 << 19) * 16), 19);
const eb2 = new EngineBot2Searcher(eb2TT, null, 0);

function toWinPct(cp, mate) {
  if (mate !== null && mate !== undefined) {
    return mate > 0 ? 100 : 0;
  }
  const clamped = Math.max(-1500, Math.min(1500, cp || 0));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
}

// Fast top-2 root evaluation using ApexSearcher for client-side Move Rating & Game Review
function evalTopTwo(fen, timeMs = 110) {
  const board = new ChessBoard(fen);
  const legal = board.generateLegalMoves();
  if (legal.length === 0) return { pv1: null, pv2: null };

  // Get best move via full Apex search
  const res1 = apex.search(board, { maxTimeMs: timeMs, maxDepth: 12, useBook: false });
  const pv1 = { uci: res1.uci, cp: res1.scoreCp, mate: res1.mateIn };

  // Quick 2nd-best check if multiple legal moves exist
  let pv2 = null;
  if (legal.length > 1 && timeMs >= 70) {
    let best2Score = -100000;
    let best2Uci = null;
    for (const m of legal) {
      const u = moveToUci(m);
      if (u === pv1.uci) continue;
      board.makeMove(m, false);
      const r = engine.search(board, 4, {
        maxDepth: 3,
        maxTimeMs: 18,
        useBook: false,
        configOverride: { evalNoiseCp: 0, blunderChance: 0, topCandidatePool: 1 },
      });
      board.unmakeMove(false);
      const sc = -r.scoreCp;
      if (sc > best2Score) {
        best2Score = sc;
        best2Uci = u;
      }
    }
    if (best2Uci) pv2 = { uci: best2Uci, cp: best2Score, mate: null };
  }

  return { pv1, pv2 };
}

function classifySingleMove({ fenBefore, fenAfter, playedUci, isBook, isSacrifice, ply }) {
  if (isBook && ply <= 12) {
    return { rating: 'book', bestUci: playedUci, wpLoss: 0 };
  }

  const { pv1, pv2 } = evalTopTwo(fenBefore, 110);
  if (!pv1) return { rating: 'good', bestUci: playedUci, wpLoss: 0 };

  const bestUci = pv1.uci;
  const wpBefore = toWinPct(pv1.cp, pv1.mate);
  const wpSecond = pv2 ? toWinPct(pv2.cp, pv2.mate) : null;

  let wpAfter;
  let afterMateForOpp = false;
  if (playedUci === bestUci) {
    wpAfter = wpBefore;
  } else {
    const afterBoard = new ChessBoard(fenAfter);
    const st = afterBoard.getGameStatus();
    if (st.over && st.reason === 'Checkmate') {
      wpAfter = 100;
    } else {
      const resAfter = apex.search(afterBoard, { maxTimeMs: 85, maxDepth: 10, useBook: false });
      const myCp = -resAfter.scoreCp;
      const myMate = resAfter.mateIn !== null ? -resAfter.mateIn : null;
      if (resAfter.mateIn !== null && resAfter.mateIn > 0) afterMateForOpp = true;
      wpAfter = toWinPct(myCp, myMate);
    }
  }

  const wpLoss = Math.max(0, wpBefore - wpAfter);
  const isTopMove = playedUci === bestUci;
  const onlyGoodMove = wpSecond !== null && (wpBefore - wpSecond) >= 12.0;
  const isUniqueMateSac = pv1.mate !== null && pv1.mate > 0 && (!pv2 || !pv2.mate);

  let rating = 'good';
  if (isSacrifice && wpLoss <= 2.5 && wpAfter >= 42 && (wpBefore < 96 || isUniqueMateSac)) {
    rating = 'brilliant';
  } else if (isTopMove && onlyGoodMove && wpBefore >= 38 && wpBefore <= 92) {
    rating = 'great';
  } else if (isTopMove || wpLoss <= 0.8) {
    rating = 'best';
  } else if (wpLoss <= 2.8) {
    rating = 'excellent';
  } else if (wpLoss <= 6.5) {
    rating = 'good';
  } else if (wpLoss <= 13.0) {
    rating = 'inaccuracy';
  } else if (wpLoss <= 23.0 && !afterMateForOpp) {
    rating = 'mistake';
  } else {
    rating = 'blunder';
  }

  return { rating, bestUci, wpLoss: Math.round(wpLoss * 10) / 10 };
}

function reviewFullGame(moves) {
  const emptyCounts = () => ({
    brilliant: 0, great: 0, best: 0, excellent: 0, good: 0,
    book: 0, inaccuracy: 0, mistake: 0, blunder: 0,
  });
  const counts = { white: emptyCounts(), black: emptyCounts() };
  const accList = { white: [], black: [] };
  const plies = [];

  const perMoveMs = moves.length > 45 ? 45 : moves.length > 20 ? 65 : 90;
  const evals = [];

  for (let i = 0; i < moves.length; i++) {
    const b = new ChessBoard(moves[i].fenBefore);
    evals.push(apex.search(b, { maxTimeMs: perMoveMs, maxDepth: 10, useBook: false }));
  }
  if (moves.length > 0) {
    const bLast = new ChessBoard(moves[moves.length - 1].fenAfter);
    evals.push(apex.search(bLast, { maxTimeMs: perMoveMs, maxDepth: 10, useBook: false }));
  }

  for (let i = 0; i < moves.length; i++) {
    const mv = moves[i];
    const isWhite = mv.color === 0;
    const sideKey = isWhite ? 'white' : 'black';
    const before = evals[i];
    const after = evals[i + 1];

    const bestUci = before.uci;
    const wpBefore = toWinPct(before.scoreCp, before.mateIn);
    const isCheckmate = mv.san && mv.san.endsWith('#');
    const moverCpAfter = isCheckmate ? 10000 : -after.scoreCp;
    const moverMateAfter = isCheckmate ? 0 : (after.mateIn !== null ? -after.mateIn : null);
    const afterMateForOpp = !isCheckmate && after.mateIn !== null && after.mateIn > 0;

    const wpAfter = isCheckmate
      ? 100
      : (mv.uci === bestUci ? wpBefore : toWinPct(moverCpAfter, moverMateAfter));

    const wpLoss = Math.max(0, wpBefore - wpAfter);
    const isTopMove = mv.uci === bestUci || isCheckmate;

    let rating = 'good';
    if (mv.isBook && i < 12) rating = 'book';
    else if (mv.isSacrifice && wpLoss <= 2.5 && wpAfter >= 42) rating = 'brilliant';
    else if (isTopMove || wpLoss <= 0.8) rating = 'best';
    else if (wpLoss <= 2.8) rating = 'excellent';
    else if (wpLoss <= 6.5) rating = 'good';
    else if (wpLoss <= 13.0) rating = 'inaccuracy';
    else if (wpLoss <= 23.0 && !afterMateForOpp) rating = 'mistake';
    else rating = 'blunder';

    const moveAcc = rating === 'book'
      ? 100
      : Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * wpLoss) - 3.1669));

    counts[sideKey][rating]++;
    accList[sideKey].push(moveAcc);

    const sign = isWhite ? 1 : -1;
    const evalWhiteCp = isCheckmate ? (isWhite ? 10000 : -10000) : moverCpAfter * sign;
    const evalWhiteMate = isCheckmate ? 0 : (moverMateAfter !== null ? moverMateAfter * sign : null);
    const whiteWinPct = isCheckmate ? (isWhite ? 100 : 0) : toWinPct(evalWhiteCp, evalWhiteMate);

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
  const estimateElo = (acc) => (acc <= 0 ? 400 : Math.round((350 + Math.pow(acc / 100, 2.35) * 2450) / 50) * 50);

  return {
    whiteAccuracy,
    blackAccuracy,
    whiteGameElo: estimateElo(whiteAccuracy),
    blackGameElo: estimateElo(blackAccuracy),
    counts,
    plies,
  };
}

self.onmessage = (e) => {
  const { type, fen, uciMoves, levelId, requestId, maxTimeMs, noDelay } = e.data;

  if (type === 'reset') {
    engine.reset();
    apexTT.clear();
    apex.resetLocal();
    eb2TT.clear();
    eb2.resetLocal();
    self.postMessage({ type: 'reset_ok', requestId });
    return;
  }

  if (type === 'think') {
    const board = fen ? new ChessBoard(fen) : new ChessBoard();
    if (!fen && Array.isArray(uciMoves) && uciMoves.length > 0) {
      for (const u of uciMoves) {
        const m = board.uciToMove(u);
        if (m) board.makeMove(m, true);
      }
    }
    const level = getLevelById(levelId);
    const tStart = Date.now();

    let result;
    if (level.isEb2) {
      eb2TT.newSearch();
      result = eb2.search(board, {
        maxTimeMs: maxTimeMs || level.config.maxTimeMs || 1600,
        maxDepth: 28,
        useBook: true,
      });
    } else if (level.isApex) {
      apexTT.newSearch();
      result = apex.search(board, {
        maxTimeMs: maxTimeMs || level.config.maxTimeMs || 1400,
        maxDepth: 24,
        useBook: true,
      });
    } else {
      const searchOpts = {};
      if (maxTimeMs) searchOpts.maxTimeMs = maxTimeMs;
      result = engine.search(board, levelId, searchOpts);
    }

    const elapsed = Date.now() - tStart;
    const minDelay = noDelay ? 0 : (level.config.thinkDelayMs || 0);
    const wait = Math.max(0, minDelay - elapsed);

    setTimeout(() => {
      self.postMessage({
        type: 'bestmove',
        requestId,
        uci: result.uci,
        scoreCp: result.scoreCp,
        mateIn: result.mateIn,
        depth: result.depth,
        nodes: result.nodes,
        nps: result.nps,
        timeMs: result.timeMs,
        pv: result.pv,
        fromBook: result.fromBook,
      });
    }, wait);
    return;
  }

  if (type === 'hint') {
    const board = new ChessBoard(fen);
    apexTT.newSearch();
    const res = apex.search(board, { maxTimeMs: 650, maxDepth: 16, useBook: true });
    const sign = board.turn === 0 ? 1 : -1;
    self.postMessage({
      type: 'hint_result',
      requestId,
      uci: res.uci,
      whiteCp: res.scoreCp * sign,
      whiteMateIn: res.mateIn !== null ? res.mateIn * sign : null,
      depth: res.depth,
      pv: res.pv,
    });
    return;
  }

  if (type === 'classify') {
    const res = classifySingleMove(e.data);
    self.postMessage({ type: 'classify_result', requestId, ...res });
    return;
  }

  if (type === 'review') {
    const res = reviewFullGame(e.data.moves || []);
    self.postMessage({ type: 'review_result', requestId, ...res });
  }
};
