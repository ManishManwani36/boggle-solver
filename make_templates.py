#!/usr/bin/env python3
"""
make_templates.py — extract per-letter template glyphs from a labeled
puzzle screenshot, output templates.js for browser-side matching.

Usage:
    python3 make_templates.py REFERENCE.png "ROW1 ROW2 ROW3..."

Where each ROW is the letters of that row (space-separated rows, no spaces
within a row). Multi-letter cells like "QU" must be space-separated tokens
inside the row — pass "Q.U" or just "Q" with no second letter, then patch.

Example:
    python3 make_templates.py grid.png \
      "BAHOTG FDYOGI MIOCHA CRLDOP ZIVETS NFYTIO"
"""

import sys
import json
import numpy as np
from PIL import Image
from pathlib import Path


# Must match grid.js tunables
TILE_BRIGHTNESS_MAX = 110
ROW_SIGNAL_MIN_FRAC = 0.10
COL_SIGNAL_MIN_FRAC = 0.10
MIN_BAND_LEN_PX = 12
MAX_BAND_SIZE_VARIANCE = 0.5
INSET_FRAC = 0.12
LETTER_BRIGHTNESS_MIN = 180

# Template normalization
TEMPLATE_SIZE = 32


def find_runs(signal, threshold, min_len):
    runs = []
    start = None
    for i, v in enumerate(signal):
        if v >= threshold:
            if start is None:
                start = i
        elif start is not None:
            length = i - start
            if length >= min_len:
                runs.append((start, i - 1, length))
            start = None
    if start is not None:
        length = len(signal) - start
        if length >= min_len:
            runs.append((start, len(signal) - 1, length))
    return runs


