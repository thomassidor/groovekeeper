// One mock-up of the main window during a mix (SPEC section 11), drawn three
// times: the same song, the same moment, the same AI action, in each direction's
// own look. Colours come only from the direction's tokens, through CSS variables.

import { mark } from './marks.mjs';
import { BUS_WAVE, MEASURE_TINT, BAND_TINT } from './data.mjs';

const f = (n) => Number(n.toFixed(1));
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

// ---------------------------------------------------------------- the song

const BARS = 92;
const MEASURED = 'C1'; // the section the AI is measuring in this scene
const sections = [
  { name: 'Intro', key: 'I', start: 1, bars: 8, energy: 0.5 },
  { name: 'Verse 1', key: 'V1', start: 9, bars: 16, energy: 0.62 },
  { name: 'Chorus 1', key: 'C1', start: 25, bars: 8, energy: 0.9 },
  { name: 'Verse 2', key: 'V2', start: 33, bars: 16, energy: 0.66 },
  { name: 'Chorus 2', key: 'C2', start: 49, bars: 8, energy: 0.94 },
  { name: 'Bridge', key: 'B', start: 57, bars: 8, energy: 0.5 },
  { name: 'Chorus 3', key: 'C3', start: 65, bars: 16, energy: 1 },
  { name: 'Outro', key: 'O', start: 81, bars: 12, energy: 0.6 },
];

const tracks = [
  { id: 'kick', name: 'Kick', colour: 'drums', kind: 'audio', group: 'drums', wave: 'hits', on: 'V1 C1 V2 C2 C3 O' },
  { id: 'snare', name: 'Snare', colour: 'drums', kind: 'audio', group: 'drums', wave: 'hits', on: 'V1 C1 V2 C2 C3 O' },
  { id: 'oh', name: 'Overheads', colour: 'drums', kind: 'audio', group: 'drums', wave: 'wash', on: 'V1 C1 V2 C2 B C3 O' },
  { id: 'drums', name: 'Drums', colour: 'drums', kind: 'bus', children: ['kick', 'snare', 'oh'] },
  { id: 'bass', name: 'Bass', colour: 'bass', kind: 'audio', wave: 'sustain', on: 'V1 C1 V2 C2 B C3 O', state: 'changed' },
  { id: 'gl', name: 'Guitar L', colour: 'guitars', kind: 'audio', group: 'gtrs', wave: 'dense', on: 'I V1 C1 V2 C2 C3 O' },
  { id: 'gr', name: 'Guitar R', colour: 'guitars', kind: 'audio', group: 'gtrs', wave: 'dense', on: 'C1 V2 C2 C3' },
  { id: 'gtrs', name: 'Guitars', colour: 'guitars', kind: 'bus', children: ['gl', 'gr'], state: 'now' },
  { id: 'lead', name: 'Lead guitar', colour: 'guitars', kind: 'audio', wave: 'soft', on: 'I C2 B C3', locked: true },
  { id: 'wurli', name: 'Wurlitzer', colour: 'keys', kind: 'audio', wave: 'soft', on: 'I V1 V2 B O' },
  { id: 'vox', name: 'Lead vocal', colour: 'vocal', kind: 'audio', wave: 'phrases', on: 'V1 C1 V2 C2 B C3', state: 'changed', automation: true },
  { id: 'bv', name: 'Backing vocals', colour: 'backing', kind: 'audio', wave: 'phrases', on: 'C1 C2 C3' },
  { id: 'verb', name: 'Reverb', colour: 'bus', kind: 'return', children: ['vox', 'bv', 'snare'] },
  { id: 'master', name: 'Master', colour: 'bus', kind: 'master', children: ['kick', 'bass', 'gl', 'vox', 'wurli', 'oh'] },
];

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Loudness of a track at a bar position, 0 to 1. Made up, but shaped like the
// instrument: hits for drums, phrases with breaths for voices, and so on.
function makeEnvelope(track, index) {
  const rand = rng(1000 + index * 77);
  const noise = Array.from({ length: 2048 }, () => rand());
  const on = new Set((track.on || '').split(' '));
  return (bar) => {
    const s = sections.find((x) => bar >= x.start && bar < x.start + x.bars);
    if (!s || !on.has(s.key)) return 0;
    const i = Math.floor((bar - 1) * 16);
    const n = noise[i % 2048];
    const slow = (noise[Math.floor(i / 12) % 2048] + noise[(Math.floor(i / 12) + 1) % 2048]) / 2;
    let v;
    if (track.wave === 'hits') v = i % 2 ? 0.28 + 0.3 * n : 0.62 + 0.38 * n;
    else if (track.wave === 'wash') v = 0.42 + 0.24 * n + 0.2 * slow;
    else if (track.wave === 'sustain') v = 0.58 + 0.28 * slow + 0.08 * n;
    else if (track.wave === 'dense') v = 0.52 + 0.4 * n;
    else if (track.wave === 'soft') v = 0.3 + 0.38 * slow + 0.14 * n;
    else {
      const phrase = ((bar - s.start) % 2) / 2; // a line is sung, then a breath
      const gate = phrase < 0.68 ? Math.min(1, phrase * 14, (0.68 - phrase) * 9) : 0.04;
      v = gate * (0.5 + 0.5 * n);
    }
    let level = v * (0.55 + 0.45 * s.energy);
    if (s.key === 'O') level *= Math.max(0, Math.min(1, (BARS + 1 - bar) / 6));
    return Math.min(1, level);
  };
}

