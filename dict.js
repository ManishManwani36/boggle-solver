// dict.js — load ENABLE1 ∩ top-N en_50k frequency list
// Returns a flat array of uppercase words.

(function () {
  const ENABLE_URL = 'vendor/enable1.txt';
  const FREQ_URL = 'vendor/en_50k.txt';

  let _cached = null;
  let _cachedTopN = null;

  // topN = how many entries of the frequency list to use (default = full 50k).
  // The intersection is computed lazily and cached per topN.
  async function loadDictionary(topN = 50000) {
    if (_cached && _cachedTopN === topN) return _cached;

    const [enableText, freqText] = await Promise.all([
      fetch(ENABLE_URL).then(r => r.text()),
      fetch(FREQ_URL).then(r => r.text()),
    ]);

    // Build ENABLE1 set (lowercase, alpha only, 3+ letters)
    const enable = new Set();
    for (const line of enableText.split(/\r?\n/)) {
      const w = line.trim().toLowerCase();
      if (w.length >= 3 && /^[a-z]+$/.test(w)) enable.add(w);
    }

    // Walk frequency list (already sorted, descending), keep first topN entries
    // that also appear in ENABLE1.
    const words = [];
    let seen = 0;
    for (const line of freqText.split(/\r?\n/)) {
      if (seen >= topN) break;
      const w = (line.split(/\s+/)[0] || '').toLowerCase();
      if (!w) continue;
      seen++;
      if (enable.has(w)) words.push(w.toUpperCase());
    }

    _cached = words;
    _cachedTopN = topN;
    return words;
  }

  window.Boggle = window.Boggle || {};
  window.Boggle.loadDictionary = loadDictionary;
})();
