// What the detail panel works out, apart from the window: the EQ's curve, and what the cards say of each effect
// and of a track's levels.
//
// The curve is held against a table of curves, engine/tests/eq_curves.json, and so is the engine's own
// (engine/tests/effects_test.cpp, which also holds that one against the sound). The table is written from here:
// GK_UPDATE_CURVES=1 makes it anew, and the engine's test says whether it still is what the engine does.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { eqHz } from '../../../packages/design/src/graph-places.ts';
import { EFFECTS, type ParameterValues, type Plugin, type Project, type Track } from '../../../packages/protocol/src/generated.ts';
import { deviceCards, kindOf, levelRows, outsideRows, valuesOf } from '../src/window/detail/cards.ts';
import { eqResponse, eqSections } from '../src/window/detail/eq.ts';
import { frequency, pan, plain } from '../src/window/words.ts';

const minus = '\u2212';
const table = resolve(import.meta.dirname, '../../../engine/tests/eq_curves.json');

const eq = (set: ParameterValues): ParameterValues => valuesOf({ id: 'plg_eq', type: 'eq', bypass: false, parameters: set, state: null });

// The settings the table has curves for: each kind of filter by itself, at its edges, and all of them at once
const cases: Array<{ name: string; rate: number; parameters: ParameterValues }> = [
  { name: 'nothing switched on', rate: 48000, parameters: {} },
  { name: 'a high-pass of 12 dB an octave', rate: 48000, parameters: { 'highPass.on': true, 'highPass.frequencyHz': 80 } },
  { name: 'a high-pass of 24 dB an octave', rate: 48000, parameters: { 'highPass.on': true, 'highPass.frequencyHz': 120, 'highPass.slopeDbPerOctave': 24 } },
  { name: 'a narrow cut', rate: 48000, parameters: { 'band4.on': true, 'band4.frequencyHz': 3100, 'band4.gainDb': -3, 'band4.q': 1.4 } },
  { name: 'a wide boost', rate: 44100, parameters: { 'band2.on': true, 'band2.frequencyHz': 250, 'band2.gainDb': 7.5, 'band2.q': 0.3 } },
  { name: 'a low shelf', rate: 48000, parameters: { 'band1.on': true, 'band1.shape': 'lowShelf', 'band1.frequencyHz': 120, 'band1.gainDb': 4 } },
  { name: 'a high shelf', rate: 96000, parameters: { 'band8.on': true, 'band8.shape': 'highShelf', 'band8.frequencyHz': 8000, 'band8.gainDb': -6, 'band8.q': 1 } },
  { name: 'a low-pass of 24 dB an octave', rate: 48000, parameters: { 'lowPass.on': true, 'lowPass.frequencyHz': 12000, 'lowPass.slopeDbPerOctave': 24 } },
  { name: 'a band that is on without gain, and one with gain that is off', rate: 48000, parameters: { 'band3.on': true, 'band3.gainDb': 0, 'band5.on': false, 'band5.gainDb': 9 } },
  { name: 'a band tuned above what the rate can carry', rate: 44100, parameters: { 'band7.on': true, 'band7.frequencyHz': 20000, 'band7.gainDb': 12, 'band7.q': 4, 'lowPass.on': true, 'lowPass.frequencyHz': 20000 } },
  { name: 'the largest gains and the sharpest band', rate: 88200, parameters: { 'band1.on': true, 'band1.gainDb': -24, 'band1.q': 18, 'band6.on': true, 'band6.gainDb': 24, 'band6.q': 0.1 } },
  {
    name: 'everything at once',
    rate: 48000,
    parameters: {
      'highPass.on': true,
      'highPass.frequencyHz': 45,
      'highPass.slopeDbPerOctave': 24,
      'band1.on': true,
      'band1.shape': 'lowShelf',
      'band1.frequencyHz': 90,
      'band1.gainDb': 2.5,
      'band3.on': true,
      'band3.frequencyHz': 420,
      'band3.gainDb': -4.5,
      'band3.q': 2.2,
      'band5.on': true,
      'band5.frequencyHz': 2800,
      'band5.gainDb': 3,
      'band5.q': 0.9,
      'band8.on': true,
      'band8.shape': 'highShelf',
      'band8.frequencyHz': 10000,
      'band8.gainDb': 5,
      'lowPass.on': true,
      'lowPass.frequencyHz': 18000,
      outputGainDb: -1.5,
    },
  },
];
// Where each curve is written down: 25 places from 20 Hz to 20 kHz, evenly by pitch
const places = Array.from({ length: 25 }, (_, i) => Number((20 * 10 ** (i / 8)).toPrecision(6)));

