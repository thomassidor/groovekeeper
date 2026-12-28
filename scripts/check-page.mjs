// Checks docs/identity-directions.html, the page of identity directions:
//   1. it is what the generator writes now (nobody edited it by hand)
//   2. it loads nothing from the network
//   3. it uses no colour outside the declared tokens
//   4. it shows no character the bundled fonts lack (so no other font is shown)
//   5. every bundled font has its licence beside it and an entry in THIRD_PARTY.md
//   6. each direction has what SPEC Appendix B asks for
// Run: node scripts/check-page.mjs

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { build, OUT, FONT_DIR } from './directions/build.mjs';
import { directions, fonts, page } from './directions/data.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const fail = (msg) => problems.push(msg);
const lf = (s) => s.replace(/\r\n/g, '\n');

// 1. Up to date.
if (!existsSync(OUT)) {
  fail('docs/identity-directions.html is missing. Run: npm run build:directions');
} else if (lf(readFileSync(OUT, 'utf8')) !== lf(build())) {
  fail('docs/identity-directions.html differs from what the generator writes. Run: npm run build:directions');
}
const html = build();

// 2. Nothing from the network. Fonts are data: URLs; links within the page are fine.
const withoutData = html.replace(/url\(data:[^)]*\)/g, 'url()');
for (const [pattern, what] of [
  [/\b(?:src|href|action|poster|srcset)\s*=\s*["']?\s*(?:https?:)?\/\//i, 'an attribute that points at another site'],
  [/url\(\s*["']?(?!\))/i, 'a url() that is not inlined data'],
  [/@import/i, 'an @import'],
  [/<link\b/i, 'a <link> element'],
  [/<(?:iframe|object|embed|img|video|audio|source)\b/i, 'an element that loads a file'],
]) {
  const m = pattern.exec(withoutData);
  if (m) fail(`The page has ${what}: "${withoutData.slice(m.index, m.index + 70).replace(/\s+/g, ' ')}"`);
}

// 3. Only token colours.
const flatten = (o) => Object.values(o).flatMap((v) => (typeof v === 'string' ? [v] : flatten(v)));
const allowed = new Set([...flatten(page.tokens), ...directions.flatMap((d) => flatten(d.tokens))].map((c) => c.toUpperCase()));
const css = withoutData;
for (const m of css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
  if (!allowed.has(m[0].toUpperCase())) fail(`Colour ${m[0]} is not a token (near "${css.slice(Math.max(0, m.index - 40), m.index).replace(/\s+/g, ' ')}")`);
}
for (const m of css.matchAll(/\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/g)) {
  fail(`Colour written as ${m[0]}...) instead of a token (near "${css.slice(Math.max(0, m.index - 40), m.index).replace(/\s+/g, ' ')}")`);
}

// 4. Only characters in the fonts' latin subset (the unicode-range the subsets were cut to).
const latin = [[0x20, 0x7e], [0xa0, 0xff], [0x131, 0x131], [0x152, 0x153], [0x2bb, 0x2bc], [0x2c6, 0x2c6], [0x2da, 0x2da], [0x2dc, 0x2dc], [0x2000, 0x206f], [0x20ac, 0x20ac], [0x2122, 0x2122], [0x2191, 0x2191], [0x2193, 0x2193], [0x2212, 0x2212], [0x2215, 0x2215]];
const text = html
  .replace(/<style[\s\S]*?<\/style>/g, '')
  .replace(/<script[\s\S]*?<\/script>/g, '')
  .replace(/<[^>]*>/g, ' ');
const strange = new Set();
for (const ch of text) {
  const cp = ch.codePointAt(0);
  if (cp === 0x0a || cp === 0x09) continue;
  if (!latin.some(([a, b]) => cp >= a && cp <= b)) strange.add(`${ch} (U+${cp.toString(16).toUpperCase().padStart(4, '0')})`);
}
if (strange.size) fail(`Characters the bundled fonts don't have, which a browser would draw in some other font: ${[...strange].join(', ')}`);

// 5. Fonts: file, licence, entry in THIRD_PARTY.md, and no family used that isn't bundled.
const thirdParty = readFileSync(path.join(root, 'THIRD_PARTY.md'), 'utf8');
for (const font of fonts) {
  const file = path.join(FONT_DIR, font.dir, font.file);
  if (!existsSync(file)) fail(`Font file missing: ${font.dir}/${font.file}`);
  if (!existsSync(path.join(FONT_DIR, font.dir, 'OFL.txt'))) fail(`No licence file beside ${font.dir}/${font.file}`);
  if (!thirdParty.includes(`${font.dir}/${font.file}`)) fail(`THIRD_PARTY.md does not list ${font.dir}/${font.file}`);
}
// Elements a browser draws in a font of its own choosing unless told otherwise.
const ownFont = /<(pre|kbd|samp|tt|textarea|input|button|select)\b/i.exec(html);
if (ownFont) fail(`<${ownFont[1]}> is drawn in the browser's own font, which is not bundled`);
if (/<code\b/.test(html) && !/code\{font:inherit/.test(html)) fail('<code> must inherit its font, or the browser picks an unbundled one');
const bundled = new Set(fonts.map((x) => x.family));
const generic = new Set(['serif', 'sans-serif', 'monospace', 'inherit']);
for (const m of html.matchAll(/font(?:-family)?\s*:[^;}]*?((?:'[^']+'|[a-z-]+)(?:\s*,\s*(?:'[^']+'|[a-z-]+))*)\s*[;}]/g)) {
  for (const raw of m[1].split(',')) {
    const name = raw.trim().replace(/^'|'$/g, '');
    if (raw.trim().startsWith("'") && !bundled.has(name)) fail(`Font family '${name}' is used but not bundled`);
    if (!raw.trim().startsWith("'") && !generic.has(name) && !/^var\b/.test(name)) continue;
  }
}

// 6. What each direction must show (SPEC Appendix B, step 1).
if (directions.length < 2 || directions.length > 3) fail(`Appendix B asks for two or three directions, found ${directions.length}`);
for (const d of directions) {
  const start = html.indexOf(`id="dir-${d.id}"`);
  const end = html.indexOf('</section>', start);
  const part = html.slice(start, end);
  if (start < 0) {
    fail(`Direction ${d.id} has no section`);
    continue;
  }
  if (!d.idea || d.idea.split(/[.!?]\s/).length > 1) fail(`Direction ${d.id}: the idea must be one sentence`);
  for (const size of [16, 48, 256]) {
    if (!new RegExp(`class="mark" width="${size}" height="${size}"`).test(part)) fail(`Direction ${d.id}: no mark at ${size} px`);
  }
  if (!part.includes('class="mock dir-')) fail(`Direction ${d.id}: no mock-up of the main window`);
  for (const role of ['display', 'ui', 'num']) {
    if (!bundled.has(d.type[role].family)) fail(`Direction ${d.id}: typeface ${d.type[role].family} is not bundled`);
  }
  for (const word of ['Changing now', 'Kept', 'Reverted', 'Waiting for approval']) {
    if (!part.includes(word)) fail(`Direction ${d.id}: the state "${word}" is not shown`);
  }
}
if (!html.includes('id="recommendation"')) fail('The page has no recommendation');

if (problems.length) {
  console.log(`FAIL page: ${problems.length} problem${problems.length > 1 ? 's' : ''}`);
  for (const p of [...new Set(problems)].slice(0, 40)) console.log(`  ${p}`);
  process.exit(1);
}
console.log(`ok   page: up to date, loads nothing, ${allowed.size} token colours only, ${fonts.length} font files with licences, ${directions.length} directions complete`);
