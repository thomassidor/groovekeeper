// Which of the design's track colours a track is shown in. A project keeps a colour as "#rrggbb", or none. The
// window never shows a colour that is not a token (docs/design.md, "Track colours"): a colour becomes the nearest
// of the twelve, a grey becomes the neutral, and a track without a colour is neutral too.
//
// The rule is the one of scripts/tracks/nearest.mjs, which a page can't load (it reads the tokens from the disk):
// "nearest" is the distance in OKLab with lightness counted half, so a dark blue becomes a blue. A test holds the
// two against each other.
import { oklab } from '../../../scripts/lib/color.mjs';
import tokens from '../tokens.json' with { type: 'json' };

// Below this chroma a colour has no hue worth keeping
const greyChroma = 0.035;
const lightnessWeight = 0.5;

const twelve = Object.entries(tokens.color.track)
  .filter(([name]) => name !== 'neutral')
  .map(([name, colour]) => ({ name, lab: oklab(colour.value) }));

const known = new Map<string, string>();

/** The name of a track colour, "01" to "12" or "neutral", for a colour of a project. */
export function trackColour(colour: string | null): string {
  if (colour === null) return 'neutral';
  const before = known.get(colour);
  if (before) return before;

  const [L, a, b] = oklab(colour);
  let name = 'neutral';
  if (Math.hypot(a, b) >= greyChroma) {
    let least = Infinity;
    for (const one of twelve) {
      const distance = Math.hypot((L - one.lab[0]) * lightnessWeight, a - one.lab[1], b - one.lab[2]);
      if (distance < least) {
        least = distance;
        name = one.name;
      }
    }
  }
  known.set(colour, name);
  return name;
}

// A track that has no colour of its own is shown in the colour of what it is: everything of the drum kit one
// colour, the bass another (docs/design.md, "Track colours"). The roles are the ones the import knows
// (packages/file-import/src/roles.ts); a test holds the two lists against each other.
const ofRole: Record<string, string> = {
  kick: '02', snare: '02', 'hi-hat': '02', toms: '02', overheads: '02', room: '02', drums: '02',
  percussion: '03',
  bass: '05',
  guitar: '08',
  keys: '10',
  synth: '09',
  strings: '06',
  brass: '04',
  fx: '07',
  vocals: '11',
  'backing vocals': '01',
};
// For what no name tells: far apart from each other, the ones the roles use least first
const spare = ['12', '07', '04', '09', '06', '03', '10', '01', '05', '08', '11', '02'];

/** The name of the track colour for something that is this in the song, or null if the role is not one with a colour. */
export function roleColour(role: string): string | null {
  return ofRole[role] ?? null;
}

/** The name of the track colour for the nth track of which nothing is known, counted from 0. */
export function spareColour(nth: number): string {
  return spare[nth % spare.length]!;
}