interface Curves {
  about: string;
  cases: Array<{ name: string; rate: number; parameters: ParameterValues; curve: Array<[hz: number, db: number]> }>;
}

describe('the EQ\'s curve, as the window works it out', () => {
  const made: Curves = {
    about: 'Curves of the bundled EQ: what it does to a tone of each frequency, in dB. Written by apps/desktop/test/detail-parts.test.ts (GK_UPDATE_CURVES=1) from the window\'s own working out, and held against the engine\'s by engine/tests/effects_test.cpp.',
    cases: cases.map((one) => {
      const response = eqResponse(eq(one.parameters), one.rate);
      return { ...one, curve: places.map((hz) => [hz, Number(response(hz).toFixed(9))]) };
    }),
  };

  test('is the table of curves that the engine\'s own is held against', () => {
    // One curve to a line: the table is read by people too
    const written = `{\n "about": ${JSON.stringify(made.about)},\n "cases": [\n${made.cases.map((one) => `  ${JSON.stringify(one)}`).join(',\n')}\n ]\n}\n`;
    if (process.env.GK_UPDATE_CURVES === '1') writeFileSync(table, written);
    expect(existsSync(table), `${table} is not there. GK_UPDATE_CURVES=1 writes it.`).toBe(true);
    const kept = JSON.parse(readFileSync(table, 'utf8')) as Curves;
    expect(kept.cases.map((one) => one.name)).toEqual(made.cases.map((one) => one.name));
    for (const [i, one] of kept.cases.entries()) {
      expect(one.parameters, one.name).toEqual(made.cases[i]!.parameters);
      expect(one.rate, one.name).toBe(made.cases[i]!.rate);
      for (const [j, [hz, db]] of one.curve.entries()) {
        expect(hz).toBe(places[j]);
        expect(Math.abs(db - made.cases[i]!.curve[j]![1]), `${one.name} at ${hz} Hz`).toBeLessThan(1e-6);
      }
    }
  });

  test('with nothing switched on it is flat, and it has no filters', () => {
    const response = eqResponse(eq({}), 48000);
    for (const hz of eqHz) expect(response(hz)).toBe(0);
    expect(eqSections(eq({}), 48000).sections).toHaveLength(0);
    // A band that is on without gain is no filter either
    expect(eqSections(eq({ 'band2.on': true }), 48000).sections).toHaveLength(0);
  });

  test('a bell has its gain at its frequency and none far from it', () => {
    const response = eqResponse(eq({ 'band4.on': true, 'band4.frequencyHz': 3100, 'band4.gainDb': -3, 'band4.q': 1.4 }), 48000);
    expect(response(3100)).toBeCloseTo(-3, 6);
    expect(Math.abs(response(60))).toBeLessThan(0.01);
    expect(Math.abs(response(20000))).toBeLessThan(0.2);
  });

  test('a pass is 3 dB down at its corner, and falls by its slope', () => {
    const gentle = eqResponse(eq({ 'highPass.on': true, 'highPass.frequencyHz': 200 }), 48000);
    const steep = eqResponse(eq({ 'highPass.on': true, 'highPass.frequencyHz': 200, 'highPass.slopeDbPerOctave': 24 }), 48000);
    expect(gentle(200)).toBeCloseTo(-3.01, 1);
    expect(steep(200)).toBeCloseTo(-3.01, 1);
    expect(gentle(25) - gentle(50)).toBeCloseTo(-12, 0);
    expect(steep(25) - steep(50)).toBeCloseTo(-24, 0);
  });

  test('a shelf has its gain at its end and half of it at its corner', () => {
    const low = eqResponse(eq({ 'band1.on': true, 'band1.shape': 'lowShelf', 'band1.frequencyHz': 200, 'band1.gainDb': 6 }), 48000);
    expect(low(20)).toBeCloseTo(6, 1);
    expect(low(200)).toBeCloseTo(3, 1);
    expect(Math.abs(low(10000))).toBeLessThan(0.01);
  });

  test('the output gain moves the whole curve', () => {
    const response = eqResponse(eq({ outputGainDb: -4 }), 48000);
    expect(response(100)).toBeCloseTo(-4, 9);
    expect(response(10000)).toBeCloseTo(-4, 9);
  });
});