// ---------------------------------------------------------------- small signs

// Five states of something the AI touched. Each is a shape and a word, never
// a colour alone. Only "now" uses the signal colour.
export const stateWords = {
  now: 'Changing now',
  changed: 'Changed',
  kept: 'Kept',
  reverted: 'Reverted',
  waiting: 'Waiting for approval',
};

export function sign(id, state, size = 14) {
  const cap = id === 'b' ? 'butt' : 'round';
  const join = id === 'b' ? 'miter' : 'round';
  const stroke = `fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="${cap}" stroke-linejoin="${join}"`;
  let inner;
  if (state === 'kept') inner = `<path d="M2.6 7.4l2.9 2.9L11.4 4" ${stroke}/>`;
  else if (state === 'reverted') inner = `<path d="M5.2 2.8L2.4 5.6l2.8 2.8M2.6 5.6h5.6a3 3 0 0 1 0 6H5.4" ${stroke}/>`;
  else if (state === 'todo') inner = id === 'b' ? `<rect x="3.3" y="3.3" width="7.4" height="7.4" fill="none" stroke="var(--outline)" stroke-width="1.4" stroke-dasharray="2 1.7"/>` : `<path d="M1.5 7h11" fill="none" stroke="var(--outline)" stroke-width="1.6" stroke-linecap="round"/>`;
  else if (id === 'a') {
    // a point on the line
    if (state === 'now') inner = `<path d="M0.8 7H7" ${stroke}/><circle class="pulse" cx="9.6" cy="7" r="3.4" fill="var(--signal)"/>`;
    else if (state === 'changed') inner = `<path d="M0.8 7H13.2" ${stroke}/><circle cx="7" cy="7" r="2.8" fill="currentColor"/>`;
    else inner = `<path d="M0.8 7H3.6M10.4 7h2.8" ${stroke}/><circle cx="7" cy="7" r="3" ${stroke}/>`;
  } else if (id === 'b') {
    // a beat and its place on the grid
    if (state === 'now') inner = `<rect x="1.3" y="5.7" width="7" height="7" fill="none" stroke="var(--outline)" stroke-width="1.4"/><rect class="pulse" x="5.6" y="1" width="7.4" height="7.4" fill="var(--signal)"/>`;
    else if (state === 'changed') inner = `<rect x="3" y="3" width="8" height="8" fill="currentColor"/>`;
    else inner = `<rect x="3.3" y="3.3" width="7.4" height="7.4" ${stroke}/>`;
  } else {
    // lines meeting at a point
    const lines = `<path d="M0.8 2.4C5 2.4 4.6 7 8.4 7M0.8 11.6C5 11.6 4.6 7 8.4 7M0.8 7h8" ${stroke}/>`;
    if (state === 'now') inner = `${lines}<circle class="pulse" cx="10" cy="7" r="3.5" fill="var(--signal)"/>`;
    else if (state === 'changed') inner = `${lines}<circle cx="10" cy="7" r="3" fill="currentColor"/>`;
    else inner = `<path d="M0.8 7h5.6" ${stroke}/><circle cx="9.8" cy="7" r="3" ${stroke}/>`;
  }
  return `<svg class="sign sign-${state}" width="${size}" height="${size}" viewBox="0 0 14 14" aria-hidden="true">${inner}</svg>`;
}

