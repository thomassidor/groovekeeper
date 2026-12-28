// Builds docs/identity-directions.html: one file that opens in a browser with
// no internet. Fonts are inlined from docs/identity-directions/fonts/.
// Run: node scripts/directions/build.mjs

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { directions, fonts, page, pairs } from './data.mjs';
import { contrast } from '../lib/color.mjs';
import { mark } from './marks.mjs';
import { mockup, sign, stateWords } from './mockup.mjs';
import { mockCss, skinCss, pageCss } from './styles.mjs';
import { recommendation } from './recommendation.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const OUT = path.join(root, 'docs', 'identity-directions.html');
export const FONT_DIR = path.join(root, 'docs', 'identity-directions', 'fonts');

function fontFaces() {
  return fonts
    .map((font) => {
      const data = readFileSync(path.join(FONT_DIR, font.dir, font.file)).toString('base64');
      return `@font-face{font-family:'${font.family}';font-style:normal;font-weight:${font.weight};font-display:block;src:url(data:font/woff2;base64,${data}) format('woff2')}`;
    })
    .join('\n');
}

function tokenVars(d) {
  const t = d.tokens;
  const v = [
    ...Object.entries(t.ground).map(([k, c]) => `--g-${k}:${c}`),
    `--line:${t.line}`,
    `--outline:${t.outline}`,
    `--text:${t.text}`,
    `--muted:${t.muted}`,
    `--signal:${t.signal}`,
    `--on-signal:${t.onSignal}`,
    `--ok:${t.ok}`,
    `--warn:${t.warn}`,
    `--danger:${t.danger}`,
    `--focus:${t.focus}`,
    ...Object.entries(t.tracks).map(([k, c]) => `--tk-${k}:${c}`),
    ...Object.keys(t.tracks).map((k) => `--clip-${k}:color-mix(in srgb,var(--tk-${k}) 24%,var(--g-sunken))`),
  ];
  return `.dir-${d.id}{${v.join(';')}}`;
}

const letter = (d) => d.id.toUpperCase();

function tile(inner, box, label, paper = false) {
  return `<div class="tile"><div class="pad${paper ? ' is-paper' : ''}" style="width:${box}px;height:${box}px">${inner}</div><span class="lab">${label}</span></div>`;
}

function markBlock(d) {
  const two = { line: 'var(--text)', point: 'var(--signal)' };
  const one = { line: 'var(--text)', point: 'var(--text)' };
  const ink = { line: 'var(--p-ink)', point: 'var(--p-ink)' };
  const name = `The ${d.name} mark`;
  return `<div class="blk">
  <h3>The mark</h3>
  <div class="marks">
    ${tile(mark(d.id, { size: 256, ...two, title: `${name} at 256 pixels` }), 288, '256 px')}
    ${tile(mark(d.id, { size: 48, ...two, title: `${name} at 48 pixels` }), 80, '48 px')}
    ${tile(mark(d.id, { size: 16, ...two, title: `${name} at 16 pixels` }), 40, '16 px')}
  </div>
  <div class="small-row">
    ${tile(mark(d.id, { size: 16, ...one, title: `${name} at 16 pixels in one colour` }), 40, '16 px, one colour')}
    ${tile(mark(d.id, { size: 16, ...ink, title: `${name} at 16 pixels on a light ground` }), 40, '16 px, on light', true)}
    ${tile(mark(d.id, { size: 48, ...ink, title: `${name} at 48 pixels on a light ground` }), 80, '48 px, on light', true)}
    <div class="wordmark">${mark(d.id, { size: 40, ...two })}<span>Groovekeeper</span></div>
  </div>
  <p class="note">${d.markNote}</p>
</div>`;
}

const statusSign = {
  ok: '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.6 7.4l2.9 2.9L11.4 4" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
  warn: '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1.6l6 10.6H1z" fill="currentColor"/></svg>',
  danger: '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="2" y="2" width="10" height="10" fill="currentColor"/></svg>',
};

