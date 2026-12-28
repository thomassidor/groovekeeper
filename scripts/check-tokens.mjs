// Checks the tokens package: the generated files match tokens.json, the
// TypeScript file loads, every token says what it is for, and the fonts the
// tokens name are in the package with their licences.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CSS_OUT, TS_OUT, css, list, tokens, ts } from '../packages/design/build.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const lf = (s) => s.replace(/\r\n/g, '\n');
const problems = [];

for (const [file, want] of [[CSS_OUT, css()], [TS_OUT, ts()]]) {
  if (!existsSync(file) || lf(readFileSync(file, 'utf8')) !== want) problems.push(`${file} is stale: run npm run build:tokens`);
}

for (const t of list) {
  if (!t.use) problems.push(`${t.path} does not say what it is for`);
  if (t.path.startsWith('color.') && !/^#[0-9A-F]{6}$/.test(t.value)) problems.push(`${t.path} is not a six-digit colour: ${t.value}`);
}
if (tokens.radius.none !== 0 || Object.keys(tokens.radius).length !== 1) problems.push('radius: corners are square, there is one radius and it is 0');

// Node can load TypeScript by removing the types from 22.18 on; older versions skip this.
let loaded = 'not loaded (this Node cannot)';
if (process.features.typescript) {
  const m = await import(pathToFileURL(TS_OUT).href);
  if (JSON.stringify(m.tokens) !== JSON.stringify(tokens)) problems.push('tokens.ts does not hold the same values as tokens.json');
  loaded = 'loads';
}

const fontDir = join(root, 'packages/design/fonts');
const third = readFileSync(join(root, 'THIRD_PARTY.md'), 'utf8');
let fontFiles = 0;
for (const family of readdirSync(fontDir).filter((x) => !x.includes('.'))) {
  const files = readdirSync(join(fontDir, family));
  if (!files.includes('OFL.txt')) problems.push(`fonts/${family} has no OFL.txt`);
  for (const f of files.filter((x) => x.endsWith('.woff2'))) {
    fontFiles++;
    if (!third.includes(f)) problems.push(`THIRD_PARTY.md does not list ${f}`);
  }
}
for (const [role, stack] of Object.entries(tokens.font.family)) {
  const first = stack.split(',')[0].replace(/'/g, '').trim();
  if (!existsSync(join(fontDir, first.toLowerCase().replace(/ /g, '-')))) problems.push(`font.family.${role} names ${first}, which is not in packages/design/fonts`);
}

for (const p of problems) console.log(`FAIL ${p}`);
console.log(`${problems.length ? 'FAIL' : 'ok'} tokens: ${list.length} tokens, generated files up to date, tokens.ts ${loaded}, ${fontFiles} font files with licences.`);
process.exit(problems.length ? 1 : 0);
