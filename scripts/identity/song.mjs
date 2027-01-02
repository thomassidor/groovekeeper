// The song every mock-up shows: "Harbour Lights", made up for this page. No
// real recording or project was read to make it.
export const SONG = { name: 'Harbour Lights', bars: 92, bpm: 104, key: 'A major', length: '3:32', rate: '48 kHz', readLufs: '11.8' };

export const sections = [
  { name: 'Intro', key: 'I', start: 1, bars: 8, energy: 0.5 },
  { name: 'Verse 1', key: 'V1', start: 9, bars: 16, energy: 0.62 },
  { name: 'Chorus 1', key: 'C1', start: 25, bars: 8, energy: 0.9 },
  { name: 'Verse 2', key: 'V2', start: 33, bars: 16, energy: 0.66 },
  { name: 'Chorus 2', key: 'C2', start: 49, bars: 8, energy: 0.94 },
  { name: 'Bridge', key: 'B', start: 57, bars: 8, energy: 0.5 },
  { name: 'Chorus 3', key: 'C3', start: 65, bars: 16, energy: 1 },
  { name: 'Outro', key: 'O', start: 81, bars: 12, energy: 0.6 },
];

// colour: a track colour token, 01 to 12 or neutral.
// A bus stands above the tracks that play into it, and those are indented under it (depth); the return stands at
// the bottom, by the master.
export const tracks = [
  { id: 'drums', name: 'Drums', colour: '02', kind: 'bus', children: ['kick', 'snare', 'oh'], level: 0.72, db: -3.0, pan: 0 },
  { id: 'kick', name: 'Kick', colour: '02', kind: 'audio', depth: 1, wave: 'hits', on: 'V1 C1 V2 C2 C3 O', level: 0.7, db: -6.0, pan: 0 },
  { id: 'snare', name: 'Snare', colour: '02', kind: 'audio', depth: 1, wave: 'hits', on: 'V1 C1 V2 C2 C3 O', level: 0.66, db: -7.5, pan: 0 },
  { id: 'oh', name: 'Overheads', colour: '02', kind: 'audio', depth: 1, wave: 'wash', on: 'V1 C1 V2 C2 B C3 O', level: 0.5, db: -12.0, pan: 0 },
  { id: 'bass', name: 'Bass', colour: '05', kind: 'audio', wave: 'sustain', on: 'V1 C1 V2 C2 B C3 O', level: 0.64, db: -8.0, pan: 0 },
  { id: 'gtrs', name: 'Guitars', colour: '08', kind: 'bus', children: ['gl', 'gr'], level: 0.62, db: -4.5, pan: 0 },
  { id: 'gl', name: 'Guitar L', colour: '08', kind: 'audio', depth: 1, wave: 'dense', on: 'I V1 C1 V2 C2 C3 O', level: 0.58, db: -10.5, pan: -0.7 },
  { id: 'gr', name: 'Guitar R', colour: '08', kind: 'audio', depth: 1, wave: 'dense', on: 'C1 V2 C2 C3', level: 0.56, db: -10.5, pan: 0.7 },
  { id: 'lead', name: 'Lead guitar', colour: '06', kind: 'audio', wave: 'soft', on: 'I C2 B C3', level: 0.4, db: -9.0, pan: 0.2 },
  { id: 'wurli', name: 'Wurlitzer', colour: '10', kind: 'audio', wave: 'soft', on: 'I V1 V2 B O', level: 0.38, db: -14.0, pan: -0.3 },
  { id: 'vox', name: 'Lead vocal', colour: '11', kind: 'audio', wave: 'phrases', on: 'V1 C1 V2 C2 B C3', automation: true, level: 0.68, db: -5.0, pan: 0 },
  { id: 'bv', name: 'Backing vocals', colour: '01', kind: 'audio', wave: 'phrases', on: 'C1 C2 C3', level: 0.44, db: -13.5, pan: 0.35 },
  { id: 'verb', name: 'Reverb', colour: 'neutral', kind: 'return', children: ['vox', 'bv', 'snare'], level: 0.3, db: -16.0, pan: 0 },
  { id: 'master', name: 'Master', colour: 'neutral', kind: 'master', children: ['kick', 'bass', 'gl', 'vox', 'wurli', 'oh'], level: 0.76, db: 0.0, pan: 0 },
];

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Loudness of a track at a bar position, 0 to 1. Made up, but shaped like the
// instrument: hits for drums, phrases with breaths for voices, and so on.
function makeEnvelope(track, index) {
  const rand = rng(1000 + index * 77);
  const noise = Array.from({ length: 2048 }, () => rand());
  const on = new Set((track.on || '').split(' '));
  return (bar) => {
    const s = sections.find((x) => bar >= x.start && bar < x.start + x.bars);
    if (!s || !on.has(s.key)) return 0;
    const i = Math.floor((bar - 1) * 16);
    const n = noise[i % 2048];
    const slow = (noise[Math.floor(i / 12) % 2048] + noise[(Math.floor(i / 12) + 1) % 2048]) / 2;
    let v;
    if (track.wave === 'hits') v = i % 2 ? 0.28 + 0.3 * n : 0.62 + 0.38 * n;
    else if (track.wave === 'wash') v = 0.42 + 0.24 * n + 0.2 * slow;
    else if (track.wave === 'sustain') v = 0.58 + 0.28 * slow + 0.08 * n;
    else if (track.wave === 'dense') v = 0.52 + 0.4 * n;
    else if (track.wave === 'soft') v = 0.3 + 0.38 * slow + 0.14 * n;
    else {
      const phrase = ((bar - s.start) % 2) / 2; // a line is sung, then a breath
      const gate = phrase < 0.68 ? Math.min(1, phrase * 14, (0.68 - phrase) * 9) : 0.04;
      v = gate * (0.5 + 0.5 * n);
    }
    let level = v * (0.55 + 0.45 * s.energy);
    if (s.key === 'O') level *= Math.max(0, Math.min(1, (SONG.bars + 1 - bar) / 6));
    return Math.min(1, level);
  };
}