const icon = {
  play: '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3.5 1.8v10.4L12 7z" fill="currentColor"/></svg>',
  stop: '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="2.5" y="2.5" width="9" height="9" fill="currentColor"/></svg>',
  loop: '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M4 3.2h5a3.4 3.4 0 0 1 0 6.8H4.6M6.4 7.8L4.2 10l2.2 2.2" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  lock: '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M3 4.4V3a2 2 0 0 1 4 0v1.4" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="1.8" y="4.4" width="6.4" height="4.6" rx="0.8" fill="currentColor"/></svg>',
};

// ---------------------------------------------------------------- timeline

function timeline(d, L) {
  const { id } = d;
  const { laneW: W, rowH, rulerH } = L;
  const ppb = W / BARS;
  const H = rulerH + rowH * tracks.length;
  const x = (bar) => f((bar - 1) * ppb);
  const envelopes = Object.fromEntries(tracks.map((t, i) => [t.id, makeEnvelope(t, i)]));
  const level = (t, bar) =>
    t.children ? Math.min(1, t.children.reduce((sum, c) => sum + envelopes[c](bar), 0) / (t.children.length * 0.72)) : envelopes[t.id](bar);
  let o = '';

  // Ruler: section names and their first bar.
  for (const s of sections) {
    const sx = x(s.start);
    const sw = f(s.bars * ppb);
    if (id === 'c') o += `<rect x="${sx + 2}" y="6" width="${sw - 4}" height="20" rx="10" fill="var(--g-raised)"/>`;
    if (id === 'b') o += `<rect x="${sx + 0.5}" y="0.5" width="${sw}" height="${rulerH - 1}" fill="none" stroke="var(--line)"/>`;
    o += `<text class="sec" x="${sx + (id === 'c' ? 11 : 7)}" y="${id === 'c' ? 20 : 17}">${esc(id === 'b' ? s.name.toUpperCase() : s.name)}</text>`;
    if (s.key !== MEASURED) o += `<text class="bar" x="${sx + (id === 'c' ? 11 : 7)}" y="${rulerH - 7}">${s.start}</text>`;
  }
  o += `<path d="M0 ${rulerH - 0.5}H${W}" stroke="var(--line)"/>`;

  // The lanes of the section being measured are tinted, under everything else.
  const c1 = sections.find((s) => s.key === MEASURED);
  const mx0 = x(c1.start);
  const mx1 = x(c1.start + c1.bars);
  o += `<rect x="${mx0}" y="${rulerH}" width="${f(mx1 - mx0)}" height="${H - rulerH}" fill="var(--signal)" opacity="${MEASURE_TINT}"/>`;

  // Lanes, clips and waveforms.
  tracks.forEach((t, row) => {
    const top = rulerH + row * rowH;
    const mid = top + rowH / 2;
    const hh = rowH / 2 - (id === 'c' ? 5 : 4);
    const colour = `var(--tk-${t.colour})`;
    o += `<path d="M0 ${top + rowH - 0.5}H${W}" stroke="var(--line)" opacity="0.55"/>`;

    const runs = t.children ? [{ start: 1, bars: BARS }] : sections.filter((s) => (t.on || '').split(' ').includes(s.key));
    for (const s of runs) {
      const x0 = (s.start - 1) * ppb + 0.5;
      const x1 = (s.start - 1 + s.bars) * ppb - 0.5;
      const scale = t.children ? 0.62 : 1;
      if (!t.children) {
        const r = id === 'a' ? 2 : id === 'b' ? 0 : 5;
        const dash = t.locked ? ` stroke="var(--muted)" stroke-dasharray="3 3"` : '';
        o += `<rect x="${f(x0)}" y="${top + 3}" width="${f(x1 - x0)}" height="${rowH - 6}" rx="${r}" fill="var(--clip-${t.colour})"${dash}/>`;
      }
      const step = id === 'b' ? 2 : 1.5;
      const amps = [];
      for (let px = x0 + 1; px <= x1 - 1; px += step) amps.push([px, level(t, 1 + px / ppb) * hh * scale]);
      if (!amps.length) continue;
      if (id === 'a') {
        // a single trace, like a groove seen from above
        const pts = amps.map(([px, a], i) => `${f(px)} ${f(mid + (i % 2 ? a : -a))}`);
        o += `<path d="M${pts.join('L')}" fill="none" stroke="${colour}" stroke-width="0.9" stroke-linejoin="round"${t.children ? ` opacity="${BUS_WAVE.a}"` : ''}/>`;
      } else if (id === 'b') {
        // steps, two pixels wide and two high
        const q = amps.map(([px, a]) => [px, Math.max(1, Math.round(a / 2) * 2)]);
        let up = `M${f(q[0][0])} ${mid}`;
        let down = '';
        for (const [px, a] of q) {
          up += `V${f(mid - a)}H${f(px + step)}`;
          down = `V${f(mid + a)}H${f(px)}` + down;
        }
        o += `<path d="${up}${down}Z" fill="${colour}"${t.children ? ` opacity="${BUS_WAVE.b}"` : ''}/>`;
      } else {
        // a soft filled shape
        const sm = amps.map(([px], i) => [px, (amps[Math.max(0, i - 1)][1] + amps[i][1] * 2 + amps[Math.min(amps.length - 1, i + 1)][1]) / 4]);
        const upper = sm.map(([px, a]) => `${f(px)} ${f(mid - Math.max(0.6, a))}`);
        const lower = sm.reverse().map(([px, a]) => `${f(px)} ${f(mid + Math.max(0.6, a))}`);
        o += `<path d="M${upper.join('L')}L${lower.join('L')}Z" fill="${colour}"${t.children ? ` opacity="${BUS_WAVE.c}"` : ''}/>`;
      }
    }

    if (t.automation) {
      // Level rides the AI wrote earlier. A plain line: no points, because it can't be dragged.
      const base = { V1: 0.46, C1: 0.64, V2: 0.5, C2: 0.66, B: 0.4, C3: 0.72 };
      const rand = rng(4242);
      const y = (v) => f(top + rowH - 4 - v * (rowH - 8));
      let dPath = '';
      for (const s of sections.filter((q) => base[q.key])) {
        for (let b = 0; b <= s.bars; b += 1) {
          const ride = s.key.startsWith('V') || s.key === 'B' ? (rand() - 0.5) * 0.16 : (rand() - 0.5) * 0.05;
          dPath += `${dPath ? 'L' : 'M'}${f((s.start - 1 + b * 0.98) * ppb)} ${y(base[s.key] + ride)}`;
        }
      }
      o += `<path d="${dPath}" fill="none" stroke="var(--g-sunken)" stroke-width="3.4" stroke-linejoin="round"/>`;
      o += `<path d="${dPath}" fill="none" stroke="var(--text)" stroke-width="1.3" stroke-linejoin="round"/>`;
    }
  });

  // Section boundaries through the lanes. In B, a dotted beat grid.
  for (const s of sections.slice(1)) o += `<path d="M${x(s.start)} ${rulerH}V${H}" stroke="var(--line)"/>`;
  if (id === 'b') {
    for (let bar = 5; bar <= BARS; bar += 4) {
      if (!sections.some((s) => s.start === bar)) o += `<path d="M${x(bar)} ${rulerH}V${H}" stroke="var(--line)" stroke-dasharray="1 5"/>`;
    }
  }

  // The AI's work: the Guitars bus is being changed, and Chorus 1 is being measured.
  const row = tracks.findIndex((t) => t.state === 'now');
  const top = rulerH + row * rowH;
  if (id === 'a') {
    o += `<path d="M0 ${top + rowH - 1}H${W}" stroke="var(--signal)" stroke-width="2"/>`;
    o += `<path d="M${mx0} ${rulerH - 1}H${mx1}" stroke="var(--signal)" stroke-width="2"/>`;
    o += `<circle class="pulse" cx="${mx1}" cy="${rulerH - 1}" r="3.5" fill="var(--signal)"/>`;
  } else if (id === 'b') {
    const b = (bx, by, sx, sy) => `M${bx} ${by + 9 * sy}V${by}H${bx + 9 * sx}`;
    o += `<path d="${b(1, top + 1, 1, 1)}${b(W - 1, top + 1, -1, 1)}${b(1, top + rowH - 2, 1, -1)}${b(W - 1, top + rowH - 2, -1, -1)}" fill="none" stroke="var(--signal)" stroke-width="2"/>`;
    o += `<path d="${b(mx0 + 1, rulerH - 13, 1, 1)}${b(mx1 - 1, rulerH - 13, -1, 1)}" fill="none" stroke="var(--signal)" stroke-width="2"/>`;
  } else {
    o += `<rect x="1.5" y="${top + 1.5}" width="${W - 3}" height="${rowH - 3}" rx="7" fill="none" stroke="var(--signal)" stroke-width="2"/>`;
    o += `<rect x="${mx0 + 2}" y="6" width="${f(mx1 - mx0 - 4)}" height="20" rx="10" fill="none" stroke="var(--signal)" stroke-width="2"/>`;
  }
  o += `<text class="meas" x="${f((mx0 + mx1) / 2)}" y="${rulerH - 7}" text-anchor="middle">measuring</text>`;

  // Playhead.
  const ph = x(27.3);
  o += `<path d="M${ph} ${rulerH}V${H}" stroke="var(--text)" stroke-width="1"/>`;
  o += `<path d="M${f(ph - 5)} ${rulerH}h10l-5 6.5z" fill="var(--text)"/>`;

  return `<svg class="tl-lanes" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Timeline: 14 tracks over 8 sections. The Guitars bus is being changed, and Chorus 1 is being measured.">${o}</svg>`;
}

