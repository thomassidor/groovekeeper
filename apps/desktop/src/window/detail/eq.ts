// The curve of the bundled EQ, worked out in the window from the EQ's values: what it does to each frequency, in
// dB. The engine's EQ (engine/src/effects/eq.cpp) is made of the filters of Robert Bristow-Johnson's "Cookbook
// formulae for audio EQ biquad filter coefficients", and so is this: the same sections from the same values, and
// the curve from the sections. A table of curves (engine/tests/eq_curves.json) is held against both, so the
// picture is the curve of what is heard.
import type { ParameterValues } from '../../../../../packages/protocol/src/generated.ts';

/** How many bands the EQ has, between its high-pass and its low-pass. */
export const eqBands = 8;

// A filter can't be tuned to half the sample rate or above
const highestPartOfRate = 0.49;

interface Section {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/** The EQ's filters for these values, which must be all of them (cards.ts fills in what a project leaves out). */
export function eqSections(values: ParameterValues, rate: number): { sections: Section[]; gain: number } {
  const number = (id: string): number => Number(values[id]);
  const on = (id: string): boolean => values[id] === true;
  const sections: Section[] = [];
  const add = (b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): void => void sections.push({ b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 });
  const turnAt = (hz: number): { cosine: number; sine: number } => {
    const w = (2 * Math.PI * Math.min(hz, highestPartOfRate * rate)) / rate;
    return { cosine: Math.cos(w), sine: Math.sin(w) };
  };

  // 12 dB an octave is one section, 24 is two: the Qs of a Butterworth filter of that order
  const pass = (name: 'highPass' | 'lowPass'): void => {
    if (!on(`${name}.on`)) return;
    const t = turnAt(number(`${name}.frequencyHz`));
    const qs = number(`${name}.slopeDbPerOctave`) === 24 ? [0.54119610014619698, 1.3065629648763766] : [0.70710678118654752];
    for (const q of qs) {
      const alpha = t.sine / (2 * q);
      if (name === 'highPass') add((1 + t.cosine) / 2, -(1 + t.cosine), (1 + t.cosine) / 2, 1 + alpha, -2 * t.cosine, 1 - alpha);
      else add((1 - t.cosine) / 2, 1 - t.cosine, (1 - t.cosine) / 2, 1 + alpha, -2 * t.cosine, 1 - alpha);
    }
  };

  pass('highPass');
  for (let i = 1; i <= eqBands; i++) {
    const gainDb = number(`band${i}.gainDb`);
    // A band without gain changes nothing, whatever its shape
    if (!on(`band${i}.on`) || gainDb === 0) continue;
    const t = turnAt(number(`band${i}.frequencyHz`));
    const a = 10 ** (gainDb / 40);
    const alpha = t.sine / (2 * number(`band${i}.q`));
    const c = t.cosine;
    const shape = values[`band${i}.shape`];
    if (shape === 'lowShelf' || shape === 'highShelf') {
      const root = 2 * Math.sqrt(a) * alpha;
      if (shape === 'lowShelf')
        add(a * (a + 1 - (a - 1) * c + root), 2 * a * (a - 1 - (a + 1) * c), a * (a + 1 - (a - 1) * c - root), a + 1 + (a - 1) * c + root, -2 * (a - 1 + (a + 1) * c), a + 1 + (a - 1) * c - root);
      else add(a * (a + 1 + (a - 1) * c + root), -2 * a * (a - 1 + (a + 1) * c), a * (a + 1 + (a - 1) * c - root), a + 1 - (a - 1) * c + root, 2 * (a - 1 - (a + 1) * c), a + 1 - (a - 1) * c - root);
    } else {
      add(1 + alpha * a, -2 * c, 1 - alpha * a, 1 + alpha / a, -2 * c, 1 - alpha / a);
    }
  }
  pass('lowPass');

  return { sections, gain: 10 ** (number('outputGainDb') / 20) };
}

/** What the EQ does to a tone of each frequency, in dB, at a sample rate. */
export function eqResponse(values: ParameterValues, rate: number): (hz: number) => number {
  const { sections, gain } = eqSections(values, rate);
  return (hz) => {
    // One sample of delay at this frequency, and two
    const w = (2 * Math.PI * hz) / rate;
    const [r1, i1, r2, i2] = [Math.cos(w), -Math.sin(w), Math.cos(2 * w), -Math.sin(2 * w)];
    let power = gain * gain;
    for (const f of sections) {
      const top = (f.b0 + f.b1 * r1 + f.b2 * r2) ** 2 + (f.b1 * i1 + f.b2 * i2) ** 2;
      const under = (1 + f.a1 * r1 + f.a2 * r2) ** 2 + (f.a1 * i1 + f.a2 * i2) ** 2;
      power *= top / under;
    }
    return 20 * Math.log10(Math.max(Math.sqrt(power), 1e-15));
  };
}
