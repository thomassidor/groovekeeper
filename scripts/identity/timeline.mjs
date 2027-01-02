// The timeline, drawn as SVG. The lanes, clips and waveforms are drawn once
// for each window size and reused by every main-window mock-up; what differs
// between the mock-ups (the playhead, what the AI is working on) is drawn on top.
import { tokens } from '../../packages/design/build.mjs';
import { f, tk } from './kit.mjs';
import { SONG, energy, levelAt, rides, sections, tracks } from './song.mjs';

export function layout(size) {
  const L = tokens.layout[size];
  const [W, H] = L.window;
  // The ruler is the sections with the energy line under them: the tracks begin below both
  const rulerH = L.ruler + L.energy;
  return { size, W, H, top: L.topBar, agentW: L.agentPanel, headW: L.trackHeader, detailH: L.detailPanel, rulerH, energyH: L.energy, rowH: L.row, laneW: W - L.agentPanel - L.trackHeader, tlH: rulerH + L.row * tracks.length };
}

const geometry = (L) => {
  const ppb = L.laneW / SONG.bars;
  return { ppb, x: (bar) => f((bar - 1) * ppb), rowTop: (i) => L.rulerH + i * L.rowH };
};

// A clip's body and its waveform: a shape about the middle of the row, a point to each pixel.
export function clipShapes(t, x0, x1, top, rowH, ppb, { locked = false } = {}) {
  const mid = top + rowH / 2;
  const hh = rowH / 2 - 4;
  const bus = !!t.children;
  let o = '';
  if (!bus) o += `<rect class="c-clip tk-${t.colour}${locked ? ' is-locked' : ''}" x="${f(x0)}" y="${top + 3}" width="${f(x1 - x0)}" height="${rowH - 6}"/>`;
  let up = '';
  let down = '';
  for (let px = x0 + 1; px <= x1 - 1; px += 1) {
    const a = Math.max(0.5, levelAt(t, 1 + px / ppb) * hh * (bus ? 0.62 : 1));
    up += `${up ? 'L' : 'M'}${f(px)} ${f(mid - a)}`;
    down = `L${f(px)} ${f(mid + a)}${down}`;
  }
  if (up) o += `<path class="c-wave tk-${t.colour}${bus ? ' is-bus' : ''}" d="${up}${down}Z"/>`;
  return o;
}

function automationPath(L, row) {
  const { ppb } = geometry(L);
  const top = L.rulerH + row * L.rowH;
  const y = (v) => f(top + L.rowH - 4 - v * (L.rowH - 8));
  return rides()
    .map((point, i) => `${i ? 'L' : 'M'}${f((point.bar - 1) * ppb)} ${y(point.value)}`)
    .join('');
}

// The parts that never change: one <symbol> for the lanes and one for the clips.
export function timelineDefs(size, { locked = ['lead'] } = {}) {
  const L = layout(size);
  const { ppb, x } = geometry(L);
  const W = L.laneW;
  const H = L.tlH;
  let lanes = '';
  let clips = '';
  const sec = L.rulerH - L.energyH;
  // A name that is longer than its box is cut at the box's edge, as the app's canvas cuts it
  for (const s of sections) lanes += `<rect class="tl-secbox" x="${f(x(s.start) + 0.5)}" y="0.5" width="${f(s.bars * ppb)}" height="${sec - 1}"/><svg x="${f(x(s.start) + 1)}" y="0" width="${f(Math.max(0, s.bars * ppb - 2))}" height="${sec}"><text class="tl-sec" x="6" y="17">${s.name}</text></svg>`;
  lanes += `<path class="tl-line" d="M0 ${L.rulerH - 0.5}H${W}"/>`;
  tracks.forEach((t, row) => {
    const top = L.rulerH + row * L.rowH;
    lanes += `<path class="tl-faint" d="M0 ${top + L.rowH - 0.5}H${W}"/>`;
    const runs = t.children ? [{ start: 1, bars: SONG.bars }] : sections.filter((s) => (t.on || '').split(' ').includes(s.key));
    for (const s of runs) clips += clipShapes(t, (s.start - 1) * ppb + 0.5, (s.start - 1 + s.bars) * ppb - 0.5, top, L.rowH, ppb, { locked: locked.includes(t.id) });
    if (t.automation) {
      const d = automationPath(L, row);
      clips += `<path class="c-auto-under" d="${d}"/><path class="c-auto" d="${d}"/>`;
    }
  });
  for (const s of sections.slice(1)) clips += `<path class="tl-line" d="M${x(s.start)} ${L.rulerH}V${H}"/>`;
  // A dotted line every few bars: as the canvas has it (gridBars in packages/design/src/timeline/scene.ts), the
  // smallest of 1, 2, 4, 8 … bars that leaves the lines at least 28 pixels apart
  let every = 1;
  while (every * ppb < 28) every *= 2;
  for (let bar = 1 + every; bar <= SONG.bars; bar += every) if (!sections.some((s) => s.start === bar)) clips += `<path class="tl-grid" d="M${x(bar)} ${L.rulerH}V${H}"/>`;
  return `<svg class="tl-defs" width="0" height="0" aria-hidden="true"><defs><symbol id="tl-lanes-${size}" viewBox="0 0 ${W} ${H}">${lanes}</symbol><symbol id="tl-clips-${size}" viewBox="0 0 ${W} ${H}">${clips}</symbol></defs></svg>`;
}

