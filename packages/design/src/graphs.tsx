// The two graphs of a device card: an EQ's curve, and a spectrum in bands. Each gives the same elements as its
// drawing in docs/identity.html (scripts/identity/main.mjs). They show numbers they are given; they work nothing
// out about sound.
import { eqHz, spectrumHz } from './graph-places.ts';

const oneDecimal = (n: number): number => Number(n.toFixed(1));

export { eqHz, spectrumHz };

const axis: ReadonlyArray<[hz: number, label: string]> = [
  [100, '100'],
  [1000, '1k'],
  [10000, '10k'],
];
/** Where a frequency is, from left to right: 20 Hz at 0, 20 kHz at the width. */
const xOf = (hz: number, width: number): number => (Math.log10(hz / 20) / 3) * width;

export interface EqGraphProps {
  width: number;
  height: number;
  /** The curve as it is, in dB at each of `eqHz`. What is beyond 12 dB either way is drawn at the edge. */
  curve: readonly number[];
  /** The curve before a change, dashed behind it. */
  before?: readonly number[];
  /** The AI is changing it now: the curve is in the signal colour. */
  now?: boolean;
  /** With `now`: what is being changed, named under its place on the curve. */
  tag?: { hz: number; db: number; text: string };
  /** What the curve is, in words, for who can't see it. */
  label: string;
}

/** An EQ's curve: frequency from left to right, 12 dB up and down. */
export function EqGraph({ width, height, curve, before, now = false, tag, label }: EqGraphProps) {
  const y = (db: number): number => oneDecimal(height / 2 - (Math.max(-12.5, Math.min(12.5, db)) / 12) * (height / 2 - 6));
  const path = (values: readonly number[]): string => values.map((db, i) => `${i ? 'L' : 'M'}${oneDecimal(xOf(eqHz[i]!, width))} ${y(db)}`).join('');
  return (
    <svg className="c-graph" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      {axis.map(([hz, text]) => [
        <path key={`l${hz}`} className="g-line" strokeDasharray="1 4" d={`M${oneDecimal(xOf(hz, width))} 0V${height}`} />,
        <text key={`t${hz}`} x={oneDecimal(xOf(hz, width) + 4)} y={height - 4}>
          {text}
        </text>,
      ])}
      <text x={4} y={height - 4}>
        Hz
      </text>
      <path className="g-line" d={`M0 ${y(0)}H${width}`} />
      <text x={4} y={y(0) - 4}>
        0 dB
      </text>
      {before && <path className="g-before" d={path(before)} />}
      <path className={now ? 'g-now' : 'g-after'} d={path(curve)} />
      {now && tag && (
        <text className="g-tag" x={oneDecimal(xOf(tag.hz, width))} y={y(tag.db) + 17} textAnchor="middle">
          {tag.text}
        </text>
      )}
    </svg>
  );
}

export interface SpectrumGraphProps {
  width: number;
  height: number;
  /** The level of each of `spectrumHz`, in dB. From −14 at the top to −48 at the foot. */
  levels: readonly number[];
  /** The levels before a change, dashed behind them. */
  before?: readonly number[];
  /** The AI is changing it now: the line is in the signal colour. */
  now?: boolean;
  /** A stretch of frequencies that belongs to a track, in the track's colour. `colour`: the name of a track colour, "01" to "12" or "neutral". */
  band?: { colour: string; fromHz: number; toHz: number };
  label: string;
  /**
   * For levels that were measured, as the app's are. Each band is drawn from its lower edge to its upper one, a
   * sixth of an octave to either side of its middle: without this a step begins at the band's middle, as the
   * drawings have it, which puts the whole line a sixth of an octave too high. And a band with next to nothing in
   * it ends at the foot of the scale, and is not drawn through the words of the axis.
   */
  measured?: boolean;
}

/** A spectrum in bands of a third of an octave, as steps. */
export function SpectrumGraph({ width, height, levels, before, now = false, band, label, measured = false }: SpectrumGraphProps) {
  const foot = measured ? height - 16 : Infinity;
  const y = (db: number): number => oneDecimal(Math.min(foot, 8 + ((-14 - db) / 34) * (height - 24)));
  const stepAt = measured ? 2 ** (-1 / 6) : 1;
  const path = (values: readonly number[]): string => values.map((db, i) => (i ? `H${oneDecimal(xOf(spectrumHz[i]! * stepAt, width))}V${y(db)}` : `M0 ${y(db)}`)).join('') + `H${width}`;
  const from = band && oneDecimal(xOf(band.fromHz, width));
  const to = band && oneDecimal(xOf(band.toHz, width));
  return (
    <svg className="c-graph" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      {band && (
        <g className={`tk-${band.colour}`}>
          <rect className="g-band" x={from} y={0} width={oneDecimal(to! - from!)} height={height} />
          <path className="g-band-edge" d={`M${from} 0V${height}M${to} 0V${height}`} />
        </g>
      )}
      {axis.map(([hz, text]) => [
        <path key={`l${hz}`} className="g-tick" d={`M${oneDecimal(xOf(hz, width))} ${height - 12}V${height}`} />,
        <text key={`t${hz}`} x={oneDecimal(xOf(hz, width) + 4)} y={height - 4}>
          {text}
        </text>,
      ])}
      <text x={4} y={height - 4}>
        Hz
      </text>
      {before && <path className="g-before" d={path(before)} />}
      <path className={now ? 'g-now' : 'g-after'} d={path(levels)} />
    </svg>
  );
}
