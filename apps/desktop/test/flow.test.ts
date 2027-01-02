// The way into a project and out of it, as the main process keeps it (src/flow.ts), with the real engine: a
// made-up folder of recordings and a made-up Ableton project, each to a project that plays, the list of projects
// that were open, the import report, and the export. And the settings: a scan of a made-up folder of plugins.
// The system's dialog is a list of answers here.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { bursts, writeWav } from '../../../packages/ableton-import/test/audio.ts';
import { audioClip, liveSet, mainTrack, midiClip, track } from '../../../packages/ableton-import/test/made-up.ts';
import { EngineClient, startEngine, type Project, type RunningEngine } from '../../../packages/protocol/src/index.ts';
import { engineProgram, testPluginFolder } from '../../../packages/protocol/test/find-engine.ts';
import { writeTone } from '../../../packages/protocol/test/tone.ts';
import { Flow, LEFT_OUT, safeName } from '../src/flow.ts';
import { folderFromArgs, projectFileEnding } from '../src/project-file.ts';
import type { LearnAction } from '../src/learn-view.ts';
import type { FlowView, Screen } from '../src/flow-view.ts';

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const user = { source: 'user' } as const;
type At<K extends Screen['at']> = Extract<Screen, { at: K }>;

test('a name becomes one that can be a folder on every system', () => {
  expect(safeName('  Tin Roof  ')).toBe('Tin Roof');
  expect(safeName('a/b\\c:d*e?"f<g>h|i')).toBe('a b c d e f g h i');
  expect(safeName('ends with dots...')).toBe('ends with dots');
  expect(safeName('con')).toBe('Song');
  expect(safeName('...')).toBe('Song');
  expect(safeName('x'.repeat(200))).toHaveLength(80);
});

