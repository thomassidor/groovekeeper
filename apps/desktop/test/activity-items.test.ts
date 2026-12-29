// What the activity list says of a step of the log: who and what, why, what it set and what the value was before,
// and what can be taken back or brought forward. On a made-up project and a made-up log, without a window.
import { describe, expect, test } from 'vitest';
import type { Comparing, LogEntry, Project } from '../../../packages/protocol/src/generated.ts';
import { activityItems, isStep, stepsBetween } from '../src/window/activity/items.ts';
import { matchWords, turnedDown } from '../src/window/compare/words.ts';

const minus = '\u2212';
const dot = ' \u00b7 ';
const vocal = 'trk_aaaaaaaaaaaa';
const guitar = 'trk_bbbbbbbbbbbb';
const vocals = 'trk_cccccccccccc';
const reverb = 'trk_dddddddddddd';
const eq = 'plg_aaaaaaaaaaaa';
const tape = 'plg_bbbbbbbbbbbb';
const clip = 'clp_aaaaaaaaaaaa';
const before = 'chk_aaaaaaaaaaaa';

const track = (id: string, name: string, kind: string, rest: object = {}): unknown => ({ id, name, kind, clips: [], plugins: [], sends: [], automation: [], ...rest });
const project = {
  revision: 40,
  name: 'Paper Boats',
  brief: '',
  timeSignature: { numerator: 4, denominator: 4 },
  checkpoints: [{ id: before, name: 'Before the mix', seq: 3, revision: 3 }],
  tracks: [
    track(vocal, 'Lead vocal', 'audio', { clips: [{ id: clip }], plugins: [{ id: eq, type: 'eq', bypass: false, parameters: {}, state: null }] }),
    track(guitar, 'Guitar', 'audio', { plugins: [{ id: tape, type: 'vst3', plugin: { id: 'p1', name: 'Tape Deck 2', maker: 'Northfield Audio' }, bypass: false, parameters: {}, state: null }] }),
    track(vocals, 'Vocals', 'bus'),
    track(reverb, 'Reverb', 'return'),
    track('trk_mmmmmmmmmmmm', 'Master', 'master'),
  ],
} as unknown as Project;

let seq = 0;
const entry = (command: string, params: Record<string, unknown>, rest: Partial<LogEntry> = {}): LogEntry => ({
  seq: ++seq,
  revision: seq,
  command,
  source: 'agent',
  at: '2026-12-29T13:31:00Z',
  undone: false,
  redoable: false,
  ids: Object.values(params).filter((value): value is string => typeof value === 'string' && /^[a-z]{3}_/.test(value)),
  params,
  was: [],
  ...rest,
});
// Newest first, as the engine gives the log
const log = (...entries: LogEntry[]): LogEntry[] => [...entries].reverse();
const items = (...entries: LogEntry[]) => activityItems(log(...entries), project, () => '14:31');
const one = (command: string, params: Record<string, unknown>, rest: Partial<LogEntry> = {}) => items(entry(command, params, rest))[0]!;