// ---- a made-up project: a vocal with effects, a bus, a return and the master
const plugin = (id: string, type: string, parameters: ParameterValues = {}, more: Partial<Plugin> = {}): Plugin => ({ id, type, bypass: false, parameters, state: null, ...more });
const track = (id: string, name: string, kind: Track['kind'], more: Partial<Track> = {}): Track => ({
  id,
  kind,
  name,
  colour: null,
  locked: false,
  volumeDb: 0,
  pan: 0,
  mute: false,
  solo: false,
  outputTrackId: null,
  partId: null,
  sends: [],
  clips: [],
  plugins: [],
  automation: [],
  ...more,
});
const outside = { id: 'vst3:made-up/tape', name: 'Tape Deck 2', maker: 'Northfield Audio' };
const vocal = track('trk_vocal', 'Lead vocal', 'audio', {
  volumeDb: -6.5,
  pan: -0.25,
  outputTrackId: 'trk_vocals',
  sends: [{ toTrackId: 'trk_reverb', levelDb: -18 }],
  clips: [{}, {}, {}] as Track['clips'],
  plugins: [
    plugin('plg_eq', 'eq', { 'highPass.on': true, 'highPass.frequencyHz': 80, 'band4.on': true, 'band4.frequencyHz': 3100, 'band4.gainDb': -3, 'band4.q': 1.4, 'band6.on': true, 'band6.shape': 'highShelf', 'band6.frequencyHz': 9000, 'band6.gainDb': 2 }),
    plugin('plg_comp', 'compressor', { thresholdDb: -16, ratio: 2.5, attackMs: 30, releaseMs: 120, sidechainTrackId: 'trk_kick' }),
    plugin('plg_tape', 'vst3', {}, { plugin: outside }),
  ],
});
const project = {
  sampleRate: 48000,
  tracks: [vocal, track('trk_kick', 'Kick', 'audio', { clips: [{}] as Track['clips'] }), track('trk_vocals', 'Vocals', 'bus'), track('trk_reverb', 'Reverb', 'return'), track('trk_empty', 'Spare', 'bus'), track('trk_master', 'Master', 'master')],
} as unknown as Project;
const known = { fell: [], installed: new Set([outside.id]) };
const rowsOf = (type: string, parameters: ParameterValues = {}, on: Partial<Track> = {}): string[] => {
  const one = track('trk_x', 'X', 'audio', { plugins: [plugin('plg_x', type, parameters)], ...on });
  return deviceCards(one, project, known)[0]!.rows.map((row) => `${row.name}: ${row.value}`);
};