// The strip left of the track names. A: one line per group. B: a square per
// track. C: lines that show which track feeds which bus.
function gutter(d, L) {
  const { id } = d;
  const { rowH } = L;
  const H = rowH * tracks.length;
  const mid = (i) => i * rowH + rowH / 2;
  let o = '';
  tracks.forEach((t, i) => {
    const colour = `var(--tk-${t.colour})`;
    const lit = t.state === 'now' ? 'var(--signal)' : colour;
    if (id === 'a') {
      const grouped = t.group || t.kind === 'bus';
      const first = !tracks[i - 1] || (tracks[i - 1].group !== t.group && !(t.kind === 'bus' && tracks[i - 1].group));
      const y0 = grouped && !first ? i * rowH : i * rowH + 6;
      const y1 = t.group ? (i + 1) * rowH : mid(i) + (grouped ? 0 : rowH / 2 - 6);
      o += `<path d="M11 ${y0}V${y1}" stroke="${colour}" stroke-width="2" stroke-linecap="round"/>`;
      if (t.kind !== 'audio') o += `<circle cx="11" cy="${mid(i)}" r="3.6" fill="${lit}"/>`;
    } else if (id === 'b') {
      if (t.kind === 'audio') o += `<rect x="7" y="${mid(i) - 4}" width="8" height="8" fill="${colour}"/>`;
      else o += `<rect x="7.75" y="${mid(i) - 3.25}" width="6.5" height="6.5" fill="none" stroke="${lit}" stroke-width="1.5"/>`;
    } else {
      const master = tracks.length - 1;
      if (t.group) {
        const bus = tracks.findIndex((b) => b.id === t.group);
        o += `<path d="M27 ${mid(i)}H21Q15 ${mid(i)} 15 ${mid(i) + 6}V${mid(bus)}" fill="none" stroke="${colour}" stroke-width="1.6" stroke-linecap="round"/>`;
      } else if (i !== master) {
        o += `<path d="M27 ${mid(i)}H${t.kind === 'audio' ? 12 : 15}Q6 ${mid(i)} 6 ${mid(i) + 6}V${mid(master)}" fill="none" stroke="${colour}" stroke-width="1.6" stroke-linecap="round" opacity="${t.kind === 'audio' ? 1 : 0.9}"/>`;
      } else {
        o += `<path d="M6 ${mid(i)}H27" fill="none" stroke="${colour}" stroke-width="1.6" stroke-linecap="round"/>`;
      }
      if (t.kind !== 'audio') o += `<circle cx="${i === master ? 6 : 15}" cy="${mid(i)}" r="3.8" fill="${lit}"/>`;
    }
  });
  return `<svg class="tl-gutter" width="${L.gutterW}" height="${H}" viewBox="0 0 ${L.gutterW} ${H}" aria-hidden="true">${o}</svg>`;
}

