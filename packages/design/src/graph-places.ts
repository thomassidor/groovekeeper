// Where the graphs of a device card take their numbers: the frequencies a curve is given at, and the bands of a
// spectrum. By themselves, so that what works the numbers out need not load the components.

/** The frequencies an EQ curve is given at: 121 of them from 20 Hz to 20 kHz, evenly by pitch. */
export const eqHz: readonly number[] = Array.from({ length: 121 }, (_, i) => 20 * 10 ** ((i / 120) * 3));
/** The bands a spectrum is given in: 31 of them, a third of an octave each, from 20 Hz. */
export const spectrumHz: readonly number[] = Array.from({ length: 31 }, (_, i) => 20 * 2 ** (i / 3));