describe('what a device card says', () => {
  test('a card for each effect, in the order of the chain, named as the protocol names it', () => {
    const cards = deviceCards(vocal, project, known);
    expect(cards.map((card) => [card.n, card.title, card.maker, card.state])).toEqual([
      [1, 'EQ', null, null],
      [2, 'Compressor', null, null],
      [3, 'Tape Deck 2', 'VST3 \u00b7 Northfield Audio', null],
    ]);
  });

  test('the EQ: its curve at the graph\'s frequencies, and a row for each thing that is switched on', () => {
    const card = deviceCards(vocal, project, known)[0]!;
    expect(card.eq!.curve).toHaveLength(eqHz.length);
    const response = eqResponse(valuesOf(vocal.plugins[0]!), 48000);
    expect(card.eq!.curve[60]).toBe(response(eqHz[60]!));
    expect(card.rows).toEqual([
      { name: 'High-pass', value: '80 Hz, 12 dB/oct' },
      { name: 'Cut at 3.1 kHz', value: `${minus}3.0 dB, Q 1.4` },
      { name: 'High shelf at 9.0 kHz', value: '2.0 dB, Q 0.71' },
    ]);
    expect(card.eq!.label).toBe(`EQ curve: high-pass, 80 Hz, 12 dB/oct; cut at 3.1 kHz, ${minus}3.0 dB, Q 1.4; high shelf at 9.0 kHz, 2.0 dB, Q 0.71.`);
  });

  test('an EQ with nothing switched on has no rows and says it is flat', () => {
    const card = deviceCards(track('trk_x', 'X', 'audio', { plugins: [plugin('plg_x', 'eq')] }), project, known)[0]!;
    expect(card.rows).toEqual([]);
    expect(card.eq!.label).toBe('EQ curve: flat, nothing is switched on.');
    expect(card.eq!.curve.every((db) => db === 0)).toBe(true);
  });

  test('the EQ takes its curve at the project\'s sample rate', () => {
    const high = { 'band8.on': true, 'band8.frequencyHz': 16000, 'band8.gainDb': 6, 'band8.q': 2 };
    const at = (sampleRate: number): number[] => deviceCards(track('trk_x', 'X', 'audio', { plugins: [plugin('plg_x', 'eq', high)] }), { ...project, sampleRate } as Project, known)[0]!.eq!.curve;
    expect(at(44100)[118]).not.toBeCloseTo(at(96000)[118]!, 2);
  });

  test('every value of an effect is a row, with its unit, and what the project leaves out stands at its default', () => {
    expect(rowsOf('compressor', { thresholdDb: -16, ratio: 2.5, attackMs: 30, releaseMs: 120, sidechainTrackId: 'trk_kick' })).toEqual([
      `Threshold: ${minus}16.0 dB`,
      'Ratio: 2.5 : 1',
      'Knee: 6.0 dB',
      'Attack: 30 ms',
      'Release: 120 ms',
      'Make-up gain: 0.0 dB',
      'Mix: 100 %',
      'Sidechain: Kick',
    ]);
    expect(rowsOf('busCompressor')).toEqual([`Threshold: ${minus}12.0 dB`, 'Ratio: 2 : 1', 'Attack: 10 ms', 'Release: 300 ms', 'Reacts above: 20 Hz', 'Make-up gain: 0.0 dB', 'Mix: 100 %']);
    expect(rowsOf('gate', { attackMs: 0.5 })).toEqual([`Threshold: ${minus}40.0 dB`, 'Ratio: 10 : 1', 'Range: 40.0 dB', 'Attack: 0.5 ms', 'Hold: 50 ms', 'Release: 150 ms']);
    expect(rowsOf('deEsser')).toEqual(['Frequency: 6.0 kHz', `Threshold: ${minus}30.0 dB`, 'Most it takes away: 8.0 dB']);
    expect(rowsOf('saturation')).toEqual(['Drive: 6.0 dB', 'Output gain: 0.0 dB', 'Mix: 100 %']);
    expect(rowsOf('sweep')).toEqual(['Amount: 0', 'Closed at: 250 Hz']);
    // (Its "On" is the number a moment's line moves: 0 where the sound passes as it is)
    expect(rowsOf('glitch')).toEqual(['On: 0', 'What it does: repeat', 'Slice: 1/16']);
    expect(rowsOf('glitch', { mode: 'tapeStop', stopBeats: 4 })).toEqual(['On: 0', 'What it does: tapeStop', 'Stops over: 4 beats']);
    expect(rowsOf('glitch', { mode: 'crush' })).toEqual(['On: 0', 'What it does: crush', 'Bits: 6', 'Sample rate: 6.0 kHz']);
    expect(rowsOf('limiter')).toEqual(['Gain: 0.0 dB', `Ceiling: ${minus}1.0 dB`, 'Release: 100 ms']);
    expect(rowsOf('reverb', { decaySeconds: 2.35 })).toEqual(['Pre-delay: 20 ms', 'Decay: 2.4 s', 'Size: 50 %', 'Damping from: 5.0 kHz', 'Damping: 50 %', 'Mix: 30 %']);
  });

  test('a sidechain that listens to no other track says none', () => {
    expect(rowsOf('compressor').at(-1)).toBe('Sidechain: none');
  });

  test('values behind a switch of their own are one row: off, or the values', () => {
    expect(rowsOf('stereoWidth')).toEqual(['Width: 100 %', 'Mono below: off']);
    expect(rowsOf('stereoWidth', { widthPercent: 140, 'monoBelow.on': true, 'monoBelow.frequencyHz': 150 })).toEqual(['Width: 140 %', 'Mono below: 150 Hz']);
  });

  test('a delay says its note when it follows the tempo, and its time when it does not', () => {
    expect(rowsOf('delay')).toEqual(['Note: 1/4', 'Feedback: 35 %', 'Ping-pong: off', 'Low cut: 20 Hz', 'High cut: 20.0 kHz', 'Mix: 30 %']);
    expect(rowsOf('delay', { sync: false, timeMs: 375, pingPong: true })).toEqual(['Time: 375 ms', 'Feedback: 35 %', 'Ping-pong: on', 'Low cut: 20 Hz', 'High cut: 20.0 kHz', 'Mix: 30 %']);
  });

  test('every bundled effect of the protocol has a card with rows, or a curve', () => {
    for (const effect of EFFECTS) {
      const card = deviceCards(track('trk_x', 'X', 'audio', { plugins: [plugin('plg_x', effect.type)] }), project, known)[0]!;
      expect(card.title, effect.type).toBe(effect.name);
      expect(card.rows.length > 0 || card.eq !== null, effect.type).toBe(true);
      for (const row of card.rows) expect(row.value, `${effect.type}: ${row.name}`).not.toMatch(/undefined|NaN|null/);
    }
  });

  test('a value that a lane moves is written as from where to where', () => {
    const lane = { target: { kind: 'parameter' as const, pluginId: 'plg_x', parameterId: 'thresholdDb' }, points: [{ beat: 0, value: -20 }, { beat: 16, value: -12 }, { beat: 32, value: -16 }] };
    expect(rowsOf('compressor', {}, { automation: [lane] })[0]).toBe(`Threshold: ${minus}20.0 to ${minus}12.0 dB`);
    // A value that has no unit is written whole on both sides: what follows its last space is part of it
    const ratio = { target: { kind: 'parameter' as const, pluginId: 'plg_x', parameterId: 'ratio' }, points: [{ beat: 0, value: 2 }, { beat: 8, value: 4 }] };
    expect(rowsOf('compressor', {}, { automation: [ratio] })[1]).toBe('Ratio: 2 : 1 to 4 : 1');
    // A lane without points moves nothing
    expect(rowsOf('compressor', {}, { automation: [{ ...lane, points: [] }] })[0]).toBe(`Threshold: ${minus}18.0 dB`);
    const band = { target: { kind: 'parameter' as const, pluginId: 'plg_x', parameterId: 'band4.gainDb' }, points: [{ beat: 0, value: 0 }, { beat: 8, value: -4 }] };
    expect(rowsOf('eq', { 'band4.on': true, 'band4.frequencyHz': 3100 }, { automation: [band] })).toEqual([`Bell at 3.1 kHz \u00b7 automated: ${minus}4.0 to 0.0 dB, Q 0.71`]);
    // Where a band's place is moved and not its gain, the row says that it moves
    const place = { target: { kind: 'parameter' as const, pluginId: 'plg_x', parameterId: 'band4.frequencyHz' }, points: [{ beat: 0, value: 2000 }, { beat: 8, value: 4000 }] };
    expect(rowsOf('eq', { 'band4.on': true, 'band4.frequencyHz': 3100, 'band4.gainDb': -3 }, { automation: [place] })).toEqual([`Cut at 3.1 kHz \u00b7 automated: ${minus}3.0 dB, Q 0.71`]);
  });

  test('bypassed, not installed, and stopped: the card says which, and no values', () => {
    const state = (one: Plugin, about = known): string | null => deviceCards(track('trk_x', 'X', 'audio', { plugins: [one] }), project, about)[0]!.state;
    expect(state(plugin('plg_x', 'eq', {}, { bypass: true }))).toBe('bypassed');
    expect(deviceCards(track('trk_x', 'X', 'audio', { plugins: [plugin('plg_x', 'eq', { 'highPass.on': true }, { bypass: true })] }), project, known)[0]!.eq).toBeNull();

    const tape = plugin('plg_tape', 'vst3', {}, { plugin: outside });
    expect(state(tape)).toBeNull();
    expect(state(tape, { fell: [], installed: new Set() })).toBe('missing');
    // Until the engine has said what is installed, nothing is called missing
    expect(state(tape, { fell: [], installed: null as never })).toBeNull();
    // One that stopped the engine is switched off; once the user has switched it on again, it is as any other
    expect(state({ ...tape, bypass: true }, { ...known, fell: ['plg_tape'] as never })).toBe('crashed');
    expect(state(tape, { ...known, fell: ['plg_tape'] as never })).toBeNull();
    expect(state({ ...tape, bypass: true })).toBe('bypassed');
  });

  test('a third-party plugin\'s rows are what the plugin shows for the parameters that matter', () => {
    const rows = outsideRows({
      trackId: 'trk_x',
      plugin: plugin('plg_tape', 'vst3'),
      parameters: [],
      values: { drive: 0.4, bias: 0.5, mode: 1 },
      shown: { drive: '-3.5 dB', bias: '0.50', mode: 'Vintage' },
      profile: [
        { id: 'drive', name: 'Drive', unit: 'dB', kind: 'number', steps: 0, default: 0.5, texts: [], matters: true },
        { id: 'bias', name: 'Bias', unit: 'V', kind: 'number', steps: 0, default: 0.5, texts: [], matters: true },
        { id: 'mode', name: 'Mode', unit: '', kind: 'choice', steps: 3, default: 0, texts: [], matters: true },
        { id: 'gone', name: 'Not shown', unit: '', kind: 'number', steps: 0, default: 0, texts: [], matters: true },
      ],
    } as never);
    expect(rows).toEqual([
      { name: 'Drive', value: `${minus}3.5 dB` },
      { name: 'Bias', value: '0.50 V' },
      { name: 'Mode', value: 'Vintage' },
    ]);
  });
});