function trackHeaders(d, L) {
  const rows = tracks
    .map((t) => {
      const cls = ['tr', t.kind !== 'audio' && 'is-bus', t.state === 'now' && 'is-now', t.locked && 'is-locked'].filter(Boolean).join(' ');
      const kind = t.kind === 'audio' ? '' : `<span class="tr-kind">${d.id === 'b' ? t.kind.toUpperCase() : t.kind}</span>`;
      const st = t.state ? `<span class="tr-state" title="${stateWords[t.state]}">${sign(d.id, t.state, 13)}</span>` : '';
      const lock = t.kind === 'master' ? '<span class="tr-lock is-none"></span>' : `<span class="tr-lock${t.locked ? ' is-on' : ''}" role="switch" aria-checked="${!!t.locked}" aria-label="Leave ${t.name} as is">${t.locked ? icon.lock : ''}<i></i></span>`;
      return `<div class="${cls}"><span class="tr-name">${t.name}</span>${kind}${st}<span class="tr-sp"></span><span class="tr-btn" aria-label="Solo">S</span><span class="tr-btn" aria-label="Mute">M</span>${lock}</div>`;
    })
    .join('');
  return `<div class="tl-rows">${gutter(d, L)}${rows}</div>`;
}

// ---------------------------------------------------------------- detail graphs