const bracket = (bx, by, sx, sy, arm = 9) => `M${f(bx)} ${f(by + arm * sy)}V${f(by)}H${f(bx + arm * sx)}`;

// The energy line: how loud each bar is, as steps across the band, with what is under it filled in faintly.
// A bar with nothing in it (null) breaks the line.
const energyPad = 3;
export function energySteps(values, L, ppb) {
  const foot = L.rulerH - energyPad;
  const high = L.energyH - 2 * energyPad;
  let line = '';
  let fill = '';
  let open = null;
  values.forEach((value, i) => {
    if (value === null) {
      if (open !== null) fill += `V${L.rulerH - 1}H${open}Z`;
      open = null;
      return;
    }
    // On whole pixels, so that the steps are sharp
    const x0 = Math.round(i * ppb) + 0.5;
    const x1 = Math.round((i + 1) * ppb) + 0.5;
    const y = Math.round(foot - value * high) + 0.5;
    line += open === null ? `M${x0} ${y}` : `V${y}`;
    fill += open === null ? `M${x0} ${y}` : `V${y}`;
    line += `H${x1}`;
    fill += `H${x1}`;
    if (open === null) open = x0;
  });
  if (open !== null) fill += `V${L.rulerH - 1}H${open}Z`;
  return { line, fill };
}

// A moment's mark: a diamond of 8 pixels, a pixel under the sections.
export const markPath = (x, sec) => `M${x + 0.5} ${sec + 1.5}l4 4l-4 4l-4-4z`;

