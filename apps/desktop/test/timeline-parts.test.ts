// What the timeline is made from, apart from the window: beats and seconds, where a clip's audio falls when it is
// stretched, the outlines of audio files, and a project as rows of clips and curves.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type Clip, type Meta, type Project } from '../../../packages/protocol/src/index.ts';
import { writeTone } from '../../../packages/protocol/test/tone.ts';
import type { Answer } from '../src/window/bridge.ts';
import { fromBase64, levelOf, Peaks, PeakStore } from '../src/window/timeline/peaks.ts';
import { songOf } from '../src/window/timeline/scene.ts';
import { clipSpan, Tempo } from '../src/window/timeline/time.ts';
import { engineProgram } from './find-engine.ts';

const user: Meta = { source: 'user' };
const clip = (more: Partial<Clip> = {}): Clip => ({ id: 'clp_0123456789ab', assetId: 'ast_0123456789ab', startBeats: 8, offsetSeconds: 1, lengthSeconds: 4, gainDb: 0, fadeInSeconds: 0, fadeOutSeconds: 0, stretch: null, ...more });

describe('beats and seconds', () => {
  test('at one tempo', () => {
    const tempo = new Tempo([{ beat: 0, bpm: 120 }]);
    expect(tempo.secondsAt(4)).toBe(2);
    expect(tempo.beatsAt(2)).toBe(4);
  });

  test('the tempo steps at each point of the map, both ways', () => {
    const tempo = new Tempo([
      { beat: 0, bpm: 120 },
      { beat: 8, bpm: 60 },
      { beat: 12, bpm: 240 },
    ]);
    expect(tempo.secondsAt(8)).toBe(4);
    expect(tempo.secondsAt(10)).toBe(6);
    expect(tempo.secondsAt(12)).toBe(8);
    expect(tempo.secondsAt(16)).toBe(9);
    for (const beat of [0, 3.5, 8, 9.25, 12, 40]) expect(tempo.beatsAt(tempo.secondsAt(beat))).toBeCloseTo(beat, 9);
  });

  test('a project without a tempo map is at 120', () => {
    expect(new Tempo([]).secondsAt(2)).toBe(1);
  });
});

describe('where a clip\'s audio falls', () => {
  const tempo = new Tempo([{ beat: 0, bpm: 120 }]);

  test('without a stretch a second of the file is a second on the timeline', () => {
    const span = clipSpan(clip(), tempo);
    expect(span.fromBeat).toBe(8);
    expect(span.toBeat).toBe(16); // 4 seconds at 120 are 8 beats
    expect(span.sourceAt(8)).toBe(1); // it begins a second into its file
    expect(span.sourceAt(12)).toBe(3);
  });

  test('with a time ratio it plays that many times as long', () => {
    const span = clipSpan(clip({ stretch: { timeRatio: 2 } }), tempo);
    expect(span.toBeat).toBe(24);
    expect(span.sourceAt(16)).toBe(3); // half way through the clip: half way through its 4 seconds
  });

  test('with markers the file\'s seconds are tied to beats, whatever the tempo', () => {
    // Recorded at 100 bpm: a beat every 0.6 seconds. It keeps to the beat at any tempo.
    const markers = [
      { seconds: 0, beats: 0 },
      { seconds: 6, beats: 10 },
    ];
    for (const bpm of [100, 120, 73]) {
      const span = clipSpan(clip({ offsetSeconds: 1.2, lengthSeconds: 4.8, stretch: { markers } }), new Tempo([{ beat: 0, bpm }]));
      expect(span.toBeat).toBeCloseTo(8 + 8, 9); // 4.8 seconds of the file are 8 of its beats
      expect(span.sourceAt(8)).toBeCloseTo(1.2, 9);
      expect(span.sourceAt(12)).toBeCloseTo(1.2 + 2.4, 9);
    }
  });

  test('between two markers the audio runs evenly; beyond the last it goes on as before it', () => {
    const markers = [
      { seconds: 0, beats: 0 },
      { seconds: 1, beats: 4 },
      { seconds: 3, beats: 8 },
    ];
    const span = clipSpan(clip({ startBeats: 0, offsetSeconds: 0, lengthSeconds: 4, stretch: { markers } }), tempo);
    expect(span.sourceAt(2)).toBeCloseTo(0.5, 9);
    expect(span.sourceAt(6)).toBeCloseTo(2, 9);
    expect(span.toBeat).toBeCloseTo(10, 9); // a second past the last marker, at 2 beats a second
  });
});

