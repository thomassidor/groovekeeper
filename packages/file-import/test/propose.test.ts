// Made-up folders in, the proposed table out.
import { describe, expect, test } from 'vitest';
import { propose, table } from '../src/index.ts';

const rows = (paths: string[]): string[] => table(propose(paths)).map((row) => `${row.path} -> ${row.part} [${row.role}] / ${row.variant}${row.set ? ` {${row.set}}` : ''}`);

describe('parts and variants from folders and names', () => {
  test('the two examples of SPEC section 4', () => {
    expect(rows(['drums/verse-tight.wav', 'bass_02.wav'])).toEqual(['bass_02.wav -> bass [bass] / 02', 'drums/verse-tight.wav -> drums [drums] / verse-tight']);
  });

  test('a folder for each part, a file for each variant', () => {
    const proposal = propose(['drums/verse-tight.wav', 'drums/verse-loose.wav', 'drums/chorus.wav', 'bass/di.wav', 'bass/amp.wav', 'Lead Vocal/take 1.wav', 'Lead Vocal/take 2.wav']);
    expect(proposal.parts.map((part) => [part.name, part.role, part.variants.map((variant) => variant.name)])).toEqual([
      ['bass', 'bass', ['amp', 'di']],
      ['drums', 'drums', ['chorus', 'verse-loose', 'verse-tight']],
      ['Lead Vocal', 'vocals', ['take 1', 'take 2']],
    ]);
    expect(proposal.sets).toEqual([]);
    expect(proposal.questions).toEqual([]);
    expect(proposal.skipped).toEqual([]);
  });

  test('stems in one folder: the name says the part, and each has one variant', () => {
    expect(rows(['stems/Bass.wav', 'stems/Drums.wav', 'stems/Lead Vox.wav', 'stems/Gtr.wav', 'stems/Keys.wav'])).toEqual([
      'stems/Bass.wav -> Bass [bass] / Bass',
      'stems/Drums.wav -> Drums [drums] / Drums',
      'stems/Gtr.wav -> Gtr [guitar] / Gtr',
      'stems/Keys.wav -> Keys [keys] / Keys',
      'stems/Lead Vox.wav -> Lead Vox [vocals] / Lead Vox',
    ]);
  });

  test('what comes after the name says which one', () => {
    expect(rows(['bass_01.wav', 'bass_02.wav', 'LeadVox take3.flac', 'LeadVox take4.flac', 'gtr-clean-chorus.aif'])).toEqual([
      'bass_01.wav -> bass [bass] / 01',
      'bass_02.wav -> bass [bass] / 02',
      'gtr-clean-chorus.aif -> gtr [guitar] / clean chorus',
      'LeadVox take3.flac -> Lead Vox [vocals] / take 3',
      'LeadVox take4.flac -> Lead Vox [vocals] / take 4',
    ]);
  });

  test('a number in front is the order of an export, not a name', () => {
    expect(rows(['01 Kick.wav', '02 Snare.wav', '10 Bass.wav']).map((row) => row.split(' -> ')[1])).toEqual(['Kick [kick] / Kick {drums}', 'Snare [snare] / Snare {drums}', 'Bass [bass] / Bass']);
  });

  test('when two roles are named, the stronger one counts', () => {
    const roleOf = (name: string): string => propose([`${name}.wav`]).parts[0]!.role;
    expect(roleOf('Bass Guitar')).toBe('bass');
    expect(roleOf('Lead Vox')).toBe('vocals');
    expect(roleOf('Backing Vocals')).toBe('backing vocals');
    expect(roleOf('Bass Drum')).toBe('kick');
    expect(roleOf('Hi Hat')).toBe('hi-hat');
    expect(roleOf('Synth Bass')).toBe('bass');
    expect(roleOf('Lead')).toBe('synth');
    expect(roleOf('Sub')).toBe('bass');
  });

  test('folders that every file shares, and folders that only hold files, say nothing', () => {
    expect(rows(['My Song/Bounces/Audio/bass_02.wav', 'My Song/Bounces/Audio/drums/a.wav']).map((row) => row.split(' -> ')[1])).toEqual(['bass [bass] / 02', 'drums [drums] / a']);
    expect(rows(['C:\\Music\\Song\\drums\\a.wav', 'C:\\Music\\Song\\drums\\b.wav']).map((row) => row.split(' -> ')[1])).toEqual(['drums [drums] / a', 'drums [drums] / b']);
  });

  test('the microphones of one drum take are parts of their own, linked as a set', () => {
    const proposal = propose([
      'drums/take 1/kick.wav', 'drums/take 1/snare.wav', 'drums/take 1/oh.wav',
      'drums/take 2/kick.wav', 'drums/take 2/snare.wav', 'drums/take 2/oh.wav',
      'bass.wav',
    ]);
    expect(proposal.parts.map((part) => [part.name, part.role, part.variants.map((variant) => `${variant.name} {${variant.set}}`)])).toEqual([
      ['bass', 'bass', ['bass {null}']],
      ['kick', 'kick', ['take 1 {take 1}', 'take 2 {take 2}']],
      ['oh', 'overheads', ['take 1 {take 1}', 'take 2 {take 2}']],
      ['snare', 'snare', ['take 1 {take 1}', 'take 2 {take 2}']],
    ]);
    expect(proposal.sets).toEqual([
      { name: 'take 1', paths: ['drums/take 1/kick.wav', 'drums/take 1/oh.wav', 'drums/take 1/snare.wav'] },
      { name: 'take 2', paths: ['drums/take 2/kick.wav', 'drums/take 2/oh.wav', 'drums/take 2/snare.wav'] },
    ]);
  });

  test('the same by name alone, and a kit without takes is one set', () => {
    expect(propose(['kick_take1.wav', 'snare_take1.wav', 'kick_take2.wav', 'snare_take2.wav']).sets).toEqual([
      { name: 'take 1', paths: ['kick_take1.wav', 'snare_take1.wav'] },
      { name: 'take 2', paths: ['kick_take2.wav', 'snare_take2.wav'] },
    ]);
    expect(propose(['drums/kick.wav', 'drums/snare.wav', 'drums/room.wav', 'drums/loop.wav']).sets).toEqual([{ name: 'drums', paths: ['drums/kick.wav', 'drums/room.wav', 'drums/snare.wav'] }]);
    // One microphone alone is no set, and neither are two takes of one microphone
    expect(propose(['kick.wav', 'bass.wav']).sets).toEqual([]);
    expect(propose(['kick a.wav', 'kick b.wav']).sets).toEqual([]);
  });

  test('when nothing says what it is, the role is unknown and the user is asked', () => {
    const proposal = propose(['Audio 1.wav', 'Audio 2.wav', 'idea.wav', 'Song ideas/first.wav', 'Song ideas/second.wav', 'bass.wav']);
    expect(table(proposal).map((row) => `${row.part} [${row.role}] / ${row.variant}`)).toEqual([
      'Audio [unknown] / 1',
      'Audio [unknown] / 2',
      'bass [bass] / bass',
      'idea [unknown] / idea',
      'Song ideas [unknown] / first',
      'Song ideas [unknown] / second',
    ]);
    expect(proposal.questions).toEqual([
      'What is "Audio"? The names of its 2 files do not say.',
      'What is "idea"? Its file name does not say.',
      'What is "Song ideas"? The names of its 2 files do not say.',
    ]);
  });

  test('files that are not audio are named with the reason, and the ones nobody put there are passed over', () => {
    const proposal = propose(['bass.wav', 'notes.txt', 'cover.JPG', 'README', 'song.m4a', '.DS_Store', 'drums/._kick.wav', 'bass.wav.asd', 'Thumbs.db', 'vox.WAV', 'vox.Mp3']);
    expect(proposal.parts.map((part) => [part.name, part.variants.map((variant) => variant.path)])).toEqual([
      ['bass', ['bass.wav']],
      ['vox', ['vox.Mp3', 'vox.WAV']],
    ]);
    expect(proposal.skipped.map((file) => file.path)).toEqual(['cover.JPG', 'notes.txt', 'README', 'song.m4a']);
    expect(proposal.skipped[0]!.why).toContain('.jpg is not a kind of audio file');
    expect(proposal.skipped[2]!.why).toContain('no ending');
    // Two files that would be the same variant of the same part are told apart
    expect(proposal.parts[1]!.variants.map((variant) => variant.name)).toEqual(['vox', 'vox 2']);
  });

  test('the order does not depend on the order the files came in, and numbers sort as numbers', () => {
    const paths = ['bass_10.wav', 'bass_2.wav', 'bass_1.wav', 'drums/b.wav', 'drums/a.wav'];
    expect(propose(paths)).toEqual(propose([...paths].reverse()));
    expect(propose(paths).parts[0]!.variants.map((variant) => variant.name)).toEqual(['1', '2', '10']);
  });

  test('nothing in, nothing out', () => {
    expect(propose([])).toEqual({ parts: [], sets: [], skipped: [], questions: [] });
  });
});
