// The timeline, drawn as SVG. The lanes, clips and waveforms are drawn once
// for each window size and reused by every main-window mock-up; what differs
// between the mock-ups (the playhead, what the AI is working on) is drawn on top.
import { tokens } from '../../packages/design/build.mjs';
import { f, tk } from './kit.mjs';
import { SONG, levelAt, rng, sections, tracks } from './song.mjs';

export function layout(size) {
  const L = tokens.layout[size];
  const [W, H] = L.window;
  return { size, W, H, top: L.topBar, agentW: L.agentPanel, headW: L.trackHeader, detailH: L.detailPanel, rulerH: L.ruler, rowH: L.row, laneW: W - L.agentPanel - L.trackHeader, tlH: L.ruler + L.row * tracks.length };
}

const geometry = (L) => {
  const ppb = L.laneW / SONG.bars;
  return { ppb, x: (bar) => f((bar - 1) * ppb), rowTop: (i) => L.rulerH + i * L.rowH };
};

// A clip's body and its waveform in steps: 2 px wide, heights in steps of 2 px.
export function clipShapes(t, x0, x1, top, rowH, ppb, { locked = false } = {}) {
  const mid = top + rowH / 2;
  const hh = rowH / 2 - 4;
  const bus = !!t.children;
  let o = '';
  if (!bus) o += `<rect class="c-clip tk-${t.colour}${locked ? ' is-locked' : ''}" x="${f(x0)}" y="${top + 3}" width="${f(x1 - x0)}" height="${rowH - 6}"/>`;
  let up = '';
  let down = '';
  for (let px = x0 + 1; px <= x1 - 1; px += 2) {
    const a = Math.max(1, Math.round((levelAt(t, 1 + px / ppb) * hh * (bus ? 0.62 : 1)) / 2) * 2);
    up += `${up ? '' : `M${f(px)} ${mid}`}V${f(mid - a)}H${f(px + 2)}`;
    down = `V${f(mid + a)}H${f(px)}${down}`;
  }
  if (up) o += `<path class="c-wave tk-${t.colour}${bus ? ' is-bus' : ''}" d="${up}${down}Z"/>`;
  return o;
}

function automationPath(L, row) {
  const { ppb } = geometry(L);
  const top = L.rulerH + row * L.rowH;
  const base = { V1: 0.46, C1: 0.64, V2: 0.5, C2: 0.66, B: 0.4, C3: 0.72 };
  const rand = rng(4242);
  const y = (v) => f(top + L.rowH - 4 - v * (L.rowH - 8));
  let d = '';
  for (const s of sections.filter((q) => base[q.key])) {
    for (let b = 0; b <= s.bars; b += 1) {
      const ride = s.key.startsWith('V') || s.key === 'B' ? (rand() - 0.5) * 0.16 : (rand() - 0.5) * 0.05;
      d += `${d ? 'L' : 'M'}${f((s.start - 1 + b * 0.98) * ppb)} ${y(base[s.key] + ride)}`;
    }
  }
  return d;
}

// The parts that never change: one <symbol> for the lanes and one for the clips.
export function timelineDefs(size, { locked = ['lead'] } = {}) {
  const L = layout(size);
  const { ppb, x } = geometry(L);
  const W = L.laneW;
  const H = L.tlH;
  let lanes = '';
  let clips = '';
  for (const s of sections) lanes += `<rect class="tl-secbox" x="${f(x(s.start) + 0.5)}" y="0.5" width="${f(s.bars * ppb)}" height="${L.rulerH - 1}"/><text class="tl-sec" x="${f(x(s.start) + 7)}" y="17">${s.name}</text>`;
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
  for (let bar = 5; bar <= SONG.bars; bar += 4) if (!sections.some((s) => s.start === bar)) clips += `<path class="tl-grid" d="M${x(bar)} ${L.rulerH}V${H}"/>`;
  return `<svg class="tl-defs" width="0" height="0" aria-hidden="true"><defs><symbol id="tl-lanes-${size}" viewBox="0 0 ${W} ${H}">${lanes}</symbol><symbol id="tl-clips-${size}" viewBox="0 0 ${W} ${H}">${clips}</symbol></defs></svg>`;
}

const bracket = (bx, by, sx, sy, arm = 9) => `M${f(bx)} ${f(by + arm * sy)}V${f(by)}H${f(bx + arm * sx)}`;

// scene: { playhead, now: track id, measure: section key, loop: [from bar, to bar], autoNow: bool, label }
export function timeline(size, scene) {
  const L = layout(size);
  const { ppb, x } = geometry(L);
  const W = L.laneW;
  const H = L.tlH;
  let under = '';
  let over = '';
  const measured = scene.measure ? sections.find((s) => s.key === scene.measure) : null;
  for (const s of sections) if (s !== measured) over += `<text class="tl-bar" x="${f(x(s.start) + 7)}" y="${L.rulerH - 7}">${s.start}</text>`;
  if (measured) {
    const mx0 = x(measured.start);
    const mx1 = x(measured.start + measured.bars);
    under += `<rect class="tl-measure" x="${mx0}" y="${L.rulerH}" width="${f(mx1 - mx0)}" height="${H - L.rulerH}"/>`;
    over += `<path class="c-bracket" d="${bracket(mx0 + 1, L.rulerH - 13, 1, 1)}${bracket(mx1 - 1, L.rulerH - 13, -1, 1)}"/>`;
    over += `<text class="tl-meas" x="${f((mx0 + mx1) / 2)}" y="${L.rulerH - 7}" text-anchor="middle">measuring</text>`;
  }
  if (scene.loop) {
    const [a, b] = scene.loop;
    over += `<rect class="tl-loop" x="${x(a)}" y="${L.rulerH - 5}" width="${f(x(b + 1) - x(a))}" height="4"/>`;
    over += `<path class="tl-loop-edge" d="M${x(a)} ${L.rulerH - 5}V${H}M${x(b + 1)} ${L.rulerH - 5}V${H}"/>`;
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
  over += `<path class="tl-playhead" d="M${ph} ${L.rulerH}V${H}"/><path class="tl-playhead-flag" d="M${f(ph - 5)} ${L.rulerH}h10l-5 6.5z"/>`;
  return `<svg class="c-timeline" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${scene.label}"><use href="#tl-lanes-${size}" width="${W}" height="${H}"/>${under}<use href="#tl-clips-${size}" width="${W}" height="${H}"/>${over}</svg>`;
}

export const timelineCss = tk(`
.c-timeline{background:$sunken}
.tl-defs{position:absolute}
.tl-secbox{fill:none;stroke:$line}
.tl-sec{font-family:$f-data;font-size:$s-label;font-weight:$w-bold;letter-spacing:$t-label;text-transform:uppercase;fill:$text}
.tl-bar{font-family:$f-data;font-size:$s-label;fill:$muted}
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