describe('the outline of an audio file', () => {
  const levels = Uint8Array.from({ length: 1000 }, (_, i) => (i === 437 ? 255 : i % 100));
  const peaks = new Peaks(levels, 50);

  test('the highest level of a stretch is the highest of its levels, however long the stretch', () => {
    const plain = (from: number, to: number): number => {
      let most = 0;
      for (let i = from; i < to; i++) most = Math.max(most, levels[i]!);
      return levelOf(most);
    };
    for (const [from, to] of [[0, 1], [0, 1000], [3, 4], [100, 437], [100, 438], [438, 999], [437, 438], [255, 257], [0, 512], [1, 513], [999, 1000]] as const) {
      expect(peaks.between(from / 50, to / 50), `${from} to ${to}`).toBe(plain(from, to));
    }
    expect(peaks.seconds).toBe(20);
  });

  test('a stretch shorter than one level is that level; one outside the file is silence or its nearest end', () => {
    expect(peaks.between(8.741, 8.742)).toBe(1); // inside level 437
    expect(peaks.between(8.76, 8.761)).toBe(levelOf(38));
    expect(peaks.between(-5, -4)).toBe(0);
    // The bytes are on a scale of decibels: 72 dB over 255 steps, so 21 steps are about 6 dB, a half
    expect(levelOf(255)).toBe(1);
    expect(levelOf(234)).toBeCloseTo(0.5, 1);
    expect(levelOf(1)).toBeCloseTo(10 ** (-71.7 / 20), 5);
    expect(levelOf(0)).toBe(0);
    expect(peaks.between(25, 26)).toBe(0);
    expect(new Peaks(new Uint8Array(0), 50).between(0, 10)).toBe(0);
  });

  test('a long stretch takes a handful of steps, not one for each level', () => {
    const long = new Peaks(new Uint8Array(50 * 60 * 30).fill(7), 50); // half an hour
    const before = performance.now();
    for (let i = 0; i < 20000; i++) long.between(i * 0.01, i * 0.01 + 1200);
    expect(performance.now() - before).toBeLessThan(250);
    expect(long.between(3, 1500)).toBe(levelOf(7));
  });

  test('bytes come out of base64 as they went in', () => {
    expect([...fromBase64('AEB/gP8=')]).toEqual([0, 64, 127, 128, 255]);
    expect(fromBase64('')).toHaveLength(0);
  });

  test('an outline that is not there yet is asked for again until it is, once, and then told of', async () => {
    const answers: Array<Answer<{ assetId: string; ready: boolean; perSecond: number; peaks: string }>> = [
      { ok: true, value: { assetId: 'ast_a', ready: false, perSecond: 50, peaks: '' } },
      { ok: true, value: { assetId: 'ast_a', ready: false, perSecond: 50, peaks: '' } },
      { ok: true, value: { assetId: 'ast_a', ready: true, perSecond: 50, peaks: 'AEB/gP8=' } },
    ];
    const asked: string[] = [];
    let news = 0;
    const came = new Promise<void>((resolve) => {
      const store = new PeakStore(
        async (assetId) => {
          asked.push(assetId);
          return answers[asked.length - 1]!;
        },
        () => {
          news++;
          expect(store.of('ast_a')!.between(0, 1)).toBe(1);
          resolve();
        },
        1,
      );
      expect(store.of('ast_a')).toBeNull();
      expect(store.of('ast_a')).toBeNull(); // asking twice does not ask the engine twice
    });
    await came;
    expect(asked).toEqual(['ast_a', 'ast_a', 'ast_a']);
    expect(news).toBe(1);
  });

  test('a file the engine can\'t read stays without an outline, and is not asked for again', async () => {
    let asked = 0;
    const store = new PeakStore(async () => {
      asked++;
      return { ok: false, refusal: { message: 'Can\'t read it as audio.', reason: 'IO', data: {} } };
    }, () => undefined);
    expect(store.of('ast_b')).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(store.of('ast_b')).toBeNull();
    expect(asked).toBe(1);
  });

  test('a store that is closed stops asking', async () => {
    let asked = 0;
    const store = new PeakStore(async () => {
      asked++;
      return { ok: true, value: { assetId: 'ast_c', ready: false, perSecond: 50, peaks: '' } };
    }, () => undefined, 1);
    store.of('ast_c');
    await new Promise((resolve) => setTimeout(resolve, 20));
    store.close();
    const then = asked;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(asked).toBeLessThanOrEqual(then + 1);
    expect(then).toBeGreaterThan(1);
  });
});

