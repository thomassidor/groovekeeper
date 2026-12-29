// Builds docs/identity.html: one file that opens offline, with the fonts inside it.
//
//   node scripts/identity/build.mjs
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { css as tokenCss } from '../../packages/design/build.mjs';
import { smallMarkSvg } from '../brand/art.mjs';
import { STATES, iconInner, kitCss, signInner, tk } from './kit.mjs';
import { mainCss } from './main.mjs';
import { page, pageCss } from './page.mjs';
import { lockup as pageLockup, screensCss } from './screens.mjs';
import { timelineCss, timelineDefs } from './timeline.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
export const OUT = join(root, 'docs/identity.html');
export const FONT_DIR = join(root, 'packages/design/fonts');
export const FONTS = [
  { family: 'Space Grotesk', file: 'space-grotesk/space-grotesk-latin-wght-normal.woff2', weight: '300 700' },
  { family: 'Space Mono', file: 'space-mono/space-mono-latin-400-normal.woff2', weight: '400' },
  { family: 'Space Mono', file: 'space-mono/space-mono-latin-700-normal.woff2', weight: '700' },
];

const fontFaces = () =>
  FONTS.map((f) => `@font-face{font-family:'${f.family}';font-style:normal;font-weight:${f.weight};font-display:block;src:url(data:font/woff2;base64,${readFileSync(join(FONT_DIR, f.file)).toString('base64')}) format('woff2')}`).join('\n');

// Fits each mock-up to the width it has, and shows one alone at full size for #only=its-id.
const script = `(function(){
var shown=null;
function solo(id){if(shown){shown.ph.parentNode.replaceChild(shown.el,shown.ph);shown.box.remove();document.body.classList.remove('solo');shown=null}var el=id&&document.getElementById(id);if(!el)return false;var ph=document.createComment('solo');el.parentNode.replaceChild(ph,el);var box=document.createElement('div');box.id='solo';box.appendChild(el);document.body.appendChild(box);document.body.classList.add('solo');shown={el:el,ph:ph,box:box};return true}
window.gkOnly=solo;
var only=(location.hash.match(/^#only=(.+)$/)||[])[1];
addEventListener('hashchange',function(){if(only||/^#only=/.test(location.hash))location.reload()});
if(only&&solo(only))return;
function fit(){document.querySelectorAll('.shot-fit').forEach(function(f){var w=Number(f.style.getPropertyValue('--w'));var room=f.parentElement.clientWidth-parseFloat(getComputedStyle(f.parentElement).paddingLeft)*2-2;f.style.setProperty('--s',Math.min(1,room/w))})}
fit();addEventListener('resize',fit)})();`;

