// What the transport buttons mean, apart from the window that has them: which stretch the Loop button sets, and how
// a level becomes a place on the meter.
import type { Project, Transport } from '../../../../packages/protocol/src/generated.ts';
import { beatsAt } from './words.ts';

export type Place = { beats: number } | { seconds: number } | { bar: number };

export interface Stretch {
  from: Place;
  to: Place;
}

/**
 * The stretch the Loop button switches on. The timeline can't be dragged in (the app has no editing by hand), so
 * the button chooses: the section playback stands in, else the whole song. null: there is nothing to loop.
 */
export function loopFor(project: Project, transport: Transport, seconds: number): Stretch | null {
  const beatsPerBar = (project.timeSignature.numerator * 4) / project.timeSignature.denominator;
  const bar = Math.floor((beatsAt(project.tempoMap, seconds) + 1e-9) / beatsPerBar) + 1;
  const section = project.sections.find((one) => bar >= one.startBar && bar < one.startBar + one.lengthBars);
  if (section) return { from: { bar: section.startBar }, to: { bar: section.startBar + section.lengthBars } };

  if (transport.lengthSeconds <= 0) return null;
  return { from: { seconds: 0 }, to: { seconds: transport.lengthSeconds } };
}

/** The meter shows 60 dB from end to end: full scale is 1, 60 dB under it and all below is 0. */
export function meterValue(db: number): number {
  return Math.min(1, Math.max(0, (db + 60) / 60));
}
