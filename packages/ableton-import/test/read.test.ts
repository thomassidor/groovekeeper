// What the reader finds in a Set. The Sets are made up (see made-up.ts).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { readLiveSet } from '../src/index.ts';
import type { LiveSetSummary } from '../src/index.ts';
import { timeSignature } from '../src/known.ts';
import { LIVE_12, MadeUpProject, audioClip, device, liveSet, mainTrack, midiClip, plugin, rack, track } from './made-up.ts';

let project: MadeUpProject;
beforeAll(async () => {
  project = await MadeUpProject.create();
});
afterAll(async () => {
  await project.remove();
});

describe('a small made-up Set', () => {
  let summary: LiveSetSummary;

  beforeAll(async () => {
    await project.writeSample('Samples/Recorded/kick.wav');
    await project.writeSample('Samples/Recorded/bass.wav');
    const kick = { type: 3, relative: 'Samples/Recorded/kick.wav', absolute: 'Q:/an old place/Samples/Recorded/kick.wav' };
    const xml = liveSet({
      tracks: [
        track({ element: 'GroupTrack', id: 40, name: 'Drums', color: 25 }),
        track({
          id: 41, name: 'Kick', color: 8, groupId: 40,
          arrangement: [
            audioClip({ name: 'kick take', start: 0, end: 16, warped: true, markers: 3, sample: kick }),
            audioClip({ name: 'kick again', start: 16, end: 32, warped: true, markers: 2, sample: kick }),
          ],
          session: ['', audioClip({ name: 'kick loop', sample: { type: 3, relative: 'Samples/Recorded/gone.wav' } }), ''],
          lanes: [
            { name: 'Take 1', clips: [audioClip({ name: 'kick take', sample: kick })] },
            { name: 'Take 2', clips: [] },
          ],
          devices: [
            device('Eq8', '<MadeUpDeviceChain><Devices><NotADevice/></Devices></MadeUpDeviceChain>'),
            rack('AudioEffectGroupDevice', [device('Compressor2'), rack('AudioEffectGroupDevice', [device('Reverb')])]),
            device('MxDeviceAudioEffect'),
            plugin('Vst3PluginInfo', 'Made-Up Tape'),
          ],
        }),
        track({
          id: 42, name: 'Room', color: 13, frozen: true,
          arrangement: [audioClip({ name: 'room', sample: { type: 0, absolute: join(project.folder, '..', 'elsewhere', 'room.wav') } })],
          frozenClips: [audioClip({ name: 'rendered by Live', sample: { type: 3, relative: 'Samples/Processed/Freeze/rendered.wav' } })],
        }),
        track({
          element: 'MidiTrack', id: 43, name: 'Bass', color: 20,
          arrangement: [midiClip(0), midiClip(8)],
          session: [midiClip()],
          devices: [device('Operator'), plugin('VstPluginInfo', 'Made-Up Synth'), plugin('AuPluginInfo', 'Made-Up Unit')],
        }),
        track({ element: 'ReturnTrack', id: 44, name: 'A-Reverb', color: 30, devices: [device('Reverb')] }),
      ],
      main: mainTrack({ tempo: 96, tempoPoints: [96, 96, 120], signature: 201 }),
      locators: [{ name: 'Verse', time: 16 }, { name: 'Intro', time: 0 }],
    });
    summary = await readLiveSet(await project.writeSet('made-up-small.als', xml));
  });

  it('says which Live version wrote it', () => {
    expect(summary.version).toEqual({
      creator: 'Ableton Live 11.3.4', majorVersion: '5', minorVersion: '11.0_11300',
      live: { major: 11, minor: 3, patch: 4 }, supported: true,
    });
    expect(summary.warnings).toEqual([]);
  });

  it('reads the tempo with its changes, the time signature and the locators', () => {
    expect(summary.tempo).toEqual({ bpm: 96, changes: { points: 3, lowest: 96, highest: 120 }, points: [{ beat: 0, bpm: 96 }, { beat: 16, bpm: 96 }, { beat: 32, bpm: 120 }] });
    expect(summary.timeSignature).toEqual({ numerator: 4, denominator: 4, changes: false });
    expect(summary.locators).toEqual([{ name: 'Verse', time: 16 }, { name: 'Intro', time: 0 }]);
  });

  it('lists every track in order, with kind, name, group and colour', () => {
    expect(summary.tracks.map((t) => [t.kind, t.name, t.groupName, t.colorIndex])).toEqual([
      ['group', 'Drums', null, 25],
      ['audio', 'Kick', 'Drums', 8],
      ['audio', 'Room', null, 13],
      ['midi', 'Bass', null, 20],
      ['return', 'A-Reverb', null, 30],
      ['main', 'Master', null, 1],
    ]);
    expect(summary.tracks.map((t) => t.id)).toEqual([40, 41, 42, 43, 44, null]);
    expect(summary.totals.tracks).toEqual({ audio: 2, midi: 1, group: 1, return: 1, main: 1 });
  });

  it('counts Arrangement clips, Session View clips and take lanes', () => {
    const kick = summary.tracks[1]!;
    expect(kick.arrangementClips.map((c) => [c.name, c.start, c.end, c.warped, c.warpMarkers])).toEqual([
      ['kick take', 0, 16, true, 3],
      ['kick again', 16, 32, true, 2],
    ]);
    expect(kick.sessionClips.map((c) => c.name)).toEqual(['kick loop']);
    expect(kick.takeLanes.map((lane) => [lane.name, lane.clips.length])).toEqual([['Take 1', 1], ['Take 2', 0]]);
    expect(summary.totals.audioClips).toEqual({ arrangement: 3, session: 1, takeLanes: 1, warped: 2 });
  });

  it('counts MIDI clips without reading them', () => {
    const bass = summary.tracks[3]!;
    expect(bass.arrangementClips.map((c) => [c.kind, c.name, c.warped])).toEqual([['midi', '', null], ['midi', '', null]]);
    expect(bass.sessionClips).toHaveLength(1);
    expect(summary.totals.midiClips).toBe(3);
  });

  it('does not count the clips of a frozen track\'s rendering', () => {
    const room = summary.tracks[2]!;
    expect(room.frozen).toBe(true);
    expect(room.arrangementClips.map((c) => c.name)).toEqual(['room']);
    expect(summary.samples.map((s) => s.name)).not.toContain('rendered.wav');
  });

  it('says for each sample file whether it is there, missing or outside the project', () => {
    expect(summary.samples.map((s) => [s.name, s.status, s.clips])).toEqual([
      ['kick.wav', 'found', 3],
      ['gone.wav', 'missing', 1],
      ['room.wav', 'outside', 1],
    ]);
    expect(summary.totals.samples).toEqual({ found: 1, missing: 1, outside: 1, 'no-path': 0 });
    expect(summary.tracks[1]!.arrangementClips.map((c) => c.sample)).toEqual([0, 0]);
  });

  it('lists Ableton\'s devices, racks and Max for Live devices by element name', () => {
    expect(summary.tracks[1]!.devices.map((d) => [d.kind, d.element, d.depth])).toEqual([
      ['ableton', 'Eq8', 0],
      ['rack', 'AudioEffectGroupDevice', 0],
      ['ableton', 'Compressor2', 1],
      ['rack', 'AudioEffectGroupDevice', 1],
      ['ableton', 'Reverb', 2],
      ['max-for-live', 'MxDeviceAudioEffect', 0],
      ['plugin', 'PluginDevice', 0],
    ]);
    expect(summary.tracks[4]!.devices.map((d) => d.element)).toEqual(['Reverb']);
  });

  it('lists third-party plugins by name and format', () => {
    const plugins = summary.tracks.flatMap((t) => t.devices).filter((d) => d.kind === 'plugin').map((d) => d.plugin);
    expect(plugins).toEqual([
      { format: 'VST3', name: 'Made-Up Tape' },
      { format: 'VST2', name: 'Made-Up Synth' },
      { format: 'AU', name: 'Made-Up Unit' },
    ]);
  });

  it('skips nothing in a Set it knows', () => {
    expect(summary.skipped).toEqual([]);
  });
});