// scene: { playhead, now: track id, measure: section key, loop: [from bar, to bar], autoNow: bool, label,
//          energy: 'changing' (the AI is arranging: the line as it was is dashed, the new one in its colour) or
//          'changed' (the same once it is done), read: section key (its loudness is read out in its box),
//          marks: [[bar, 'waiting' | 'now' | 'kept']] (the moments: waiting for the user's word, being tried
//          again, kept) }
export function timeline(size, scene) {
  const L = layout(size);
  const { ppb, x } = geometry(L);
  const W = L.laneW;
  const H = L.tlH;
  const sec = L.rulerH - L.energyH;
  let under = '';
  let over = '';
  const measured = scene.measure ? sections.find((s) => s.key === scene.measure) : null;
  const read = scene.read ? sections.find((s) => s.key === scene.read) : null;
  for (const s of sections) if (s !== measured && s !== read) over += `<text class="tl-bar" x="${f(x(s.start) + 7)}" y="${sec - 7}">${s.start}</text>`;
  if (read && read !== measured) over += `<text class="tl-read" x="${f(x(read.start) + 7)}" y="${sec - 7}">\u2212${SONG.readLufs} LUFS</text>`;
  // The energy line, under the sections
  const now = energySteps(energy(), L, ppb);
  if (scene.energy) under += `<path class="tl-energy-before" d="${energySteps(energy({ flat: true }), L, ppb).line}"/>`;
  under += `<path class="tl-energy-fill${scene.energy === 'changing' ? ' is-now' : ''}" d="${now.fill}"/><path class="tl-energy${scene.energy === 'changing' ? ' is-now' : ''}" d="${now.line}"/>`;
  // The moments, at the top of the energy line's band: a small diamond at the bar each leads into
  for (const [bar, kind] of scene.marks ?? []) over += `<path class="tl-mark is-${kind}" d="${markPath(Math.round(x(bar)), sec)}"/>`;
  if (measured) {
    const mx0 = x(measured.start);
    const mx1 = x(measured.start + measured.bars);
    under += `<rect class="tl-measure" x="${mx0}" y="${L.rulerH}" width="${f(mx1 - mx0)}" height="${H - L.rulerH}"/>`;
    over += `<path class="c-bracket" d="${bracket(mx0 + 1, sec - 13, 1, 1)}${bracket(mx1 - 1, sec - 13, -1, 1)}"/>`;
    over += `<text class="tl-meas" x="${f((mx0 + mx1) / 2)}" y="${sec - 7}" text-anchor="middle">measuring</text>`;
  }
  if (scene.loop) {
    const [a, b] = scene.loop;
    over += `<rect class="tl-loop" x="${x(a)}" y="${sec - 5}" width="${f(x(b + 1) - x(a))}" height="4"/>`;
    over += `<path class="tl-loop-edge" d="M${x(a)} ${sec - 5}V${H}M${x(b + 1)} ${sec - 5}V${H}"/>`;
  }
  if (scene.now) {
    const row = tracks.findIndex((t) => t.id === scene.now);
    const top = L.rulerH + row * L.rowH;
    over += `<path class="c-bracket" d="${bracket(1, top + 1, 1, 1)}${bracket(W - 1, top + 1, -1, 1)}${bracket(1, top + L.rowH - 2, 1, -1)}${bracket(W - 1, top + L.rowH - 2, -1, -1)}"/>`;
  }
  if (scene.autoNow) {
    const row = tracks.findIndex((t) => t.automation);
    over += `<path class="c-auto is-now" d="${automationPath(L, row)}"/>`;
  }
  const ph = x(scene.playhead ?? 1);
  // The playhead runs over the energy line too
  over += `<path class="tl-playhead" d="M${ph} ${sec}V${H}"/><path class="tl-playhead-flag" d="M${f(ph - 5)} ${sec}h10l-5 6.5z"/>`;
  // Only the ruler, as the gallery shows the energy line: the picture ends where the tracks would begin
  if (scene.rulerOnly) return `<svg class="c-timeline" width="${W}" height="${L.rulerH}" viewBox="0 0 ${W} ${L.rulerH}" role="img" aria-label="${scene.label}"><use href="#tl-lanes-${size}" width="${W}" height="${H}"/>${under}${over}</svg>`;
  return `<svg class="c-timeline" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${scene.label}"><use href="#tl-lanes-${size}" width="${W}" height="${H}"/>${under}<use href="#tl-clips-${size}" width="${W}" height="${H}"/>${over}</svg>`;
}

export const timelineCss = tk(`
.c-timeline{background:$sunken}
.tl-defs{position:absolute}
.tl-secbox{fill:none;stroke:$line}
.tl-sec{font-family:$f-data;font-size:$s-label;font-weight:$w-bold;letter-spacing:$t-label;text-transform:uppercase;fill:$text}
.tl-bar{font-family:$f-data;font-size:$s-label;fill:$muted}
.tl-read{font-family:$f-data;font-size:$s-label;fill:$text}
.tl-energy{fill:none;stroke:$after;stroke-linejoin:miter}
.tl-energy.is-now{stroke:$signal}
.tl-energy-fill{fill:$after;opacity:$o-energy}
.tl-energy-fill.is-now{fill:$signal}
.tl-energy-before{fill:none;stroke:$before;stroke-dasharray:3 3;stroke-linejoin:miter}
.tl-mark{stroke-width:1}
.tl-mark.is-waiting{fill:$sunken;stroke:$warn}
.tl-mark.is-now{fill:$signal;stroke:$signal}
.tl-mark.is-kept{fill:$text;stroke:$text}
.tl-meas{font-family:$f-text;font-size:$s-label;font-weight:$w-bold;fill:$signal}
.tl-line{stroke:$line;fill:none}
.tl-faint{stroke:$faint;fill:none}
.tl-grid{stroke:$line;stroke-dasharray:1 5;fill:none}
.tl-measure{fill:$signal;opacity:$o-measure}
.tl-loop{fill:$text}
.tl-loop-edge{stroke:$text;stroke-dasharray:2 3;fill:none}
.tl-playhead{stroke:$playhead;fill:none}
.tl-playhead-flag{fill:$playhead}
.c-clip{fill:var(--clip)}
.c-clip.is-locked{stroke:$muted;stroke-dasharray:3 3}
.c-wave{fill:var(--tk)}
.c-wave.is-bus{opacity:$o-bus}
.c-auto-under{fill:none;stroke:$sunken;stroke-width:3.4;stroke-linejoin:miter}
.c-auto{fill:none;stroke:$auto;stroke-width:1.3;stroke-linejoin:miter}
.c-auto.is-now{stroke:$signal;stroke-width:2}
.c-bracket{fill:none;stroke:$signal;stroke-width:2}
`);
