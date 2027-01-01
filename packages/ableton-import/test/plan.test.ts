// From a Set to the commands that make a project, and the report. The Sets are made up (see made-up.ts): these
// tests say what the planner does with what the reader gives it. That the reader understands what Live writes,
// and that Live means by its numbers what is assumed here, needs Sets made in Live by a person.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { TempoLine, formatImportReport, importReport, matchStems, mix, planLiveSetImport, readLiveSet, tempoMap, usableMarkers } from '../src/index.ts';
import type { LiveSetPlan, LiveSetPlanOptions, LiveSetSummary } from '../src/index.ts';
import { MadeUpProject, audioClip, device, liveSet, mainTrack, midiClip, plugin, track } from './made-up.ts';
import type { MadeUpSet } from './made-up.ts';
import { LIVE_COLOURS, liveColour } from '../src/live-colours.ts';

// Number 5 of Live's palette, which every made-up track has unless it says another
const GREEN = '#32fd42';

let project: MadeUpProject;
let sets = 0;
beforeAll(async () => {
  project = await MadeUpProject.create();
  for (const name of ['kick', 'bass', 'loop', 'pad']) await project.writeSample(`Samples/${name}.wav`);
});
afterAll(async () => {
  await project.remove();
});

const sample = (name: string): { type: number; relative: string } => ({ type: 3, relative: `Samples/${name}.wav` });
const read = async (set: MadeUpSet): Promise<LiveSetSummary> => readLiveSet(await project.writeSet(`set ${sets++}.als`, liveSet(set)));

/** Ids that count up, so that a plan can be compared with what is expected. */
function counting(): NonNullable<LiveSetPlanOptions['newId']> {
  const next = new Map<string, number>();
  return (kind) => {
    const n = (next.get(kind) ?? 0) + 1;
    next.set(kind, n);
    return `${kind}_${String(n).padStart(12, '0')}`;
  };
}

const plan = (summary: LiveSetSummary, more: Partial<LiveSetPlanOptions> = {}): LiveSetPlan =>
  planLiveSetImport(summary, { projectFolder: join(project.folder, 'New project'), name: 'Song', newId: counting(), ...more });

const commands = (made: LiveSetPlan, kind?: string): [string, unknown][] => made.steps.filter((step) => !kind || step.kind === kind).flatMap((step) => step.commands.map((c): [string, unknown] => [c.command, c.params]));
const notes = (items: { kind: string; name: string; note: string }[], kind: string): string[] => items.filter((entry) => entry.kind === kind).map((entry) => `${entry.name}: ${entry.note}`);