describe('what an item says', () => {
  test('a level: who it is on, why, and from what to what', () => {
    const item = one('track.setVolume', { trackId: vocal, volumeDb: -3 }, { reason: 'So the vocal sits in front.', was: [{ path: '/tracks/0/volumeDb', value: -6.5 }] });
    expect(item).toMatchObject({ state: 'kept', what: `Lead vocal${dot}volume`, reason: 'So the vocal sits in front.', said: `Volume ${minus}6.5 to ${minus}3.0 dB`, time: '14:31', trackId: vocal });
  });

  test('without the value from before, or set to what it was, only what it is now', () => {
    expect(one('track.setVolume', { trackId: vocal, volumeDb: -3 }).said).toBe(`Volume ${minus}3.0 dB`);
    expect(one('track.setVolume', { trackId: vocal, volumeDb: -3 }, { was: [{ path: '/tracks/0/volumeDb', value: -3 }] }).said).toBe(`Volume ${minus}3.0 dB`);
    // The log without detail: the item still says who and what
    expect(one('track.setVolume', {}, { params: undefined, was: undefined, ids: [vocal] })).toMatchObject({ what: `A track${dot}volume`, trackId: null });
  });

  test('where a track sits, with its side', () => {
    expect(one('track.setPan', { trackId: guitar, pan: -0.3 }, { was: [{ path: '/tracks/1/pan', value: 0 }] }).said).toBe('Pan centre to 30 L');
    expect(one('track.setPan', { trackId: guitar, pan: -0.3 }, { was: [{ path: '/tracks/1/pan', value: -0.1 }] }).said).toBe('Pan 10 to 30 L');
  });

  test("an effect's values by their names and units, each with what it was", () => {
    const item = one(
      'plugin.setParameters',
      { pluginId: eq, parameters: { 'band4.gainDb': -3, 'band4.frequencyHz': 3100, 'band4.on': true } },
      { was: [{ path: '/tracks/0/plugins/0/parameters/band4.gainDb', value: 0 }, { path: '/tracks/0/plugins/0/parameters/band4.frequencyHz', value: 1000 }, { path: '/tracks/0/plugins/0/parameters/band4.on', value: false }] },
    );
    expect(item.what).toBe(`Lead vocal${dot}EQ`);
    expect(item.said).toBe(`Band 4 switched on${dot}Band 4 frequency 1.0 to 3.1 kHz${dot}Band 4 gain 0.0 to ${minus}3.0 dB`);
    expect(item.trackId).toBe(vocal);
  });

  test('a ratio keeps its ": 1" on both sides', () => {
    const withCompressor = { ...project, tracks: project.tracks.map((one) => (one.id === vocals ? { ...one, plugins: [{ id: 'plg_cccccccccccc', type: 'compressor', bypass: false, parameters: {}, state: null }] } : one)) } as unknown as Project;
    const [item] = activityItems([entry('plugin.setParameters', { pluginId: 'plg_cccccccccccc', parameters: { ratio: 4 } }, { was: [{ path: '/tracks/2/plugins/0/parameters/ratio', value: 2.5 }] })], withCompressor, () => '');
    expect(item!.what).toBe(`Vocals${dot}Compressor`);
    expect(item!.said).toBe('Ratio 2.5 : 1 to 4 : 1');
  });

  test('more than three values: the first three, and how many more', () => {
    const item = one('plugin.setParameters', { pluginId: eq, parameters: { 'band4.gainDb': -3, 'band4.frequencyHz': 3100, 'band4.on': true, 'band4.q': 1.4, 'highPass.on': true } });
    expect(item.said!.split(dot)).toHaveLength(4);
    expect(item.said).toMatch(/ and 2 more$/);
  });

  test('a new effect, a third-party one by its own name, and one that is switched off', () => {
    expect(one('plugin.insert', { trackId: vocal, type: 'eq', parameters: { 'highPass.on': true } })).toMatchObject({ what: `Lead vocal${dot}EQ`, said: `Added${dot}High-pass switched on` });
    expect(one('plugin.insert', { trackId: guitar, type: 'vst3', plugin: 'p1' })).toMatchObject({ what: `Guitar${dot}Tape Deck 2`, said: 'Added' });
    expect(one('plugin.bypass', { pluginId: tape, bypass: true })).toMatchObject({ what: `Guitar${dot}Tape Deck 2`, said: 'Bypassed' });
    expect(one('plugin.bypass', { pluginId: tape, bypass: false }).said).toBe('Switched on');
    expect(one('plugin.setState', { pluginId: tape, state: 'AAAA' })).toMatchObject({ what: `Guitar${dot}Tape Deck 2`, said: 'Set in its own window' });
  });

  test('what the user did in the window is said to be theirs', () => {
    expect(one('track.setMute', { trackId: vocal, mute: true }, { source: 'user' })).toMatchObject({ what: `You${dot}Lead vocal${dot}mute`, said: 'Muted', reason: null });
    expect(one('clip.add', { trackId: vocal, assetId: 'x' }, { source: 'import' }).what).toBe(`Import${dot}Lead vocal${dot}new clip`);
  });

  test('routing, sends, clips, curves, sections, the project', () => {
    expect(one('track.routeTo', { trackId: vocal, outputTrackId: vocals })).toMatchObject({ what: `Lead vocal${dot}output`, said: 'Into Vocals' });
    expect(one('track.routeTo', { trackId: vocal, outputTrackId: null }).said).toBe('Into the master');
    expect(one('track.setSend', { trackId: vocal, toTrackId: reverb, levelDb: -18 }, { was: [{ path: '/tracks/0/sends/0/levelDb', value: -24 }] })).toMatchObject({ what: `Lead vocal${dot}send to Reverb`, said: `To Reverb ${minus}24.0 to ${minus}18.0 dB` });
    expect(one('track.setSend', { trackId: vocal, toTrackId: reverb, levelDb: null }).said).toBe('Send removed');
    expect(one('clip.setGain', { clipId: clip, gainDb: -2 })).toMatchObject({ what: `Lead vocal${dot}clip gain`, said: `Gain ${minus}2.0 dB`, trackId: vocal });
    expect(one('clip.setFades', { clipId: clip, fadeInSeconds: 0.01, fadeOutSeconds: 1.5 }).said).toBe(`Fade in 10 ms${dot}Fade out 1.5 s`);
    expect(one('automation.setPoints', { trackId: vocals, target: { kind: 'volume' }, points: [{}, {}, {}] })).toMatchObject({ what: `Vocals${dot}volume over time`, said: '3 points' });
    expect(one('automation.setPoints', { trackId: vocal, target: { kind: 'parameter', pluginId: eq, parameterId: 'band4.gainDb' }, points: [{}] }).what).toBe(`Lead vocal${dot}EQ, band 4 gain over time`);
    expect(one('automation.clear', { trackId: vocal, target: { kind: 'send', toTrackId: reverb } }).what).toBe(`Lead vocal${dot}send to Reverb no longer moves`);
    expect(one('section.create', { name: 'Chorus', startBar: 9, lengthBars: 8 })).toMatchObject({ what: `Sections${dot}Chorus`, said: 'Bars 9 to 16', trackId: null });
    expect(one('project.setTempo', { bpm: 96 })).toMatchObject({ what: `Project${dot}tempo`, said: 'Tempo 96 bpm' });
    expect(one('project.setKey', { key: { tonic: 'A', mode: 'minor' } }).said).toBe('Key A minor');
    expect(one('history.restore', { checkpointId: before })).toMatchObject({ what: `Project${dot}back to a checkpoint`, said: 'Back to \u201cBefore the mix\u201d' });
    expect(one('track.create', { kind: 'bus', name: 'Vocals' })).toMatchObject({ what: `Vocals${dot}new bus`, trackId: vocals });
    expect(one('track.create', { kind: 'audio', name: 'Gone' })).toMatchObject({ what: `Gone${dot}new track`, trackId: null });
  });

  test('of where a file was on the disk, only its name is said', () => {
    const item = one('asset.import', { path: 'C:\\Users\\someone\\Music\\takes\\vocal take 2.wav' });
    expect(item.said).toBe('File vocal take 2.wav');
    expect(JSON.stringify(item)).not.toContain('someone');
    expect(one('asset.import', { path: '/home/someone/takes/kick.wav' }).said).toBe('File kick.wav');
  });

  test('what is no longer there is not named, and has nothing to show', () => {
    expect(one('track.setVolume', { trackId: 'trk_zzzzzzzzzzzz', volumeDb: -3 })).toMatchObject({ what: `A track${dot}volume`, trackId: null });
    expect(one('plugin.setParameters', { pluginId: 'plg_zzzzzzzzzzzz', parameters: { ratio: 2 } })).toMatchObject({ what: `A track${dot}effect`, said: null, trackId: null });
    expect(one('clip.delete', { clipId: 'clp_zzzzzzzzzzzz' }).what).toBe(`A track${dot}clip removed`);
  });

  test('a command the list has no words for is named as it is', () => {
    expect(one('part.assignVariant', { partId: 'prt_aaaaaaaaaaaa' }).what).toBe(`Part${dot}assign variant`);
  });
});