const AXIS = [[100, '100'], [1000, '1k'], [10000, '10k']];
const fx = (hz, w) => (Math.log10(hz / 20) / 3) * w;
const bell = (hz, f0, gain, widthOct) => gain * Math.exp(-(Math.log2(hz / f0) ** 2) / (2 * widthOct ** 2));
const highPass = (hz, f0) => -10 * Math.log10(1 + (f0 / hz) ** 4);

function eqGraph(d, w, h) {
  const y = (db) => f(h / 2 - (db / 12) * (h / 2 - 6));
  const freqs = Array.from({ length: 121 }, (_, i) => 20 * 10 ** ((i / 120) * 3));
  const before = freqs.map((hz) => Math.max(-12.5, highPass(hz, 80)));
  const after = freqs.map((hz, i) => Math.max(-12.5, before[i] + bell(hz, 3100, -3, 0.55)));
  const path = (v) => v.map((db, i) => `${i ? 'L' : 'M'}${f(fx(freqs[i], w))} ${y(db)}`).join('');
  let o = '';
  for (const [hz, label] of AXIS) {
    o += `<path d="M${f(fx(hz, w))} 0V${h}" stroke="var(--line)"${d.id === 'b' ? ' stroke-dasharray="1 4"' : ''}/>`;
    o += `<text class="axis" x="${f(fx(hz, w) + 4)}" y="${h - 4}">${label}</text>`;
  }
  o += `<text class="axis" x="4" y="${h - 4}">Hz</text>`;
  o += `<path d="M0 ${y(0)}H${w}" stroke="var(--line)"/>`;
  o += `<text class="axis" x="4" y="${y(0) - 4}">0 dB</text>`;
  if (d.id === 'c') o += `<path d="${path(after)}V${y(0)}H0Z" fill="var(--signal)" opacity="0.1"/>`;
  o += `<path d="${path(before)}" fill="none" stroke="var(--outline)" stroke-width="1.4" stroke-dasharray="4 3"/>`;
  o += `<path d="${path(after)}" fill="none" stroke="var(--signal)" stroke-width="2" stroke-linejoin="round"/>`;
  const dipX = f(fx(3100, w));
  o += `<text class="tag" x="${dipX}" y="${y(-3) + 17}" text-anchor="middle">3.1 kHz</text>`;
  return `<svg class="graph" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="EQ curve: a 3 dB cut at 3.1 kHz is being made. The dashed line is the curve before.">${o}</svg>`;
}

function spectrumGraph(d, w, h) {
  const bands = Array.from({ length: 31 }, (_, i) => 20 * 2 ** (i / 3));
  const rand = rng(99);
  const before = bands.map((hz) => -20 - 13 * Math.log10(hz / 650) ** 2 + (rand() - 0.5) * 3 + bell(hz, 2900, 4, 0.7));
  const after = bands.map((hz, i) => before[i] + bell(hz, 3100, -3, 0.55));
  const y = (db) => f(8 + ((-14 - db) / 34) * (h - 24));
  const path = (v) => {
    if (d.id === 'b') return v.map((db, i) => (i ? `H${f(fx(bands[i], w))}V${y(db)}` : `M0 ${y(db)}`)).join('') + `H${w}`;
    return v.map((db, i) => `${i ? 'L' : 'M'}${f(fx(bands[i], w))} ${y(db)}`).join('');
  };
  const x0 = f(fx(2000, w));
  const x1 = f(fx(4000, w));
  let o = `<rect x="${x0}" y="0" width="${f(x1 - x0)}" height="${h}" fill="var(--tk-vocal)" opacity="${BAND_TINT}"/>`;
  o += `<path d="M${x0} 0V${h}M${x1} 0V${h}" stroke="var(--tk-vocal)" stroke-width="1"/>`;
  for (const [hz, label] of AXIS) {
    o += `<path d="M${f(fx(hz, w))} ${h - 12}V${h}" stroke="var(--outline)"/>`;
    o += `<text class="axis" x="${f(fx(hz, w) + 4)}" y="${h - 4}">${label}</text>`;
  }
  o += `<text class="axis" x="4" y="${h - 4}">Hz</text>`;
  o += `<path d="${path(before)}" fill="none" stroke="var(--muted)" stroke-width="1.4" stroke-dasharray="4 3"/>`;
  o += `<path d="${path(after)}" fill="none" stroke="var(--signal)" stroke-width="2" stroke-linejoin="round"/>`;
  return `<svg class="graph" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Spectrum of the Guitars bus before and during the change, with the lead vocal's band from 2 to 4 kHz marked.">${o}</svg>`;
}