describe('other forms of a Set', () => {
  it('reads the main track of Live 12, which has another name', async () => {
    const xml = liveSet({ root: LIVE_12, tracks: [track({ name: 'One' })], main: mainTrack({ element: 'MainTrack', tempo: 133.5 }) });
    const summary = await readLiveSet(await project.writeSet('made-up-live-12.als', xml));
    expect(summary.version.live).toEqual({ major: 12, minor: 3, patch: 0 });
    expect(summary.version.supported).toBe(true);
    expect(summary.tracks.map((t) => [t.kind, t.element, t.name])).toEqual([['audio', 'AudioTrack', 'One'], ['main', 'MainTrack', 'Main']]);
    expect(summary.tempo).toEqual({ bpm: 133.5, changes: null, points: [] });
    expect(summary.warnings).toEqual([]);
    expect(summary.skipped).toEqual([]);
  });

  it('sees no tempo change in automation that holds one value', async () => {
    const summary = await readLiveSet(await project.writeSet('made-up-steady.als', liveSet({ main: mainTrack({ tempo: 120, tempoPoints: [120, 120] }) })));
    expect(summary.tempo.changes).toBeNull();
  });

  it('sees a change of time signature', async () => {
    const summary = await readLiveSet(await project.writeSet('made-up-signatures.als', liveSet({ main: mainTrack({ signature: 200, signaturePoints: [200, 201] }) })));
    expect(summary.timeSignature).toEqual({ numerator: 3, denominator: 4, changes: true });
  });

  it('uses the name the user gave when there is no effective name', async () => {
    const summary = await readLiveSet(await project.writeSet('made-up-user-name.als', liveSet({ tracks: [track({ userName: 'Named by hand' })] })));
    expect(summary.tracks[0]!.name).toBe('Named by hand');
  });

  it('says so when a track\'s group is not in the Set', async () => {
    const summary = await readLiveSet(await project.writeSet('made-up-lost-group.als', liveSet({ tracks: [track({ groupId: 99 })] })));
    expect(summary.tracks[0]).toMatchObject({ groupId: 99, groupName: null });
  });

  it('warns when there is no main track', async () => {
    const summary = await readLiveSet(await project.writeSet('made-up-no-main.als', liveSet({ main: '' })));
    expect(summary.tempo.bpm).toBeNull();
    expect(summary.timeSignature).toBeNull();
    expect(summary.warnings.join(' ')).toMatch(/No main track/);
  });

  it('resolves sample paths against a project folder given by the caller', async () => {
    await project.writeSample('another project/Samples/snare.wav');
    const xml = liveSet({ tracks: [track({ arrangement: [audioClip({ sample: { type: 3, relative: 'Samples/snare.wav' } })] })] });
    const file = await project.writeSet('made-up-moved.als', xml);
    expect((await readLiveSet(file)).samples[0]!.status).toBe('missing');
    expect((await readLiveSet(file, { projectFolder: join(project.folder, 'another project') })).samples[0]!.status).toBe('found');
  });
});

