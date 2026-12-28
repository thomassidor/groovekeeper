// Builds tokens.css and tokens.ts from tokens.json, the one source.
//
//   node packages/design/build.mjs          write both files
//   import { tokens, list } from '...'      use the resolved values in other scripts
//
// No dependencies. The outputs are committed; `npm run check` fails when they are stale.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mix } from '../../scripts/lib/color.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const SOURCE = join(here, 'tokens.json');
export const CSS_OUT = join(here, 'tokens.css');
export const TS_OUT = join(here, 'tokens.ts');

const raw = JSON.parse(readFileSync(SOURCE, 'utf8'));
const isLeaf = (node) => node && typeof node === 'object' && ('value' in node || 'mix' in node);

function at(path) {
  const node = path.split('.').reduce((n, key) => n?.[key], raw);
  if (!isLeaf(node)) throw new Error(`tokens.json: nothing at ${path}`);
  return node;
}

function resolve(node, seen = []) {
  if ('mix' in node) {
    const [top, bottom, amount] = node.mix;
    return mix(resolve({ value: top }, seen), resolve({ value: bottom }, seen), amount);
  }
  const v = node.value;
  const ref = typeof v === 'string' && v.match(/^\{(.+)\}$/);
  if (!ref) return v;
  if (seen.includes(ref[1])) throw new Error(`tokens.json: ${ref[1]} points at itself`);
  return resolve(at(ref[1]), [...seen, ref[1]]);
}

// Units by group, for CSS. In TypeScript, sizes are plain numbers of pixels and
// durations plain numbers of milliseconds.
function unit(path) {
  if (/^(font\.size|space|radius|border|size|layout)\./.test(path)) return 'px';
  if (/^motion\.duration\./.test(path)) return 'ms';
  return '';
}

const kebab = (s) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
export const cssName = (path) => `--gk-${path.split('.').map(kebab).join('-')}`;

// Every token, in file order: { path, name, value, css, use, from }.
export const list = [];
function walk(node, path, out) {
  for (const [key, child] of Object.entries(node)) {
    if (path.length === 0 && key === 'about') continue;
    const p = [...path, key];
    if (isLeaf(child)) {
      const value = resolve(child);
      out[key] = value;
      const full = p.join('.');
      const from = 'mix' in child ? `${Math.round(child.mix[2] * 100)}% ${child.mix[0]} over ${child.mix[1]}` : typeof child.value === 'string' && /^\{/.test(child.value) ? child.value : '';
      list.push({ path: full, name: cssName(full), value, css: Array.isArray(value) ? null : `${value}${unit(full)}`, use: child.use ?? '', from });
    } else {
      out[key] = {};
      walk(child, p, out[key]);
    }
  }
  return out;
}
export const tokens = walk(raw, [], {});

export const group = (prefix) => list.filter((t) => t.path.startsWith(`${prefix}.`));
export const colours = () => group('color');
// `var(--gk-…)` for a token path; throws on a path that does not exist.
export function v(path) {
  if (!list.some((t) => t.path === path)) throw new Error(`No token ${path}`);
  return `var(${cssName(path)})`;
}

export function css() {
  let out = '/* Generated from tokens.json by packages/design/build.mjs. Do not edit. */\n:root {\n';
  let last = '';
  for (const t of list) {
    if (t.css === null) continue;
    const head = t.path.split('.').slice(0, 2).join('.');
    if (last && head !== last) out += '\n';
    last = head;
    out += `  ${t.name}: ${t.css};\n`;
  }
  return `${out}}\n`;
}

export function ts() {
  const lit = (value, depth) => {
    const pad = '  '.repeat(depth);
    if (Array.isArray(value)) return `[${value.join(', ')}]`;
    if (value && typeof value === 'object') {
      const rows = Object.entries(value).map(([k, x]) => `${pad}  ${/^[a-zA-Z_$][\w$]*$/.test(k) ? k : `'${k}'`}: ${lit(x, depth + 1)},`);
      return `{\n${rows.join('\n')}\n${pad}}`;
    }
    return typeof value === 'string' ? `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'` : String(value);
  };
  return [
    '// Generated from tokens.json by packages/design/build.mjs. Do not edit.',
    '// Sizes are pixels, durations are milliseconds.',
    '',
    `export const tokens = ${lit(tokens, 0)} as const;`,
    '',
    'export type Tokens = typeof tokens;',
    'export type TrackColour = keyof Tokens[\'color\'][\'track\'];',
    '',
    '// The CSS variable that carries a token, for example cssVar(\'color.signal.default\').',
    'export const cssVar = (path: string): string =>',
    "  `var(--gk-${path.split('.').map((part) => part.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)).join('-')})`;",
    '',
  ].join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(CSS_OUT, css());
  writeFileSync(TS_OUT, ts());
  console.log(`Wrote tokens.css and tokens.ts: ${list.length} tokens.`);
}
