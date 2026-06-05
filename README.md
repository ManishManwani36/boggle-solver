# Boggle Solver

Drop a screenshot of a Boggle grid, get the full word list — **runs entirely in your browser**. No server, no API tokens, no upload.

**Live:** https://manishmanwani36.github.io/boggle-solver/

## How it works

1. **OCR** — [Tesseract.js](https://tesseract.projectnaptha.com/) (v5, WASM) reads each tile, one character at a time. Handles the `Qu` tile and the split-`W` (`VV`) artifact.
2. **Dictionary** — ENABLE1 ∩ top-50k English frequency list, intersected in-browser.
3. **Solve** — 8-direction DFS over the grid, returning every valid path-word.

Everything — image decoding, OCR, and solving — happens client-side. The vendored Tesseract WASM core and word lists live under `vendor/`.

## Run locally

```bash
./launch.sh          # serves on http://127.0.0.1:9876 and opens the browser
# or
python3 serve.py 9876 .
```

`serve.py` sends `Cache-Control: no-store` for app files (so edits always take effect) while keeping the heavy `vendor/` assets cacheable.

## Deploy

Static site, served from the `main` branch root via GitHub Pages. `.nojekyll` disables Jekyll processing. No build step. Tesseract falls back to its single-threaded SIMD core when `SharedArrayBuffer` is unavailable, so it works on Pages without COOP/COEP headers.