describe('a step of several commands', () => {
  const batch = (commands: Array<{ command: string; params: Record<string, unknown> }>, rest: Partial<LogEntry> = {}) => one('batch.apply', { commands }, { commands: commands.map((each) => each.command), ...rest });

  test('all on one track: the track, and how many changes', () => {
    const item = batch(
      [
        { command: 'track.setVolume', params: { trackId: vocal, volumeDb: -3 } },
        { command: 'track.setPan', params: { trackId: vocal, pan: 0.2 } },
      ],
      { was: [{ path: '/tracks/0/volumeDb', value: -6.5 }, { path: '/tracks/0/pan', value: 0 }] },
    );
    expect(item).toMatchObject({ what: `Lead vocal${dot}2 changes`, said: `Volume ${minus}6.5 to ${minus}3.0 dB${dot}Pan centre to 20 R`, trackId: vocal });
  });

  test('the same thing on several tracks: each by its name, and no value from before where the log could mean either', () => {
    const item = batch(
      [
        { command: 'track.setVolume', params: { trackId: vocal, volumeDb: -3 } },
        { command: 'track.setVolume', params: { trackId: guitar, volumeDb: -5 } },
      ],
      { was: [{ path: '/tracks/0/volumeDb', value: -6.5 }, { path: '/tracks/1/volumeDb', value: 0 }] },
    );
    expect(item).toMatchObject({ what: `2 tracks${dot}volume`, said: `Lead vocal Volume ${minus}3.0 dB${dot}Guitar Volume ${minus}5.0 dB`, trackId: vocal });
  });

  test('a track and something that is no track', () => {
    const item = batch([
      { command: 'track.setVolume', params: { trackId: vocal, volumeDb: -3 } },
      { command: 'project.setTempo', params: { bpm: 100 } },
    ]);
    expect(item.what).toBe(`Several things${dot}2 changes`);
  });

  test('without detail, from the names of its commands', () => {
    expect(one('batch.apply', {}, { params: undefined, commands: ['track.setVolume', 'track.setVolume'] }).what).toBe(`A track${dot}volume`);
  });
});

