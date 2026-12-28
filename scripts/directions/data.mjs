// The identity directions (SPEC Appendix B, step 1): every colour, typeface and
// sentence the directions page shows comes from this file. The page generator
// and the contrast check both read it, so what is checked is what is shown.

import { mix } from '../lib/color.mjs';

// How much of a track's colour a clip is filled with, over the lane ground.
export const CLIP_FILL = 0.24;
// How strongly a bus's summed level is drawn, per direction (a bus has no clips).
export const BUS_WAVE = { a: 0.7, b: 0.72, c: 0.7 };
// The tint of the lanes where the AI is measuring, and of a marked band in a graph.
export const MEASURE_TINT = 0.07;
export const BAND_TINT = 0.16;

// The directions page's own colours and type. Neutral, so it favours no direction.
export const page = {
  tokens: {
    ground: '#111213',
    card: '#191A1C',
    line: '#2D2F33',
    outline: '#73777D',
    text: '#ECEDEE',
    muted: '#A9ADB2',
    paper: '#F3F1EC', // the light ground the marks are tried on
    ink: '#151617', // one-colour marks on paper
  },
  font: 'Inter',
};

export const fonts = [
  { family: 'Inter', dir: 'inter', file: 'inter-latin-wght-normal.woff2', weight: '100 900' },
  { family: 'Fraunces', dir: 'fraunces', file: 'fraunces-latin-opsz-normal.woff2', weight: '100 900' },
  { family: 'Hanken Grotesk', dir: 'hanken-grotesk', file: 'hanken-grotesk-latin-wght-normal.woff2', weight: '100 900' },
  { family: 'Space Grotesk', dir: 'space-grotesk', file: 'space-grotesk-latin-wght-normal.woff2', weight: '300 700' },
  { family: 'Space Mono', dir: 'space-mono', file: 'space-mono-latin-400-normal.woff2', weight: '400' },
  { family: 'Space Mono', dir: 'space-mono', file: 'space-mono-latin-700-normal.woff2', weight: '700' },
  { family: 'Atkinson Hyperlegible Next', dir: 'atkinson-hyperlegible-next', file: 'atkinson-hyperlegible-next-latin-wght-normal.woff2', weight: '200 800' },
  { family: 'Atkinson Hyperlegible Mono', dir: 'atkinson-hyperlegible-mono', file: 'atkinson-hyperlegible-mono-latin-wght-normal.woff2', weight: '200 800' },
];

