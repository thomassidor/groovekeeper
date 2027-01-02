// The main window (SPEC section 11) in six states: idle, the AI working,
// waiting for approval, A/B, a plugin crash, and a plan limit reached.
import { smallMarkSvg } from '../brand/art.mjs';
import { activity, banner, button, card, f, fold, icon, input, kv, lab, link, message, meter, num, say, seg, sign, stages, stateBlock, tag, tk, toast, toggle, trackHeader, v, STATES } from './kit.mjs';
import { eqDemo, eqHz, spectrumDemo, spectrumHz } from './curves.mjs';
import { SONG, levelAt, tracks } from './song.mjs';
import { layout, timeline } from './timeline.mjs';

const M = '\u2212'; // a real minus sign
// The mark in the top bar is one colour. Its late square lights up only while the AI works.
// The late square is in the signal colour, as the logo has it. While the AI works it pulses.
const mark = (size, working) => {
  const svg = smallMarkSvg(size, { line: v('text'), point: v('signal') });
  return working ? svg.replace(`fill="${v('signal')}"`, `class="gk-pulse" fill="${v('signal')}"`) : svg;
};

// ---------------------------------------------------------------- graphs

const AXIS = [[100, '100'], [1000, '1k'], [10000, '10k']];
const fx = (hz, w) => (Math.log10(hz / 20) / 3) * w;

// A line through points that bends where it turns. (The same sums as the component's: packages/design/src/graphs.tsx)
function smooth(points, foot) {
  const low = (y) => f(Math.max(0, Math.min(foot, y)));
  let d = `M${f(points[0][0])} ${low(points[0][1])}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    d += `C${f(p1[0] + (p2[0] - p0[0]) / 6)} ${low(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)} ${low(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])} ${low(p2[1])}`;
  }
  return d;
}

// mode: now (the AI is changing it), done (a finished change), plain (no change to show)
export function eqGraph(w, h, { mode = 'now', cut = true, hp = 80 } = {}) {
  const y = (db) => f(h / 2 - (db / 12) * (h / 2 - 6));
  const freqs = eqHz;
  const { before, after } = eqDemo({ cut, hp });
  const path = (vals) => vals.map((db, i) => `${i ? 'L' : 'M'}${f(fx(freqs[i], w))} ${y(db)}`).join('');
  let o = '';
  for (const [hz, label] of AXIS) o += `<path class="g-line" stroke-dasharray="1 4" d="M${f(fx(hz, w))} 0V${h}"/><text x="${f(fx(hz, w) + 4)}" y="${h - 4}">${label}</text>`;
  o += `<text x="4" y="${h - 4}">Hz</text><path class="g-line" d="M0 ${y(0)}H${w}"/><text x="4" y="${y(0) - 4}">0 dB</text>`;
  if (mode !== 'plain' && cut) o += `<path class="g-before" d="${path(before)}"/>`;
  o += `<path class="${mode === 'now' ? 'g-now' : 'g-after'}" d="${path(after)}"/>`;
  if (mode === 'now') o += `<text class="g-tag" x="${f(fx(3100, w))}" y="${y(-3) + 17}" text-anchor="middle">3.1 kHz</text>`;
  const what = mode === 'now' ? 'a 3 dB cut at 3.1 kHz is being made; the dashed line is the curve before' : mode === 'done' ? 'a 3 dB cut at 3.1 kHz; the dashed line is the curve before' : `a high-pass at ${hp} Hz`;
  return `<svg class="c-graph" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="EQ curve: ${what}.">${o}</svg>`;
}

export function spectrumGraph(w, h, { mode = 'now', band = '11', both = true, seed = 99 } = {}) {
  const bands = spectrumHz;
  const { before, after } = spectrumDemo(seed);
  const y = (db) => f(8 + ((-14 - db) / 34) * (h - 24));
  const path = (vals) => smooth(vals.map((db, i) => [fx(bands[i], w), y(db)]), h);
  let o = '';
  if (band) {
    const x0 = f(fx(2000, w));
    const x1 = f(fx(4000, w));
    o += `<g class="tk-${band}"><rect class="g-band" x="${x0}" y="0" width="${f(x1 - x0)}" height="${h}"/><path class="g-band-edge" d="M${x0} 0V${h}M${x1} 0V${h}"/></g>`;
  }
  for (const [hz, label] of AXIS) o += `<path class="g-tick" d="M${f(fx(hz, w))} ${h - 12}V${h}"/><text x="${f(fx(hz, w) + 4)}" y="${h - 4}">${label}</text>`;
  o += `<text x="4" y="${h - 4}">Hz</text>`;
  o += `<path class="${mode === 'now' ? 'g-fill is-now' : 'g-fill'}" d="${path(both ? after : before)}V${h}H0Z"/>`;
  if (both) o += `<path class="g-before" d="${path(before)}"/>`;
  o += `<path class="${mode === 'now' ? 'g-now' : 'g-after'}" d="${path(both ? after : before)}"/>`;
  return `<svg class="c-graph" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Spectrum${both ? ' before (dashed) and after' : ''}${band ? ', with the lead vocal\u2019s band from 2 to 4 kHz marked' : ''}.">${o}</svg>`;
}

