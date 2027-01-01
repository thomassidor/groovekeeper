// A folder of made-up recordings, through the proposal and the plan, into the real engine: the project it makes, what
// it sounds like, and that the whole import is ordinary commands in the log.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, EngineError, startEngine, type Job, type Project, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { writeTone } from '../../protocol/test/tone.ts';
import { ROLE_NAMES, listFiles, planFileImport, propose, runFileImport, runImport } from '../src/index.ts';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!engineProgram)('plain files into a project, with the real engine', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;
  let source: string;

  const projectNow = async (): Promise<Project> => (await client.command('project.getState', { meta: { source: 'user' }, detail: 'full' })).project!;

  const put = (path: string, seconds: number): void => {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    writeTone(join(source, path), seconds);
  };

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-file-import-'));
    source = join(scratch, 'Recordings');
    put('drums/take 1/kick.wav', 2);
    put('drums/take 1/snare.wav', 2);
    put('drums/take 2/kick.wav', 3);
    put('drums/take 2/snare.wav', 3);
    put('bass_01.wav', 4);
    put('bass_02.wav', 1);
    put('Audio 1.wav', 1);
    mkdirSync(join(source, 'drums'), { recursive: true });
    writeFileSync(join(source, 'notes.txt'), 'made up');
    writeFileSync(join(source, '.DS_Store'), 'made up');
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true });
  });

  test('the folder becomes parts, variants, sets, tracks and clips; and it renders as long as its longest first variant', async () => {
    const files = listFiles(source);
    expect(files).toEqual(['.DS_Store', 'Audio 1.wav', 'bass_01.wav', 'bass_02.wav', 'drums/take 1/kick.wav', 'drums/take 1/snare.wav', 'drums/take 2/kick.wav', 'drums/take 2/snare.wav', 'notes.txt']);

    const proposal = propose(files);
    expect(proposal.skipped.map((file) => file.path)).toEqual(['notes.txt']);
    expect(proposal.questions).toEqual(['What is "Audio"? Its file name does not say.']);

    const folder = join(scratch, 'Song');
    const plan = planFileImport(proposal, { root: source, projectFolder: folder, name: 'Song', bpm: 100 });
    const { revision } = await runImport(client, plan);

    const project = await projectNow();
    expect(project.revision).toBe(revision);
    expect(project.source).toBe('files');
    expect(project.assets).toHaveLength(7);
    for (const asset of project.assets) expect(existsSync(join(folder, asset.file))).toBe(true);
    // Two files called kick.wav are two files in the project
    expect(new Set(project.assets.map((asset) => asset.file)).size).toBe(7);

    const parts = project.parts;
    expect(parts.map((part) => [part.name, part.role, part.variants.map((variant) => variant.name)])).toEqual([
      ['Audio', 'unknown', ['1']],
      ['bass', 'bass', ['01', '02']],
      ['kick', 'kick', ['take 1', 'take 2']],
      ['snare', 'snare', ['take 1', 'take 2']],
    ]);
    // A variant is the whole of its file
    const lengthOf = (assetId: string): number => project.assets.find((asset) => asset.id === assetId)!.lengthSeconds;
    for (const part of parts) for (const variant of part.variants) expect([variant.offsetSeconds, variant.lengthSeconds]).toEqual([0, lengthOf(variant.assetId)]);

    // The two takes are two sets, each with the kick and the snare of that take
    const kick = parts[2]!.variants;
    const snare = parts[3]!.variants;
    expect(kick[0]!.variantSetId).toMatch(/^set_/);
    expect(kick[0]!.variantSetId).toBe(snare[0]!.variantSetId);
    expect(kick[1]!.variantSetId).toBe(snare[1]!.variantSetId);
    expect(kick[0]!.variantSetId).not.toBe(kick[1]!.variantSetId);
    expect(parts[1]!.variants.map((variant) => variant.variantSetId)).toEqual([null, null]);

    // A track for each part, with the part's first variant from the start; the master is last
    const tracks = project.tracks;
    expect(tracks.map((track) => [track.kind, track.name])).toEqual([['audio', 'Audio'], ['audio', 'bass'], ['audio', 'kick'], ['audio', 'snare'], ['master', 'Master']]);
    for (const [index, part] of parts.entries()) {
      const track = tracks[index]!;
      expect(track.partId).toBe(part.id);
      expect(track.clips).toHaveLength(1);
      expect(track.clips[0]).toMatchObject({ assetId: part.variants[0]!.assetId, startBeats: 0, offsetSeconds: 0, lengthSeconds: lengthOf(part.variants[0]!.assetId) });
    }

    // It sounds: the render is as long as the bass, the longest of the first variants
    const { job } = await client.command('render.export', { meta: { source: 'user' } });
    let now: Job = job;
    for (let waited = 0; now.stage === 'running' && waited < 20000; waited += 20) {
      await sleep(20);
      now = (await client.command('job.status', { meta: { source: 'user' }, jobId: job.id })).job;
    }
    expect(now.stage).toBe('done');
    expect(now.warnings).toEqual([]);
    expect(now.result!.seconds).toBeCloseTo(4, 3);
  });

  test('the import is commands in the log, marked as the import, and one undo takes a batch back', async () => {
    const folder = join(scratch, 'Song');
    const lines = readFileSync(join(folder, 'commands.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { command: string; params: { meta: { source: string } } });
    expect(lines.map((line) => line.command)).toEqual(['project.create', 'batch.apply']);
    expect(lines.every((line) => line.params.meta.source === 'import')).toBe(true);

    await client.command('history.undo', { meta: { source: 'user' } });
    const emptied = await projectNow();
    expect(emptied.assets).toEqual([]);
    expect(emptied.parts).toEqual([]);
    expect(emptied.tracks.map((track) => track.kind)).toEqual(['master']);
    await client.command('history.redo', { meta: { source: 'user' } });
    expect((await projectNow()).parts).toHaveLength(4);
  });

  test('a file the engine can not read stops the batch it is in: nothing of the batch stays', async () => {
    writeFileSync(join(source, 'guitar.wav'), 'not audio at all');
    const folder = join(scratch, 'Second');
    const plan = planFileImport(propose(listFiles(source)), { root: source, projectFolder: folder, name: 'Second' });
    const error = await runImport(client, plan).then(
      () => null,
      (problem: unknown) => problem,
    );
    expect(error).toBeInstanceOf(EngineError);
    expect((error as EngineError).reason).toBe('UNSUPPORTED');
    expect((error as EngineError).message).toContain('guitar.wav');
    const project = await projectNow();
    expect(project.name).toBe('Second');
    expect(project.assets).toEqual([]);
    expect(project.parts).toEqual([]);
  });

  // The way the app brings files in: it goes on past a file the engine can't take, and says what it left out
  test('the import that goes on: a file that is no audio is left out and listed, a part with nothing left too, the rest is made', async () => {
    // guitar.wav is no audio (from the test above). A part of two recordings loses one; a part of one is gone.
    writeFileSync(join(source, 'bass_03.wav'), 'no audio either');
    const proposal = propose(listFiles(source));
    // What the user set in the table
    proposal.parts.find((part) => part.name === 'Audio')!.role = 'keys';
    expect(ROLE_NAMES).toContain('keys');
    const folder = join(scratch, 'Third');
    const told: Array<[number, number]> = [];
    const { revision, report } = await runFileImport(client, proposal, { root: source, projectFolder: folder, name: 'Third', bpm: 90 }, (done, of) => told.push([done, of]));

    const project = await projectNow();
    expect(project.revision).toBe(revision);
    expect(project.name).toBe('Third');
    expect(project.tempoMap[0]!.bpm).toBe(90);
    expect(project.assets).toHaveLength(7);
    expect(project.parts.map((part) => [part.name, part.role, part.variants.length])).toEqual([
      ['Audio', 'keys', 1],
      ['bass', 'bass', 2],
      ['kick', 'kick', 2],
      ['snare', 'snare', 2],
    ]);
    expect(project.tracks.map((track) => track.name)).toEqual(['Audio', 'bass', 'kick', 'snare', 'Master']);
    // The sets of takes are still sets
    expect(project.parts[2]!.variants[0]!.variantSetId).toBe(project.parts[3]!.variants[0]!.variantSetId);
    expect(told.at(-1)).toEqual([9, 9]);

    // The report is what the project keeps, and says what happened to each thing
    expect(project.importReport).toEqual(report);
    expect(report.carriedOver.map((item) => [item.kind, item.name, item.note])).toEqual([
      ['part', 'Audio', 'keys, one recording'],
      ['part', 'bass', 'bass, 2 recordings, the first one is heard'],
      ['part', 'kick', 'kick, 2 recordings, the first one is heard'],
      ['part', 'snare', 'snare, 2 recordings, the first one is heard'],
      ['sets', '', '2 sets of recordings that belong together: take 1, take 2'],
    ]);
    expect(report.changed).toEqual([]);
    expect(report.leftOut.map((item) => [item.kind, item.name])).toEqual([
      ['file', 'bass_03.wav'],
      ['file', 'guitar.wav'],
      ['part', 'guitar'],
      ['file', 'notes.txt'],
    ]);
    expect(report.leftOut[0]!.note).toMatch(/audio/i);
    expect(report.leftOut[2]!.note).toBe('None of its files could be read.');

    // The log: the project, the files, the parts, the report. All of it is the import's.
    const lines = readFileSync(join(folder, 'commands.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { command: string; params: { meta: { source: string } } });
    expect(lines[0]!.command).toBe('project.create');
    expect(lines.at(-1)!.command).toBe('project.setImportReport');
    expect(lines.every((line) => line.params.meta.source === 'import')).toBe(true);
  });

  test('asked to stop on the way, the import sends nothing more and ends; asked before it began, it sends nothing at all', async () => {
    const stopper = new AbortController();
    const sent: string[] = [];
    // The engine as ever, but for this: the moment the first files are sent to it, the import is asked to stop
    const watched = {
      command: ((name: never, params: never) => {
        sent.push(name);
        if (name === 'batch.apply') stopper.abort();
        return client.command(name, params);
      }) as EngineClient['command'],
    };
    const proposal = propose(['Audio 1.wav', 'drums/take 1/kick.wav', 'drums/take 1/snare.wav']);
    const told: Array<[number, number]> = [];
    const stopped = runFileImport(watched, proposal, { root: source, projectFolder: join(scratch, 'Stopped'), name: 'Stopped' }, (done, of) => told.push([done, of]), undefined, stopper.signal);
    await expect(stopped).rejects.toMatchObject({ name: 'AbortError' });
    // What the engine was doing it finished: the files are in. Nothing was made of them, and no report was kept.
    expect(sent).toEqual(['project.create', 'batch.apply']);
    const project = await projectNow();
    expect(project.name).toBe('Stopped');
    expect(project.assets).toHaveLength(3);
    expect(project.parts).toEqual([]);
    expect(project.importReport).toBeNull();

    sent.length = 0;
    await expect(runFileImport(watched, proposal, { root: source, projectFolder: join(scratch, 'Never'), name: 'Never' }, () => {}, undefined, stopper.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(sent).toEqual([]);
    expect(existsSync(join(scratch, 'Never'))).toBe(false);
    expect((await projectNow()).name).toBe('Stopped');
  });
});
