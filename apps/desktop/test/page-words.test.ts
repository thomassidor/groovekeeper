// The words of the pages into a project and out of it (src/window/pages/words.ts): an import report as three lists,
// lengths, sizes and days.
import { describe, expect, test } from 'vitest';
import type { ReportItem } from '../../../packages/protocol/src/index.ts';
import { MOST_LINES, bufferTime, clock, opened, rateWords, reportLines, roleWord, scanLine, settingsOf, soundLength, soundsLine, wavSize } from '../src/window/pages/words.ts';

const item = (kind: string, name: string, note = ''): ReportItem => ({ kind, name, note });

describe('an import report as the page shows it', () => {
  test('what was carried over is counted by kind, in the order the kinds came', () => {
    const { kept } = reportLines({
      carriedOver: [item('tempo', '', '100 bpm, in 4/4'), item('track', 'Clicks', 'audio'), item('track', 'Strum', 'audio'), item('clip', 'Clicks \u203a one'), item('section', 'Intro', 'Bar 1'), item('track', 'Echo', 'a return')],
      changed: [],
      leftOut: [],
    });
    expect(kept).toEqual([
      { text: 'Tempo: 100 bpm, in 4/4' },
      { text: '3 tracks', more: 'Clicks, Strum, Echo' },
      { text: 'Clip: Clicks \u203a one' },
      { text: 'Section: Intro', more: 'Bar 1' },
    ]);
  });

  test('a long list of names ends in how many more there are', () => {
    const { kept } = reportLines({ carriedOver: Array.from({ length: 9 }, (_, i) => item('clip', `c${i + 1}`)), changed: [], leftOut: [] });
    expect(kept).toEqual([{ text: '9 clips', more: 'c1, c2, c3, c4, c5, c6 and 3 more' }]);
  });

  test('what was changed and what was left out is said thing by thing, with why', () => {
    const { changed, out } = reportLines({
      carriedOver: [],
      changed: [item('track', 'Warped', 'Stretched here: it sounds slightly different.')],
      leftOut: [item('track', 'Shaker', 'A MIDI track.'), item('colours', '', 'Not carried over yet.'), item('file', 'notes.txt', '')],
    });
    expect(changed).toEqual([{ text: 'Warped', more: 'Stretched here: it sounds slightly different.' }]);
    expect(out).toEqual([{ text: 'Shaker', more: 'A MIDI track.' }, { text: 'Colours', more: 'Not carried over yet.' }, { text: 'notes.txt' }]);
  });

  test('a list longer than the page shows ends in a count of the rest', () => {
    const { out, changed } = reportLines({ carriedOver: [], changed: Array.from({ length: MOST_LINES }, (_, i) => item('clip', `c${i}`)), leftOut: Array.from({ length: MOST_LINES + 40 }, (_, i) => item('file', `f${i}`)) });
    expect(changed).toHaveLength(MOST_LINES);
    expect(out).toHaveLength(MOST_LINES);
    expect(out.at(-1)).toEqual({ text: 'And 41 more left out' });
    expect(out.at(-2)).toEqual({ text: `f${MOST_LINES - 2}` });
  });
});

test('a length reads as minutes and seconds', () => {
  expect(clock(0)).toBe('0:00');
  expect(clock(19.6)).toBe('0:20');
  expect(clock(212)).toBe('3:32');
  expect(clock(-3)).toBe('0:00');
});

test('the size of a stereo WAV file', () => {
  expect(wavSize(20, 48000, 16)).toBe('3.8 MB');
  expect(wavSize(20, 48000, 24)).toBe('5.8 MB');
  expect(wavSize(212, 48000, 24)).toBe('61 MB');
  expect(wavSize(212, 96000, 32)).toBe('163 MB');
});

test('when a project was last open: the time today, the day before that, the year if it was another', () => {
  const now = new Date(2026, 11, 29, 16, 5);
  expect(opened(new Date(2026, 11, 29, 9, 7).toISOString(), now)).toBe('today 09:07');
  expect(opened(new Date(2026, 11, 21, 9, 7).toISOString(), now)).toBe('21 Dec');
  expect(opened(new Date(2025, 2, 3, 9, 7).toISOString(), now)).toBe('3 Mar 2025');
  expect(opened('no date', now)).toBe('');
});

