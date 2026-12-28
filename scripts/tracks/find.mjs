// Finds a set of track colours that stay apart for normal vision and for the three
// kinds of colour blindness. Run once; the result is copied into
// packages/design/tokens.json and then guarded by scripts/check-tracks.mjs.
// The search is seeded, so the same command gives the same colours.
//
//   node scripts/tracks/find.mjs [count] [seed] [rounds]
import { contrast, difference, mix, oklab, oklchToHex, simulate, visions } from '../lib/color.mjs';

const COUNT = Number(process.argv[2] ?? 12);
const SEED = Number(process.argv[3] ?? 7);
const ROUNDS = Number(process.argv[4] ?? 60000);

// Fixed colours every track colour must also stay away from.
const SIGNAL = '#C8F23A';
const NEUTRAL = '#8F979F';
const SUNKEN = '#090A0B';
const CLIP_FILL = 0.24;

// Limits: duller and darker than the signal, bright enough to draw a waveform.
const L_MIN = 0.6, L_MAX = 0.84, C_MIN = 0.07, C_MAX = 0.145;
// How much a kind of vision counts. Tritanopia is rare, so it may be a little closer.
const WEIGHT = { normal: 0.62, protanopia: 1, deuteranopia: 1, tritanopia: 0.8 };

let state = SEED >>> 0;
const rnd = () => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const hexOf = (p) => oklchToHex(p[0], p[1], p[2]);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const seen = (hex) => visions.map((v) => oklab(simulate(hex, v)));
const fixed = [SIGNAL, NEUTRAL].map(seen);

function usable(hex) {
  // In gamut (the round trip keeps its chroma) and readable as a waveform on its clip.
  const fill = mix(hex, SUNKEN, CLIP_FILL);
  return contrast(hex, fill) >= 3.2 && contrast(hex, SUNKEN) >= 4.5;
}

function score(points) {
  const views = points.map((p) => seen(hexOf(p)));
  let worst = Infinity;
  for (let i = 0; i < views.length; i++) {
    for (let v = 0; v < visions.length; v++) {
      const w = WEIGHT[visions[v]];
      for (let j = i + 1; j < views.length; j++) worst = Math.min(worst, dist(views[i][v], views[j][v]) * w);
      for (const f of fixed) worst = Math.min(worst, dist(views[i][v], f[v]) * w * 0.8);
    }
  }
  return worst;
}

function randomPoint() {
  for (;;) {
    const p = [L_MIN + rnd() * (L_MAX - L_MIN), C_MIN + rnd() * (C_MAX - C_MIN), rnd() * 360];
    if (usable(hexOf(p))) return p;
  }
}

let best = Array.from({ length: COUNT }, randomPoint);
let bestScore = score(best);
let cur = best.map((p) => [...p]);
let curScore = bestScore;
for (let round = 0; round < ROUNDS; round++) {
  const heat = 1 - round / ROUNDS;
  const next = cur.map((p) => [...p]);
  const k = Math.floor(rnd() * COUNT);
  next[k] = [
    clamp(next[k][0] + (rnd() - 0.5) * 0.12 * heat, L_MIN, L_MAX),
    clamp(next[k][1] + (rnd() - 0.5) * 0.05 * heat, C_MIN, C_MAX),
    (next[k][2] + (rnd() - 0.5) * 90 * heat + 360) % 360,
  ];
  if (!usable(hexOf(next[k]))) continue;
  const s = score(next);
  if (s > curScore || rnd() < Math.exp((s - curScore) / (0.004 * heat + 1e-6))) {
    cur = next;
    curScore = s;
    if (s > bestScore) {
      best = next.map((p) => [...p]);
      bestScore = s;
    }
  }
}

best.sort((a, b) => a[2] - b[2]);
const colours = best.map(hexOf);
console.log(`count ${COUNT} seed ${SEED} weighted score ${bestScore.toFixed(4)}`);
for (const v of visions) {
  let min = Infinity, who = '';
  for (let i = 0; i < colours.length; i++)
    for (let j = i + 1; j < colours.length; j++) {
      const d = difference(simulate(colours[i], v), simulate(colours[j], v));
      if (d < min) { min = d; who = `${i + 1}/${j + 1}`; }
    }
  console.log(`${v.padEnd(13)} closest pair ${min.toFixed(3)} (${who})`);
}
best.forEach((p, i) => console.log(`${String(i + 1).padStart(2, '0')} ${colours[i]}  L ${p[0].toFixed(2)} C ${p[1].toFixed(3)} h ${p[2].toFixed(0)}`));
console.log(JSON.stringify(colours));