describe('what can be taken back and brought forward', () => {
  test('the latest step in effect is undone by itself, an older one with all after it', () => {
    const list = items(entry('track.setVolume', { trackId: vocal, volumeDb: -1 }), entry('track.setVolume', { trackId: vocal, volumeDb: -2 }), entry('track.setVolume', { trackId: vocal, volumeDb: -3 }));
    // Oldest first, as the stream shows them
    expect(list.map((item) => item.said)).toEqual([`Volume ${minus}1.0 dB`, `Volume ${minus}2.0 dB`, `Volume ${minus}3.0 dB`]);
    expect(list.map((item) => item.undo)).toEqual(['to', 'to', 'this']);
    expect(list.map((item) => item.redo)).toEqual([null, null, null]);
  });

  test('what was taken back last comes forward first', () => {
    const list = items(
      entry('track.setVolume', { trackId: vocal, volumeDb: -1 }),
      entry('track.setVolume', { trackId: vocal, volumeDb: -2 }, { undone: true, redoable: true }),
      entry('track.setVolume', { trackId: vocal, volumeDb: -3 }, { undone: true, redoable: true }),
      entry('history.undo', {}, { step: 3 }),
      entry('history.undo', {}, { step: 2 }),
    );
    expect(list.map((item) => item.state)).toEqual(['kept', 'reverted', 'reverted']);
    expect(list.map((item) => item.undo)).toEqual(['this', null, null]);
    expect(list.map((item) => item.redo)).toEqual([null, 'this', 'to']);
  });

  test('taken back for good: neither', () => {
    const list = items(entry('track.setVolume', { trackId: vocal, volumeDb: -2 }, { undone: true }), entry('history.undo', {}, { step: 1 }), entry('track.setPan', { trackId: vocal, pan: 0 }));
    expect(list.map((item) => [item.state, item.undo, item.redo])).toEqual([
      ['reverted', null, null],
      ['kept', 'this', null],
    ]);
  });

  test('making the project, checkpoints, undo and redo are no items', () => {
    for (const command of ['project.create', 'history.checkpoint', 'history.undo', 'history.redo']) expect(isStep(entry(command, {}))).toBe(false);
    for (const command of ['history.restore', 'batch.apply', 'track.create']) expect(isStep(entry(command, {}))).toBe(true);
  });
});

