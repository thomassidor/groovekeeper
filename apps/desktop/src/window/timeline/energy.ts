// The energy line: how loud the whole song is, bar by bar, as the band under the sections shows it. From what the
// engine measured of the mix (its `bars`, in LUFS) to places in the band, from 0 at its foot to 1 at its top. By
// itself, so that it can be tested without a window.
import type { TimelineEnergy } from '../../../../../packages/design/src/timeline/scene.ts';
import type { Analysis } from '../../../../../packages/protocol/src/generated.ts';
import { loudness } from '../words.ts';

// The band is a couple of dozen pixels high. How many LU it spans follows the song: from its loudest bar down to
// its quietest one that sounds, so that the whole band is used. Never less than 9 LU, or a song that is flat would
// be drawn as one with hills; never more than 24, or a quiet intro would press everything else against the top.
const leastSpan = 9;
const mostSpan = 24;

type Bars = NonNullable<Analysis['bars']>;

// Each bar from the song's first, whatever the measurement's first bar was
const fromTheStart = (bars: Bars): Array<number | null> => [...Array.from({ length: Math.max(0, bars.first - 1) }, () => null), ...bars.lufs];

/**
 * What the band shows. `now`: the mix as it is. `before`: the mix where the AI's stage began, or null when the AI
 * is at no stage. Both are drawn on one scale: what is read off the band is how the two differ. null: nothing is
 * measured yet.
 */
export function energyOf(now: Analysis | null, before: Analysis | null, changing: boolean): Pick<TimelineEnergy, 'bars' | 'before' | 'changing'> | null {
  if (!now?.bars) return null;
  const bars = fromTheStart(now.bars);
  const was = before?.bars ? fromTheStart(before.bars) : null;
  const sounding = [...bars, ...(was ?? [])].filter((lufs): lufs is number => lufs !== null);
  if (sounding.length === 0) return { bars: bars.map(() => null), before: null, changing };
  const top = Math.max(...sounding);
  const span = Math.max(leastSpan, Math.min(mostSpan, top - Math.min(...sounding)));
  const place = (lufs: number | null): number | null => (lufs === null ? null : Math.max(0, Math.min(1, 1 - (top - lufs) / span)));
  // The same line twice says nothing: "before" is drawn only where the song has changed since
  const same = !!was && was.length === bars.length && was.every((lufs, i) => lufs === bars[i]);
  return { bars: bars.map(place), before: was && !same ? was.map(place) : null, changing };
}

/** How loud a section is, in words: its integrated loudness. null: it was not measured, or nothing sounds in it. */
export function sectionLoudness(now: Analysis | null, sectionId: string): string | null {
  const lufs = now?.sections.find((section) => section.sectionId === sectionId)?.integratedLufs;
  return lufs === null || lufs === undefined ? null : loudness(lufs);
}
