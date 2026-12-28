// Checks the brand files: they match what scripts/brand/build.mjs draws, the
// pictures open at the sizes they claim, the mark holds at 16 px and in one
// colour, and it has enough contrast on dark and on light grounds.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tokens } from '../packages/design/build.mjs';
import { ICNS_TYPES, ICO_SIZES, LINUX_SIZES, OUT, files } from './brand/build.mjs';
import { fit, appIcon, WORD } from './brand/art.mjs';
import { contrast, toHex } from './lib/color.mjs';
import { decodePng, readIcns, readIco, unpackRuns } from './lib/png.mjs';
import { createHash } from 'node:crypto';

const problems = [];
const c = tokens.color;
const lf = (s) => s.replace(/\r\n/g, '\n');
const colourSet = new Set(Object.values(c).flatMap((g) => Object.values(g)));

const all = files();
for (const [name, want] of all) {
  const path = join(OUT, name);
  if (!existsSync(path)) {
    problems.push(`${name} is missing: run npm run build:brand`);
    continue;
  }
  const have = readFileSync(path);
  const same = typeof want === 'string' ? lf(have.toString('utf8')) === want : have.equals(want);
  if (!same) problems.push(`${name} is stale: run npm run build:brand`);
  if (typeof want === 'string') {
    if (/<text|<image|<script|href=|url\(|@import|<style/.test(want)) problems.push(`${name} must be plain shapes: no text, pictures, links or styles`);
    for (const hex of want.match(/#[0-9A-Fa-f]{6}\b/g) ?? []) if (!colourSet.has(hex.toUpperCase())) problems.push(`${name} uses ${hex}, which is not a token`);
  }
}

// Pictures open and have the size in their name.
for (const s of LINUX_SIZES) {
  const img = decodePng(readFileSync(join(OUT, `app-icon/png/groovekeeper-${s}.png`)));
  if (img.width !== s || img.height !== s) problems.push(`groovekeeper-${s}.png is ${img.width} x ${img.height}`);
}
const ico = readIco(readFileSync(join(OUT, 'app-icon/groovekeeper.ico')));
if (ico.map((e) => e.size).join() !== ICO_SIZES.join()) problems.push(`the .ico holds sizes ${ico.map((e) => e.size)}, expected ${ICO_SIZES}`);
if (!ico.at(-1).png) problems.push('the 256 px picture in the .ico must be a PNG');
const icns = readIcns(readFileSync(join(OUT, 'app-icon/groovekeeper.icns')));
if (icns.map((e) => e.type).join() !== ICNS_TYPES.map((t) => t[0]).join()) problems.push(`the .icns holds ${icns.map((e) => e.type)}`);
for (const [type, size] of ICNS_TYPES) {
  const body = icns.find((e) => e.type === type)?.body;
  if (!body) continue;
  if (type === 'ic04' || type === 'ic05') {
    // Unpack the four channels again and compare with the drawing.
    const want = appIcon('mac', size);
    const planes = unpackRuns(body.subarray(4), size * size * 4);
    let same = body.toString('latin1', 0, 4) === 'ARGB' && planes.length === size * size * 4;
    for (let i = 0; same && i < size * size; i++) for (const [p, o] of [[0, 3], [1, 0], [2, 1], [3, 2]]) if (planes[p * size * size + i] !== want.data[i * 4 + o]) same = false;
    if (!same) problems.push(`${type} in the .icns does not unpack to the ${size} px drawing`);
  } else {
    const img = decodePng(body);
    if (img.width !== size) problems.push(`${type} in the .icns is ${img.width} px, expected ${size}`);
  }
}

// At 16 px: nine whole-pixel squares, gaps of at least a pixel, the late one
// shifted by at least a pixel. That shift is what makes the mark work in one colour.
const f16 = fit(16);
if (f16.s < 3 || f16.g < 1 || f16.d < 1) problems.push('at 16 px the squares, gaps or the late shift are under a pixel');
const img16 = appIcon('flat', 16);
const count = {};
for (let i = 0; i < 256; i++) {
  const hex = toHex([...img16.data.slice(i * 4, i * 4 + 3)]);
  count[hex] = (count[hex] ?? 0) + 1;
}
if (count[c.signal.default] !== f16.s ** 2 || count[c.text.primary] !== 8 * f16.s ** 2 || Object.keys(count).length !== 3) problems.push(`the 16 px icon is not three flat colours in whole pixels: ${JSON.stringify(count)}`);
const lateRow = f16.rects.filter((q) => q.y === f16.rects[4].y).map((q) => q.x);
if (lateRow[2] - lateRow[1] - f16.s <= f16.g) problems.push('at 16 px the late square is not further away than the others');

// Contrast of the mark against its grounds (signs need 3 : 1).
const pairs = [
  ['squares on the dark ground', c.text.primary, c.ground.base],
  ['late square on the dark ground', c.signal.default, c.ground.base],
  ['one-colour mark on the light ground', c.text.onLight, c.light.ground],
  ['tile on the light ground', c.ground.base, c.light.ground],
  ['quiet mark on the dark ground', c.text.muted, c.ground.base],
];
for (const [what, a, b] of pairs) if (contrast(a, b) < 3) problems.push(`${what}: ${contrast(a, b).toFixed(2)}, needs 3`);

// The wordmark was drawn from the bundled font file.
const font = readFileSync(join(OUT, '../../packages/design/fonts/space-grotesk', WORD.sourceFile));
if (createHash('sha256').update(font).digest('hex') !== WORD.sourceSha256) problems.push('wordmark.json was made from a different font file than the bundled one: run scripts/brand/wordmark.py again');

for (const p of problems) console.log(`FAIL ${p}`);
console.log(`${problems.length ? 'FAIL' : 'ok'} brand: ${all.length} files up to date, .ico ${ICO_SIZES.length} sizes, .icns ${ICNS_TYPES.length} sizes, mark holds at 16 px and in one colour.`);
process.exit(problems.length ? 1 : 0);
