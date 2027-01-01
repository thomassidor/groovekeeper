// Sounds the app makes itself: the move "made" has the real engine make a riser, a downer, a sub drop or an impact
// from a recipe, as long as its bars are at the song's tempo and on the song's note, and puts it at a change of section.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { newRunId, Session } from '../src/index.ts';
import { flairTracks, madeOf } from '../src/moments.ts';
import { call, user, writeSound } from './song.ts';

describe.skipIf(!engineProgram)('sounds the app makes', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let place: string;

  beforeAll(async () => {
    place = mkdtempSync(join(tmpdir(), 'gk-made-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
  }, 60000);

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(place, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('a riser over the bars before a section, an impact on its first beat, on the song\'s note, and made once', async () => {
    // A song at 120 in A minor: a verse of four bars, a chorus of four and an outro of one, with one track that plays a tone
    await client.command('project.create', { meta: user, folder: join(place, 'Song'), name: 'Song', bpm: 120 });
    await client.command('project.setKey', { meta: user, key: { tonic: 'A', mode: 'minor' } });
    writeSound(join(place, 'tone.wav'), 18, (t) => 0.1 * Math.sin(2 * Math.PI * 220 * t));
    const tone = (await client.command('asset.import', { meta: user, path: join(place, 'tone.wav') })).asset.id;
    const track = (await client.command('track.create', { meta: user, kind: 'audio', name: 'Keys' })).track.id;
    await client.command('clip.add', { meta: user, trackId: track, assetId: tone, at: { beats: 0 } });
    const sections: string[] = [];
    for (const [name, startBar, lengthBars] of [['Verse', 1, 4], ['Chorus', 5, 4], ['Outro', 9, 1]] as const) sections.push((await client.command('section.create', { meta: user, name, startBar, lengthBars })).section.id);
    const project = async () => (await client.command('project.getState', { meta: user, detail: 'full' })).project!;
    const session = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'plenty' });
    const tool = session.tools().find((one) => one.name === 'add_moment')!;
    expect(tool.description).toContain('- made: a sound the app makes itself');
    expect(JSON.stringify(tool)).toContain('"sub_drop"');

    // Two bars are four seconds here: the riser is made that long, and begins two bars before the chorus
    const riser = await call(session, 'add_moment', { section_id: sections[1], move: 'made', sound: 'riser', why: 'Nothing of the song leads into the chorus.' });
    expect(riser.isError).toBe(false);
    expect(riser.text).toContain('Made sound: a riser rises over 2 bars into "Chorus".');
    let now = await project();
    const flair = () => now.tracks.find((one) => one.name === flairTracks.dry)!.clips;
    expect(flair()).toHaveLength(1);
    expect(flair()[0]).toMatchObject({ startBeats: 8, offsetSeconds: 0, lengthSeconds: 4, gainDb: -7 });
    const made = now.assets.find((asset) => asset.id === flair()[0]!.assetId)!;
    expect(made).toMatchObject({ name: 'Riser into Chorus', file: 'audio/Riser into Chorus.wav', lengthSeconds: 4, channels: 2, made: { kind: 'riser', seconds: 4, bright: 0.6, toneHz: 0 } });
    // It is there to be heard, and louder at its end than at its start
    // (The engine's outline of it: a byte for each level, on a scale of decibels, 72 dB over its 255 steps)
    let outline = await client.command('asset.getPeaks', { meta: user, assetId: made.id });
    for (let tries = 0; !outline.ready && tries < 100; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      outline = await client.command('asset.getPeaks', { meta: user, assetId: made.id });
    }
    expect(outline.ready).toBe(true);
    const levels = [...Buffer.from(outline.peaks, 'base64')];
    const quarter = Math.floor(levels.length / 4);
    expect(quarter).toBeGreaterThan(4);
    expect(Math.max(...levels.slice(-quarter)) - Math.max(...levels.slice(0, quarter))).toBeGreaterThan((20 * 255) / 72);

    // The impact on the outro: on its first beat, on the song's note, and no longer than the section
    const hit = await call(session, 'add_moment', { section_id: sections[2], move: 'made', sound: 'impact', bright: 'bright', why: 'The outro opens with a hit.' });
    expect(hit.text).toContain('Made sound: an impact lands on the first beat of "Outro".');
    now = await project();
    const impact = flair().find((clip) => clip.assetId !== made.id)!;
    expect(impact).toMatchObject({ startBeats: 32, lengthSeconds: 2 });
    expect(now.assets.find((asset) => asset.id === impact.assetId)!.made).toMatchObject({ kind: 'impact', seconds: 2, bright: 0.9, toneHz: 440 });

    // Taken out and asked for again: the same recipe, so the sound is not made a second time
    const first = /mom_[0-9a-z]{12}/.exec(riser.text)![0];
    expect((await call(session, 'remove_moment', { moment_id: first })).isError).toBe(false);
    expect((await project()).tracks.find((one) => one.name === flairTracks.dry)!.clips).toHaveLength(1);
    expect((await call(session, 'add_moment', { section_id: sections[1], move: 'made', sound: 'riser', why: 'Nothing of the song leads into the chorus.' })).isError).toBe(false);
    now = await project();
    expect(now.assets.filter((asset) => asset.made)).toHaveLength(2);
    expect(flair().some((clip) => clip.assetId === made.id && clip.startBeats === 8)).toBe(true);

    // With a tone it is on the song's note, and says so; a downer and a sub drop begin on the first beat
    const other = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'plenty' });
    const all = await project();
    expect(madeOf(all, { section_id: sections[1]!, move: 'made', sound: 'riser', tone: true, bars: 4 })).toMatchObject({ recipe: { kind: 'riser', seconds: 8, toneHz: 440 }, bars: 4, name: 'Riser into Chorus' });
    expect(madeOf(all, { section_id: sections[1]!, move: 'made', sound: 'sub_drop' })).toMatchObject({ recipe: { kind: 'subDrop', seconds: 2, toneHz: 440 }, bars: 1 });
    expect(madeOf(all, { section_id: sections[2]!, move: 'made', sound: 'downer', bars: 4, bright: 'dull' })).toMatchObject({ recipe: { kind: 'downer', seconds: 2, bright: 0.3, toneHz: 0 }, bars: 1 });
    // Another change, another hiss; the same change, the same one
    expect(madeOf(all, { section_id: sections[2]!, move: 'made', sound: 'riser' }).recipe.seed).not.toBe(madeOf(all, { section_id: sections[1]!, move: 'made', sound: 'riser' }).recipe.seed);
    expect(madeOf(all, { section_id: sections[1]!, move: 'made', sound: 'riser' }).recipe).toEqual(now.assets.find((asset) => asset.id === made.id)!.made);

    // What can't be: more bars than there are before the section, no sound named, and a tone in a song with no key
    const long = await call(other, 'add_moment', { section_id: sections[1], move: 'made', sound: 'riser', bars: 8, why: 'A long run-up to the chorus.' });
    expect(long.text).toContain('There are not 8 bars before "Chorus" for a riser: 4 at most. Nothing was changed.');
    expect((await call(other, 'add_moment', { section_id: sections[1], move: 'made', why: 'Something into the chorus.' })).text).toContain('A made sound needs "sound": "riser", "downer", "sub_drop", "impact".');
    await client.command('project.setKey', { meta: user, key: null });
    expect((await call(other, 'add_moment', { section_id: sections[1], move: 'made', sound: 'riser', tone: true, why: 'A tone up into the chorus.' })).text).toContain('The song has no key set: a tone has no note to be on.');
    expect((await project()).assets.filter((asset) => asset.made)).toHaveLength(2);
    // Without a key a sub drop and an impact are made on a note of their own
    expect(madeOf(await project(), { section_id: sections[1]!, move: 'made', sound: 'impact' }).recipe.toneHz).toBe(0);
  }, 120000);
});