// ---------------------------------------------------------------- the window's parts

export function topBar(L, s) {
  const t = s.transport;
  return `<header class="w-top">
    <div class="w-brand">${mark(24, s.stages.some((x) => x[1] === 'now'))}<span class="w-proj">${SONG.name}</span>${icon('chevron-down', 12)}</div>
    <div class="w-transport" role="group" aria-label="Transport">${button('', { ic: 'play', state: t === 'play' ? 'on' : '', title: 'Play' })}${button('', { ic: 'square', title: 'Stop' })}${button('', { ic: 'repeat', state: s.loop ? 'on' : '', title: 'Loop' })}</div>
    <div class="w-pos">${num(s.bar, 'big')}${lab('bar')}</div>
    <div class="w-pos">${num(s.time, 'big')}${lab(`of ${SONG.length}`)}</div>
    <div class="w-pos">${num(`${SONG.bpm} bpm`, 'mid')}${lab(SONG.key)}</div>
    <div class="w-loud">${lab('Loudness')}${meter(s.level, { w: 110, target: 0.86, clipped: false })}${num(`${M}${s.lufs} LUFS`)}${num(`${M}${s.peak} dBTP`, 'mut')}</div>
    ${stages(s.stages)}
  </header>`;
}

export function trackArea(L, s) {
  const rows = tracks
    .map((t) => trackHeader({ ...t, level: s.transport === 'play' ? Math.min(0.8, levelAt(t, s.timeline.playhead) * 0.72) : 0, state: s.states?.[t.id], locked: t.id === 'lead', selected: t.id === s.selected && s.states?.[t.id] !== 'now', solo: s.solo === t.id }, { withMeter: L.size === 'wide', withPan: L.size === 'wide' }))
    .join('');
  return `<section class="w-tl" aria-label="Timeline">
    <div class="w-tl-head">
      <div class="w-tl-corner">${toggle('Follow AI', { on: true })}<span class="w-cols"><span class="w-cols-what">loudness</span><span>listen</span><span>as is</span></span></div>
      <div class="w-tl-rows" role="group" aria-label="Tracks">${rows}</div>
    </div>
    <div class="w-tl-lanes">${timeline(L.size, s.timeline)}${s.toast ? `<div class="w-toast">${s.toast}</div>` : ''}</div>
  </section>`;
}

export function agent(L, s) {
  const a = s.agent;
  return `<aside class="w-agent" aria-label="Agent">
    <section class="ag-now"><p class="ag-now-line">${a.now}</p>${a.main}</section>
    <section class="ag-brief">${lab('Brief')}<p>Warm indie rock, about 3:30, vocals up front.</p><p class="mut small">Staged \u00b7 arrangement kept \u00b7 master at ${M}14 LUFS</p></section>
    ${a.banner ?? ''}
    <div class="ag-stream">${(L.size === 'wide' ? a.older ?? [] : []).join('')}${a.stream.join('')}</div>
    <div class="ag-foot">
      <p class="ag-status num">${a.status}</p>
      ${input('', { kind: 'area', placeholder: a.placeholder ?? 'Say what to change, or click something in the timeline' })}
      ${a.buttons.length ? `<div class="ag-btns">${a.buttons.join('')}</div>` : ''}
    </div>
  </aside>`;
}

