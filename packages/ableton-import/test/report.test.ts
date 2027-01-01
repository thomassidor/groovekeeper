// The text report and the command that prints it. The Sets are made up (see made-up.ts).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatReport, readLiveSet } from '../src/index.ts';
import { main, parseArguments } from '../src/cli.ts';
import { MadeUpProject, audioClip, device, liveSet, mainTrack, midiClip, plugin, rack, track } from './made-up.ts';

let project: MadeUpProject;
let file: string;
beforeAll(async () => {
  project = await MadeUpProject.create();
  await project.writeSample('Samples/guitar.wav');
  file = await project.writeSet('made-up-report.als', liveSet({
    tracks: [
      track({ element: 'GroupTrack', id: 7, name: 'Band', color: 4 }),
      track({
        id: 8, name: 'Guitar', color: 9, groupId: 7, frozen: true,
        arrangement: [audioClip({ warped: true, sample: { type: 3, relative: 'Samples/guitar.wav' } }), audioClip({ sample: { type: 3, relative: 'Samples/lost.wav' } })],
        session: [audioClip({ sample: { type: 0, absolute: 'Q:/made-up/far away.wav' } })],
        lanes: [{ name: 'Take 1', clips: [audioClip({ sample: { type: 3, relative: 'Samples/guitar.wav' } })] }],
        devices: [device('Eq8'), device('Eq8'), rack('AudioEffectGroupDevice', [device('Saturator')]), device('MxDeviceAudioEffect'), plugin('Vst3PluginInfo', 'Made-Up Tape')],
      }),
      track({ element: 'MidiTrack', id: 9, name: 'Keys', arrangement: [midiClip()], devices: [device('Operator')] }),
      track({ element: 'ReturnTrack', id: 10, name: 'A-Delay' }),
    ],
    main: mainTrack({ tempo: 98.5, tempoPoints: [98.5, 110] }),
    locators: [{ name: 'Chorus', time: 32 }, { name: 'Intro', time: 0 }],
    extra: '<FutureSetThing/>',
  }));
});
afterAll(async () => {
  await project.remove();
});

describe('the report', () => {
  let report: string;
  beforeAll(async () => {
    report = formatReport(await readLiveSet(file));
  });

  it('says what wrote the Set, its tempo, time signature and locators', () => {
    expect(report).toContain('Live Set: made-up-report.als\n');
    expect(report).toContain('Written by: Ableton Live 11.3.4 (MajorVersion 5, MinorVersion 11.0_11300)\n');
    expect(report).toContain('Tempo: 98.5 bpm, with tempo changes: 2 points between 98.5 and 110 bpm\n');
    expect(report).toContain('Time signature: 4/4, no changes\n');
    expect(report).toContain('Locators: 2 ("Intro" at beat 0, "Chorus" at beat 32)\n');
  });

  it('lists the tracks in order', () => {
    const start = report.indexOf('Tracks: 5 (1 audio, 1 MIDI, 1 group, 1 return, 1 main)');
    expect(start).toBeGreaterThan(0);
    expect(report.slice(start).split('\n').slice(2, 8)).toEqual([
      '  #  kind    colour  arr  ses  lanes  name',
      '  1  group        4    -    -      -  "Band"',
      '  2  audio        9    2    1      1  "Guitar" (in group "Band", frozen)',
      '  3  MIDI         5    1    0      0  "Keys"',
      '  4  return       5    -    -      -  "A-Delay"',
      '  5  main         1    -    -      -  "Master"',
    ]);
  });

  it('counts the clips and the sample files', () => {
    expect(report).toContain('Audio clips: 4 (2 in the Arrangement, 1 in Session View, 1 in take lanes). Warped: 1.\n');
    expect(report).toContain('MIDI clips: 1. They are counted, not read.\n');
    expect(report).toContain('Sample files the audio clips use: 3. Found: 1. Missing: 1. Outside the project, not checked: 1.\n');
    expect(report).toContain('  Missing:\n    "lost.wav" (1 clip)\n');
    expect(report).toContain('  Outside the project, not checked:\n    "far away.wav" (1 clip)\n');
  });

  it('says by track what can\'t be carried over', () => {
    const section = report.slice(report.indexOf('Can\'t be carried over, by track'), report.indexOf('Skipped, because'));
    expect(section.split('\n').slice(4)).toEqual([
      '    2  "Guitar" (audio track)',
      '       Ableton devices: Eq8 ×2, Saturator',
      '       Racks: AudioEffectGroupDevice',
      '       Max for Live devices: MxDeviceAudioEffect',
      '       Third-party plugins (name listed, plugin not loaded): VST3 "Made-Up Tape"',
      '    3  "Keys" (MIDI track): the track itself',
      '       Ableton devices: Operator',
      '',
      '',
    ]);
  });

  it('counts what the reader skipped', () => {
    expect(report.endsWith('Skipped, because the reader does not know them\n  LiveSet/FutureSetThing ×1\n')).toBe(true);
  });

  it('shows the warnings', async () => {
    const old = await project.writeSet('made-up-old.als', liveSet({ root: 'MajorVersion="4" MinorVersion="9.7_327" Creator="Ableton Live 9.7.7"' }));
    expect(formatReport(await readLiveSet(old))).toContain('Warnings\n  Written by Live 9. Groovekeeper reads Sets from Live 11 and 12.');
  });

  it('says so when there is nothing to list', async () => {
    const empty = formatReport(await readLiveSet(await project.writeSet('made-up-empty-set.als', liveSet())));
    expect(empty).toContain('Locators: none\n');
    expect(empty).toContain('Devices inside a rack are listed with the track\'s other devices.\n  nothing\n');
    expect(empty).toContain('does not know them\n  nothing\n');
  });
});

