// The sample folder: sounds that are made up here, measured by the real engine and sorted without a model.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, EngineError, startEngine, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { newRunId, Session } from '../src/index.ts';
import { flairTracks } from '../src/moments.ts';
import { keyFits, sampleId, samplesText, scanSamples, sortSound, soundFiles, type Sample } from '../src/samples.ts';
import { call, user, writeSound } from './song.ts';

// Noise that is the same every time
const noise = (): ((t: number) => number) => {
  let seed = 12345;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  };
};

describe.skipIf(!engineProgram)('the sample folder', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let folder: string;
  let songs: string;

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-samples-'));
    songs = mkdtempSync(join(tmpdir(), 'gk-samples-song-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    mkdirSync(join(folder, 'Build ups'), { recursive: true });
    mkdirSync(join(folder, 'Hits'), { recursive: true });
    const hiss = noise();
    // Noise that gets louder for nearly four seconds, and stops
    writeSound(join(folder, 'Build ups', 'Noise up.wav'), 3.7, (t) => 0.5 * 10 ** ((-40 * (1 - t / 4)) / 20) * hiss(t));
    // A tone that climbs two octaves at one level
    writeSound(join(folder, 'Build ups', 'Tone up.wav'), 4, (t) => 0.3 * Math.sin(2 * Math.PI * (200 * t + (600 / 8) * t * t)));
    // A low hit that dies away
    writeSound(join(folder, 'Hits', 'Boom.wav'), 3, (t) => 0.8 * Math.exp(-t / 0.25) * (Math.sin(2 * Math.PI * 55 * t) + 0.3 * hiss(t)));
    // A tone that falls and fades
    writeSound(join(folder, 'Fall.wav'), 4, (t) => 0.5 * 10 ** ((-30 * (t / 4)) / 20) * Math.sin(2 * Math.PI * (800 * t - (700 / 8) * t * t)));
    // Noise that swells and falls away
    writeSound(join(folder, 'Whoosh.wav'), 3, (t) => 0.5 * Math.exp(-(((t - 1.5) / 0.45) ** 2)) * hiss(t));
    // A chord held at one level: nothing of the above
    writeSound(join(folder, 'Pad.wav'), 3, (t) => 0.15 * (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 261.63 * t) + Math.sin(2 * Math.PI * 329.63 * t)));
    writeFileSync(join(folder, 'notes.txt'), 'not a sound');
    writeFileSync(join(folder, 'Broken.wav'), 'not a sound either');
  }, 60000);

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(songs, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('only the user has a file of the computer measured', async () => {
    const path = join(folder, 'Whoosh.wav');
    for (const source of ['agent', 'mcp'] as const) {
      const refused = await client.command('sample.measure', { meta: { source, runId: 'run_000000000000' } as never, path }).then(() => null, (error: unknown) => error as EngineError);
      expect(refused?.reason).toBe('UNSUPPORTED');
      expect(refused?.message).toContain("the user's to say");
    }
    const reading = await client.command('sample.measure', { meta: { source: 'user' }, path });
    expect(reading).toMatchObject({ seconds: 3, measuredSeconds: 3, channels: 2, perSecond: 20 });
    expect(reading.levelsDb).toHaveLength(60);
    // Its top is in the middle, and the ends are silent
    expect(reading.peakAtSeconds).toBeGreaterThan(1.2);
    expect(reading.peakAtSeconds).toBeLessThan(1.8);
    expect(reading.levelsDb[0]).toBeLessThan(-60);
    expect(Math.max(...reading.levelsDb)).toBeGreaterThan(-20);
    expect((await client.command('sample.measure', { meta: { source: 'user' }, path: join(folder, 'Broken.wav') }).then(() => null, (error: unknown) => error as EngineError))?.reason).toBe('UNSUPPORTED');
    expect((await client.command('sample.measure', { meta: { source: 'user' }, path: join(folder, 'Nothing.wav') }).then(() => null, (error: unknown) => error as EngineError))?.reason).toBe('NOT_FOUND');
  });

  test('a scan finds the sounds, sorts each by how it moves, and leaves out what is not a sound', async () => {
    expect((await soundFiles(folder)).files).toEqual(['Broken.wav', 'Build ups/Noise up.wav', 'Build ups/Tone up.wav', 'Fall.wav', 'Hits/Boom.wav', 'Pad.wav', 'Whoosh.wav']);
    const seen: number[][] = [];
    const { samples, more, unread } = await scanSamples({ engine: client, folder, onProgress: (done, of) => seen.push([done, of]) });
    expect([more, unread]).toEqual([false, 1]);
    expect(seen.at(0)).toEqual([0, 7]);
    expect(seen.at(-1)).toEqual([7, 7]);
    expect(samples.map((sample) => [sample.file, sample.kind])).toEqual([
      ['Build ups/Noise up.wav', 'riser'],
      ['Build ups/Tone up.wav', 'riser'],
      ['Fall.wav', 'downer'],
      ['Hits/Boom.wav', 'impact'],
      ['Pad.wav', 'other'],
      ['Whoosh.wav', 'sweep'],
    ]);
    const by = Object.fromEntries(samples.map((sample) => [sample.name, sample]));
    expect(by['Boom']!.peakAtSeconds).toBeLessThan(0.1);
    expect(by['Noise up']!.peakAtSeconds).toBeGreaterThan(3.5);
    expect(by['Noise up']).toMatchObject({ id: sampleId('Build ups/Noise up.wav'), seconds: 3.7, sortedBy: 'app', key: null });
    expect(by['Noise up']!.id).toMatch(/^smp_[0-9a-z]{12}$/);
    // The chord is heard as what it is
    expect(by['Pad']!.key).toBe('A minor');

    // The user says the pad is a riser after all: a later scan leaves it so, and measures nothing again
    const corrected = samples.map((sample): Sample => (sample.name === 'Pad' ? { ...sample, kind: 'riser', sortedBy: 'user' } : sample));
    let asked = 0;
    const counting = { command: ((name: string, params: unknown) => ((asked += name === 'sample.measure' ? 1 : 0), client.command(name as never, params as never))) as typeof client.command };
    const again = await scanSamples({ engine: counting, folder, known: corrected });
    expect(asked).toBe(1);
    expect(again.samples.find((sample) => sample.name === 'Pad')).toMatchObject({ kind: 'riser', sortedBy: 'user' });
    expect(again.samples).toEqual(corrected);
  }, 60000);

  test('the AI puts a sound of the folder at a change of section: a riser over whole bars, an impact on the first beat, and a pitch only where it fits', async () => {
    const { samples } = await scanSamples({ engine: client, folder });
    // A song of three sections of two bars at 120, in C major, with one track that plays a tone
    // (Outside the sample folder, and taken away when the engine has let go of it)
    const place = songs;
    {
      await client.command('project.create', { meta: user, folder: join(place, 'Song'), name: 'Song', bpm: 120 });
      await client.command('project.setKey', { meta: user, key: { tonic: 'C', mode: 'major' } });
      writeSound(join(place, 'tone.wav'), 12, (t) => 0.1 * Math.sin(2 * Math.PI * 220 * t));
      const tone = (await client.command('asset.import', { meta: user, path: join(place, 'tone.wav') })).asset.id;
      const track = (await client.command('track.create', { meta: user, kind: 'audio', name: 'Keys' })).track.id;
      await client.command('clip.add', { meta: user, trackId: track, assetId: tone, at: { beats: 0 } });
      const sections: string[] = [];
      for (const [name, startBar] of [['Verse', 1], ['Chorus', 3], ['Outro', 5]] as const) sections.push((await client.command('section.create', { meta: user, name, startBar, lengthBars: 2 })).section.id);
      const project = async () => (await client.command('project.getState', { meta: user, detail: 'full' })).project!;
      const id = (name: string): string => samples.find((sample) => sample.name === name)!.id;

      // Without a folder the move is not offered, and there is no list of sounds
      const bare = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'plenty' });
      expect(bare.tools().map((tool) => tool.name)).not.toContain('get_samples');
      expect(JSON.stringify(bare.tools().find((tool) => tool.name === 'add_moment'))).not.toContain('sample_id');
      expect(bare.tools().find((tool) => tool.name === 'add_moment')!.description).not.toContain('sample:');

      const session = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'plenty', samples: { folder, samples } });
      const listed = await call(session, 'get_samples');
      expect(listed.text).toContain(`- ${id('Noise up')} · "Noise up" · 3.7 s, its top at `);
      expect(listed.text).toContain('impacts (1):');
      // The chord is not sorted as anything to put at a change, so it is not listed
      expect(listed.text).not.toContain('Pad');

      // The riser: two bars are four seconds here, and it is a little shorter: it is stretched to them, and begins two bars before the chorus
      const riser = await call(session, 'add_moment', { section_id: sections[1], move: 'sample', sample_id: id('Noise up'), why: 'The chorus needs a run-up.' });
      expect(riser.isError).toBe(false);
      expect(riser.text).toContain(`Sample: "Noise up" (a riser of the user's) rises over 2 bars into "Chorus".`);
      let now = await project();
      const flair = () => now.tracks.find((one) => one.name === flairTracks.dry)!.clips;
      expect(flair()).toHaveLength(1);
      expect(flair()[0]).toMatchObject({ startBeats: 0, offsetSeconds: 0, lengthSeconds: 3.7 });
      expect(flair()[0]!.stretch!.timeRatio).toBeGreaterThan(1.07);
      expect(flair()[0]!.stretch!.timeRatio).toBeLessThan(1.1);
      // Copied into the project, and its top brought to 10 dB under full scale
      const copied = now.assets.find((asset) => asset.name === 'Noise up')!;
      expect(flair()[0]!.assetId).toBe(copied.id);
      expect(copied.file.startsWith('audio/')).toBe(true);
      expect(flair()[0]!.gainDb).toBeCloseTo(-10 - samples.find((sample) => sample.name === 'Noise up')!.peakDb, 1);

      // The impact: on the first beat of the outro, as it is
      const hit = await call(session, 'add_moment', { section_id: sections[2], move: 'sample', sample_id: id('Boom'), why: 'The outro opens with a hit.' });
      expect(hit.text).toContain(`Sample: "Boom" (an impact of the user's) lands on the first beat of "Outro".`);
      now = await project();
      const boom = flair().find((clip) => clip.assetId !== copied.id)!;
      expect(boom.startBeats).toBeGreaterThan(15.7);
      expect(boom.startBeats).toBeLessThanOrEqual(16);
      expect(boom.stretch).toBeNull();

      // Taken out and put in again: the sound is in the project already, and is not copied a second time
      const moments = [...riser.text.matchAll(/mom_[0-9a-z]{12}/g)].map((found) => found[0]);
      expect((await call(session, 'remove_moment', { moment_id: moments[0] })).isError).toBe(false);
      expect((await call(session, 'add_moment', { section_id: sections[1], move: 'sample', sample_id: id('Noise up'), why: 'The chorus needs a run-up.' })).isError).toBe(false);
      expect((await project()).assets.filter((asset) => asset.name === 'Noise up')).toHaveLength(1);

      // What is not sorted as one of the four is not put in, nor a sound that is not in the folder
      const other = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'plenty', samples: { folder, samples } });
      expect((await call(other, 'add_moment', { section_id: sections[1], move: 'sample', sample_id: id('Pad'), why: 'A chord under the change.' })).text).toContain('is not sorted as a riser, a downer, an impact or a sweep');
      expect((await call(other, 'add_moment', { section_id: sections[1], move: 'sample', sample_id: 'smp_000000000000', why: 'A chord under the change.' })).text).toContain("There is no sound smp_000000000000 in the user's sample folder.");
      // The user says the chord is a riser. In A minor it fits a song in C major; in D major it does not, and is not copied in
      const sorted = samples.map((sample): Sample => (sample.name === 'Pad' ? { ...sample, kind: 'riser', sortedBy: 'user' } : sample));
      await client.command('project.setKey', { meta: user, key: { tonic: 'D', mode: 'major' } });
      const strict = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'plenty', samples: { folder, samples: sorted } });
      const off = await call(strict, 'add_moment', { section_id: sections[1], move: 'sample', sample_id: id('Pad'), why: 'A chord under the change.' });
      expect(off.text).toContain('"Pad" is in A minor, and the song in D major: a sound with a pitch is used only where its key fits.');
      expect((await project()).assets.some((asset) => asset.name === 'Pad')).toBe(false);

      // Two sounds of the folder with one name and one size (a hit in each of two packs) are two sounds in the
      // project: the second comes in under its name with where it lies, and is not taken for the first
      mkdirSync(join(folder, 'Pack two'));
      writeSound(join(folder, 'Pack two', 'Boom.wav'), 3, (t) => 0.6 * Math.exp(-t / 0.2) * Math.sin(2 * Math.PI * 70 * t));
      const first = samples.find((sample) => sample.name === 'Boom')!;
      const second: Sample = { ...first, id: sampleId('Pack two/Boom.wav'), file: 'Pack two/Boom.wav' };
      const twins = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'plenty', samples: { folder, samples: [...samples, second] } });
      const placed = await call(twins, 'add_moment', { section_id: sections[1], move: 'sample', sample_id: second.id, why: 'The chorus opens with the other hit.' });
      expect(placed.text, placed.text).not.toContain('Nothing was changed');
      expect(placed.isError).toBe(false);
      expect((await project()).assets.filter((asset) => asset.name.startsWith('Boom')).map((asset) => asset.name).sort()).toEqual(['Boom', 'Boom (Pack two)']);
    }
  }, 120000);

  test('a sound with a pitch fits the same key, or the major and minor that share their notes', () => {
    expect(keyFits('A minor', { tonic: 'A', mode: 'minor' })).toBe(true);
    expect(keyFits('A minor', { tonic: 'C', mode: 'major' })).toBe(true);
    expect(keyFits('C major', { tonic: 'A', mode: 'minor' })).toBe(true);
    expect(keyFits('A minor', { tonic: 'A', mode: 'major' })).toBe(false);
    expect(keyFits('F# minor', { tonic: 'C', mode: 'major' })).toBe(false);
    // Noise goes anywhere, and so does anything where the song's key is not known
    expect(keyFits(null, { tonic: 'C', mode: 'major' })).toBe(true);
    expect(keyFits('A minor', null)).toBe(true);
  });

  test('what the model is shown: the sounds of each kind, those that fit the key first, and none of the rest', () => {
    const one = (name: string, kind: Sample['kind'], key: string | null = null): Sample => ({ id: sampleId(name), file: `${name}.wav`, name, seconds: 4, kind, sortedBy: 'app', peakAtSeconds: 3.9, peakDb: -1, key, bytes: 1, modifiedMs: 1 });
    const text = samplesText([one('Up in F sharp', 'riser', 'F# minor'), one('Up', 'riser'), one('Hit', 'impact', 'C major'), one('Loop', 'other')], { key: { tonic: 'C', mode: 'major' } });
    expect(text.split('\n')).toEqual([
      'The user\'s own sounds, from their sample folder. One is put at a change of section with add_moment, move "sample":',
      'risers (2):',
      `- ${sampleId('Up')} · "Up" · 4.0 s, its top at 3.9 s`,
      `- ${sampleId('Up in F sharp')} · "Up in F sharp" · 4.0 s, its top at 3.9 s · in F# minor: does not fit the song (C major)`,
      'impacts (1):',
      `- ${sampleId('Hit')} · "Hit" · 4.0 s, its top at 3.9 s · in C major, which fits the song`,
    ]);
    expect(samplesText([one('Loop', 'other')], { key: null })).toBe("The user's sample folder holds no riser, downer, impact or sweep.");
    // Sorting is by the shape alone: a made-up reading of a sound that is longer than a minute is none of the kinds
    expect(sortSound({ seconds: 90, measuredSeconds: 90, perSecond: 20, levelsDb: new Array(1800).fill(-20), brightHz: new Array(1800).fill(500), peakAtSeconds: 1, peakDb: -3, key: null, keyConfidence: 0 })).toBe('other');
  });
});
