// Runtime SDF glyph atlas (TinySDF-style EDT) for the numerals painted on blocks and pickups.
/** Numerals, plus the four vault-treasure seals: gold 金, tiger 虎, seal 印, thunder 雷 (fills the 4x4 atlas). */
export const GLYPHS = '0123456789+×金虎印雷';
const CJK_FONT = '"Kaiti SC", "STKaiti", "KaiTi", "Songti SC", "PingFang SC", "Noto Serif CJK SC", "Noto Sans CJK SC", "Microsoft YaHei", serif';
export const ATLAS_COLS = 4;
const CELL = 96;
const RADIUS = 14;
const INF = 1e20;

function edt1d(f: Float64Array, d: Float64Array, v: Int32Array, z: Float64Array, n: number) {
  v[0] = 0; z[0] = -INF; z[1] = INF;
  for (let q = 1, k = 0; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
    k++; v[k] = q; z[k] = s; z[k + 1] = INF;
  }
  for (let q = 0, k = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

function edt(grid: Float64Array, w: number, h: number) {
  const n = Math.max(w, h);
  const f = new Float64Array(n), d = new Float64Array(n), z = new Float64Array(n + 1), v = new Int32Array(n);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    edt1d(f, d, v, z, h);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
    edt1d(f, d, v, z, w);
    for (let x = 0; x < w; x++) grid[y * w + x] = Math.sqrt(d[x]);
  }
}

export function buildGlyphAtlas(): { data: Uint8Array; size: number } {
  const size = CELL * ATLAS_COLS;
  const out = new Uint8Array(size * size);
  const cv = document.createElement('canvas');
  cv.width = CELL; cv.height = CELL;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  // numerals fill most of the cell (the quad is drawn condensed to 0.62 wide): bigger, bolder digits on phones
  const font = `800 ${Math.round(CELL * 0.8)}px Futura, "Avenir Next Condensed", "Avenir Next", "Helvetica Neue", Arial, sans-serif`;
  for (let g = 0; g < GLYPHS.length; g++) {
    ctx.clearRect(0, 0, CELL, CELL);
    ctx.fillStyle = '#fff';
    ctx.font = GLYPHS.charCodeAt(g) > 0x2e80 ? `700 ${Math.round(CELL * 0.6)}px ${CJK_FONT}` : font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(GLYPHS[g], CELL / 2, CELL / 2 + CELL * 0.04);
    const img = ctx.getImageData(0, 0, CELL, CELL).data;
    const outer = new Float64Array(CELL * CELL), inner = new Float64Array(CELL * CELL);
    for (let i = 0; i < CELL * CELL; i++) {
      const a = img[i * 4 + 3] / 255;
      outer[i] = a === 1 ? 0 : a === 0 ? INF : Math.pow(Math.max(0, 0.5 - a), 2);
      inner[i] = a === 1 ? INF : a === 0 ? 0 : Math.pow(Math.max(0, a - 0.5), 2);
    }
    edt(outer, CELL, CELL);
    edt(inner, CELL, CELL);
    const gx = (g % ATLAS_COLS) * CELL, gy = Math.floor(g / ATLAS_COLS) * CELL;
    for (let y = 0; y < CELL; y++) for (let x = 0; x < CELL; x++) {
      const i = y * CELL + x;
      const dist = 0.5 + (inner[i] - outer[i]) / (2 * RADIUS);
      out[(gy + y) * size + gx + x] = Math.max(0, Math.min(255, Math.round(dist * 255)));
    }
  }
  return { data: out, size };
}

export function glyphIndex(ch: string): number {
  const i = GLYPHS.indexOf(ch === 'x' ? '×' : ch);
  return i < 0 ? 0 : i;
}