export const directions = [
  {
    id: 'a',
    name: 'Lacquer',
    startingPoint: 'The groove as a line',
    idea: 'A track is one line cut in time: on a record it winds into a spiral, on screen it runs out as the timeline, and the one cold light is the point where the line is being cut right now.',
    mood: 'Warm, dim and quiet, like a listening room late at night. Brown-black grounds, bone text, earth-coloured tracks, hairlines instead of boxes.',
    markNote: 'The groove unwinds into a straight line, the timeline, and ends in the bright point: now. In one colour the point stays, as a dot.',
    tokens: {
      ground: { base: '#16120F', panel: '#1D1814', raised: '#28211B', sunken: '#110E0B' },
      line: '#3A3129',
      outline: '#85786A',
      text: '#F0E7D9',
      muted: '#B5A998',
      signal: '#62D6FF',
      onSignal: '#04222D',
      ok: '#93CE8E',
      warn: '#EDA53C',
      danger: '#FF7059',
      focus: '#F0E7D9',
      tracks: {
        drums: '#D0805D',
        bass: '#C9A552',
        guitars: '#94B06A',
        keys: '#62AFA2',
        vocal: '#8AA5DA',
        backing: '#B595D2',
        bus: '#A3978A',
      },
    },
    type: {
      display: { family: 'Fraunces', use: 'Names and titles: the project, a stage, a panel. Never smaller than 14 px.', weight: 500 },
      ui: { family: 'Hanken Grotesk', use: 'Everything else people read, and all numbers.', weight: 400 },
      num: { family: 'Hanken Grotesk', use: null, weight: 500 },
    },
    shape: 'Corners of 2 px. Panels are divided by hairlines, not boxed. A waveform is drawn as a single trace.',
    strengths: [
      'The calmest of the three for long sessions: one cold light in a warm room is impossible to miss, and nothing else competes with it.',
      'The line carries through everything: the mark, the playhead, the activity list as a line of points, the stage progress.',
      'Cyan is far from red, amber and green, so the signal cannot be mistaken for a level or a warning, including with colour blindness.',
    ],
    risks: [
      'The serif gives it a hi-fi, sleeve-notes character. That can feel nostalgic for a tool whose point is that it is new.',
      'A spiral is the least exact shape at 16 px. The small sizes use one turn less, drawn heavier.',
      'Earth-coloured tracks are closer together than brighter ones, so the full set of 12 will be the hardest to keep distinct.',
    ],
  },
  {
    id: 'b',
    name: 'Offbeat',
    startingPoint: 'The groove as rhythm',
    idea: 'A groove is a steady grid with one beat held a little late: everything sits on the grid except the one bright thing, and that is whatever the AI is moving.',
    mood: 'Graphic and exact, like a drum machine panel. Graphite grounds, square corners, labels in capitals, and a single highlighter lime.',
    markNote: 'Nine beats on a grid. One is late, and lit. In one colour the late beat is still the one out of line.',
    tokens: {
      ground: { base: '#0E0F11', panel: '#15171A', raised: '#1F2226', sunken: '#090A0B' },
      line: '#2C3036',
      outline: '#767E87',
      text: '#F2F4F5',
      muted: '#A4ACB4',
      signal: '#C8F23A',
      onSignal: '#141B00',
      ok: '#56D3A8',
      warn: '#FFB340',
      danger: '#FF6A62',
      focus: '#F2F4F5',
      tracks: {
        drums: '#D87A5C',
        bass: '#C9A247',
        guitars: '#46A7C2',
        keys: '#7B8AE0',
        vocal: '#B57AD6',
        backing: '#D56F9E',
        bus: '#8F979F',
      },
    },
    type: {
      display: { family: 'Space Grotesk', use: 'Everything people read. Titles are the same face, heavier.', weight: 600 },
      ui: { family: 'Space Grotesk', use: null, weight: 400 },
      num: { family: 'Space Mono', use: 'Numbers, units and the small labels in capitals.', weight: 400 },
    },
    shape: 'Square corners, 1 px outlines, a visible beat grid. A waveform is drawn in steps. The thing being changed gets corner brackets.',
    strengths: [
      'The strongest and most ownable mark: it works at 16 px with no special small version, and the idea is clear in one colour.',
      'The four stages become four beats in a bar, so the stage progress is the mark\'s own pattern.',
      'The grid suits what the screen really is: bars, beats, tracks and measured values.',
    ],
    risks: [
      'The loudest of the three. Lime on graphite is tiring if it is used for anything but the one thing the AI is doing.',
      'Capitals in a monospaced face are slower to read, so they must stay on labels of one or two words.',
      'A grid of squares is close to how drum machines and pad controllers look. It needs care not to read as an instrument you can play.',
    ],
  },
  {
    id: 'c',
    name: 'Keeper',
    startingPoint: 'The keeper',
    idea: 'Many parts, one track: every part is a line with its own colour, the lines run together into one, and the lamp is lit at the place where the keeper is joining them now.',
    mood: 'Calm and clear, like a lamp in a dark room. Blue-black grounds, soft rounded panels, lines that show which track feeds which bus.',
    markNote: 'Three lines run together at one lit point and leave as one: parts in, a track out. It is also the summing point of a mixer.',
    tokens: {
      ground: { base: '#0D111A', panel: '#151B28', raised: '#1F2738', sunken: '#0A0D14' },
      line: '#2C364A',
      outline: '#7482A0',
      text: '#EAEEF6',
      muted: '#A7B1C6',
      signal: '#FFC44D',
      onSignal: '#2B1B00',
      ok: '#8FD6B9',
      warn: '#FF9A70',
      danger: '#FF7088',
      focus: '#EAEEF6',
      tracks: {
        drums: '#E0906F',
        bass: '#B7AD72',
        guitars: '#80C492',
        keys: '#5FBCCB',
        vocal: '#8FA8F4',
        backing: '#BC98E6',
        bus: '#98A3BA',
      },
    },
    type: {
      display: { family: 'Atkinson Hyperlegible Next', use: 'Everything people read. Made so that letters and figures cannot be mistaken for each other.', weight: 600 },
      ui: { family: 'Atkinson Hyperlegible Next', use: null, weight: 400 },
      num: { family: 'Atkinson Hyperlegible Mono', use: 'Numbers and units: dB, Hz, LUFS, bars and times.', weight: 400 },
    },
    shape: 'Corners of 10 px. Each region is its own panel on the window ground. A waveform is a soft filled shape.',
    strengths: [
      'It explains the product: parts come in, one track goes out. The same lines show the routing beside the track names, so the motif does a job.',
      'The friendliest to read. The typeface was made for legibility, which helps with rows of dB and Hz values.',
      'Rounded, separate panels make it obvious which part of the window is the AI\'s and which is the music.',
    ],
    risks: [
      'Amber sits beside warning orange and clipping red. The signs keep them apart, but the colour alone does less than in the other two.',
      'The mark is close to a "merge" sign. It is the least surprising of the three.',
      'Rounded panels with gaps cost space at 1280 x 800: the timeline is about 30 px smaller each way than in the others.',
    ],
  },
];