describe('what two places in the log differ by', () => {
  test('the steps in effect between them, and the tracks they name', () => {
    seq = 0;
    const history = log(
      entry('project.create', {}),
      entry('track.setVolume', { trackId: vocal }),
      entry('history.checkpoint', {}),
      entry('track.setVolume', { trackId: vocal }),
      entry('track.setPan', { trackId: guitar }, { undone: true }),
      entry('history.undo', {}, { step: 5 }),
      entry('track.setPan', { trackId: vocals }),
      entry('track.setMute', { trackId: vocal }),
    );
    expect(stepsBetween(history, 3, 8)).toEqual({ steps: 3, tracks: 2 });
    expect(stepsBetween(history, 8, 3)).toEqual({ steps: 3, tracks: 2 });
    expect(stepsBetween(history, 8, 8)).toEqual({ steps: 0, tracks: 0 });
    expect(stepsBetween(history, 0, 2)).toEqual({ steps: 1, tracks: 1 });
    // The window holds only the newest of the log: what lies before that can't be counted
    expect(stepsBetween(history.slice(0, 3), 2, 8)).toBeNull();
    expect(stepsBetween(history.slice(0, 3), 5, 8)).toEqual({ steps: 2, tracks: 2 });
  });
});

describe('what a comparison says of the two levels', () => {
  const side = (gainDb: number, loudnessLufs: number | null = -18) => ({ checkpoint: null, loudnessLufs, gainDb });
  const comparing = (a: number, b: number, rest: Partial<Comparing> = {}): Comparing => ({ a: side(a), b: side(b), hearing: 'a', ready: true, jobId: null, matched: true, over: null, ...rest });

  test('while the two are being made: how far', () => {
    expect(matchWords(comparing(0, 0, { ready: false }), null)).toEqual({ text: 'Making both versions', warn: false });
    expect(matchWords(comparing(0, 0, { ready: false }), 0.416)).toEqual({ text: `Making both versions${dot}42 %`, warn: false });
  });

  test('the louder one is the one played quieter, by so much', () => {
    expect(matchWords(comparing(0, -3.72), null).text).toBe(`Matched loudness${dot}B played 3.7 dB quieter`);
    expect(matchWords(comparing(-0.6, 0), null).text).toBe(`Matched loudness${dot}A played 0.6 dB quieter`);
  });

  test('equally loud, also when they differ by less than can be written', () => {
    expect(matchWords(comparing(0, 0), null).text).toBe(`Matched loudness${dot}both are equally loud`);
    expect(matchWords(comparing(-0.013, 0), null).text).toBe(`Matched loudness${dot}both are equally loud`);
    expect(turnedDown(-0.05)).toBe(true);
    expect(turnedDown(-0.049)).toBe(false);
  });

  test('one that could not be measured: said as a warning', () => {
    expect(matchWords(comparing(0, 0, { matched: false }), null)).toEqual({ text: `Not matched${dot}one of them is silent`, warn: true });
  });
});
