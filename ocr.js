// ocr.js — Tesseract.js wrapper. Recognizes one letter per cell.
//
// Strategy:
//   - Preprocess each cell: white-letter-on-dark → black-letter-on-white,
//     with a fat white border (Tesseract loves padding around isolated chars).
//   - Use PSM 10 (single character) and a strict A-Z whitelist.

(function () {
  // Tesseract paths. langPath must NOT have a trailing slash (per upstream docs).
  let _worker = null;
  let _initInProgress = null;

  async function getWorker(logger) {
    if (_worker) return _worker;
    if (_initInProgress) return _initInProgress;

    _initInProgress = (async () => {
      const w = await Tesseract.createWorker('eng', 1, {
        workerPath: 'vendor/worker.min.js',
        corePath:   'vendor',        // dir holding tesseract-core-simd.wasm{,.js}
        langPath:   'vendor',        // dir holding eng.traineddata.gz (NO trailing slash)
        cacheMethod: 'none',         // skip IndexedDB; we already have it locally
        logger: logger || (m => console.log('[tess]', m.status, (m.progress || 0).toFixed(2))),
      });
      await w.setParameters({
        tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
        tessedit_pageseg_mode: '10', // PSM_SINGLE_CHAR
        user_defined_dpi: '70',
      });
      _worker = w;
      _initInProgress = null;
      return w;
    })();

    return _initInProgress;
  }

  // Preprocess a cell crop: extract white-ish pixels, render them as
  // black on a white canvas with generous padding.
  function preprocessCell(imageData) {
    const { data, width, height } = imageData;
    const padding = Math.max(20, Math.floor(Math.min(width, height) * 0.3));
    const canvas = document.createElement('canvas');
    canvas.width = width + padding * 2;
    canvas.height = height + padding * 2;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Build a binarized version: bright pixels (letters) → black, else white.
    const bin = ctx.createImageData(width, height);
    for (let i = 0; i < width * height; i++) {
      const r = data[i * 4];
      const g = data[i * 4 + 1];
      const b = data[i * 4 + 2];
      const lum = (r + g + b) / 3;
      const isLetter = lum > 180;
      const v = isLetter ? 0 : 255;
      bin.data[i * 4] = v;
      bin.data[i * 4 + 1] = v;
      bin.data[i * 4 + 2] = v;
      bin.data[i * 4 + 3] = 255;
    }
    const tmp = document.createElement('canvas');
    tmp.width = width;
    tmp.height = height;
    tmp.getContext('2d').putImageData(bin, 0, 0);
    ctx.drawImage(tmp, padding, padding);

    return canvas;
  }

  // Turn raw Tesseract text into a Boggle cell value. Handles two tile quirks
  // that a naive "first character" read gets wrong:
  //   - "Qu" tiles: the Q tile in this puzzle family is always "Qu", so Tesseract
  //     reads "Q"/"QU". We want the two-letter cell value "QU" (the solver
  //     descends it as Q then U) — taking the first char alone dropped the U.
  //   - Wide "W": PSM-10 single-char mode often segments it as "VV"/"vv".
  //     Collapse that back to a single "W" instead of returning a lone "V".
  function cellValueFromOcr(rawText) {
    const cleaned = (rawText || '').replace(/[^A-Z]/gi, '').toUpperCase();
    if (!cleaned) return '?';
    if (cleaned === 'VV') return 'W';   // split-W artifact
    if (cleaned[0] === 'Q') return 'QU'; // Qu tile (never a lone Q here)
    return cleaned[0];
  }

  // Recognize a single cell. Returns an uppercase cell value ('A', 'QU', …) or '?'.
  async function recognizeCell(imageData, logger) {
    const worker = await getWorker(logger);
    const canvas = preprocessCell(imageData);
    const result = await worker.recognize(canvas);
    return cellValueFromOcr(result.data.text);
  }

  // Recognize all cells, returning a 2D array of letters (with '?' on failure).
  // onProgress(done, total, letter) is called after each cell.
  async function recognizeAllCells(cells, N, onProgress) {
    // Warm up worker first so per-cell calls are fast
    await getWorker();
    const grid = [];
    for (let r = 0; r < N; r++) grid.push(new Array(N).fill('?'));
    let done = 0;
    for (const cell of cells) {
      const letter = await recognizeCell(cell.imageData);
      grid[cell.row][cell.col] = letter;
      done++;
      if (onProgress) onProgress(done, cells.length, letter);
    }
    return grid;
  }

  async function terminate() {
    if (_worker) {
      await _worker.terminate();
      _worker = null;
    }
  }

  window.Boggle = window.Boggle || {};
  window.Boggle.recognizeCell = recognizeCell;
  window.Boggle.recognizeAllCells = recognizeAllCells;
  window.Boggle.terminateOcr = terminate;
  window.Boggle.preprocessCell = preprocessCell;   // exported for debugging
  window.Boggle.cellValueFromOcr = cellValueFromOcr; // exported for debugging
})();
