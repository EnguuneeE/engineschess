import { ChessBoard } from '../src/engine/chess.js';
import { exportPgn, parsePgn } from '../src/engine/pgn.js';
import { isBookMove } from '../src/engine/book.js';
import { ENGINE_LEVELS, getLevelById } from '../src/engine/levels.js';
import {
  WHITE, BLACK, EMPTY, KNIGHT, BISHOP, ROOK, QUEEN, PAWN, KING, MATERIAL_VALUES,
  CASTLE_WK, CASTLE_WQ, CASTLE_BK, CASTLE_BQ,
  FLAG_CASTLE_K, FLAG_CASTLE_Q,
  START_FEN, moveFrom, moveTo, moveCaptured, movePromo, moveFlags, moveToUci,
} from '../src/engine/constants.js';
import { PIECE_SVGS, AVATAR_SVGS, BOARD_THEMES, MOVE_RATINGS } from './pieces.js';
import { sound } from './sound.js';
import { BrowserStockfish } from './stockfish_browser.js';
import { MultiplayerClient, normalizeRoomInput } from './multiplayer.js';

class ChessApp {
  constructor() {
    this.board = new ChessBoard();
    this.selectedLevelId = 3;
    this.activeBot = getLevelById(3);

    // Mode: 'human' (You vs Bot) | 'botvsbot' (Bot vs Bot / Stockfish 19)
    this.selectedMode = 'human';
    this.matchMode = 'human';
    this.chosenColorPref = 'white';
    // In human mode: playerColor = human's side
    // In botvsbot mode: playerColor = selected bot's side, opponent plays opposite
    this.playerColor = WHITE;
    this.opponentSpec = { kind: 'stockfish', elo: 0 };
    this.sfEngineName = 'Stockfish 19';
    this.battlePaused = false;
    this.battleSessionId = 0;
    this.flipped = false;

    // Clocks (UltraBullet, Bullet, Blitz, Rapid, Unlimited)
    this.timeBaseSec = 0;
    this.timeIncSec = 0;
    this.timeCategory = 'Unlimited';
    this.whiteTimeMs = 0;
    this.blackTimeMs = 0;
    this.clockInterval = null;
    this.lastClockTick = 0;

    this.gameActive = true;
    this.gameOverState = null;
    this.botThinking = false;
    this.requestCounter = 0;
    this.activeThinkReqId = null;

    this.startFen = START_FEN;
    this.importedMeta = null;
    this.moves = [];
    this.viewPly = 0;

    this.selectedSq = -1;
    this.legalForSelected = [];
    this.premoveTargetsForSelected = [];
    this.premoveQueue = []; // [{ from, to, promo }]
    this.premoveExecTimer = null;
    this.pendingPromotion = null;
    this.dragState = null;

    this.markedSquares = new Set();
    this.userArrows = [];
    this.hintArrow = null;
    this.reviewBestArrow = null;
    this.activeHintReqId = null;
    this.rightDragFrom = -1;

    // Game Review state
    this.activeTab = 'bots';
    this.reviewData = null;
    this.reviewMoveCount = -1;
    this.reviewLoading = false;

    // Online Multiplayer (Play a Friend via Invite Link)
    this.mp = new MultiplayerClient({
      onOffer: (msg) => this._onMpOffer(msg),
      onMessage: (msg) => this._onMpMessage(msg),
      onDisconnect: () => this._onMpRelayDisconnect(),
    });
    this.mpColorPref = 'white';
    this.mpMyName = (typeof localStorage !== 'undefined' && localStorage.getItem('ec_mp_name')) || '';
    this.mpOpponentName = 'Friend';
    this.mpRole = null; // 'host' | 'guest'
    this.mpRoomCode = null;
    this.mpInviteUrl = '';
    this.mpOpponentConnected = false;
    this.mpPendingOffer = null; // { type: 'draw' | 'takeback' | 'rematch' }
    this.mpSentRematch = false;
    this.mpHostConfig = null;
    this.mpJoinTimeout = null;

    // Backend capability detection (true when running local Node server, false on GitHub Pages static hosting)
    this.hasLocalBackend = false;
    this.pendingWorkerPromises = new Map();
    this.browserSf = new BrowserStockfish();
    this.directSfElo = 0;

    // Dedicated Web Workers: Bot 1, Bot 2 (isolated TT for Bot vs Bot!), and Analysis (Hints/Ratings/Review)
    const workerUrl = new URL('../src/worker/engine.worker.js', import.meta.url);
    this.worker = new Worker(workerUrl, { type: 'module' });
    this.worker2 = new Worker(workerUrl, { type: 'module' });
    this.analysisWorker = new Worker(workerUrl, { type: 'module' });
    this.worker.onmessage = (e) => this._handleWorkerMessage(e.data);
    this.worker2.onmessage = (e) => this._handleWorkerMessage(e.data);
    this.analysisWorker.onmessage = (e) => this._handleAnalysisWorkerMessage(e.data);

    this._cacheDom();
    this._bindEvents();
    this._renderBotList();
    this._startNewGame(false);
    this._checkStockfishStatus();
    this._checkInviteUrlOnLoad();
  }

  _cacheDom() {
    this.el = {
      boardGrid: document.getElementById('boardGrid'),
      arrowLayer: document.getElementById('arrowLayer'),
      dragGhost: document.getElementById('dragGhost'),
      promoOverlay: document.getElementById('promoOverlay'),
      promoDialog: document.getElementById('promoDialog'),

      topAvatar: document.getElementById('topAvatar'),
      topName: document.getElementById('topName'),
      topElo: document.getElementById('topElo'),
      topTier: document.getElementById('topTier'),
      topCaptured: document.getElementById('topCaptured'),
      thinkingBadge: document.getElementById('thinkingBadge'),
      topClock: document.getElementById('topClock'),

      bottomAvatar: document.getElementById('bottomAvatar'),
      bottomName: document.getElementById('bottomName'),
      bottomElo: document.getElementById('bottomElo'),
      bottomTier: document.getElementById('bottomTier'),
      bottomCaptured: document.getElementById('bottomCaptured'),
      bottomThinkingBadge: document.getElementById('bottomThinkingBadge'),
      bottomClock: document.getElementById('bottomClock'),

      tabBots: document.getElementById('tabBots'),
      tabFriend: document.getElementById('tabFriend'),
      mpTabDot: document.getElementById('mpTabDot'),
      tabGame: document.getElementById('tabGame'),
      tabReview: document.getElementById('tabReview'),
      moveCountBadge: document.getElementById('moveCountBadge'),
      viewBots: document.getElementById('viewBots'),
      viewFriend: document.getElementById('viewFriend'),
      viewGame: document.getElementById('viewGame'),
      viewReview: document.getElementById('viewReview'),

      mpLobbyView: document.getElementById('mpLobbyView'),
      mpWaitingView: document.getElementById('mpWaitingView'),
      mpPlayerName: document.getElementById('mpPlayerName'),
      mpColorPicker: document.getElementById('mpColorPicker'),
      mpTimeSelect: document.getElementById('mpTimeSelect'),
      btnCreateRoom: document.getElementById('btnCreateRoom'),
      mpJoinInput: document.getElementById('mpJoinInput'),
      btnJoinRoom: document.getElementById('btnJoinRoom'),
      mpErrorBanner: document.getElementById('mpErrorBanner'),
      mpPulseDot: document.getElementById('mpPulseDot'),
      mpWaitStatus: document.getElementById('mpWaitStatus'),
      mpRoomCodePill: document.getElementById('mpRoomCodePill'),
      mpInviteLinkInput: document.getElementById('mpInviteLinkInput'),
      btnCopyInviteLink: document.getElementById('btnCopyInviteLink'),
      mpWaitHint: document.getElementById('mpWaitHint'),
      btnCancelRoom: document.getElementById('btnCancelRoom'),

      mpOfferBanner: document.getElementById('mpOfferBanner'),
      mpOfferText: document.getElementById('mpOfferText'),
      btnAcceptOffer: document.getElementById('btnAcceptOffer'),
      btnDeclineOffer: document.getElementById('btnDeclineOffer'),

      mpActions: document.getElementById('mpActions'),
      btnMpDraw: document.getElementById('btnMpDraw'),
      btnMpTakeback: document.getElementById('btnMpTakeback'),
      btnMpReview: document.getElementById('btnMpReview'),
      btnMpResign: document.getElementById('btnMpResign'),
      btnMpRematch: document.getElementById('btnMpRematch'),
      btnMpCopyLink: document.getElementById('btnMpCopyLink'),
      btnMpLeave: document.getElementById('btnMpLeave'),

      reviewEvalWrap: document.getElementById('reviewEvalWrap'),
      reviewEvalBar: document.getElementById('reviewEvalBar'),
      reviewEvalWhite: document.getElementById('reviewEvalWhite'),
      reviewEvalTop: document.getElementById('reviewEvalTop'),
      reviewEvalBottom: document.getElementById('reviewEvalBottom'),

      botList: document.getElementById('botList'),
      modeSwitch: document.getElementById('modeSwitch'),
      colorLabel: document.getElementById('colorLabel'),
      colorPicker: document.getElementById('colorPicker'),
      timeControlSelect: document.getElementById('timeControlSelect'),
      boardThemePicker: document.getElementById('boardThemePicker'),
      sfDirectEloRow: document.getElementById('sfDirectEloRow'),
      sfDirectEloSelect: document.getElementById('sfDirectEloSelect'),
      opponentRow: document.getElementById('opponentRow'),
      opponentSelect: document.getElementById('opponentSelect'),
      startMatchBtn: document.getElementById('startMatchBtn'),

      activeBotAvatar: document.getElementById('activeBotAvatar'),
      activeBotTitle: document.getElementById('activeBotTitle'),
      activeBotSub: document.getElementById('activeBotSub'),
      hintPill: document.getElementById('hintPill'),

      ratingBanner: document.getElementById('ratingBanner'),
      ratingBannerIcon: document.getElementById('ratingBannerIcon'),
      ratingBannerTitle: document.getElementById('ratingBannerTitle'),
      ratingBannerSub: document.getElementById('ratingBannerSub'),

      movesContainer: document.getElementById('movesContainer'),
      movesEmpty: document.getElementById('movesEmpty'),
      movesTable: document.getElementById('movesTable'),

      btnFirst: document.getElementById('btnFirst'),
      btnPrev: document.getElementById('btnPrev'),
      btnNext: document.getElementById('btnNext'),
      btnLast: document.getElementById('btnLast'),
      btnFlip: document.getElementById('btnFlip'),
      btnOpenPgn: document.getElementById('btnOpenPgn'),
      btnReviewImportPgn: document.getElementById('btnReviewImportPgn'),

      humanActions: document.getElementById('humanActions'),
      btnHint: document.getElementById('btnHint'),
      btnOpenReview: document.getElementById('btnOpenReview'),
      btnUndo: document.getElementById('btnUndo'),
      btnNewGame: document.getElementById('btnNewGame'),
      btnChangeBot: document.getElementById('btnChangeBot'),
      btnResign: document.getElementById('btnResign'),

      sfActions: document.getElementById('sfActions'),
      btnPauseBattle: document.getElementById('btnPauseBattle'),
      btnSfReview: document.getElementById('btnSfReview'),
      btnSfRematch: document.getElementById('btnSfRematch'),
      btnSfChangeBot: document.getElementById('btnSfChangeBot'),
      btnSfStop: document.getElementById('btnSfStop'),

      reviewLoading: document.getElementById('reviewLoading'),
      reviewLoadingSub: document.getElementById('reviewLoadingSub'),
      reviewEmpty: document.getElementById('reviewEmpty'),
      btnStartReviewEmpty: document.getElementById('btnStartReviewEmpty'),
      reviewContent: document.getElementById('reviewContent'),
      revWhiteAvatar: document.getElementById('revWhiteAvatar'),
      revWhiteName: document.getElementById('revWhiteName'),
      revWhiteAcc: document.getElementById('revWhiteAcc'),
      revWhiteElo: document.getElementById('revWhiteElo'),
      revBlackAvatar: document.getElementById('revBlackAvatar'),
      revBlackName: document.getElementById('revBlackName'),
      revBlackAcc: document.getElementById('revBlackAcc'),
      revBlackElo: document.getElementById('revBlackElo'),
      evalGraphSvg: document.getElementById('evalGraphSvg'),
      revGraphPly: document.getElementById('revGraphPly'),
      reviewMoveCard: document.getElementById('reviewMoveCard'),
      revMoveIcon: document.getElementById('revMoveIcon'),
      revMoveTitle: document.getElementById('revMoveTitle'),
      revMoveSub: document.getElementById('revMoveSub'),
      reviewBreakdownTable: document.getElementById('reviewBreakdownTable'),
      revFirst: document.getElementById('revFirst'),
      revPrev: document.getElementById('revPrev'),
      revNext: document.getElementById('revNext'),
      revLast: document.getElementById('revLast'),
      revKeyMoment: document.getElementById('revKeyMoment'),
      revBackToGame: document.getElementById('revBackToGame'),

      gameOverModal: document.getElementById('gameOverModal'),
      modalCloseBtn: document.getElementById('modalCloseBtn'),
      modalBanner: document.getElementById('modalBanner'),
      modalTitle: document.getElementById('modalTitle'),
      modalSubtitle: document.getElementById('modalSubtitle'),
      modalPlayerAvatar: document.getElementById('modalPlayerAvatar'),
      modalBotAvatar: document.getElementById('modalBotAvatar'),
      modalBotName: document.getElementById('modalBotName'),
      modalScore: document.getElementById('modalScore'),
      modalStats: document.getElementById('modalStats'),
      modalReviewBtn: document.getElementById('modalReviewBtn'),
      modalRematchBtn: document.getElementById('modalRematchBtn'),
      modalPgnBtn: document.getElementById('modalPgnBtn'),
      modalNewBotBtn: document.getElementById('modalNewBotBtn'),

      pgnModal: document.getElementById('pgnModal'),
      pgnModalCloseBtn: document.getElementById('pgnModalCloseBtn'),
      pgnTabExport: document.getElementById('pgnTabExport'),
      pgnTabImport: document.getElementById('pgnTabImport'),
      pgnExportView: document.getElementById('pgnExportView'),
      pgnImportView: document.getElementById('pgnImportView'),
      pgnExportText: document.getElementById('pgnExportText'),
      fenExportInput: document.getElementById('fenExportInput'),
      btnCopyFen: document.getElementById('btnCopyFen'),
      btnCopyPgn: document.getElementById('btnCopyPgn'),
      btnDownloadPgn: document.getElementById('btnDownloadPgn'),
      pgnImportText: document.getElementById('pgnImportText'),
      pgnImportError: document.getElementById('pgnImportError'),
      btnUploadPgnFile: document.getElementById('btnUploadPgnFile'),
      pgnFileInput: document.getElementById('pgnFileInput'),
      btnLoadPgn: document.getElementById('btnLoadPgn'),
      btnLoadAndReviewPgn: document.getElementById('btnLoadAndReviewPgn'),
    };
  }

  async _checkStockfishStatus() {
    try {
      const res = await fetch('./api/stockfish/status');
      if (!res.ok) throw new Error('no backend');
      const data = await res.json();
      if (data.available) {
        this.hasLocalBackend = true;
        if (data.name) this.sfEngineName = data.name;
        return;
      }
    } catch {
      // Static hosting (GitHub Pages) — uses built-in Stockfish 19 lite-single WASM!
    }
    this.hasLocalBackend = false;
  }

  async _resetStockfish() {
    if (this.hasLocalBackend) {
      try {
        await fetch('./api/stockfish/newgame', { method: 'POST' });
        return;
      } catch {
        // fallback to browser WASM
      }
    }
    await this.browserSf.newGame();
  }

