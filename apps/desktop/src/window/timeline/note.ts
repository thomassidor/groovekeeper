// Where a note for the AI is: a place in the song (a bar), or a stretch of it (a section, a range of bars), and
// the track it is about, if it is about one. Said in words in front of the note, so that the AI knows where.
import { duration } from '../words.ts';

export interface NoteAt {
  /** Where it is, or where the stretch begins, in beats. */
  beat: number;
  /** Where the stretch ends, in beats. null: the note is at a place, not over a stretch. */
  toBeat: number | null;
  trackId: string | null;
}

interface SongOf {
  beatsPerBar: number;
  lengthBeats: number;
  sections: ReadonlyArray<{ name: string; startBeat: number; lengthBeats: number }>;
  tempo: { secondsAt(beat: number): number };
}

const close = 1e-6;

/** The whole bars that a drag from one beat to another covers: at least one, and within the song. */
export function barsBetween(song: Pick<SongOf, 'beatsPerBar' | 'lengthBeats'>, a: number, b: number): { beat: number; toBeat: number } {
  const bar = song.beatsPerBar;
  const from = Math.max(0, Math.floor(Math.min(a, b) / bar + close) * bar);
  const to = Math.min(Math.max(song.lengthBeats, from + bar), Math.max(from + bar, Math.ceil(Math.max(a, b) / bar - close) * bar));
  return { beat: from, toBeat: to };
}

/**
 * The place in words, as they stand in front of the note: `At bar 9 (0:18, Verse 1), on "Kick"` for a place,
 * `On "Guitar", in Chorus 2 (bars 49 to 56)` for a whole section on a track, `On "Guitar", bars 49 to 52 (Chorus 2)`
 * for a part of one, `In Chorus 2 (bars 49 to 56)` for a section of the whole song.
 */
export function placeWords(song: SongOf, at: { beat: number; toBeat: number | null }, track: string | null): string {
  const barOf = (beat: number): number => Math.floor(beat / song.beatsPerBar + close) + 1;
  if (at.toBeat === null) {
    const section = song.sections.find((one) => at.beat >= one.startBeat - close && at.beat < one.startBeat + one.lengthBeats - close);
    return `At bar ${barOf(at.beat)} (${duration(song.tempo.secondsAt(at.beat))}${section ? `, ${section.name}` : ''})${track ? `, on "${track}"` : ''}`;
  }
  const to = at.toBeat;
  const first = barOf(at.beat);
  // The bar the stretch ends in: one that it ends at the very start of is not in it
  const last = Math.max(first, Math.ceil(to / song.beatsPerBar - close));
  const bars = first === last ? `bar ${first}` : `bars ${first} to ${last}`;
  const inside = song.sections.filter((one) => one.startBeat < to - close && one.startBeat + one.lengthBeats > at.beat + close);
  const whole = inside.length === 1 && Math.abs(inside[0]!.startBeat - at.beat) < 2 * close && Math.abs(inside[0]!.startBeat + inside[0]!.lengthBeats - to) < 2 * close;
  const where = whole ? `in ${inside[0]!.name} (${bars})` : inside.length === 0 ? bars : inside.length === 1 ? `${bars} (${inside[0]!.name})` : `${bars} (${inside[0]!.name} to ${inside.at(-1)!.name})`;
  return track ? `On "${track}", ${where}` : `${where[0]!.toUpperCase()}${where.slice(1)}`;
}
