// app.js — orchestrator. Wires DOM events → grid detection → OCR → solver → render.

(function () {
  const $ = sel => document.querySelector(sel);

  const dropZone   = $('#drop-zone');
  const fileInput  = $('#file-input');
  const statusEl   = $('#status');
  const gridPreview= $('#grid-preview');
  const resultsEl  = $('#results');
  const summaryEl  = $('#summary');

  let dictPromise = null;
  function getDictPromise() {
    if (!dictPromise) dictPromise = window.Boggle.loadDictionary();
    return dictPromise;
  }

  // Warm up the dictionary the moment the page is interactive. Tesseract is
  // lazy-initialized only on the first cell that templates can't match — most
  // grids will never touch it.
  window.addEventListener('DOMContentLoaded', () => {
    const templateCount = Object.keys(window.Boggle.TEMPLATES || {}).length;
    setStatus(`Warming dictionary… (templates loaded: ${templateCount} letters)`);
    getDictPromise().then(() =>
      setStatus(`Ready (${templateCount}-letter template set). Drop, paste, or pick an image.`));
  });

  function setStatus(msg, kind = 'info') {
    statusEl.textContent = msg;
    statusEl.dataset.kind = kind;
  }

  function renderGridPreview(letters) {
    const N = letters.length;
    let html = `<table class="grid" style="--n:${N}">`;
    for (let r = 0; r < N; r++) {
      html += '<tr>';
      for (let c = 0; c < N; c++) {
        const ch = letters[r][c];
        const cls = ch === '?' ? 'cell bad' : 'cell';
        html += `<td class="${cls}" data-r="${r}" data-c="${c}" contenteditable="true">${ch}</td>`;
      }
      html += '</tr>';
    }
    html += '</table>';
    html += '<p class="hint">Tap a cell to edit if OCR misread something, then press Re-solve.</p>';
    html += '<button id="resolve" type="button">Re-solve</button>';
    gridPreview.innerHTML = html;
    gridPreview.classList.remove('hidden');

    document.getElementById('resolve').addEventListener('click', () => {
      const fixed = readGridFromPreview();
      runSolve(fixed);
    });
  }

  function readGridFromPreview() {
    const rows = gridPreview.querySelectorAll('table.grid tr');
    const grid = [];
    rows.forEach(tr => {
      const row = [];
      tr.querySelectorAll('td').forEach(td => {
        let txt = (td.textContent || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
        // A lone "Q" is the "Qu" tile in this puzzle family — expand so the
        // solver descends Q→U. Anything the user types deliberately ("QU",
        // "QI") is left untouched.
        if (txt === 'Q') txt = 'QU';
        row.push(txt.length ? txt : '?');
      });
      grid.push(row);
    });
    return grid;
  }

  function renderResults(found) {
    const entries = [...found.entries()];
    if (entries.length === 0) {
      summaryEl.textContent = 'No words found.';
      resultsEl.innerHTML = '';
      return;
    }
    entries.sort((a, b) => {
      if (b[0].length !== a[0].length) return b[0].length - a[0].length;
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    });
    const byLen = new Map();
    for (const [w, path] of entries) {
      const L = w.length;
      if (!byLen.has(L)) byLen.set(L, []);
      byLen.get(L).push({ word: w, arrows: window.Boggle.pathArrows(path) });
    }
    const lengths = [...byLen.keys()].sort((a, b) => b - a);
    const breakdown = lengths.map(L => `${L}×${byLen.get(L).length}`).join(' · ');
    summaryEl.textContent = `${entries.length} words — ${breakdown}`;

    let html = '';
    for (const L of lengths) {
      html += `<section class="len-block"><h3>${L}-letter (${byLen.get(L).length})</h3>`;
      if (L >= 5) {
        html += '<ul class="long">';
        for (const { word, arrows } of byLen.get(L)) {
          html += `<li><strong>${word}</strong> <span class="arrows">${arrows}</span></li>`;
        }
        html += '</ul>';
      } else {
        // 3- and 4-letter tiers: dot-separated for compactness
        html += '<div class="short">' +
          byLen.get(L).map(x => `<span class="word">${x.word}</span>`).join(' · ') +
          '</div>';
      }
      html += '</section>';
    }
    resultsEl.innerHTML = html;
  }

  async function runSolve(letters) {
    setStatus('Loading dictionary…');
    const words = await getDictPromise();
    setStatus(`Solving (${words.length.toLocaleString()} words in dict)…`);
    // Upper bound on word length = total letters across all cells. Multi-char
    // cells ("QU") contribute 2, so this exceeds the cell count — capping at
    // rows×cols would silently drop long words that pass through a QU tile.
    let maxLen = 0;
    for (const row of letters) for (const cell of row) maxLen += cell.length;
    const trie = window.Boggle.buildTrie(words, maxLen);
    const t0 = performance.now();
    const found = window.Boggle.solve(letters, trie);
    const ms = (performance.now() - t0).toFixed(0);
    setStatus(`Done — ${found.size} words in ${ms} ms.`, 'ok');
    renderResults(found);
  }

  async function processFile(file) {
    if (!file || !file.type.startsWith('image/')) {
      setStatus('That doesn’t look like an image.', 'err');
      return;
    }
    try {
      gridPreview.classList.add('hidden');
      resultsEl.innerHTML = '';
      summaryEl.textContent = '';

      setStatus('Finding the grid…');
      const t0 = performance.now();
      const grid = await window.Boggle.extractGrid(file);
      const gridMs = (performance.now() - t0).toFixed(0);
      setStatus(`Detected ${grid.N}×${grid.N} grid (${gridMs} ms). Matching letters…`);

      // Primary: deterministic template match. Fast (sub-ms per cell), zero deps.
      const t1 = performance.now();
      const { grid: letters, unmatched } = window.Boggle.matchAllCells(grid.cells, grid.N);
      const matchMs = (performance.now() - t1).toFixed(0);
      const matched = grid.cells.length - unmatched.length;
      setStatus(`Template-matched ${matched}/${grid.cells.length} cells in ${matchMs} ms.`);

      // Fallback for cells with no confident template match — defer to Tesseract.
      if (unmatched.length > 0) {
        setStatus(`Loading OCR fallback for ${unmatched.length} cell(s)…`);
        for (let i = 0; i < unmatched.length; i++) {
          const cell = unmatched[i];
          setStatus(`OCR fallback ${i + 1}/${unmatched.length}…`);
          const letter = await window.Boggle.recognizeCell(cell.imageData);
          letters[cell.row][cell.col] = letter;
        }
      }

      renderGridPreview(letters);
      await runSolve(letters);
    } catch (err) {
      console.error(err);
      setStatus(`Error: ${err.message}`, 'err');
    }
  }

  // --- Input handlers --------------------------------------------------------

  // Drag & drop
  ['dragenter', 'dragover'].forEach(evt => {
    dropZone.addEventListener(evt, e => {
      e.preventDefault();
      dropZone.classList.add('hover');
    });
  });
  ['dragleave', 'drop'].forEach(evt => {
    dropZone.addEventListener(evt, e => {
      e.preventDefault();
      dropZone.classList.remove('hover');
    });
  });
  dropZone.addEventListener('drop', e => {
    const file = e.dataTransfer.files[0];
    if (file) processFile(file);
  });

  // Click → file picker
  dropZone.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', e => {
    const file = e.target.files[0];
    if (file) processFile(file);
  });

  // Paste from clipboard (Cmd-V / Ctrl-V) anywhere on the page
  window.addEventListener('paste', e => {
    const items = (e.clipboardData || window.clipboardData)?.items || [];
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          processFile(file);
          e.preventDefault();
          return;
        }
      }
    }
  });
})();