  async _requestStockfishMove({ fen = null, moves, movetime, elo }) {
    if (this.hasLocalBackend) {
      const res = await fetch('./api/stockfish/move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fen, moves, movetime, elo: elo || null }),
      });
      const data = await res.json();
      if (!res.ok || !data.bestmove) throw new Error(data.error || 'Stockfish returned no move');
      return data;
    }
    return this.browserSf.getMove({ fen, moves, movetime, elo: elo || null });
  }

  _runAnalysisWorker(payload) {
    return new Promise((resolve) => {
      const requestId = ++this.requestCounter;
      this.pendingWorkerPromises.set(requestId, resolve);
      this.analysisWorker.postMessage({ ...payload, requestId });
    });
  }

  _handleAnalysisWorkerMessage(msg) {
    if (msg.type === 'hint_result') {
      this._handleWorkerMessage(msg);
      return;
    }
    if (msg.requestId && this.pendingWorkerPromises.has(msg.requestId)) {
      const resolve = this.pendingWorkerPromises.get(msg.requestId);
      this.pendingWorkerPromises.delete(msg.requestId);
      resolve(msg);
    }
  }

  _bindEvents() {
    this.el.tabBots.addEventListener('click', () => this._switchTab('bots'));
    this.el.tabFriend.addEventListener('click', () => this._switchTab('friend'));
    this.el.tabGame.addEventListener('click', () => this._switchTab('game'));
    this.el.tabReview.addEventListener('click', () => this._openGameReview());
    this.el.btnOpenReview.addEventListener('click', () => this._openGameReview());
    this.el.btnSfReview.addEventListener('click', () => this._openGameReview());
    this.el.btnMpReview.addEventListener('click', () => this._openGameReview());
    this.el.btnStartReviewEmpty.addEventListener('click', () => this._openGameReview(true));
    this.el.revBackToGame.addEventListener('click', () => this._switchTab('game'));

    // Multiplayer Friend Lobby & In-Game Controls
    if (this.mpMyName) this.el.mpPlayerName.value = this.mpMyName;
    this.el.mpPlayerName.addEventListener('input', () => {
      this.mpMyName = this.el.mpPlayerName.value.trim();
      try { localStorage.setItem('ec_mp_name', this.mpMyName); } catch { /* ignore */ }
    });
    this.el.mpColorPicker.addEventListener('click', (e) => {
      const btn = e.target.closest('.color-opt');
      if (!btn) return;
      this.mpColorPref = btn.dataset.color;
      this.el.mpColorPicker.querySelectorAll('.color-opt').forEach((b) => b.classList.toggle('active', b === btn));
    });
    this.el.btnCreateRoom.addEventListener('click', () => this._createMultiplayerRoom());
    this.el.btnJoinRoom.addEventListener('click', () => this._joinFromInput());
    this.el.mpJoinInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this._joinFromInput();
    });
    this.el.btnCopyInviteLink.addEventListener('click', () => {
      this._copyTextWithFeedback(this.mpInviteUrl, this.el.btnCopyInviteLink, '📋 Copy Invite Link');
    });
    this.el.btnMpCopyLink.addEventListener('click', () => {
      this._copyTextWithFeedback(this.mpInviteUrl, this.el.btnMpCopyLink, '🔗 Invite Link');
    });
    this.el.btnCancelRoom.addEventListener('click', () => this._leaveMultiplayerRoom());
    this.el.btnMpLeave.addEventListener('click', () => {
      this._leaveMultiplayerRoom();
      this._switchTab('friend');
    });
    this.el.btnMpDraw.addEventListener('click', () => this._sendMpDrawOffer());
    this.el.btnMpTakeback.addEventListener('click', () => this._sendMpTakebackRequest());
    this.el.btnMpResign.addEventListener('click', () => this._resign());
    this.el.btnMpRematch.addEventListener('click', () => this._sendMpRematchRequest());
    this.el.btnAcceptOffer.addEventListener('click', () => this._respondToMpOffer(true));
    this.el.btnDeclineOffer.addEventListener('click', () => this._respondToMpOffer(false));
    this.el.modalReviewBtn.addEventListener('click', () => {
      this.el.gameOverModal.classList.add('hidden');
      this._openGameReview(true);
    });
    this.el.btnChangeBot.addEventListener('click', () => this._switchTab('bots'));
    this.el.btnSfChangeBot.addEventListener('click', () => {
      this._stopBattle();
      this._switchTab('bots');
    });

    // Review navigation
    this.el.revFirst.addEventListener('click', () => this._jumpToPly(0));
    this.el.revPrev.addEventListener('click', () => this._jumpToPly(Math.max(0, this.viewPly - 1)));
    this.el.revNext.addEventListener('click', () => this._jumpToPly(Math.min(this.moves.length, this.viewPly + 1)));
    this.el.revLast.addEventListener('click', () => this._jumpToPly(this.moves.length));
    this.el.revKeyMoment.addEventListener('click', () => this._jumpToNextKeyMoment());

    this.el.modeSwitch.addEventListener('click', (e) => {
      const btn = e.target.closest('.mode-opt');
      if (!btn) return;
      this.selectedMode = btn.dataset.mode;
      this.el.modeSwitch.querySelectorAll('.mode-opt').forEach((b) => b.classList.toggle('active', b === btn));
      const isBvB = this.selectedMode === 'botvsbot';
      this.el.opponentRow.classList.toggle('hidden', !isBvB);
      this.el.colorLabel.textContent = isBvB ? 'Bot 1 Side' : 'I Play As';
      this._updatePlayButton();
    });

    this.el.opponentSelect.addEventListener('change', () => this._updatePlayButton());
    this.el.sfDirectEloSelect.addEventListener('change', () => this._updatePlayButton());
    this.el.timeControlSelect.addEventListener('change', () => this._updatePlayButton());

    // Unlock Web Audio samples on first user interaction
    const unlockOnce = () => {
      sound.unlock();
      window.removeEventListener('pointerdown', unlockOnce);
    };
    window.addEventListener('pointerdown', unlockOnce);

    this.el.boardThemePicker.addEventListener('click', (e) => {
      const btn = e.target.closest('.color-opt');
      if (!btn) return;
      const theme = BOARD_THEMES.find((t) => t.id === btn.dataset.board);
      if (!theme) return;
      this.el.boardThemePicker.querySelectorAll('.color-opt').forEach((b) => b.classList.toggle('active', b === btn));
      this.el.boardGrid.style.backgroundImage = `url('${theme.img}')`;
      document.documentElement.style.setProperty('--coord-light', theme.lightCoord);
      document.documentElement.style.setProperty('--coord-dark', theme.darkCoord);
    });

    this.el.colorPicker.addEventListener('click', (e) => {
      const btn = e.target.closest('.color-opt');
      if (!btn) return;
      this.chosenColorPref = btn.dataset.color;
      this.el.colorPicker.querySelectorAll('.color-opt').forEach((b) => b.classList.toggle('active', b === btn));
    });

    this.el.startMatchBtn.addEventListener('click', () => {
      this._startNewGame(true);
      this._switchTab('game');
    });

    this.el.btnFirst.addEventListener('click', () => this._jumpToPly(0));
    this.el.btnPrev.addEventListener('click', () => this._jumpToPly(Math.max(0, this.viewPly - 1)));
    this.el.btnNext.addEventListener('click', () => this._jumpToPly(Math.min(this.moves.length, this.viewPly + 1)));
    this.el.btnLast.addEventListener('click', () => this._jumpToPly(this.moves.length));
    this.el.btnFlip.addEventListener('click', () => this._flipBoard());
    this.el.btnOpenPgn.addEventListener('click', () => this._openPgnModal('export'));
    this.el.btnReviewImportPgn.addEventListener('click', () => this._openPgnModal('import'));

    this.el.modalPgnBtn.addEventListener('click', () => {
      this.el.gameOverModal.classList.add('hidden');
      this._openPgnModal('export');
    });
    this.el.pgnModalCloseBtn.addEventListener('click', () => this._closePgnModal());
    this.el.pgnModal.addEventListener('click', (e) => {
      if (e.target === this.el.pgnModal) this._closePgnModal();
    });
    this.el.pgnTabExport.addEventListener('click', () => this._switchPgnTab('export'));
    this.el.pgnTabImport.addEventListener('click', () => this._switchPgnTab('import'));
    this.el.btnCopyPgn.addEventListener('click', () => this._copyPgn());
    this.el.btnCopyFen.addEventListener('click', () => this._copyFen());
    this.el.btnDownloadPgn.addEventListener('click', () => this._downloadPgn());
    this.el.btnUploadPgnFile.addEventListener('click', () => this.el.pgnFileInput.click());
    this.el.pgnFileInput.addEventListener('change', (e) => this._handlePgnFileUpload(e));
    this.el.btnLoadPgn.addEventListener('click', () => this._importPgnFromModal(false));
    this.el.btnLoadAndReviewPgn.addEventListener('click', () => this._importPgnFromModal(true));

    this.el.btnHint.addEventListener('click', () => this._requestHint());
    this.el.btnUndo.addEventListener('click', () => this._takeback());
    this.el.btnNewGame.addEventListener('click', () => this._startNewGame(true));
    this.el.btnResign.addEventListener('click', () => this._resign());

    this.el.btnPauseBattle.addEventListener('click', () => this._togglePauseBattle());
    this.el.btnSfRematch.addEventListener('click', () => this._startNewGame(true));
    this.el.btnSfStop.addEventListener('click', () => this._stopBattle());

    this.el.modalCloseBtn.addEventListener('click', () => this.el.gameOverModal.classList.add('hidden'));
    this.el.modalRematchBtn.addEventListener('click', () => {
      this.el.gameOverModal.classList.add('hidden');
      if (this.matchMode === 'multiplayer') {
        this._sendMpRematchRequest();
      } else {
        this._startNewGame(true);
      }
    });
    this.el.modalNewBotBtn.addEventListener('click', () => {
      this.el.gameOverModal.classList.add('hidden');
      if (this.matchMode === 'multiplayer') {
        this._leaveMultiplayerRoom();
      }
      this._switchTab('bots');
    });

    this.el.boardGrid.addEventListener('contextmenu', (e) => e.preventDefault());
    this.el.boardGrid.addEventListener('pointerdown', (e) => this._onBoardPointerDown(e));
    window.addEventListener('pointermove', (e) => this._onPointerMove(e));
    window.addEventListener('pointerup', (e) => this._onPointerUp(e));

    window.addEventListener('beforeunload', () => {
      if (this.mpRoomCode) this.mp.disconnect(true);
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.el.pgnModal.classList.contains('hidden')) {
        this._closePgnModal();
        return;
      }
      if (['SELECT', 'INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
      if (e.key === 'ArrowLeft') this._jumpToPly(Math.max(0, this.viewPly - 1));
      else if (e.key === 'ArrowRight') this._jumpToPly(Math.min(this.moves.length, this.viewPly + 1));
      else if (e.key === 'Home') this._jumpToPly(0);
      else if (e.key === 'End') this._jumpToPly(this.moves.length);
      else if (e.key === 'f' || e.key === 'F') this._flipBoard();
      else if (e.key === 'h' || e.key === 'H') this._requestHint();
      else if (e.key === 'Escape' && this.premoveQueue.length > 0) {
        this._clearPremoves(true);
      }
    });
  }

  _switchTab(tab) {
    this.activeTab = tab;
    const isBots = tab === 'bots';
    const isFriend = tab === 'friend';
    const isGame = tab === 'game';
    const isReview = tab === 'review';

    this.el.tabBots.classList.toggle('active', isBots);
    this.el.tabFriend.classList.toggle('active', isFriend);
    this.el.tabGame.classList.toggle('active', isGame);
    this.el.tabReview.classList.toggle('active', isReview);
    this.el.viewBots.classList.toggle('hidden', !isBots);
    this.el.viewFriend.classList.toggle('hidden', !isFriend);
    this.el.viewGame.classList.toggle('hidden', !isGame);
    this.el.viewReview.classList.toggle('hidden', !isReview);

    // Show vertical eval bar & best-move review arrows only during Game Review
    this.el.reviewEvalWrap.classList.toggle('hidden', !(isReview && this.reviewData));
    if (!isReview) {
      this.reviewBestArrow = null;
      this._renderArrows();
    } else if (this.reviewData) {
      this._syncReviewViewForCurrentPly();
    }
  }

  _renderBotList() {
    this.el.botList.innerHTML = '';
    for (const lvl of ENGINE_LEVELS) {
      const card = document.createElement('div');
      const extraClass = lvl.isStockfish ? ' sf-card' : lvl.isEb2 ? ' eb2-card' : lvl.isApex ? ' boss-card' : '';
      card.className = `bot-card${extraClass}${lvl.id === this.selectedLevelId ? ' selected' : ''}`;
      card.dataset.levelId = String(lvl.id);

      const maxPips = 8;
      const pips = Array.from({ length: maxPips }, (_, i) =>
        `<span class="elo-pip" style="${i < lvl.id ? `background:${lvl.badgeColor}` : ''}"></span>`
      ).join('');
      const eloBadge = lvl.isStockfish ? '~3600 ELO' : `${lvl.elo} ELO`;

      card.innerHTML = `
        <div class="bot-card-avatar">${AVATAR_SVGS[lvl.avatar]}</div>
        <div class="bot-card-main">
          <div class="bot-card-top">
            <span class="bot-card-name">${lvl.name}</span>
            <span class="bot-card-elo" style="border-left: 3px solid ${lvl.badgeColor}">${eloBadge}</span>
          </div>
          <div class="bot-card-sub">
            <span class="bot-card-tier">${lvl.title} (${lvl.eloRange})</span>
            <div class="elo-meter">${pips}</div>
          </div>
        </div>
      `;

      card.addEventListener('click', () => {
        this.selectedLevelId = lvl.id;
        this._renderBotList();
        this._updatePlayButton();
      });

      this.el.botList.appendChild(card);
    }
    this._updatePlayButton();
  }

  _parseOpponentSpec() {
    const val = this.el.opponentSelect.value || 'sf:0';
    if (val.startsWith('sf:')) {
      const elo = Number(val.slice(3)) || 0;
      return {
        kind: 'stockfish',
        elo,
        name: this.sfEngineName || 'Stockfish 19',
        avatar: 'stockfish',
        badgeColor: '#2dd4bf',
        title: 'NNUE',
      };
    }
    const id = Number(val.slice(4)) || 5;
    const lvl = getLevelById(id);
    return {
      kind: 'bot',
      level: lvl,
      elo: lvl.elo,
      name: lvl.name,
      avatar: lvl.avatar,
      badgeColor: lvl.badgeColor,
      title: lvl.title,
      isApex: Boolean(lvl.isApex),
      isEb2: Boolean(lvl.isEb2),
    };
  }

  _parseTimeControl() {
    const val = this.el.timeControlSelect.value || '0';
    if (val === '0') return { base: 0, inc: 0, category: 'Unlimited', shortLabel: '' };
    const [bStr, iStr] = val.split('+');
    const base = Number(bStr) || 0;
    const inc = Number(iStr) || 0;
    let category = 'Rapid';
    let icon = '⏱';
    if (base <= 30) { category = 'UltraBullet'; icon = '⚡'; }
    else if (base <= 120) { category = 'Bullet'; icon = '🚀'; }
    else if (base <= 300) { category = 'Blitz'; icon = '🔥'; }
    const timeLabel = base < 60 ? `${base}s` : `${base / 60}${inc ? `|${inc}` : 'm'}`;
    return { base, inc, category, shortLabel: `${icon} ${timeLabel}` };
  }

  _updatePlayButton() {
    const lvl = getLevelById(this.selectedLevelId);
    const tc = this._parseTimeControl();
    const tcSuffix = tc.shortLabel ? ` · ${tc.shortLabel}` : '';
    this.el.sfDirectEloRow.classList.toggle('hidden', !lvl.isStockfish);

    if (this.selectedMode === 'botvsbot') {
      const opp = this._parseOpponentSpec();
      this.el.startMatchBtn.textContent = `${lvl.name} vs ${opp.name}${tcSuffix}`;
    } else if (lvl.isStockfish) {
      const sfElo = Number(this.el.sfDirectEloSelect.value) || 0;
      const eloStr = sfElo ? `${sfElo}` : '~3600';
      this.el.startMatchBtn.textContent = `Play Stockfish 19 (${eloStr})${tcSuffix}`;
    } else {
      this.el.startMatchBtn.textContent = `Play ${lvl.name} (${lvl.elo})${tcSuffix}`;
    }
  }

  async _startNewGame(playAudio = true) {
    if (this.mpRoomCode) {
      this._leaveMultiplayerRoom();
    }
    this._stopClock();
    this.battleSessionId++;
    const session = this.battleSessionId;

    this.activeBot = getLevelById(this.selectedLevelId);
    this.directSfElo = Number(this.el.sfDirectEloSelect.value) || 0;
    this.matchMode = this.selectedMode;
    this.opponentSpec = this._parseOpponentSpec();
    this.battlePaused = false;

    const tc = this._parseTimeControl();
    this.timeBaseSec = tc.base;
    this.timeIncSec = tc.inc;
    this.timeCategory = tc.category;
    this.whiteTimeMs = tc.base * 1000;
    this.blackTimeMs = tc.base * 1000;

    if (this.chosenColorPref === 'white') this.playerColor = WHITE;
    else if (this.chosenColorPref === 'black') this.playerColor = BLACK;
    else this.playerColor = Math.random() < 0.5 ? WHITE : BLACK;

    this.flipped = this.playerColor === BLACK;

    this.board = new ChessBoard(START_FEN);
    this.startFen = START_FEN;
    this.importedMeta = null;
    this.moves = [];
    this.viewPly = 0;
    this.gameActive = true;
    this.gameOverState = null;
    this.botThinking = false;
    this.activeThinkReqId = null;
    this.selectedSq = -1;
    this.legalForSelected = [];
    this.premoveTargetsForSelected = [];
    this.premoveQueue = [];
    this.pendingPromotion = null;
    this.markedSquares.clear();
    this.userArrows = [];
    this.reviewBestArrow = null;
    this.reviewData = null;
    this.reviewMoveCount = -1;
    this.el.reviewEvalWrap.classList.add('hidden');
    this._clearHint();

    this.worker.postMessage({ type: 'reset', requestId: ++this.requestCounter });
    this.worker2.postMessage({ type: 'reset', requestId: ++this.requestCounter });
    if (this.hasLocalBackend && (this.activeBot.isApex || (this.matchMode === 'botvsbot' && this.opponentSpec.isApex))) {
      fetch('./api/apex/reset', { method: 'POST' }).catch(() => {});
    }
    if (this.hasLocalBackend && (this.activeBot.isEb2 || (this.matchMode === 'botvsbot' && this.opponentSpec.isEb2))) {
      fetch('./api/eb2/reset', { method: 'POST' }).catch(() => {});
    }

    const isBvB = this.matchMode === 'botvsbot';
    this.el.humanActions.classList.toggle('hidden', isBvB);
    this.el.sfActions.classList.toggle('hidden', !isBvB);
    this.el.mpActions.classList.add('hidden');
    this._hideMpOfferBanner();
    this.el.btnPauseBattle.textContent = '⏸ Pause';

    const tcBadge = tc.base > 0 ? ` · ${tc.category} (${tc.shortLabel})` : '';
    const bot1EloLabel = this.activeBot.isStockfish
      ? (this.directSfElo ? `${this.directSfElo} ELO` : '~3600 ELO')
      : `${this.activeBot.elo} ELO`;
    if (isBvB) {
      const oppEloText = this.opponentSpec.kind === 'stockfish'
        ? (this.opponentSpec.elo ? `${this.opponentSpec.elo} ELO` : '~3600 ELO')
        : `${this.opponentSpec.elo} ELO`;
      this.el.activeBotAvatar.innerHTML = AVATAR_SVGS[this.opponentSpec.avatar];
      this.el.activeBotTitle.textContent = `${this.activeBot.name} vs ${this.opponentSpec.name}`;
      this.el.activeBotSub.textContent = `${bot1EloLabel} vs ${oppEloText}${tcBadge}`;
    } else {
      this.el.activeBotAvatar.innerHTML = AVATAR_SVGS[this.activeBot.avatar];
      this.el.activeBotTitle.textContent = this.activeBot.name;
      this.el.activeBotSub.textContent = `${bot1EloLabel} · ${this.activeBot.title}${tcBadge}`;
    }

    this._setThinkingIndicators(null);
    this._updateRatingBanner(null);
    this.el.promoOverlay.classList.add('hidden');
    this.el.gameOverModal.classList.add('hidden');

    this._renderPlayerBanners();
    this._renderMoveList();
    this._renderBoard();
    this._updateClocksUI();

    if (playAudio) sound.playGameStart();
    if (this.timeBaseSec > 0) this._startClock();

    const needsSf = this.activeBot.isStockfish || (isBvB && this.opponentSpec.kind === 'stockfish');
    if (needsSf) {
      try {
        await this._resetStockfish();
      } catch {
        // handled on move
      }
      if (session !== this.battleSessionId || !this.gameActive) return;
    }

    if (isBvB) {
      this._stepBotBattle(session);
    } else if (this.board.turn !== this.playerColor) {
      this._triggerBotMove();
    }
  }

  _setThinkingIndicators(colorThinking) {
    // colorThinking: WHITE | BLACK | null
    const topIsWhite = this.flipped;
    const topThinking = colorThinking !== null && ((topIsWhite && colorThinking === WHITE) || (!topIsWhite && colorThinking === BLACK));
    const bottomThinking = colorThinking !== null && !topThinking;
    this.el.thinkingBadge.classList.toggle('hidden', !topThinking);
    this.el.bottomThinkingBadge.classList.toggle('hidden', !bottomThinking);
  }

  _getDisplayBoard() {
    if (this.viewPly === this.moves.length) return this.board;
    const fen = this.viewPly === 0 ? this.startFen : this.moves[this.viewPly - 1].fenAfter;
    return new ChessBoard(fen);
  }

  _renderPlayerBanners() {
    const displayBoard = this._getDisplayBoard();
    const { capturedByWhite, capturedByBlack, whiteAdvantage } = displayBoard.getCapturedAndMaterial();

    const topIsWhite = this.flipped;
    const bottomIsWhite = !this.flipped;
    const isBvB = this.matchMode === 'botvsbot';
    const isMp = this.matchMode === 'multiplayer';

    // Determine who sits on each color
    // In human mode: playerColor = You, opposite = activeBot
    // In botvsbot mode: playerColor = activeBot, opposite = opponentSpec
    // In multiplayer mode: playerColor = You, opposite = Friend
    const renderStrip = (isTop, isWhiteSide) => {
      const avatarEl = isTop ? this.el.topAvatar : this.el.bottomAvatar;
      const nameEl = isTop ? this.el.topName : this.el.bottomName;
      const eloEl = isTop ? this.el.topElo : this.el.bottomElo;
      const tierEl = isTop ? this.el.topTier : this.el.bottomTier;
      const capEl = isTop ? this.el.topCaptured : this.el.bottomCaptured;

      const sideColor = isWhiteSide ? WHITE : BLACK;
      const isPlayerSide = sideColor === this.playerColor;

      if (isMp) {
        if (isPlayerSide) {
          avatarEl.innerHTML = AVATAR_SVGS.player;
          nameEl.textContent = this.mpMyName || 'You';
          eloEl.textContent = isWhiteSide ? '(White)' : '(Black)';
          tierEl.classList.add('hidden');
        } else {
          avatarEl.innerHTML = AVATAR_SVGS.friend;
          nameEl.textContent = this.mpOpponentName || 'Friend';
          eloEl.textContent = isWhiteSide ? '(White)' : '(Black)';
          tierEl.textContent = this.mpOpponentConnected ? 'Online' : 'Offline';
          tierEl.style.background = this.mpOpponentConnected ? 'rgba(129, 182, 76, 0.25)' : 'rgba(202, 52, 49, 0.3)';
          tierEl.classList.remove('hidden');
        }
      } else if (isBvB) {
        if (isPlayerSide) {
          avatarEl.innerHTML = AVATAR_SVGS[this.activeBot.avatar];
          nameEl.textContent = this.activeBot.name;
          eloEl.textContent = this.activeBot.isStockfish
            ? (this.directSfElo ? `(${this.directSfElo} ELO)` : '(~3600 ELO)')
            : `(${this.activeBot.elo} ELO)`;
          tierEl.textContent = this.activeBot.title;
          tierEl.style.background = `${this.activeBot.badgeColor}33`;
          tierEl.classList.remove('hidden');
        } else {
          const opp = this.opponentSpec;
          avatarEl.innerHTML = AVATAR_SVGS[opp.avatar];
          nameEl.textContent = opp.kind === 'stockfish' ? (this.sfEngineName || 'Stockfish 19') : opp.name;
          eloEl.textContent = opp.kind === 'stockfish'
            ? (opp.elo ? `(${opp.elo} ELO)` : '(~3600 ELO)')
            : `(${opp.elo} ELO)`;
          tierEl.textContent = opp.title;
          tierEl.style.background = `${opp.badgeColor}33`;
          tierEl.classList.remove('hidden');
        }
      } else if (!isPlayerSide) {
        avatarEl.innerHTML = AVATAR_SVGS[this.activeBot.avatar];
        nameEl.textContent = this.activeBot.name;
        eloEl.textContent = this.activeBot.isStockfish
          ? (this.directSfElo ? `(${this.directSfElo} ELO)` : '(~3600 ELO)')
          : `(${this.activeBot.elo} ELO)`;
        tierEl.textContent = this.activeBot.title;
        tierEl.style.background = `${this.activeBot.badgeColor}33`;
        tierEl.classList.remove('hidden');
      } else {
        avatarEl.innerHTML = AVATAR_SVGS.player;
        nameEl.textContent = 'You';
        eloEl.textContent = isWhiteSide ? '(White)' : '(Black)';
        tierEl.classList.add('hidden');
      }

      const caps = isWhiteSide ? capturedByWhite : capturedByBlack;
      const adv = isWhiteSide ? whiteAdvantage : -whiteAdvantage;
      let html = caps.map((p) => `<span class="captured-piece-icon">${PIECE_SVGS[p]}</span>`).join('');
      if (adv > 0) html += `<span class="mat-diff">+${adv}</span>`;
      capEl.innerHTML = html;
    };

    renderStrip(true, topIsWhite);
    renderStrip(false, bottomIsWhite);
  }

  _renderBoard() {
    const displayBoard = this._getDisplayBoard();
    const lastEntry = this.viewPly > 0 ? this.moves[this.viewPly - 1] : null;
    const inCheck = displayBoard.inCheck();
    const checkedKingSq = inCheck ? displayBoard.kingSq[displayBoard.turn ? 1 : 0] : -1;

    const legalTargets = new Map();
    for (const m of this.legalForSelected) {
      const to = moveTo(m);
      if (!legalTargets.has(to)) legalTargets.set(to, m);
    }
    const premoveTargetsSet = new Set(this.premoveTargetsForSelected);
    const showPremoves = this.viewPly === this.moves.length && this.premoveQueue.length > 0;
    const renderPieces = showPremoves ? this._getPremoveVirtualPieces() : displayBoard.board;
    const queuedPremoveSquares = new Set();
    const premoveDestSquares = new Set();
    if (showPremoves) {
      for (const pm of this.premoveQueue) {
        queuedPremoveSquares.add(pm.from);
        queuedPremoveSquares.add(pm.to);
        premoveDestSquares.add(pm.to);
      }
    }

    const frag = document.createDocumentFragment();

    for (let vr = 0; vr < 8; vr++) {
      for (let vf = 0; vf < 8; vf++) {
        const r = this.flipped ? 7 - vr : vr;
        const f = this.flipped ? 7 - vf : vf;
        const sq = (r << 4) | f;
        const isLight = ((r + f) & 1) === 0;

        const sqEl = document.createElement('div');
        sqEl.className = `square ${isLight ? 'light' : 'dark'}`;
        sqEl.dataset.sq = String(sq);

        if (lastEntry && (lastEntry.from === sq || lastEntry.to === sq)) {
          sqEl.classList.add('last-move');
          if (lastEntry.rating && MOVE_RATINGS[lastEntry.rating] && ['brilliant', 'great', 'blunder', 'mistake'].includes(lastEntry.rating)) {
            sqEl.style.setProperty('--sq-last', MOVE_RATINGS[lastEntry.rating].tint);
          }
        }
        if (this.hintArrow && (this.hintArrow.from === sq || this.hintArrow.to === sq)) {
          sqEl.classList.add('hint-square');
        }
        if (queuedPremoveSquares.has(sq)) {
          sqEl.classList.add('premove-square');
        }
        if (this.selectedSq === sq) sqEl.classList.add('selected');
        if (this.markedSquares.has(sq)) sqEl.classList.add('right-marked');
        if (sq === checkedKingSq) sqEl.classList.add('in-check');

        if (vf === 0) {
          const rankSpan = document.createElement('span');
          rankSpan.className = 'coord coord-rank';
          rankSpan.textContent = String(8 - r);
          sqEl.appendChild(rankSpan);
        }
        if (vr === 7) {
          const fileSpan = document.createElement('span');
          fileSpan.className = 'coord coord-file';
          fileSpan.textContent = String.fromCharCode(97 + f);
          sqEl.appendChild(fileSpan);
        }

        const piece = renderPieces[sq];
        if (piece !== EMPTY) {
          const pieceEl = document.createElement('div');
          pieceEl.className = 'piece';
          if (showPremoves && premoveDestSquares.has(sq)) {
            pieceEl.classList.add('premove-piece');
          }
          if (this.dragState && this.dragState.fromSq === sq && this.dragState.dragging) {
            pieceEl.classList.add('dragging-source');
          }
          pieceEl.innerHTML = PIECE_SVGS[piece];
          sqEl.appendChild(pieceEl);
        }

        // Chess.com Move Rating Badge on top-right corner of moved piece's destination square
        if (lastEntry && lastEntry.to === sq && lastEntry.rating && MOVE_RATINGS[lastEntry.rating]) {
          const badge = document.createElement('div');
          badge.className = 'move-rating-badge';
          badge.title = MOVE_RATINGS[lastEntry.rating].label;
          badge.innerHTML = `<img src="${MOVE_RATINGS[lastEntry.rating].icon}" alt="${MOVE_RATINGS[lastEntry.rating].label}" draggable="false" />`;
          sqEl.appendChild(badge);
        }

        if (legalTargets.has(sq)) {
          const indicator = document.createElement('div');
          const m = legalTargets.get(sq);
          indicator.className = moveCaptured(m) !== EMPTY ? 'legal-ring' : 'legal-dot';
          sqEl.appendChild(indicator);
        } else if (premoveTargetsSet.has(sq)) {
          const indicator = document.createElement('div');
          indicator.className = renderPieces[sq] !== EMPTY ? 'premove-ring' : 'premove-dot';
          sqEl.appendChild(indicator);
        }

        frag.appendChild(sqEl);
      }
    }

    this.el.boardGrid.innerHTML = '';
    this.el.boardGrid.appendChild(frag);
    this._renderArrows();
    this._renderPlayerBanners();
  }

  _sqToSvgCenter(sq) {
    const r = sq >> 4;
    const f = sq & 7;
    const vr = this.flipped ? 7 - r : r;
    const vf = this.flipped ? 7 - f : f;
    return { x: vf * 100 + 50, y: vr * 100 + 50 };
  }

  _renderArrows() {
    const arrows = [...this.userArrows];
    if (this.hintArrow) {
      arrows.push({ from: this.hintArrow.from, to: this.hintArrow.to, color: 'rgba(129, 182, 76, 0.92)' });
    }
    if (this.reviewBestArrow) {
      arrows.push({ from: this.reviewBestArrow.from, to: this.reviewBestArrow.to, color: 'rgba(129, 182, 76, 0.88)' });
    }
    if (arrows.length === 0) {
      this.el.arrowLayer.innerHTML = '';
      return;
    }
    let svg = '';
    for (const arr of arrows) {
      const p1 = this._sqToSvgCenter(arr.from);
      const p2 = this._sqToSvgCenter(arr.to);
      const color = arr.color || 'rgba(255, 170, 0, 0.82)';
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      if (Math.hypot(dx, dy) < 10) continue;

      const angle = Math.atan2(dy, dx);
      const endX = p2.x - Math.cos(angle) * 26;
      const endY = p2.y - Math.sin(angle) * 26;
      const startX = p1.x + Math.cos(angle) * 20;
      const startY = p1.y + Math.sin(angle) * 20;
      const tipX = p2.x - Math.cos(angle) * 8;
      const tipY = p2.y - Math.sin(angle) * 8;
      const leftX = endX + Math.cos(angle + Math.PI / 2) * 22;
      const leftY = endY + Math.sin(angle + Math.PI / 2) * 22;
      const rightX = endX + Math.cos(angle - Math.PI / 2) * 22;
      const rightY = endY + Math.sin(angle - Math.PI / 2) * 22;

      svg += `
        <line x1="${startX}" y1="${startY}" x2="${endX}" y2="${endY}" stroke="${color}" stroke-width="14" stroke-linecap="round"/>
        <polygon points="${tipX},${tipY} ${leftX},${leftY} ${rightX},${rightY}" fill="${color}"/>
      `;
    }
    this.el.arrowLayer.innerHTML = svg;
  }

  _squareFromPoint(clientX, clientY) {
    const rect = this.el.boardGrid.getBoundingClientRect();
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
      return -1;
    }
    const vf = Math.min(7, Math.max(0, Math.floor(((clientX - rect.left) / rect.width) * 8)));
    const vr = Math.min(7, Math.max(0, Math.floor(((clientY - rect.top) / rect.height) * 8)));
    const r = this.flipped ? 7 - vr : vr;
    const f = this.flipped ? 7 - vf : vf;
    return (r << 4) | f;
  }

  _canPlayerInteract() {
    return (
      (this.matchMode === 'human' || this.matchMode === 'multiplayer') &&
      this.gameActive &&
      !this.botThinking &&
      !this.pendingPromotion &&
      this.viewPly === this.moves.length &&
      this.board.turn === this.playerColor
    );
  }

  _canPlayerPremove() {
    return (
      (this.matchMode === 'human' || this.matchMode === 'multiplayer') &&
      this.gameActive &&
      !this.pendingPromotion &&
      this.viewPly === this.moves.length &&
      this.board.turn !== this.playerColor
    );
  }

  // Virtual piece positions after applying queued premoves (for chaining multiple premoves & visual preview!)
  _getPremoveVirtualPieces() {
    const arr = new Uint8Array(this.board.board);
    for (const pm of this.premoveQueue) {
      const p = arr[pm.from];
      if (p !== EMPTY && (p & 8) === this.playerColor) {
        arr[pm.from] = EMPTY;
        arr[pm.to] = pm.promo ? (this.playerColor | pm.promo) : p;
        // Also move the castling rook visually if king premoves castling
        if ((p & 7) === KING) {
          if (this.playerColor === WHITE && pm.from === 0x74) {
            if (pm.to === 0x76 && arr[0x77] === (WHITE | ROOK)) { arr[0x77] = EMPTY; arr[0x75] = WHITE | ROOK; }
            else if (pm.to === 0x72 && arr[0x70] === (WHITE | ROOK)) { arr[0x70] = EMPTY; arr[0x73] = WHITE | ROOK; }
          } else if (this.playerColor === BLACK && pm.from === 0x04) {
            if (pm.to === 0x06 && arr[0x07] === (BLACK | ROOK)) { arr[0x07] = EMPTY; arr[0x05] = BLACK | ROOK; }
            else if (pm.to === 0x02 && arr[0x00] === (BLACK | ROOK)) { arr[0x00] = EMPTY; arr[0x03] = BLACK | ROOK; }
          }
        }
      }
    }
    return arr;
  }

  // Normalize king-onto-rook castling premoves (e.g. e1->h1 becomes e1->g1)
  _normalizePremoveDest(from, to, piece) {
    if ((piece & 7) === KING) {
      if (this.playerColor === WHITE && from === 0x74) {
        if (to === 0x77 && (this.board.castling & CASTLE_WK)) return 0x76;
        if (to === 0x70 && (this.board.castling & CASTLE_WQ)) return 0x72;
      } else if (this.playerColor === BLACK && from === 0x04) {
        if (to === 0x07 && (this.board.castling & CASTLE_BK)) return 0x06;
        if (to === 0x00 && (this.board.castling & CASTLE_BQ)) return 0x02;
      }
    }
    return to;
  }

  // Generate all Chess.com-valid premove destination squares for piece at `sq`
  _generatePremoveTargets(sq) {
    const vBoard = this._getPremoveVirtualPieces();
    const piece = vBoard[sq];
    if (piece === EMPTY || (piece & 8) !== this.playerColor) return [];

    const type = piece & 7;
    const r = sq >> 4;
    const targets = [];

    if (type === PAWN) {
      const dir = this.playerColor === WHITE ? -16 : 16;
      const startRank = this.playerColor === WHITE ? 6 : 1;
      const s1 = sq + dir;
      if (!(s1 & 0x88)) targets.push(s1);
      if (r === startRank) {
        const s2 = s1 + dir;
        if (!(s2 & 0x88)) targets.push(s2);
      }
      // Diagonal captures always allowed as premoves (opponent may move there!)
      const c1 = sq + dir - 1;
      if (!(c1 & 0x88)) targets.push(c1);
      const c2 = sq + dir + 1;
      if (!(c2 & 0x88)) targets.push(c2);
    } else if (type === KNIGHT) {
      for (const d of [-33, -31, -18, -14, 14, 18, 31, 33]) {
        const t = sq + d;
        if (!(t & 0x88)) targets.push(t);
      }
    } else if (type === KING) {
      for (const d of [-17, -16, -15, -1, 1, 15, 16, 17]) {
        const t = sq + d;
        if (!(t & 0x88)) targets.push(t);
      }
      // Castling premoves (both 2-square king move and king-onto-rook!)
      if (this.playerColor === WHITE && sq === 0x74) {
        if (this.board.castling & CASTLE_WK) { targets.push(0x76, 0x77); }
        if (this.board.castling & CASTLE_WQ) { targets.push(0x72, 0x70); }
      } else if (this.playerColor === BLACK && sq === 0x04) {
        if (this.board.castling & CASTLE_BK) { targets.push(0x06, 0x07); }
        if (this.board.castling & CASTLE_BQ) { targets.push(0x02, 0x00); }
      }
    } else {
      const deltas = type === BISHOP
        ? [-17, -15, 15, 17]
        : type === ROOK
          ? [-16, -1, 1, 16]
          : [-17, -16, -15, -1, 1, 15, 16, 17];
      for (const d of deltas) {
        let t = sq + d;
        while (!(t & 0x88)) {
          targets.push(t);
          t += d;
        }
      }
    }

    return targets;
  }

  _queuePremove(from, rawTo) {
    const vBoard = this._getPremoveVirtualPieces();
    const piece = vBoard[from];
    if (piece === EMPTY || (piece & 8) !== this.playerColor) return;
    const to = this._normalizePremoveDest(from, rawTo, piece);
    if (to === from) return;
    const type = piece & 7;
    const toRank = to >> 4;
    const isPromo = type === PAWN && (toRank === 0 || toRank === 7);
    this.premoveQueue.push({ from, to, promo: isPromo ? QUEEN : 0 });
    this.selectedSq = -1;
    this.legalForSelected = [];
    this.premoveTargetsForSelected = [];
    sound.playPremove();
    this._renderBoard();
  }

  _clearPremoves(playCancelSound = false) {
    if (this.premoveExecTimer) {
      clearTimeout(this.premoveExecTimer);
      this.premoveExecTimer = null;
    }
    const had = this.premoveQueue.length > 0;
    this.premoveQueue = [];
    this.premoveTargetsForSelected = [];
    if (this._canPlayerPremove()) {
      this.selectedSq = -1;
    }
    if (had) {
      if (playCancelSound) sound.playPremoveCancel();
      this._renderBoard();
    }
  }

  _tryExecuteQueuedPremove() {
    if (this.premoveExecTimer) {
      clearTimeout(this.premoveExecTimer);
      this.premoveExecTimer = null;
    }
    if (
      this.premoveQueue.length === 0 ||
      !this.gameActive ||
      (this.matchMode !== 'human' && this.matchMode !== 'multiplayer') ||
      this.board.turn !== this.playerColor
    ) {
      return;
    }

    const session = this.battleSessionId;
    // Brief 15ms tick so opponent's move paints cleanly first, then snap premove instantly (Chess.com feel!)
    this.premoveExecTimer = setTimeout(() => {
      this.premoveExecTimer = null;
      if (
        session !== this.battleSessionId ||
        this.premoveQueue.length === 0 ||
        !this.gameActive ||
        (this.matchMode !== 'human' && this.matchMode !== 'multiplayer') ||
        this.board.turn !== this.playerColor ||
        this.viewPly !== this.moves.length
      ) {
        return;
      }

      const pm = this.premoveQueue.shift();
      const legal = this.board.generateLegalMoves();
      let match = legal.find((m) => moveFrom(m) === pm.from && moveTo(m) === pm.to && (!pm.promo || movePromo(m) === pm.promo));
      if (!match) {
        match = legal.find((m) => moveFrom(m) === pm.from && moveTo(m) === pm.to);
      }

      if (match) {
        this._executeMove(match, true, true);
      } else {
        // Premove became illegal (king in check, piece captured, blocked) -> clear remaining queue
        this.premoveQueue = [];
        this.premoveTargetsForSelected = [];
        sound.playPremoveCancel();
        this._renderBoard();
      }
    }, 15);
  }

  _onBoardPointerDown(e) {
    const sqEl = e.target.closest('.square');
    if (!sqEl) return;
    const sq = Number(sqEl.dataset.sq);

    if (e.button === 2) {
      // Chess.com behavior: right-clicking cancels queued premoves immediately!
      if (this.premoveQueue.length > 0 || this.premoveExecTimer) {
        this._clearPremoves(true);
        return;
      }
      this.rightDragFrom = sq;
      return;
    }
    if (e.button !== 0) return;

    if (this.markedSquares.size > 0 || this.userArrows.length > 0) {
      this.markedSquares.clear();
      this.userArrows = [];
      this._renderBoard();
    }

    if (this.viewPly !== this.moves.length) {
      this._jumpToPly(this.moves.length);
      return;
    }

    // PREMOVE MODE (opponent's turn in You vs Bot or Online Multiplayer)
    if (this._canPlayerPremove()) {
      if (this.selectedSq !== -1 && sq === this.selectedSq) {
        this.selectedSq = -1;
        this.premoveTargetsForSelected = [];
        this._renderBoard();
        return;
      }
      if (this.selectedSq !== -1 && this.premoveTargetsForSelected.includes(sq)) {
        this._queuePremove(this.selectedSq, sq);
        return;
      }
      const vBoard = this._getPremoveVirtualPieces();
      const piece = vBoard[sq];
      if (piece !== EMPTY && (piece & 8) === this.playerColor) {
        this.selectedSq = sq;
        this.legalForSelected = [];
        this.premoveTargetsForSelected = this._generatePremoveTargets(sq);
        this.dragState = { fromSq: sq, piece, startX: e.clientX, startY: e.clientY, dragging: false, isPremove: true };
        this._renderBoard();
      } else {
        this.selectedSq = -1;
        this.premoveTargetsForSelected = [];
        // Clicking an empty non-target square cancels queued premoves cleanly
        if (this.premoveQueue.length > 0) this._clearPremoves(true);
        else this._renderBoard();
      }
      return;
    }

    if (!this._canPlayerInteract()) return;

    if (this.selectedSq !== -1) {
      if (sq === this.selectedSq) {
        this.selectedSq = -1;
        this.legalForSelected = [];
        this._renderBoard();
        return;
      }
      const matching = this.legalForSelected.filter((m) => moveTo(m) === sq);
      if (matching.length > 0) {
        this._attemptPlayerMove(matching);
        return;
      }
    }

    const piece = this.board.board[sq];
    if (piece !== EMPTY && (piece & 8) === this.playerColor) {
      const allLegal = this.board.generateLegalMoves();
      this.selectedSq = sq;
      this.legalForSelected = allLegal.filter((m) => moveFrom(m) === sq);
      this.premoveTargetsForSelected = [];
      this.dragState = { fromSq: sq, piece, startX: e.clientX, startY: e.clientY, dragging: false, isPremove: false };
      this._renderBoard();
    } else {
      this.selectedSq = -1;
      this.legalForSelected = [];
      this.premoveTargetsForSelected = [];
      this._renderBoard();
    }
  }

  _onPointerMove(e) {
    if (!this.dragState) return;
    if (!this.dragState.dragging && Math.hypot(e.clientX - this.dragState.startX, e.clientY - this.dragState.startY) > 5) {
      this.dragState.dragging = true;
      this.el.dragGhost.innerHTML = PIECE_SVGS[this.dragState.piece];
      this.el.dragGhost.classList.remove('hidden');
      const srcPiece = this.el.boardGrid.querySelector(`.square[data-sq="${this.dragState.fromSq}"] .piece`);
      if (srcPiece) srcPiece.classList.add('dragging-source');
    }
    if (this.dragState.dragging) {
      this.el.dragGhost.style.left = `${e.clientX}px`;
      this.el.dragGhost.style.top = `${e.clientY}px`;
    }
  }

  _onPointerUp(e) {
    if (e.button === 2 && this.rightDragFrom !== -1) {
      const toSq = this._squareFromPoint(e.clientX, e.clientY);
      if (toSq !== -1) {
        if (toSq === this.rightDragFrom) {
          if (this.markedSquares.has(toSq)) this.markedSquares.delete(toSq);
          else this.markedSquares.add(toSq);
        } else {
          const idx = this.userArrows.findIndex((a) => a.from === this.rightDragFrom && a.to === toSq);
          if (idx >= 0) this.userArrows.splice(idx, 1);
          else this.userArrows.push({ from: this.rightDragFrom, to: toSq });
        }
        this._renderBoard();
      }
      this.rightDragFrom = -1;
      return;
    }

    if (!this.dragState) return;
    const { fromSq, dragging, isPremove, piece } = this.dragState;
    this.dragState = null;
    this.el.dragGhost.classList.add('hidden');

    if (dragging) {
      const dropSq = this._squareFromPoint(e.clientX, e.clientY);
      if (dropSq !== -1 && dropSq !== fromSq) {
        if (this._canPlayerPremove()) {
          // Recompute valid premove targets freshly in case board re-rendered mid-drag
          const validTargets = this._generatePremoveTargets(fromSq);
          if (validTargets.includes(dropSq)) {
            this._queuePremove(fromSq, dropSq);
            return;
          }
        } else if (this._canPlayerInteract()) {
          // Also handles opponent moving while player was mid-drag on a premove!
          const normDest = this._normalizePremoveDest(fromSq, dropSq, piece);
          const legal = this.board.generateLegalMoves().filter((m) => moveFrom(m) === fromSq && moveTo(m) === normDest);
          if (legal.length > 0) {
            this._attemptPlayerMove(legal, true);
            return;
          }
        }
      }
      if (isPremove) {
        this.selectedSq = -1;
        this.premoveTargetsForSelected = [];
      }
      this._renderBoard();
    }
  }

  _attemptPlayerMove(matchingMoves, wasDragged = false) {
    if (matchingMoves.length > 1 && movePromo(matchingMoves[0]) !== 0) {
      this._showPromotionPicker(matchingMoves);
      return;
    }
    this._executeMove(matchingMoves[0], true, !wasDragged);
  }

  _showPromotionPicker(promoMoves) {
    this.pendingPromotion = promoMoves;
    const targetSq = moveTo(promoMoves[0]);
    const file = targetSq & 7;
    const rank = targetSq >> 4;
    const vf = this.flipped ? 7 - file : file;
    const vr = this.flipped ? 7 - rank : rank;

    this.el.promoDialog.innerHTML = '';
    for (const pType of [QUEEN, KNIGHT, ROOK, BISHOP]) {
      const m = promoMoves.find((mv) => movePromo(mv) === pType);
      if (!m) continue;
      const btn = document.createElement('button');
      btn.className = 'promo-choice';
      btn.innerHTML = PIECE_SVGS[this.playerColor | pType];
      btn.addEventListener('click', () => {
        this.pendingPromotion = null;
        this.el.promoOverlay.classList.add('hidden');
        this._executeMove(m, true);
      });
      this.el.promoDialog.appendChild(btn);
    }

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'promo-cancel';
    cancelBtn.textContent = '✕';
    cancelBtn.addEventListener('click', () => {
      this.pendingPromotion = null;
      this.el.promoOverlay.classList.add('hidden');
      this.selectedSq = -1;
      this.legalForSelected = [];
      this._renderBoard();
    });
    this.el.promoDialog.appendChild(cancelBtn);

    this.el.promoDialog.style.left = `${vf * 12.5}%`;
    this.el.promoDialog.style.top = vr === 0 ? '0%' : 'auto';
    this.el.promoDialog.style.bottom = vr === 0 ? 'auto' : '0%';
    this.el.promoOverlay.classList.remove('hidden');
  }

  _animateMoveSlide(fromSq, toSq, flags, moverColor, isCapture) {
    const animatePair = (srcSq, dstSq) => {
      const srcEl = this.el.boardGrid.querySelector(`.square[data-sq="${srcSq}"]`);
      const dstEl = this.el.boardGrid.querySelector(`.square[data-sq="${dstSq}"]`);
      if (!srcEl || !dstEl) return;
      const pieceEl = dstEl.querySelector('.piece');
      if (!pieceEl) return;

      const sRect = srcEl.getBoundingClientRect();
      const dRect = dstEl.getBoundingClientRect();
      const dx = sRect.left - dRect.left;
      const dy = sRect.top - dRect.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;

      pieceEl.style.transition = 'none';
      pieceEl.style.transform = `translate(${dx}px, ${dy}px)`;
      pieceEl.classList.add('sliding');
      // Force layout reflow so browser registers starting position
      void pieceEl.offsetWidth;
      pieceEl.style.transition = '';
      pieceEl.style.transform = 'translate(0, 0)';
      setTimeout(() => pieceEl.classList.remove('sliding'), 220);
    };

    animatePair(fromSq, toSq);

    // Animate castling rook simultaneously
    if (flags & FLAG_CASTLE_K) {
      const rFrom = moverColor === WHITE ? 0x77 : 0x07;
      const rTo = moverColor === WHITE ? 0x75 : 0x05;
      animatePair(rFrom, rTo);
    } else if (flags & FLAG_CASTLE_Q) {
      const rFrom = moverColor === WHITE ? 0x70 : 0x00;
      const rTo = moverColor === WHITE ? 0x73 : 0x03;
      animatePair(rFrom, rTo);
    }

    // Subtle capture impact ring burst
    if (isCapture) {
      const dstEl = this.el.boardGrid.querySelector(`.square[data-sq="${toSq}"]`);
      if (dstEl) {
        const burst = document.createElement('div');
        burst.className = 'capture-burst';
        dstEl.appendChild(burst);
        setTimeout(() => burst.remove(), 380);
      }
    }
  }

  _isPieceSacrifice(boardBefore, move, boardAfter) {
    const moverColor = boardBefore.turn;
    const oppColor = moverColor ^ 8;
    const movedPiece = boardBefore.board[moveFrom(move)];
    const movedType = movedPiece & 7;
    if (movedType === PAWN || movedType === 6) return false; // non-pawn, non-king sacrifice
    const toSq = moveTo(move);
    const cap = moveCaptured(move);
    const capVal = cap ? MATERIAL_VALUES[cap & 7] : 0;
    const myVal = MATERIAL_VALUES[movedType];
    // Piece lands on a square attacked by opponent and gives up material (undefended or worth strictly more than what it captured)
    const attackedByOpp = boardAfter.isSquareAttacked(toSq, oppColor);
    if (!attackedByOpp) return false;
    const defendedByUs = boardAfter.isSquareAttacked(toSq, moverColor);
    if (!defendedByUs && myVal > capVal) return true;
    if (myVal - capVal >= 2) return true;
    return false;
  }

  async _classifyPlayedMove(moveIdx, session, fenBefore, fenAfter, playedUci, isBook, isSacrifice) {
    try {
      let data;
      if (this.hasLocalBackend) {
        const res = await fetch('./api/stockfish/classify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fenBefore,
            fenAfter,
            playedUci,
            isBook,
            isSacrifice,
            ply: moveIdx + 1,
          }),
        });
        if (!res.ok) return;
        data = await res.json();
      } else {
        // 100% client-side move rating in Analysis Web Worker (GitHub Pages mode!)
        data = await this._runAnalysisWorker({
          type: 'classify',
          fenBefore,
          fenAfter,
          playedUci,
          isBook,
          isSacrifice,
          ply: moveIdx + 1,
        });
      }
      if (session !== this.battleSessionId || !this.moves[moveIdx] || !data?.rating) return;

      const entry = this.moves[moveIdx];
      entry.rating = data.rating;
      if (data.bestUci && data.bestUci !== playedUci) {
        const tmpBoard = new ChessBoard(fenBefore);
        const bm = tmpBoard.uciToMove(data.bestUci);
        entry.bestSan = bm ? tmpBoard.moveToSan(bm) : data.bestUci;
      }

      this._renderMoveList();
      if (this.viewPly === moveIdx + 1) {
        this._renderBoard();
        this._updateRatingBanner(entry);
      }
    } catch {
      // Ignore network/abort errors
    }
  }

  _updateRatingBanner(entry) {
    if (!entry || !entry.rating || !MOVE_RATINGS[entry.rating]) {
      this.el.ratingBanner.classList.add('hidden');
      return;
    }
    const meta = MOVE_RATINGS[entry.rating];
    this.el.ratingBanner.style.borderLeftColor = meta.color;
    this.el.ratingBannerIcon.src = meta.icon;
    this.el.ratingBannerTitle.textContent = `${entry.san} is ${meta.label}${entry.rating === 'brilliant' ? '!!' : entry.rating === 'great' ? '!' : ''}`;
    this.el.ratingBannerTitle.style.color = meta.color;
    if (entry.bestSan && ['inaccuracy', 'mistake', 'blunder'].includes(entry.rating)) {
      this.el.ratingBannerSub.textContent = `Best move was ${entry.bestSan}`;
    } else if (entry.rating === 'brilliant') {
      this.el.ratingBannerSub.textContent = 'Brilliant sacrifice!';
    } else if (entry.rating === 'great') {
      this.el.ratingBannerSub.textContent = 'Found the only winning/saving move!';
    } else if (entry.rating === 'book') {
      this.el.ratingBannerSub.textContent = 'Standard opening theory';
    } else {
      this.el.ratingBannerSub.textContent = '';
    }
    this.el.ratingBanner.classList.remove('hidden');
  }

  _executeMove(move, isPlayerMove, shouldAnimate = true) {
    const moverColor = this.board.turn;
    const fenBefore = this.board.toFen();
    const boardBefore = this.board.clone();
    const isBook = isBookMove(this.board, moveToUci(move), 12);

    const san = this.board.moveToSan(move);
    const uci = moveToUci(move);
    const from = moveFrom(move);
    const to = moveTo(move);
    const isCapture = moveCaptured(move) !== EMPTY;
    const isPromo = movePromo(move) !== 0;
    const flags = moveFlags(move);
    const isCastle = (flags & (FLAG_CASTLE_K | FLAG_CASTLE_Q)) !== 0;

    if (!this.board.makeMove(move, true)) return;

    // Add clock increment to the side that just moved
    if (this.timeBaseSec > 0 && this.timeIncSec > 0) {
      if (moverColor === WHITE) this.whiteTimeMs += this.timeIncSec * 1000;
      else this.blackTimeMs += this.timeIncSec * 1000;
    }

    const isCheck = this.board.inCheck();
    const fenAfter = this.board.toFen();
    const isSacrifice = this._isPieceSacrifice(boardBefore, move, this.board);

    const moveIdx = this.moves.length;
    const entry = {
      move, san, uci, fenBefore, fenAfter, from, to,
      isBook, isSacrifice,
      rating: isBook ? 'book' : null,
      bestUci: null, bestSan: null,
      color: moverColor,
    };
    this.moves.push(entry);
    this.viewPly = this.moves.length;
    this.selectedSq = -1;
    this.legalForSelected = [];
    this.premoveTargetsForSelected = [];
    this._clearHint();

    if (isCheck) sound.playCheck();
    else if (isPromo) sound.playPromote();
    else if (isCastle) sound.playCastle();
    else if (isCapture) sound.playCapture();
    else sound.playMove();

    if (isPlayerMove && this.el.viewGame.classList.contains('hidden')) {
      this._switchTab('game');
    }

    this._renderMoveList();
    this._renderBoard();
    this._updateClocksUI();
    this._updateRatingBanner(entry);
    if (shouldAnimate) {
      this._animateMoveSlide(from, to, flags, moverColor, isCapture);
    }

    // Fire Stockfish 19 move classification asynchronously (skip live classify during UltraBullet/Bullet or active Multiplayer for fair play!)
    const isSpeedChess = this.timeBaseSec > 0 && this.timeBaseSec <= 120;
    if (!isBook && !isSpeedChess && this.matchMode !== 'multiplayer') {
      this._classifyPlayedMove(moveIdx, this.battleSessionId, fenBefore, fenAfter, uci, false, isSacrifice);
    }

    // In multiplayer, sync our move + clocks to opponent immediately
    if (this.matchMode === 'multiplayer' && isPlayerMove) {
      this._hideMpOfferBanner();
      this.mp.send({
        t: 'move',
        uci,
        ply: this.moves.length,
        whiteTimeMs: this.whiteTimeMs,
        blackTimeMs: this.blackTimeMs,
      });
    }

    const status = this.board.getGameStatus();
    if (status.over) {
      this._finishGame(status);
      return;
    }

    if (this.matchMode === 'human' && isPlayerMove) {
      this._triggerBotMove();
    } else if ((this.matchMode === 'human' || this.matchMode === 'multiplayer') && !isPlayerMove && this.premoveQueue.length > 0) {
      this._tryExecuteQueuedPremove();
    }
  }

  // ===== LIVE CHESS CLOCKS (UltraBullet, Bullet, Blitz, Rapid) =====
  _startClock() {
    this._stopClock();
    if (this.timeBaseSec <= 0) return;
    this.lastClockTick = Date.now();
    this.clockInterval = setInterval(() => {
      if (!this.gameActive || this.battlePaused || this.timeBaseSec <= 0) {
        this.lastClockTick = Date.now();
        return;
      }
      const now = Date.now();
      const dt = now - this.lastClockTick;
      this.lastClockTick = now;

      if (this.board.turn === WHITE) {
        this.whiteTimeMs = Math.max(0, this.whiteTimeMs - dt);
        if (this.whiteTimeMs === 0) {
          this._updateClocksUI();
          if (this.matchMode === 'multiplayer') {
            this.mp.send({ t: 'timeout', winner: 'black' });
          }
          this._finishGame({ over: true, result: '0-1', winner: 'black', reason: 'Timeout' });
          return;
        }
      } else {
        this.blackTimeMs = Math.max(0, this.blackTimeMs - dt);
        if (this.blackTimeMs === 0) {
          this._updateClocksUI();
          if (this.matchMode === 'multiplayer') {
            this.mp.send({ t: 'timeout', winner: 'white' });
          }
          this._finishGame({ over: true, result: '1-0', winner: 'white', reason: 'Timeout' });
          return;
        }
      }
      this._updateClocksUI();
    }, 50);
  }

  _stopClock() {
    if (this.clockInterval) {
      clearInterval(this.clockInterval);
      this.clockInterval = null;
    }
  }

  _formatClock(ms) {
    const clamped = Math.max(0, ms);
    const totalSec = Math.floor(clamped / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    const showTenths = clamped < 20000 || this.timeBaseSec <= 30;
    if (showTenths) {
      const tenths = Math.floor((clamped % 1000) / 100);
      return `${min}:${String(sec).padStart(2, '0')}.${tenths}`;
    }
    const ceilSec = Math.ceil(clamped / 1000);
    return `${Math.floor(ceilSec / 60)}:${String(ceilSec % 60).padStart(2, '0')}`;
  }

  _updateClocksUI() {
    const timed = this.timeBaseSec > 0;
    this.el.topClock.classList.toggle('hidden', !timed);
    this.el.bottomClock.classList.toggle('hidden', !timed);
    if (!timed) return;

    const topIsWhite = this.flipped;
    const topMs = topIsWhite ? this.whiteTimeMs : this.blackTimeMs;
    const bottomMs = topIsWhite ? this.blackTimeMs : this.whiteTimeMs;

    this.el.topClock.textContent = this._formatClock(topMs);
    this.el.bottomClock.textContent = this._formatClock(bottomMs);

    const topTurn = this.gameActive && !this.battlePaused && ((topIsWhite && this.board.turn === WHITE) || (!topIsWhite && this.board.turn === BLACK));
    const bottomTurn = this.gameActive && !this.battlePaused && !topTurn;

    const lowThresh = this.timeBaseSec <= 60 ? 10000 : 20000;
    this.el.topClock.classList.toggle('active-clock', topTurn);
    this.el.bottomClock.classList.toggle('active-clock', bottomTurn);
    this.el.topClock.classList.toggle('low-time', topMs < lowThresh);
    this.el.bottomClock.classList.toggle('low-time', bottomMs < lowThresh);
  }

  _computeBotBudget(color, engineKind) {
    if (this.timeBaseSec <= 0) {
      if (engineKind === 'stockfish') return { moveMs: 420, paceMs: 180, noDelay: false };
      if (engineKind === 'apex') return { moveMs: 1400, paceMs: 180, noDelay: false };
      return { moveMs: null, paceMs: 180, noDelay: false };
    }

    const rem = color === WHITE ? this.whiteTimeMs : this.blackTimeMs;
    const inc = this.timeIncSec * 1000;
    let moveMs;
    let paceMs;

    if (rem < 3500) {
      moveMs = Math.max(25, Math.floor(rem / 16));
      paceMs = 15;
    } else if (this.timeBaseSec <= 30) {
      // UltraBullet (15s / 30s)
      moveMs = Math.max(30, Math.min(240, Math.floor(rem / 24 + inc * 0.55)));
      paceMs = 20;
    } else if (this.timeBaseSec <= 120) {
      // Bullet (1m / 1|1 / 2|1)
      moveMs = Math.max(55, Math.min(580, Math.floor(rem / 26 + inc * 0.65)));
      paceMs = 55;
    } else if (this.timeBaseSec <= 300) {
      // Blitz (3m / 3|2 / 5m / 5|3)
      moveMs = Math.max(100, Math.min(1300, Math.floor(rem / 28 + inc * 0.7)));
      paceMs = 110;
    } else {
      // Rapid (10m / 15|10 / 30m)
      moveMs = Math.max(220, Math.min(2400, Math.floor(rem / 30 + inc * 0.75)));
      paceMs = 170;
    }

    return { moveMs, paceMs, noDelay: this.timeBaseSec <= 120 };
  }

  async _triggerApexMove(session, isBattle = false, useWorker2 = false) {
    if (!this.gameActive || session !== this.battleSessionId) return;
    if (!this.hasLocalBackend) {
      // On GitHub Pages static hosting, run Engine Bot (ApexSearcher) right inside the Web Worker!
      this._triggerWorkerMove(6, useWorker2);
      return;
    }
    this.botThinking = true;
    const turnColor = this.board.turn;
    this._setThinkingIndicators(turnColor);
    const { moveMs, paceMs } = this._computeBotBudget(turnColor, 'apex');

    try {
      const customStart = this.startFen !== START_FEN;
      const uciMoves = customStart ? [] : this.moves.map((m) => m.uci);
      const res = await fetch('./api/apex/move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fen: customStart ? this.board.toFen() : null,
          uciMoves,
          maxTimeMs: moveMs,
          useBook: !customStart,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.uci) throw new Error(data.error || 'Engine Bot move failed');
      if (session !== this.battleSessionId || !this.gameActive) return;

      this.botThinking = false;
      this._setThinkingIndicators(null);
      const move = this.board.uciToMove(data.uci);
      if (move) {
        this._executeMove(move, false);
        if (isBattle && this.gameActive && !this.battlePaused) {
          setTimeout(() => this._stepBotBattle(session), paceMs);
        }
      }
    } catch (err) {
      this.botThinking = false;
      this._setThinkingIndicators(null);
      // Seamless fallback to in-browser Web Worker Engine Bot
      this._triggerWorkerMove(6, useWorker2);
    }
  }

  async _triggerEb2Move(session, isBattle = false, useWorker2 = false) {
    if (!this.gameActive || session !== this.battleSessionId) return;
    if (!this.hasLocalBackend) {
      // On GitHub Pages static hosting, run EngineBot2 right inside the Web Worker!
      this._triggerWorkerMove(7, useWorker2);
      return;
    }
    this.botThinking = true;
    const turnColor = this.board.turn;
    this._setThinkingIndicators(turnColor);
    const { moveMs, paceMs } = this._computeBotBudget(turnColor, 'apex');

    try {
      const customStart = this.startFen !== START_FEN;
      const uciMoves = customStart ? [] : this.moves.map((m) => m.uci);
      const res = await fetch('./api/eb2/move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fen: customStart ? this.board.toFen() : null,
          uciMoves,
          maxTimeMs: this.timeBaseSec <= 0 ? 1700 : moveMs,
          useBook: !customStart,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.uci) throw new Error(data.error || 'EngineBot2 move failed');
      if (session !== this.battleSessionId || !this.gameActive) return;

      this.botThinking = false;
      this._setThinkingIndicators(null);
      const move = this.board.uciToMove(data.uci);
      if (move) {
        this._executeMove(move, false);
        if (isBattle && this.gameActive && !this.battlePaused) {
          setTimeout(() => this._stepBotBattle(session), paceMs);
        }
      }
    } catch {
      this.botThinking = false;
      this._setThinkingIndicators(null);
      this._triggerWorkerMove(7, useWorker2);
    }
  }

  _triggerWorkerMove(levelId, useWorker2 = false) {
    if (!this.gameActive) return;
    this.botThinking = true;
    const turnColor = this.board.turn;
    this._setThinkingIndicators(turnColor);
    const kind = (levelId === 6 || levelId === 7) ? 'apex' : 'worker';
    const { moveMs, noDelay } = this._computeBotBudget(turnColor, kind);
    const reqId = ++this.requestCounter;
    this.activeThinkReqId = reqId;
    const targetWorker = useWorker2 ? this.worker2 : this.worker;
    targetWorker.postMessage({
      type: 'think',
      fen: this.board.toFen(),
      uciMoves: this.moves.map((m) => m.uci),
      levelId,
      requestId: reqId,
      maxTimeMs: moveMs,
      noDelay,
    });
  }

  async _triggerStockfishMove(session, elo = 0, isBattle = false) {
    if (!this.gameActive || session !== this.battleSessionId) return;
    this.botThinking = true;
    const turnColor = this.board.turn;
    this._setThinkingIndicators(turnColor);
    const { moveMs, paceMs } = this._computeBotBudget(turnColor, 'stockfish');
    const t0 = Date.now();

    try {
      const customStart = this.startFen !== START_FEN;
      const uciMoves = customStart ? [] : this.moves.map((m) => m.uci);
      const data = await this._requestStockfishMove({
        fen: customStart ? this.board.toFen() : null,
        moves: uciMoves,
        movetime: moveMs,
        elo: elo || null,
      });
      if (data.engineName) this.sfEngineName = data.engineName;

      if (this.timeBaseSec === 0 || this.timeBaseSec > 120) {
        const elapsed = Date.now() - t0;
        const wait = Math.max(0, 260 - elapsed);
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      }

      if (session !== this.battleSessionId || !this.gameActive) return;

      this.botThinking = false;
      this._setThinkingIndicators(null);
      const move = this.board.uciToMove(data.bestmove);
      if (move) {
        this._executeMove(move, false);
        if (isBattle && this.gameActive && !this.battlePaused) {
          setTimeout(() => this._stepBotBattle(session), paceMs);
        }
      }
    } catch (err) {
      this.botThinking = false;
      this._setThinkingIndicators(null);
      this.el.activeBotSub.textContent = `Stockfish error: ${err.message}`;
    }
  }

  _triggerBotMove() {
    if (!this.gameActive) return;
    if (this.activeBot.isStockfish) {
      this._triggerStockfishMove(this.battleSessionId, this.directSfElo, false);
      return;
    }
    if (this.activeBot.isEb2) {
      this._triggerEb2Move(this.battleSessionId, false, false);
      return;
    }
    if (this.activeBot.isApex) {
      this._triggerApexMove(this.battleSessionId, false, false);
      return;
    }
    this._triggerWorkerMove(this.activeBot.id, false);
  }

  // Live Bot vs Bot game loop (supports Any Bot vs Any Bot AND Stockfish 19 locally + on GitHub Pages!)
  async _stepBotBattle(session) {
    if (session !== this.battleSessionId || !this.gameActive || this.battlePaused) {
      this._setThinkingIndicators(null);
      return;
    }

    const turnColor = this.board.turn;
    const isBot1Turn = turnColor === this.playerColor;
    this._setThinkingIndicators(turnColor);

    if (isBot1Turn) {
      if (this.activeBot.isStockfish) {
        this._triggerStockfishMove(session, this.directSfElo, true);
      } else if (this.activeBot.isEb2) {
        this._triggerEb2Move(session, true, false);
      } else if (this.activeBot.isApex) {
        this._triggerApexMove(session, true, false);
      } else {
        this._triggerWorkerMove(this.activeBot.id, false);
      }
      return;
    }

    // Opponent turn (either another custom Bot or Stockfish 19)
    const opp = this.opponentSpec;
    if (opp.kind === 'bot') {
      if (opp.isEb2) {
        this._triggerEb2Move(session, true, true);
      } else if (opp.isApex) {
        this._triggerApexMove(session, true, true);
      } else {
        this._triggerWorkerMove(opp.level.id, true);
      }
      return;
    }

    this._triggerStockfishMove(session, opp.elo || 0, true);
  }

  _togglePauseBattle() {
    if (this.matchMode !== 'botvsbot' || !this.gameActive) return;
    this.battlePaused = !this.battlePaused;
    this.el.btnPauseBattle.textContent = this.battlePaused ? '▶ Resume' : '⏸ Pause';
    this.lastClockTick = Date.now();
    this._updateClocksUI();
    if (!this.battlePaused && !this.botThinking) {
      this._stepBotBattle(this.battleSessionId);
    }
  }

  _stopBattle() {
    this._stopClock();
    this.battleSessionId++;
    this.gameActive = false;
    this.botThinking = false;
    this.activeThinkReqId = null;
    this._setThinkingIndicators(null);
    this._updateClocksUI();
  }

  _clearHint() {
    this.hintArrow = null;
    this.activeHintReqId = null;
    if (this.el?.hintPill) {
      this.el.hintPill.textContent = '';
      this.el.hintPill.classList.add('hidden');
    }
  }

  _requestHint() {
    if (this.matchMode === 'multiplayer' || !this._canPlayerInteract()) return;
    if (this.el.viewGame.classList.contains('hidden')) {
      this._switchTab('game');
    }
    this.el.hintPill.textContent = 'Finding hint...';
    this.el.hintPill.classList.remove('hidden');
    const reqId = ++this.requestCounter;
    this.activeHintReqId = reqId;
    this.analysisWorker.postMessage({
      type: 'hint',
      fen: this.board.toFen(),
      requestId: reqId,
    });
  }

  _handleWorkerMessage(msg) {
    if (msg.type === 'bestmove' && msg.requestId === this.activeThinkReqId) {
      this.botThinking = false;
      this.activeThinkReqId = null;
      this._setThinkingIndicators(null);
      if (!this.gameActive) return;

      const move = this.board.uciToMove(msg.uci);
      if (move) {
        this._executeMove(move, false);
        if (this.matchMode === 'botvsbot' && this.gameActive && !this.battlePaused) {
          const session = this.battleSessionId;
          const { paceMs } = this._computeBotBudget(this.board.turn, 'worker');
          setTimeout(() => this._stepBotBattle(session), paceMs);
        }
      }
      return;
    }

    if (msg.type === 'hint_result' && msg.requestId === this.activeHintReqId) {
      this.activeHintReqId = null;
      if (!this._canPlayerInteract() || !msg.uci) {
        this._clearHint();
        return;
      }
      const move = this.board.uciToMove(msg.uci);
      if (!move) {
        this._clearHint();
        return;
      }
      const san = this.board.moveToSan(move);
      this.hintArrow = { from: moveFrom(move), to: moveTo(move), san };
      this.el.hintPill.textContent = `Hint: ${san}`;
      this.el.hintPill.classList.remove('hidden');
      this._renderBoard();
    }
  }

  _renderMoveList() {
    this.el.moveCountBadge.textContent = String(Math.ceil(this.moves.length / 2));
    if (this.moves.length === 0) {
      this.el.movesEmpty.classList.remove('hidden');
      this.el.movesTable.innerHTML = '';
      return;
    }
    this.el.movesEmpty.classList.add('hidden');

    const frag = document.createDocumentFragment();
    for (let i = 0; i < this.moves.length; i += 2) {
      const row = document.createElement('div');
      row.className = 'move-row';

      const num = document.createElement('div');
      num.className = 'move-num';
      num.textContent = `${(i >> 1) + 1}.`;
      row.appendChild(num);

      const renderMoveCell = (entry, plyIdx) => {
        const cell = document.createElement('div');
        cell.className = `move-cell${this.viewPly === plyIdx ? ' active-ply' : ''}`;
        if (entry) {
          const iconHtml = entry.rating && MOVE_RATINGS[entry.rating]
            ? `<img class="move-cell-rating" src="${MOVE_RATINGS[entry.rating].icon}" alt="${MOVE_RATINGS[entry.rating].label}" title="${MOVE_RATINGS[entry.rating].label}" />`
            : '';
          cell.innerHTML = `${iconHtml}<span>${entry.san}</span>`;
          cell.addEventListener('click', () => this._jumpToPly(plyIdx));
        }
        return cell;
      };

      row.appendChild(renderMoveCell(this.moves[i], i + 1));
      row.appendChild(renderMoveCell(this.moves[i + 1], i + 2));

      frag.appendChild(row);
    }

    this.el.movesTable.innerHTML = '';
    this.el.movesTable.appendChild(frag);
    this.el.movesContainer.scrollTop = this.el.movesContainer.scrollHeight;
  }

  _jumpToPly(ply) {
    this.viewPly = Math.max(0, Math.min(this.moves.length, ply));
    this.selectedSq = -1;
    this.legalForSelected = [];
    this.premoveTargetsForSelected = [];
    this.premoveQueue = [];
    this._clearHint();
    this._renderMoveList();
    this._renderBoard();
    this._updateRatingBanner(this.viewPly > 0 ? this.moves[this.viewPly - 1] : null);
    if (this.activeTab === 'review' && this.reviewData) {
      this._syncReviewViewForCurrentPly();
    }
  }

  _flipBoard() {
    this.flipped = !this.flipped;
    this._renderBoard();
    this._updateClocksUI();
    if (this.activeTab === 'review' && this.reviewData) {
      this._syncReviewViewForCurrentPly();
    }
  }

  // ===== CHESS.COM GAME REVIEW =====
  async _openGameReview(forceRefresh = false) {
    // Pause Bot vs Bot if running so review can use Stockfish 19 cleanly
    if (this.matchMode === 'botvsbot' && this.gameActive && !this.battlePaused) {
      this._togglePauseBattle();
    }

    this._switchTab('review');

    if (this.matchMode === 'multiplayer' && this.gameActive) {
      this._switchTab('review');
      this.el.reviewLoading.classList.add('hidden');
      this.el.reviewContent.classList.add('hidden');
      this.el.reviewEmpty.classList.remove('hidden');
      this.el.reviewEvalWrap.classList.add('hidden');
      this.el.reviewEmpty.querySelector('.review-empty-sub').textContent =
        'Game Review unlocks automatically once your live multiplayer game finishes (fair play!).';
      return;
    }

    if (this.moves.length === 0) {
      this.el.reviewLoading.classList.add('hidden');
      this.el.reviewContent.classList.add('hidden');
      this.el.reviewEmpty.classList.remove('hidden');
      this.el.reviewEvalWrap.classList.add('hidden');
      return;
    }

    // Reuse cached review if no new moves were played
    if (!forceRefresh && this.reviewData && this.reviewMoveCount === this.moves.length) {
      this.el.reviewEmpty.classList.add('hidden');
      this.el.reviewLoading.classList.add('hidden');
      this.el.reviewContent.classList.remove('hidden');
      this.el.reviewEvalWrap.classList.remove('hidden');
      this._syncReviewViewForCurrentPly();
      return;
    }

    if (this.reviewLoading) return;
    this.reviewLoading = true;
    this.el.reviewEmpty.classList.add('hidden');
    this.el.reviewContent.classList.add('hidden');
    this.el.reviewLoading.classList.remove('hidden');
    this.el.reviewLoadingSub.textContent = this.hasLocalBackend
      ? `Reviewing ${this.moves.length} half-moves with Stockfish 19...`
      : `Reviewing ${this.moves.length} half-moves with Engine Bot...`;

    const reviewMovesPayload = this.moves.map((m) => ({
      fenBefore: m.fenBefore,
      fenAfter: m.fenAfter,
      uci: m.uci,
      san: m.san,
      isBook: Boolean(m.isBook),
      isSacrifice: Boolean(m.isSacrifice),
      color: m.color,
    }));

    try {
      let data;
      if (this.hasLocalBackend) {
        const res = await fetch('./api/stockfish/review', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ moves: reviewMovesPayload }),
        });
        if (!res.ok) throw new Error('Stockfish review request failed');
        data = await res.json();
      } else {
        // 100% client-side full Game Review in Analysis Web Worker (GitHub Pages mode!)
        data = await this._runAnalysisWorker({
          type: 'review',
          moves: reviewMovesPayload,
        });
      }

      this.reviewData = data;
      this.reviewMoveCount = this.moves.length;

      // Merge full Stockfish 19 review ratings back into move list
      for (let i = 0; i < data.plies.length && i < this.moves.length; i++) {
        const p = data.plies[i];
        const m = this.moves[i];
        m.rating = p.rating;
        m.bestUci = p.bestUci;
        m.evalWhiteCp = p.evalWhiteCp;
        m.evalWhiteMate = p.evalWhiteMate;
        m.whiteWinPct = p.whiteWinPct;
        if (p.bestUci && p.bestUci !== m.uci) {
          const tmp = new ChessBoard(m.fenBefore);
          const bm = tmp.uciToMove(p.bestUci);
          m.bestSan = bm ? tmp.moveToSan(bm) : p.bestUci;
        } else {
          m.bestSan = null;
        }
      }

      this._renderMoveList();
      this._renderReviewSummary();
      this.el.reviewLoading.classList.add('hidden');
      this.el.reviewContent.classList.remove('hidden');
      this.el.reviewEvalWrap.classList.remove('hidden');

      // Jump to move 1 to start stepping through the game cleanly
      this._jumpToPly(this.moves.length > 0 ? 1 : 0);
    } catch (err) {
      this.el.reviewLoading.classList.add('hidden');
      this.el.reviewEmpty.classList.remove('hidden');
      this.el.reviewEmpty.querySelector('.review-empty-sub').textContent = `Review failed: ${err.message}`;
    } finally {
      this.reviewLoading = false;
    }
  }

  _getSideIdentity(color) {
    const isBvB = this.matchMode === 'botvsbot';
    const isMp = this.matchMode === 'multiplayer';
    const isSide1 = color === this.playerColor;
    if (isMp) {
      return isSide1
        ? { name: this.mpMyName || 'You', avatar: AVATAR_SVGS.player }
        : { name: this.mpOpponentName || 'Friend', avatar: AVATAR_SVGS.friend };
    }
    if (isBvB) {
      return isSide1
        ? { name: this.activeBot.name, avatar: AVATAR_SVGS[this.activeBot.avatar] }
        : {
          name: this.opponentSpec.kind === 'stockfish' ? (this.sfEngineName || 'Stockfish 19') : this.opponentSpec.name,
          avatar: AVATAR_SVGS[this.opponentSpec.avatar],
        };
    }
    return isSide1
      ? { name: 'You', avatar: AVATAR_SVGS.player }
      : { name: this.activeBot.name, avatar: AVATAR_SVGS[this.activeBot.avatar] };
  }

  _renderReviewSummary() {
    if (!this.reviewData) return;
    const whiteInfo = this._getSideIdentity(WHITE);
    const blackInfo = this._getSideIdentity(BLACK);

    this.el.revWhiteAvatar.innerHTML = whiteInfo.avatar;
    this.el.revWhiteName.textContent = whiteInfo.name;
    this.el.revWhiteAcc.textContent = `${this.reviewData.whiteAccuracy.toFixed(1)}%`;
    this.el.revWhiteElo.textContent = `Game Rating: ${this.reviewData.whiteGameElo}`;

    this.el.revBlackAvatar.innerHTML = blackInfo.avatar;
    this.el.revBlackName.textContent = blackInfo.name;
    this.el.revBlackAcc.textContent = `${this.reviewData.blackAccuracy.toFixed(1)}%`;
    this.el.revBlackElo.textContent = `Game Rating: ${this.reviewData.blackGameElo}`;

    // Render 9-row Move Classification Breakdown Table
    const order = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'inaccuracy', 'mistake', 'blunder'];
    this.el.reviewBreakdownTable.innerHTML = '';
    for (const key of order) {
      const meta = MOVE_RATINGS[key];
      const wc = this.reviewData.counts.white[key] || 0;
      const bc = this.reviewData.counts.black[key] || 0;

      const row = document.createElement('div');
      row.className = 'review-row';
      row.title = `Jump to next ${meta.label} move`;
      row.innerHTML = `
        <span class="review-row-count${wc === 0 ? ' zero' : ''}" style="color:${wc > 0 ? meta.color : ''}">${wc}</span>
        <span class="review-row-mid">
          <img src="${meta.icon}" alt="${meta.label}" />
          <span>${meta.label}</span>
        </span>
        <span class="review-row-count${bc === 0 ? ' zero' : ''}" style="color:${bc > 0 ? meta.color : ''}">${bc}</span>
      `;
      row.addEventListener('click', () => this._jumpToNextOfRating(key));
      this.el.reviewBreakdownTable.appendChild(row);
    }

    this._renderEvalGraph();
  }

  _renderEvalGraph() {
    if (!this.reviewData) return;
    const plies = this.reviewData.plies;
    const W = 320;
    const H = 76;
    const total = Math.max(1, plies.length);

    // Build points: index 0 = 50%, indices 1..N = whiteWinPct
    const pts = [{ x: 0, y: H / 2 }];
    for (let i = 0; i < plies.length; i++) {
      const x = ((i + 1) / total) * W;
      const pct = Math.max(2, Math.min(98, plies[i].whiteWinPct ?? 50));
      const y = H - (pct / 100) * H;
      pts.push({ x, y, rating: plies[i].rating, ply: i + 1 });
    }

    const areaPath =
      `M 0 ${H} ` +
      pts.map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ') +
      ` L ${W} ${H} Z`;
    const linePath = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');

    // Playhead x
    const curX = (this.viewPly / total) * W;

    // Key moment markers on the graph
    const dots = pts
      .filter((p) => p.rating && ['brilliant', 'great', 'mistake', 'blunder'].includes(p.rating))
      .map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.2" fill="${MOVE_RATINGS[p.rating].color}" stroke="#1f1e1c" stroke-width="1"/>`)
      .join('');

    this.el.evalGraphSvg.innerHTML = `
      <path d="${areaPath}" fill="#f0f0ec" fill-opacity="0.92"/>
      <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="rgba(130,130,130,0.45)" stroke-dasharray="3,3" stroke-width="1"/>
      <path d="${linePath}" fill="none" stroke="#81b64c" stroke-width="1.6"/>
      ${dots}
      <line x1="${curX.toFixed(1)}" y1="0" x2="${curX.toFixed(1)}" y2="${H}" stroke="#81b64c" stroke-width="2"/>
    `;

    // Bind click-to-seek on graph
    this.el.evalGraphSvg.onclick = (e) => {
      const rect = this.el.evalGraphSvg.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const targetPly = Math.round(frac * plies.length);
      this._jumpToPly(targetPly);
    };
  }

  _syncReviewViewForCurrentPly() {
    if (!this.reviewData) return;
    this._renderEvalGraph();

    if (this.viewPly === 0) {
      this.reviewBestArrow = null;
      this.el.revGraphPly.textContent = 'Start';
      this.el.reviewMoveCard.style.borderLeftColor = '#81b64c';
      this.el.revMoveIcon.classList.add('hidden');
      this.el.revMoveTitle.textContent = 'Starting Position';
      this.el.revMoveTitle.style.color = '#fff';
      this.el.revMoveSub.textContent = 'Click Next ▶ or any point on the graph to review moves.';
      this._updateReviewEvalBar(0, null, 50);
      this._renderArrows();
      return;
    }

    const entry = this.moves[this.viewPly - 1];
    const plyInfo = this.reviewData.plies[this.viewPly - 1];
    if (!entry || !plyInfo) return;

    const moveNum = Math.ceil(this.viewPly / 2);
    const sideStr = entry.color === WHITE ? `${moveNum}.` : `${moveNum}...`;
    this.el.revGraphPly.textContent = `${sideStr} ${entry.san}`;

    const meta = MOVE_RATINGS[plyInfo.rating] || MOVE_RATINGS.good;
    this.el.reviewMoveCard.style.borderLeftColor = meta.color;
    this.el.revMoveIcon.src = meta.icon;
    this.el.revMoveIcon.classList.remove('hidden');
    this.el.revMoveTitle.textContent = `${sideStr} ${entry.san} is ${meta.label}${plyInfo.rating === 'brilliant' ? '!!' : plyInfo.rating === 'great' ? '!' : ''}`;
    this.el.revMoveTitle.style.color = meta.color;

    // Show Best Move green arrow on board when move wasn't optimal
    this.reviewBestArrow = null;
    if (entry.bestSan && ['inaccuracy', 'mistake', 'blunder'].includes(plyInfo.rating)) {
      this.el.revMoveSub.textContent = `Best move was ${entry.bestSan} (accuracy: ${plyInfo.moveAcc}%)`;
      if (entry.bestUci) {
        const tmp = new ChessBoard(entry.fenBefore);
        const bm = tmp.uciToMove(entry.bestUci);
        if (bm) {
          this.reviewBestArrow = { from: moveFrom(bm), to: moveTo(bm) };
        }
      }
    } else if (plyInfo.rating === 'brilliant') {
      this.el.revMoveSub.textContent = 'Brilliant sacrifice — Stockfish 19 approves!';
    } else if (plyInfo.rating === 'great') {
      this.el.revMoveSub.textContent = 'Only strong move in a critical position!';
    } else if (plyInfo.rating === 'book') {
      this.el.revMoveSub.textContent = 'Standard opening book theory';
    } else {
      this.el.revMoveSub.textContent = `Move accuracy: ${plyInfo.moveAcc}%`;
    }

    this._updateReviewEvalBar(plyInfo.evalWhiteCp, plyInfo.evalWhiteMate, plyInfo.whiteWinPct);
    this._renderArrows();
  }

  _updateReviewEvalBar(whiteCp, whiteMate, whiteWinPct) {
    let label = '0.0';
    let pct = whiteWinPct ?? 50;

    if (whiteMate !== null && whiteMate !== undefined) {
      if (whiteMate === 0) {
        label = '#';
        pct = whiteCp > 0 ? 100 : 0;
      } else {
        label = `M${Math.abs(whiteMate)}`;
        pct = whiteMate > 0 ? 100 : 0;
      }
    } else {
      label = Math.abs((whiteCp || 0) / 100).toFixed(1);
    }

    this.el.reviewEvalBar.classList.toggle('flipped', this.flipped);
    this.el.reviewEvalWhite.style.height = `${pct.toFixed(1)}%`;

    const whiteAhead = pct >= 50;
    if (!this.flipped) {
      this.el.reviewEvalBottom.textContent = whiteAhead ? label : '';
      this.el.reviewEvalTop.textContent = !whiteAhead ? label : '';
    } else {
      this.el.reviewEvalTop.textContent = whiteAhead ? label : '';
      this.el.reviewEvalBottom.textContent = !whiteAhead ? label : '';
    }
  }

  _jumpToNextKeyMoment() {
    if (!this.reviewData) return;
    const keys = new Set(['brilliant', 'great', 'mistake', 'blunder']);
    const plies = this.reviewData.plies;
    for (let i = this.viewPly; i < plies.length; i++) {
      if (keys.has(plies[i].rating)) {
        this._jumpToPly(i + 1);
        return;
      }
    }
    // Wrap around from start
    for (let i = 0; i < Math.min(this.viewPly, plies.length); i++) {
      if (keys.has(plies[i].rating)) {
        this._jumpToPly(i + 1);
        return;
      }
    }
  }

  _jumpToNextOfRating(ratingKey) {
    if (!this.reviewData) return;
    const plies = this.reviewData.plies;
    for (let i = this.viewPly; i < plies.length; i++) {
      if (plies[i].rating === ratingKey) {
        this._jumpToPly(i + 1);
        return;
      }
    }
    for (let i = 0; i < Math.min(this.viewPly, plies.length); i++) {
      if (plies[i].rating === ratingKey) {
        this._jumpToPly(i + 1);
        return;
      }
    }
  }

  _takeback() {
    if (this.matchMode !== 'human' || this.moves.length === 0) return;

    this.activeThinkReqId = null;
    this.botThinking = false;
    this._setThinkingIndicators(null);
    this.el.gameOverModal.classList.add('hidden');

    let pliesToUndo = 1;
    if (this.board.turn === this.playerColor && this.moves.length >= 2) {
      pliesToUndo = 2;
    } else if (this.board.turn === this.playerColor && this.moves.length === 1) {
      return;
    }

    for (let i = 0; i < pliesToUndo && this.moves.length > 0; i++) {
      this.board.unmakeMove(true);
      this.moves.pop();
    }

    this.gameActive = true;
    this.gameOverState = null;
    this.viewPly = this.moves.length;
    this.selectedSq = -1;
    this.legalForSelected = [];
    this.premoveTargetsForSelected = [];
    this.premoveQueue = [];
    this._clearHint();

    this._renderMoveList();
    this._renderBoard();
  }

  _resign() {
    if (!this.gameActive) return;
    if (this.matchMode !== 'human' && this.matchMode !== 'multiplayer') return;
    const winner = this.playerColor === WHITE ? 'black' : 'white';
    if (this.matchMode === 'multiplayer') {
      this.mp.send({ t: 'resign', winner });
    }
    this._finishGame({
      over: true,
      result: winner === 'white' ? '1-0' : '0-1',
      winner,
      reason: 'Resignation',
    });
  }

  _finishGame(status) {
    this._stopClock();
    this.premoveQueue = [];
    this.premoveTargetsForSelected = [];
    this.battleSessionId++;
    this.gameActive = false;
    this.botThinking = false;
    this.activeThinkReqId = null;
    this._setThinkingIndicators(null);
    this._updateClocksUI();
    this.gameOverState = status;

    const side1Won =
      (status.winner === 'white' && this.playerColor === WHITE) ||
      (status.winner === 'black' && this.playerColor === BLACK);
    const isDraw = status.winner === null;
    const isBvB = this.matchMode === 'botvsbot';
    const isMp = this.matchMode === 'multiplayer';
    const oppName = isMp
      ? (this.mpOpponentName || 'Friend')
      : this.opponentSpec.kind === 'stockfish'
        ? (this.sfEngineName || 'Stockfish 19')
        : this.opponentSpec.name;

    if (isMp) {
      this.el.btnMpRematch.classList.remove('hidden');
      this.el.btnMpDraw.classList.add('hidden');
      this.el.btnMpTakeback.classList.add('hidden');
      this.el.btnMpResign.classList.add('hidden');
      this.el.modalNewBotBtn.textContent = 'Play Bots';
    } else {
      this.el.modalNewBotBtn.textContent = 'Change Bot';
    }

    if (isDraw) {
      sound.playGameEnd('draw');
      this.el.modalBanner.className = 'modal-banner draw';
      this.el.modalTitle.textContent = 'Draw';
      this.el.modalScore.textContent = '½ - ½';
    } else if (side1Won) {
      sound.playGameEnd('win');
      this.el.modalBanner.className = 'modal-banner';
      this.el.modalTitle.textContent = isBvB ? `${this.activeBot.name} Won!` : 'You Won!';
      this.el.modalScore.textContent = '1 - 0';
    } else {
      sound.playGameEnd('lose');
      this.el.modalBanner.className = 'modal-banner loss';
      this.el.modalTitle.textContent = isBvB || isMp ? `${oppName} Won` : `${this.activeBot.name} Won`;
      this.el.modalScore.textContent = '0 - 1';
    }

    this.el.modalSubtitle.textContent = `by ${status.reason}`;
    if (isMp) {
      this.el.modalPlayerAvatar.innerHTML = AVATAR_SVGS.player;
      this.el.modalPlayerAvatar.nextElementSibling.textContent = this.mpMyName || 'You';
      this.el.modalBotAvatar.innerHTML = AVATAR_SVGS.friend;
      this.el.modalBotName.textContent = oppName;
    } else if (isBvB) {
      this.el.modalPlayerAvatar.innerHTML = AVATAR_SVGS[this.activeBot.avatar];
      this.el.modalPlayerAvatar.nextElementSibling.textContent = `${this.activeBot.name} (${this.activeBot.elo})`;
      this.el.modalBotAvatar.innerHTML = AVATAR_SVGS[this.opponentSpec.avatar];
      this.el.modalBotName.textContent = this.opponentSpec.kind === 'stockfish'
        ? oppName
        : `${oppName} (${this.opponentSpec.elo})`;
    } else {
      this.el.modalPlayerAvatar.innerHTML = AVATAR_SVGS.player;
      this.el.modalPlayerAvatar.nextElementSibling.textContent = 'You';
      this.el.modalBotAvatar.innerHTML = AVATAR_SVGS[this.activeBot.avatar];
      this.el.modalBotName.textContent = `${this.activeBot.name} (${this.activeBot.elo} ELO)`;
    }
    // Build rating summary chips for player's (or custom CPU's) moves
    const counts = {};
    for (const m of this.moves) {
      if (m.color === this.playerColor && m.rating) {
        counts[m.rating] = (counts[m.rating] || 0) + 1;
      }
    }
    const order = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'inaccuracy', 'mistake', 'blunder'];
    const chips = order
      .filter((k) => counts[k])
      .map((k) => `<span class="summary-chip"><img src="${MOVE_RATINGS[k].icon}" alt="${MOVE_RATINGS[k].label}" />${counts[k]}</span>`)
      .join('');
    this.el.modalStats.innerHTML = `<div>Game ended in ${Math.ceil(this.moves.length / 2)} moves</div>${chips ? `<div class="modal-rating-summary">${chips}</div>` : ''}`;

    setTimeout(() => {
      if (!this.gameActive) this.el.gameOverModal.classList.remove('hidden');
    }, 300);
  }

  // ===== PGN EXPORT / IMPORT =====
  _getSidePgnMeta(color) {
    if (this.importedMeta) {
      return color === WHITE
        ? { name: this.importedMeta.whiteName || 'White', elo: this.importedMeta.whiteElo || null }
        : { name: this.importedMeta.blackName || 'Black', elo: this.importedMeta.blackElo || null };
    }
    if (this.matchMode === 'multiplayer') {
      const isMe = color === this.playerColor;
      return isMe
        ? { name: this.mpMyName || 'You', elo: null }
        : { name: this.mpOpponentName || 'Friend', elo: null };
    }
    const isBvB = this.matchMode === 'botvsbot';
    const isSide1 = color === this.playerColor;
    const bot1Elo = this.activeBot.isStockfish ? (this.directSfElo || 3600) : this.activeBot.elo;
    if (isBvB) {
      if (isSide1) return { name: this.activeBot.name, elo: bot1Elo };
      const opp = this.opponentSpec;
      return {
        name: opp.kind === 'stockfish' ? (this.sfEngineName || 'Stockfish 19') : opp.name,
        elo: opp.kind === 'stockfish' ? (opp.elo || 3600) : opp.elo,
      };
    }
    return isSide1
      ? { name: 'You', elo: null }
      : { name: this.activeBot.name, elo: bot1Elo };
  }

  _buildCurrentPgn() {
    const w = this._getSidePgnMeta(WHITE);
    const b = this._getSidePgnMeta(BLACK);
    const result = this.gameOverState?.result || '*';
    let termination = null;
    if (this.gameOverState?.over) {
      if (this.gameOverState.winner === 'white') termination = `${w.name} won by ${this.gameOverState.reason}`;
      else if (this.gameOverState.winner === 'black') termination = `${b.name} won by ${this.gameOverState.reason}`;
      else termination = `Game drawn by ${this.gameOverState.reason}`;
    }
    const timeControl = this.timeBaseSec > 0 ? `${this.timeBaseSec}+${this.timeIncSec}` : '-';
    const event = this.importedMeta?.event || (this.matchMode === 'botvsbot' ? 'EnginesChess Bot Battle' : 'EnginesChess vs Bot');

    return exportPgn({
      moves: this.moves,
      startFen: this.startFen,
      whiteName: w.name,
      blackName: b.name,
      whiteElo: w.elo,
      blackElo: b.elo,
      result,
      termination,
      timeControl,
      event,
    });
  }

  _openPgnModal(initialTab = 'export') {
    this._refreshPgnExportFields();
    this.el.pgnImportError.classList.add('hidden');
    this.el.pgnImportError.textContent = '';
    this._switchPgnTab(initialTab);
    this.el.pgnModal.classList.remove('hidden');
  }

  _closePgnModal() {
    this.el.pgnModal.classList.add('hidden');
  }

  _switchPgnTab(tab) {
    const isExport = tab === 'export';
    this.el.pgnTabExport.classList.toggle('active', isExport);
    this.el.pgnTabImport.classList.toggle('active', !isExport);
    this.el.pgnExportView.classList.toggle('hidden', !isExport);
    this.el.pgnImportView.classList.toggle('hidden', isExport);
    if (isExport) {
      this._refreshPgnExportFields();
    } else {
      setTimeout(() => this.el.pgnImportText.focus(), 20);
    }
  }

  _refreshPgnExportFields() {
    this.el.pgnExportText.value = this._buildCurrentPgn();
    this.el.fenExportInput.value = this._getDisplayBoard().toFen();
  }

  async _copyTextWithFeedback(text, btnEl, defaultLabel) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const tmp = document.createElement('textarea');
      tmp.value = text;
      document.body.appendChild(tmp);
      tmp.select();
      document.execCommand('copy');
      tmp.remove();
    }
    btnEl.textContent = '✓ Copied!';
    setTimeout(() => {
      btnEl.textContent = defaultLabel;
    }, 1400);
  }

  _copyPgn() {
    this._copyTextWithFeedback(this.el.pgnExportText.value, this.el.btnCopyPgn, '📋 Copy PGN');
  }

  _copyFen() {
    this._copyTextWithFeedback(this.el.fenExportInput.value, this.el.btnCopyFen, 'Copy');
  }

  _downloadPgn() {
    const pgn = this._buildCurrentPgn();
    const w = this._getSidePgnMeta(WHITE).name.replace(/[^a-zA-Z0-9_-]+/g, '_');
    const b = this._getSidePgnMeta(BLACK).name.replace(/[^a-zA-Z0-9_-]+/g, '_');
    const stamp = new Date().toISOString().slice(0, 10);
    const filename = `${w}_vs_${b}_${stamp}.pgn`;

    const blob = new Blob([pgn], { type: 'application/x-chess-pgn;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  _handlePgnFileUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      this.el.pgnImportText.value = String(reader.result || '');
      this.el.pgnImportError.classList.add('hidden');
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  _importPgnFromModal(openReviewAfter = false) {
    const raw = this.el.pgnImportText.value;
    const parsed = parsePgn(raw);
    if (parsed.error) {
      this.el.pgnImportError.textContent = parsed.error;
      this.el.pgnImportError.classList.remove('hidden');
      return;
    }

    if (this.mpRoomCode) {
      this._leaveMultiplayerRoom();
    }
    this._stopClock();
    this.battleSessionId++;
    this.botThinking = false;
    this.activeThinkReqId = null;
    this._setThinkingIndicators(null);

    this.matchMode = 'human';
    this.timeBaseSec = 0;
    this.timeIncSec = 0;
    this.timeCategory = 'Unlimited';
    this.startFen = parsed.startFen;

    // Replay moves cleanly on a fresh board so history, repetition, book, and sacrifice flags are exact
    const replayBoard = new ChessBoard(parsed.startFen);
    const loadedMoves = [];
    for (let i = 0; i < parsed.moves.length; i++) {
      const pm = parsed.moves[i];
      const boardBefore = replayBoard.clone();
      const isBook = parsed.startFen === START_FEN ? isBookMove(replayBoard, pm.uci, 12) : false;
      replayBoard.makeMove(pm.move, true);
      const isSacrifice = this._isPieceSacrifice(boardBefore, pm.move, replayBoard);
      loadedMoves.push({
        move: pm.move,
        san: pm.san,
        uci: pm.uci,
        fenBefore: pm.fenBefore,
        fenAfter: pm.fenAfter,
        from: pm.from,
        to: pm.to,
        isBook,
        isSacrifice,
        rating: isBook ? 'book' : null,
        bestUci: null,
        bestSan: null,
        color: pm.color,
      });
    }

    this.board = replayBoard;
    this.moves = loadedMoves;
    this.viewPly = this.moves.length;
    this.playerColor = this.board.turn;
    this.flipped = this.playerColor === BLACK;

    const status = this.board.getGameStatus();
    if (status.over) {
      this.gameActive = false;
      this.gameOverState = status;
    } else if (parsed.result && parsed.result !== '*') {
      this.gameActive = false;
      const winner = parsed.result === '1-0' ? 'white' : parsed.result === '0-1' ? 'black' : null;
      this.gameOverState = { over: true, result: parsed.result, winner, reason: parsed.headers.Termination || 'PGN Result' };
    } else {
      this.gameActive = true;
      this.gameOverState = null;
    }

    this.importedMeta = {
      whiteName: parsed.headers.White || null,
      blackName: parsed.headers.Black || null,
      whiteElo: parsed.headers.WhiteElo || null,
      blackElo: parsed.headers.BlackElo || null,
      event: parsed.headers.Event || 'Imported PGN',
    };

    this.selectedSq = -1;
    this.legalForSelected = [];
    this.premoveTargetsForSelected = [];
    this.premoveQueue = [];
    this.pendingPromotion = null;
    this.markedSquares.clear();
    this.userArrows = [];
    this.reviewBestArrow = null;
    this.reviewData = null;
    this.reviewMoveCount = -1;
    this.el.reviewEvalWrap.classList.add('hidden');
    this._clearHint();

    this.el.humanActions.classList.remove('hidden');
    this.el.sfActions.classList.add('hidden');
    this.el.mpActions.classList.add('hidden');
    this.el.activeBotAvatar.innerHTML = AVATAR_SVGS[this.activeBot.avatar];
    const titleStr = (parsed.headers.White && parsed.headers.Black)
      ? `${parsed.headers.White} vs ${parsed.headers.Black}`
      : 'Imported PGN';
    this.el.activeBotTitle.textContent = titleStr;
    this.el.activeBotSub.textContent = `${this.moves.length} half-moves · ${this.gameActive ? 'Continue vs ' + this.activeBot.name : (parsed.result || 'Finished')}`;

    this.el.promoOverlay.classList.add('hidden');
    this.el.gameOverModal.classList.add('hidden');
    this._closePgnModal();

    this._renderPlayerBanners();
    this._renderMoveList();
    this._renderBoard();
    this._updateClocksUI();
    this._updateRatingBanner(this.viewPly > 0 ? this.moves[this.viewPly - 1] : null);
    sound.playGameStart();

    if (openReviewAfter && this.moves.length > 0) {
      this._openGameReview(true);
    } else {
      this._switchTab('game');
    }
  }

  // ===== ONLINE MULTIPLAYER (PLAY A FRIEND VIA INVITE LINK) =====
  _parseTimeControlValue(val) {
    if (!val || val === '0') return { base: 0, inc: 0, category: 'Unlimited', shortLabel: '' };
    const [bStr, iStr] = String(val).split('+');
    const base = Number(bStr) || 0;
    const inc = Number(iStr) || 0;
    let category = 'Rapid';
    let icon = '⏱';
    if (base <= 30) { category = 'UltraBullet'; icon = '⚡'; }
    else if (base <= 120) { category = 'Bullet'; icon = '🚀'; }
    else if (base <= 300) { category = 'Blitz'; icon = '🔥'; }
    const timeLabel = base < 60 ? `${base}s` : `${base / 60}${inc ? `|${inc}` : 'm'}`;
    return { base, inc, category, shortLabel: `${icon} ${timeLabel}` };
  }

  _buildInviteUrl(roomCode, brokerIdx = 0) {
    const base = `${window.location.origin}${window.location.pathname}`;
    const q = new URLSearchParams({ room: roomCode });
    if (brokerIdx) q.set('b', String(brokerIdx));
    return `${base}?${q.toString()}`;
  }

  _setMpError(msg) {
    if (!msg) {
      this.el.mpErrorBanner.classList.add('hidden');
      this.el.mpErrorBanner.textContent = '';
    } else {
      this.el.mpErrorBanner.textContent = msg;
      this.el.mpErrorBanner.classList.remove('hidden');
    }
  }

  _checkInviteUrlOnLoad() {
    try {
      const params = new URLSearchParams(window.location.search);
      const roomParam = params.get('room');
      if (!roomParam) return;
      const parsed = normalizeRoomInput(roomParam);
      if (!parsed) return;
      const b = params.get('b');
      const brokerIdx = b !== null ? (Number(b) || 0) : parsed.brokerIdx;
      this._switchTab('friend');
      this._joinMultiplayerRoom(parsed.roomCode, brokerIdx);
    } catch {
      // ignore invalid URL
    }
  }

  async _createMultiplayerRoom() {
    this._setMpError('');
    this.el.btnCreateRoom.disabled = true;
    this.el.btnCreateRoom.textContent = 'Connecting...';

    const tc = this._parseTimeControlValue(this.el.mpTimeSelect.value);
    const hostColor = this.mpColorPref === 'white'
      ? WHITE
      : this.mpColorPref === 'black'
        ? BLACK
        : (Math.random() < 0.5 ? WHITE : BLACK);
    const hostName = this.mpMyName || 'Host';

    this.mpHostConfig = {
      hostName,
      hostColor,
      timeBaseSec: tc.base,
      timeIncSec: tc.inc,
      timeCategory: tc.category,
      timeShortLabel: tc.shortLabel,
    };

    try {
      const { roomCode, brokerIdx } = await this.mp.hostRoom({
        offerPayload: this.mpHostConfig,
      });

      this.mpRole = 'host';
      this.mpRoomCode = roomCode;
      this.mpOpponentConnected = false;
      this.mpInviteUrl = this._buildInviteUrl(roomCode, brokerIdx);

      // Update browser address bar cleanly so copying the URL bar works too!
      try {
        window.history.replaceState({}, '', this.mpInviteUrl);
      } catch { /* ignore */ }

      this.el.mpTabDot.classList.remove('hidden');
      this.el.mpLobbyView.classList.add('hidden');
      this.el.mpWaitingView.classList.remove('hidden');
      this.el.mpWaitStatus.textContent = 'Waiting for friend to join...';
      this.el.mpRoomCodePill.textContent = roomCode;
      this.el.mpInviteLinkInput.value = this.mpInviteUrl;
      this.el.mpWaitHint.textContent = 'Send this link to your friend. The game starts automatically the instant they open it!';

      // Auto-copy invite link for convenience
      try {
        await navigator.clipboard.writeText(this.mpInviteUrl);
        this.el.btnCopyInviteLink.textContent = '✓ Link Copied! Share it now';
        setTimeout(() => {
          if (this.el.btnCopyInviteLink) this.el.btnCopyInviteLink.textContent = '📋 Copy Invite Link';
        }, 2200);
      } catch {
        this.el.btnCopyInviteLink.textContent = '📋 Copy Invite Link';
      }
    } catch (err) {
      this._setMpError(`Could not create room: ${err.message}`);
    } finally {
      this.el.btnCreateRoom.disabled = false;
      this.el.btnCreateRoom.textContent = '🔗 Create Invite Link';
    }
  }

  _joinFromInput() {
    const parsed = normalizeRoomInput(this.el.mpJoinInput.value);
    if (!parsed) {
      this._setMpError('Please paste a valid invite link or room code (e.g. EC-7K9M2P).');
      return;
    }
    this._joinMultiplayerRoom(parsed.roomCode, parsed.brokerIdx);
  }

  async _joinMultiplayerRoom(roomCode, brokerIdx = 0) {
    this._setMpError('');
    clearTimeout(this.mpJoinTimeout);

    this.mpRole = 'guest';
    this.mpRoomCode = roomCode;
    this.mpOpponentConnected = false;
    this.mpInviteUrl = this._buildInviteUrl(roomCode, brokerIdx);

    this.el.mpTabDot.classList.remove('hidden');
    this.el.mpLobbyView.classList.add('hidden');
    this.el.mpWaitingView.classList.remove('hidden');
    this.el.mpWaitStatus.textContent = `Connecting to room ${roomCode}...`;
    this.el.mpRoomCodePill.textContent = roomCode;
    this.el.mpInviteLinkInput.value = this.mpInviteUrl;
    this.el.mpWaitHint.textContent = 'Joining your friend\'s live game...';

    try {
      const guestName = this.mpMyName || 'Guest';
      await this.mp.joinRoom({ roomCode, brokerIdx, guestName });

      // Retry join announcement once after 1.5s in case host subscribed a moment later
      this.mpJoinTimeout = setTimeout(() => {
        if (this.mpRole === 'guest' && !this.mpOpponentConnected && this.mpRoomCode === roomCode) {
          this.mp.send({ t: 'join', guestName });
          this.el.mpWaitStatus.textContent = `Waiting for host in ${roomCode}...`;
        }
      }, 1500);
    } catch (err) {
      this._leaveMultiplayerRoom();
      this._setMpError(`Could not join room: ${err.message}`);
    }
  }

  _startMultiplayerMatch({ myColor, opponentName, timeBaseSec, timeIncSec, timeCategory, timeShortLabel }) {
    clearTimeout(this.mpJoinTimeout);
    this._stopClock();
    this.battleSessionId++;

    this.matchMode = 'multiplayer';
    this.playerColor = myColor;
    this.flipped = myColor === BLACK;
    this.mpOpponentName = opponentName || 'Friend';
    this.mpOpponentConnected = true;
    this.mpPendingOffer = null;
    this.mpSentRematch = false;

    this.timeBaseSec = timeBaseSec || 0;
    this.timeIncSec = timeIncSec || 0;
    this.timeCategory = timeCategory || 'Unlimited';
    this.whiteTimeMs = this.timeBaseSec * 1000;
    this.blackTimeMs = this.timeBaseSec * 1000;

    this.startFen = START_FEN;
    this.importedMeta = null;
    this.board = new ChessBoard(START_FEN);
    this.moves = [];
    this.viewPly = 0;
    this.gameActive = true;
    this.gameOverState = null;
    this.botThinking = false;
    this.activeThinkReqId = null;
    this.selectedSq = -1;
    this.legalForSelected = [];
    this.premoveTargetsForSelected = [];
    this.premoveQueue = [];
    this.pendingPromotion = null;
    this.markedSquares.clear();
    this.userArrows = [];
    this.reviewBestArrow = null;
    this.reviewData = null;
    this.reviewMoveCount = -1;
    this.el.reviewEvalWrap.classList.add('hidden');
    this._clearHint();
    this._hideMpOfferBanner();

    this.el.humanActions.classList.add('hidden');
    this.el.sfActions.classList.add('hidden');
    this.el.mpActions.classList.remove('hidden');
    this.el.btnMpDraw.classList.remove('hidden');
    this.el.btnMpTakeback.classList.remove('hidden');
    this.el.btnMpResign.classList.remove('hidden');
    this.el.btnMpRematch.classList.add('hidden');
    this.el.btnMpDraw.textContent = '½ Offer Draw';
    this.el.btnMpTakeback.textContent = '↩ Takeback';
    this.el.btnMpRematch.textContent = '↻ Rematch';

    const tcBadge = timeBaseSec > 0 ? ` · ${timeCategory}${timeShortLabel ? ` (${timeShortLabel})` : ''}` : ' · Unlimited';
    this.el.activeBotAvatar.innerHTML = AVATAR_SVGS.friend;
    this.el.activeBotTitle.textContent = `vs ${this.mpOpponentName}`;
    this.el.activeBotSub.textContent = `Online · Room ${this.mpRoomCode}${tcBadge}`;

    this._setThinkingIndicators(null);
    this._updateRatingBanner(null);
    this.el.promoOverlay.classList.add('hidden');
    this.el.gameOverModal.classList.add('hidden');

    this._renderPlayerBanners();
    this._renderMoveList();
    this._renderBoard();
    this._updateClocksUI();
    this._switchTab('game');
    sound.playGameStart();
    if (this.timeBaseSec > 0) this._startClock();
  }

  _onMpOffer(msg) {
    if (this.mpRole !== 'guest' || this.mpOpponentConnected) return;
    if (msg.hostName) {
      this.el.mpWaitStatus.textContent = `Joining ${msg.hostName}'s game...`;
    }
    this.mp.send({ t: 'join', guestName: this.mpMyName || 'Guest' });
  }

  _onMpMessage(msg) {
    if (!msg || !msg.t) return;

    if (msg.t === 'join' && this.mpRole === 'host') {
      if (this.mpOpponentConnected && this.gameActive) {
        this.mp.send({ t: 'room_full', to: msg.from });
        return;
      }
      const cfg = this.mpHostConfig || {
        hostName: this.mpMyName || 'Host',
        hostColor: WHITE,
        timeBaseSec: 0,
        timeIncSec: 0,
        timeCategory: 'Unlimited',
        timeShortLabel: '',
      };
      this.mp.clearOffer();
      const guestName = msg.guestName || 'Friend';
      this.mp.send({
        t: 'start',
        hostName: cfg.hostName,
        guestName,
        hostColor: cfg.hostColor,
        timeBaseSec: cfg.timeBaseSec,
        timeIncSec: cfg.timeIncSec,
        timeCategory: cfg.timeCategory,
        timeShortLabel: cfg.timeShortLabel,
      });
      this._startMultiplayerMatch({
        myColor: cfg.hostColor,
        opponentName: guestName,
        timeBaseSec: cfg.timeBaseSec,
        timeIncSec: cfg.timeIncSec,
        timeCategory: cfg.timeCategory,
        timeShortLabel: cfg.timeShortLabel,
      });
      return;
    }

    if (msg.t === 'room_full' && this.mpRole === 'guest' && !this.mpOpponentConnected) {
      this._leaveMultiplayerRoom();
      this._setMpError('That room already has two players in a game.');
      return;
    }

    if (msg.t === 'start' && this.mpRole === 'guest') {
      const guestColor = msg.hostColor === WHITE ? BLACK : WHITE;
      this.mpHostConfig = {
        hostName: msg.hostName || 'Host',
        hostColor: msg.hostColor,
        timeBaseSec: msg.timeBaseSec || 0,
        timeIncSec: msg.timeIncSec || 0,
        timeCategory: msg.timeCategory || 'Unlimited',
        timeShortLabel: msg.timeShortLabel || '',
      };
      this._startMultiplayerMatch({
        myColor: guestColor,
        opponentName: msg.hostName || 'Host',
        timeBaseSec: msg.timeBaseSec || 0,
        timeIncSec: msg.timeIncSec || 0,
        timeCategory: msg.timeCategory || 'Unlimited',
        timeShortLabel: msg.timeShortLabel || '',
      });
      return;
    }

    if (this.matchMode !== 'multiplayer') return;

    if (msg.t === 'move') {
      if (!this.gameActive) return;
      // Ignore duplicate / out-of-order ply
      if (msg.ply && msg.ply <= this.moves.length) return;
      const move = this.board.uciToMove(msg.uci);
      if (!move) return;
      // Sync clocks from mover's authoritative snapshot
      if (this.timeBaseSec > 0 && typeof msg.whiteTimeMs === 'number' && typeof msg.blackTimeMs === 'number') {
        this.whiteTimeMs = msg.whiteTimeMs;
        this.blackTimeMs = msg.blackTimeMs;
      }
      this._executeMove(move, false, true);
      return;
    }

    if (msg.t === 'resign' && this.gameActive) {
      const winner = msg.winner || (this.playerColor === WHITE ? 'white' : 'black');
      this._finishGame({
        over: true,
        result: winner === 'white' ? '1-0' : '0-1',
        winner,
        reason: 'Resignation',
      });
      return;
    }

    if (msg.t === 'timeout' && this.gameActive) {
      const winner = msg.winner;
      this._finishGame({
        over: true,
        result: winner === 'white' ? '1-0' : '0-1',
        winner,
        reason: 'Timeout',
      });
      return;
    }

    if (msg.t === 'draw_offer' && this.gameActive) {
      this._showMpOfferBanner('draw', `${this.mpOpponentName} offered a draw`);
      return;
    }
    if (msg.t === 'draw_accept' && this.gameActive) {
      this._hideMpOfferBanner();
      this._finishGame({ over: true, result: '1/2-1/2', winner: null, reason: 'Agreement' });
      return;
    }
    if (msg.t === 'draw_decline') {
      this.el.btnMpDraw.textContent = 'Draw Declined';
      setTimeout(() => { if (this.el.btnMpDraw) this.el.btnMpDraw.textContent = '½ Offer Draw'; }, 1600);
      return;
    }

    if (msg.t === 'takeback_req' && this.gameActive && this.moves.length > 0) {
      this._showMpOfferBanner('takeback', `${this.mpOpponentName} requested a takeback`);
      return;
    }
    if (msg.t === 'takeback_accept' && this.gameActive) {
      this._hideMpOfferBanner();
      this._applyMpTakeback(msg.plies || 1);
      this.el.btnMpTakeback.textContent = '↩ Takeback';
      return;
    }
    if (msg.t === 'takeback_decline') {
      this.el.btnMpTakeback.textContent = 'Declined';
      setTimeout(() => { if (this.el.btnMpTakeback) this.el.btnMpTakeback.textContent = '↩ Takeback'; }, 1600);
      return;
    }

    if (msg.t === 'rematch_req') {
      if (this.mpSentRematch) {
        // Both clicked rematch simultaneously -> start immediately!
        const nextMyColor = this.playerColor === WHITE ? BLACK : WHITE;
        this.mp.send({ t: 'rematch_accept', nextHostColor: this.mpRole === 'host' ? nextMyColor : this.playerColor });
        this._startRematchWithSwappedColors(nextMyColor);
      } else {
        this._showMpOfferBanner('rematch', `${this.mpOpponentName} wants a rematch!`);
      }
      return;
    }
    if (msg.t === 'rematch_accept') {
      this._hideMpOfferBanner();
      const nextMyColor = this.playerColor === WHITE ? BLACK : WHITE;
      this._startRematchWithSwappedColors(nextMyColor);
      return;
    }

    if (msg.t === 'leave') {
      this.mpOpponentConnected = false;
      this.el.activeBotSub.textContent = `${this.mpOpponentName} disconnected · Room ${this.mpRoomCode}`;
      this._hideMpOfferBanner();
      this._renderPlayerBanners();
    }
  }

  _onMpRelayDisconnect() {
    if (this.matchMode === 'multiplayer' && this.mpRoomCode) {
      this.el.activeBotSub.textContent = `Connection lost · Room ${this.mpRoomCode}`;
    }
  }

  _startRematchWithSwappedColors(nextMyColor) {
    const cfg = this.mpHostConfig || {};
    this._startMultiplayerMatch({
      myColor: nextMyColor,
      opponentName: this.mpOpponentName,
      timeBaseSec: this.timeBaseSec,
      timeIncSec: this.timeIncSec,
      timeCategory: this.timeCategory,
      timeShortLabel: cfg.timeShortLabel || '',
    });
  }

  _showMpOfferBanner(type, text) {
    this.mpPendingOffer = { type };
    this.el.mpOfferText.textContent = text;
    this.el.mpOfferBanner.classList.remove('hidden');
  }

  _hideMpOfferBanner() {
    this.mpPendingOffer = null;
    if (this.el?.mpOfferBanner) this.el.mpOfferBanner.classList.add('hidden');
  }

  _sendMpDrawOffer() {
    if (this.matchMode !== 'multiplayer' || !this.gameActive) return;
    this.mp.send({ t: 'draw_offer' });
    this.el.btnMpDraw.textContent = 'Draw Sent...';
  }

  _sendMpTakebackRequest() {
    if (this.matchMode !== 'multiplayer' || !this.gameActive || this.moves.length === 0) return;
    this.mp.send({ t: 'takeback_req' });
    this.el.btnMpTakeback.textContent = 'Requested...';
  }

  _sendMpRematchRequest() {
    if (this.matchMode !== 'multiplayer') return;
    if (this.mpPendingOffer?.type === 'rematch') {
      this._respondToMpOffer(true);
      return;
    }
    this.mpSentRematch = true;
    this.mp.send({ t: 'rematch_req' });
    this.el.btnMpRematch.textContent = 'Rematch Sent...';
  }

  _respondToMpOffer(accepted) {
    const offer = this.mpPendingOffer;
    this._hideMpOfferBanner();
    if (!offer) return;

    if (offer.type === 'draw') {
      if (accepted && this.gameActive) {
        this.mp.send({ t: 'draw_accept' });
        this._finishGame({ over: true, result: '1/2-1/2', winner: null, reason: 'Agreement' });
      } else {
        this.mp.send({ t: 'draw_decline' });
      }
    } else if (offer.type === 'takeback') {
      if (accepted && this.gameActive && this.moves.length > 0) {
        // Undo 1 ply if it's our turn (friend just moved), or 2 plies if it's friend's turn
        const plies = this.board.turn === this.playerColor ? 1 : Math.min(2, this.moves.length);
        this.mp.send({ t: 'takeback_accept', plies });
        this._applyMpTakeback(plies);
      } else {
        this.mp.send({ t: 'takeback_decline' });
      }
    } else if (offer.type === 'rematch') {
      if (accepted) {
        this.mp.send({ t: 'rematch_accept' });
        const nextMyColor = this.playerColor === WHITE ? BLACK : WHITE;
        this._startRematchWithSwappedColors(nextMyColor);
      }
    }
  }

  _applyMpTakeback(plies = 1) {
    for (let i = 0; i < plies && this.moves.length > 0; i++) {
      this.board.unmakeMove(true);
      this.moves.pop();
    }
    this.viewPly = this.moves.length;
    this.selectedSq = -1;
    this.legalForSelected = [];
    this.premoveTargetsForSelected = [];
    this.premoveQueue = [];
    this._renderMoveList();
    this._renderBoard();
    this._updateClocksUI();
  }

  _leaveMultiplayerRoom() {
    clearTimeout(this.mpJoinTimeout);
    this.mp.disconnect(true);
    this.mpRoomCode = null;
    this.mpRole = null;
    this.mpOpponentConnected = false;
    this.mpPendingOffer = null;
    this.mpSentRematch = false;
    this._hideMpOfferBanner();

    if (this.matchMode === 'multiplayer') {
      this._stopClock();
      this.gameActive = false;
    }

    this.el.mpTabDot.classList.add('hidden');
    this.el.mpWaitingView.classList.add('hidden');
    this.el.mpLobbyView.classList.remove('hidden');

    // Clean ?room= from URL bar
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('room') || url.searchParams.has('b')) {
        url.searchParams.delete('room');
        url.searchParams.delete('b');
        window.history.replaceState({}, '', url.pathname + url.search);
      }
    } catch { /* ignore */ }
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.chessApp = new ChessApp();
});