function colourBlock(d) {
  const t = d.tokens;
  const sw = (css, name, hex) => `<div><i style="background:var(${css})"></i><b>${name}</b><span>${hex}</span></div>`;
  const list = pairs(d).map((p) => ({ ...p, ratio: contrast(p.fg, p.bg) }));
  const lowest = (what) => list.filter((p) => (what === 'text') === (p.what === 'text')).reduce((a, b) => (a.ratio < b.ratio ? a : b));
  const lt = lowest('text');
  const ls = lowest('sign');
  return `<div class="blk">
  <h3>Colours</h3>
  <div class="sw-signal">The AI is working on this<span>${t.signal}</span></div>
  <div class="sw">
    ${sw('--g-base', 'Window', t.ground.base)}
    ${sw('--g-panel', 'Panel', t.ground.panel)}
    ${sw('--g-raised', 'Raised', t.ground.raised)}
    ${sw('--g-sunken', 'Lanes', t.ground.sunken)}
    ${sw('--text', 'Text', t.text)}
    ${sw('--muted', 'Quiet text', t.muted)}
    ${sw('--outline', 'Outline', t.outline)}
    ${sw('--line', 'Divider', t.line)}
  </div>
  <div class="status">
    <span style="color:var(--ok)">${statusSign.ok}Signed in</span>
    <span style="color:var(--warn)">${statusSign.warn}Tempo unsure</span>
    <span style="color:var(--danger)">${statusSign.danger}Clipping</span>
  </div>
  <div class="tk">${Object.keys(t.tracks).map((k) => `<i style="background:var(--tk-${k})" title="${k}"></i>`).join('')}</div>
  <p class="tk-cap">Track colours, a first seven. They stay duller than the signal, so the AI's work is always the brightest thing on screen. The full set of 12 or more, tested for colour blindness, comes with the system.</p>
  <p class="note">${list.length} colour pairs checked by script. Lowest for text: ${lt.ratio.toFixed(1)}:1 (needs 4.5). Lowest for signs and outlines: ${ls.ratio.toFixed(1)}:1 (needs 3).</p>
</div>`;
}

function typeBlock(d) {
  const { display, ui, num } = d.type;
  const same = display.family === ui.family;
  const numSame = num.family === ui.family;
  return `<div class="blk">
  <h3>Type</h3>
  <div class="spec">
    <div><p class="fam">${display.family}${same ? '' : ' \u00b7 names and titles'}</p><p class="d">Harbour Lights</p>${same ? '' : `<p class="use">${display.use}</p>`}</div>
    <div>${same ? '' : `<p class="fam">${ui.family}</p>`}<p class="u">Cutting 3 dB at 3.1 kHz, so the vocal is clear in the chorus. Kept: the bass is even between verse and chorus.</p><p class="use">${same ? display.use : ui.use}</p></div>
    <div><p class="fam">${numSame ? `${num.family}, figures of equal width` : num.family}</p><div class="n"><span>\u221217.4 LUFS</span><span>\u22121.1 dBTP</span><span>3,100 Hz</span><span>1:00.7</span></div>${num.use ? `<p class="use">${num.use}</p>` : ''}</div>
  </div>
  <p class="note">All under the SIL Open Font License 1.1, bundled in the repository.</p>
</div>`;
}

function stateBlock(d) {
  const states = ['now', 'changed', 'kept', 'reverted', 'waiting'];
  return `<div class="blk">
  <h3>What the AI did, as signs</h3>
  <div class="states">${states.map((s) => `<span class="is-${s}">${sign(d.id, s, 16)}${stateWords[s]}</span>`).join('')}</div>
  <p class="note">Only \u201cChanging now\u201d uses the bright colour. Every state is a shape and a word.</p>
  <p class="shape">${d.shape}</p>
</div>`;
}

