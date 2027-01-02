// A project as the timeline shows it: rows of clips with their waveforms and curves, in beats. Made once for each
// state of the project; how far the picture is zoomed and scrolled, and where playback stands, is added per picture.
import type { TimelineClip, TimelineRow, TimelineSection } from '../../../../../packages/design/src/timeline/scene.ts';
import { trackColours } from '../colours.ts';
import type { AutomationLane, Project, Track } from '../../../../../packages/protocol/src/generated.ts';
import type { Peaks } from './peaks.ts';
import { clipSpan, Tempo } from './time.ts';

export interface Song {
  tempo: Tempo;
  beatsPerBar: number;
  /** Where the last clip or section ends, in beats. */
  endBeats: number;
  /** What the timeline shows the grid for, and can be scrolled to: the song, in whole bars, and never less than 32 bars. */
  lengthBeats: number;
  sections: TimelineSection[];
  rows: TimelineRow[];
}

const leastBars = 32;

// A curve is drawn over the row's height. A level in dB over the stretch of its own values, and never less than
// 6 dB to either side of their middle: a ride of 2 dB is seen as a ride, and is not drawn as large as a fade to
// silence. A pan goes from left to right; a parameter of an effect over the stretch of its own values, since the
// window does not know its unit.
const dbFloor = -60;
const dbTop = 6;
const leastDbEitherSide = 6;

function curveOf(lane: AutomationLane, lengthBeats: number): Array<{ beat: number; value: number }> {
  const values = lane.points.map((point) => point.value);
  let place: (value: number) => number;
  if (lane.target.kind === 'volume' || lane.target.kind === 'send') {
    const within = (value: number): number => Math.max(dbFloor, Math.min(dbTop, value));
    const least = Math.min(...values.map(within));
    const most = Math.max(...values.map(within));
    const middle = (least + most) / 2;
    const eitherSide = Math.max(leastDbEitherSide, (most - least) / 2);
    place = (value) => 0.5 + (within(value) - middle) / (2 * eitherSide);
  } else if (lane.target.kind === 'pan') {
    place = (value) => (Math.max(-1, Math.min(1, value)) + 1) / 2;
  } else {
    const least = Math.min(...values);
    const most = Math.max(...values);
    place = (value) => (most > least ? (value - least) / (most - least) : 0.5);
  }
  const points = lane.points.map((point) => ({ beat: point.beat, value: place(point.value) }));
  // Before the first point the value is that point's, after the last one the last's
  const first = points[0]!;
  const last = points[points.length - 1]!;
  return [...(first.beat > 0 ? [{ beat: 0, value: first.value }] : []), ...points, ...(last.beat < lengthBeats ? [{ beat: lengthBeats, value: last.value }] : [])];
}

// One curve to a row: the track's level if it is automated, since that is what a mix is mostly made of, else its
// pan, else a send, else the first of its effects' parameters. The track's detail names them all.
const order: Array<AutomationLane['target']['kind']> = ['volume', 'pan', 'send', 'parameter'];
const shownLane = (track: Track): AutomationLane | null =>
  [...track.automation].filter((lane) => lane.points.length > 0).sort((a, b) => order.indexOf(a.target.kind) - order.indexOf(b.target.kind))[0] ?? null;

/** The outlines of the audio files, as far as they have come (peaks.ts). */
export interface Outlines {
  /** An audio file's outline, or null while there is none. */
  of(assetId: string): Peaks | null;
  /** How many have come so far. */
  readonly arrived: number;
}

const gainOf = (db: number): number => (db <= -100 ? 0 : 10 ** (db / 20));

/** A sum as one waveform, which also says how high its loudest place comes: a quiet sum is drawn taller by that. */
type Sum = TimelineClip & { loudest: () => number };
const isSum = (clip: TimelineClip): clip is Sum => typeof (clip as Partial<Sum>).loudest === 'function';
// In how many steps a sum is looked through for its fullest place
const coarseSteps = 256;