describe('a track\'s levels and what kind of track it is', () => {
  test('volume, pan and each send; a mute in the mix only when it is on', () => {
    expect(levelRows(vocal, project)).toEqual([
      { name: 'Volume', value: `${minus}6.5 dB` },
      { name: 'Pan', value: '25 L' },
      { name: 'To Reverb', value: `${minus}18.0 dB` },
    ]);
    expect(levelRows({ ...vocal, mute: true }, project).at(-1)).toEqual({ name: 'Mix mute', value: 'on' });
  });

  test('what a lane moves is written as from where to where, with the unit once', () => {
    const moved = {
      ...vocal,
      automation: [
        { target: { kind: 'volume' as const }, points: [{ beat: 0, value: -14 }, { beat: 32, value: -3 }] },
        { target: { kind: 'pan' as const }, points: [{ beat: 0, value: -0.5 }, { beat: 32, value: 0.5 }] },
        { target: { kind: 'send' as const, toTrackId: 'trk_reverb' }, points: [{ beat: 0, value: -24 }, { beat: 8, value: -24 }] },
      ],
    };
    expect(levelRows(moved, project)).toEqual([
      { name: 'Volume', value: `${minus}14.0 to ${minus}3.0 dB` },
      { name: 'Pan', value: '50 L to 50 R' },
      { name: 'To Reverb', value: `${minus}24.0 dB` },
    ]);
  });

  test('the line under the name: what plays into a bus, what sends to a return, where a recording goes', () => {
    const by = (id: string): string => kindOf(project.tracks.find((one) => one.id === id)!, project);
    expect(by('trk_vocal')).toBe('audio \u00b7 3 clips \u00b7 into Vocals');
    expect(by('trk_kick')).toBe('audio \u00b7 1 clip');
    expect(by('trk_vocals')).toBe('bus \u00b7 Lead vocal');
    expect(by('trk_reverb')).toBe('return \u00b7 from Lead vocal');
    expect(by('trk_empty')).toBe('bus \u00b7 nothing plays into it');
    expect(by('trk_master')).toBe('master');
  });

  test('frequencies, pans and short numbers', () => {
    expect(frequency(80)).toBe('80 Hz');
    expect(frequency(62.5)).toBe('62.5 Hz');
    expect(frequency(999.96)).toBe('1000 Hz');
    expect(frequency(1000)).toBe('1.0 kHz');
    expect(frequency(3100)).toBe('3.1 kHz');
    expect(frequency(20000)).toBe('20.0 kHz');
    expect(pan(0)).toBe('centre');
    expect(pan(0.004)).toBe('centre');
    expect(pan(-1)).toBe('100 L');
    expect(pan(0.3)).toBe('30 R');
    expect(plain(30)).toBe('30');
    expect(plain(2.5)).toBe('2.5');
    expect(plain(-4)).toBe(`${minus}4`);
    expect(plain(0.71, 2)).toBe('0.71');
  });
});