test('a role reads with a capital', () => {
  expect(roleWord('backing vocals')).toBe('Backing vocals');
});

test('what is said of a scan for plugins, and of a plugin\u2019s settings', () => {
  const none = { looked: 0, found: 0, blocked: 0, skipped: 0, message: null };
  expect(scanLine({ state: 'idle', ...none }, null)).toBe('The system\u2019s VST3 folders are searched. Each plugin is tested separately first.');
  expect(scanLine({ state: 'idle', ...none }, 1)).toBe('1 place is searched, as GK_PLUGIN_FOLDERS says. Each plugin is tested separately first.');
  expect(scanLine({ state: 'idle', ...none }, 3)).toMatch(/^3 places are searched/);
  expect(scanLine({ state: 'running', ...none, looked: 12, found: 9 }, null)).toBe('Scanning: looked at 12 files \u00b7 found 9 plugins so far.');
  expect(scanLine({ state: 'done', looked: 1, found: 1, blocked: 0, skipped: 0, message: null }, null)).toBe('Looked at 1 file \u00b7 found 1 plugin.');
  expect(scanLine({ state: 'done', looked: 40, found: 37, blocked: 2, skipped: 1, message: 'One folder could not be read.' }, null)).toBe('Looked at 40 files \u00b7 found 37 plugins \u00b7 2 blocked \u00b7 1 skipped, blocked before. One folder could not be read.');
  expect(scanLine({ state: 'stopped', ...none, looked: 3, found: 2 }, null)).toBe('Stopped. Looked at 3 files \u00b7 found 2 plugins. What was found is saved.');
  expect(scanLine({ state: 'failed', ...none, message: 'The scanner did not start.' }, null)).toBe('The scan could not finish. The scanner did not start.');

  expect(settingsOf({ settings: 31, shown: null })).toBe('31 settings');
  expect(settingsOf({ settings: 1, shown: null })).toBe('1 setting');
  expect(settingsOf({ settings: 31, shown: 9 })).toBe('9 of 31 settings');
});

test('a sample rate and a buffer in words', () => {
  expect(rateWords(44100)).toBe('44.1 kHz');
  expect(rateWords(48000)).toBe('48 kHz');
  expect(rateWords(88200)).toBe('88.2 kHz');
  expect(bufferTime(256, 48000)).toBe('5.3 ms');
  expect(bufferTime(480, 48000)).toBe('10.0 ms');
});

test('the sample folder in a line: none chosen, a scan under way, and what was found', () => {
  const counts = { riser: 0, downer: 0, impact: 0, sweep: 0, other: 0 };
  const none = { folder: null, scanning: null, counts, unread: 0, more: false };
  expect(soundsLine(none)).toBe('No folder chosen.');
  expect(soundsLine({ ...none, folder: 'a folder', scanning: { done: 0, of: 0 } })).toBe('Looking for sounds.');
  expect(soundsLine({ ...none, folder: 'a folder', scanning: { done: 11, of: 40 } })).toBe('Measuring 12 of 40. No sound is played.');
  expect(soundsLine({ ...none, folder: 'a folder' })).toBe('No sounds found in it.');
  expect(soundsLine({ ...none, folder: 'a folder', unread: 2 })).toBe('No sound in it could be read (2 tried).');
  expect(soundsLine({ ...none, folder: 'a folder', counts: { riser: 38, downer: 1, impact: 51, sweep: 0, other: 302 } })).toBe('392 sounds: 38 risers, 1 downer, 51 impacts, 302 others.');
  expect(soundsLine({ ...none, folder: 'a folder', counts: { ...counts, impact: 1 }, unread: 3, more: true })).toBe('1 sound: 1 impact. 3 could not be read. The folder holds more: the first 5000 by name were taken.');
  expect([soundLength(0.42), soundLength(9.96), soundLength(12.4)]).toEqual(['0.4 s', '10.0 s', '12 s']);
});