def keep_dominant(runs):
    if not runs:
        return runs
    lens = sorted(r[2] for r in runs)
    median = lens[len(lens) // 2]
    lo = median * (1 - MAX_BAND_SIZE_VARIANCE)
    hi = median * (1 + MAX_BAND_SIZE_VARIANCE)
    return [r for r in runs if lo <= r[2] <= hi]


# Fallback (letter-projection) tunables — mirror grid.js.
LETTER_BAND_FRAC = 0.06
LETTER_BAND_MIN_PX = 8


def centers_to_boxes(runs, dim):
    """Convert narrow letter bands into full tile-pitch boxes (center +/- half
    the median band spacing) so cell extraction frames letters the same way the
    dark-tile path does."""
    if len(runs) < 2:
        return runs
    centers = [(s + e) // 2 for s, e, _ in runs]
    diffs = sorted(centers[i + 1] - centers[i] for i in range(len(centers) - 1))
    pitch = diffs[len(diffs) // 2]
    half = pitch / 2
    out = []
    for c in centers:
        s = max(0, int(round(c - half)))
        e = min(dim - 1, int(round(c + half)))
        out.append((s, e, e - s + 1))
    return out


def detect_by_letters(lum, h, w):
    """Locate the grid from the bright letters — robust to dark/gradient
    backgrounds that defeat the dark-tile threshold."""
    m = lum > LETTER_BRIGHTNESS_MIN
    rrow = m.sum(axis=1)
    rcol = m.sum(axis=0)
    rthr = max(3, rrow.max() * LETTER_BAND_FRAC)
    cthr = max(3, rcol.max() * LETTER_BAND_FRAC)
    rr = find_runs(rrow, rthr, LETTER_BAND_MIN_PX)
    cc = find_runs(rcol, cthr, LETTER_BAND_MIN_PX)
    return centers_to_boxes(rr, h), centers_to_boxes(cc, w)


def _squareish(rr, cc):
    return len(rr) >= 2 and len(cc) >= 2 and abs(len(rr) - len(cc)) <= 1


def detect_grid(img_arr):
    h, w = img_arr.shape[:2]
    lum = img_arr[:, :, :3].mean(axis=2)
    # Primary: dark tiles vs lighter background.
    mask = lum < TILE_BRIGHTNESS_MAX
    row_runs = keep_dominant(find_runs(mask.sum(axis=1), w * ROW_SIGNAL_MIN_FRAC, MIN_BAND_LEN_PX))
    col_runs = keep_dominant(find_runs(mask.sum(axis=0), h * COL_SIGNAL_MIN_FRAC, MIN_BAND_LEN_PX))
    # Fallback: letter projection when the dark-tile pass can't find a grid.
    if not _squareish(row_runs, col_runs):
        lrr, lcc = detect_by_letters(lum, h, w)
        if _squareish(lrr, lcc):
            row_runs, col_runs = lrr, lcc
    N = min(len(row_runs), len(col_runs))
    return row_runs[:N], col_runs[:N], N


def extract_cell_arrays(img_arr, row_runs, col_runs):
    cells = []
    for r, (ry0, ry1, rlen) in enumerate(row_runs):
        for c, (cx0, cx1, clen) in enumerate(col_runs):
            iy = int(rlen * INSET_FRAC)
            ix = int(clen * INSET_FRAC)
            cells.append((r, c, img_arr[ry0 + iy:ry1 - iy + 1, cx0 + ix:cx1 - ix + 1]))
    return cells


def normalize_to_template(cell_arr, size=TEMPLATE_SIZE):
    """Find letter pixels, crop tight, scale to a fixed square (letterboxed),
    return a flat 0/1 array of length size*size."""
    if cell_arr.shape[2] == 4:
        cell_arr = cell_arr[:, :, :3]
    lum = cell_arr.mean(axis=2)
    binary = lum > LETTER_BRIGHTNESS_MIN
    ys, xs = np.where(binary)
    if len(ys) == 0:
        return None
    y0, y1 = ys.min(), ys.max() + 1
    x0, x1 = xs.min(), xs.max() + 1
    crop = binary[y0:y1, x0:x1]
    h, w = crop.shape
    if h == 0 or w == 0:
        return None
    aspect = w / h
    if aspect > 1:
        new_w, new_h = size, max(1, int(round(size / aspect)))
    else:
        new_h, new_w = size, max(1, int(round(size * aspect)))
    pil = Image.fromarray((crop.astype(np.uint8)) * 255)
    pil_resized = pil.resize((new_w, new_h), Image.LANCZOS)
    arr = np.array(pil_resized) > 128
    final = np.zeros((size, size), dtype=np.uint8)
    off_y = (size - new_h) // 2
    off_x = (size - new_w) // 2
    final[off_y:off_y + new_h, off_x:off_x + new_w] = arr.astype(np.uint8)
    return final.flatten().tolist()


def main():
    if len(sys.argv) < 3:
        print(__doc__, file=sys.stderr)
        return 2
    img_path = Path(sys.argv[1])
    label_str = sys.argv[2].strip()
    rows = label_str.split()
    labels = [list(r) for r in rows]
    N_expected = len(rows)
    for r in labels:
        if len(r) != N_expected:
            print(f"ABORT: non-square labels ({N_expected} rows, but a row has {len(r)} chars).", file=sys.stderr)
            return 2

    img = Image.open(img_path).convert("RGB")
    arr = np.array(img)
    row_runs, col_runs, N = detect_grid(arr)
    if N != N_expected:
        print(f"WARN: detected N={N} but labels imply N={N_expected}.", file=sys.stderr)
        N = min(N, N_expected)
        row_runs = row_runs[:N]
        col_runs = col_runs[:N]

    cells = extract_cell_arrays(arr, row_runs, col_runs)
    templates = {}
    for (r, c, cell), label_row in zip(
        [(r, c, cell) for r, c, cell in cells],
        # Repeat row labels across cells to align indices
        [labels[r][c] for r, c, _ in cells],
    ):
        pass  # placeholder; flat iteration below

    # Simple flat iteration over cells with labels
    for r in range(N):
        for c in range(N):
            idx = r * N + c
            cell = cells[idx][2]
            label = labels[r][c]
            tmpl = normalize_to_template(cell)
            if tmpl is None:
                print(f"WARN: no pixels for {label} at ({r},{c})", file=sys.stderr)
                continue
            # Keep first instance per letter (or update with average — first is simpler)
            if label not in templates:
                templates[label] = tmpl

    # Emit JS
    print("// Generated by make_templates.py — DO NOT EDIT BY HAND.")
    print("window.Boggle = window.Boggle || {};")
    print(f"window.Boggle.TEMPLATE_SIZE = {TEMPLATE_SIZE};")
    print("window.Boggle.TEMPLATES = {")
    for letter in sorted(templates.keys()):
        bits = templates[letter]
        # Pack as base64 to shrink? For 32x32 = 1024 bits = 128 bytes per template, fine as raw array.
        print(f'  "{letter}": [{",".join(str(b) for b in bits)}],')
    print("};")
    print(f"// Letters covered: {sorted(templates.keys())}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