function meter(value, w = 110) {
  // A level shown as a bar with no handle: it can be read, not dragged.
  return `<svg class="meter" width="${w}" height="6" viewBox="0 0 ${w} 6" aria-hidden="true"><rect width="${w}" height="6" fill="var(--g-sunken)"/><rect width="${f(w * value)}" height="6" fill="var(--text)"/><rect x="${f(w * 0.86)}" width="1" height="6" fill="var(--outline)"/></svg>`;
}

// ---------------------------------------------------------------- the window

export function layoutFor(id) {
  const pad = id === 'c' ? 8 : 0;
  const top = 52;
  const agentW = 344;
  const detailH = 236;
  const headW = 216;
  const rulerH = 44;
  const tlW = 1280 - agentW - pad * 3;
  const tlH = 800 - top - detailH - pad * 4;
  const rowH = Math.floor((tlH - rulerH) / tracks.length);
  return { pad, top, agentW, detailH, headW, rulerH, tlW, tlH, rowH, laneW: tlW - headW, gutterW: id === 'c' ? 30 : 22 };
}

export function mockup(d) {
  const { id } = d;
  const L = layoutFor(id);
  const up = (s) => (id === 'b' ? s.toUpperCase() : s);

  const stages = [
    { name: 'Prepare', note: 'done', state: 'kept' },
    { name: 'Arrange', note: 'kept as it was', state: 'kept' },
    { name: 'Mix', note: 'edit 6 of 40', state: 'now' },
    { name: 'Master', note: 'to come', state: 'todo' },
  ];
  const stageHtml = stages
    .map(
      (s, i) =>
        `<li class="stage is-${s.state}"${s.state === 'now' ? ' aria-current="step"' : ''}><span class="stage-sign">${sign(id, s.state, 14)}</span><span class="stage-name">${id === 'b' ? `${i + 1} ${s.name.toUpperCase()}` : s.name}</span><span class="stage-note">${s.note}</span></li>`,
    )
    .join('');

  const act = (state, what, reason, measured, time, links = true) =>
    `<div class="act is-${state}"><div class="act-head">${sign(id, state, 14)}<span class="act-state">${up(stateWords[state])}</span><span class="act-what">${what}</span><span class="act-time num">${time}</span></div><p class="act-reason">${reason}</p><p class="act-meas num">${measured}</p>${links ? '<div class="act-links"><span class="link">Show</span><span class="link">Undo</span></div>' : ''}</div>`;

  return `
<div class="mock dir-${id}" style="--pad:${L.pad}px;--row:${L.rowH}px;--ruler:${L.rulerH}px;--head:${L.headW}px;--gutter:${L.gutterW}px">
  <header class="m-top">
    <div class="m-brand">${mark(id, { size: 24, line: 'var(--text)', point: 'var(--signal)' })}<span class="m-proj">Harbour Lights</span></div>
    <div class="m-transport" role="group" aria-label="Transport">
      <span class="tbtn is-on" role="button" aria-label="Play" aria-pressed="true">${icon.play}</span>
      <span class="tbtn" role="button" aria-label="Stop">${icon.stop}</span>
      <span class="tbtn" role="button" aria-label="Loop" aria-pressed="false">${icon.loop}</span>
    </div>
    <div class="m-pos"><span class="num big">27.2</span><span class="cap">${up('bar')}</span></div>
    <div class="m-pos"><span class="num big">1:00.7</span><span class="cap">${up('of 3:32')}</span></div>
    <div class="m-meta"><span class="num">104 bpm</span><span class="cap">${up('A major')}</span></div>
    <div class="m-loud"><span class="cap">${up('Loudness')}</span>${meter(0.62)}<span class="num">\u221217.4 LUFS</span><span class="num peak">\u22125.2 dBTP</span></div>
    <ol class="m-stages" aria-label="Stages">${stageHtml}</ol>
  </header>

  <section class="m-tl" aria-label="Timeline">
    <div class="tl-head">
      <div class="tl-corner">
        <span class="follow" role="switch" aria-checked="true"><i></i>${up('Follow AI')}</span>
        <span class="cols"><span>listen</span><span>as is</span></span>
      </div>
      ${trackHeaders(d, L)}
    </div>
    ${timeline(d, L)}
  </section>

  <section class="m-detail" aria-label="Selected track">
    <div class="dt-head">
      <span class="dt-title">Guitars</span><span class="cap">${up('bus')} \u00b7 Guitar L, Guitar R</span>
      <span class="dt-now">${sign(id, 'now', 14)}${up('Changing now')}</span>
    </div>
    <div class="dt-body">
      <div class="card is-now">
        <div class="card-head"><span class="card-n num">1</span><span class="card-title">EQ</span><span class="cap">${up('band 4 of 8')}</span></div>
        ${eqGraph(d, id === 'b' ? 266 : 286, 104)}
        <div class="kv"><span>${up('Cut at 3.1 kHz')}</span><span class="num"><s>0.0</s> \u22123.0 dB</span></div>
      </div>
      <div class="card">
        <div class="card-head"><span class="card-n num">2</span><span class="card-title">Bus compressor</span></div>
        <div class="kv"><span>${up('Ratio')}</span><span class="num">2 : 1</span></div>
        <div class="kv"><span>${up('Threshold')}</span><span class="num">\u221216.0 dB</span></div>
        <div class="kv"><span>${up('Attack')}</span><span class="num">30 ms</span></div>
        <div class="kv"><span>${up('Release')}</span><span class="num">120 ms</span></div>
        <div class="kv"><span>${up('Reducing')}</span><span class="num">1.8 dB</span></div>
      </div>
      <div class="card">
        <div class="card-head"><span class="card-title">Levels</span></div>
        <div class="kv"><span>${up('Volume')}</span><span class="num">\u22126.5 dB</span></div>
        <div class="kv"><span>${up('Pan')}</span><span class="num">centre</span></div>
        <div class="kv"><span>${up('To Reverb')}</span><span class="num">\u221218.0 dB</span></div>
        <div class="kv"><span>${up('Peak now')}</span><span class="num">\u221211.8 dB</span></div>
        ${meter(0.55, 118)}
      </div>
      <div class="card is-wide">
        <div class="card-head"><span class="card-title">Before and after</span><span class="cap">${up('spectrum')}</span></div>
        ${spectrumGraph(d, id === 'a' ? 250 : 234, 104)}
        <div class="kv"><span><i class="chip" style="background:var(--tk-vocal)"></i>${up('Overlap with Lead vocal')}</span><span class="num">0.62 before</span></div>
      </div>
    </div>
  </section>

  <aside class="m-agent" aria-label="Agent">
    <section class="ag-brief">
      <h3>${up('Brief')}</h3>
      <p>Warm indie rock, about 3:30, vocals up front.</p>
      <p class="cap">Staged \u00b7 arrangement kept \u00b7 master for streaming, \u221214 LUFS</p>
    </section>
    <div class="ag-stream">
      ${id === 'c' ? '' : act('kept', 'Bass \u00b7 compressor', 'Ratio 3 : 1 with a slow attack, so the low end is even between verse and chorus.', 'Loudness range 7.2 to 4.1 LU', '11:48', false)}
      ${act('kept', 'Lead vocal \u00b7 level', 'Rides of up to 1.5 dB, so quiet words in the verses stay in front.', 'Loudness range 9.1 to 6.4 LU', '12:31')}
      ${act('reverted', 'Overheads \u00b7 EQ', 'A 2 dB shelf above 10 kHz for air. It covered more of the vocal, so it was put back.', 'Overlap 0.48 to 0.55', '13:02', false)}
      <div class="msg"><span class="ctx">${up('Chorus 1 \u00b7 bars 25\u201332')}</span><p>The guitars bury the vocal here.</p></div>
      ${act('now', 'Guitars \u00b7 EQ', 'Cutting 3 dB at 3.1 kHz, so the vocal is clear in the chorus.', 'Overlap 2\u20134 kHz: 0.62 before \u00b7 measuring bars 25\u201332\u2026', '0:08', false)}
    </div>
    <div class="ag-foot">
      <p class="ag-status num">Mix \u00b7 turn 23 of 80 \u00b7 41,200 tokens</p>
      <div class="input" role="textbox" aria-label="Feedback">Say what to change, or click something in the timeline</div>
      <div class="btns"><span class="btn is-stop" role="button">${icon.stop}${up('Stop')}</span><span class="btn is-off" role="button" aria-disabled="true">${up('Approve mix')}</span></div>
    </div>
  </aside>
</div>`;
}
