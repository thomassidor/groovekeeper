// The made-up song of the drawings (scripts/identity/song.mjs) as a scene for the painter: what the gallery shows,
// and what the tests hold against the drawn timeline. Nothing of the app uses it.
import { SONG, energy, levelAt, rides, sections, tracks, type SongTrack } from '../../../../scripts/identity/song.mjs';
import type { TimelineRow, TimelineScene } from './scene.ts';

const beatsPerBar = 4;

export interface SongShow {
  /** A bar, counted from 1 and with a fraction. */
  playhead?: number;
  /** The id of the track the AI is changing. */
  now?: string;
  /** The key of the section the AI is measuring, such as "C1". */
  measure?: string;
  /** From this bar to the end of that one. */
  loop?: [number, number];
  autoNow?: boolean;
  /** The ids of the tracks that are left as is. */
  locked?: string[];
  /** The energy line while the AI arranges (as it was is dashed, the new one in the AI's colour), or once it has. */
  energy?: 'changing' | 'changed';
  /** The key of the section whose loudness is read out in its box. */
  read?: string;
  /** The moments: the bar each leads into, and how it stands. */
  marks?: Array<[number, 'waiting' | 'now' | 'kept']>;
  /** Only the ruler, as the gallery shows the energy line: no tracks. */
  rulerOnly?: boolean;
}

function rowOf(track: SongTrack, show: SongShow): TimelineRow {
  const bus = !!track.children;
  const on = (track.on ?? '').split(' ');
  const runs = bus ? [{ start: 1, bars: SONG.bars }] : sections.filter((section) => on.includes(section.key));
  return {
    colour: track.colour,
    bus,
    locked: (show.locked ?? ['lead']).includes(track.id),
    clips: runs.map((run) => ({
      fromBeat: (run.start - 1) * beatsPerBar,
      toBeat: (run.start - 1 + run.bars) * beatsPerBar,
      level: (fromBeat: number) => levelAt(track, 1 + fromBeat / beatsPerBar),
    })),
    automation: track.automation ? rides().map((point) => ({ beat: (point.bar - 1) * beatsPerBar, value: point.value })) : null,
    automationNow: !!track.automation && !!show.autoNow,
  };
}

/** The whole song, as wide as the picture, as the main window's drawings have it. */
export function songScene(size: { width: number; rulerHeight: number; energyHeight: number; rowHeight: number }, show: SongShow = {}): TimelineScene {
  const measured = sections.find((section) => section.key === show.measure);
  const read = sections.find((section) => section.key === show.read);
  const now = tracks.findIndex((track) => track.id === show.now);
  return {
    width: size.width,
    height: size.rulerHeight + (show.rulerOnly ? 0 : size.rowHeight * tracks.length),
    rulerHeight: size.rulerHeight,
    energyHeight: size.energyHeight,
    energy: {
      bars: energy(),
      before: show.energy ? energy({ flat: true }) : null,
      changing: show.energy === 'changing',
      read: read ? { startBeat: (read.start - 1) * beatsPerBar, words: `\u2212${SONG.readLufs} LUFS` } : null,
      marks: (show.marks ?? []).map(([bar, kind]) => ({ beat: (bar - 1) * beatsPerBar, kind })),
    },
    rowHeight: size.rowHeight,
    pxPerBeat: size.width / (SONG.bars * beatsPerBar),
    scrollX: 0,
    scrollY: 0,
    beatsPerBar,
    lengthBeats: SONG.bars * beatsPerBar,
    sections: sections.map((section) => ({ name: section.name, bar: section.start, startBeat: (section.start - 1) * beatsPerBar, lengthBeats: section.bars * beatsPerBar })),
    rows: show.rulerOnly ? [] : tracks.map((track) => rowOf(track, show)),
    playheadBeat: ((show.playhead ?? 1) - 1) * beatsPerBar,
    loop: show.loop ? { fromBeat: (show.loop[0] - 1) * beatsPerBar, toBeat: show.loop[1] * beatsPerBar } : null,
    measuring: measured ? { fromBeat: (measured.start - 1) * beatsPerBar, toBeat: (measured.start - 1 + measured.bars) * beatsPerBar } : null,
    now: now < 0 ? null : now,
  };
}

/**
 * One clip by itself, as the gallery shows it: 220 by 40 pixels, a bar 9 pixels wide, no ruler and no lines.
 * `curve` is in the picture's own pixels, as the drawing has it.
 */
export function clipScene(trackId: string, show: { locked?: boolean; now?: boolean; curve?: Array<[number, number]>; curveNow?: boolean } = {}): TimelineScene {
  const track = tracks.find((one) => one.id === trackId)!;
  const width = 220;
  const rowHeight = 40;
  const pxPerBeat = 9 / beatsPerBar;
  return {
    width,
    height: rowHeight,
    rulerHeight: 0,
    rowHeight,
    pxPerBeat,
    scrollX: 0,
    scrollY: 0,
    beatsPerBar,
    lengthBeats: 0,
    bare: true,
    sections: [],
    rows: [
      {
        colour: track.colour,
        bus: !!track.children,
        locked: !!show.locked,
        clips: [{ fromBeat: 0, toBeat: width / pxPerBeat, level: (fromBeat: number) => levelAt(track, 1 + fromBeat / beatsPerBar) }],
        automation: show.curve ? show.curve.map(([x, y]) => ({ beat: x / pxPerBeat, value: (rowHeight - 4 - y) / (rowHeight - 8) })) : null,
        automationNow: !!show.curveNow,
      },
    ],
    playheadBeat: null,
    loop: null,
    measuring: null,
    now: show.now ? 0 : null,
  };
}