// How the lead vocal's level is ridden through the song: a value from 0 to 1 at each bar of the sections it is
// sung in. Verses and the bridge are ridden more than the choruses.
export function rides() {
  const base = { V1: 0.46, C1: 0.64, V2: 0.5, C2: 0.66, B: 0.4, C3: 0.72 };
  const rand = rng(4242);
  const points = [];
  for (const s of sections.filter((q) => base[q.key])) {
    for (let b = 0; b <= s.bars; b += 1) {
      const ride = s.key.startsWith('V') || s.key === 'B' ? (rand() - 0.5) * 0.16 : (rand() - 0.5) * 0.05;
      points.push({ bar: s.start + b * 0.98, value: base[s.key] + ride });
    }
  }
  return points;
}

const envelopes = Object.fromEntries(tracks.map((t, i) => [t.id, makeEnvelope(t, i)]));
export const levelAt = (t, bar) =>
  t.children ? Math.min(1, t.children.reduce((sum, c) => sum + envelopes[c](bar), 0) / (t.children.length * 0.72)) : envelopes[t.id](bar);

// How loud the whole song is in each bar, from 0 (the foot of the energy line's band) to 1: made up from the
// sections' energy, with a little of its own from bar to bar, and fading with the outro. `flat`: the song as it
// was before it was arranged, when the choruses did not yet lift and the bridge did not fall back.
export function energy({ flat = false } = {}) {
  const rand = rng(flat ? 7310 : 7301);
  const out = [];
  for (const s of sections) {
    const e = flat ? 0.7 + (s.energy - 0.7) * 0.3 : s.energy;
    for (let b = 0; b < s.bars; b += 1) {
      let value = 0.14 + 0.82 * ((e - 0.5) / 0.5) + (rand() - 0.5) * 0.07;
      if (s.key === 'O') value *= Math.max(0.12, Math.min(1, (s.bars - b) / 7));
      out.push(Math.max(0.04, Math.min(1, value)));
    }
  }
  return out;
}