describe('elements the reader does not know', () => {
  it('skips and counts them, and reads the rest', async () => {
    const xml = liveSet({
      tracks: [
        track({
          name: 'Known', extra: '<FutureTrackThing><Name><EffectiveName Value="not the track\'s name"/></Name></FutureTrackThing>',
          arrangement: [
            audioClip({ name: 'known clip', extra: '<FutureClipThing Value="1"/>', sample: { type: 3, relative: 'Samples/a.wav', extra: '<FutureFileThing Value="1"/>' } }),
            '<FutureClip Time="4"><Name Value="not read"/></FutureClip>',
            audioClip({ name: 'second clip', extra: '<FutureClipThing Value="2"/>' }),
          ],
          devices: [device('PluginDevice', '<PluginDesc><FuturePluginInfo Id="0"><Name Value="not read"/></FuturePluginInfo></PluginDesc>'), device('FutureDevice')],
        }),
        '<FutureTrack Id="9"><Name><EffectiveName Value="not a track yet"/></Name></FutureTrack>',
        track({ element: 'MidiTrack', name: 'After the unknown track' }),
      ],
      extra: '<FutureSetThing><Tracks><AudioTrack Id="1"/></Tracks></FutureSetThing><FutureSetThing/>',
    }).replace('<LiveSet>', '<FutureRootThing><LiveSet/></FutureRootThing><LiveSet>');
    const summary = await readLiveSet(await project.writeSet('made-up-future.als', xml));

    expect(Object.fromEntries(summary.skipped.map((s) => [s.path, s.count]))).toEqual({
      'Ableton/FutureRootThing': 1,
      'LiveSet/FutureSetThing': 2,
      'Tracks/FutureTrack': 1,
      'AudioTrack/FutureTrackThing': 1,
      'AudioTrack/arrangement clips/FutureClip': 1,
      'AudioClip/FutureClipThing': 2,
      'FileRef/FutureFileThing': 1,
      'PluginDesc/FuturePluginInfo': 1,
    });
    expect(summary.tracks.map((t) => t.name)).toEqual(['Known', 'After the unknown track', 'Master']);
    expect(summary.tracks[0]!.arrangementClips.map((c) => c.name)).toEqual(['known clip', 'second clip']);
    expect(summary.samples.map((s) => s.name)).toEqual(['a.wav']);
    // A device the reader has never heard of is still a device: it is listed by its element name.
    expect(summary.tracks[0]!.devices.map((d) => [d.kind, d.element, d.plugin])).toEqual([
      ['plugin', 'PluginDevice', { format: 'unknown', name: null }],
      ['ableton', 'FutureDevice', null],
    ]);
  });
});

