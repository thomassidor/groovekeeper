// Builds docs/identity.html: one file that opens offline, with the fonts inside it.
//
//   node scripts/identity/build.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { css as tokenCss } from '../../packages/design/build.mjs';
import { kitCss } from './kit.mjs';
import { mainCss } from './main.mjs';
import { page, pageCss } from './page.mjs';
import { screensCss } from './screens.mjs';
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

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const html = build();
  writeFileSync(OUT, html);
  console.log(`Wrote docs/identity.html: ${Math.round(html.length / 1024)} KB.`);
}