/**
 * What flows into a bus, a return or the master, as one waveform: at each place the levels of its sources, each
 * with its track's volume (and a send's level), added as sounds that have nothing to do with each other add up,
 * by their power. It is an outline of the sum and not a measurement: effects, pans and automation are not in it.
 *
 * Many loud tracks add up to more than a row is high. Cut off at the top, the row would be one block from edge to
 * edge, with nothing of the song's shape left. So a sum that goes over the top anywhere is drawn smaller as a
 * whole, by as much as its fullest place needs.
 *
 * A column of it asks every source, so what was worked out is kept for as long as the columns are the same ones:
 * until the zoom changes or another outline has come.
 */
function sumOf(sources: Array<{ clips: readonly TimelineClip[]; gain: number }>, outlines: Outlines): Sum | null {
  const all = sources.flatMap((source) => source.clips);
  if (all.length === 0) return null;
  const fromBeat = Math.min(...all.map((clip) => clip.fromBeat));
  const toBeat = Math.max(...all.map((clip) => clip.toBeat));
  let kept = new Map<number, number>();
  let keptFor = '';
  const powerOf = (from: number, to: number): number => {
    let power = 0;
    for (const source of sources) {
      let most = 0;
      for (const clip of source.clips) if (clip.fromBeat < to && clip.toBeat > from) most = Math.max(most, clip.level(Math.max(from, clip.fromBeat), Math.min(to, clip.toBeat)));
      power += (most * source.gain) ** 2;
    }
    return power;
  };
  // The fullest place of the whole sum, looked for in coarse steps (a step holds the most of all that is in it,
  // so nothing finer is fuller). Only where the sources could come to more than the top at all; and anew when
  // another outline has come.
  const canGoOver = Math.sqrt(sources.reduce((sum, source) => sum + source.gain ** 2, 0)) > 1 + 1e-9;
  // (The same look through the sum finds how far under the top a quiet one stays: see loudest)
  let most = 0;
  let mostFor = -1;
  const mostPlace = (): number => {
    if (mostFor !== outlines.arrived) {
      mostFor = outlines.arrived;
      most = 0;
      const step = (toBeat - fromBeat) / coarseSteps;
      for (let i = 0; i < coarseSteps && step > 0; i++) most = Math.max(most, Math.sqrt(powerOf(fromBeat + i * step, fromBeat + (i + 1) * step)));
    }
    return most;
  };
  const fullestPlace = (): number => (canGoOver ? Math.max(1, mostPlace()) : 1);
  return {
    fromBeat,
    toBeat,
    loudest: () => Math.min(1, mostPlace()),
    level: (from, to) => {
      const wide = to - from;
      // (The width of a column differs in its last digits from one column to the next: it is not that which changed)
      const made = `${wide.toPrecision(9)} ${outlines.arrived}`;
      if (made !== keptFor) {
        kept = new Map();
        keptFor = made;
      }
      const column = Math.round((from - fromBeat) / wide);
      const before = kept.get(column);
      if (before !== undefined) return before;
      const level = Math.min(1, Math.sqrt(powerOf(from, to)) / fullestPlace());
      kept.set(column, level);
      return level;
    },
  };
}

