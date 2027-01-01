// Checks that the track colours can be told apart, by normal vision and under the
// three kinds of colour blindness, and that none of them can be taken for the signal.
// Distances are in OKLab; about 0.02 is the smallest difference that can be seen.
//
//   node scripts/check-tracks.mjs [--all]
import { tokens } from '../packages/design/build.mjs';
import { difference, oklab, simulate, visions } from './lib/color.mjs';
import { nearest } from './tracks/nearest.mjs';

// Smallest distance allowed between two track colours, by kind of vision.
export const LIMITS = { normal: 0.09, protanopia: 0.05, deuteranopia: 0.05, tritanopia: 0.05 };
// Smallest distance allowed between a track colour and the signal or a status colour.
export const SIGNAL_LIMIT = 0.08;

export function report() {
  const track = Object.entries(tokens.color.track);
  const others = [['signal', tokens.color.signal.default], ['accent', tokens.color.accent.default], ...Object.entries(tokens.color.status).map(([k, x]) => [`status.${k}`, x])];
  const rows = [];
  for (const vision of visions) {
    let closest = { d: Infinity };
    for (let i = 0; i < track.length; i++)
      for (let j = i + 1; j < track.length; j++) {
        const d = difference(simulate(track[i][1], vision), simulate(track[j][1], vision));
        if (d < closest.d) closest = { d, pair: `track.${track[i][0]} and track.${track[j][0]}` };
      }
    rows.push({ vision, what: 'track colours', ...closest, min: LIMITS[vision] });
    let near = { d: Infinity };
    for (const [name, hex] of track) {
      const d = difference(simulate(hex, vision), simulate(tokens.color.signal.default, vision));
      if (d < near.d) near = { d, pair: `track.${name} and signal` };
    }
    rows.push({ vision, what: 'track colours against the signal', ...near, min: SIGNAL_LIMIT });
    let st = { d: Infinity };
    for (let i = 0; i < others.length; i++)
      for (let j = i + 1; j < others.length; j++) {
        const d = difference(simulate(others[i][1], vision), simulate(others[j][1], vision));
        if (d < st.d) st = { d, pair: `${others[i][0]} and ${others[j][0]}` };
      }
    rows.push({ vision, what: 'signal, accent and status colours', ...st, min: LIMITS[vision] });
  }
  return rows;
}

if (process.argv[1]?.endsWith('check-tracks.mjs')) {
  const rows = report();
  const problems = [];
  const track = Object.entries(tokens.color.track).filter(([k]) => k !== 'neutral');
  if (track.length < 12) problems.push(`only ${track.length} track colours; the spec asks for at least 12`);
  // The signal must stay the brightest and most vivid thing on screen.
  const lc = (hex) => { const [L, a, b] = oklab(hex); return [L, Math.hypot(a, b)]; };
  const [sl, sc] = lc(tokens.color.signal.default);
  for (const [k, hex] of track) {
    const [L, C] = lc(hex);
    if (L >= sl - 0.04) problems.push(`track.${k} is as light as the signal`);
    if (C >= sc - 0.04) problems.push(`track.${k} is as vivid as the signal`);
  }
  for (const r of rows) {
    const bad = r.d < r.min;
    if (bad) problems.push(`${r.vision}: ${r.pair} are ${r.d.toFixed(3)} apart, need ${r.min}`);
    if (bad || process.argv.includes('--all')) console.log(`${bad ? 'FAIL' : 'ok  '} ${r.vision.padEnd(13)} ${r.what}: closest ${r.d.toFixed(3)} (needs ${r.min}) ${r.pair}`);
  }
  // A colour from outside becomes the nearest track colour; a grey becomes the neutral.
  for (const [k, hex] of track) if (nearest(hex) !== k) problems.push(`track.${k} does not map to itself`);
  const cases = { '#FF0000': '02', '#0000AA': '09', '#00FFFF': '07', '#8B4513': '04', '#FFC0CB': '01', '#4B0082': '12', '#808080': 'neutral', '#FFFFFF': 'neutral', '#000000': 'neutral' };
  for (const [hex, want] of Object.entries(cases)) if (nearest(hex) !== want) problems.push(`${hex} from outside becomes track.${nearest(hex)}, expected track.${want}`);
  if (nearest(tokens.color.signal.default) === 'neutral') problems.push('the signal colour from outside becomes the neutral');
  for (const p of problems) console.log(`FAIL ${p}`);
  const worst = rows.filter((r) => r.what === 'track colours').map((r) => `${r.vision} ${r.d.toFixed(3)}`).join(', ');
  console.log(`${problems.length ? 'FAIL' : 'ok'} track colours: ${track.length} plus neutral; closest pairs: ${worst}.`);
  process.exit(problems.length ? 1 : 0);
}