describe('a made-up Set with a group, returns, a MIDI track and locators', () => {
  let summary: LiveSetSummary;
  let made: LiveSetPlan;

  beforeAll(async () => {
    summary = await read({
      tracks: [
        track({ element: 'GroupTrack', id: 40, name: 'Drums', volume: 0.5 }),
        track({
          id: 41, name: 'Kick', groupId: 40, volume: 0.31622776601683794, sends: [0.1, 0.0003162], devices: [device('Eq8'), plugin('Vst3PluginInfo', 'Made-up Tape')], volumeAutomation: [1, 0.5],
          // Not warped: the loop is in seconds of the file. Half as loud.
          arrangement: [audioClip({ name: 'hit', start: 8, end: 12, loop: { start: 0.5, end: 2.5 }, volume: 0.5, frames: 480000, sample: sample('kick') })],
          session: [audioClip({ name: 'other hit', loop: { start: 1, end: 3 }, frames: 480000, sample: sample('kick') })],
        }),
        track({
          id: 42, name: 'Bass', pan: 1, on: false,
          // Warped, at the tempo of the Set: a second of the file is two beats. Three semitones up.
          arrangement: [audioClip({ name: 'line', start: 16, end: 24, warped: true, markerList: [{ seconds: 0, beats: 0 }, { seconds: 4, beats: 8 }], loop: { start: 2, end: 10 }, pitch: 3, frames: 480000, sample: sample('bass') })],
        }),
        track({ element: 'MidiTrack', id: 43, name: 'Keys', arrangement: [midiClip(0)] }),
        track({ id: 44, name: 'Empty' }),
        track({ element: 'ReturnTrack', id: 45, name: 'Reverb', devices: [device('Reverb')] }),
        track({ element: 'ReturnTrack', id: 46, name: 'Dry' }),
      ],
      main: mainTrack({ tempo: 120, volume: 0.7943282347242815 }),
      locators: [{ name: 'Intro', time: 0 }, { name: 'Verse', time: 16 }, { name: 'Verse again', time: 17 }, { name: 'Outro', time: 32 }],
    });
    made = plan(summary, { masterTrackId: 'trk_master000000' });
  });

  it('makes the project with the Set\'s tempo and brings in each file once', () => {
    expect(made.create).toEqual({ folder: join(project.folder, 'New project'), name: 'Song', source: 'ableton', bpm: 120 });
    expect(made.files.map((file) => [file.path.split(/[\\/]/).pop(), file.id])).toEqual([['kick.wav', 'ast_000000000001'], ['bass.wav', 'ast_000000000002']]);
    expect(commands(made, 'tempo')).toEqual([['project.setTempo', { bpm: 120, timeSignature: { numerator: 4, denominator: 4 } }]]);
  });

  it('makes a bus of the group, tracks with a part each, and the returns; with the mix as Live has it', () => {
    expect(commands(made, 'track')).toEqual([
      ['track.create', { kind: 'bus', name: 'Drums', colour: GREEN, id: 'trk_000000000001' }],
      ['track.setVolume', { trackId: 'trk_000000000001', volumeDb: -6.021 }],
      ['part.create', { name: 'Kick', role: 'kick', id: 'prt_000000000001' }],
      ['track.create', { kind: 'audio', name: 'Kick', colour: GREEN, partId: 'prt_000000000001', id: 'trk_000000000002' }],
      ['track.setVolume', { trackId: 'trk_000000000002', volumeDb: -10 }],
      ['track.routeTo', { trackId: 'trk_000000000002', outputTrackId: 'trk_000000000001' }],
      ['part.create', { name: 'Bass', role: 'bass', id: 'prt_000000000002' }],
      ['track.create', { kind: 'audio', name: 'Bass', colour: GREEN, partId: 'prt_000000000002', id: 'trk_000000000003' }],
      // All the way to the right, Live plays the right side 3 dB up. Here that side is 6 dB up: so the track is 3 dB down.
      ['track.setVolume', { trackId: 'trk_000000000003', volumeDb: -3.01 }],
      ['track.setPan', { trackId: 'trk_000000000003', pan: 1 }],
      ['track.setMute', { trackId: 'trk_000000000003', mute: true }],
      ['track.create', { kind: 'return', name: 'Reverb', colour: GREEN, id: 'trk_000000000004' }],
      ['track.setMute', { trackId: 'trk_000000000004', mute: true }],
      ['track.create', { kind: 'return', name: 'Dry', colour: GREEN, id: 'trk_000000000005' }],
    ]);
    // The send that is all the way down in Live is no send
    expect(commands(made, 'sends')).toEqual([['track.setSend', { trackId: 'trk_000000000002', toTrackId: 'trk_000000000004', levelDb: -20 }]]);
    expect(commands(made, 'master')).toEqual([['track.setVolume', { trackId: 'trk_master000000', volumeDb: -2 }]]);
  });

  it('places the clips: seconds of the file for one that is not warped, through the markers for one that is', () => {
    expect(commands(made, 'clip')).toEqual([
      ['clip.add', { trackId: 'trk_000000000002', assetId: 'ast_000000000001', at: { beats: 8 }, offsetSeconds: 0.5, lengthSeconds: 2, gainDb: -6.021, id: 'clp_000000000001' }],
      // Beats 2 to 10 of the audio are seconds 1 to 5 of the file
      ['clip.add', { trackId: 'trk_000000000003', assetId: 'ast_000000000002', at: { beats: 16 }, offsetSeconds: 1, lengthSeconds: 4, id: 'clp_000000000002' }],
      ['clip.setStretch', { clipId: 'clp_000000000002', stretch: { markers: [{ seconds: 0, beats: 0 }, { seconds: 4, beats: 8 }], pitchSemitones: 3 } }],
    ]);
    expect(commands(made, 'variant')).toEqual([
      ['part.assignVariant', { partId: 'prt_000000000001', assetId: 'ast_000000000001', name: 'other hit', offsetSeconds: 1, lengthSeconds: 2, id: 'var_000000000001' }],
    ]);
  });

  it('makes sections of the locators: each runs to the next, the last to the end of the song', () => {
    expect(commands(made, 'section')).toEqual([
      ['section.create', { name: 'Intro', startBar: 1, lengthBars: 4, id: 'sec_000000000001' }],
      ['section.create', { name: 'Verse', startBar: 5, lengthBars: 4, id: 'sec_000000000002' }],
      ['section.create', { name: 'Outro', startBar: 9, lengthBars: 1, id: 'sec_000000000003' }],
    ]);
    expect(notes(made.leftOut, 'locator')).toEqual(['Verse again: Another locator is already in bar 5: only one section can begin there.']);
    expect(notes(made.changed, 'sections')).toHaveLength(1);
  });

  it('says what was left out and what was changed, by name', () => {
    expect(notes(made.leftOut, 'track')).toEqual([
      'Keys: A MIDI track: it has to be audio first. Freeze and Flatten it in Live, or export it from Live and import the Set again with the exported files ("Set plus stems").',
      'Empty: An audio track with no audio on it.',
    ]);
    expect(notes(made.leftOut, 'devices')).toEqual([
      'Kick: A Live device (Eq8). It only runs inside Live: the track plays without it.',
      'Reverb: A Live device (Reverb). It only runs inside Live: the track plays without it.',
    ]);
    expect(made.leftOut.filter((entry) => entry.kind === 'plugin').map((entry) => entry.name)).toEqual(['Made-up Tape (VST3)']);
    expect(notes(made.leftOut, 'automation')).toEqual([
      'Kick: 1 setting of this track is automated in Live, including its volume. Automation is not carried over yet, so each setting keeps its value from the Set.',
      // The made-up main track automates one thing that is neither the tempo nor the time signature
      'Master: 1 setting of the main track is automated in Live. Automation is not carried over yet.',
    ]);
    expect(notes(made.changed, 'track')).toHaveLength(1);
    expect(notes(made.changed, 'track')[0]).toContain('Reverb: Muted here.');
    expect(notes(made.changed, 'warp')).toEqual([': 1 warped clip is stretched by a different method from Live\'s. It keeps its timing but will sound slightly different.']);
  });

  it('gives a report that counts what came with each track, and lists what the engine did not take', () => {
    const all = importReport(made);
    expect(all.carriedOver.map((entry) => `${entry.kind} ${entry.name}: ${entry.note}`)).toEqual([
      'tempo : 120 bpm, in 4/4',
      'track Drums: A group in Live: a bus here',
      'track Kick: An audio track, with 1 clip and 1 variant',
      'track Bass: An audio track, with 1 clip',
      'track Reverb: A return track',
      'track Dry: A return track',
      'sends Kick: 1 send to return tracks',
      'section Intro: Bars 1 to 4',
      'section Verse: Bars 5 to 8',
      'section Outro: Bar 9',
      'master : The main track\'s volume: \u22122.0 dB',
    ]);
    expect(all.changed).toEqual(made.changed);

    const clip = made.steps.find((step) => step.kind === 'clip' && step.item.name.startsWith('Bass'))!;
    const without = importReport(made, [{ step: clip, why: 'The audio would play 5 times as long as recorded.' }]);
    expect(without.carriedOver.find((entry) => entry.name === 'Bass')!.note).toBe('An audio track');
    expect(without.leftOut.at(-1)).toEqual({ kind: 'clip', name: 'Bass › line', note: 'It could not be imported: The audio would play 5 times as long as recorded.' });

    const text = formatImportReport(all);
    expect(text).toContain('Carried over (11)\n  tempo: 120 bpm, in 4/4\n  track Drums: A group in Live: a bus here\n');
    expect(text).toContain('Left out (');
  });
});

