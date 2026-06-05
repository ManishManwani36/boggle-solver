// match.js — deterministic template matching against the bundled glyph library.
//
// For each cell:
//   1. Binarize (white-letter pixels → 1).
//   2. Find the tight bbox of the letter.
//   3. Scale to TEMPLATE_SIZE × TEMPLATE_SIZE, letterboxed.
//   4. Hamming-distance against every loaded template; return best match if its
//      distance is below DIFF_THRESHOLD_FRAC of the total bit count.
//
// If no template scores well enough, return null so the caller can fall back
// to Tesseract.

(function () {
  const LETTER_BRIGHTNESS_MIN = 180;
  const DIFF_THRESHOLD_FRAC = 0.18; // 18% bit differences = "good enough" match
  // A win must also beat the runner-up by at least this fraction of bits.
  // Letters NOT in the template library (J K Q U W X) otherwise match their
  // nearest cousin by a hair (W→V, K→X) and get silently accepted. Requiring a
  // margin sends those ambiguous cells to the Tesseract fallback instead.
  const MIN_MARGIN_FRAC = 0.03;
  // A capital letter wider than tall (aspect > this) can only be M or W in
  // practice. W isn't in the template library, so a wide probe that matches a
  // narrow template is almost certainly a misread W — see the aspect veto.
  const WIDE_ASPECT_MAX = 1.0;
  const WIDE_LETTERS = new Set(['M', 'W']); // legitimately wide; never vetoed

  function templateSize() { return window.Boggle.TEMPLATE_SIZE || 32; }
  function templates()    { return window.Boggle.TEMPLATES || {}; }

  // Build a normalized binary template from a cell ImageData.
  // Returns Uint8Array(size*size) of 0/1 values, or null if cell is empty.
  function cellToTemplate(imageData) {
    const { data, width, height } = imageData;
    if (width === 0 || height === 0) return null;

    // 1. Binarize
    const bin = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) {
      const r = data[i * 4];
      const g = data[i * 4 + 1];
      const b = data[i * 4 + 2];
      const lum = (r + g + b) / 3;
      bin[i] = lum > LETTER_BRIGHTNESS_MIN ? 1 : 0;
    }

    // 2. Find letter bbox
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (bin[y * width + x]) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null; // no white pixels — empty cell

    const cw = maxX - minX + 1;
    const ch = maxY - minY + 1;

    // 3. Draw cropped letter to a temp canvas (as binary black-on-white image)
    const tmp = document.createElement('canvas');
    tmp.width = cw;
    tmp.height = ch;
    const tctx = tmp.getContext('2d');
    const idata = tctx.createImageData(cw, ch);
    for (let yy = 0; yy < ch; yy++) {
      for (let xx = 0; xx < cw; xx++) {
        const srcIdx = (minY + yy) * width + (minX + xx);
        const dstIdx = (yy * cw + xx) * 4;
        const v = bin[srcIdx] ? 255 : 0;
        idata.data[dstIdx] = v;
        idata.data[dstIdx + 1] = v;
        idata.data[dstIdx + 2] = v;
        idata.data[dstIdx + 3] = 255;
      }
    }
    tctx.putImageData(idata, 0, 0);

    // 4. Letterbox-scale to template size
    const size = templateSize();
    const aspect = cw / ch;
    let newW, newH;
    if (aspect > 1) { newW = size; newH = Math.max(1, Math.round(size / aspect)); }
    else            { newH = size; newW = Math.max(1, Math.round(size * aspect)); }

    const out = document.createElement('canvas');
    out.width = size; out.height = size;
    const octx = out.getContext('2d');
    octx.fillStyle = 'black';
    octx.fillRect(0, 0, size, size);
    // Use high-quality smoothing to roughly match Pillow's LANCZOS resampling
    // used in make_templates.py — otherwise nearest-neighbor scaling produces
    // bit patterns that don't align with the reference templates.
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';
    const offX = (size - newW) >> 1;
    const offY = (size - newH) >> 1;
    octx.drawImage(tmp, offX, offY, newW, newH);

    // 5. Read back as binary array
    const finalData = octx.getImageData(0, 0, size, size).data;
    const result = new Uint8Array(size * size);
    for (let i = 0; i < size * size; i++) {
      result[i] = finalData[i * 4] > 128 ? 1 : 0; // threshold the resized output
    }
    // Keep the pre-letterbox aspect ratio (width/height of the tight letter
    // bbox). Letterboxing into a square discards it, which is exactly how a
    // wide W gets squished into something that resembles a narrow A.
    return { bits: result, aspect: cw / ch };
  }

  function hammingDistance(a, b) {
    let d = 0;
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) if (a[i] !== b[i]) d++;
    return d;
  }

  // Match a cell against the template library. Returns {letter, score, margin,
  // certain} where score is the fraction of differing bits (0 = perfect,
  // 1 = total) and margin is how far the winner beats the runner-up.
  // `certain` requires both a low score AND a clear margin over second place.
  function matchCell(imageData) {
    const probe = cellToTemplate(imageData);
    if (!probe) return null;
    const tmpls = templates();
    const total = probe.bits.length;
    let bestLetter = null;
    let bestDiff = Infinity;
    let secondDiff = Infinity;
    for (const [letter, raw] of Object.entries(tmpls)) {
      const arr = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      const d = hammingDistance(probe.bits, arr);
      if (d < bestDiff) {
        secondDiff = bestDiff;
        bestDiff = d;
        bestLetter = letter;
      } else if (d < secondDiff) {
        secondDiff = d;
      }
    }
    if (bestLetter === null) return null;
    const score = bestDiff / total;
    const margin = (secondDiff - bestDiff) / total;
    let certain = score < DIFF_THRESHOLD_FRAC && margin >= MIN_MARGIN_FRAC;

    // Aspect veto: a glyph wider than tall cannot be a narrow letter. The only
    // genuinely wide letter in the library is M, so a wide probe that
    // "certainly" matched anything else (classically W→A, where the squished W
    // resembles an A) is a false match — defer it to the Tesseract fallback.
    if (certain && probe.aspect > WIDE_ASPECT_MAX && !WIDE_LETTERS.has(bestLetter)) {
      certain = false;
    }

    return { letter: bestLetter, score, margin, aspect: probe.aspect, certain };
  }

  // Recognize all cells at once. Cells without a confident template match are
  // returned as letter:null so the caller can fall back to Tesseract.
  function matchAllCells(cells, N) {
    const grid = [];
    const unmatched = [];
    for (let r = 0; r < N; r++) grid.push(new Array(N).fill('?'));
    for (const cell of cells) {
      const m = matchCell(cell.imageData);
      if (m && m.certain) {
        grid[cell.row][cell.col] = m.letter;
      } else {
        unmatched.push(cell);
      }
    }
    return { grid, unmatched };
  }

  window.Boggle = window.Boggle || {};
  window.Boggle.matchCell = matchCell;
  window.Boggle.matchAllCells = matchAllCells;
  window.Boggle.cellToTemplate = cellToTemplate; // exposed for debugging
})();