describe('the command', () => {
  const run = async (args: string[]): Promise<{ code: number; out: string; err: string }> => {
    let out = '';
    let err = '';
    const code = await main(args, (text) => (out += text), (text) => (err += text));
    return { code, out, err };
  };

  it('prints the report', async () => {
    const { code, out, err } = await run([file]);
    expect(code).toBe(0);
    expect(out).toBe(formatReport(await readLiveSet(file)));
    expect(err).toBe('');
  });

  it('prints the result as JSON when asked', async () => {
    const { code, out } = await run([file, '--json']);
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual(JSON.parse(JSON.stringify(await readLiveSet(file))));
  });

  it('prints what an import would do, without making anything', async () => {
    const plain = await run([file, '--plan']);
    expect(plain.code).toBe(0);
    expect(plain.out).toContain('What an import of this Set would do. No project is made.');
    expect(plain.out).toContain('  track Guitar: An audio track\n');
    expect(plain.out).toContain('  tempo: 98.5 to 110 bpm, in 4/4\n');
    expect(plain.out).toContain('  file lost.wav: Missing: it is not where the Set says. 1 clip on "Guitar" is left out.\n');
    expect(plain.out).toContain('  track Keys: A MIDI track: it has to be audio first.');

    // With a folder of exported tracks, the MIDI track is carried over from its file
    await project.writeSample('Exported/Song Keys.wav');
    await project.writeSample('Exported/notes.txt');
    const stems = await run([file, '--plan', '--stems', `${project.folder}/Exported`]);
    expect(stems.code).toBe(0);
    expect(stems.out).toContain('  track Keys: A MIDI track in Live: audio here, from its exported file, with 1 clip\n');
    const alone = await run([file, '--stems', project.folder]);
    expect(alone.code).toBe(2);
    expect(alone.err).toContain('--stems goes with --plan.');
    expect((await run([file, '--plan', '--stems', `${project.folder}/no such folder`])).code).toBe(1);
  });

  it('says why a file can\'t be read, and ends with 1', async () => {
    const plain = await project.write('made-up-plain.als', liveSet());
    const { code, out, err } = await run([plain]);
    expect(code).toBe(1);
    expect(out).toBe('');
    expect(err).toMatch(/^Can't read .*made-up-plain\.als\nThis is not a Live Set: the file is not gzip-compressed\.\n$/);
  });

  it('takes the size limit and the folders from the command line', async () => {
    expect((await run([file, '--max-mb', '0.001'])).err).toMatch(/unpacks to more than/);
    expect(parseArguments(['a.als', '--max-mb', '50', '--project', 'p', '--approve', 'one', '--approve', 'two'])).toEqual({
      file: 'a.als', json: false, plan: false, stems: null, help: false,
      options: { maxUnpackedBytes: 50 * 1024 * 1024, projectFolder: 'p', approvedFolders: ['one', 'two'] },
    });
  });

  it('explains itself when the command line is wrong, and ends with 2', async () => {
    for (const args of [[], ['--nonsense'], ['a.als', 'b.als'], ['a.als', '--max-mb'], ['a.als', '--max-mb', 'many']]) {
      const { code, out, err } = await run(args);
      expect(code).toBe(2);
      expect(out).toBe('');
      expect(err).toContain('Usage: ');
    }
    expect((await run(['--help'])).out).toContain('Usage: ');
  });
});