describe('clips', () => {
  const one = async (clip: Parameters<typeof audioClip>[0], main?: Parameters<typeof mainTrack>[0]): Promise<LiveSetPlan> =>
    plan(await read({ tracks: [track({ id: 1, name: 'Loop', arrangement: [audioClip({ name: 'c', sample: sample('loop'), frames: 480000, ...clip })] })], ...(main ? { main: mainTrack(main) } : {}) }));
  const even = [{ seconds: 0, beats: 0 }, { seconds: 8, beats: 16 }];

  it('a looped clip becomes a clip for each time round, the first from where the clip begins in the loop', async () => {
    const made = await one({ start: 0, end: 10, warped: true, markerList: even, loop: { start: 4, end: 8, startRelative: 2, on: true } });
    const added = commands(made, 'clip').filter(([name]) => name === 'clip.add').map(([, params]) => params as Record<string, unknown>);
    expect(added.map((p) => [p.at, p.offsetSeconds, p.lengthSeconds])).toEqual([[{ beats: 0 }, 3, 1], [{ beats: 2 }, 2, 2], [{ beats: 6 }, 2, 2]]);
    expect(notes(made.changed, 'clip')).toEqual(['Loop › c: A loop in Live, played 3 times: 3 clips here, one after the other.']);
    expect(importReport(made).carriedOver.find((entry) => entry.name === 'Loop')!.note).toBe('An audio track, with 1 clip of Live\'s as 3 clips');
  });

  it('a clip that is not warped and transposed plays faster or slower, and is stretched by as much', async () => {
    // An octave down: half the speed. Four seconds on the timeline play two seconds of the file.
    const made = await one({ start: 0, end: 8, loop: { start: 1, end: 3 }, pitch: -12 });
    expect(commands(made, 'clip')).toEqual([
      ['clip.add', { trackId: 'trk_000000000001', assetId: 'ast_000000000001', at: { beats: 0 }, offsetSeconds: 1, lengthSeconds: 2, id: 'clp_000000000001' }],
      ['clip.setStretch', { clipId: 'clp_000000000001', stretch: { timeRatio: 2, pitchSemitones: -12 } }],
    ]);
    expect(notes(made.changed, 'clip')[0]).toContain('Transposed without warp in Live');
  });

  it('a clip that reaches beyond its file is as long as the file allows, and begins where the file does', async () => {
    // Two beats before the file begins, and on past its two seconds
    const made = await one({ start: 4, end: 12, warped: true, markerList: [{ seconds: 0, beats: 0 }, { seconds: 4, beats: 8 }], loop: { start: -2, end: 6 }, frames: 96000 });
    expect(commands(made, 'clip')[0]).toEqual(['clip.add', { trackId: 'trk_000000000001', assetId: 'ast_000000000001', at: { beats: 6 }, offsetSeconds: 0, lengthSeconds: 2, id: 'clp_000000000001' }]);
    expect(notes(made.changed, 'clip')).toEqual(['Loop › c: In Live it reaches beyond its file. Here it is as long as the file allows.']);
  });

  it('the length the engine found for a file is the one that counts, and a file it refused is left out', async () => {
    const summary = await read({ tracks: [track({ id: 1, name: 'Loop', arrangement: [audioClip({ name: 'c', start: 0, end: 8, loop: { start: 0, end: 4 }, frames: 480000, sample: sample('loop') }), audioClip({ name: 'd', start: 8, end: 16, loop: { start: 0, end: 4 }, sample: sample('pad') })] })] });
    const first = plan(summary);
    expect(first.files).toHaveLength(2);
    const made = plan(summary, { files: new Map([[first.files[0]!.path, { id: 'ast_fromengine00', lengthSeconds: 1.5 }], [first.files[1]!.path, { refused: 'It is not audio.' }]]) });
    expect(made.files).toEqual([{ path: first.files[0]!.path, id: 'ast_fromengine00' }]);
    expect(commands(made, 'clip')).toEqual([['clip.add', { trackId: 'trk_000000000001', assetId: 'ast_fromengine00', at: { beats: 0 }, offsetSeconds: 0, lengthSeconds: 1.5, id: 'clp_000000000001' }]]);
    expect(notes(made.leftOut, 'file')).toEqual(['pad.wav: It could not be read: It is not audio. 1 clip on "Loop" is left out.']);
  });

  it('fades are carried over as seconds, and together are no longer than the clip', async () => {
    const made = await one({ start: 0, end: 8, loop: { start: 0, end: 4 }, fadeIn: 2, fadeOut: 1 });
    expect(commands(made, 'clip')[1]).toEqual(['clip.setFades', { clipId: 'clp_000000000001', fadeInSeconds: 1, fadeOutSeconds: 0.5 }]);
    expect(notes(made.changed, 'fades')).toHaveLength(1);
    const long = await one({ start: 0, end: 2, loop: { start: 0, end: 1 }, fadeIn: 4, fadeOut: 4 });
    const fades = commands(long, 'clip')[1]![1] as { fadeInSeconds: number; fadeOutSeconds: number };
    expect(fades.fadeInSeconds + fades.fadeOutSeconds).toBeCloseTo(0.999, 6);
  });

  it('a clip that is switched off, a clip whose file is missing and one outside the project are left out and named', async () => {
    const summary = await read({
      tracks: [track({
        id: 1, name: 'Loop', arrangement: [
          audioClip({ name: 'off', start: 0, end: 4, loop: { start: 0, end: 2 }, disabled: true, sample: sample('loop') }),
          audioClip({ name: 'gone', start: 4, end: 8, loop: { start: 0, end: 2 }, sample: sample('not there') }),
          audioClip({ name: 'gone too', start: 8, end: 12, loop: { start: 0, end: 2 }, sample: sample('not there') }),
          audioClip({ name: 'far', start: 12, end: 16, loop: { start: 0, end: 2 }, sample: { type: 1, relative: 'Packs/far away.wav' } }),
        ],
      })],
    });
    const made = plan(summary);
    expect(commands(made, 'clip')).toEqual([]);
    expect(made.files).toEqual([]);
    expect(notes(made.leftOut, 'clip')).toEqual(['Loop › off: Switched off in Live.']);
    expect(notes(made.leftOut, 'file')).toEqual([
      'not there.wav: Missing: it is not where the Set says. 2 clips on "Loop" are left out.',
      'far away.wav: Outside the Set\'s project folder, so it was not looked for. Use "Collect All and Save" in Live, or pick its folder when you import. 1 clip on "Loop" is left out.',
    ]);
  });
});

