// solver.js — JS port of solver.py
// Trie + 8-direction DFS with per-path visited set and prefix pruning.
// Handles multi-char cells like "QU" (one cell, two letters).

(function () {
  const DIRS = [
    [-1, -1], [-1, 0], [-1, 1],
    [0, -1],            [0, 1],
    [1, -1],  [1, 0],  [1, 1],
  ];

  const ARROWS = {
    '-1,-1': '↖', '-1,0': '↑', '-1,1': '↗',
    '0,-1':  '←',                '0,1':  '→',
    '1,-1':  '↙', '1,0':  '↓',  '1,1':  '↘',
  };

  const MIN_LEN = 3;

  function buildTrie(words, maxLen) {
    const root = { children: new Map(), word: null };
    for (const raw of words) {
      const w = String(raw).toUpperCase();
      if (w.length < MIN_LEN || w.length > maxLen) continue;
      if (!/^[A-Z]+$/.test(w)) continue;
      let node = root;
      for (const ch of w) {
        let next = node.children.get(ch);
        if (!next) {
          next = { children: new Map(), word: null };
          node.children.set(ch, next);
        }
        node = next;
      }
      if (!node.word) node.word = w;
    }
    return root;
  }

  function descend(node, letters) {
    for (const ch of letters) {
      if (!node) return null;
      node = node.children.get(ch);
    }
    return node;
  }

  // grid: 2D array of cell strings (each cell is 1+ letters, e.g. "A" or "QU")
  function solve(grid, root) {
    const rows = grid.length;
    const cols = grid[0].length;
    const found = new Map();

    function key(r, c) { return r * 1000 + c; }

    function dfs(r, c, node, visited, path) {
      const next = descend(node, grid[r][c]);
      if (!next) return;
      if (next.word && !found.has(next.word)) {
        found.set(next.word, path.slice());
      }
      for (const [dr, dc] of DIRS) {
        const nr = r + dr, nc = c + dc;
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
        const k = key(nr, nc);
        if (visited.has(k)) continue;
        visited.add(k);
        path.push([nr, nc]);
        dfs(nr, nc, next, visited, path);
        path.pop();
        visited.delete(k);
      }
    }

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const visited = new Set([key(r, c)]);
        dfs(r, c, root, visited, [[r, c]]);
      }
    }
    return found;
  }

  function pathArrows(path) {
    if (path.length < 2) return `(${path[0][0]},${path[0][1]})`;
    let s = `(${path[0][0]},${path[0][1]}) `;
    for (let i = 1; i < path.length; i++) {
      const dr = path[i][0] - path[i - 1][0];
      const dc = path[i][1] - path[i - 1][1];
      s += ARROWS[`${dr},${dc}`];
    }
    return s;
  }

  window.Boggle = window.Boggle || {};
  window.Boggle.buildTrie = buildTrie;
  window.Boggle.solve = solve;
  window.Boggle.pathArrows = pathArrows;
  window.Boggle.MIN_LEN = MIN_LEN;
})();