describe('a project as the timeline shows it', () => {
  const project = (more: Partial<Project> = {}): Project =>
    ({
      id: 'prj_0123456789ab',
      name: 'Made up',
      tempoMap: [{ beat: 0, bpm: 120 }],
      timeSignature: { numerator: 3, denominator: 4 },
      parts: [],
      sections: [
        { id: 'sec_a', name: 'Verse', startBar: 1, lengthBars: 8, choices: [] },
        { id: 'sec_b', name: 'Chorus', startBar: 9, lengthBars: 4, choices: [] },
      ],
      tracks: [
        {
          id: 'trk_a',
          kind: 'audio',
          name: 'Voice',
          colour: '#c59cfc',
          locked: true,
          mute: false,
          volumeDb: 0,
          outputTrackId: null,
          sends: [],
          clips: [clip({ startBeats: 3, offsetSeconds: 2, lengthSeconds: 4, gainDb: -6.0206 })],
          automation: [
            { target: { kind: 'pan' }, points: [{ beat: 0, value: -1 }] },
            { target: { kind: 'volume' }, points: [{ beat: 6, value: -27 }, { beat: 12, value: 6 }, { beat: 12, value: -200 }] },
          ],
        },
        { id: 'trk_b', kind: 'bus', name: 'Sum', colour: null, locked: false, mute: true, volumeDb: 0, outputTrackId: null, sends: [], clips: [], automation: [{ target: { kind: 'parameter', pluginId: 'plg_a', parameterId: 'mix' }, points: [{ beat: 0, value: 20 }, { beat: 9, value: 80 }] }] },
        { id: 'trk_c', kind: 'master', name: 'Master', colour: '#808080', locked: false, mute: false, volumeDb: 0, outputTrackId: null, sends: [], clips: [], automation: [] },
      ],
      ...more,
    }) as unknown as Project;

  const none = { of: () => null, arrived: 0 };
  const outline = new Peaks(Uint8Array.from({ length: 500 }, (_, i) => (i < 150 ? 255 : i < 250 ? 128 : 0)), 50); // 3 s loud, 2 s half, then silence

  test('sections and the song\'s length are in beats, by the time signature; an empty stretch is still shown', () => {
    const song = songOf(project(), none);
    expect(song.beatsPerBar).toBe(3);
    expect(song.sections).toEqual([
      { name: 'Verse', bar: 1, startBeat: 0, lengthBeats: 24 },
      { name: 'Chorus', bar: 9, startBeat: 24, lengthBeats: 12 },
    ]);
    expect(song.endBeats).toBe(36);
    // Never less than 32 bars, so that a new project is not a blank
    expect(song.lengthBeats).toBe(96);
    expect(songOf(project({ sections: [{ id: 'sec_a', name: 'Long', startBar: 1, lengthBars: 50, choices: [] }] }), none).lengthBeats).toBe(150);
  });

  test('a row has its track\'s colour as one of the twelve, and says what is a sum and what is left as is', () => {
    const [voice, sum, master] = songOf(project(), none).rows;
    expect(voice).toMatchObject({ colour: '11', bus: false, locked: true });
    expect(sum).toMatchObject({ colour: 'neutral', bus: true, locked: false });
    expect(master).toMatchObject({ colour: 'neutral', bus: true });
  });

  test('a clip\'s waveform is its stretch of the file, with the clip\'s gain, and nothing while the outline is not there', () => {
    const wave = songOf(project(), { of: () => outline, arrived: 1 }).rows[0]!.clips[0]!;
    expect(wave.fromBeat).toBe(3);
    expect(wave.toBeat).toBe(11);
    // It begins 2 seconds into the file: one more loud second (2 beats), then 2 seconds at half, then silence
    expect(wave.level(3, 3.1)).toBeCloseTo(0.5, 3); // full scale, 6 dB down
    expect(wave.level(5.2, 5.3)).toBeCloseTo(levelOf(128) * 0.5, 3);
    expect(wave.level(9.5, 9.6)).toBe(0);
    // Nothing of the file before the clip's start or after its end is shown at its edges
    expect(wave.level(2, 3)).toBe(0);
    expect(wave.level(11, 12)).toBe(0);
    expect(songOf(project(), none).rows[0]!.clips[0]!.level(3, 4)).toBe(0);
  });

  test('a bus, a return and the master show the sum of what plays into them, by power, with each track\'s volume', () => {
    const track = (id: string, kind: string, more: object = {}): object => ({ id, kind, name: id, colour: null, locked: false, mute: false, volumeDb: 0, outputTrackId: null, sends: [], clips: [], automation: [], ...more });
    // (Files that are as loud all through as the sums below are worked out with, to the last digit: an outline's
    // own levels are in steps of a quarter of a dB)
    const flat = (level: number): Peaks => ({ seconds: 20, between: () => level }) as unknown as Peaks;
    const files: Record<string, Peaks> = { ast_a: flat(0.6), ast_b: flat(0.8), ast_c: flat(1) };
    const song = (tracks: object[]) => songOf(project({ tracks: tracks as never }), { of: (id) => files[id] ?? null, arrived: 3 });
    const one = (assetId: string, startBeats = 0) => [clip({ assetId, startBeats, offsetSeconds: 0, lengthSeconds: 4 })];

    const rows = song([
      track('trk_a', 'audio', { clips: one('ast_a'), outputTrackId: 'trk_bus' }),
      track('trk_b', 'audio', { clips: one('ast_b', 4), outputTrackId: 'trk_bus', sends: [{ toTrackId: 'trk_ret', levelDb: -6.0206 }] }),
      track('trk_c', 'audio', { clips: one('ast_c'), volumeDb: -100 }), // turned all the way down
      track('trk_d', 'audio', { clips: one('ast_c'), mute: true, outputTrackId: 'trk_bus' }),
      track('trk_bus', 'bus', { volumeDb: -6.0206 }),
      track('trk_ret', 'return'),
      track('trk_m', 'master'),
    ]).rows;

    const bus = rows[4]!.clips;
    expect(bus).toHaveLength(1);
    expect([bus[0]!.fromBeat, bus[0]!.toBeat]).toEqual([0, 12]);
    expect(bus[0]!.level(1, 1.5)).toBeCloseTo(0.6, 2); // only the first sounds here
    expect(bus[0]!.level(5, 5.5)).toBeCloseTo(1, 2); // 0.6 and 0.8 by power: 1
    expect(bus[0]!.level(10, 10.5)).toBeCloseTo(0.8, 2);
    // The return gets what is sent to it, at the send's level
    expect(rows[5]!.clips[0]!.level(5, 5.5)).toBeCloseTo(0.4, 2);
    expect(rows[5]!.clips[0]!.fromBeat).toBe(4);
    // The master: the bus at its volume, and the return; the track turned all the way down adds nothing
    expect(rows[6]!.clips[0]!.level(5, 5.5)).toBeCloseTo(Math.hypot(0.5, 0.4), 2);
    expect(rows[6]!.clips[0]!.level(1, 1.5)).toBeCloseTo(0.3, 2);
    // What has nothing playing into it has nothing to show
    expect(song([track('trk_bus', 'bus'), track('trk_m', 'master')]).rows.map((row) => row.clips.length)).toEqual([0, 0]);

    // A row is drawn as tall as its loudest place needs to come near the top: a quiet sum is not a flat line. The
    // bus reaches the top by itself and is drawn as it is; the return comes to 0.4 and the master to 0.64, and are
    // drawn taller by what that lacks. What plays on into the master is not made louder by it (the levels above).
    const gain = (row: number): number => (rows[row]!.waveGain as () => number)();
    expect(gain(4)).toBe(1);
    expect(gain(5)).toBeCloseTo(0.9 / 0.4, 2);
    expect(gain(6)).toBeCloseTo(0.9 / Math.hypot(0.5, 0.4), 2);
    // A single quiet recording was drawn so before; and never more than 40 dB taller, which would draw the hiss
    const quiet = song([track('trk_a', 'audio', { clips: one('ast_a'), volumeDb: -60, outputTrackId: null }), track('trk_m', 'master')]).rows;
    expect((quiet[0]!.waveGain as () => number)()).toBeCloseTo(0.9 / 0.6, 2);
    expect((quiet[1]!.waveGain as () => number)()).toBe(100);
  });

  test('a sum of many loud tracks is not cut off into one block: it is drawn smaller as a whole, and keeps its shape', () => {
    const track = (id: string, kind: string, more: object = {}): object => ({ id, kind, name: id, colour: null, locked: false, mute: false, volumeDb: 0, outputTrackId: null, sends: [], clips: [], automation: [], ...more });
    // Eight tracks of drums near the top, of which four play in the first half only
    const files: Record<string, Peaks> = { loud: new Peaks(new Uint8Array(1000).fill(230), 50) };
    const drums = Array.from({ length: 8 }, (_, i) => track(`trk_${i}`, 'audio', { clips: [clip({ assetId: 'loud', startBeats: 0, offsetSeconds: 0, lengthSeconds: i < 4 ? 2 : 4 })] }));
    const master = songOf(project({ tracks: [...drums, track('trk_m', 'master')] as never }), { of: (id) => files[id] ?? null, arrived: 1 }).rows[8]!.clips[0]!;
    const early = master.level(1, 1.25);
    const late = master.level(master.toBeat - 1.25, master.toBeat - 1);
    // The fullest place stands at the top, and where half the tracks play the sum is lower by what half the power is
    expect(early).toBeCloseTo(1, 2);
    expect(late).toBeCloseTo(Math.SQRT1_2, 2);
  });

  test('the columns of a sum are kept although their width differs in its last digits from one to the next', () => {
    let asked = 0;
    const outlines = {
      arrived: 1,
      of: () => {
        asked++;
        return new Peaks(new Uint8Array(1000).fill(128), 50);
      },
    };
    const tracks = [
      { id: 'trk_a', kind: 'audio', name: 'a', colour: null, locked: false, mute: false, volumeDb: 0, outputTrackId: null, sends: [], clips: [clip({ startBeats: 0, offsetSeconds: 0 })], automation: [] },
      { id: 'trk_m', kind: 'master', name: 'm', colour: null, locked: false, mute: false, volumeDb: 0, outputTrackId: null, sends: [], clips: [], automation: [] },
    ];
    const sum = songOf(project({ tracks: tracks as never }), outlines).rows[1]!.clips[0]!;
    // Columns as a painter asks for them: each from where the last ended, a third of a tenth of a beat wide
    const wide = 0.1 / 3;
    const columns = Array.from({ length: 40 }, (_, i) => [i * wide, (i + 1) * wide] as const);
    for (const [from, to] of columns) sum.level(from, to);
    expect(asked).toBe(40);
    // The same picture again: nothing is worked out anew
    for (const [from, to] of columns) sum.level(from, to);
    expect(asked).toBe(40);
  });

  test('a sum is worked out once for each column, and anew when another outline has come', () => {
    let asked = 0;
    const outlines = {
      arrived: 1,
      of: () => {
        asked++;
        return new Peaks(new Uint8Array(1000).fill(128), 50);
      },
    };
    const tracks = [
      { id: 'trk_a', kind: 'audio', name: 'a', colour: null, locked: false, mute: false, volumeDb: 0, outputTrackId: null, sends: [], clips: [clip({ startBeats: 0, offsetSeconds: 0 })], automation: [] },
      { id: 'trk_m', kind: 'master', name: 'm', colour: null, locked: false, mute: false, volumeDb: 0, outputTrackId: null, sends: [], clips: [], automation: [] },
    ];
    const sum = songOf(project({ tracks: tracks as never }), outlines).rows[1]!.clips[0]!;
    for (let i = 0; i < 5; i++) sum.level(2, 2.25);
    expect(asked).toBe(1);
    sum.level(2.25, 2.5);
    expect(asked).toBe(2);
    outlines.arrived = 2;
    sum.level(2, 2.25);
    expect(asked).toBe(3);
  });

  test('one curve to a row: the level before the pan, flat before its first point and after its last', () => {
    const [voice, sum, master] = songOf(project(), none).rows;
    // A level over the stretch of its own values: what lies half way between them is half way up the row, and a
    // value beyond the scale counts as the scale's end
    expect(voice!.automation).toEqual([
      { beat: 0, value: 0.5 },
      { beat: 6, value: 0.5 },
      { beat: 12, value: 1 },
      { beat: 12, value: 0 },
      { beat: 96, value: 0 },
    ]);
    // A parameter of an effect: over the stretch of its own values
    expect(sum!.automation).toEqual([
      { beat: 0, value: 0 },
      { beat: 9, value: 1 },
      { beat: 96, value: 1 },
    ]);
    expect(master!.automation).toBeNull();
  });

  test('a small ride of the level is seen as one: the row shows at least 6 dB to either side of the middle of what is set', () => {
    const ride = { id: 'trk_a', kind: 'audio', name: 'Voice', colour: null, locked: false, mute: false, volumeDb: 0, outputTrackId: null, sends: [], clips: [], automation: [{ target: { kind: 'volume' }, points: [{ beat: 0, value: -8 }, { beat: 12, value: -6 }] }] };
    const curve = songOf(project({ tracks: [ride] as never }), none).rows[0]!.automation!;
    // 2 dB of the 12 that the row shows: a sixth of its height, about its middle
    expect(curve[0]!.value).toBeCloseTo(0.5 - 1 / 12, 6);
    expect(curve[1]!.value).toBeCloseTo(0.5 + 1 / 12, 6);
    // One value all along stands in the middle
    const flat = songOf(project({ tracks: [{ ...ride, automation: [{ target: { kind: 'send', toTrackId: 'trk_r' }, points: [{ beat: 0, value: -12 }] }] }] as never }), none).rows[0]!.automation!;
    expect(flat.every((point) => point.value === 0.5)).toBe(true);
  });
});