describe('a Live version the reader is not made for', () => {
  const root = (creator: string, minor: string): string => `MajorVersion="5" MinorVersion="${minor}" Creator="${creator}"`;

  it.each([
    ['Ableton Live 10.1.43', '10.0_377', 10],
    ['Ableton Live 13.0', '13.0_13000', 13],
  ])('tries %s anyway, and warns', async (creator, minor, major) => {
    const xml = liveSet({ root: root(creator, minor), tracks: [track({ name: 'Still read' })] });
    const summary = await readLiveSet(await project.writeSet(`made-up-live-${major}.als`, xml));
    expect(summary.version.live?.major).toBe(major);
    expect(summary.version.supported).toBe(false);
    expect(summary.warnings).toHaveLength(1);
    expect(summary.warnings[0]).toContain(`Written by Live ${major}.`);
    expect(summary.tracks[0]!.name).toBe('Still read');
  });

  it('falls back on MinorVersion when Creator says nothing', async () => {
    const summary = await readLiveSet(await project.writeSet('made-up-no-creator.als', liveSet({ root: 'MajorVersion="5" MinorVersion="12.0_12049"' })));
    expect(summary.version).toMatchObject({ creator: null, live: { major: 12, minor: 0, patch: null }, supported: true });
  });

  it('warns when the file does not say which version wrote it', async () => {
    const summary = await readLiveSet(await project.writeSet('made-up-no-version.als', liveSet({ root: 'Creator="Something else"' })));
    expect(summary.version).toMatchObject({ live: null, supported: false });
    expect(summary.warnings[0]).toMatch(/does not say which Live version/);
  });
});

