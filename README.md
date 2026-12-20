# Chess Engine — 6-Level ELO Bots & Chess.com-Style GUI

A custom JavaScript chess engine with **6 ELO-calibrated bots (600 – 2850 ELO)**, **Bot vs Bot** battles, **UltraBullet / Bullet / Blitz / Rapid** clocks, **Chess.com-style Premoves**, **Live Move Ratings (`Brilliant !!`, `Great !`, `Best ★`, `Blunder ??`)**, **Full Game Review**, **Maestro piece sprites**, **Board textures**, and **Real chess audio**.

Works **100% client-side on GitHub Pages** (via multi-worker Web Workers) and automatically unlocks **native Stockfish 19 + 8-core Lazy SMP Engine Bot** when run locally via Node.js.

## Bot Levels

| Level | Bot | CPU Avatar | Estimated ELO | Tier |
| :---: | :--- | :--- | :---: | :--- |
| 1 | **CPU Level 1** | Intel C4004 | 600 ELO | Beginner |
| 2 | **CPU Level 2** | Intel i486 DX Die | 1000 ELO | Casual |
| 3 | **CPU Level 3** | Intel Pentium III | 1450 ELO | Intermediate |
| 4 | **CPU Level 4** | Intel Core 2 Duo E8400 | 1900 ELO | Advanced |
| 5 | **CPU Level 5** | Intel Core i7 | 2400 ELO | Master |
| 6 | **Engine Bot** | AMD Ryzen 7 3700X | 2850 ELO | Super-GM (SEE, Aspiration, RFP, LMR, Mobility, King Safety) |
| 7 | **Stockfish 19** | Official Stockfish Logo | ~3600 ELO | Grandmaster NNUE (WASM on GitHub Pages / Native locally) |

### Photo & Asset Credits
- CPU photos sourced from Wikimedia Commons under CC BY / CC BY-SA licenses (Intel C4004 by Thomas Nguyen, Intel i486 DX die, Pentium III by Mister rf, Core 2 Duo E8400 by Eric Gaba, 4th Gen Core i7 by Intel Deutschland, AMD Ryzen 7 3700X by smial).
- Stockfish 19 engine & logo: [stockfishchess.org](https://stockfishchess.org) / `nmrugg/stockfish.js`.
- Piece sprites & sounds: Lichess `maestro` & `standard` open-source packs.

## Deploy to GitHub Pages (3 Steps)

The static site bundle is pre-built in `docs/` (regenerate anytime with `npm run build:pages`):

```bash
git init
git add .
git commit -m "Deploy 6-level chess engine"
git branch -M main
git remote add origin https://github.com/<YOUR_USERNAME>/<YOUR_REPO>.git
git push -u origin main
```

Then on GitHub:
1. Open **Settings → Pages**.
2. Under **Build and deployment**, select **GitHub Actions** *(uses `.github/workflows/deploy-pages.yml` automatically)* **OR** **Deploy from a branch** → `main` → `/docs`.
3. Wait ~30 seconds and open `https://<YOUR_USERNAME>.github.io/<YOUR_REPO>/`!

## Run Locally (with Native Stockfish 19 & 8-Core Engine Bot)

```bash
npm start
# Open http://127.0.0.1:3456
```

## Run Tests

```bash
npm test
```