describe.skipIf(!engineProgram)('the window\'s sums are the engine\'s', () => {
  let folder: string;
  let stop: () => Promise<void>;
  let client: EngineClient;

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-time-'));
    const tone = join(folder, 'tone.wav');
    writeTone(tone, 12);
    const own = await startEngine({ program: engineProgram!, device: 'clock' });
    stop = async () => void (await own.stop());
    client = await EngineClient.connect(own.port, own.token);
    await client.command('project.create', { meta: user, folder: join(folder, 'Song'), name: 'Song' });
    await client.command('project.setTempo', { meta: user, tempoMap: [{ beat: 0, bpm: 96 }, { beat: 7, bpm: 133 }, { beat: 15, bpm: 71.5 }] });
    await client.command('asset.import', { meta: user, path: tone });
  }, 60000);

  afterAll(async () => {
    client?.close();
    await stop?.();
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  test.each([
    ['no stretch', null],
    ['a time ratio', { timeRatio: 1.37 }],
    ['a time ratio and a shift in pitch', { timeRatio: 0.8, pitchSemitones: 2 }],
    ['markers', { markers: [{ seconds: 0.5, beats: 1 }, { seconds: 3, beats: 6.5 }, { seconds: 9, beats: 14 }] }],
  ] as const)('how long a clip plays, across changes of tempo: %s', async (_name, stretch) => {
    const { project } = await client.command('project.getState', { meta: user, detail: 'full' });
    const { track } = await client.command('track.create', { meta: user, kind: 'audio', name: 'One' });
    const added = await client.command('clip.add', { meta: user, trackId: track.id, assetId: project!.assets[0]!.id, at: { beats: 2.5 }, offsetSeconds: 1.25, lengthSeconds: 8.5 });
    const { clip: placed, playedSeconds } = await client.command('clip.setStretch', { meta: user, clipId: added.clip.id, stretch: stretch as never });

    const tempo = new Tempo((await client.command('project.getState', { meta: user, detail: 'full' })).project!.tempoMap);
    const span = clipSpan(placed, tempo);
    expect(tempo.secondsAt(span.toBeat) - tempo.secondsAt(span.fromBeat)).toBeCloseTo(playedSeconds, 6);
    // And the end of the song is where the engine has it
    // (stretched audio is made beside everything else: until it is there, nothing of the clip can be played)
    let transport = await client.command('transport.get', { meta: user });
    for (let tries = 0; transport.lengthSeconds === 0 && tries < 400; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      transport = await client.command('transport.get', { meta: user });
    }
    expect(tempo.secondsAt(span.toBeat)).toBeCloseTo(transport.lengthSeconds, 6);
    expect(span.sourceAt(span.fromBeat)).toBeCloseTo(1.25, 6);
    expect(span.sourceAt(span.toBeat)).toBeCloseTo(1.25 + 8.5, 6);

    // Reversed, the clip lies where it lay and is as long, and plays its piece of the file from the other end
    await client.command('clip.setReversed', { meta: user, clipId: placed.id, reversed: true });
    const turned = (await client.command('project.getState', { meta: user, detail: 'full' })).project!.tracks.find((one) => one.id === track.id)!.clips[0]!;
    expect(turned.reversed).toBe(true);
    const back = clipSpan(turned, tempo);
    expect([back.fromBeat, back.toBeat]).toEqual([span.fromBeat, span.toBeat]);
    expect(back.sourceAt(back.fromBeat)).toBeCloseTo(1.25 + 8.5, 6);
    expect(back.sourceAt(back.toBeat)).toBeCloseTo(1.25, 6);
    const middle = (span.fromBeat + span.toBeat) / 2;
    // Turned round in time: a quarter of the way in, it plays what it played a quarter before its end
    const quarter = tempo.beatsAt(tempo.secondsAt(span.fromBeat) + (tempo.secondsAt(span.toBeat) - tempo.secondsAt(span.fromBeat)) / 4);
    const threeQuarters = tempo.beatsAt(tempo.secondsAt(span.fromBeat) + ((tempo.secondsAt(span.toBeat) - tempo.secondsAt(span.fromBeat)) * 3) / 4);
    expect(back.sourceAt(quarter)).toBeCloseTo(span.sourceAt(threeQuarters), 6);
    // It can't be cut while it is: the engine says what to do instead
    await expect(client.command('clip.split', { meta: user, clipId: placed.id, at: { beats: middle } })).rejects.toMatchObject({ reason: 'UNSUPPORTED' });
    // The right way round again, the field is gone from the clip
    await client.command('clip.setReversed', { meta: user, clipId: placed.id, reversed: false });
    expect('reversed' in (await client.command('project.getState', { meta: user, detail: 'full' })).project!.tracks.find((one) => one.id === track.id)!.clips[0]!).toBe(false);
    await client.command('track.delete', { meta: user, trackId: track.id });
  });
});
