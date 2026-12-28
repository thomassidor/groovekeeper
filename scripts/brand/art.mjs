// The mark, the wordmark and the app icon, as numbers. Everything in
// assets/brand/ and every mark on the identity page is drawn from this file.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokens } from '../../packages/design/build.mjs';
import { parseHex } from '../lib/color.mjs';
import { canvas, fillRect } from '../lib/png.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const c = tokens.color;
const n = (v) => Number(v.toFixed(2));

// ---------------------------------------------------------------- the mark
//
// Nine squares on a 48-unit grid: three rows of three. Eight sit on the grid.
// The middle one of the right-hand column is held 5 units late, and is the only
// one that is lit.
export const MARK = { box: 48, square: 9, xs: [4, 17.5, 31], ys: [6, 19.5, 33], late: { col: 2, row: 1, shift: 5 }, corner: 1.5 };
// Clear space on every side, and the smallest sizes.
export const CLEAR = MARK.square;
export const MIN_SIZE = { mark: 16, lockup: 96 };

export function squares() {
  const out = [];
  MARK.ys.forEach((y, row) =>
    MARK.xs.forEach((x, col) => {
      const late = col === MARK.late.col && row === MARK.late.row;
      out.push({ x: late ? x + MARK.late.shift : x, y, late });
    }),
  );
  return out;
}

const PALETTE = {
  dark: { line: c.text.primary, point: c.signal.default },
  light: { line: c.text.onLight, point: c.text.onLight },
  mono: { line: 'currentColor', point: 'currentColor' },
};

function markShapes({ line, point, quiet = false, dx = 0, dy = 0 }) {
  const { square: s, corner: r } = MARK;
  return squares()
    .map((q) => {
      const x = n(q.x + dx);
      const y = n(q.y + dy);
      if (quiet && !q.late) return `<rect x="${x + 0.75}" y="${y + 0.75}" width="${s - 1.5}" height="${s - 1.5}" rx="${r - 0.75}" fill="none" stroke="${line}" stroke-width="1.5"/>`;
      return `<rect x="${x}" y="${y}" width="${s}" height="${s}" rx="${r}" fill="${q.late ? point : line}"/>`;
    })
    .join('');
}

// variant: dark (for dark grounds), light (one colour, for light grounds), mono
// (takes the text colour), quiet (outlines, takes the text colour), tile (on its own dark square).
// `line` and `point` override the colours, so a page can pass CSS variables.
export function markSvg({ variant = 'dark', size = 48, title = '', line, point, cls = 'mark' } = {}) {
  const base = PALETTE[variant === 'tile' ? 'dark' : variant === 'quiet' ? 'mono' : variant];
  const colours = { line: line ?? base.line, point: point ?? base.point };
  const tile = variant === 'tile' ? `<rect width="48" height="48" fill="${c.ground.base}"/>` : '';
  const label = title ? ` role="img" aria-label="${title}"` : ' aria-hidden="true"';
  return `<svg xmlns="http://www.w3.org/2000/svg" class="${cls}" width="${size}" height="${size}" viewBox="0 0 48 48"${label}>${tile}${markShapes({ ...colours, quiet: variant === 'quiet' })}</svg>`;
}

// ---------------------------------------------------------------- small sizes
//
// Under 96 px the squares are placed on whole pixels, so every edge is sharp.
// [square, gap, late shift] for a tile of at least that many pixels.
const FITS = [[13, 2, 1, 1], [16, 3, 1, 1], [20, 4, 1, 1], [22, 4, 2, 2], [32, 5, 3, 3], [40, 6, 4, 4], [48, 8, 4, 4], [64, 10, 6, 6]];

export function fit(tile) {
  let s, g, d, r = 0;
  if (tile >= 96) {
    const k = tile / MARK.box;
    s = Math.round(9 * k);
    g = Math.round(4.5 * k);
    d = Math.round(5 * k);
    r = Math.round(1.5 * k);
  } else {
    [, s, g, d] = FITS.filter((f) => f[0] <= tile).pop() ?? FITS[0];
  }
  const w = 3 * s + 2 * g + d;
  const h = 3 * s + 2 * g;
  const x0 = Math.floor((tile - w) / 2);
  const y0 = Math.floor((tile - h) / 2);
  const rects = [];
  for (let row = 0; row < 3; row++)
    for (let col = 0; col < 3; col++) {
      const late = col === MARK.late.col && row === MARK.late.row;
      rects.push({ x: x0 + col * (s + g) + (late ? d : 0), y: y0 + row * (s + g), late });
    }
  return { s, g, d, r, rects };
}

