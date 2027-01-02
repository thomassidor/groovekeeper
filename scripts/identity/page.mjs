// The identity page: the mark, colours, type, layout, components, motion,
// icons, words, and a mock-up of every screen at both window sizes.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cssName, group, tokens } from '../../packages/design/build.mjs';
import { CLEAR, MARK, MIN_SIZE, appIcon, appIconSvg, lockupSvg, markSvg, smallMarkSvg, wordmarkSvg } from '../brand/art.mjs';
import { contrast, simulate, visions } from '../lib/color.mjs';
import { encodePng } from '../lib/png.mjs';
import { LIMITS, report as trackReport } from '../check-tracks.mjs';
import * as k from './kit.mjs';
import { eqGraph, mainWindow, scenes, spectrumGraph } from './main.mjs';
import * as sc from './screens.mjs';
import { tracks } from './song.mjs';
import { clipShapes, layout, timeline } from './timeline.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const { esc, tk, v } = k;
const c = tokens.color;
const M = '\u2212';

const sect = (id, kicker, title, lead, body) => `<section class="doc-sec" id="${id}"><div class="wrap"><p class="lab">${kicker}</p><h2>${title}</h2><p class="doc-lead">${lead}</p>${body}</div></section>`;
const fig = (body, caption, cls = '') => `<figure class="doc-fig ${cls}"><div class="doc-fig-body gk">${body}</div><figcaption>${caption}</figcaption></figure>`;
const rule = (items) => `<ul class="doc-rules">${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
const png = (img, size) => `<img class="px" width="${size}" height="${size}" alt="" src="data:image/png;base64,${encodePng(img).toString('base64')}">`;

// ---------------------------------------------------------------- 1. the mark

function markSection() {
  const dark = { line: v('text'), point: v('signal') };
  const sizes = [16, 24, 32].map((s) => `<div class="doc-cell">${smallMarkSvg(s, { ...dark, size: s })}<span class="lab">${s} px</span></div>`).join('') + [48, 96, 256].map((s) => `<div class="doc-cell">${markSvg({ size: s, ...dark })}<span class="lab">${s} px</span></div>`).join('');
  const variants = [
    ['On dark', `<div class="doc-plate">${markSvg({ size: 72, ...dark })}</div>`, 'The normal mark. Eight squares in the text colour, the late one in the signal colour.'],
    ['On light', `<div class="doc-plate is-light">${markSvg({ size: 72, line: v('onlight'), point: v('onlight') })}</div>`, 'One colour. The signal colour is too pale on a light ground, so the late square is told by its place alone.'],
    ['On its tile', `<div class="doc-plate is-light">${markSvg({ size: 72, variant: 'tile', ...dark }).replace(/fill="#[0-9A-F]{6}"/, `fill="${v('bg')}"`)}</div>`, 'When the ground is not ours to choose: a photograph, a store page, a dock.'],
    ['One colour', `<div class="doc-plate">${markSvg({ size: 72, line: v('text'), point: v('text') })}</div>`, 'For stamping, embossing, a single ink. Takes the colour of the text around it.'],
    ['Quiet', `<div class="doc-plate">${markSvg({ size: 72, variant: 'quiet', line: v('muted'), point: v('muted') })}</div>`, 'For an empty state or a watermark, at 32 px and above. Outlines, with only the late square filled.'],
  ].map(([name, art, text]) => `<div class="doc-card">${art}<b>${name}</b><p>${text}</p></div>`).join('');

  const u = MARK.square;
  const clear = `<svg class="doc-clear" width="264" height="264" viewBox="${-CLEAR - 1} ${-CLEAR - 1} ${48 + CLEAR * 2 + 2} ${48 + CLEAR * 2 + 2}" role="img" aria-label="The mark with its clear space: one square on every side."><rect class="cl-zone" x="${4 - CLEAR}" y="${6 - CLEAR}" width="${41 + CLEAR * 2}" height="${36 + CLEAR * 2}"/><rect class="cl-box" x="4" y="6" width="41" height="36"/>${markSvg({ ...dark }).replace(/^<svg[^>]*>|<\/svg>$/g, '')}<rect class="cl-unit" x="${4 - CLEAR}" y="6" width="${u}" height="${u}"/><rect class="cl-unit" x="4" y="${6 - CLEAR}" width="${u}" height="${u}"/></svg>`;

  const sheet = [16, 24, 32, 48].map((s) => `<div class="doc-cell">${png(appIcon('flat', s), s)}${png(appIcon('flat', s), s * (s <= 24 ? 8 : 4))}<span class="lab">${s} px \u00b7 shown ${s <= 24 ? 8 : 4}\u00d7</span></div>`).join('');
  const icons = `<div class="doc-cell"><span class="doc-icon">${appIconSvg('mac').replace('width="256" height="256"', 'width="128" height="128"').replace(/fill="#0E0F11"/, `fill="${v('bg')}"`).replace(/#F2F4F5/g, v('text')).replace(/#C8F23A/g, v('signal'))}</span><span class="lab">macOS \u00b7 rounded square, 824 of 1024</span></div><div class="doc-cell"><span class="doc-icon">${markSvg({ size: 104, variant: 'tile', ...dark }).replace(/fill="#[0-9A-F]{6}"/, `fill="${v('bg')}"`)}</span><span class="lab">Windows and Linux \u00b7 square, full size</span></div><div class="doc-cell">${png(appIcon('mac', 32), 32)}${png(appIcon('mac', 16), 16)}${png(appIcon('flat', 32), 32)}${png(appIcon('flat', 16), 16)}<span class="lab">32 and 16 px, as shipped</span></div>`;

  return sect(
    'mark',
    '1 \u00b7 Mark',
    'A grid, and one beat held late',
    'Nine squares in three rows. Eight sit on the grid. The middle one of the last column arrives late, and it is the only one that is lit. That is the whole idea of Offbeat: everything is on the grid except the one bright thing, and the bright thing is whatever the AI is moving.',
    `<div class="doc-grid5">${variants}</div>
    <h3>Sizes</h3>
    ${fig(`<div class="doc-rowcells">${sizes}</div>`, `From 48 px up, the mark is drawn from its 48-unit grid. Under that, the squares are placed on whole pixels so every edge is sharp. Smallest size: ${MIN_SIZE.mark} px. Under ${MIN_SIZE.lockup} px wide, use the mark without the wordmark.`)}
    <h3>At 16 px, and as an app icon</h3>
    ${fig(`<div class="doc-rowcells is-top">${sheet}</div>`, 'The real icon pictures, each at its own size and enlarged. At 16 px the squares are 3 px, the gaps 1 px, and the late square sits 1 px further out: enough to read as "one is off the grid", also in one colour.', 'is-light')}
    ${fig(`<div class="doc-rowcells">${icons}</div>`, 'macOS gets the rounded square its icons use. Windows and Linux get a square that fills the picture. Files: <code>assets/brand/app-icon/</code> (.icns, .ico, PNG from 16 to 512, SVG).', 'is-light')}
    <h3>Clear space, wordmark, lockup</h3>
    <div class="doc-two">${fig(clear, `Keep one square (${u} of the mark\u2019s 48 units) clear on every side. Nothing else enters the outlined zone.`)}
    ${fig(`<div class="doc-stackcells">${lockupSvg({ height: 54, ...dark })}${wordmarkSvg({ height: 30, fill: v('text') })}<div class="doc-plate is-light is-wide">${lockupSvg({ height: 54, line: v('onlight'), point: v('onlight') })}</div></div>`, 'The wordmark is "Groovekeeper" in Space Grotesk at weight 600, as outlines, one word with one capital. In the lockup its capital G is as tall as two squares and the gap between them.')}</div>
    ${rule(['Do not recolour the late square with anything but the signal colour or the one colour of the mark.', 'Do not move the late square, light another square, or add a tenth.', 'Do not stretch, rotate, outline or shadow the mark, and do not put it on a busy picture without its tile.', 'The mark\u2019s squares keep their slightly softened corners. Nothing else in the system has a rounded corner.'])}`,
  );
}

// ---------------------------------------------------------------- 2. colour

function swatches(prefix, { showContrast = true } = {}) {
  return `<div class="doc-sw">${group(prefix)
    .map((t) => {
      const light = contrast(t.value, c.ground.base) < 3;
      return `<div class="doc-sw-row"><i class="${light ? 'is-edge' : ''}" style="background:var(${t.name})"></i><span class="num">${t.path.replace(/^color\./, '')}</span><span class="num mut">${t.value}</span><span class="mut">${esc(t.use)}</span>${showContrast ? `<span class="num mut">${contrast(t.value, c.ground.base).toFixed(1)}</span>` : ''}</div>`;
    })
    .join('')}</div>`;
}

function trackSection() {
  const names = Object.keys(c.track);
  const rows = visions
    .map((vision) => `<div class="doc-cvd-row"><span class="lab">${vision === 'normal' ? 'Normal sight' : vision}</span>${names.map((n) => `<i style="background:${simulate(c.track[n], vision)}"></i>`).join('')}</div>`)
    .join('');
  const rep = trackReport().filter((r) => r.what === 'track colours');
  const strip = names.map((n) => `<div class="tk-${n} doc-clip"><svg width="74" height="36" viewBox="0 0 74 36" aria-hidden="true">${clipShapes({ ...tracks.find((t) => t.id === 'bass'), colour: n }, 0.5, 73.5, 0, 36, 4)}</svg><span class="num">${n}</span></div>`).join('');
  return `<h3>Track colours</h3>
  <p>Twelve colours and a neutral, found by a seeded search (<code>scripts/tracks/find.mjs</code>) for the set that stays furthest apart for normal sight and for the three kinds of colour blindness at once. All are duller and darker than the signal colour, so nothing in the music can be taken for the AI. A colour from Ableton is matched to the nearest of the twelve; a grey becomes the neutral. A track without a colour of its own is shown in the colour of what it is: everything of the drum kit one colour, the bass another.</p>
  ${fig(`<div class="doc-clips">${strip}</div>`, 'Each colour as a clip: the body is 24% of the colour over the lane, the waveform is the colour itself, drawn in steps.')}
  ${fig(`<!--sim--><div class="doc-cvd">${rows}</div><!--/sim-->`, `The same thirteen colours as seen with each kind of colour blindness (simulated after Machado, Oliveira and Fernandes, 2009). Closest pair, as a distance in OKLab where about 0.02 can just be seen: ${rep.map((r) => `${r.vision} ${r.d.toFixed(3)}`).join(', ')}. The check fails under ${LIMITS.normal} for normal sight and ${LIMITS.protanopia} for the others.`)}`;
}

function colourSection() {
  return sect(
    'colour',
    '2 \u00b7 Colour',
    'Quiet frames, and one bright thing',
    'Dark only. Every colour has a name that says what it is for, never what it looks like. The signal colour means "the AI is working on this, now" and nothing else: it is never a button, a selection, a link or a success. The accent colour is what is yours to press or what you switched on: the main button, a link, a switch that is on. It is never a state of the music or of the AI.',
    `<h3>Grounds, text and lines</h3>${swatches('color.ground')}${swatches('color.text')}${swatches('color.line')}
    <h3>Signal, accent and status</h3>${swatches('color.signal')}${swatches('color.accent')}${swatches('color.status')}
    <p class="doc-note">The last column is the contrast against the base ground. Text needs 4.5 : 1, signs and outlines 3 : 1; <code>npm run check</code> tests every pair in use. A status colour never stands alone: it always comes with a sign and a word.</p>
    ${trackSection()}
    <h3>Audio colours</h3>${swatches('color.audio')}
    ${fig(
      `<div class="doc-rowcells is-top"><div class="doc-cell">${eqGraph(266, 104, { mode: 'done' })}<span class="lab">Before, dashed \u00b7 after, solid</span></div><div class="doc-cell">${eqGraph(266, 104)}<span class="lab">While the AI is changing it</span></div><div class="doc-cell"><div class="doc-meters">${k.meter(0.5, { w: 200, target: 0.86 })}${k.meter(0.9, { w: 200, target: 0.86 })}${k.meter(1, { w: 200, target: 0.86, clipped: true })}</div><span class="lab">Meter: in range \u00b7 hot \u00b7 clipped</span></div></div>`,
      'A curve as it was is always dashed and muted. The finished curve is the text colour. Only a curve that is being changed right now is the signal colour. A meter is green to the hot mark, amber above it, and its last step turns red at the limit and stays red until it is clicked.',
    )}`,
  );
}

// ---------------------------------------------------------------- 3. AI states

function stateSection() {
  const rows = Object.entries(k.STATES)
    .map(([state, word]) => {
      const about = {
        now: 'The AI is changing this at this moment. The only state in the signal colour, and the only one that moves.',
        changed: 'Changed in this stage, not yet approved by you.',
        waiting: 'A stage is finished and waits for you. Amber, because it needs you.',
        kept: 'Approved, or kept by the AI after measuring that it helped.',
        reverted: 'Put back, by you or by the AI because the measurement got worse.',
        paused: 'Stopped part-way: by you, by a plan limit, or by a failure. Nothing is half done.',
        failed: 'Could not be done. Always with a sentence that says what happens next.',
        todo: 'Not started yet. Dashed, like everything that cannot be acted on now.',
      }[state];
      return `<div class="doc-state">${k.sign(state, 28)}${k.sign(state)}<b>${word}</b><span class="mut">${about}</span></div>`;
    })
    .join('');
  return sect(
    'states',
    '3 \u00b7 AI states',
    'One sign for "the AI is on this"',
    'A square on the grid, and a lit square arriving late: the mark, at the size of a letter. Around the thing itself there are corner brackets in the same colour. Every state is a shape and a word, never a colour alone.',
    `${fig(`<div class="doc-states">${rows}</div>`, 'Each sign at 28 px and at its working size of 14 px. Files: <code>packages/design/icons/groovekeeper/</code>.')}
    ${fig(`<div class="doc-rowcells is-top"><div class="doc-cell" style="width:330px">${k.activity('now', 'Guitars \u00b7 EQ', { reason: 'Cutting 3 dB at 3.1 kHz, so the vocal is clear in the chorus.', measured: 'Overlap 2\u20134 kHz: 0.62 before \u00b7 measuring bars 25\u201332\u2026', time: '0:08' })}<span class="lab">In the activity list</span></div><div class="doc-cell" style="width:216px;--row:33px">${k.trackHeader({ name: 'Guitars', kind: 'bus', colour: '08', state: 'now' })}${k.trackHeader({ name: 'Bass', kind: 'audio', colour: '05', state: 'changed' })}<span class="lab">On a track</span></div><div class="doc-cell">${k.stages([['Arrange', 'kept', 'kept as it was'], ['Mix', 'now', 'edit 6 of 40'], ['Master', 'todo', 'to come']])}<span class="lab">In the stages</span></div></div>`, 'The same sign wherever the AI is at work: the row in the list, the track, the stage, the device card, and brackets round the lane and the bars being measured in the timeline. In the top bar the mark is one colour, and its late square lights up while the AI works.')}`,
  );
}

// ---------------------------------------------------------------- 4. type

function typeSection() {
  const sizes = group('font.size')
    .reverse()
    .map((t) => `<div class="doc-type-row"><span class="num mut">${t.path.split('.').pop()} \u00b7 ${t.value}</span><span style="font-size:var(${t.name});line-height:${v('l-tight')};font-weight:${t.value >= 16 ? v('w-strong') : v('w-regular')}">${t.value >= 28 ? 'Harbour Lights' : t.value === 11 ? '<span class="lab">Cut at 3.1 kHz \u00b7 changing now</span>' : 'The guitars bury the vocal here.'}</span><span class="mut">${esc(t.use)}</span></div>`)
    .join('');
  return sect(
    'type',
    '4 \u00b7 Type',
    'Two faces, seven sizes',
    'Space Grotesk for sentences, names and titles. Space Mono for numbers with units, times, positions, and small labels in capitals. Both are under the SIL Open Font License and are bundled in the repository with their licence texts.',
    `${fig(`<div class="doc-type">${sizes}</div>`, 'The scale. Nothing is set smaller than 11 px.')}
    <div class="doc-two">${fig(`<div class="doc-nums"><span class="num">${M}17.4 LUFS</span><span class="num">${M}11.8 dB</span><span class="num">1:00.7</span><span class="num">27.2</span><span class="num">3.1 kHz</span><span class="num">120 ms</span></div>`, 'Numbers that change while you watch are in Space Mono, where every digit is the same width, so a value does not jump sideways as it counts. A real minus sign, a space before the unit.')}
    ${fig(`<div class="doc-nums"><span class="lab">Changing now</span><span class="lab">Band 4 of 8</span><span class="lab">Bus \u00b7 Guitar L, Guitar R</span><span>Cut 3 dB at 3.1 kHz, so the vocal is clear.</span><b>Bus compressor</b></div>`, 'A label is written in sentence case and set in capitals by the style, so a screen reader reads a word and not letters. Weights: 400 for text, 500 for names in lists, 600 for titles, 700 for labels in the data face.')}</div>`,
  );
}

// ---------------------------------------------------------------- 5. layout

function panelDiagram(size) {
  const L = layout(size);
  const s = 0.25;
  const r = (x, y, w, h, cls, label, sub = '') => `<rect class="${cls}" x="${x * s + 0.5}" y="${y * s + 0.5}" width="${w * s - 1}" height="${h * s - 1}"/><text x="${x * s + 8}" y="${y * s + 16}">${label}</text>${sub ? `<text class="sub" x="${x * s + 8}" y="${y * s + 30}">${sub}</text>` : ''}`;
  const midW = L.W - L.agentW;
  const tlH = L.H - L.top - L.detailH;
  return `<svg class="doc-panels" width="${L.W * s}" height="${L.H * s}" viewBox="0 0 ${L.W * s} ${L.H * s}" role="img" aria-label="Panels of the main window at ${L.W} by ${L.H}.">${r(0, 0, L.W, L.top, 'p-panel', 'Top bar', '')}${r(0, L.top, L.headW, tlH, 'p-panel', 'Tracks', `${L.headW}`)}${r(L.headW, L.top, midW - L.headW, tlH, 'p-sunken', 'Timeline', `${midW - L.headW} \u00d7 ${tlH} \u00b7 rows of ${L.rowH}`)}${r(0, L.H - L.detailH, midW, L.detailH, 'p-panel', 'Selected track', `${L.detailH} high`)}${r(midW, L.top, L.agentW, L.H - L.top, 'p-panel', 'Agent', `${L.agentW} wide`)}</svg>`;
}

function layoutSection() {
  const space = group('space').map((t) => `<div class="doc-space-row"><span class="num mut">${t.path} \u00b7 ${t.value}</span><i style="width:var(${t.name})"></i><span class="mut">${esc(t.use)}</span></div>`).join('');
  return sect(
    'layout',
    '5 \u00b7 Layout',
    'Square, flat, on a grid of 4',
    'Corners are square: there is one radius and it is 0. There are no shadows and no gradients; a thing is lifted by a lighter ground and a 1 px line. A solid outline means "you can act on this". A dashed outline means "not now": switched off, locked, or still to come.',
    `<div class="doc-two">${fig(`<div class="doc-space">${space}</div>`, 'Spacing. Borders are 1 px; focus and the AI\u2019s brackets are 2 px.')}
    ${fig(`<div class="doc-stackcells">${panelDiagram('compact')}<span class="lab">1280 \u00d7 800, the smallest window</span>${panelDiagram('wide')}<span class="lab">1920 \u00d7 1080</span></div>`, 'One window, four panels, always in the same places. On a larger screen the timeline gets the extra room first; the agent panel and track names grow a little, and a level meter appears on each track.')}</div>
    ${rule(['Nothing looks editable when it is not. The timeline is read-only, so a clip has no handles, a curve has no points, and a value in a device card is text, not a field.', 'What can be pressed has a solid outline or a filled ground. What can be typed in is sunken.', 'Keyboard focus is a 2 px outline in the text colour, 2 px outside the control. Never removed.', 'The smallest area that takes a click is 24 by 24 px, whatever is drawn inside it.'])}`,
  );
}

// ---------------------------------------------------------------- 6. components

// The gallery as it was last drawn: each component with its cells, in the order of the page. The React components
// of packages/design are held against these, cell by cell (packages/design/test).
let drawnGroups = [];
export function componentGallery() {
  componentSection();
  return drawnGroups;
}

function componentSection() {
  drawnGroups = [];
  let cells = [];
  // A group's cells are drawn before the group is: they are its arguments
  const g = (name, why, body, cls = '') => {
    drawnGroups.push({ name, why, top: cls === 'is-top', cells });
    cells = [];
    return `<div class="doc-comp ${cls}" id="c-${name.toLowerCase().replace(/[^a-z]+/g, '-')}"><div class="doc-comp-head"><b>${name}</b><span class="mut">${why}</span></div><div class="doc-comp-body gk">${body}</div></div>`;
  };
  const cell = (body, label, style = '') => {
    cells.push({ html: body, label, style });
    return `<div class="doc-cell"${style ? ` style="${style}"` : ''}>${body}<span class="lab">${label}</span></div>`;
  };
  const tr = (extra) => k.trackHeader({ name: 'Guitars', kind: 'bus', colour: '08', db: -4.5, ...extra });
  const tra = (extra, opt) => k.trackHeader({ name: 'Lead vocal', kind: 'audio', colour: '11', db: -5, ...extra }, opt);
  const t5 = tracks.find((t) => t.id === 'gl');
  const clip = (opts, extra = '', cls = '') => `<svg class="doc-clipdemo ${cls}" width="220" height="40" viewBox="0 0 220 40">${clipShapes(opts.t ?? t5, 0.5, 219.5, 0, 40, 9, opts)}${extra}</svg>`;
  const br = (w, h) => `<path class="c-bracket" d="M1 10V1H10M${w - 1} 10V1H${w - 10}M1 ${h - 11}V${h - 2}H10M${w - 1} ${h - 11}V${h - 2}H${w - 10}"/>`;
  const autoPath = 'M2 26L40 22L80 24L120 12L160 14L218 9';

  return sect(
    'components',
    '6 \u00b7 Components',
    'Every part, in every state',
    'The mock-ups below are built from exactly these parts. A check compares the two: if a mock-up shows a component or a state that is not here, the build fails.',
    [
      g('Button', 'One filled button per screen: the thing to do next. In the accent colour, never in the signal colour.', [cell(k.button('Approve mix', { kind: 'primary', ic: 'check' }), 'Primary'), cell(k.button('Approve mix', { kind: 'primary', state: 'hover' }), 'Primary, hover'), cell(k.button('Change brief'), 'Default'), cell(k.button('Change brief', { state: 'hover' }), 'Hover'), cell(k.button('Change brief', { state: 'focus' }), 'Focus'), cell(k.button('Approve mix', { state: 'disabled' }), 'Not now'), cell(k.button('Compare A/B', { ic: 'headphones', state: 'on' }), 'Switched on'), cell(k.button('Make a new token', { kind: 'danger' }), 'Destroys something'), cell(k.button('Leave it out', { kind: 'quiet' }), 'Quiet'), cell(k.button('', { ic: 'play', title: 'Play' }) + k.button('', { ic: 'play', state: 'on', title: 'Play' }), 'Icon, off and on'), cell(k.button('S', { small: true }) + k.button('S', { small: true, state: 'on' }) + k.button('Copy', { small: true, ic: 'copy' }) + k.button('Open its window', { small: true, state: 'disabled' }), 'Small'), cell(k.link('Show') + k.link('Undo'), 'Link')].join('')),
      g('Switch', 'For something that is on or off at once, with no "apply".', [cell(k.toggle('Follow AI'), 'Off'), cell(k.toggle('Follow AI', { on: true }), 'On'), cell(k.toggle('Follow AI', { on: true, state: 'focus' }), 'Focus'), cell(k.toggle('The AI may use it', { state: 'disabled' }), 'Not now')].join('')),
      g('Input', 'Sunken, because it takes something in. Data values are set in the data face.', [cell(k.input('', { placeholder: 'Say what to change' }), 'Empty', 'width:220px'), cell(k.input('Warm indie rock, about 3:30'), 'Filled', 'width:220px'), cell(k.input('Warm indie rock', { state: 'focus' }), 'Focus', 'width:160px'), cell(k.input('', { kind: 'select', state: 'error', placeholder: 'Choose a role' }), 'Select, missing', 'width:160px'), cell(k.input('A major', { kind: 'select' }), 'Select', 'width:140px'), cell(k.input('104.00', { kind: 'num', unit: 'bpm' }), 'Number with unit', 'width:140px'), cell(k.input('48 kHz', { state: 'disabled' }), 'Not now', 'width:120px'), cell(k.input('Warm indie rock, about 3:30, vocals up front.', { kind: 'area' }), 'Several lines', 'width:240px'), cell(k.input('D:\\Music\\Stems', { ic: 'folder-open', kind: 'num' }), 'With an icon', 'width:200px'), cell(k.field('Key', k.input('A major', { kind: 'select' }), { help: 'Measured from bass and guitars.' }), 'Field with help', 'width:220px'), cell(k.field('Role', k.input('', { kind: 'select', state: 'error', placeholder: 'Choose a role' }), { error: 'Every part needs a role.' }), 'Field with an error', 'width:220px')].join('')),
      g('Choice, checkbox, segments', 'One of a few, with a sentence each; several of a few; one of a few short words.', [cell(k.choice('Staged', 'The AI stops after each stage.', { on: true, tag: 'Usual' }), 'Chosen', 'width:240px'), cell(k.choice('Just finish it', 'All four stages run without stopping.'), 'Not chosen', 'width:240px'), cell(k.choice('Improve it', 'Needs an arrangement.', { state: 'disabled' }), 'Not now', 'width:200px'), cell(k.check('Stems', { on: true }) + k.check('Stereo master') + k.check('Stems', { state: 'disabled' }), 'Checkbox'), cell(k.seg(['A', 'B'], 'B') + k.seg(['16 bit', '24 bit', '32 bit float'], '24 bit'), 'Segments'), cell(k.seg(['Per track', 'Per bus'], 'Per bus', { state: 'disabled' }), 'Not now')].join('')),
      g('Tag, chip, key and value, code, progress', 'Small facts. A tag with a status colour always has its sign.', [cell(k.tag('Recommended') + k.tag('Ready', { kind: 'ok' }) + k.tag('1 sample missing', { kind: 'warn' }) + k.tag('Stopped working', { kind: 'danger' }) + k.tag('Set: Drum kit', { ic: 'list-checks' }), 'Tag'), cell(k.chip('Chorus 1 \u00b7 bars 25\u201332') + k.chip('Lead vocal', { removable: true }), 'Chip: what the user pointed at'), cell(k.kv('Threshold', `${M}16.0 dB`) + k.kv('Cut at 3.1 kHz', `${M}3.0 dB`, { was: '0.0' }), 'Key and value, with the old value', 'width:220px'), cell(k.code('claude'), 'Something to copy', 'width:220px'), cell(k.progress(13, 20), 'Progress, in steps', 'width:200px'), cell(k.progress(6, 20, { state: 'ai' }), 'Progress of the AI', 'width:200px')].join('')),
      g('Chat message and what the AI says', 'The user\u2019s words sit on the right in an outline, with what they pointed at. The AI\u2019s own words have no box: its actions are the boxes.', [cell(k.message('The guitars bury the vocal here.', { context: ['Chorus 1 \u00b7 bars 25\u201332'] }), 'From the user, pointing at bars', 'width:300px;display:flex;flex-direction:column'), cell(k.message('A bit less reverb on the snare.'), 'From the user', 'width:240px;display:flex;flex-direction:column'), cell(k.say('<p>Prepare is approved. <b>Mix is next.</b></p>'), 'From the AI', 'width:240px'), cell(k.say(`<p>Two things a measurement cannot settle:</p><ul><li><span>The snare reverb in the bridge</span>${k.link('Play')}</li></ul>`, { label: 'Needs your ear' }), 'What a person has to judge', 'width:300px')].join('')),
      g('Activity item', 'One action of the AI: what, why, and what was measured. Always those three.', Object.keys(k.STATES).filter((s) => s !== 'todo').map((s) => cell(k.activity(s, 'Guitars \u00b7 EQ', { reason: s === 'reverted' ? 'A 2 dB shelf for air. It covered more of the vocal, so it was put back.' : s === 'failed' ? 'The plugin stopped before the cut was finished. It has been put back.' : 'Cut 3 dB at 3.1 kHz, so the vocal is clear in the chorus.', measured: 'Overlap 2\u20134 kHz 0.62 to 0.41', time: '14:31', links: s === 'kept' || s === 'changed' ? ['Show', 'Undo'] : [] }), k.STATES[s], 'width:300px')).join(''), 'is-top'),
      g('Moment', 'One small move where the song changes, made from the song\u2019s own material. It says what it does and what was measured, and it is the user\u2019s to keep, drop or have tried again.', [cell(k.moment('proposed', 'Into Chorus 1 \u00b7 bar 25', 'Drop-out: everything stops for the last beat before \u201cChorus 1\u201d.', { measured: 'Step into the section: +2.1 LU before, +3.6 LU with it' }), 'Proposed', 'width:312px'), cell(k.moment('asking', 'Into Chorus 1 \u00b7 bar 25', 'Drop-out: everything stops for the last beat before \u201cChorus 1\u201d.'), 'After \u201cTry another\u201d', 'width:312px'), cell(k.moment('trying', 'Into Chorus 1 \u00b7 bar 25', 'Another move, in place of the drop-out. Your word: softer.'), 'While it tries', 'width:312px'), cell(k.moment('kept', 'Into Chorus 2 \u00b7 bar 49', 'Echo throw: the last beat of \u201cLead vocal\u201d before \u201cChorus 2\u201d rings on into it.'), 'Kept', 'width:312px'), cell(k.moment('dropped', 'Into Bridge \u00b7 bar 57', 'Tail: the last bar of \u201cGuitars\u201d rings out in reverb over the start of \u201cBridge\u201d.'), 'Dropped', 'width:312px')].join(''), 'is-top'),
      g('Stage progress', 'Four stages, always all four, always in this order.', [cell(k.stages([['Prepare', 'kept', 'kept'], ['Arrange', 'kept', 'kept as it was'], ['Mix', 'now', 'edit 6 of 40'], ['Master', 'todo', 'to come']]), 'Working'), cell(k.stages([['Prepare', 'kept', 'kept'], ['Arrange', 'kept', 'kept'], ['Mix', 'waiting', 'your turn'], ['Master', 'todo', 'to come']]), 'Waiting for approval'), cell(k.stages([['Mix', 'paused', 'plan limit'], ['Master', 'failed', 'could not start']]), 'Paused, failed')].join('')),
      g('Finished stage', 'A stage that is finished and approved is one line, so the panel stays short. Pressed, it folds out to every step of the stage, each with its reason, what was measured and its links, as they stood.', [cell(k.fold('Prepare', '3 edits kept'), 'Folded', 'width:312px'), cell(k.fold('Mix', '23 edits kept, 1 reverted'), 'With one taken back', 'width:312px'), cell(k.fold('Prepare', '2 edits kept', { open: true, body: k.activity('kept', 'All tracks \u00b7 gain', { reason: 'Set every track to peak near \u221212 dB, so the mix starts with room.', measured: 'Loudest peak \u22123.1 to \u221212.0 dB', time: '14:02', links: ['Show', 'Undo'] }) + k.activity('kept', 'Bass DI \u00b7 timing', { reason: 'Moved 4 ms earlier to line up with the amp track.', measured: 'Phase match 0.71 to 0.96', time: '14:03', links: ['Show', 'Undo'] }) }), 'Folded out', 'width:312px')].join(''), 'is-top'),
      g('Steps, action, drop area, task, note', 'The way in: from files to a running project.', [cell(sc.steps(['Open', 'Check', 'Brief', 'Run'], 1), 'Steps'), cell(sc.action('folder-open', 'Open an Ableton project', 'Nothing in it is changed.'), 'Action', 'width:320px'), cell(sc.action('file-audio', 'Start from audio files', 'WAV, AIFF, FLAC, MP3 or Ogg.', { state: 'hover' }), 'Hover', 'width:300px'), cell(sc.drop('Or drop a folder or files here'), 'Drop area', 'width:260px'), cell(sc.drop('Let go to import 23 files', { state: 'over' }), 'With files over it', 'width:260px'), cell(sc.task('done', 'Read the Set', '15 tracks, 8 locators') + sc.task('doing', 'Copying the audio', '31 of 46 files', k.progress(13, 20)) + sc.task('problem', '2 tracks are MIDI', 'Choose on the right.') + sc.task('failed', 'Could not read the Set', 'It is not a Live Set.') + sc.task('todo', 'Find parts and variants'), 'Task: done, doing, problem, failed, to come', 'width:260px;display:flex;flex-direction:column;gap:10px'), cell(sc.note('lock', '<b>Audio never leaves this computer.</b> Only names and measurements go to the model.') + sc.note('info', 'Stems all start at bar 1.'), 'Note', 'width:300px;display:flex;flex-direction:column;gap:8px')].join(''), 'is-top'),
      g('Track header', 'Solo and mute are for listening only. "As is" locks the track against the AI. The line shows the level the track is set to: a tick, not a handle, since it is not moved here.', [cell(tra({}), 'Audio', 'width:296px;--row:33px'), cell(tra({ selected: true }), 'Selected', 'width:296px;--row:33px'), cell(tr({}), 'Bus', 'width:296px;--row:33px'), cell(tr({ state: 'now' }), 'The AI is changing it', 'width:296px;--row:33px'), cell(tra({ state: 'changed' }), 'Changed', 'width:296px;--row:33px'), cell(tr({ state: 'failed' }), 'Something failed', 'width:296px;--row:33px'), cell(tra({ name: 'Lead guitar', colour: '06', locked: true }), 'Left as is', 'width:296px;--row:33px'), cell(tra({ solo: true }), 'Solo', 'width:296px;--row:33px'), cell(tra({ muted: true }), 'Muted', 'width:296px;--row:33px'), cell(tr({ name: 'Master', kind: 'master', colour: 'neutral', db: 0 }), 'Master: cannot be locked', 'width:296px;--row:33px'), cell(tra({ db: -60 }), 'Turned all the way down', 'width:296px;--row:33px'), cell(tra({ level: 0.7, pan: -0.3 }, { withMeter: true, withPan: true }), 'On a large screen, with its pan and a meter', 'width:384px;--row:48px')].join('')),
      g('Clip and automation', 'Read-only: no handles, no points. A locked clip has a dashed edge. What the AI is changing has brackets.', [cell(clip({}), 'Clip', ''), cell(clip({ locked: true }), 'On a track left as is'), cell(clip({ t: tracks.find((t) => t.id === 'gtrs') }), 'Bus: the sum, fainter, no body'), cell(clip({}, br(220, 40)), 'The AI is changing it'), cell(clip({}, `<path class="c-auto-under" d="${autoPath}"/><path class="c-auto" d="${autoPath}"/>`), 'With automation'), cell(clip({}, `<path class="c-auto-under" d="${autoPath}"/><path class="c-auto is-now" d="${autoPath}"/>`), 'The AI is writing automation')].join('')),
      g('Timeline', 'Sections and bar numbers on top, the energy line under them, one lane per track, a beat grid of dots. Clicking moves the playhead; nothing in it can be dragged.', cell(timeline('compact', { playhead: 27.3, now: 'gtrs', measure: 'C1', loop: [49, 56], label: 'A timeline with the Guitars lane being changed, Chorus 1 being measured, and a loop over Chorus 2.' }), 'With the AI at work on one lane, the bars it is measuring, a loop, and the playhead')),
      g('Energy line', 'How loud the whole song is, bar by bar: a thin band under the sections, always there. It shows at a glance where the song sags and where it never lifts. While the AI changes the song, the line as it was stays, dashed. A small mark stands where a moment was added.', [cell(timeline('compact', { rulerOnly: true, playhead: 41, label: 'The sections of a song with its loudness under them, bar by bar: low in the intro and the bridge, highest in the last chorus.' }), 'The song as it is, with the playhead over it'), cell(timeline('compact', { rulerOnly: true, playhead: 41, energy: 'changing', label: 'The same while the AI arranges: the line as it was is dashed and flatter, the new one is in the AI\u2019s colour.' }), 'The AI is arranging: as it was, dashed, and as it is now'), cell(timeline('compact', { rulerOnly: true, playhead: 41, energy: 'changed', read: 'V2', label: 'The same once the AI is done, with the loudness of Verse 2 read out in its box.' }), 'Done, and the pointer over Verse 2: its loudness in place of its bar'), cell(timeline('compact', { rulerOnly: true, playhead: 23, energy: 'changed', marks: [[25, 'waiting'], [33, 'now'], [49, 'kept'], [65, 'kept']], label: 'The same with the moments marked where the song changes: one waits for the user, one is being tried again, two are kept.' }), 'With its moments: bar 25 waits for Keep or Drop, bar 33 is being tried again, bars 49 and 65 are kept')].join('')),
      g('Device card', 'A device on the selected track. Values are text: the AI sets them, the user reads them. A third-party plugin can open its own window.', [cell(k.card({ n: 1, title: 'EQ', note: 'band 4 of 8', state: 'now', fixed: true, body: eqGraph(266, 104) + k.kv('Cut at 3.1 kHz', `${M}3.0 dB`, { was: '0.0' }) }), 'The AI is changing it'), cell(k.card({ n: 2, title: 'Bus compressor', body: k.kv('Ratio', '2 : 1') + k.kv('Threshold', `${M}16.0 dB`) }), 'Normal', 'width:200px;display:flex;flex-direction:column'), cell(k.card({ n: 3, title: 'EQ', state: 'bypassed', body: '<p>Bypassed by you. The AI leaves it alone.</p>' }), 'Bypassed', 'width:220px;display:flex;flex-direction:column'), cell(k.card({ n: 4, title: 'Wide Boy', maker: 'VST3', state: 'missing', body: '<p>Its settings are kept until it is installed.</p>' }), 'Missing', 'width:240px;display:flex;flex-direction:column'), cell(k.card({ n: 5, title: 'Tape Deck 2', maker: 'VST3', state: 'crashed', body: `<p>Stopped working at 14:31 and is bypassed.</p><div class="c-card-btns">${k.button('Try again', { small: true, ic: 'refresh-cw' })}</div>` }), 'Stopped working', 'width:280px;display:flex;flex-direction:column'), cell(k.card({ title: 'Before and after', note: 'spectrum', wide: true, body: spectrumGraph(234, 104, { mode: 'done' }) }), 'Graph card')].join(''), 'is-top'),
      g('Meter', 'Steps, not a smooth bar. The mark is the target.', [cell(k.meter(0.5, { w: 160, target: 0.86 }), 'In range'), cell(k.meter(0.9, { w: 160, target: 0.86 }), 'Hot'), cell(k.meter(1, { w: 160, target: 0.86, clipped: true }), 'Clipped, held'), cell(k.meter(0, { w: 160 }), 'No signal'), cell(k.meter(0.6, { w: 40, h: 4 }), 'On a track')].join('')),
      g('Tooltip, toast, banner, dialog', 'A tooltip names a thing. A toast says something happened and goes away. A banner stays until the thing is dealt with. A dialog asks before something that cannot be undone.', [cell(k.tooltip('Leave Lead guitar as is') + k.tooltip('Play', { keys: 'Space' }), 'Tooltip'), cell(k.toast('Exported 6 files', { kind: 'ok', action: 'Show folder' }) + k.toast('Undid Guitars \u00b7 EQ', { action: 'Redo' }) + k.toast('Shaker has no audio and was left out', { kind: 'warn' }) + k.toast('Could not write to the export folder', { kind: 'danger', action: 'Choose another' }), 'Toast: done, plain, warning, failed', 'display:flex;flex-direction:column;gap:8px;align-items:flex-start'), cell(k.banner('Your Claude plan has reached its limit', 'The mix is paused after edit 17 of 40. It resets at 16:00.', [k.button('Resume now', { ic: 'refresh-cw' })]) + k.banner('A plugin stopped working', 'Tape Deck 2 on Guitars is bypassed.', [k.button('Try again')], { kind: 'danger' }), 'Banner: warning, failure', 'width:520px;display:flex;flex-direction:column;gap:8px'), cell(k.dialog('Go back to Arrange?', '<p>The mix so far is kept as a checkpoint named <b>Mix, 14:52</b>. You can return to it.</p>', [k.button('Cancel'), k.button('Go back to Arrange', { kind: 'primary' })]), 'Dialog'), cell(k.dialog('Delete the project Paper Boats?', '<p>The project folder and its checkpoints are deleted. <b>Your original recordings are not touched.</b></p>', [k.button('Cancel'), k.button('Delete project', { kind: 'danger', ic: 'trash-2' })], { kind: 'danger' }), 'Dialog that destroys something')].join(''), 'is-top'),
      g('Empty, loading, error', 'One block for all three. It says what is the case and what can be done.', [cell(k.stateBlock('empty', 'No devices yet', 'The Mix stage adds EQ, compression and space where needed.'), 'Empty'), cell(k.stateBlock('loading', 'Reading the waveforms', '9 of 14 tracks'), 'Loading'), cell(k.stateBlock('error', 'The audio device is gone', 'Scarlett 2i2 is not connected. Playback is stopped; nothing is lost.', k.button('Choose another device')), 'Error')].join(''), 'is-top'),
      g('Table and tabs', 'Rows with the same things in the same places.', [cell(k.table(['Part', 'Role', 'Note'], [['<b>Bass</b>', k.input('Bass', { kind: 'select' }), ''], { state: 'selected', cells: ['<b>Audio 14</b>', k.input('', { kind: 'select', state: 'error', placeholder: 'Choose a role' }), k.tag('Unclear name', { kind: 'warn' })] }, { state: 'off', cells: ['<b>Shaker</b>', 'Left out', k.tag('No audio given')] }], { cols: '1fr 170px 1fr' }), 'Table: normal, selected, left out', 'width:520px'), cell(k.tabs([['Claude', 'terminal', k.tag('Signed in', { kind: 'ok' })], ['Audio', 'volume-2', ''], ['Plugins', 'plug', '']], 'Claude'), 'Tabs', 'width:220px')].join(''), 'is-top'),
    ].join(''),
  );
}

// ---------------------------------------------------------------- 7 to 9. motion, icons, words

function motionSection() {
  const rows = group('motion.duration').map((t) => `<div class="doc-sw-row is-3"><span class="num">${t.path.split('.').pop()}</span><span class="num mut">${t.value} ms</span><span class="mut">${esc(t.use)}</span></div>`).join('');
  return sect(
    'motion',
    '7 \u00b7 Motion',
    'On the beat, and only when it says something',
    'Things move to show what changed: a level sliding to its new value, a curve bending, a panel arriving. Nothing moves for decoration. The one thing that keeps moving is the signal sign, and it moves in steps: on, late, on, late.',
    `<div class="doc-sw">${rows}</div>
    ${rule(['A value the AI changes animates to its new place in 160 ms and never delays the AI: if the next change arrives sooner, the first one jumps to its end.', 'Meters and the playhead follow the audio and are never eased.', 'With "reduce motion" switched on in the system: nothing slides or pulses. Changes appear at once; the signal sign stands still and is still the signal colour.', 'Nothing flashes more than three times a second.'])}`,
  );
}

export let iconsInUse = 0;
function iconSection() {
  iconsInUse = k.usedIcons.size;
  const all = readdirSync(join(here, '../../packages/design/icons/lucide')).filter((x) => x.endsWith('.svg')).map((x) => x.replace('.svg', ''));
  const grid = all.map((n) => `<div class="doc-ic${k.usedIcons.has(n) ? '' : ' is-spare'}">${k.icon(n, 20)}<span class="num">${n}</span></div>`).join('');
  return sect(
    'icons',
    '8 \u00b7 Icons',
    'One set, drawn our way',
    'Icons come from Lucide (ISC licence; some MIT, from Feather). The repository holds the ones the screens need and some for the screens that follow, as published. They are drawn with flat line ends and mitred joins, and their rectangles lose the rounded corners, so they sit with the square shapes around them.',
    `${fig(`<div class="doc-icons">${grid}</div>`, `The ${all.length} bundled icons, at 20 px. Greyed names are bundled for screens that come later.`)}
    ${rule(['An icon is 16 px beside text and 14 px in a button, on a 24-unit grid with a 2-unit line.', 'An icon alone is a button only when it is one everybody knows (play, stop, close, settings). It then has a name for screen readers and a tooltip.', 'A new icon is taken from Lucide first. If Lucide has none, it is drawn on the same grid with the same line, from straight lines and squares, and saved in <code>packages/design/icons/groovekeeper/</code>.', 'The AI state signs are not icons from the set: they are built from the mark\u2019s square, on a 14-unit grid.'])}`,
  );
}

function wordsSection() {
  const t = (rows) => `<div class="doc-words">${rows.map(([a, b]) => `<div><b>${a}</b><span class="mut">${b}</span></div>`).join('')}</div>`;
  return sect(
    'words',
    '9 \u00b7 Words',
    'Say what was measured',
    'The app speaks plainly and never claims that something sounds good. It says what it did, why, and what the measurement was. What only an ear can judge, it hands to the person.',
    `<div class="doc-two"><div><h3>Names</h3>${t([
      ['Stage', 'Prepare, Arrange, Mix, Master. Always these four words.'],
      ['Part, variant', 'A part is a role in the song (the bass). A variant is one recording of it (take 2).'],
      ['Section', 'Intro, verse, chorus. Never "region" or "marker".'],
      ['Leave as is', 'The switch that locks a track against the AI. Never "lock" or "freeze" in the interface.'],
      ['Checkpoint', 'A saved state to return to or compare with.'],
      ['Device', 'An effect on a track. "Plugin" only for third-party VST3.'],
      ['The AI', 'In sentences. The product name is for the title bar; "Claude" only where the plan or the sign-in is meant.'],
      ['Kept, reverted', 'Never "accepted", "rejected", "rolled back".'],
    ])}</div>
    <div><h3>How the AI explains an action</h3>${t([
      ['What', 'Track and device: "Guitars \u00b7 EQ".'],
      ['Why, in one sentence', '"Cut 3 dB at 3.1 kHz, so the vocal is clear in the chorus." The move, a comma, "so", the purpose.'],
      ['What was measured', '"Overlap 2\u20134 kHz 0.62 to 0.41." The name of the measure, before, "to", after.'],
      ['Never', '"Sounds better", "sounds great", "improved the mix". Louder is not better: versions are compared at matched loudness, and the app says so.'],
      ['What needs an ear', 'Said outright, as a short list, with a play link for each.'],
    ])}
    <h3>Units and numbers</h3>${t([
      ['Level', `${M}6.5 dB, ${M}17.4 LUFS, ${M}1.0 dBTP, 6.2 LU. One decimal. A real minus sign, a space before the unit.`],
      ['Frequency, time', '80 Hz, 3.1 kHz; 30 ms, 1.2 s; a position as bar.beat (27.2) and as time (1:00.7).'],
      ['Counts', '"Edit 6 of 40", "turn 23 of 80", "41,200 tokens". Tokens and turns are shown; money is not, because a plan is not a bill.'],
    ])}
    <h3>When something goes wrong</h3>${t([
      ['Three things, in this order', 'What happened. What state things are in now. What can be done.'],
      ['Example', '"Tape Deck 2 on Guitars stopped working. The engine restarted and your project is as it was. The plugin is bypassed." Then two buttons.'],
      ['No blame, no codes', 'An error code goes in the details, never in the sentence. "Could not", not "failed to"; never "invalid", "illegal", "fatal".'],
    ])}</div></div>`,
  );
}

// ---------------------------------------------------------------- 10. mock-ups

const SCREENS = [
  ['welcome', '1a \u00b7 Welcome', 'Two ways in, the recent projects, and the promise about audio.', () => sc.welcome()],
  ['first-run', '1b \u00b7 First run, nobody signed in to Claude Code', 'Says what is missing and what to do, without a sign-in of its own. Everything that does not need the AI still works.', () => sc.firstRun()],
  ['import', '2a \u00b7 Import from Ableton', 'The app\u2019s own work is shown in the text colour, not the signal colour: the AI is not working yet. Problems are decided here, not hidden.', () => sc.importing()],
  ['check', '2b \u00b7 The check table', 'One row per part. What can be corrected looks like a field; what cannot is plain text. Continue is not available until every part has a role.', () => sc.checkTable()],
  ['report', '2c \u00b7 Import report', 'Carried over, changed, left out. Nothing is dropped silently.', () => sc.report()],
  ['brief', '3 \u00b7 Brief and mode', 'A sentence, how much to decide, and what to do with the arrangement that is already there.', () => sc.brief()],
  ['main-idle', '4a \u00b7 Main window, idle', 'Between stages. Nothing on the screen is in the signal colour, because the AI is not working.', (size) => mainWindow(size, scenes.idle)],
  ['main-working', '4b \u00b7 Main window, the AI working', 'What is being changed has brackets: the Guitars lane, its track, the EQ card, and the row in the list. The bars being measured are tinted. The reason is one sentence, in the list.', (size) => mainWindow(size, scenes.working)],
  ['main-waiting', '4c \u00b7 Main window, waiting for approval', 'The stage is finished and it is the person\u2019s turn. What was measured, and what a measurement cannot settle.', (size) => mainWindow(size, scenes.waiting)],
  ['main-ab', '4d \u00b7 Main window, A/B', 'Two checkpoints, switched while it plays, at matched loudness. The loop belongs to the person, so it is in the text colour.', (size) => mainWindow(size, scenes.ab)],
  ['main-crash', '4e \u00b7 Main window, a plugin stopped working', 'Which plugin, what state the project is in, and what can be done. The stage is paused, not lost.', (size) => mainWindow(size, scenes.crash)],
  ['main-limit', '4f \u00b7 Main window, plan limit reached', 'Paused after the last finished edit. Turns and tokens are shown; money is not.', (size) => mainWindow(size, scenes.limit)],
  ['export', '5 \u00b7 Export', 'What will be written, and the master as measured.', () => sc.exporting()],
  ['settings', '6 \u00b7 Settings', 'Claude, audio, plugins and the MCP server, on one page.', () => sc.settings()],
];

function shot(id, size, html) {
  const L = layout(size);
  return `<div class="shot"><div class="shot-bar"><span class="lab">${L.W} \u00d7 ${L.H}</span><a class="lab" href="#only=${id}-${size}">Open at full size</a></div><div class="shot-fit" style="--w:${L.W};--h:${L.H}"><div class="scr gk ${size === 'wide' ? 'is-wide' : 'is-compact'}" id="${id}-${size}" data-screen="${id}" style="width:${L.W}px;height:${L.H}px;--top:${L.top}px">${html}</div></div></div>`;
}

function mockSection() {
  const body = SCREENS.map(([id, title, text, make]) => `<article class="doc-shot" id="screen-${id}"><div class="wrap"><h3>${title}</h3><p>${text}</p></div>${shot(id, 'compact', make('compact'))}${shot(id, 'wide', make('wide'))}</article>`).join('');
  return `<section class="doc-sec is-shots" id="mockups"><div class="wrap"><p class="lab">10 \u00b7 Mock-ups</p><h2>Every screen, at both sizes</h2><p class="doc-lead">One made-up song, "Harbour Lights", all the way through. Each screen is shown at 1280 \u00d7 800, the smallest window, and at 1920 \u00d7 1080. These are drawings made of HTML: nothing in them works, and none of it is the app\u2019s code.</p><nav class="doc-toc">${SCREENS.map(([id, title]) => `<a href="#screen-${id}">${title}</a>`).join('')}</nav></div>${body}</section>`;
}

// ---------------------------------------------------------------- the page

export function page() {
  const toc = [['mark', 'Mark'], ['colour', 'Colour'], ['states', 'AI states'], ['type', 'Type'], ['layout', 'Layout'], ['components', 'Components'], ['motion', 'Motion'], ['icons', 'Icons'], ['words', 'Words'], ['mockups', 'Mock-ups']];
  // The mock-ups are built first, so the icon section knows which icons are in use.
  const mock = mockSection();
  const comps = componentSection();
  const states = stateSection();
  return `<header class="doc-head"><div class="wrap">${lockupSvg({ height: 64, line: v('text'), point: v('signal') })}<h1>Identity and design system</h1><p class="doc-lead">Direction B, Offbeat, worked out in full: the mark, the colours, the type, the parts and the words, and a mock-up of every screen. The rules are in <code>docs/design.md</code>; the values are in <code>packages/design/tokens.json</code>. Every colour and font size on this page comes from those tokens.</p><nav class="doc-toc">${toc.map(([id, name], i) => `<a href="#${id}">${i + 1} ${name}</a>`).join('')}</nav></div></header>
<main>${markSection()}${colourSection()}${states}${typeSection()}${layoutSection()}${comps}${motionSection()}${iconSection()}${wordsSection()}${mock}</main>
<footer class="doc-foot"><div class="wrap"><p>Generated by <code>npm run build:identity</code> from <code>scripts/identity/</code>. Fonts, icons and methods from other people are listed in <code>THIRD_PARTY.md</code>. "Harbour Lights" and every name in the mock-ups are made up.</p></div></footer>`;
}

export const pageCss = tk(`
*{box-sizing:border-box}
html{background:$bg;color:$text;-webkit-text-size-adjust:100%;scroll-behavior:smooth}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
body{margin:0;background:$bg;font-family:$f-text;font-size:$s-title;line-height:1.55}
h1,h2,h3,p,ul,ol,figure{margin:0}
a{color:inherit;text-underline-offset:3px}
a:focus-visible{outline:$thick solid $focus;outline-offset:3px}
code{font-family:$f-data;font-size:$s-body}
.wrap{max-width:1180px;margin:0 auto;padding:0 $sp7}
.doc-head{padding:$sp8 0 $sp7;border-bottom:$thin solid $line}
.doc-head h1{font-size:$s-display;line-height:$l-tight;font-weight:$w-strong;letter-spacing:$t-title;margin:$sp6 0 $sp4}
.doc-lead{font-size:$s-head;line-height:1.45;max-width:64ch;color:$muted;text-wrap:pretty}
.doc-toc{display:flex;flex-wrap:wrap;gap:$sp3 $sp5;margin-top:$sp6;font-family:$f-data;font-size:$s-small;text-transform:uppercase;letter-spacing:$t-label}
.doc-sec{padding:$sp8 0;border-bottom:$thin solid $line}
.doc-sec h2{font-size:$s-screen;line-height:$l-tight;font-weight:$w-strong;letter-spacing:$t-title;margin:$sp3 0 $sp4}
.doc-sec h3{font-size:$s-head;font-weight:$w-strong;letter-spacing:$t-title;margin:$sp7 0 $sp4}
.doc-sec .wrap>p{max-width:72ch}
.doc-note{color:$muted;font-size:$s-body;margin-top:$sp4}
.doc-fig{margin:$sp5 0 0;border:$thin solid $line;background:$panel}
.doc-fig-body{padding:$sp6;overflow-x:auto}
.doc-fig.is-light .doc-fig-body{background:$color.light.ground;color:$onlight}
.doc-fig.is-light .lab{color:$onlight}
.doc-fig figcaption{padding:$sp4 $sp6;border-top:$thin solid $line;font-size:$s-body;color:$muted}
.doc-two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:$sp5;align-items:start}
.doc-two h3:first-child{margin-top:$sp5}
.doc-grid5{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:$sp4;margin-top:$sp6}
.doc-card{display:flex;flex-direction:column;gap:$sp3;font-size:$s-body}
.doc-card p{color:$muted}
.doc-plate{height:132px;display:grid;place-items:center;background:$panel;border:$thin solid $line}
.doc-plate.is-light{background:$color.light.ground;border-color:$color.light.ground}
.doc-plate.is-wide{height:auto;padding:$sp4 $sp5}
.doc-rowcells{display:flex;flex-wrap:wrap;gap:$sp6;align-items:flex-end}
.doc-rowcells.is-top{align-items:flex-start}
.doc-stackcells{display:flex;flex-direction:column;gap:$sp5;align-items:flex-start}
.doc-cell{display:flex;flex-direction:column;gap:$sp3;align-items:flex-start;min-width:0}
.doc-cell>.lab{margin-top:$sp2}
.doc-cell>.c-btn+.c-btn,.doc-cell>.c-link+.c-link,.doc-cell>.c-tag+.c-tag,.doc-cell>.c-chip+.c-chip,.doc-cell>.c-tip+.c-tip,.doc-cell>.c-check+.c-check,.doc-cell>.c-seg+.c-seg{margin-top:0}
.px{image-rendering:pixelated;display:block}
.doc-icon{display:block}
.doc-clear .cl-zone{fill:none;stroke:$outline;stroke-width:.4;stroke-dasharray:1.5 1.5}
.doc-clear .cl-box{fill:none;stroke:$line;stroke-width:.4}
.doc-clear .cl-unit{fill:$signal;opacity:$o-band}
.doc-rules{margin:$sp5 0 0;padding:0;list-style:none;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:$sp3 $sp7;font-size:$s-body;color:$muted}
.doc-rules li{padding-left:$sp5;position:relative}
.doc-rules li::before{content:"";position:absolute;left:0;top:.55em;width:6px;height:6px;background:$text}
.doc-sw{display:flex;flex-direction:column;margin-top:$sp3}
.doc-sw-row{display:grid;grid-template-columns:28px 170px 80px minmax(0,1fr) 44px;gap:$sp4;align-items:center;padding:6px 0;border-bottom:$thin solid $faint;font-size:$s-body}
.doc-sw-row.is-3{grid-template-columns:100px 80px minmax(0,1fr)}
.doc-sw-row .num{font-size:$s-small}
.doc-sw-row i{width:28px;height:20px}
.doc-sw-row i.is-edge{border:$thin solid $outline}
.doc-sw-row>:last-child{text-align:right}
.doc-sw-row.is-3>:last-child{text-align:left}
.doc-clips{display:grid;grid-template-columns:repeat(13,minmax(0,1fr));gap:$sp3}
.doc-clip{display:flex;flex-direction:column;gap:$sp2;align-items:center;background:$sunken;padding:$sp2}
.doc-clip svg{width:100%}
.doc-clip .num{font-size:$s-label;color:$muted}
.doc-cvd{display:flex;flex-direction:column;gap:$sp2}
.doc-cvd-row{display:grid;grid-template-columns:110px repeat(13,minmax(0,1fr));gap:$sp2;align-items:center}
.doc-cvd-row i{height:28px}
.doc-meters{display:flex;flex-direction:column;gap:$sp4;padding:$sp4;background:$sunken}
.doc-states{display:flex;flex-direction:column}
.doc-state{display:grid;grid-template-columns:36px 22px 180px minmax(0,1fr);gap:$sp4;align-items:center;padding:$sp3 0;border-bottom:$thin solid $faint}
.doc-type{display:flex;flex-direction:column}
.doc-type-row{display:grid;grid-template-columns:110px minmax(0,1.3fr) minmax(0,1fr);gap:$sp5;align-items:baseline;padding:$sp3 0;border-bottom:$thin solid $faint}
.doc-type-row>.num,.doc-type-row>.mut{font-size:$s-small}
.doc-nums{display:flex;flex-wrap:wrap;gap:$sp4 $sp6;align-items:baseline}
.doc-space{display:flex;flex-direction:column;gap:$sp3}
.doc-space-row{display:grid;grid-template-columns:90px 52px minmax(0,1fr);gap:$sp4;align-items:center;font-size:$s-small}
.doc-space-row i{height:10px;background:$text}
.doc-panels .p-panel{fill:$panel;stroke:$outline}
.doc-panels .p-sunken{fill:$sunken;stroke:$outline}
.doc-panels text{font-family:$f-data;font-size:$s-label;fill:$text;text-transform:uppercase;letter-spacing:$t-label}
.doc-panels .sub{fill:$muted}
.doc-comp{margin-top:$sp5;border:$thin solid $line}
.doc-comp-head{display:flex;gap:$sp5;align-items:baseline;padding:$sp4 $sp5;background:$panel;border-bottom:$thin solid $line;font-size:$s-body}
.doc-comp-head b{flex:none;width:200px}
.doc-comp-body{padding:$sp6 $sp5;display:flex;flex-wrap:wrap;gap:$sp6 $sp6;align-items:flex-end}
.doc-comp.is-top .doc-comp-body{align-items:flex-start}
.doc-comp-body .doc-cell>div.c-tr{width:100%}
.doc-clipdemo{background:$sunken}
.doc-icons{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:$sp4}
.doc-ic{display:flex;flex-direction:column;align-items:center;gap:$sp3;padding:$sp3 0;font-size:$s-label;text-align:center}
.doc-ic.is-spare{color:$muted}
.doc-words{display:flex;flex-direction:column;font-size:$s-body}
.doc-words>div{display:grid;grid-template-columns:150px minmax(0,1fr);gap:$sp4;padding:$sp3 0;border-bottom:$thin solid $faint}
.doc-foot{padding:$sp7 0 $sp8;color:$muted;font-size:$s-body}

.doc-shot{padding-top:$sp7}
.doc-shot h3{margin-top:0}
.doc-shot .wrap p{color:$muted;font-size:$s-body;max-width:80ch}
.shot{margin:$sp5 auto 0;padding:0 $sp7;max-width:1984px}
.shot-bar{display:flex;gap:$sp5;align-items:center;margin-bottom:$sp3}
.shot-fit{height:calc(var(--h) * var(--s,1) * 1px);border:$thin solid $line;box-sizing:content-box;overflow:hidden;width:calc(var(--w) * var(--s,1) * 1px);max-width:100%}
.scr{transform-origin:0 0;transform:scale(var(--s,1));overflow:hidden;position:relative}
body.solo>header,body.solo>main,body.solo>footer{display:none}
#solo .scr{transform:none}
`);
