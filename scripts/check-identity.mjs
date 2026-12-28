// Checks docs/identity.html: it is up to date, opens offline, uses only token
// colours, token font sizes and the bundled typefaces, shows every screen at
// both sizes, and shows no component or state in a mock-up that the component
// gallery does not have.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { colours, list } from '../packages/design/build.mjs';
import { FONT_DIR, OUT, build } from './identity/build.mjs';
import { usedIcons } from './identity/kit.mjs';
import { iconsInUse } from './identity/page.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const lf = (s) => s.replace(/\r\n/g, '\n');

const want = build();
if (!existsSync(OUT) || lf(readFileSync(OUT, 'utf8')) !== want) problems.push('docs/identity.html is stale: run npm run build:identity');
const html = want;

// Without the embedded fonts and pictures, which are long runs of base64.
const lean = html.replace(/base64,[A-Za-z0-9+/=]+/g, 'base64,');

// 1. Opens offline: nothing is fetched.
for (const m of lean.matchAll(/(?:src|href)="([^"]*)"|url\(([^)]*)\)/g)) {
  const target = (m[1] ?? m[2]).replace(/^['"]|['"]$/g, '');
  if (!/^(#|data:)/.test(target)) problems.push(`the page points outside itself: ${target.slice(0, 60)}`);
}
if (/<link\b|@import|<iframe|<object|<embed/.test(lean)) problems.push('the page uses a link, import or frame');

// 2. Only token colours. The colour-blindness figure shows computed colours and is left out.
const allowed = new Set(colours().map((t) => t.value));
const noSim = lean.replace(/<!--sim-->[\s\S]*?<!--\/sim-->/g, '').replace(/href="#[^"]*"/g, '');
const strange = new Set();
for (const m of noSim.matchAll(/#([0-9A-Fa-f]{8}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{3,4})(?![0-9A-Za-z_-])/g)) if (!allowed.has(`#${m[1].toUpperCase()}`)) strange.add(m[0]);
for (const m of noSim.matchAll(/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]*\)/g)) strange.add(m[0]);
if (strange.size) problems.push(`colours that are not tokens: ${[...strange].slice(0, 8).join(', ')}`);

// 3. Only token font sizes and the two bundled families.
const css = lean.replace(/@font-face\{[^}]*\}/g, '');
for (const m of css.matchAll(/font-size:\s*([^;}"]+)/g)) if (!/^var\(--gk-font-size-[a-z]+\)$/.test(m[1].trim())) problems.push(`a font size that is not a token: ${m[0]}`);
for (const m of css.matchAll(/font-family:\s*([^;}"]+)/g)) if (!/^var\(--gk-font-family-(text|data)\)$/.test(m[1].trim())) problems.push(`a font family that is not a token: ${m[0]}`);
if (/[;{"\s]font:\s*[^;}]/.test(css)) problems.push('the font shorthand is used; set family, size and weight separately so sizes can be checked');
if (/\sfont-size="/.test(css)) problems.push('a font-size attribute is used; set the size in CSS with a token');
const uaFont = css.match(/<(pre|kbd|samp|tt|textarea|input|button|select)\b/);
if (uaFont) problems.push(`<${uaFont[1]}> brings the browser's own font`);

// 4. Every character can be drawn by both bundled typefaces.
const glyphs = new Set(JSON.parse(readFileSync(join(FONT_DIR, 'glyphs.json'), 'utf8')).codepoints);
const text = lean.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>|<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&quot;/g, '"');
const missing = new Set();
for (const ch of text) if (ch !== '\n' && ch !== '\t' && !glyphs.has(ch.codePointAt(0))) missing.add(`${ch} (U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')})`);
if (missing.size) problems.push(`characters the bundled typefaces cannot draw: ${[...missing].join(' ')}`);

// 5. Every screen of SPEC Appendix B step 3, at both sizes.
const SCREENS = ['welcome', 'first-run', 'import', 'check', 'report', 'brief', 'main-idle', 'main-working', 'main-waiting', 'main-ab', 'main-crash', 'main-limit', 'export', 'settings'];
for (const id of SCREENS) for (const size of ['compact', 'wide']) if (!html.includes(`id="${id}-${size}"`)) problems.push(`no mock-up of ${id} at the ${size} size`);

// 6. Every component and state in a mock-up is in the gallery.
const part = (from, to) => html.slice(html.indexOf(`id="${from}"`), to ? html.indexOf(`id="${to}"`) : undefined);
function inventory(chunk) {
  const found = new Set();
  for (const m of chunk.matchAll(/class="([^"]*)"/g)) {
    const names = m[1].split(/\s+/);
    for (const comp of names.filter((n) => n.startsWith('c-'))) {
      found.add(comp);
      for (const st of names.filter((n) => n.startsWith('is-'))) found.add(`${comp}.${st}`);
    }
    for (const sg of names.filter((n) => n.startsWith('sg-'))) found.add(sg);
  }
  return found;
}
const gallery = inventory(part('states', 'type') + part('components', 'motion'));
const used = inventory(part('mockups'));
const notShown = [...used].filter((x) => !gallery.has(x));
if (notShown.length) problems.push(`in a mock-up but not in the component gallery: ${notShown.join(', ')}`);

// 7. The signal colour appears only where the AI is working.
const SIGNAL = list.find((t) => t.path === 'color.signal.default').value;
const SIGNAL_MARKS = /\b(sg-now|c-bracket|tl-measure|tl-meas|g-now|g-tag|dt-now|is-ai)\b|class="[^"]*\bc-(act|card|tr|stage)\b[^"]*\bis-now\b/;
for (const id of SCREENS.filter((s) => s !== 'main-working')) {
  for (const size of ['compact', 'wide']) {
    const start = html.indexOf(`id="${id}-${size}"`);
    const end = html.indexOf('<div class="shot"', start);
    const chunk = html.slice(start, end === -1 ? html.indexOf('</main>') : end);
    const hit = chunk.match(SIGNAL_MARKS) ?? chunk.match(new RegExp(`--gk-color-signal-default|${SIGNAL}`, 'i'));
    if (hit) problems.push(`${id} (${size}) uses the signal colour (${hit[0].slice(0, 40)}), but the AI is not working there`);
  }
}

// 8. Icons: the ones in use are bundled, with the licence beside them.
const iconDir = join(root, 'packages/design/icons/lucide');
const bundled = readdirSync(iconDir);
if (!bundled.includes('LICENSE')) problems.push('packages/design/icons/lucide has no LICENSE');
if (!/lucide-static/.test(readFileSync(join(root, 'THIRD_PARTY.md'), 'utf8'))) problems.push('THIRD_PARTY.md does not list the icon set');
for (const name of usedIcons) if (!bundled.includes(`${name}.svg`)) problems.push(`icon ${name} is used but not bundled`);

for (const p of [...new Set(problems)].slice(0, 40)) console.log(`FAIL ${p}`);
console.log(`${problems.length ? 'FAIL' : 'ok'} identity page: up to date, loads nothing, ${allowed.size} token colours and ${list.filter((t) => t.path.startsWith('font.size')).length} font sizes only, ${SCREENS.length} screens at 2 sizes, ${used.size} components and states all in the gallery, ${iconsInUse} of ${bundled.length - 1} icons in use.`);
process.exit(problems.length ? 1 : 0);