// Every colour pair a direction uses, with the ratio it must meet:
// 4.5 for text, 3 for signs and outlines (SPEC Appendix B).
export function pairs(d) {
  const t = d.tokens;
  const list = [];
  const add = (fg, fgName, bg, bgName, min, what) => list.push({ fg, fgName, bg, bgName, min, what });
  const grounds = Object.entries(t.ground);

  for (const [name, bg] of grounds) {
    add(t.text, 'text', bg, name, 4.5, 'text');
    add(t.muted, 'muted', bg, name, 4.5, 'text');
    add(t.outline, 'outline', bg, name, 3, 'outline');
    add(t.signal, 'signal', bg, name, 4.5, 'text');
    add(t.focus, 'focus', bg, name, 3, 'outline');
  }
  add(t.onSignal, 'onSignal', t.signal, 'signal', 4.5, 'text');
  add(t.ground.base, 'base', t.text, 'text', 4.5, 'text'); // the filled primary button
  for (const status of ['ok', 'warn', 'danger']) {
    for (const [name, bg] of grounds) add(t[status], status, bg, name, 4.5, 'text');
  }
  for (const [name, colour] of Object.entries(t.tracks)) {
    const fill = mix(colour, t.ground.sunken, CLIP_FILL);
    add(colour, `track.${name}`, t.ground.sunken, 'sunken', 3, 'sign');
    add(colour, `track.${name}`, t.ground.panel, 'panel', 3, 'sign');
    add(colour, `track.${name}`, fill, `clip.${name}`, 3, 'sign');
    add(t.text, 'text', fill, `clip.${name}`, 4.5, 'text');
    add(t.signal, 'signal', fill, `clip.${name}`, 3, 'outline');
    add(t.muted, 'muted', fill, `clip.${name}`, 3, 'outline'); // the dashed edge of a clip left as is
  }
  // Lanes where the AI is measuring are tinted with the signal colour.
  const measured = mix(t.signal, t.ground.sunken, MEASURE_TINT);
  add(t.signal, 'signal', measured, 'measured', 4.5, 'text');
  add(t.text, 'text', measured, 'measured', 3, 'sign');
  for (const [name, colour] of Object.entries(t.tracks)) {
    add(colour, `track.${name}`, measured, 'measured', 3, 'sign');
    // A bus's level is drawn fainter than a clip's waveform.
    const faint = mix(colour, t.ground.sunken, BUS_WAVE[d.id]);
    add(faint, `bus.${name}`, t.ground.sunken, 'sunken', 3, 'sign');
    add(mix(colour, measured, BUS_WAVE[d.id]), `bus.${name}`, measured, 'measured', 3, 'sign');
  }
  // Axis labels and curves over the lead vocal's band in the spectrum graph.
  const band = mix(t.tracks.vocal, t.ground.sunken, BAND_TINT);
  add(t.muted, 'muted', band, 'band', 4.5, 'text');
  add(t.signal, 'signal', band, 'band', 3, 'sign');
  return list;
}

export function pagePairs() {
  const p = page.tokens;
  const list = [];
  const add = (fg, fgName, bg, bgName, min, what) => list.push({ fg, fgName, bg, bgName, min, what });
  for (const [name, bg] of [['ground', p.ground], ['card', p.card]]) {
    add(p.text, 'text', bg, name, 4.5, 'text');
    add(p.muted, 'muted', bg, name, 4.5, 'text');
    add(p.outline, 'outline', bg, name, 3, 'outline');
  }
  add(p.ink, 'ink', p.paper, 'paper', 4.5, 'text');
  // Each direction's mark on the light paper, in one colour.
  return list;
}