export function detail(L, s) {
  const d = s.detail;
  return `<section class="w-detail" aria-label="${d.label ?? 'Selected track'}">
    <div class="dt-head">${d.head}</div>
    <div class="dt-body">${d.cards.join('')}</div>
  </section>`;
}

export function mainWindow(size, scene) {
  const L = layout(size);
  const s = scene(L);
  return `<div class="w-main" style="--row:${L.rowH}px;--ruler:${L.rulerH}px;--head:${L.headW}px;--agent:${L.agentW}px;--top:${L.top}px;--detail:${L.detailH}px">${topBar(L, s)}${trackArea(L, s)}${detail(L, s)}${agent(L, s)}</div>`;
}

// ---------------------------------------------------------------- shared content

const G = (L) => (L.size === 'wide' ? { eqW: 330, spW: 310, h: 150 } : { eqW: 266, spW: 234, h: 104 });
const selectedHead = (name, kind, extra = '') => `<span class="dt-title">${name}</span>${lab(kind)}${extra}`;

const busComp = (state = '') =>
  card({ n: 2, title: 'Bus compressor', state, body: [kv('Ratio', '2 : 1'), kv('Threshold', `${M}16.0 dB`), kv('Attack', '30 ms'), kv('Release', '120 ms'), kv('Reducing', '1.8 dB')].join('') });
const levels = (L, level, peak = `${M}11.8 dB`) =>
  card({ title: 'Levels', body: [kv('Volume', `${M}6.5 dB`), kv('Pan', 'centre'), kv('To Reverb', `${M}18.0 dB`), kv('Peak now', peak)].join('') + meter(level, { w: L.size === 'wide' ? 180 : 118, target: 0.86 }) });

const acts = {
  prep: fold('Prepare', '3 edits kept'),
  gain: activity('kept', 'All tracks \u00b7 gain', { reason: 'Clip gain set so peaks sit near \u221212 dB, leaving room for the mix.', measured: `Highest peak ${M}2.1 to ${M}11.6 dB`, time: '13:41', links: ['Show', 'Undo'] }),
  align: activity('kept', 'Bass \u00b7 timing', { reason: 'Moved 4 ms earlier, so it lines up with the kick.', measured: 'Correlation with kick 0.71 to 0.88', time: '13:43', links: ['Show', 'Undo'] }),
  fades: activity('kept', 'Lead vocal \u00b7 fades', { reason: '14 short fades at clip edges, so the cuts do not click.', measured: 'Clicks found 6 to 0', time: '13:44', links: ['Show', 'Undo'] }),
  bass: activity('kept', 'Bass \u00b7 compressor', { reason: 'Ratio 3 : 1 with a slow attack, so the low end is even between verse and chorus.', measured: 'Loudness range 7.2 to 4.1 LU', time: '14:18', links: ['Show', 'Undo'] }),
  vox: activity('kept', 'Lead vocal \u00b7 level', { reason: 'Rides of up to 1.5 dB, so quiet words in the verses stay in front.', measured: 'Loudness range 9.1 to 6.4 LU', time: '14:21', links: ['Show', 'Undo'] }),
  oh: activity('reverted', 'Overheads \u00b7 EQ', { reason: 'A 2 dB shelf above 10 kHz for air. It covered more of the vocal, so it was put back.', measured: 'Overlap 0.48 to 0.55', time: '14:24' }),
  gtrsDone: activity('kept', 'Guitars \u00b7 EQ', { reason: 'Cut 3 dB at 3.1 kHz, so the vocal is clear in the chorus.', measured: 'Overlap 2\u20134 kHz 0.62 to 0.41', time: '14:31', links: ['Show', 'Undo'] }),
  drums: activity('kept', 'Drums \u00b7 bus compressor', { reason: 'Ratio 2 : 1, about 2 dB of reduction, so kick and snare sit together.', measured: 'Crest factor 14.2 to 11.9 dB', time: '14:36', links: ['Show', 'Undo'] }),
  verb: activity('kept', 'Lead vocal \u00b7 reverb send', { reason: `Send raised to ${M}14 dB in the choruses only, for lift without washing out the verses.`, measured: 'Vocal level against the band unchanged', time: '14:44', links: ['Show', 'Undo'] }),
};

