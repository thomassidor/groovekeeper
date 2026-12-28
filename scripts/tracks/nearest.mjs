// The rule for a track colour that comes from outside, such as an Ableton Live
// Set: it becomes the nearest of the twelve track colours, and a grey becomes
// the neutral. Groovekeeper never shows a colour that is not a token.
//
// "Nearest" is measured in OKLab with lightness counted half, so a dark blue
// becomes a blue and not a brown of the same darkness: hue says more about
// what the user meant by a colour than brightness does.
//
//   node scripts/tracks/nearest.mjs '#3366FF' ...
import { tokens } from '../../packages/design/build.mjs';
import { oklab } from '../lib/color.mjs';

// Below this chroma a colour has no hue worth keeping, and becomes the neutral.
export const GREY_CHROMA = 0.035;
export const LIGHTNESS_WEIGHT = 0.5;

export function nearest(hex) {
  const [L, a, b] = oklab(hex);
  if (Math.hypot(a, b) < GREY_CHROMA) return 'neutral';
  let best = { d: Infinity };
  for (const [key, colour] of Object.entries(tokens.color.track)) {
    if (key === 'neutral') continue;
    const [l2, a2, b2] = oklab(colour);
    const d = Math.hypot((L - l2) * LIGHTNESS_WEIGHT, a - a2, b - b2);
    if (d < best.d) best = { d, key };
  }
  return best.key;
}

if (process.argv[1]?.endsWith('nearest.mjs')) for (const hex of process.argv.slice(2)) console.log(`${hex} becomes track.${nearest(hex)} ${tokens.color.track[nearest(hex)]}`);