describe('tempo', () => {
  it('a glide becomes steps a beat apart, each at the tempo of its middle', async () => {
    const summary = await read({ main: mainTrack({ tempo: 100, tempoEvents: [{ time: -63072000, value: 100 }, { time: 8, value: 100 }, { time: 12, value: 140 }, { time: 12, value: 90 }] }) });
    const map = tempoMap(summary.tempo);
    expect(map).toEqual({ glides: true, cut: false, points: [{ beat: 0, bpm: 100 }, { beat: 8, bpm: 105 }, { beat: 9, bpm: 115 }, { beat: 10, bpm: 125 }, { beat: 11, bpm: 135 }, { beat: 12, bpm: 90 }] });
    const made = plan(summary);
    expect(commands(made, 'tempo')).toEqual([['project.setTempo', { tempoMap: map.points, timeSignature: { numerator: 4, denominator: 4 } }]]);
    expect(notes(made.changed, 'tempo')).toHaveLength(1);

    // The steps reach the end of the glide within two thousandths of a second of where the glide itself does
    const line = new TempoLine(map.points);
    const gliding = 4.8 + (60 / 10) * Math.log(140 / 100);
    expect(Math.abs(line.secondsAt(12) - gliding)).toBeLessThan(0.002);
    expect(line.beatAt(line.secondsAt(10.5))).toBeCloseTo(10.5, 9);
    expect(line.secondsAt(14)).toBeCloseTo(line.secondsAt(12) + 2 * (60 / 90), 9);
  });

  it('a very long glide still fits the map the project holds', () => {
    const map = tempoMap({ bpm: 60, changes: { points: 2, lowest: 60, highest: 180 }, points: [{ beat: 0, bpm: 60 }, { beat: 9000, bpm: 180 }] });
    expect(map.points.length).toBeLessThanOrEqual(2000);
    expect(map.points.length).toBeGreaterThan(1000);
    expect(map.cut).toBe(false);
  });

  it('more changes than a project holds are cut, and the report says so', () => {
    // Each tempo is held for a bar and then jumps: two points at one beat, as Live writes a jump
    const points = Array.from({ length: 2500 }, (_unused, i) => [{ beat: i * 4, bpm: i % 2 ? 100 : 120 }, { beat: i * 4 + 4, bpm: i % 2 ? 100 : 120 }]).flat();
    const map = tempoMap({ bpm: 120, changes: { points: points.length, lowest: 100, highest: 120 }, points });
    expect(map.points).toHaveLength(2000);
    expect(map.cut).toBe(true);
  });

  it('a Set with one tempo has one, also when Live noted it as automation with one value', () => {
    expect(tempoMap({ bpm: 133.5, changes: null, points: [] })).toEqual({ glides: false, cut: false, points: [{ beat: 0, bpm: 133.5 }] });
  });
});

