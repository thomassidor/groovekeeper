// The words of the pages into a project and out of it (src/window/pages/words.ts): an import report as three lists,
// lengths, sizes and days.
import { describe, expect, test } from 'vitest';
import type { ReportItem } from '../../../packages/protocol/src/index.ts';
import { MOST_LINES, clock, opened, reportLines, roleWord, wavSize } from '../src/window/pages/words.ts';

const item = (kind: string, name: string, note = ''): ReportItem => ({ kind, name, note });

describe('an import report as the page shows it', () => {
  test('what was carried over is counted by kind, in the order the kinds came', () => {
    const { kept } = reportLines({
      carriedOver: [item('tempo', '', '100 BPM, in 4/4'), item('track', 'Clicks', 'audio'), item('track', 'Strum', 'audio'), item('clip', 'Clicks \u203a one'), item('section', 'Intro', 'Bar 1'), item('track', 'Echo', 'a return')],
      changed: [],
      leftOut: [],
    });
    expect(kept).toEqual([
      { text: 'Tempo: 100 BPM, in 4/4' },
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
    expect(out.at(-1)).toEqual({ text: 'And 41 more things that were left out' });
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
