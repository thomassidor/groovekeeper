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
