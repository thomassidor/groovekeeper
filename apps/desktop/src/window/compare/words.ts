// What the comparison says in words, apart from the page so that it can be tested without a window.
import type { Comparing } from '../../../../../packages/protocol/src/generated.ts';
import { number } from '../words.ts';

const dot = ' \u00b7 ';

/** What the line at the top says of the two levels. */
export function matchWords(comparing: Comparing, progress: number | null): { text: string; warn: boolean } {
  if (!comparing.ready) return { text: `Making both versions${progress === null ? '' : `${dot}${Math.round(progress * 100)} %`}`, warn: false };
  if (!comparing.matched) return { text: `Not matched${dot}one of them is silent`, warn: true };
  const quieter = turnedDown(comparing.a.gainDb) ? 'A' : turnedDown(comparing.b.gainDb) ? 'B' : null;
  if (!quieter) return { text: `Matched loudness${dot}both are equally loud`, warn: false };
  return { text: `Matched loudness${dot}${quieter} played ${number(-(quieter === 'A' ? comparing.a : comparing.b).gainDb)} dB quieter`, warn: false };
}

/** Is a side turned down by something that can be written? Less than a twentieth of a dB would read "0.0 dB". */
export const turnedDown = (gainDb: number): boolean => gainDb <= -0.05;