describe('what an import needs of a Set', () => {
  let summary: LiveSetSummary;

  beforeAll(async () => {
    await project.writeSample('Samples/Recorded/kick.wav');
    await project.writeSample('Samples/Processed/Freeze/Freeze Keys.wav');
    const kick = { type: 3, relative: 'Samples/Recorded/kick.wav' };
    summary = await readLiveSet(await project.writeSet('made-up-detail.als', liveSet({
      tracks: [
        track({
          id: 1, name: 'Kick', volume: 0.5, pan: -0.25, on: false, sends: [0.1, 0.0003162], volumeAutomation: [1, 0.5],
          arrangement: [
            audioClip({ name: 'warped', start: 8, end: 16, warped: true, markerList: [{ seconds: 0, beats: 0 }, { seconds: 2.5, beats: 4 }], loop: { start: 1, end: 9, startRelative: 0.5, on: true }, pitch: -3, fine: 25, volume: 1.25, fadeIn: 0.5, warpMode: 4, frames: 96000, sample: kick }),
            audioClip({ name: 'plain', start: 16, end: 20, disabled: true, sample: kick }),
          ],
        }),
        // One value at every point: an envelope that changes nothing
        track({ id: 2, name: 'Still', volumeAutomation: [0.5, 0.5] }),
        track({ element: 'MidiTrack', id: 3, name: 'Keys', frozen: true, frozenClips: [audioClip({ name: 'rendered by Live', start: 0, end: 32, sample: { type: 3, relative: 'Samples/Processed/Freeze/Freeze Keys.wav' } })] }),
      ],
      main: mainTrack({ tempo: 100, tempoEvents: [{ time: -63072000, value: 100 }, { time: 8, value: 100 }, { time: 12, value: 140 }], volume: 0.8 }),
    })));
  });

  it('reads what of its file a clip plays, its warp markers, fades, pitch and level', () => {
    const [warped, plain] = summary.tracks[0]!.arrangementClips;
    expect(warped!.detail).toEqual({
      loop: { start: 1, end: 9, startRelative: 0.5, on: true },
      markers: [{ seconds: 0, beats: 0 }, { seconds: 2.5, beats: 4 }],
      fades: { inLength: 0.5, outLength: 0, on: true, defaultIn: false, defaultOut: true },
      pitchCoarse: -3, pitchFine: 25, volume: 1.25, disabled: false, warpMode: 4, sampleFrames: 96000, sampleRate: 48000,
    });
    expect(warped!.warpMarkers).toBe(2);
    expect(plain!.detail).toMatchObject({ loop: { start: 0, end: null, startRelative: null, on: false }, markers: [], disabled: true, sampleFrames: null });
  });

  it('reads the track\'s volume, pan, sends and whether it is switched off', () => {
    expect(summary.tracks[0]!.mixer).toEqual({ volume: 0.5, pan: -0.25, on: false, sends: [{ level: 0.1, active: true }, { level: 0.0003162, active: true }] });
    expect(summary.tracks[1]!.mixer).toEqual({ volume: 1, pan: 0, on: true, sends: [] });
    expect(summary.tracks.at(-1)!.mixer.volume).toBe(0.8);
  });

  it('counts the settings that are automated: an envelope with one value at every point changes nothing', () => {
    expect(summary.tracks[0]!.automation).toEqual({ settings: 1, volume: true, pan: false });
    expect(summary.tracks[1]!.automation).toEqual({ settings: 0, volume: false, pan: false });
  });

  it('reads the points of the tempo, with the first one at the start', () => {
    expect(summary.tempo.points).toEqual([{ beat: 0, bpm: 100 }, { beat: 8, bpm: 100 }, { beat: 12, bpm: 140 }]);
  });

  it('says where a found file is, and keeps what Live rendered for a frozen track apart', () => {
    expect(summary.samples.map((sample) => [sample.name, sample.status, sample.path === null])).toEqual([['kick.wav', 'found', false]]);
    expect(summary.samples[0]!.path!.replaceAll('\\', '/')).toMatch(/Samples\/Recorded\/kick\.wav$/);
    const keys = summary.tracks[2]!;
    expect(keys.frozenClips.map((clip) => [clip.name, clip.start, clip.end, clip.sample])).toEqual([['rendered by Live', 0, 32, 0]]);
    expect(summary.frozenSamples.map((sample) => [sample.name, sample.status, sample.clips])).toEqual([['Freeze Keys.wav', 'found', 1]]);
    expect(summary.totals.audioClips.arrangement).toBe(2);
  });
});

describe('the time signature as Live stores it', () => {
  // Only 201 has been seen in a real Set. The rest follows the rule in known.ts.
  it.each([
    [201, 4, 4], [200, 3, 4], [302, 6, 8], [105, 7, 2], [0, 1, 1],
  ])('%i is %i/%i', (value, numerator, denominator) => {
    expect(timeSignature(value)).toEqual({ numerator, denominator });
  });

  it('gives nothing for a value outside the rule', () => {
    expect(timeSignature(-1)).toBeNull();
    expect(timeSignature(201.5)).toBeNull();
    expect(timeSignature(99 * 8)).toBeNull();
  });

  it('warns when a Set holds such a value', async () => {
    const summary = await readLiveSet(await project.writeSet('made-up-odd-signature.als', liveSet({ main: mainTrack({ signature: 5000 }) })));
    expect(summary.timeSignature).toBeNull();
    expect(summary.warnings.join(' ')).toMatch(/time signature is stored as 5000/);
  });
});
