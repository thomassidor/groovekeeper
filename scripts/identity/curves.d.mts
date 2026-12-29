// What the React gallery and its tests take from the curves of the pictures, which are plain JavaScript.

/** The frequencies an EQ curve is drawn at. */
export const eqHz: number[];
/** The curves of the pictures, in dB at each of eqHz. */
export function eqDemo(options?: { cut?: boolean; hp?: number }): { before: number[]; after: number[] };
/** The bands a spectrum is drawn in. */
export const spectrumHz: number[];
/** The spectra of the pictures, in dB for each of spectrumHz. */
export function spectrumDemo(seed?: number): { before: number[]; after: number[] };