// The mark for 16 px, as an SVG on a 16-unit grid.
export function smallMarkSvg(tile = 16, { line = c.text.primary, point = c.signal.default, size = tile } = {}) {
  const f = fit(tile);
  const body = f.rects.map((q) => `<rect x="${q.x}" y="${q.y}" width="${f.s}" height="${f.s}" fill="${q.late ? point : line}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" class="mark" width="${size}" height="${size}" viewBox="0 0 ${tile} ${tile}" aria-hidden="true" shape-rendering="crispEdges">${body}</svg>`;
}

// ---------------------------------------------------------------- app icon
//
// flat: a square that fills the picture, for Windows and Linux.
// mac: the rounded square macOS expects, 824 of 1024 wide with a corner of 185.
export const MAC = { tile: 824 / 1024, corner: 185.4 / 824 };

export function appIcon(shape, size) {
  const img = canvas(size, size);
  const tile = shape === 'mac' ? Math.round(size * MAC.tile) : size;
  const off = Math.floor((size - tile) / 2);
  fillRect(img, off, off, tile, tile, shape === 'mac' ? tile * MAC.corner : 0, parseHex(c.ground.base));
  const f = fit(tile);
  for (const q of f.rects) fillRect(img, off + q.x, off + q.y, f.s, f.s, f.r, parseHex(q.late ? c.signal.default : c.text.primary));
  return img;
}

export function appIconSvg(shape = 'flat') {
  if (shape === 'flat') return markSvg({ variant: 'tile', size: 256, title: 'Groovekeeper', cls: 'app-icon' });
  const t = n(1024 * MAC.tile);
  const o = n((1024 - t) / 2);
  const k = n(t / 48);
  return `<svg xmlns="http://www.w3.org/2000/svg" class="app-icon" width="256" height="256" viewBox="0 0 1024 1024" role="img" aria-label="Groovekeeper"><rect x="${o}" y="${o}" width="${t}" height="${t}" rx="${n(t * MAC.corner)}" fill="${c.ground.base}"/><g transform="translate(${o} ${o}) scale(${k})">${markShapes(PALETTE.dark)}</g></svg>`;
}

// ---------------------------------------------------------------- wordmark
//
// "Groovekeeper" in Space Grotesk at weight 600, as outlines (see wordmark.py).
export const WORD = JSON.parse(readFileSync(join(here, 'wordmark.json'), 'utf8'));
// In the lockup, the capital G is as tall as two squares and the gap between them.
const CAP = MARK.square * 2 + 4.5;
const SCALE = CAP / WORD.capHeight;
export const WORD_SIZE = { width: n(WORD.advance * SCALE), cap: CAP, descent: n(-WORD.bottom * SCALE), over: n((WORD.top - WORD.capHeight) * SCALE) };

function wordPath(x, baseline, fill) {
  return `<path transform="translate(${n(x)} ${n(baseline)}) scale(${Number(SCALE.toFixed(5))})" fill="${fill}" d="${WORD.path}"/>`;
}

export function wordmarkSvg({ variant = 'dark', height = 32, fill } = {}) {
  const colour = fill ?? PALETTE[variant].line;
  const pad = 2;
  const w = n(WORD_SIZE.width + pad * 2);
  const h = n(WORD_SIZE.cap + WORD_SIZE.over + WORD_SIZE.descent + pad * 2);
  return `<svg xmlns="http://www.w3.org/2000/svg" class="wordmark" width="${n((height * w) / h)}" height="${height}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Groovekeeper">${wordPath(pad, pad + WORD_SIZE.over + WORD_SIZE.cap, colour)}</svg>`;
}

// Mark and wordmark side by side, with the clear space built in.
export function lockupSvg({ variant = 'dark', height = 48, line, point } = {}) {
  const base = PALETTE[variant];
  const colours = { line: line ?? base.line, point: point ?? base.point };
  const left = MARK.xs[0];
  const top = MARK.ys[0];
  const markW = MARK.xs[2] + MARK.late.shift + MARK.square - left; // 41
  const markH = MARK.ys[2] + MARK.square - top; // 36
  const gap = MARK.square * 1.5;
  const w = n(CLEAR + markW + gap + WORD_SIZE.width + CLEAR);
  const h = markH + CLEAR * 2;
  // The word's capitals sit on the bottom of the middle row plus half a gap: centred on the mark.
  const baseline = CLEAR + markH / 2 + WORD_SIZE.cap / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" class="lockup" width="${n((height * w) / h)}" height="${height}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Groovekeeper">${markShapes({ ...colours, dx: CLEAR - left, dy: CLEAR - top })}${wordPath(CLEAR + markW + gap, baseline, colours.line)}</svg>`;
}