function directionSection(d) {
  const li = (items) => items.map((s) => `<li>${s}</li>`).join('');
  return `
<section class="dir dir-${d.id}" id="dir-${d.id}" aria-labelledby="name-${d.id}">
  <div class="wrap">
    <p class="dir-k">Direction ${letter(d)} \u00b7 ${d.startingPoint}</p>
    <h2 class="dir-name" id="name-${d.id}">${d.name}</h2>
    <p class="dir-idea">${d.idea}</p>
    <p class="dir-mood">${d.mood}</p>
    <div class="blocks">
      ${markBlock(d)}
      ${colourBlock(d)}
      ${typeBlock(d)}
      ${stateBlock(d)}
    </div>
    <div class="mock-h">
      <h3>The main window during a mix</h3>
      <p>At 1280 \u00d7 800, the smallest window. The AI is cutting 3 dB at 3.1 kHz on the Guitars bus and measuring Chorus 1 to see whether the vocal got clearer.</p>
    </div>
  </div>
  <div class="mock-wrap">${mockup(d)}</div>
  <div class="wrap">
    <div class="two">
      <div><h3>For it</h3><ul>${li(d.strengths)}</ul></div>
      <div><h3>Against it</h3><ul>${li(d.risks)}</ul></div>
    </div>
  </div>
</section>`;
}

export function build() {
  const p = page.tokens;
  const pageVars = `:root{--p-ground:${p.ground};--p-card:${p.card};--p-line:${p.line};--p-outline:${p.outline};--p-text:${p.text};--p-muted:${p.muted};--p-paper:${p.paper};--p-ink:${p.ink}}`;
  const trio = directions
    .map(
      (d) =>
        `<a class="dir-${d.id}" href="#dir-${d.id}"><span class="t-mark">${mark(d.id, { size: 56, line: 'var(--text)', point: 'var(--signal)' })}<span><span class="t-k">${letter(d)} \u00b7 ${d.startingPoint}</span><br><span class="t-name">${d.name}</span></span></span><span class="t-idea">${d.idea}</span></a>`,
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Groovekeeper identity directions</title>
<style>
${fontFaces()}
${pageVars}
${directions.map(tokenVars).join('\n')}
${pageCss}
${mockCss}
${skinCss}
</style>
<noscript><style>.mock-wrap{overflow-x:auto}</style></noscript>
</head>
<body>
<header class="pg-head">
  <div class="wrap">
    <p class="kicker">Groovekeeper \u00b7 M1, step 1 \u00b7 28 December 2026</p>
    <h1>Three directions for how Groovekeeper looks</h1>
    <p class="lead">Each is one idea, with the mark, colours, type and main window that follow from it. Choose one. Nothing else in M1 starts before you do.</p>
    <p class="lead">You can also ask for a mix, such as one direction's mark with another's colours. My recommendation is <a href="#recommendation">at the end</a>.</p>
    <nav class="trio" aria-label="The three directions">${trio}</nav>
    <div class="rules">
      <h2>What all three keep</h2>
      <ul>
        <li><b>One bright colour, one meaning.</b> It marks what the AI is working on now, and nothing else.</li>
        <li><b>A sign and a word for every state.</b> Colour is never the only clue.</li>
        <li><b>Nothing looks draggable.</b> Levels and curves are bars, lines and numbers, with no knobs or handles.</li>
        <li><b>The music is the brightest thing.</b> Panels stay quiet. Tracks keep their colours.</li>
        <li><b>Dark only, for now.</b> Colours are named by their job, so a light theme can follow.</li>
        <li><b>The same scene three times.</b> A made-up song, \u201cHarbour Lights\u201d: 14 tracks, part-way through the mix.</li>
      </ul>
    </div>
  </div>
</header>
${directions.map(directionSection).join('\n')}
${recommendation(directions)}
<script>
(function(){function fit(){var w=document.querySelectorAll('.mock-wrap');for(var i=0;i<w.length;i++){var s=Math.min(1,w[i].clientWidth/1280);w[i].firstElementChild.style.setProperty('--s',s);w[i].style.height=800*s+'px'}}fit();addEventListener('resize',fit)})();
</script>
</body>
</html>
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const html = build();
  writeFileSync(OUT, html);
  console.log(`Wrote ${path.relative(root, OUT)} (${Math.round(html.length / 1024)} KB)`);
}
