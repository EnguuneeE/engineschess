import {
  WP, WN, WB, WR, WQ, WK,
  BP, BN, BB, BR, BQ, BK,
} from '../src/engine/constants.js';

const PIECE_FILES = {
  [WP]: './assets/pieces/wP.svg',
  [WN]: './assets/pieces/wN.svg',
  [WB]: './assets/pieces/wB.svg',
  [WR]: './assets/pieces/wR.svg',
  [WQ]: './assets/pieces/wQ.svg',
  [WK]: './assets/pieces/wK.svg',
  [BP]: './assets/pieces/bP.svg',
  [BN]: './assets/pieces/bN.svg',
  [BB]: './assets/pieces/bB.svg',
  [BR]: './assets/pieces/bR.svg',
  [BQ]: './assets/pieces/bQ.svg',
  [BK]: './assets/pieces/bK.svg',
};

export const PIECE_SVGS = Object.fromEntries(
  Object.entries(PIECE_FILES).map(([code, src]) => [
    code,
    `<img class="piece-sprite" src="${src}" alt="" draggable="false" />`,
  ])
);

export const AVATAR_SVGS = {
  cpu1: `<img class="avatar-img" src="./assets/logos/level1.jpg" alt="CPU Level 1" draggable="false" />`,
  cpu2: `<img class="avatar-img" src="./assets/logos/level2.jpg" alt="CPU Level 2" draggable="false" />`,
  cpu3: `<img class="avatar-img" src="./assets/logos/level3.jpg" alt="CPU Level 3" draggable="false" />`,
  cpu4: `<img class="avatar-img" src="./assets/logos/level4.jpg" alt="CPU Level 4" draggable="false" />`,
  cpu5: `<img class="avatar-img" src="./assets/logos/level5.jpg" alt="CPU Level 5" draggable="false" />`,
  cpu6: `<img class="avatar-img" src="./assets/logos/level6.jpg" alt="Engine Bot" draggable="false" />`,
  eb2: `<img class="avatar-img" src="./assets/logos/enginebot2.jpg" alt="EngineBot2" draggable="false" />`,
  stockfish: `<img class="avatar-img stockfish-logo" src="./assets/logos/stockfish.png" alt="Stockfish 19" draggable="false" />`,
  player: `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
    <rect width="64" height="64" rx="10" fill="#242320"/>
    <circle cx="32" cy="24" r="10" fill="#81b64c"/>
    <path d="M16 52c2.5-9.5 8.5-14 16-14s13.5 4.5 16 14" fill="#81b64c"/>
  </svg>`,
  friend: `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
    <rect width="64" height="64" rx="10" fill="#242320"/>
    <circle cx="32" cy="24" r="10" fill="#5ba4cf"/>
    <path d="M16 52c2.5-9.5 8.5-14 16-14s13.5 4.5 16 14" fill="#5ba4cf"/>
  </svg>`,
};

export const BOARD_THEMES = [
  { id: 'green-plastic', label: 'Tournament', img: './assets/board/green-plastic.png', lightCoord: '#4a7c44', darkCoord: '#f2f4c8' },
  { id: 'green', label: 'Classic', img: './assets/board/green.png', lightCoord: '#6e9450', darkCoord: '#eeeed2' },
  { id: 'wood', label: 'Wood', img: './assets/board/wood.jpg', lightCoord: '#8c5324', darkCoord: '#f0d4a4' },
  { id: 'marble', label: 'Marble', img: './assets/board/marble.jpg', lightCoord: '#4c594e', darkCoord: '#edf1ed' },
];

export const MOVE_RATINGS = {
  brilliant: { label: 'Brilliant', color: '#1bada6', tint: 'rgba(27, 173, 166, 0.45)', icon: './assets/ratings/brilliant.png' },
  great:     { label: 'Great',     color: '#5c8bb0', tint: 'rgba(92, 139, 176, 0.42)', icon: './assets/ratings/great.png' },
  best:      { label: 'Best',      color: '#96bc4b', tint: 'rgba(150, 188, 75, 0.36)', icon: './assets/ratings/best.png' },
  excellent: { label: 'Excellent', color: '#96bc4b', tint: 'rgba(150, 188, 75, 0.28)', icon: './assets/ratings/excellent.png' },
  good:      { label: 'Good',      color: '#96af8b', tint: 'rgba(150, 175, 139, 0.26)', icon: './assets/ratings/good.png' },
  book:      { label: 'Book',      color: '#a88865', tint: 'rgba(168, 136, 101, 0.34)', icon: './assets/ratings/book.png' },
  inaccuracy:{ label: 'Inaccuracy',color: '#f0c15c', tint: 'rgba(240, 193, 92, 0.42)', icon: './assets/ratings/inaccuracy.png' },
  mistake:   { label: 'Mistake',   color: '#e6912c', tint: 'rgba(230, 145, 44, 0.46)', icon: './assets/ratings/mistake.png' },
  blunder:   { label: 'Blunder',   color: '#ca3431', tint: 'rgba(202, 52, 49, 0.50)',  icon: './assets/ratings/blunder.png' },
};
