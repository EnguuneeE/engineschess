import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DOCS = path.join(ROOT, 'docs');

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

// Clean & rebuild docs/
if (fs.existsSync(DOCS)) {
  fs.rmSync(DOCS, { recursive: true, force: true });
}
fs.mkdirSync(DOCS, { recursive: true });

// 1. Copy public/ -> docs/
copyRecursive(path.join(ROOT, 'public'), DOCS);

// 2. Copy browser-compatible engine & worker files -> docs/src/
const browserSrcFiles = [
  'src/engine/constants.js',
  'src/engine/chess.js',
  'src/engine/eval.js',
  'src/engine/book.js',
  'src/engine/levels.js',
  'src/engine/search.js',
  'src/engine/apex_eval.js',
  'src/engine/apex_search.js',
  'src/worker/engine.worker.js',
];

for (const rel of browserSrcFiles) {
  copyRecursive(path.join(ROOT, rel), path.join(DOCS, rel));
}

// 3. Add .nojekyll so GitHub Pages serves ES modules & assets without Jekyll filtering
fs.writeFileSync(path.join(DOCS, '.nojekyll'), '', 'utf8');

console.log(`GitHub Pages static bundle built cleanly in: ${DOCS}`);