/** What of a project the timeline shows. */
export function songOf(project: Project, outlines: Outlines): Song {
  const tempo = new Tempo(project.tempoMap);
  const beatsPerBar = (project.timeSignature.numerator * 4) / project.timeSignature.denominator;

  const sections = project.sections.map((section) => ({
    name: section.name,
    bar: section.startBar,
    startBeat: (section.startBar - 1) * beatsPerBar,
    lengthBeats: section.lengthBars * beatsPerBar,
  }));

  let endBeats = Math.max(0, ...sections.map((section) => section.startBeat + section.lengthBeats));
  const spans = project.tracks.map((track) =>
    track.clips.map((clip) => {
      const span = clipSpan(clip, tempo);
      endBeats = Math.max(endBeats, span.toBeat);
      return { clip, span };
    }),
  );
  const lengthBeats = Math.max(leastBars, Math.ceil(endBeats / beatsPerBar - 1e-9)) * beatsPerBar;

  // What plays into what: a track into its bus, or into the master; into a return, whatever sends to it
  const master = project.tracks.find((track) => track.kind === 'master');
  const made = new Map<string, readonly TimelineClip[]>();
  const clipsOf = (track: Track, i: number, above: readonly string[] = []): readonly TimelineClip[] => {
    const before = made.get(track.id);
    if (before) return before;
    let clips: TimelineClip[];
    if (track.kind === 'audio') {
      clips = recorded(i);
    } else {
      // (the engine lets no sound come back to where it started; a project that says otherwise is not followed round)
      const inside = [...above, track.id];
      const sources = project.tracks.flatMap((other, j) => {
        if (other.id === track.id || inside.includes(other.id) || other.mute) return [];
        const into = other.kind === 'master' ? undefined : (other.outputTrackId ?? master?.id);
        const send = other.sends.find((one) => one.toTrackId === track.id);
        const gain = (into === track.id ? gainOf(other.volumeDb) : 0) + (send ? gainOf(other.volumeDb) * gainOf(send.levelDb) : 0);
        return gain > 0 ? [{ clips: clipsOf(other, j, inside), gain }] : [];
      });
      const sum = sumOf(sources, outlines);
      clips = sum ? [sum] : [];
    }
    if (above.length === 0) made.set(track.id, clips);
    return clips;
  };

  const recorded = (i: number): TimelineClip[] =>
    spans[i]!.map(({ clip, span }): TimelineClip => {
      const gain = 10 ** (clip.gainDb / 20);
      const fileEnd = clip.offsetSeconds + clip.lengthSeconds;
      return {
        fromBeat: span.fromBeat,
        toBeat: span.toBeat,
        level: (fromBeat, toBeat) => {
          const peaks = outlines.of(clip.assetId);
          if (!peaks) return 0;
          // (A reversed clip plays a later second of its file first: the stretch of the file is the same either way)
          const a = span.sourceAt(fromBeat);
          const b = span.sourceAt(toBeat);
          const from = Math.max(clip.offsetSeconds, Math.min(a, b));
          const to = Math.min(fileEnd, Math.max(a, b));
          return to <= from ? 0 : Math.min(1, peaks.between(from, to) * gain);
        },
      };
    });

  const colours = trackColours(project);
  const rows = project.tracks.map((track, i): TimelineRow => {
    const clips = clipsOf(track, i);
    const lane = shownLane(track);
    // A quiet recording is a flat line at its true height. Its waveform is drawn taller, so that its loudest place
    // is nearly as tall as the row: the shape is what is looked for here, and the levels are read in the detail.
    // Never more than 40 dB taller, which would make a shape of the hiss of an empty track. Worked out when the
    // row is painted: an outline is asked for when its clip first comes into sight, and not before.
    // So it is for a bus, a return and the master: the sum of a quiet song, or of one quiet track, was a flat line
    // that showed nothing of the song (the owner, 2027-01-02). What plays on into another sum is not made louder by
    // it: only the row's own drawing is.
    const waveGain = (): number => {
      let loudest = 0;
      for (const clip of clips) loudest = Math.max(loudest, isSum(clip) ? clip.loudest() : clip.level(clip.fromBeat, clip.toBeat));
      return loudest > 0 && loudest < 0.9 ? Math.min(100, 0.9 / loudest) : 1;
    };
    return {
      colour: colours.get(track.id) ?? 'neutral',
      bus: track.kind !== 'audio',
      locked: track.locked,
      clips,
      waveGain,
      automation: lane ? curveOf(lane, lengthBeats) : null,
    };
  });

  return { tempo, beatsPerBar, endBeats, lengthBeats, sections, rows };
}