describe('track colours', () => {
  it('a track keeps the colour Live has for it, by Live\'s number; a number outside Live\'s palette is said and left out', async () => {
    const clip = (): string => audioClip({ name: 'c', sample: sample('loop'), frames: 480000, start: 0, end: 4 });
    const made = plan(await read({ tracks: [
      track({ id: 1, name: 'First', color: 0, arrangement: [clip()] }),
      track({ id: 2, name: 'Last', color: 69, arrangement: [clip()] }),
      track({ id: 3, name: 'Second row', color: 14, arrangement: [clip()] }),
      track({ id: 4, name: 'Unknown', color: 70, arrangement: [clip()] }),
      track({ id: 5, name: 'Below', color: -1, arrangement: [clip()] }),
    ] }));
    const created = commands(made, 'track').filter(([name]) => name === 'track.create').map(([, params]) => params as { name: string; colour?: string });
    expect(created.map((params) => [params.name, params.colour])).toEqual([['First', '#fd95a7'], ['Last', '#3c3c3c'], ['Second row', '#fc393d'], ['Unknown', undefined], ['Below', undefined]]);
    // Without a colour the command has none, and the window shows the track in the colour of what it is
    expect('colour' in created[3]!).toBe(false);
    expect(notes(made.leftOut, 'colours')).toEqual([': 2 tracks have a colour that is not one of Live\'s 70. They are shown in the colour of what they are.']);
  });

  it('every colour of the palette is one the engine takes', () => {
    expect(LIVE_COLOURS).toBe(70);
    const all = Array.from({ length: LIVE_COLOURS }, (_, index) => liveColour(index));
    for (const colour of all) expect(colour).toMatch(/^#[0-9a-f]{6}$/);
    expect(new Set(all).size).toBe(70);
    expect([liveColour(null), liveColour(70), liveColour(-1), liveColour(1.5)]).toEqual([null, null, null, null]);
  });
});

describe('the mix', () => {
  it('a pan and volume of Live\'s give the same level on each side here', () => {
    for (const pan of [-1, -0.6, -0.25, 0, 0.3, 0.8, 1]) {
      for (const volume of [1, 0.5, 1.9952623149688795]) {
        // Live: sine curves, 0 dB in the middle, 3 dB up at one side
        const angle = ((pan + 1) * Math.PI) / 4;
        const live = [volume * Math.SQRT2 * Math.cos(angle), volume * Math.SQRT2 * Math.sin(angle)];
        const here = mix(volume, pan);
        const level = 10 ** (here.volumeDb / 20);
        expect(level * (1 - here.pan)).toBeCloseTo(live[0]!, 3);
        expect(level * (1 + here.pan)).toBeCloseTo(live[1]!, 3);
      }
    }
    expect(mix(1, 0)).toEqual({ volumeDb: 0, pan: 0 });
    expect(mix(0, 0).volumeDb).toBe(-100);
    expect(mix(null, null)).toEqual({ volumeDb: 0, pan: 0 });
  });
});

describe('warp markers', () => {
  it('are kept when each is later than the one before, in seconds and in beats', () => {
    expect(usableMarkers([{ seconds: 0, beats: 0 }, { seconds: 1, beats: 2 }, { seconds: 1, beats: 3 }, { seconds: 0.5, beats: 4 }, { seconds: 2, beats: 4 }])).toEqual([{ seconds: 0, beats: 0 }, { seconds: 1, beats: 2 }, { seconds: 2, beats: 4 }]);
    expect(usableMarkers([{ seconds: 1, beats: 1 }])).toEqual([]);
  });

  it('begin where the file begins: a marker before that is put on the same line at 0', () => {
    expect(usableMarkers([{ seconds: -1, beats: -2 }, { seconds: 3, beats: 6 }, { seconds: 5, beats: 8 }])).toEqual([{ seconds: 0, beats: 0 }, { seconds: 3, beats: 6 }, { seconds: 5, beats: 8 }]);
  });
});

describe('Set plus stems', () => {
  it('a file fits the track it is named after; the longest name wins', () => {
    const tracks = ['Bass', 'Sub Bass', 'Keys', 'Bass'].map((name) => ({ name }) as LiveSetSummary['tracks'][number]);
    const matched = matchStems(tracks, ['x/Song Sub Bass.wav', 'x/Song Bass.wav', 'x/keys.aif', 'x/Song Bass (2).wav', 'x/Bass.flac']);
    expect([...matched.byTrack].sort((a, b) => a[0] - b[0])).toEqual([[0, 'x/Bass.flac'], [1, 'x/Song Sub Bass.wav'], [2, 'x/keys.aif'], [3, 'x/Song Bass.wav']]);
    expect(matched.unmatched).toEqual(['x/Song Bass (2).wav']);
  });

  it('a track with an exported file plays that file from the start, at its own level; the rest of the Set is as without', async () => {
    const summary = await read({
      tracks: [
        track({ element: 'GroupTrack', id: 40, name: 'Drums', volume: 0.5 }),
        track({ id: 41, name: 'Kick', groupId: 40, volume: 0.25, pan: -0.5, sends: [0.5], devices: [device('Compressor2')], arrangement: [audioClip({ name: 'hit', start: 8, end: 12, loop: { start: 0, end: 2 }, sample: sample('kick') })] }),
        track({ element: 'MidiTrack', id: 42, name: 'Keys', sends: [0.25], arrangement: [midiClip(0)] }),
        track({ id: 43, name: 'Bass', volume: 0.5, arrangement: [audioClip({ name: 'line', start: 0, end: 4, loop: { start: 0, end: 2 }, sample: sample('bass') })] }),
        track({ element: 'ReturnTrack', id: 44, name: 'Reverb', devices: [device('Reverb')] }),
      ],
      locators: [{ name: 'Start', time: 0 }],
    });
    const stems = ['Song Kick.wav', 'Song Keys.wav', 'Song Drums.wav', 'Song Vocals.wav'].map((name) => join(project.folder, 'Exported', name));
    const made = plan(summary, { stems });

    expect(made.files.map((file) => file.path.split(/[\\/]/).pop())).toEqual(['Song Kick.wav', 'Song Keys.wav', 'bass.wav']);
    expect(commands(made, 'track')).toEqual([
      ['track.create', { kind: 'bus', name: 'Drums', colour: GREEN, id: 'trk_000000000001' }],
      ['track.setVolume', { trackId: 'trk_000000000001', volumeDb: -6.021 }],
      // The exported file has the track's volume and pan in it
      ['part.create', { name: 'Kick', role: 'kick', id: 'prt_000000000001' }],
      ['track.create', { kind: 'audio', name: 'Kick', colour: GREEN, partId: 'prt_000000000001', id: 'trk_000000000002' }],
      ['track.routeTo', { trackId: 'trk_000000000002', outputTrackId: 'trk_000000000001' }],
      ['part.create', { name: 'Keys', role: 'keys', id: 'prt_000000000002' }],
      ['track.create', { kind: 'audio', name: 'Keys', colour: GREEN, partId: 'prt_000000000002', id: 'trk_000000000003' }],
      ['part.create', { name: 'Bass', role: 'bass', id: 'prt_000000000003' }],
      ['track.create', { kind: 'audio', name: 'Bass', colour: GREEN, partId: 'prt_000000000003', id: 'trk_000000000004' }],
      ['track.setVolume', { trackId: 'trk_000000000004', volumeDb: -6.021 }],
      ['track.create', { kind: 'return', name: 'Reverb', colour: GREEN, id: 'trk_000000000005' }],
      ['track.setMute', { trackId: 'trk_000000000005', mute: true }],
    ]);
    // A send is taken after the track's volume, so the exported file sends as its track did
    expect(commands(made, 'sends')).toEqual([
      ['track.setSend', { trackId: 'trk_000000000002', toTrackId: 'trk_000000000005', levelDb: -6.021 }],
      ['track.setSend', { trackId: 'trk_000000000003', toTrackId: 'trk_000000000005', levelDb: -12.041 }],
    ]);
    expect(commands(made, 'clip')).toEqual([
      ['clip.add', { trackId: 'trk_000000000002', assetId: 'ast_000000000001', at: { beats: 0 }, id: 'clp_000000000001' }],
      ['clip.add', { trackId: 'trk_000000000003', assetId: 'ast_000000000002', at: { beats: 0 }, id: 'clp_000000000002' }],
      ['clip.add', { trackId: 'trk_000000000004', assetId: 'ast_000000000003', at: { beats: 0 }, offsetSeconds: 0, lengthSeconds: 2, id: 'clp_000000000003' }],
    ]);
    expect(notes(made.leftOut, 'file')).toEqual([
      'Song Drums.wav: The exported file of the group "Drums" is not used: the tracks in the group are here themselves.',
      'Song Vocals.wav: No track in the Set has this name, so the file is not used.',
    ]);
    expect(notes(made.leftOut, 'track')).toEqual([]);
    expect(notes(made.leftOut, 'devices')[0]).toBe('Kick: A Live device (Compressor2). It only runs inside Live: its sound is in the exported file.');
    expect(notes(made.changed, 'stems')).toHaveLength(1);
    expect(importReport(made).carriedOver.find((entry) => entry.name === 'Keys')!.note).toBe('A MIDI track in Live: audio here, from its exported file, with 1 clip');
  });
});
