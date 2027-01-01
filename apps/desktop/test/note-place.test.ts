// Where a note for the AI is, in words: a place, a whole section, a range of bars; on a track or on the song.
import { describe, expect, test } from 'vitest';
import { barsBetween, placeWords } from '../src/window/timeline/note.ts';

// Four beats a bar at 120 a minute: a bar is two seconds. Intro bars 1 to 8, Verse 9 to 16, Chorus 17 to 24.
const song = {
  beatsPerBar: 4,
  lengthBeats: 96,
  sections: [
    { name: 'Intro', startBeat: 0, lengthBeats: 32 },
    { name: 'Verse', startBeat: 32, lengthBeats: 32 },
    { name: 'Chorus', startBeat: 64, lengthBeats: 32 },
  ],
  tempo: { secondsAt: (beat: number) => beat / 2 },
};

describe('where a note for the AI is', () => {
  test('a place: its bar, its time, its section, and the track if it is on one', () => {
    expect(placeWords(song, { beat: 32.5, toBeat: null }, 'Kick')).toBe('At bar 9 (0:16, Verse), on "Kick"');
    expect(placeWords(song, { beat: 0, toBeat: null }, null)).toBe('At bar 1 (0:00, Intro)');
    expect(placeWords({ ...song, sections: [] }, { beat: 70, toBeat: null }, null)).toBe('At bar 18 (0:35)');
  });

  test('a whole section: on a track, or of the song', () => {
    expect(placeWords(song, { beat: 64, toBeat: 96 }, 'Guitar')).toBe('On "Guitar", in Chorus (bars 17 to 24)');
    expect(placeWords(song, { beat: 32, toBeat: 64 }, null)).toBe('In Verse (bars 9 to 16)');
  });

  test('a range of bars: within a section, over several, of one bar, and where there is no section', () => {
    expect(placeWords(song, { beat: 64, toBeat: 80 }, 'Guitar')).toBe('On "Guitar", bars 17 to 20 (Chorus)');
    expect(placeWords(song, { beat: 56, toBeat: 72 }, 'Guitar')).toBe('On "Guitar", bars 15 to 18 (Verse to Chorus)');
    expect(placeWords(song, { beat: 0, toBeat: 96 }, 'Bass')).toBe('On "Bass", bars 1 to 24 (Intro to Chorus)');
    expect(placeWords(song, { beat: 36, toBeat: 40 }, 'Voice')).toBe('On "Voice", bar 10 (Verse)');
    expect(placeWords({ ...song, sections: [] }, { beat: 36, toBeat: 44 }, 'Voice')).toBe('On "Voice", bars 10 to 11');
    expect(placeWords(song, { beat: 36, toBeat: 44 }, null)).toBe('Bars 10 to 11 (Verse)');
  });

  test('a drag covers whole bars: at least one, whichever way it went, and not beyond the song', () => {
    expect(barsBetween(song, 33, 34)).toEqual({ beat: 32, toBeat: 36 });
    expect(barsBetween(song, 41.5, 33)).toEqual({ beat: 32, toBeat: 44 });
    expect(barsBetween(song, 32, 40)).toEqual({ beat: 32, toBeat: 40 });
    expect(barsBetween(song, 90, 200)).toEqual({ beat: 88, toBeat: 96 });
    expect(barsBetween(song, -5, 2)).toEqual({ beat: 0, toBeat: 4 });
  });
});
