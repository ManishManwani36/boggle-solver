// grid.js — detect the NxN tile grid in a puzzle screenshot using pure Canvas.
//
// Strategy:
//   1. Load image into an offscreen canvas; get pixel data.
//   2. Threshold: tiles are dark, background is lighter. Build a binary mask.
//   3. Project mask onto X and Y axes (count tile pixels per row / per col).
//   4. Identify "tile bands" — consecutive rows / cols with strong tile signal.
//   5. Filter out chrome (timers, score bars) by keeping only the dominant
//      block of similar-sized bands.
//   6. N = #row-bands = #col-bands. Each (band_row, band_col) pair is a cell.
//   7. Return cells as ImageData crops, plus a debug summary.

(function () {
  // Tunables (chosen empirically against the puzzle-app family)
  const TILE_BRIGHTNESS_MAX = 110; // 0-255; pixels darker than this count as tile
  const ROW_SIGNAL_MIN_FRAC = 0.10; // a row is "tile-heavy" if >=10% of pixels are dark
  const COL_SIGNAL_MIN_FRAC = 0.10;
  const MIN_BAND_LEN_PX = 12;       // ignore tile bands thinner than this (noise)
  const MAX_BAND_SIZE_VARIANCE = 0.5; // bands must be within 50% of median size

  // Fallback (letter-projection) tunables. The dark-tile method assumes tiles
  // are darker than the background; a dark or gradient background (lum below
  // TILE_BRIGHTNESS_MAX) defeats it. The white letters stay bright regardless,
  // so when dark-tile detection fails we locate the grid from the letters.
  const LETTER_BRIGHTNESS_MIN = 180; // matches match.js / ocr.js
  const LETTER_BAND_FRAC = 0.06;     // a row/col is a letter band if >=6% of peak
  const LETTER_BAND_MIN_PX = 8;      // letter bands are narrower than tile bands

  async function loadImageBitmapFromFile(file) {
    if (typeof createImageBitmap === 'function') {
      return await createImageBitmap(file);
    }
    // Fallback: HTMLImageElement
    const url = URL.createObjectURL(file);
    const img = new Image();
    await new Promise((res, rej) => {
      img.onload = res;
      img.onerror = rej;
      img.src = url;
    });
    URL.revokeObjectURL(url);
    return img;
  }

  function bitmapToImageData(bitmap) {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    return { ctx, canvas, imageData: ctx.getImageData(0, 0, canvas.width, canvas.height) };
  }

  function buildTileMask(imageData) {
    const { data, width, height } = imageData;
    const mask = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) {
      const r = data[i * 4];
      const g = data[i * 4 + 1];
      const b = data[i * 4 + 2];
      // Use perceived luminance — gradient backgrounds can have low R but
      // higher G/B, so straight average works fine here.
      const lum = (r + g + b) / 3;
      mask[i] = lum < TILE_BRIGHTNESS_MAX ? 1 : 0;
    }
    return mask;
  }

  // Find runs of consecutive indices in `signal` where signal[i] >= threshold.
  // Returns array of {start, end, len, center}.
  function findRuns(signal, threshold, minLen) {
    const runs = [];
    let start = -1;
    for (let i = 0; i < signal.length; i++) {
      if (signal[i] >= threshold) {
        if (start < 0) start = i;
      } else if (start >= 0) {
        const end = i - 1;
        const len = end - start + 1;
        if (len >= minLen) runs.push({ start, end, len, center: (start + end) >> 1 });
        start = -1;
      }
    }
    if (start >= 0) {
      const end = signal.length - 1;
      const len = end - start + 1;
      if (len >= minLen) runs.push({ start, end, len, center: (start + end) >> 1 });
    }
    return runs;
  }

  // From a set of runs, keep only those that match the dominant size cluster.
  // (Filters out narrow UI bars / chrome whose run-length is much smaller.)
  function keepDominantRuns(runs) {
    if (runs.length === 0) return runs;
    const lens = runs.map(r => r.len).slice().sort((a, b) => a - b);
    const median = lens[lens.length >> 1];
    const lo = median * (1 - MAX_BAND_SIZE_VARIANCE);
    const hi = median * (1 + MAX_BAND_SIZE_VARIANCE);
    return runs.filter(r => r.len >= lo && r.len <= hi);
  }

  // Project a binary mask onto the X and Y axes (tile-pixel count per row/col).
  function projectMask(mask, width, height) {
    const rowSignal = new Int32Array(height);
    const colSignal = new Int32Array(width);
    for (let y = 0; y < height; y++) {
      let row = 0;
      const base = y * width;
      for (let x = 0; x < width; x++) {
        if (mask[base + x]) { row++; colSignal[x]++; }
      }
      rowSignal[y] = row;
    }
    return { rowSignal, colSignal };
  }

  // PRIMARY detector: tiles darker than the background. Works for light/neutral
  // backgrounds. Returns { rowRuns, colRuns } of full tile-sized bands.
  function detectByDarkTiles(imageData, width, height) {
    const mask = buildTileMask(imageData);
    const { rowSignal, colSignal } = projectMask(mask, width, height);
    const rowRuns = keepDominantRuns(findRuns(rowSignal, width * ROW_SIGNAL_MIN_FRAC, MIN_BAND_LEN_PX));
    const colRuns = keepDominantRuns(findRuns(colSignal, height * COL_SIGNAL_MIN_FRAC, MIN_BAND_LEN_PX));
    return { rowRuns, colRuns };
  }

  // White-letter mask (bright pixels). Invariant to the background.
  function buildLetterMask(imageData) {
    const { data, width, height } = imageData;
    const mask = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) {
      const lum = (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3;
      mask[i] = lum > LETTER_BRIGHTNESS_MIN ? 1 : 0;
    }
    return mask;
  }

  function maxOf(sig) { let m = 0; for (let i = 0; i < sig.length; i++) if (sig[i] > m) m = sig[i]; return m; }

  // Letter bands are narrower than tiles; convert their centers into full
  // tile-pitch boxes (center ± half the median band spacing) so downstream
  // cell extraction (which insets ~12%) frames each letter the same way the
  // dark-tile path does.
  function centersToBoxes(runs, dim) {
    if (runs.length < 2) return runs.map(r => ({ ...r }));
    const centers = runs.map(r => r.center);
    const diffs = [];
    for (let i = 1; i < centers.length; i++) diffs.push(centers[i] - centers[i - 1]);
    diffs.sort((a, b) => a - b);
    const pitch = diffs[diffs.length >> 1];
    const half = pitch / 2;
    return centers.map(c => {
      const start = Math.max(0, Math.round(c - half));
      const end = Math.min(dim - 1, Math.round(c + half));
      return { start, end, len: end - start + 1, center: c };
    });
  }

  // FALLBACK detector: locate the grid from the bright letters. Survives dark
  // and gradient backgrounds that defeat the dark-tile threshold.
  function detectByLetters(imageData, width, height) {
    const mask = buildLetterMask(imageData);
    const { rowSignal, colSignal } = projectMask(mask, width, height);
    const rThr = Math.max(3, maxOf(rowSignal) * LETTER_BAND_FRAC);
    const cThr = Math.max(3, maxOf(colSignal) * LETTER_BAND_FRAC);
    const rowBands = findRuns(rowSignal, rThr, LETTER_BAND_MIN_PX);
    const colBands = findRuns(colSignal, cThr, LETTER_BAND_MIN_PX);
    return {
      rowRuns: centersToBoxes(rowBands, height),
      colRuns: centersToBoxes(colBands, width),
    };
  }

  function isSquareish(d) {
    return d && d.rowRuns.length >= 2 && d.colRuns.length >= 2 &&
           Math.abs(d.rowRuns.length - d.colRuns.length) <= 1;
  }

  // Main entry: takes File/Blob and returns { N, cells, gridCanvas, debug }.
  async function extractGrid(file) {
    const bitmap = await loadImageBitmapFromFile(file);
    const { ctx, canvas, imageData } = bitmapToImageData(bitmap);
    const { width, height } = imageData;

    // Try dark-tile detection first (cheap, handles light-background apps).
    // Fall back to letter projection when it fails to find a plausible grid —
    // e.g. the dark/gradient-background apps where tiles ≈ background.
    let det = detectByDarkTiles(imageData, width, height);
    let method = 'dark-tile';
    if (!isSquareish(det)) {
      const alt = detectByLetters(imageData, width, height);
      if (isSquareish(alt)) { det = alt; method = 'letters'; }
    }
    let { rowRuns, colRuns } = det;

    if (rowRuns.length < 2 || colRuns.length < 2) {
      throw new Error(`Could not detect a grid (rows=${rowRuns.length}, cols=${colRuns.length}).`);
    }
    if (rowRuns.length !== colRuns.length) {
      // Most puzzle boards are square; warn but still go with min().
      console.warn(`Non-square detection: rowRuns=${rowRuns.length}, colRuns=${colRuns.length}. Using min.`);
    }
    const N = Math.min(rowRuns.length, colRuns.length);
    // Trim to first N runs in each dimension (handles slight asymmetry)
    rowRuns = rowRuns.slice(0, N);
    colRuns = colRuns.slice(0, N);

    // Extract each cell ImageData by cropping a centered square slightly
    // inside the band (shrink ~12% to avoid tile borders / rounded corners).
    // Clamp to the image — letter-method boxes can reach past the edge.
    const cells = [];
    const inset = 0.12;
    for (let r = 0; r < N; r++) {
      const rr = rowRuns[r];
      for (let c = 0; c < N; c++) {
        const cc = colRuns[c];
        const dx = Math.floor(cc.len * inset);
        const dy = Math.floor(rr.len * inset);
        const x0 = Math.max(0, cc.start + dx);
        const y0 = Math.max(0, rr.start + dy);
        const x1 = Math.min(width, cc.end - dx + 1);
        const y1 = Math.min(height, rr.end - dy + 1);
        const w = Math.max(1, x1 - x0);
        const h = Math.max(1, y1 - y0);
        const cellData = ctx.getImageData(x0, y0, w, h);
        cells.push({ row: r, col: c, x: x0, y: y0, width: w, height: h, imageData: cellData });
      }
    }

    return {
      N,
      cells,
      sourceCanvas: canvas,
      sourceImageData: imageData,
      debug: { rowRuns, colRuns, width, height, method },
    };
  }

  window.Boggle = window.Boggle || {};
  window.Boggle.extractGrid = extractGrid;
})();