describe.skipIf(!engineProgram)('the way into a project and out of it, with the real engine', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;
  let flow: Flow;
  let picks: Array<string | null> = [];
  let asked: string[] = [];
  let views: FlowView[] = [];

  const screen = <K extends Screen['at']>(at: K): At<K> => {
    expect(flow.view.screen.at).toBe(at);
    return flow.view.screen as At<K>;
  };
  const projectNow = async (): Promise<Project> => (await client.command('project.getState', { meta: user, detail: 'full' })).project!;
  const listened: LearnAction[] = [];
  // The files the flow asked to have shown in their folder
  const shown: string[] = [];
  // What the flow sent to the engine, by name, and what each command was last answered
  const sent: string[] = [];
  const answered: Record<string, unknown> = {};
  // A test puts something here to be done just before a command goes to the engine: to press something at that
  // moment, to hold the command back, or to throw as a lost engine would
  let meddle: ((name: string) => void | Promise<void>) | null = null;
  // How often the flow had the engine let go of its project
  let letGo = 0;
  const newFlow = (): Flow =>
    new Flow({
      command: async (name, params) => {
        await meddle?.(name);
        sent.push(name);
        const answer = await client.command(name, params);
        answered[name] = answer;
        return answer;
      },
      pickFolder: async (title) => {
        asked.push(title);
        return picks.shift() ?? null;
      },
      userData: join(scratch, 'user'),
      projects: join(scratch, 'projects'),
      pluginFolders: [join(scratch, 'plugins')],
      listen: async (action) => {
        listened.push(action);
      },
      showFile: (path) => void shown.push(path),
      letGo: async () => void letGo++,
      changed: (view) => views.push(view),
    });

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-flow-'));

    // A folder of recordings: two takes of a kit, a bass, a file whose name says nothing, and things that are no audio
    const put = (path: string, seconds: number): void => {
      mkdirSync(dirname(join(scratch, 'Tin Roof', path)), { recursive: true });
      writeTone(join(scratch, 'Tin Roof', path), seconds);
    };
    put('drums/take 1/kick.wav', 2);
    put('drums/take 1/snare.wav', 2);
    put('drums/take 2/kick.wav', 3);
    put('drums/take 2/snare.wav', 3);
    put('bass.wav', 4);
    put('Audio 1.wav', 1);
    put('scratch idea.wav', 1);
    writeFileSync(join(scratch, 'Tin Roof', 'notes.txt'), 'made up');
    writeFileSync(join(scratch, 'Tin Roof', 'guitar.wav'), 'not audio at all');

    // An Ableton project: an audio track, a MIDI track that needs a file, a sample that is not there
    const live = join(scratch, 'Paper Kite Project');
    writeWav(join(live, 'Samples', 'clicks.wav'), bursts(4, [0.5]));
    const sample = (name: string): { type: number; relative: string } => ({ type: 3, relative: `Samples/${name}.wav` });
    const xml = (tempo: number): string =>
      liveSet({
        tracks: [
          track({ id: 41, name: 'Clicks', arrangement: [audioClip({ name: 'one', start: 4, end: 8, loop: { start: 0.25, end: 2.25 }, frames: 192000, sample: sample('clicks') })] }),
          track({ id: 44, name: 'Gone', arrangement: [audioClip({ name: 'four', start: 0, end: 4, loop: { start: 0, end: 2 }, sample: sample('not there') })] }),
          track({ element: 'MidiTrack', id: 46, name: 'Keys', arrangement: [midiClip(0)] }),
          track({ element: 'MidiTrack', id: 48, name: 'Shaker', arrangement: [midiClip(0)] }),
          track({ element: 'ReturnTrack', id: 47, name: 'Echo' }),
        ],
        main: mainTrack({ tempo }),
        locators: [{ name: 'Intro', time: 0 }, { name: 'Drop', time: 16 }],
      });
    writeFileSync(join(live, 'Paper Kite.als'), gzipSync(xml(100)));
    writeFileSync(join(live, 'Paper Kite old.als'), gzipSync(xml(90)));
    // The one saved last is the one that is read first
    const { utimesSync } = await import('node:fs');
    utimesSync(join(live, 'Paper Kite old.als'), new Date('2026-01-01'), new Date('2026-01-01'));
    writeWav(join(scratch, 'Exported', 'Paper Kite Keys.wav'), bursts(6, [1]));
    writeWav(join(scratch, 'Exported', 'Something else.wav'), bursts(1, [0.2]));
    mkdirSync(join(scratch, 'Empty'));
    mkdirSync(join(scratch, 'Out'));

    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    flow = newFlow();
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  test('it starts on the welcome page, with nothing open and no list', () => {
    expect(flow.view).toEqual({ screen: { at: 'welcome' }, recent: [], problem: null, roles: expect.arrayContaining(['bass', 'kick', 'other']) as string[], open: null });
  });

  test('a dialog that is closed changes nothing, and a folder without audio is said', async () => {
    picks = [null];
    await flow.act({ do: 'pick-files' });
    expect(asked).toEqual(['Pick the folder with your audio files']);
    expect(flow.view.screen).toEqual({ at: 'welcome' });
    expect(flow.view.problem).toBeNull();

    picks = [join(scratch, 'Empty')];
    await flow.act({ do: 'pick-files' });
    expect(flow.view.screen).toEqual({ at: 'welcome' });
    expect(flow.view.problem).toBe('No audio files were found in "Empty". WAV, AIFF, FLAC, Ogg Vorbis and MP3 can be used.');
    await flow.act({ do: 'dismiss' });
    expect(flow.view.problem).toBeNull();

    picks = [join(scratch, 'Empty')];
    await flow.act({ do: 'open-project' });
    expect(flow.view.problem).toBe('"Empty" is not a Groovekeeper project: there is no project.json in it.');
    picks = [join(scratch, 'Empty')];
    await flow.act({ do: 'pick-set' });
    expect(flow.view.problem).toBe('No Live Set (.als) was found in "Empty". Pick the folder the Set is in.');
    await flow.act({ do: 'dismiss' });
  });

  test('what is not an action is not taken', async () => {
    const before = flow.view;
    for (const not of [null, 'import', 7, {}, { do: 'no such thing' }, { do: 'open-recent', index: 0 }, { do: 'open-recent', index: 'x' }, { do: 'import' }, { do: 'export' }, { do: 'role', row: 0, role: 'bass' }]) await flow.act(not);
    expect(flow.view).toEqual(before);
  });

  test('a folder of recordings: the table to check, a role for what the names did not say, and a project that plays', async () => {
    picks = [join(scratch, 'Tin Roof')];
    await flow.act({ do: 'pick-files' });
    const table = screen('files');
    expect(table.name).toBe('Tin Roof');
    expect(table.folder).toBe(join(scratch, 'Tin Roof'));
    expect(table.bpm).toBe(120);
    expect(table.skipped).toBe(1); // notes.txt
    expect(table.rows).toEqual([
      { part: 'Audio', role: 'unknown', recordings: 1, first: '1', from: 'Audio 1.wav', sets: [] },
      { part: 'bass', role: 'bass', recordings: 1, first: 'bass', from: 'bass.wav', sets: [] },
      { part: 'kick', role: 'kick', recordings: 2, first: 'take 1', from: '2 files', sets: ['take 1', 'take 2'] },
      { part: 'snare', role: 'snare', recordings: 2, first: 'take 1', from: '2 files', sets: ['take 1', 'take 2'] },
      { part: 'guitar', role: 'guitar', recordings: 1, first: 'guitar', from: 'guitar.wav', sets: [] },
      { part: 'scratch idea', role: 'unknown', recordings: 1, first: 'scratch idea', from: 'scratch idea.wav', sets: [] },
    ]);

    // Not before every part has a role or is left out
    await flow.act({ do: 'import' });
    expect(flow.view.problem).toBe('Every part needs a role, or to be left out.');
    expect(flow.view.screen.at).toBe('files');

    await flow.act({ do: 'role', row: 0, role: 'keys' });
    await flow.act({ do: 'role', row: 5, role: LEFT_OUT });
    await flow.act({ do: 'role', row: 1, role: 'no such role' });
    await flow.act({ do: 'role', row: 99, role: 'bass' });
    await flow.act({ do: 'tempo', bpm: 96 });
    await flow.act({ do: 'tempo', bpm: 5000 });
    const set = screen('files');
    expect(set.rows.map((row) => row.role)).toEqual(['keys', 'bass', 'kick', 'snare', 'guitar', LEFT_OUT]);
    expect(set.bpm).toBe(96);

    views = [];
    await flow.act({ do: 'import' });
    // On the way: the files are counted, then the parts are made
    const working = views.map((view) => view.screen).filter((one): one is At<'working'> => one.at === 'working');
    expect(working[0]!.tasks).toEqual([
      { state: 'doing', title: 'Copying the audio', note: '0 of 7 files', done: 0, of: 7 },
      { state: 'todo', title: 'Making parts and tracks', note: '' },
    ]);
    // (First whether it went wrong at all: what it then says is the reason)
    expect(working.map((one) => one.failed).filter((failed) => failed !== null)).toEqual([]);
    expect(working.at(-1)!.tasks.map((task) => [task.state, task.note])).toEqual([['done', '7 of 7 files'], ['doing', '']]);

    const report = screen('report');
    expect(report.fresh).toBe(true);
    expect(report.name).toBe('Tin Roof');
    expect(report.about).toBe('7 audio files from "Tin Roof". The files there were not changed.');
    expect(report.report.carriedOver.map((item) => item.name)).toEqual(['Audio', 'bass', 'kick', 'snare', '']);
    expect(report.report.leftOut.map((item) => [item.kind, item.name])).toEqual([['file', 'guitar.wav'], ['part', 'guitar'], ['file', 'notes.txt'], ['file', 'scratch idea.wav']]);
    expect(report.report.leftOut[3]!.note).toBe('Left out in the table.');

    // The project: where new projects go, with the name, the tempo and the roles that were set
    const project = await projectNow();
    expect(project.name).toBe('Tin Roof');
    expect(project.source).toBe('files');
    expect(project.tempoMap[0]!.bpm).toBe(96);
    expect(project.parts.map((part) => [part.name, part.role, part.variants.length])).toEqual([['Audio', 'keys', 1], ['bass', 'bass', 1], ['kick', 'kick', 2], ['snare', 'snare', 2]]);
    expect(project.importReport).toEqual(report.report);
    expect(existsSync(join(scratch, 'projects', 'Tin Roof', 'project.json'))).toBe(true);
    expect(flow.view.open).toBe('Tin Roof');
    expect(flow.view.recent.map((one) => [one.name, one.from])).toEqual([['Tin Roof', 'files']]);

    await flow.act({ do: 'continue' });
    screen('project');
    // It plays: four seconds, as long as the bass
    expect((await client.command('transport.get', { meta: user })).lengthSeconds).toBeCloseTo(4, 3);
    // Nothing in the folder that was picked was changed
    expect(readFileSync(join(scratch, 'Tin Roof', 'guitar.wav'), 'utf8')).toBe('not audio at all');
    expect(existsSync(join(scratch, 'Tin Roof', 'project.json'))).toBe(false);
  });

  test('the import report can be read again from the project', async () => {
    await flow.act({ do: 'report' });
    const report = screen('report');
    expect(report.fresh).toBe(false);
    expect(report.about).toBe('Made from audio files');
    expect(report.report.carriedOver).toHaveLength(5);
    await flow.act({ do: 'back' });
    screen('project');
  });

  test('export: the whole mix as a WAV, into the project or into a folder that was picked, and never over a file that is there', async () => {
    await flow.act({ do: 'export' });
    const ready = screen('export');
    expect(ready).toMatchObject({ name: 'Tin Roof', folder: null, bitDepth: 24, sampleRate: 48000, state: 'ready', progress: 0, file: null });
    expect(ready.seconds).toBeCloseTo(4, 3);
    // Nothing is written yet: there is no file to show
    await flow.act({ do: 'export-show' });
    expect(shown).toEqual([]);

    const run = async (): Promise<At<'export'>> => {
      await flow.act({ do: 'export-run' });
      for (let waited = 0; screen('export').state === 'running' && waited < 30000; waited += 20) await sleep(20);
      return screen('export');
    };
    // 1. Into the project's own folder of exports
    const first = await run();
    expect(first.state).toBe('done');
    expect(first.file!.startsWith(join(scratch, 'projects', 'Tin Roof', 'exports'))).toBe(true);
    expect(statSync(first.file!).size).toBeGreaterThan(4 * 48000 * 2 * 3);
    // "Show folder" shows the file that was written, and no other
    await flow.act({ do: 'export-show' });
    expect(shown).toEqual([first.file]);

    // 2. Into a folder that was picked, at 16 bit
    picks = [join(scratch, 'Out')];
    await flow.act({ do: 'export-folder' });
    await flow.act({ do: 'bit-depth', bits: 16 });
    await flow.act({ do: 'bit-depth', bits: 8 as never });
    expect(screen('export')).toMatchObject({ folder: join(scratch, 'Out'), bitDepth: 16 });
    const second = await run();
    expect(second.state).toBe('done');
    expect(second.file).toBe(join(scratch, 'Out', 'Tin Roof - master.wav'));
    const size = statSync(second.file!).size;
    expect(size).toBeGreaterThan(4 * 48000 * 2 * 2);
    expect(size).toBeLessThan(4 * 48000 * 2 * 2 + 4096);

    // 3. Once more: the file that is there stays, and the new one gets a number
    const third = await run();
    expect(third.file).toBe(join(scratch, 'Out', 'Tin Roof - master 2.wav'));
    expect(statSync(second.file!).size).toBe(size);

    await flow.act({ do: 'export-cancel' });
    screen('project');

    // Close pressed while an export is starting: the engine is being asked, and has not said yet that it renders.
    // The page is left, nothing goes wrong on it, and the export that nobody would follow is stopped.
    await flow.act({ do: 'export' });
    sent.length = 0;
    meddle = async (name) => {
      if (name !== 'render.export') return;
      meddle = null;
      await flow.act({ do: 'export-cancel' });
    };
    await flow.act({ do: 'export-run' });
    expect(flow.view.screen).toEqual({ at: 'project' });
    expect(flow.view.problem).toBeNull();
    expect(sent).toEqual(['render.export', 'job.cancel']);
    const { job } = answered['render.export'] as { job: { id: `job_${string}` } };
    let stage = 'running';
    for (let waited = 0; stage === 'running' && waited < 30000; waited += 20) {
      await sleep(20);
      stage = (await client.command('job.status', { meta: user, jobId: job.id })).job.stage;
    }
    // (an engine that was done before it was told to stop has written its file: that is no fault)
    expect(['cancelled', 'done']).toContain(stage);
    // The next export is taken: none is running unseen
    await flow.act({ do: 'export' });
    expect((await run()).state).toBe('done');
    await flow.act({ do: 'export-cancel' });
    screen('project');
  });

  test('an Ableton project: the Set saved last is read, what needs audio is said, stems are matched by name, and it becomes a project that plays', async () => {
    await flow.act({ do: 'welcome' });
    screen('welcome');
    picks = [join(scratch, 'Paper Kite Project')];
    await flow.act({ do: 'pick-set' });
    const first = screen('set');
    expect(first.name).toBe('Paper Kite');
    expect(first.file).toBe(join(scratch, 'Paper Kite Project', 'Paper Kite.als'));
    expect(first.sets).toEqual(['Paper Kite.als', 'Paper Kite old.als']);
    expect(first.chosen).toBe(0);
    expect(first.tasks).toEqual([
      { state: 'done', title: 'Read the Set', note: 'Live 11.3 \u00b7 4 tracks, 1 return, 2 locators' },
      { state: 'problem', title: '2 tracks are MIDI', note: 'They need to become audio. Choose on the right.' },
      { state: 'problem', title: '1 sample was not found', note: 'not there.wav' },
      { state: 'todo', title: 'Copy the audio', note: '' },
      { state: 'todo', title: 'Build the project', note: '' },
    ]);
    expect(first.needs).toEqual([{ track: 'Keys', why: 'MIDI', found: null }, { track: 'Shaker', why: 'MIDI', found: null }]);
    expect(first.notFound).toEqual([{ name: 'not there.wav', why: 'It is not in the project folder.' }]);
    expect(first.withStems).toBe(true);
    expect(first.stemsFolder).toBeNull();

    // With stems chosen and no folder yet, it does not go on
    await flow.act({ do: 'import' });
    expect(flow.view.problem).toBe('Pick the folder of exported tracks, or choose to continue without them.');
    await flow.act({ do: 'dismiss' });

    // The other Set of the folder, and back
    await flow.act({ do: 'choose-set', index: 1 });
    expect(screen('set').name).toBe('Paper Kite old');
    await flow.act({ do: 'choose-set', index: 0 });
    await flow.act({ do: 'choose-set', index: 7 });
    expect(screen('set').name).toBe('Paper Kite');

    picks = [join(scratch, 'Exported')];
    await flow.act({ do: 'pick-stems' });
    const stems = screen('set');
    expect(stems.stemsFolder).toBe(join(scratch, 'Exported'));
    expect(stems.needs).toEqual([{ track: 'Keys', why: 'MIDI', found: 'Paper Kite Keys.wav' }, { track: 'Shaker', why: 'MIDI', found: null }]);
    expect(stems.stemsNote).toBe('2 files, 1 matched to a track by name. Shaker will be left out unless a file with that name is added.');

    views = [];
    await flow.act({ do: 'import' });
    const working = views.map((view) => view.screen).filter((one): one is At<'working'> => one.at === 'working');
    expect(working[0]!.tasks.map((task) => [task.state, task.title, task.note])).toEqual([
      ['done', 'Read the Set', 'Live 11.3 \u00b7 4 tracks, 1 return, 2 locators'],
      ['doing', 'Copying the audio', '0 of 2 files'],
      ['todo', 'Building the project', ''],
    ]);
    expect(working.at(-1)!.tasks.map((task) => [task.state, task.note])).toEqual([['done', expect.any(String)], ['done', '2 of 2 files'], ['doing', '']]);

    const report = screen('report');
    expect(report.name).toBe('Paper Kite');
    expect(report.about).toBe('Paper Kite.als \u00b7 Live 11.3 \u00b7 the original project was not changed');
    expect(report.report.leftOut.map((item) => item.name)).toEqual(expect.arrayContaining(['Shaker']));

    const project = await projectNow();
    expect(project.name).toBe('Paper Kite');
    expect(project.source).toBe('ableton');
    expect(project.tempoMap[0]!.bpm).toBe(100);
    expect(project.tracks.map((one) => [one.kind, one.name])).toEqual(expect.arrayContaining([['audio', 'Clicks'], ['audio', 'Keys'], ['return', 'Echo'], ['master', 'Master']]));
    expect(project.tracks.some((one) => one.name === 'Shaker')).toBe(false);
    expect(project.sections.map((section) => section.name)).toEqual(['Intro', 'Drop']);
    expect(project.importReport).toEqual(report.report);
    // Keys plays its exported file, six seconds long, from the start
    expect((await client.command('transport.get', { meta: user })).lengthSeconds).toBeCloseTo(6, 2);
    // The Ableton project was only read
    expect(existsSync(join(scratch, 'Paper Kite Project', 'project.json'))).toBe(false);

    await flow.act({ do: 'continue' });
    screen('project');
    expect(flow.view.open).toBe('Paper Kite');
    expect(flow.view.recent.map((one) => [one.name, one.from])).toEqual([['Paper Kite', 'ableton'], ['Tin Roof', 'files']]);
  });

  test('a second project of the same name gets a folder of its own', async () => {
    await flow.act({ do: 'welcome' });
    picks = [join(scratch, 'Paper Kite Project')];
    await flow.act({ do: 'pick-set' });
    await flow.act({ do: 'stems', with: false });
    expect(screen('set').needs.every((need) => need.found === null)).toBe(true);
    await flow.act({ do: 'import' });
    expect(screen('report').report.leftOut.map((item) => item.name)).toEqual(expect.arrayContaining(['Keys', 'Shaker']));
    expect(existsSync(join(scratch, 'projects', 'Paper Kite 2', 'project.json'))).toBe(true);
    await flow.act({ do: 'continue' });
    expect(flow.view.recent.map((one) => one.name)).toEqual(['Paper Kite', 'Paper Kite', 'Tin Roof']);
  });

  test('an import can be cancelled: nothing more is sent to the engine, the page says where what was made is, and the project that was open is open again', async () => {
    expect(flow.view.open).toBe('Paper Kite');
    const before = await projectNow();
    // Cancel where no import runs is nothing
    await flow.act({ do: 'import-cancel' });
    screen('project');

    // 1. A folder of recordings. Cancel is pressed the moment the files are sent to the engine.
    await flow.act({ do: 'welcome' });
    picks = [join(scratch, 'Tin Roof')];
    await flow.act({ do: 'pick-files' });
    await flow.act({ do: 'role', row: 0, role: 'keys' });
    await flow.act({ do: 'role', row: 5, role: LEFT_OUT });
    sent.length = 0;
    views = [];
    meddle = async (name) => {
      if (name !== 'batch.apply') return;
      meddle = null;
      await flow.act({ do: 'import-cancel' });
      // Pressed again, it is the same one stop
      await flow.act({ do: 'import-cancel' });
    };
    await flow.act({ do: 'import' });
    const half = join(scratch, 'projects', 'Tin Roof 2');
    expect(screen('working')).toMatchObject({ stopping: false, failed: `The import was cancelled. What was made so far is in ${half}.` });
    // The page said that it was stopping, from the press until the import had ended
    const shownOnTheWay = views.map((view) => view.screen).filter((one): one is At<'working'> => one.at === 'working');
    expect(shownOnTheWay.map((one) => one.stopping)).toEqual([false, true, false]);
    // What was on its way to the engine still went (the files, all at once: refused as a whole for the one that is
    // no audio), and that was the last of the import: no file was tried by itself after it. Then the project that
    // was open.
    expect(sent).toEqual(['project.create', 'batch.apply', 'project.open']);
    expect(existsSync(join(half, 'project.json'))).toBe(true);
    expect(await projectNow()).toEqual(before);
    expect(flow.view.open).toBe('Paper Kite');
    expect(flow.view.recent.map((one) => one.name)).toEqual(['Paper Kite', 'Paper Kite', 'Tin Roof']);
    await flow.act({ do: 'back' });
    screen('welcome');

    // 2. An Ableton project. Cancel is pressed the moment the project is made.
    picks = [join(scratch, 'Paper Kite Project')];
    await flow.act({ do: 'pick-set' });
    await flow.act({ do: 'stems', with: false });
    sent.length = 0;
    meddle = async (name) => {
      if (name !== 'project.create') return;
      meddle = null;
      await flow.act({ do: 'import-cancel' });
    };
    await flow.act({ do: 'import' });
    expect(screen('working').failed).toBe(`The import was cancelled. What was made so far is in ${join(scratch, 'projects', 'Paper Kite 3')}.`);
    expect(sent).toEqual(['project.create', 'project.open']);
    expect(await projectNow()).toEqual(before);
    await flow.act({ do: 'back' });
    screen('welcome');
    await flow.act({ do: 'back' });
    screen('project');
    expect(flow.view.problem).toBeNull();
  });

  test('an import that stops on the way does not leave the engine on its half-made project: the project that was open is open again', async () => {
    expect(flow.view.open).toBe('Paper Kite');
    const before = await projectNow();
    const bringIn = async (): Promise<void> => {
      await flow.act({ do: 'welcome' });
      picks = [join(scratch, 'Tin Roof')];
      await flow.act({ do: 'pick-files' });
      await flow.act({ do: 'role', row: 0, role: 'keys' });
      await flow.act({ do: 'role', row: 5, role: LEFT_OUT });
      await flow.act({ do: 'import' });
    };

    // Made up: the import ends at its last step, as when the engine is lost there
    meddle = (name) => {
      if (name === 'project.setImportReport') throw new Error('Made up: the engine did not answer.');
    };
    await bringIn();
    meddle = null;
    const stopped = screen('working');
    expect(stopped.failed).toBe(`Made up: the engine did not answer. What was made so far is in ${join(scratch, 'projects', 'Tin Roof 3')}.`);
    expect(letGo).toBe(0);
    expect(stopped.tasks.map((task) => task.state)).toEqual(['done', 'failed']);
    expect(existsSync(join(scratch, 'projects', 'Tin Roof 3', 'project.json'))).toBe(true);
    // The engine holds the project that was open, as it was, and the page says the same
    expect(await projectNow()).toEqual(before);
    expect(flow.view.open).toBe('Paper Kite');
    expect(flow.view.recent.map((one) => one.name)).toEqual(['Paper Kite', 'Paper Kite', 'Tin Roof']);
    await flow.act({ do: 'back' });
    screen('welcome');
    await flow.act({ do: 'back' });
    screen('project');

    // Where the project that was open can't be opened again either, none counts as open: there is no way back to
    // a page that would show one project over an engine that holds another
    meddle = (name) => {
      if (name === 'project.setImportReport' || name === 'project.open') throw new Error('Made up: the engine did not answer.');
    };
    await bringIn();
    meddle = null;
    expect(screen('working').failed).toContain('Made up: the engine did not answer.');
    expect(flow.view.open).toBeNull();
    // And the engine is told to let go of the half-made one
    expect(letGo).toBe(1);
    await flow.act({ do: 'back' });
    screen('welcome');
    await flow.act({ do: 'back' });
    screen('welcome');
    expect(flow.view.problem).toBeNull();
  });

  test('the list of projects that were open is kept, a project opens from it, and one that is gone is taken off', async () => {
    // As the app started anew
    flow = newFlow();
    expect(flow.view.screen).toEqual({ at: 'welcome' });
    expect(flow.view.open).toBeNull();
    expect(flow.view.recent.map((one) => one.name)).toEqual(['Paper Kite', 'Paper Kite', 'Tin Roof']);
    // What the page is told has no place on the disk in it
    expect(JSON.stringify(flow.view.recent)).not.toContain('projects');

    await flow.act({ do: 'open-recent', index: 2 });
    screen('project');
    expect(flow.view.open).toBe('Tin Roof');
    expect((await projectNow()).name).toBe('Tin Roof');
    expect(flow.view.recent.map((one) => one.name)).toEqual(['Tin Roof', 'Paper Kite', 'Paper Kite']);

    // From the welcome page, back is to the project that is open
    await flow.act({ do: 'welcome' });
    screen('welcome');
    await flow.act({ do: 'back' });
    screen('project');

    await flow.act({ do: 'welcome' });
    // The engine had this project open a moment ago, and on Windows it can take that long to let go of its files
    rmSync(join(scratch, 'projects', 'Paper Kite 2'), { recursive: true, force: true, maxRetries: 40, retryDelay: 50 });
    await flow.act({ do: 'open-recent', index: 1 });
    expect(flow.view.problem).toBe('"Paper Kite" is no longer where it was, and was taken off the list.');
    expect(flow.view.recent.map((one) => one.name)).toEqual(['Tin Roof', 'Paper Kite']);
    screen('welcome');
  });

  test('a project asked for from outside the window: its file is in its folder, and a double-click on it opens the project', async () => {
    // Every project that was opened here has the file it is opened by, named after it, and only one
    const kite = join(scratch, 'projects', 'Paper Kite');
    const roof = join(scratch, 'projects', 'Tin Roof');
    expect(readdirSync(kite).filter((one) => one.endsWith(projectFileEnding))).toEqual([`Paper Kite${projectFileEnding}`]);
    expect(readdirSync(roof).filter((one) => one.endsWith(projectFileEnding))).toEqual([`Tin Roof${projectFileEnding}`]);
    // What the app is started with when the file is double-clicked names the project's folder
    expect(folderFromArgs(['apps/desktop', join(kite, `Paper Kite${projectFileEnding}`)])).toBe(kite);

    // From the welcome page, and from another project
    flow = newFlow();
    await flow.openAsked(kite);
    screen('project');
    expect(flow.view.open).toBe('Paper Kite');
    expect((await projectNow()).name).toBe('Paper Kite');
    await flow.openAsked(roof);
    screen('project');
    expect(flow.view.open).toBe('Tin Roof');
    expect((await projectNow()).name).toBe('Tin Roof');
    // On its way in, the window says which project it is opening: the page a song is started from is not shown
    // first, as if no project had been asked for. So it is when the app is started on a project, and from that page.
    const onTheWay: unknown[] = [];
    meddle = async (name) => {
      if (name === 'project.open') onTheWay.push(flow.view.screen);
    };
    flow = newFlow();
    flow.opening(kite);
    expect(screen('opening').name).toBe('Paper Kite');
    await flow.openFolder(kite);
    screen('project');
    await flow.act({ do: 'welcome' });
    screen('welcome');
    await flow.openAsked(roof);
    screen('project');
    expect(onTheWay).toEqual([{ at: 'opening', name: 'Paper Kite' }, { at: 'opening', name: 'Tin Roof' }]);
    // One that does not open leaves that page again, and a folder that is no project never gets it
    meddle = async (name) => {
      if (name === 'project.open') throw new Error('The disk went away.');
    };
    flow = newFlow();
    flow.opening(kite);
    await expect(flow.openFolder(kite)).rejects.toThrow('The disk went away.');
    screen('welcome');
    flow.opening(join(scratch, 'projects'));
    screen('welcome');
    meddle = null;
    await flow.openAsked(roof);
    screen('project');
    // Not while the AI is at work on the open one: said, and the open one stays
    await flow.openAsked(kite, true);
    expect(flow.view.problem).toBe('"Paper Kite" was not opened: the AI is at work on the project that is open. Stop it first, then open the other one.');
    expect(flow.view.open).toBe('Tin Roof');
    expect((await projectNow()).name).toBe('Tin Roof');
    // A folder that is no project is said too
    await flow.openAsked(join(scratch, 'projects'));
    expect(flow.view.problem).toBe('"projects" is not a Groovekeeper project: there is no project.json in it.');
    expect(flow.view.open).toBe('Tin Roof');
    await flow.act({ do: 'dismiss' });
  });

  test('what is dropped on the window: a project, an Ableton project, a Set, a folder of recordings, or audio files', async () => {
    await flow.act({ do: 'dismiss' });
    await flow.dropped([join(scratch, 'projects', 'Tin Roof')]);
    screen('project');
    // Only the welcome page takes what is dropped
    await flow.dropped([join(scratch, 'Tin Roof')]);
    screen('project');

    await flow.act({ do: 'welcome' });
    await flow.dropped([join(scratch, 'Paper Kite Project')]);
    expect(screen('set').name).toBe('Paper Kite');
    await flow.act({ do: 'back' });
    await flow.dropped([join(scratch, 'Paper Kite Project', 'Paper Kite old.als')]);
    expect(screen('set')).toMatchObject({ name: 'Paper Kite old', chosen: 1 });
    await flow.act({ do: 'back' });

    await flow.dropped([join(scratch, 'Tin Roof')]);
    expect(screen('files').rows).toHaveLength(6);
    await flow.act({ do: 'back' });

    // Files from two folders: the folder both are in is where they are from
    await flow.dropped([join(scratch, 'Tin Roof', 'bass.wav'), join(scratch, 'Tin Roof', 'drums', 'take 1', 'kick.wav'), join(scratch, 'Tin Roof', 'notes.txt')]);
    const files = screen('files');
    expect(files.folder).toBe(join(scratch, 'Tin Roof'));
    expect(files.rows.map((row) => [row.part, row.from])).toEqual([['bass', 'bass.wav'], ['kick', 'drums/take 1/kick.wav']]);
    await flow.act({ do: 'back' });

    await flow.dropped([join(scratch, 'Tin Roof', 'notes.txt')]);
    expect(flow.view.problem).toBe('Nothing that was dropped is a folder, a Live Set or an audio file.');
    for (const not of [null, [], [7], 'a path', ['']]) await flow.dropped(not);
    screen('welcome');
  });

  test.skipIf(!testPluginFolder)('settings: a scan finds a plugin and blocks a file that is none, the AI may use one only when the user says so, and what a project uses that is not here is said', async () => {
    const scanned = async (): Promise<At<'settings'>> => {
      for (let i = 0; i < 600 && screen('settings').scan.state === 'running'; i += 1) await sleep(150);
      return screen('settings');
    };
    mkdirSync(join(scratch, 'plugins'));
    cpSync(join(testPluginFolder!, 'GK Test Gain.vst3'), join(scratch, 'plugins', 'GK Test Gain.vst3'), { recursive: true });
    writeFileSync(join(scratch, 'plugins', 'Broken.vst3'), 'made up: this is no plugin');

    await flow.act({ do: 'welcome' });
    screen('welcome');
    await flow.act({ do: 'settings' });
    let settings = screen('settings');
    expect(settings).toMatchObject({ plugins: [], places: 1, scan: { state: 'idle', looked: 0 } });

    // This engine plays on a clock: there is no output to choose, and what is asked for all the same is not taken
    expect(settings.audio).toMatchObject({ fixed: true, types: [], type: null, outputs: [], output: null, sampleRates: [], bufferSizes: [] });
    expect(settings.audio.problem).toMatch(/clock/);
    const before = views.length;
    await flow.act({ do: 'audio-type', type: 'Windows Audio' });
    await flow.act({ do: 'audio-output', output: 'Speakers' });
    await flow.act({ do: 'audio-rate', hz: 48000 });
    await flow.act({ do: 'audio-buffer', samples: 256 });
    await flow.act({ do: 'test-tone' });
    expect(views.length).toBe(before);
    expect(flow.view.problem).toBeNull();

    await flow.act({ do: 'scan' });
    expect(screen('settings').scan.state).toBe('running');
    // A second one is not started beside it
    await flow.act({ do: 'scan' });
    expect(flow.view.problem).toBeNull();
    settings = await scanned();
    expect(settings.scan).toMatchObject({ state: 'done', looked: 2, found: 1, blocked: 1, skipped: 0 });
    expect(settings.plugins.map((one) => [one.name, one.state, one.aiMayUse, one.shown])).toEqual([['GK Test Gain', 'ready', false, null], ['Broken', 'blocked', false, null]]);
    const [gain, broken] = settings.plugins as [At<'settings'>['plugins'][number], At<'settings'>['plugins'][number]];
    expect(gain.maker).not.toBe('');
    expect(gain.settings).toBeGreaterThan(0);
    expect(broken.reason).toBeTruthy();
    // Where a plugin is on the disk is not the page's to know
    expect(JSON.stringify(flow.view)).not.toMatch(/\.vst3|gk-flow-/);

    // The AI may use it only once the user has said so, and then the page says how many of its settings it is shown
    await flow.act({ do: 'ai-may-use', row: 0, on: true });
    const allowed = screen('settings').plugins[0]!;
    expect(allowed.aiMayUse).toBe(true);
    expect(allowed.shown).toBeGreaterThanOrEqual(0);
    expect(allowed.shown).toBeLessThanOrEqual(allowed.settings);
    const listed = await client.command('plugin.list', { meta: user });
    expect(listed.plugins.map((one) => one.aiMayUse)).toEqual([true]);
    // Pictures of its window are another word, asked only of a plugin the AI may use, and taken back with that one
    const mayLook = async (): Promise<boolean> => (await client.command('plugin.getProfile', { meta: user, plugin: listed.plugins[0]!.id })).profile.aiMayLook;
    expect(allowed.aiMayLook).toBe(false);
    await flow.act({ do: 'ai-may-look', row: 0, on: true });
    expect(screen('settings').plugins[0]!.aiMayLook).toBe(true);
    expect(await mayLook()).toBe(true);
    await flow.act({ do: 'ai-may-use', row: 0, on: false });
    // What it says of its own kind comes with the list. Its settings are not asked for while the AI may not use it.
    expect(screen('settings').plugins[0]).toMatchObject({ aiMayUse: false, aiMayLook: false, kind: 'effect', category: 'Tools', shown: null, learned: null });
    expect(await mayLook()).toBe(false);
    await flow.act({ do: 'ai-may-look', row: 0, on: true });
    expect(await mayLook()).toBe(false);
    await flow.act({ do: 'ai-may-use', row: 0, on: true });
    expect(screen('settings').plugins[0]).toMatchObject({ aiMayUse: true, aiMayLook: false });
    // Listening to a plugin is asked for by its row, and only for one a scan has found
    const gainId = listed.plugins[0]!.id;
    await flow.act({ do: 'listen', row: 1 });
    await flow.act({ do: 'listen', row: 7 });
    expect(listened).toEqual([]);
    await flow.act({ do: 'listen-all' });
    await flow.act({ do: 'listen', row: 0 });
    expect(listened).toEqual([{ do: 'start', plugins: [gainId] }, { do: 'start', plugins: [gainId] }]);
    // The one who listens says where it stands, and the row says it on
    await flow.learning({ running: true, items: [{ plugin: gainId, name: 'GK Test Gain', state: 'listening', done: 1, of: 6, parameter: 'Drive', problem: null }] });
    expect(screen('settings')).toMatchObject({ listens: true, plugins: [{ learned: null, listening: { state: 'listening', done: 1, of: 6, setting: 'Drive', problem: null } }, { listening: null }] });
    // While it runs nothing more is started, but it can be stopped
    await flow.act({ do: 'listen', row: 0 });
    await flow.act({ do: 'listen-all' });
    await flow.act({ do: 'listen-stop' });
    expect(listened.slice(2)).toEqual([{ do: 'stop' }]);
    // What was learned is kept by the engine, and read from it when the listening has ended
    const firstSetting = (await client.command('plugin.getProfile', { meta: user, plugin: gainId })).profile.parameters[0]!.id;
    const learned = { method: 'listening-1', at: '2026-12-31T15:00:00Z', atDefaults: 'Level: \u22126.0 dB at "its defaults".', heard: ['level' as const], left: 0, parameters: [{ id: firstSetting, heard: ['level' as const], does: 'Level: +6.0 dB at "1.0".', places: [{ text: '1.0', levelDb: 6, toneDb: 0, dynamicsDb: 0 }] }] };
    await client.command('plugin.setProfile', { meta: user, plugin: gainId, learned });
    await flow.learning({ running: false, items: [{ plugin: gainId, name: 'GK Test Gain', state: 'done', done: 6, of: 6, parameter: '', problem: null }] });
    expect(screen('settings')).toMatchObject({ listens: false, plugins: [{ learned: { heard: ['level'], settings: 1, at: '2026-12-31T15:00:00Z', stale: false }, listening: null }, { learned: null }] });
    // Listened to as it is now, there is nothing left for "all" to ask for
    await flow.act({ do: 'listen-all' });
    expect(listened).toHaveLength(3);
    // One that failed says why, until it is asked for again
    await flow.learning({ running: false, items: [{ plugin: gainId, name: 'GK Test Gain', state: 'failed', done: 0, of: 0, parameter: '', problem: 'The plugin stopped working while it was listened to. Nothing was learned about it.' }] });
    expect(screen('settings').plugins[0]!.listening).toEqual({ state: 'failed', done: 0, of: 0, setting: '', problem: 'The plugin stopped working while it was listened to. Nothing was learned about it.' });
    await client.command('plugin.setProfile', { meta: user, plugin: gainId, learned: null });
    await flow.learning({ running: false, items: [] });
    expect(screen('settings').plugins[0]!.listening).toBeNull();
    // The listening ends while the rows are read anew (here: the settings are opened, and the engine is still being
    // asked what the open project uses). The new rows do not say "listening" for good.
    await flow.learning({ running: true, items: [{ plugin: gainId, name: 'GK Test Gain', state: 'listening', done: 5, of: 6, parameter: 'Drive', problem: null }] });
    expect(screen('settings').plugins[0]!.listening).toMatchObject({ state: 'listening', done: 5 });
    expect(flow.view.open).not.toBeNull();
    await flow.act({ do: 'settings-close' });
    let reached = (): void => {};
    let release = (): void => {};
    const asking = new Promise<void>((done) => (reached = done));
    const held = new Promise<void>((done) => (release = done));
    meddle = (name) => {
      if (name !== 'project.getState') return;
      meddle = null;
      reached();
      return held;
    };
    const opening = flow.act({ do: 'settings' });
    await asking;
    await flow.learning({ running: false, items: [{ plugin: gainId, name: 'GK Test Gain', state: 'done', done: 6, of: 6, parameter: '', problem: null }] });
    release();
    await opening;
    expect(screen('settings')).toMatchObject({ listens: false, plugins: [{ name: 'GK Test Gain', listening: null }, { listening: null }] });
    // The plugin's own page, opened from its row: every setting the AI is shown, with from where to where it goes
    await flow.act({ do: 'plugin-open', row: 1 });
    await flow.act({ do: 'plugin-open', row: 7 });
    expect(flow.view.screen.at).toBe('settings');
    await flow.act({ do: 'plugin-open', row: 0 });
    const page = () => screen('plugin').plugin;
    const whole = (await client.command('plugin.getProfile', { meta: user, plugin: gainId })).profile;
    const mattered = whole.parameters.filter((one) => one.matters);
    expect(page()).toMatchObject({ row: 0, name: 'GK Test Gain', aiMayUse: true, aiMayLook: false, learned: null, listening: null, listens: false, words: '' });
    expect(page().settings.map((one) => one.id)).toEqual(mattered.map((one) => one.id));
    expect(page().more).toBe(whole.parameters.length - mattered.length);
    const drive = page().settings.find((one) => one.name === 'Drive')!;
    expect(drive).toMatchObject({ from: '0.0 dB', to: '24.0 dB', heard: null, listened: false, words: '', matters: true });
    // Switched off, a setting stays on the page, and the AI is shown one fewer
    await flow.act({ do: 'plugin-matters', setting: drive.id, on: false });
    expect(page().settings.find((one) => one.id === drive.id)!.matters).toBe(false);
    expect(page().settings).toHaveLength(mattered.length);
    const profileNow = async () => (await client.command('plugin.getProfile', { meta: user, plugin: gainId })).profile;
    expect((await profileNow()).parameters.find((one) => one.id === drive.id)!.matters).toBe(false);
    await flow.act({ do: 'plugin-matters', setting: 'p999', on: false });
    await flow.act({ do: 'plugin-matters', setting: drive.id, on: true });
    expect((await profileNow()).parameters.find((one) => one.id === drive.id)!.matters).toBe(true);
    // The rest of its settings, when they are asked for
    await flow.act({ do: 'plugin-more' });
    expect(page().settings.map((one) => one.id)).toEqual(whole.parameters.map((one) => one.id));
    expect(page().more).toBe(0);
    // The user's words, on the plugin and on a setting: kept by the engine as they are typed, and not lost when the
    // page is left right behind them. Nothing waits for them here: they are in the order they came.
    void flow.act({ do: 'plugin-words', setting: null, words: '  A made-up gain.  ' });
    void flow.act({ do: 'plugin-words', setting: drive.id, words: 'Not past 6 dB' });
    void flow.act({ do: 'plugin-words', setting: drive.id, words: 'Not past 12 dB' });
    void flow.act({ do: 'plugin-words', setting: 'p999', words: 'No such setting' });
    await flow.act({ do: 'plugin-close' });
    expect(flow.view.screen.at).toBe('settings');
    expect(flow.view.problem).toBeNull();
    expect((await profileNow()).words).toBe('A made-up gain.');
    expect((await profileNow()).parameters.find((one) => one.id === drive.id)!.words).toBe('Not past 12 dB');
    // Words for a page that is not open are not taken
    await flow.act({ do: 'plugin-words', setting: null, words: 'Not here' });
    expect((await profileNow()).words).toBe('A made-up gain.');
    // …but for those typed just before it was left, which come a moment after and name its row
    await flow.act({ do: 'plugin-words', setting: null, words: 'Typed, then Escape.', row: 5 });
    expect((await profileNow()).words).toBe('A made-up gain.');
    await flow.act({ do: 'plugin-words', setting: null, words: 'Typed, then Escape.', row: 0 });
    expect((await profileNow()).words).toBe('Typed, then Escape.');
    await flow.act({ do: 'plugin-words', setting: null, words: 'A made-up gain.', row: 0 });
    // Opened again, they are there. What listening finds is read into the open page, and the words stay.
    await flow.act({ do: 'plugin-open', row: 0 });
    expect(page().words).toBe('A made-up gain.');
    expect(page().settings.find((one) => one.id === drive.id)!.words).toBe('Not past 12 dB');
    await flow.act({ do: 'listen', row: 0 });
    expect(listened.at(-1)).toEqual({ do: 'start', plugins: [gainId] });
    await flow.learning({ running: true, items: [{ plugin: gainId, name: 'GK Test Gain', state: 'listening', done: 2, of: 6, parameter: 'Drive', problem: null }] });
    expect(page()).toMatchObject({ listens: true, listening: { state: 'listening', done: 2, of: 6, setting: 'Drive' } });
    await client.command('plugin.setProfile', { meta: user, plugin: gainId, learned: { ...learned, parameters: [{ id: drive.id, heard: ['level' as const], does: 'Level: +6.0 dB at "24.0 dB".', places: [] }, { id: firstSetting === drive.id ? whole.parameters[1]!.id : firstSetting, heard: [], does: 'Nothing was heard to change with the other parameters at their defaults. It may need another one switched on.', places: [] }] } });
    await flow.learning({ running: false, items: [{ plugin: gainId, name: 'GK Test Gain', state: 'done', done: 6, of: 6, parameter: '', problem: null }] });
    expect(page()).toMatchObject({ listens: false, listening: null, learned: { heard: ['level'], settings: 2 }, words: 'A made-up gain.' });
    expect(page().settings.find((one) => one.id === drive.id)).toMatchObject({ heard: 'Level: +6.0 dB at "24.0 dB".', listened: true, words: 'Not past 12 dB' });
    expect(page().settings.filter((one) => one.listened && one.heard === null)).toHaveLength(1);
    expect(page().settings.filter((one) => !one.listened).length).toBe(page().settings.length - 2);
    // The two switches of its row are on the page too
    await flow.act({ do: 'ai-may-look', row: 0, on: true });
    expect(page().aiMayLook).toBe(true);
    await flow.act({ do: 'ai-may-use', row: 0, on: false });
    expect(page()).toMatchObject({ aiMayUse: false, aiMayLook: false });
    await flow.act({ do: 'ai-may-use', row: 0, on: true });
    // Emptied words are taken away
    await flow.act({ do: 'plugin-words', setting: null, words: '' });
    await flow.act({ do: 'plugin-words', setting: drive.id, words: ' ' });
    expect((await profileNow()).words).toBeUndefined();
    expect((await profileNow()).parameters.find((one) => one.id === drive.id)!.words).toBeUndefined();
    await client.command('plugin.setProfile', { meta: user, plugin: gainId, learned: null });
    await flow.act({ do: 'plugin-close' });
    expect(screen('settings').plugins[0]).toMatchObject({ aiMayUse: true, aiMayLook: false, learned: null });

    // A file that is blocked has no such switch, and a row that is not there has nothing
    await flow.act({ do: 'ai-may-use', row: 1, on: true });
    await flow.act({ do: 'ai-may-use', row: 7, on: true });
    await flow.act({ do: 'scan-again', row: 0 });
    expect(screen('settings').scan.state).toBe('done');
    expect(flow.view.problem).toBeNull();

    // "Try again" looks at that one file again, and it is what it was
    await flow.act({ do: 'scan-again', row: 1 });
    expect((await scanned()).scan).toMatchObject({ state: 'done', looked: 1, found: 0, blocked: 1 });
    // A scan of everything leaves a blocked file alone
    await flow.act({ do: 'scan' });
    settings = await scanned();
    expect(settings.scan).toMatchObject({ state: 'done', looked: 1, found: 1, blocked: 0, skipped: 1 });
    expect(settings.plugins.map((one) => [one.name, one.state, one.aiMayUse])).toEqual([['GK Test Gain', 'ready', true], ['Broken', 'blocked', false]]);

    // Closed, it is the page it was opened from
    await flow.act({ do: 'settings-close' });
    screen('welcome');
    await flow.act({ do: 'open-recent', index: 0 });
    screen('project');
    await flow.act({ do: 'settings' });
    expect(screen('settings').plugins).toHaveLength(2);
    await flow.act({ do: 'settings-close' });
    screen('project');

    // The project gets the plugin. An engine that has never scanned (another computer, as it were) opens the same
    // project: the plugin is listed as not installed.
    const project = await projectNow();
    const track = project.tracks.find((one) => one.kind === 'audio')!;
    await client.command('plugin.insert', { meta: user, trackId: track.id, type: 'vst3', plugin: listed.plugins[0]!.id });
    const folder = (JSON.parse(readFileSync(join(scratch, 'user', 'recent.json'), 'utf8')) as { projects: Array<{ folder: string }> }).projects[0]!.folder;
    const other = await startEngine({ program: engineProgram!, device: 'clock' });
    const otherClient = await EngineClient.connect(other.port, other.token);
    try {
      const elsewhere = new Flow({
        command: (name, params) => otherClient.command(name, params),
        pickFolder: async () => null,
        userData: join(scratch, 'user elsewhere'),
        projects: join(scratch, 'projects'),
        pluginFolders: [join(scratch, 'Empty')],
        changed: () => {},
      });
      await elsewhere.openFolder(folder);
      expect(elsewhere.view.screen.at).toBe('project');
      await elsewhere.act({ do: 'settings' });
      const there = elsewhere.view.screen as At<'settings'>;
      expect(there.plugins).toEqual([{ name: 'GK Test Gain', maker: gain.maker, kind: null, category: null, state: 'missing', reason: null, aiMayUse: false, aiMayLook: false, settings: 0, shown: null, learned: null, listening: null }]);
      // Nothing of it can be switched or scanned again
      await elsewhere.act({ do: 'ai-may-use', row: 0, on: true });
      await elsewhere.act({ do: 'scan-again', row: 0 });
      expect((elsewhere.view.screen as At<'settings'>).plugins[0]).toMatchObject({ state: 'missing', aiMayUse: false });
      expect(elsewhere.view.problem).toBeNull();
    } finally {
      otherClient.close();
      await other.stop();
    }
  }, 240000);
});