const idleStages = [['Prepare', 'kept', 'kept'], ['Arrange', 'kept', 'kept as it was'], ['Mix', 'todo', 'next'], ['Master', 'todo', 'to come']];
// Meters show a level only while the song plays.
const base = { bar: '1.1', time: '0:00.0', lufs: '19.8', peak: '7.1', level: 0, transport: 'stop' };

// ---------------------------------------------------------------- the six scenes

export const scenes = {
  idle: (L) => ({
    ...base,
    stages: idleStages,
    // No track is picked: the panel below shows the whole song
    selected: null,
    timeline: { playhead: 1, label: 'Timeline: 14 tracks over 8 sections. Nothing is being changed.' },
    detail: {
      label: 'The whole song',
      head: selectedHead(SONG.name, 'the whole song'),
      cards: [
        card({ title: 'Loudness', note: `for streaming: ${M}14.0 LUFS`, body: [kv('Loudness', `${M}19.8 LUFS`), kv('To the target', '5.8 LU under'), kv('True peak', `${M}7.1 dBTP`), kv('Peak now', 'no signal')].join('') + meter(0, { w: L.size === 'wide' ? 180 : 118 }) }),
        card({ title: 'Spectrum', note: 'the whole mix', wide: true, body: spectrumGraph(G(L).spW, G(L).h, { mode: 'done', both: false, band: '' }) }),
        card({ title: 'Stereo', body: kv('Width now', 'no signal') + meter(0, { w: L.size === 'wide' ? 180 : 118 }) + kv('Over the song', 'wide') + kv('Lost in mono', `${M}0.8 dB`) }),
      ],
    },
    agent: {
      now: 'Prepare is approved. Mix is next.',
      main: button('Start mix', { kind: 'primary', ic: 'play' }),
      stream: [acts.prep, say(`<p>Arrange was skipped, because you chose to keep the arrangement.</p>`)],
      status: `Ready \u00b7 Prepare took 9 turns \u00b7 14,300 tokens`,
      buttons: [button('Compare A/B', { ic: 'headphones' })],
    },
  }),

  working: (L) => ({
    ...base,
    bar: '27.2', time: '1:00.7', lufs: '17.4', peak: '5.2', level: 0.62, transport: 'play',
    stages: [['Prepare', 'kept', 'kept'], ['Arrange', 'kept', 'kept as it was'], ['Mix', 'now', 'edit 6 of 40'], ['Master', 'todo', 'to come']],
    states: { bass: 'changed', vox: 'changed', gtrs: 'now' },
    selected: 'gtrs',
    timeline: { playhead: 27.3, now: 'gtrs', measure: 'C1', label: 'Timeline: 14 tracks over 8 sections. The Guitars bus is being changed, and Chorus 1 is being measured.' },
    detail: {
      head: selectedHead('Guitars', 'bus \u00b7 Guitar L, Guitar R', `<span class="dt-now">${sign('now')}${STATES.now}</span>`),
      cards: [
        card({ n: 1, title: 'EQ', note: 'band 4 of 8', state: 'now', fixed: true, body: eqGraph(G(L).eqW, G(L).h) + kv('Cut at 3.1 kHz', `${M}3.0 dB`, { was: '0.0' }) }),
        busComp(),
        levels(L, 0.55),
        card({ title: 'Before and after', note: 'spectrum', wide: true, body: spectrumGraph(G(L).spW, G(L).h) + `<div class="c-kv"><span class="lab"><i class="sw tk-11"></i>Overlap with Lead vocal</span>${num('0.62 before')}</div>` }),
      ],
    },
    agent: {
      now: 'Mix is under way. Its edits are listed as they are made.',
      main: button('Stop', { kind: 'primary', ic: 'square' }),
      older: [acts.prep, acts.bass],
      stream: [
        acts.vox,
        acts.oh,
        message('The guitars bury the vocal here.', { context: ['Chorus 1 \u00b7 bars 25\u201332'] }),
        activity('now', 'Guitars \u00b7 EQ', { reason: 'Cutting 3 dB at 3.1 kHz, so the vocal is clear in the chorus.', measured: 'Overlap 2\u20134 kHz: 0.62 before \u00b7 measuring bars 25\u201332\u2026', time: '0:08' }),
      ],
      status: `Mix \u00b7 turn 23 of 80 \u00b7 41,200 tokens`,
      buttons: [],
    },
  }),

  waiting: (L) => ({
    ...base,
    bar: '25.1', time: '0:55.4', lufs: '16.1', peak: '3.2', level: 0.68, transport: 'play',
    stages: [['Prepare', 'kept', 'kept'], ['Arrange', 'kept', 'kept as it was'], ['Mix', 'waiting', 'your turn'], ['Master', 'todo', 'to come']],
    states: { drums: 'changed', bass: 'changed', gtrs: 'changed', vox: 'changed', bv: 'changed', verb: 'changed' },
    selected: 'gtrs',
    timeline: { playhead: 25, label: 'Timeline: 14 tracks over 8 sections. The mix is finished and waits for approval; six tracks were changed.' },
    detail: {
      head: selectedHead('Guitars', 'bus \u00b7 Guitar L, Guitar R', `<span class="dt-state">${sign('changed')}Changed in Mix \u00b7 2 edits</span>`),
      cards: [
        card({ n: 1, title: 'EQ', note: 'band 4 of 8', fixed: true, body: eqGraph(G(L).eqW, G(L).h, { mode: 'done' }) + kv('Cut at 3.1 kHz', `${M}3.0 dB`, { was: '0.0' }) }),
        busComp(),
        levels(L, 0.52, `${M}12.4 dB`),
        card({ title: 'Before and after', note: 'spectrum', wide: true, body: spectrumGraph(G(L).spW, G(L).h, { mode: 'done' }) + `<div class="c-kv"><span class="lab"><i class="sw tk-11"></i>Overlap with Lead vocal</span>${num('0.41', '')}</div>` }),
      ],
    },
    agent: {
      now: 'Mix is done. Listen, then approve.',
      main: button('Approve mix', { kind: 'primary', ic: 'check' }),
      older: [acts.prep, acts.bass, acts.vox, acts.oh],
      stream: [
        acts.gtrsDone,
        acts.verb,
        activity('waiting', 'Mix \u00b7 23 edits', { reason: '19 kept, 4 reverted. Measured against the start of the stage, at matched loudness:', measured: `Loudness ${M}19.8 to ${M}16.1 LUFS \u00b7 vocal overlap in choruses 0.62 to 0.41`, time: '14:52' }),
        say(`<p>Two things a measurement cannot settle:</p><ul><li><span>The snare reverb in the bridge</span>${link('Play')}</li><li><span>Whether the vocal is far enough forward in verse 2</span>${link('Play')}</li></ul>`, { label: 'Needs your ear' }),
      ],
      status: `Mix \u00b7 finished in 61 turns \u00b7 118,900 tokens`,
      placeholder: 'Say what to change',
      buttons: [button('Compare A/B', { ic: 'headphones' })],
    },
  }),

  ab: (L) => {
    const w = scenes.waiting(L);
    return {
      ...w,
      bar: '28.3', time: '1:03.2', transport: 'play', loop: true, level: 0.66, lufs: '19.8', peak: '6.9',
      timeline: { playhead: 28.6, loop: [25, 32], label: 'Timeline: Chorus 1, bars 25 to 32, is playing in a loop while two versions are compared.' },
      detail: {
        label: 'Compare',
        head: `<span class="dt-title">Compare</span>${seg(['A', 'B'], 'B')}${tag(`Matched loudness \u00b7 B played 3.7 dB quieter`, { ic: 'gauge' })}<span class="dt-sp"></span>${button('Close', { small: true, ic: 'x' })}`,
        cards: [
          card({ title: 'A', note: 'checkpoint', fixed: true, body: input('Before mix \u00b7 14:02', { kind: 'select' }) + kv('Loudness', `${M}19.8 LUFS`) + kv('Range', '9.1 LU') + kv('True peak', `${M}7.1 dBTP`) }),
          card({ title: 'B', note: 'checkpoint \u00b7 playing', fixed: true, state: '', body: input('Mix \u00b7 now', { kind: 'select' }) + kv('Loudness', `${M}16.1 LUFS`) + kv('Range', '6.4 LU') + kv('True peak', `${M}3.2 dBTP`) }),
          card({ title: 'What changed', body: [kv('Tracks changed', '6 of 14'), kv('Edits kept', '19'), kv('Vocal overlap', '0.41', { was: '0.62' }), kv('Low end range', '4.1 LU', { was: '7.2' })].join('') + `<p>Switch with the A and B buttons or keys while it plays. There is no gap.</p>` }),
          card({ title: 'Spectrum', note: 'A dashed \u00b7 B solid \u00b7 master', wide: true, body: spectrumGraph(G(L).spW, G(L).h, { mode: 'done', band: '', seed: 12 }) }),
        ],
      },
      agent: { ...w.agent, buttons: [button('Compare A/B', { ic: 'headphones', state: 'on' })] },
    };
  },

  crash: (L) => ({
    ...base,
    bar: '27.2', time: '1:00.7', lufs: '17.4', peak: '5.2', level: 0.0,
    stages: [['Prepare', 'kept', 'kept'], ['Arrange', 'kept', 'kept as it was'], ['Mix', 'paused', 'paused at edit 6'], ['Master', 'todo', 'to come']],
    states: { bass: 'changed', vox: 'changed', gtrs: 'failed' },
    selected: 'gtrs',
    timeline: { playhead: 27.3, label: 'Timeline: 14 tracks over 8 sections. Playback has stopped; a plugin on the Guitars bus stopped working.' },
    toast: toast('Engine restarted in 6 s. The project is as it was at 14:31:07.', { kind: 'ok' }),
    detail: {
      head: selectedHead('Guitars', 'bus \u00b7 Guitar L, Guitar R', `<span class="dt-state is-failed">${sign('failed')}A plugin stopped working</span>`),
      cards: [
        card({ n: 1, title: 'EQ', note: 'band 4 of 8', fixed: true, body: eqGraph(G(L).eqW, G(L).h, { mode: 'plain', cut: false }) + kv('Cut at 3.1 kHz', 'not made') }),
        card({ n: 2, title: 'Tape Deck 2', maker: 'VST3 \u00b7 Northfield Audio', state: 'crashed', body: `<p>Bypassed since 14:31. Its settings are kept.</p><div class="c-card-btns">${button('Try again', { small: true, ic: 'refresh-cw' })}${button('Open its window', { small: true, state: 'disabled' })}</div>` }),
        busComp().replace('>2<', '>3<'),
        levels(L, 0, 'no signal'),
      ],
    },
    agent: {
      banner: banner('A plugin stopped working', 'Tape Deck 2 on Guitars. The engine restarted and your project is as it was. The plugin is bypassed, so the guitars sound different until it is back.', [button('Try again', { ic: 'refresh-cw' }), button('Keep it bypassed')], { kind: 'danger' }),
      now: 'Mix is paused at edit 6 of 40.',
      main: button('Resume mix', { kind: 'primary', ic: 'play' }),
      older: [acts.prep],
      stream: [
        acts.bass,
        acts.vox,
        activity('failed', 'Guitars \u00b7 EQ', { reason: 'The cut at 3.1 kHz was not finished when the plugin stopped. It has been put back, so nothing is half done.', measured: 'Edit 6 of 40 \u00b7 not counted', time: '14:31' }),
      ],
      status: `Mix \u00b7 paused at edit 6 of 40 \u00b7 41,200 tokens`,
      buttons: [button('Compare A/B', { ic: 'headphones' })],
    },
  }),

  limit: (L) => ({
    ...base,
    bar: '49.1', time: '1:50.8', lufs: '16.9', peak: '4.4', level: 0.6, transport: 'play',
    stages: [['Prepare', 'kept', 'kept'], ['Arrange', 'kept', 'kept as it was'], ['Mix', 'paused', 'plan limit'], ['Master', 'todo', 'to come']],
    states: { drums: 'changed', bass: 'changed', gtrs: 'changed', vox: 'changed' },
    selected: 'drums',
    timeline: { playhead: 49, label: 'Timeline: 14 tracks over 8 sections. The mix is paused; four tracks were changed so far.' },
    detail: {
      head: selectedHead('Drums', 'bus \u00b7 Kick, Snare, Overheads', `<span class="dt-state">${sign('changed')}Changed in Mix \u00b7 1 edit</span>`),
      cards: [
        card({ n: 1, title: 'Bus compressor', fixed: true, body: [kv('Ratio', '2 : 1'), kv('Threshold', `${M}14.0 dB`), kv('Attack', '30 ms'), kv('Release', 'auto'), kv('Reducing', '2.1 dB')].join('') }),
        card({ n: 2, title: 'EQ', state: 'bypassed', body: `<p>Bypassed by you at 14:40. The AI leaves a bypassed device alone.</p>` }),
        levels(L, 0.64, `${M}8.9 dB`),
        card({ title: 'Before and after', note: 'spectrum', wide: true, body: spectrumGraph(G(L).spW, G(L).h, { mode: 'done', band: '', seed: 5 }) }),
      ],
    },
    agent: {
      banner: banner('Your Claude plan has reached its limit', 'The mix is paused after edit 17 of 40. Everything up to the last finished edit is kept. The plan says the limit resets at 16:00.', [button('Resume now', { ic: 'refresh-cw' })], { kind: 'warn' }),
      now: 'Mix is paused: your plan reached its limit.',
      main: button('Resume mix', { kind: 'primary', ic: 'play' }),
      older: [acts.prep, acts.bass, acts.vox],
      stream: [acts.gtrsDone, acts.drums, activity('paused', 'Mix \u00b7 edit 18', { reason: 'Not started. When you resume, the AI gets the project as it is now and the list of what was done.', time: '14:58' })],
      status: `Mix \u00b7 paused \u00b7 turn 52 of 80 \u00b7 96,400 tokens`,
      buttons: [button('Compare A/B', { ic: 'headphones' })],
    },
  }),
};