export function build() {
  const body = page();
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Groovekeeper \u00b7 identity and design system</title>
<style>
${fontFaces()}
${tokenCss()}
${kitCss}
${timelineCss}
${mainCss}
${screensCss}
${pageCss}
</style>
</head>
<body>
${timelineDefs('compact')}${timelineDefs('wide')}
${body}
<script>${script}</script>
</body>
</html>
`;
}

// ---------------------------------------------------------------- for the app
//
// The app's window is built from the same parts as the drawings. Two files carry them over, both written here and
// committed, and `npm run check` fails when they are stale:
//
//   packages/design/components.css   the styles of every component and of the window's panels
//   packages/design/src/icons.ts     what is inside each bundled icon and each AI state sign
export const COMPONENTS_CSS = join(root, 'packages/design/components.css');
export const ICONS_TS = join(root, 'packages/design/src/icons.ts');

// Of the page's own styles, the few that lay out the gallery: the app shows the same gallery, from its React parts.
const galleryCss = () => pageCss.match(/[^{}]+\{[^{}]*\}/g).filter((rule) => /^\s*\.doc-(cell|comp|clipdemo)/.test(rule)).map((rule) => rule.trim()).join('\n');

// The drawings show "hover" and "focus" as states of their own (is-hover, is-focus), since a drawing has no pointer
// and no keyboard. In the app the same rules answer to both: each such rule is written once more for :hover (not
// for a part that is "not now", nor for a button that is switched on, which stays filled) and for :focus-visible.
// Whatever else can be reached with Tab gets the same outline: design.md, section 5, rule 6. A switch and a
// checkbox have theirs on the box.
function live(css) {
  return css
    .match(/[^{}]+\{[^{}]*\}/g)
    .filter((rule) => /\.is-(hover|focus)(?![a-z-])/.test(rule.slice(0, rule.indexOf('{'))))
    .map((rule) => {
      const at = rule.indexOf('{');
      return rule.slice(0, at).replace(/\.is-hover(?![a-z-])/g, ':hover:not(.is-disabled):not(.is-on)').replace(/\.is-focus(?![a-z-])/g, ':focus-visible').trim() + rule.slice(at);
    })
    .join('\n');
}

export function componentsCss() {
  const drawn = `${kitCss.trim()}\n${timelineCss.trim()}\n${mainCss.trim()}\n${screensCss.trim()}`;
  return `/* Written by scripts/identity/build.mjs from the same styles as docs/identity.html. Do not edit: change the
   scripts in scripts/identity and run npm run build:identity. Every value is a token (tokens.css). */
${drawn}
${galleryCss()}
/* The same, for the pointer and the keyboard */
${tk('.gk [tabindex]:focus-visible{outline:$thick solid $focus;outline-offset:2px}')}
${live(drawn)}
.gk .c-sw:focus-visible,.gk .c-check:focus-visible{outline:none}
/* A row of a table that opens something: it answers to the pointer as a thing to press does */
${tk('.c-table-row.is-press{cursor:pointer}.c-table-row.is-press:hover{background:$raised}')}
/* An input that is typed in: the box is the drawn one, and what is typed in it has no look of its own */
${tk('input.c-in-v,textarea.c-in-v{font:inherit;color:inherit;background:none;border:0;outline:0;padding:0;margin:0;resize:none;align-self:stretch}.c-in-v::placeholder{color:$muted;opacity:1}.c-in:focus-within{outline:$thick solid $focus;outline-offset:2px}')}
`;
}

// The mark at the size the top bar has it: where its nine squares sit, and which is the late one
function markSquares(tile) {
  const svg = smallMarkSvg(tile, { line: 'line', point: 'point' });
  const squares = [...svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="[\d.]+" fill="(line|point)"\/>/g)].map((m) => [Number(m[1]), Number(m[2]), m[4] === 'point']);
  if (squares.length !== 9 || squares.filter((q) => q[2]).length !== 1) throw new Error('The small mark is not nine squares with one late one.');
  return { tile, square: Number(/width="([\d.]+)" height="[\d.]+" fill/.exec(svg)[1]), squares };
}

// The lockup of the pages (scripts/identity/screens.mjs), taken apart so that a component can put it together again
function lockupParts() {
  const found = /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" class="lockup" width="([\d.]+)" height="([\d.]+)" viewBox="([\d. ]+)" role="img" aria-label="Groovekeeper">(.*)<\/svg>$/s.exec(pageLockup());
  if (!found) throw new Error('The lockup is not drawn as build.mjs expects it.');
  return { width: Number(found[1]), height: Number(found[2]), viewBox: found[3], inner: found[4] };
}

export function iconsModule() {
  const names = readdirSync(join(root, 'packages/design/icons/lucide')).filter((file) => file.endsWith('.svg')).map((file) => file.slice(0, -4)).sort();
  const entry = (name, inner) => `  ${JSON.stringify(name)}: ${JSON.stringify(inner)},`;
  return `// Written by scripts/identity/build.mjs from packages/design/icons. Do not edit: run npm run build:identity.
//
// What is inside each icon's <svg>. The icons are Lucide's (ISC, some MIT from Feather: see icons/lucide/LICENSE),
// with the rounded corners taken off their rectangles. The signs of the AI's states are our own.
export const icons = {
${names.map((name) => entry(name, iconInner(name))).join('\n')}
} as const;

export type IconName = keyof typeof icons;

/** The AI's states, each with the word that is always shown or spoken with its sign. */
export const stateWords = {
${Object.entries(STATES).map(([state, word]) => entry(state, word)).join('\n')}
} as const;

export type AiState = keyof typeof stateWords;

export const signs: Record<AiState, string> = {
${Object.keys(STATES).map((state) => entry(state, signInner(state))).join('\n')}
};

/** The mark as the top bar has it: the side of its picture and of a square, and each square's place. The third of each is whether it is the late one. */
export const mark: { tile: number; square: number; squares: ReadonlyArray<readonly [number, number, boolean]> } = ${JSON.stringify(markSquares(24))};

/** The mark and the name side by side, as the top of a page has them: its size, the box of its picture, and what is inside. */
export const lockup: { width: number; height: number; viewBox: string; inner: string } = ${JSON.stringify(lockupParts())};
`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const html = build();
  writeFileSync(OUT, html);
  console.log(`Wrote docs/identity.html: ${Math.round(html.length / 1024)} KB.`);
  mkdirSync(dirname(ICONS_TS), { recursive: true });
  writeFileSync(COMPONENTS_CSS, componentsCss());
  writeFileSync(ICONS_TS, iconsModule());
  console.log('Wrote packages/design/components.css and packages/design/src/icons.ts.');
}
