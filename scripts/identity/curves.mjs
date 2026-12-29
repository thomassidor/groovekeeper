// The curves of the pictures' graphs: an EQ's, and a spectrum's. Made up, like the song they belong to. By
// themselves and without anything of the disk, so that the gallery of React components, which a page loads, can
// show the same numbers as the drawings.
import { rng } from './song.mjs';

const bell = (hz, f0, gain, widthOct) => gain * Math.exp(-(Math.log2(hz / f0) ** 2) / (2 * widthOct ** 2));
const highPass = (hz, f0) => -10 * Math.log10(1 + (f0 / hz) ** 4);

// The frequencies an EQ curve is drawn at: 121 of them from 20 Hz to 20 kHz, evenly by pitch
export const eqHz = Array.from({ length: 121 }, (_, i) => 20 * 10 ** ((i / 120) * 3));

// The curves of the pictures: a high-pass, and with `cut` a 3 dB cut at 3.1 kHz on top of it. In dB at each of eqHz.
export function eqDemo({ cut = true, hp = 80 } = {}) {
  const before = eqHz.map((hz) => Math.max(-12.5, highPass(hz, hp)));
  const after = eqHz.map((hz, i) => Math.max(-12.5, before[i] + (cut ? bell(hz, 3100, -3, 0.55) : 0)));
  return { before, after };
}

// The bands a spectrum is drawn in: 31 of them, a third of an octave each, from 20 Hz
export const spectrumHz = Array.from({ length: 31 }, (_, i) => 20 * 2 ** (i / 3));

// The spectra of the pictures: one before, and one after a 3 dB cut at 3.1 kHz. In dB for each of spectrumHz.
export function spectrumDemo(seed = 99) {
  const rand = rng(seed);
  const before = spectrumHz.map((hz) => -20 - 13 * Math.log10(hz / 650) ** 2 + (rand() - 0.5) * 3 + bell(hz, 2900, 4, 0.7));
  const after = spectrumHz.map((hz, i) => before[i] + bell(hz, 3100, -3, 0.55));
  return { before, after };
}