export const mainCss = tk(`
.w-main{width:100%;height:100%;display:grid;grid-template-columns:minmax(0,1fr) var(--agent);grid-template-rows:var(--top) minmax(0,1fr) var(--detail);background:$bg;overflow:hidden}
.w-top{grid-column:1/3;display:flex;align-items:center;gap:16px;padding:0 14px 0 12px;background:$panel;border-bottom:$thin solid $line;min-width:0}
.w-transport+.w-pos,.w-pos+.w-pos+.w-pos,.w-loud{align-self:stretch;border-left:$thin solid $line;padding-left:16px}
.w-transport+.w-pos,.w-pos+.w-pos+.w-pos{justify-content:center}
.w-loud{align-content:center}
.w-brand{display:flex;align-items:center;gap:9px;width:calc(var(--head) - 112px);flex:none}
.w-proj{font-size:$s-title;font-weight:$w-strong;line-height:1;white-space:nowrap}
.w-brand>.ic{flex:none;margin-left:-4px;color:$muted}
.w-transport{display:flex;gap:$sp2}
.w-pos{display:flex;flex-direction:column;gap:3px}
.w-pos .big{font-size:$s-title;line-height:1}
.w-pos .mid{font-size:$s-small;line-height:16px}
.w-loud{display:grid;grid-template-columns:auto auto;gap:5px 10px;align-items:center}
.w-loud .num{font-size:$s-small;line-height:1}
.w-top .c-stages{margin-left:auto}
/* Where the bar is too narrow for all of it (in the app, where the system's buttons for the window stand in its
   corner), it leaves parts out (window.tsx), and nothing in it is pressed together or goes on to a second line */
.w-top>*{flex:none}
.w-loud .num{white-space:nowrap}
.w-top.is-tight{gap:$sp4}
.w-top.is-tight .w-transport+.w-pos,.w-top.is-tight .w-loud{padding-left:$sp4}
.w-top.is-tight>.w-pos+.w-pos+.w-pos{display:none}
.w-top.is-tighter .c-stage-note{display:none}

.w-tl{display:grid;grid-template-columns:var(--head) minmax(0,1fr);background:$sunken;overflow:hidden;min-height:0}
.w-tl-head{background:$panel;border-right:$thin solid $line;overflow:clip;min-width:0;min-height:0}
.w-tl-corner{position:relative;z-index:1;background:$panel;height:var(--ruler);display:flex;flex-direction:column;justify-content:space-between;padding:6px $sp3 3px 10px;border-bottom:$thin solid $line}
.w-tl-corner .c-sw{font-family:$f-data;font-size:$s-label;letter-spacing:$t-label;text-transform:uppercase}
.w-cols{display:flex;justify-content:flex-end;gap:5px;font-size:$s-label;line-height:1.2;color:$muted;white-space:nowrap}
.w-cols span:nth-last-child(2){width:40px;text-align:center}
.w-cols .w-cols-what{margin-right:auto}
.w-cols span:last-child{width:26px;text-align:center}
.w-tl-lanes{position:relative;min-width:0}
.w-toast{position:absolute;left:$sp4;bottom:$sp4}

.w-detail{background:$panel;border-top:$thin solid $line;padding:10px 14px $sp4;display:flex;flex-direction:column;gap:$sp3;min-height:0;min-width:0}
.dt-head{display:flex;align-items:center;gap:10px;min-height:20px}
.dt-title{font-size:$s-title;font-weight:$w-strong;line-height:$l-tight}
.dt-now,.dt-state{margin-left:auto;display:flex;align-items:center;gap:7px;font-family:$f-data;font-size:$s-label;letter-spacing:$t-label;text-transform:uppercase;font-weight:$w-bold;white-space:nowrap}
.dt-now{color:$signal}
.dt-state.is-failed{color:$danger}
.dt-sp{flex:1}
.dt-body{display:flex;gap:10px;flex:1;min-height:0}
.w-detail .c-state{padding:$sp3;margin:auto}
.w-detail .c-meter{margin-top:2px}

.w-agent{grid-column:2;grid-row:2/4;background:$panel;border-left:$thin solid $line;display:flex;flex-direction:column;min-height:0;min-width:0}
.ag-now{padding:$sp4 14px;border-bottom:$thin solid $line;background:$raised;display:flex;flex-direction:column;gap:$sp3}
.ag-now-line{font-weight:$w-bold}
.ag-brief{padding:$sp4 14px;border-bottom:$thin solid $line;display:flex;flex-direction:column;gap:$sp2}
.small{font-size:$s-small}
.w-agent>.c-banner{margin:$sp4 14px 0;flex-direction:column;align-items:flex-start;gap:$sp3}
.w-agent>.c-banner>.ic{display:none}
.w-agent>.c-banner>div:first-of-type{gap:$sp2}
.ag-stream{flex:1;min-height:0;padding:$sp4 14px;display:flex;flex-direction:column;gap:$sp3;justify-content:flex-end;overflow:hidden}
.ag-foot{padding:10px 14px 14px;border-top:$thin solid $line;display:flex;flex-direction:column;gap:9px}
.ag-status{font-size:$s-label;color:$muted}
.ag-btns{display:flex;gap:$sp3;position:relative}
.ag-btns .c-btn{flex:1}
`);
