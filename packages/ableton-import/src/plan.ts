// From a Live Set that was read to the commands that make the project, and the report of what was carried over,
// what was changed on the way and what was left out (SPEC section 5).
//
// The import is ordinary commands with the source "import": it goes through the same log, undo and checks as
// everything else. Nothing here opens a file: the reader said what the Set holds and where its samples are.
//
// What is known about Live's own numbers comes from observation (see known.ts) and, for the pan law, from Live's
// manual. Where something is assumed and not seen, the report says so.
import { randomInt } from 'node:crypto';
import { basename, extname } from 'node:path';
import { propose } from '../../file-import/src/index.ts';
import type { Commands, ImportReport, ReportItem, Stretch, TempoPoint } from '../../protocol/src/index.ts';
import { LIVE_COLOURS, liveColour } from './live-colours.ts';
import type { Clip, LiveSetSummary, Sample, Track } from './summary.ts';
import { printable } from './text.ts';

type BatchItem = Commands['batch.apply']['params']['commands'][number];
type IdKind = 'ast' | 'prt' | 'var' | 'trk' | 'clp' | 'sec';

/** What the engine made of a file: an asset, or the reason it refused it. */
export type ImportedFile = { id: string; lengthSeconds: number } | { refused: string };

export interface LiveSetPlanOptions {
  /** Where the project is made: a folder that is not there yet, or is empty. */
  projectFolder: string;
  name: string;
  sampleRate?: Commands['project.create']['params']['sampleRate'];
  /** "Set plus stems": the files exported from Live, one for a track. Matched to the tracks by name. */
  stems?: string[];
  /**
   * What the engine made of the files, by path. Left out for a plan made before the files are in: the lengths
   * are then the ones the Set notes, and every file is taken to be readable.
   */
  files?: ReadonlyMap<string, ImportedFile>;
  /** The project's master track. Without it the main track's volume is not carried over. */
  masterTrackId?: string;
  /** For tests: the ids to hand out instead of random ones. */
  newId?: (kind: IdKind) => string;
}

/** Commands that belong together: all of them go through, or the thing they make is left out and listed. */
export interface Step {
  kind: 'tempo' | 'track' | 'sends' | 'clip' | 'variant' | 'section' | 'master';
  commands: BatchItem[];
  /** What the step carries over, for the report. */
  item: ReportItem;
  /** For clips and variants: the track they are on, as its place in the Set's list of tracks. */
  track?: number;
}

export interface LiveSetPlan {
  create: Omit<Commands['project.create']['params'], 'meta'>;
  /** Every file to bring in before the steps: the samples that were found and the stems that are used. */
  files: { path: string; id: string }[];
  /** In order. */
  steps: Step[];
  /** What was changed on the way and what was left out, as far as the plan knows. */
  changed: ReportItem[];
  leftOut: ReportItem[];
}

const LETTERS = '0123456789abcdefghijklmnopqrstuvwxyz';
const randomId = (kind: string): string => `${kind}_${Array.from({ length: 12 }, () => LETTERS[randomInt(36)]).join('')}`;

/** The shortest piece of audio a clip is made for, in seconds. The engine's own limit is 0.001. */
const SHORTEST = 0.002;
/** A clip that reaches this far past its file is said to be cut. Less is what the last warp marker's line is off by. */
const OVER = 0.1;
/** A looped clip becomes one clip for each time round. No more than this many. */
const MOST_ROUNDS = 150;
/** A send at or below this level is off in Live: its lowest setting is -70 dB. */
const SEND_OFF = 10 ** (-69.9 / 20);
/** The lists of a report hold this many items each. */
const MOST_ITEMS = 5000;

const clamp = (value: number, lowest: number, highest: number): number => Math.min(highest, Math.max(lowest, value));
/** Rounded, and never the -0 that rounding a small negative number gives. */
const rounded = (value: number, places: number): number => Math.round(value * 10 ** places) / 10 ** places + 0;
const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/** A factor as decibels, kept inside what the project takes. */
function decibels(factor: number, lowest: number, highest: number): number {
  return factor > 0 ? rounded(clamp(20 * Math.log10(factor), lowest, highest), 3) : lowest;
}

/** A track's colour for track.create, where Live's number is one of its palette. */
const colourOf = (index: number | null): { colour?: string } => {
  const colour = liveColour(index);
  return colour ? { colour } : {};
};
const item = (kind: string, name: string, note: string): ReportItem => ({ kind: printable(kind, 60) || 'thing', name: printable(name, 300), note: printable(note, 600) });

//==============================================================================
// Tempo

/** Beats to seconds and back along a tempo map, as the engine counts: each tempo holds until the next point. */
export class TempoLine {
  readonly points: TempoPoint[];
  readonly #seconds: number[] = [];

  constructor(points: TempoPoint[]) {
    this.points = points;
    let seconds = 0;
    points.forEach((point, i) => {
      if (i > 0) seconds += ((point.beat - points[i - 1]!.beat) * 60) / points[i - 1]!.bpm;
      this.#seconds.push(seconds);
    });
  }

  secondsAt(beat: number): number {
    let i = this.points.length - 1;
    while (i > 0 && this.points[i]!.beat > beat) i--;
    return this.#seconds[i]! + ((beat - this.points[i]!.beat) * 60) / this.points[i]!.bpm;
  }

  beatAt(seconds: number): number {
    let i = this.points.length - 1;
    while (i > 0 && this.#seconds[i]! > seconds) i--;
    return this.points[i]!.beat + ((seconds - this.#seconds[i]!) * this.points[i]!.bpm) / 60;
  }
}

/** As many tempo changes as a project holds. */
const MOST_TEMPO_POINTS = 2000;

/**
 * The Set's tempo as the project's map. Between two points Live glides evenly from one tempo to the other; the
 * project holds each tempo until the next point, so a glide becomes steps, each at the tempo of its middle.
 */
export function tempoMap(tempo: LiveSetSummary['tempo']): { points: TempoPoint[]; glides: boolean; cut: boolean } {
  const bpm = (value: number): number => rounded(clamp(value, 20, 999), 4);
  const events = tempo.points.filter((point) => Number.isFinite(point.beat) && Number.isFinite(point.bpm));
  if (!events.length) return { points: [{ beat: 0, bpm: bpm(tempo.bpm ?? 120) }], glides: false, cut: false };

  // A step is a beat long, or longer when the glides are so long that the map would pass what the project holds
  let gliding = 0;
  events.forEach((event, i) => {
    const next = events[i + 1];
    if (next && next.beat > event.beat && next.bpm !== event.bpm) gliding += next.beat - event.beat;
  });
  const stepBeats = Math.max(1, gliding / 1500);

  const points: TempoPoint[] = [];
  const put = (beat: number, value: number): void => {
    const last = points.at(-1);
    if (last && beat <= last.beat) last.bpm = bpm(value);
    else points.push({ beat, bpm: bpm(value) });
  };
  events.forEach((event, i) => {
    put(event.beat, event.bpm);
    const next = events[i + 1];
    if (!next || next.beat <= event.beat || next.bpm === event.bpm) return;
    const span = next.beat - event.beat;
    const steps = Math.max(1, Math.ceil(span / stepBeats));
    for (let k = 0; k < steps; k++) put(event.beat + (k * span) / steps, event.bpm + ((next.bpm - event.bpm) * (k + 0.5)) / steps);
  });
  points[0]!.beat = 0;

  // Points that change nothing are left out
  const kept = points.filter((point, i) => i === 0 || point.bpm !== points[i - 1]!.bpm);
  return { points: kept.slice(0, MOST_TEMPO_POINTS), glides: gliding > 0, cut: kept.length > MOST_TEMPO_POINTS };
}

//==============================================================================
// Mixer

/**
 * A volume and a pan of Live's as the volume and pan that give the same level on each side here.
 * Live: sine curves, 0 dB in the middle, 3 dB up at one side (its manual). Here: `1 - pan` and `1 + pan` times the level.
 */
export function mix(volume: number | null, pan: number | null): { volumeDb: number; pan: number } {
  const angle = ((clamp(pan ?? 0, -1, 1) + 1) * Math.PI) / 4;
  const left = Math.SQRT2 * Math.cos(angle);
  const right = Math.SQRT2 * Math.sin(angle);
  return { volumeDb: decibels((volume ?? 1) * ((left + right) / 2), -100, 6), pan: rounded((right - left) / (right + left), 4) };
}

//==============================================================================
// Clips

interface Marker {
  seconds: number;
  beats: number;
}

/** The warp markers as the project takes them: each later than the one before in both seconds and beats, none before the file begins. */
export function usableMarkers(markers: Marker[]): Marker[] {
  const rising: Marker[] = [];
  for (const marker of markers) {
    if (!Number.isFinite(marker.seconds) || !Number.isFinite(marker.beats)) continue;
    const last = rising.at(-1);
    if (last && (marker.seconds < last.seconds + SHORTEST || marker.beats < last.beats + SHORTEST)) continue;
    rising.push({ seconds: marker.seconds, beats: marker.beats });
  }
  if (rising.length < 2) return [];
  const first = rising.findIndex((marker) => marker.seconds >= 0);
  if (first < 0) return [];
  if (first === 0) return rising;

  // The same line, begun where the file begins
  const before = rising[first - 1]!;
  const after = rising[first]!;
  const slope = (after.beats - before.beats) / (after.seconds - before.seconds);
  const start = { seconds: 0, beats: before.beats - before.seconds * slope };
  const rest = rising.slice(first);
  if (after.seconds >= SHORTEST && after.beats >= start.beats + SHORTEST) return [start, ...rest];
  return rest.length >= 2 ? rest : [after, { seconds: after.seconds + 1, beats: after.beats + slope }];
}

/** Seconds of the file to beats of its own count and back. Outside the markers the line goes on as between the nearest two. */
class Warp {
  readonly #markers: Marker[];

  constructor(markers: Marker[]) {
    this.#markers = markers;
  }

  #between(value: number, of: 'seconds' | 'beats'): [Marker, Marker] {
    let i = this.#markers.length - 2;
    while (i > 0 && this.#markers[i]![of] > value) i--;
    return [this.#markers[i]!, this.#markers[i + 1]!];
  }

  beatsAt(seconds: number): number {
    const [a, b] = this.#between(seconds, 'seconds');
    return a.beats + ((seconds - a.seconds) * (b.beats - a.beats)) / (b.seconds - a.seconds);
  }

  secondsAt(beats: number): number {
    const [a, b] = this.#between(beats, 'beats');
    return a.seconds + ((beats - a.beats) * (b.seconds - a.seconds)) / (b.beats - a.beats);
  }
}

/** One clip of the project: where it sits and what of the file it plays. */
interface Piece {
  startBeats: number;
  offsetSeconds: number;
  lengthSeconds: number;
  /** How long it plays for. */
  playedSeconds: number;
}

interface Placed {
  pieces: Piece[];
  stretch: Stretch | null;
  /** What was changed on the way, in words. */
  notes: string[];
  /** Why there is nothing to place. */
  leftOut?: string;
}

/**
 * Where a clip of Live's Arrangement plays what, as clips of the project.
 * `whole` is the length of its file in seconds, when that is known.
 */
export function place(clip: Clip, whole: number | null, tempo: TempoLine): Placed {
  const detail = clip.detail;
  const nothing = (leftOut: string): Placed => ({ pieces: [], stretch: null, notes: [], leftOut });
  if (!detail || clip.start === null || clip.end === null || !(clip.end > clip.start)) return nothing('The Set does not say where it begins and ends.');
  const { loop } = detail;
  if (loop.start === null) return nothing('The Set does not say which part of the file it plays.');

  const notes: string[] = [];
  const start = Math.max(0, clip.start);
  const asked = (detail.pitchCoarse ?? 0) + (detail.pitchFine ?? 0) / 100;
  const pitch = rounded(clamp(asked, -24, 24), 4);
  if (pitch !== asked) notes.push(`Transposed by ${rounded(asked, 2)} semitones in Live: ${pitch} here, the furthest a clip goes.`);

  // Where the clip begins in what it plays, and where it turns back when it is looped. In beats of the audio's own
  // count for a warped clip, in seconds of the file for one that is not.
  const from = loop.start + (loop.startRelative ?? 0);
  const looped = loop.on === true && loop.end !== null && loop.end > loop.start + SHORTEST && from < loop.end;
  const until = loop.end ?? Infinity;

  /** The runs of the audio the clip plays one after the other: `at` is how far into the clip a run begins, in the same unit. */
  const runs = (length: number): { at: number; from: number; to: number }[] => {
    if (!looped) return [{ at: 0, from, to: Math.min(from + length, Math.max(until, from)) }];
    const list: { at: number; from: number; to: number }[] = [];
    let at = 0;
    let begin = from;
    while (at < length - 1e-9 && list.length < MOST_ROUNDS) {
      const to = Math.min(until, begin + (length - at));
      list.push({ at, from: begin, to });
      at += to - begin;
      begin = loop.start!;
    }
    if (at < length - 1e-6) notes.push(`Looped more than ${MOST_ROUNDS} times in Live: the first ${MOST_ROUNDS} repeats are here.`);
    else if (list.length > 1) notes.push(`A loop in Live, played ${list.length} times: ${list.length} clips here, one after the other.`);
    return list;
  };

  const pieces: Piece[] = [];
  let stretch: Stretch | null = null;
  let cut = false;

  if (clip.warped) {
    const markers = usableMarkers(detail.markers);
    if (markers.length < 2) return nothing('It is warped, but the Set has no usable warp markers for it.');
    const warp = new Warp(markers);

    for (const run of runs(clip.end - start)) {
      let at = start + run.at;
      let offset = warp.secondsAt(run.from);
      let end = warp.secondsAt(run.to);
      if (offset < 0) {
        // Before the file begins there is nothing to play: the clip begins later
        at += warp.beatsAt(0) - run.from;
        offset = 0;
        cut = true;
      }
      if (whole !== null && end > whole) {
        if (end > whole + OVER) cut = true;
        end = whole;
      }
      if (end - offset < SHORTEST) continue;
      const beats = warp.beatsAt(end) - warp.beatsAt(offset);
      pieces.push({ startBeats: at, offsetSeconds: offset, lengthSeconds: end - offset, playedSeconds: tempo.secondsAt(at + beats) - tempo.secondsAt(at) });
    }

    // All the markers, so that a clip that is made longer later still follows them. A loop repeats the list for
    // every round: then only the markers around what is played are kept.
    let kept = markers;
    if (pieces.length * markers.length > 5000) {
      const first = Math.min(...pieces.map((piece) => piece.offsetSeconds));
      const last = Math.max(...pieces.map((piece) => piece.offsetSeconds + piece.lengthSeconds));
      let a = markers.findIndex((marker) => marker.seconds > first) - 2;
      let b = markers.findIndex((marker) => marker.seconds >= last) + 1;
      if (b <= 0) b = markers.length - 1;
      a = clamp(a, 0, markers.length - 2);
      b = clamp(b, a + 1, markers.length - 1);
      kept = markers.slice(a, b + 1);
    }
    stretch = { markers: kept.map((marker) => ({ seconds: marker.seconds, beats: marker.beats })) };
    if (pitch !== 0) stretch.pitchSemitones = pitch;
    if (detail.warpMode === 3) notes.push('Warped with "Re-Pitch" in Live, where the pitch follows the speed. Here it keeps its pitch.');
  } else {
    // Not warped: the file plays as recorded. Transposed, it plays faster or slower, as a tape would.
    const speed = 2 ** (pitch / 12);
    const begins = tempo.secondsAt(start);
    for (const run of runs((tempo.secondsAt(clip.end) - begins) * speed)) {
      let played = begins + run.at / speed;
      let offset = run.from;
      let end = run.to;
      if (offset < 0) {
        played += -offset / speed;
        offset = 0;
        cut = true;
      }
      if (whole !== null && end > whole) {
        if (end > whole + OVER) cut = true;
        end = whole;
      }
      if (end - offset < SHORTEST) continue;
      pieces.push({ startBeats: tempo.beatAt(played), offsetSeconds: offset, lengthSeconds: end - offset, playedSeconds: (end - offset) / speed });
    }
    if (pitch !== 0) {
      stretch = { timeRatio: rounded(1 / speed, 9), pitchSemitones: pitch };
      notes.push('Transposed without warp in Live, so it plays faster or slower, like tape. Here it is stretched and pitch-shifted to match, which sounds slightly different.');
    }
  }

  if (!pieces.length) return nothing('What it plays lies outside its file.');
  if (cut) notes.push('In Live it reaches beyond its file. Here it is as long as the file allows.');
  return { pieces, stretch, notes };
}

/** What of its file a clip of Session View or of a take lane stands for: a variant has a place in a file and no warp. */
export function region(clip: Clip, whole: number | null): { offsetSeconds: number; lengthSeconds: number } | null {
  const detail = clip.detail;
  if (!detail || detail.loop.start === null || detail.loop.end === null) return null;
  const { loop } = detail;
  const from = loop.on ? loop.start! : loop.start! + (loop.startRelative ?? 0);
  let offset = from;
  let end = loop.end!;
  if (clip.warped) {
    const markers = usableMarkers(detail.markers);
    if (markers.length < 2) return null;
    const warp = new Warp(markers);
    offset = warp.secondsAt(from);
    end = warp.secondsAt(loop.end!);
  }
  offset = Math.max(0, offset);
  if (whole !== null) end = Math.min(end, whole);
  return end - offset >= SHORTEST ? { offsetSeconds: offset, lengthSeconds: end - offset } : null;
}

//==============================================================================
// Stems

const alike = (text: string): string => text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Which exported file belongs to which track. Live names a file after the track, with the Set's name before it:
 * a file fits a track when its name is the track's, or ends with a space and the track's. The longest name wins;
 * of two tracks with one name the first takes the first file.
 */
export function matchStems(tracks: Track[], stems: string[]): { byTrack: Map<number, string>; unmatched: string[] } {
  const byTrack = new Map<number, string>();
  const unmatched: string[] = [];
  for (const path of [...stems].sort()) {
    const name = alike(basename(path, extname(path)));
    let best = -1;
    tracks.forEach((track, i) => {
      const wanted = alike(track.name);
      if (!wanted || byTrack.has(i) || !(name === wanted || name.endsWith(` ${wanted}`))) return;
      if (best < 0 || wanted.length > alike(tracks[best]!.name).length) best = i;
    });
    if (best < 0) unmatched.push(path);
    else byTrack.set(best, path);
  }
  return { byTrack, unmatched };
}

//==============================================================================
// The plan

const ADVICE = 'Freeze and Flatten it in Live, or export it from Live and import the Set again with the exported files ("Set plus stems").';

/** The commands for a Live Set, and what the plan already knows of the report. */
export function planLiveSetImport(summary: LiveSetSummary, options: LiveSetPlanOptions): LiveSetPlan {
  const newId = options.newId ?? randomId;
  const steps: Step[] = [];
  const changed: ReportItem[] = [];
  const leftOut: ReportItem[] = [];
  const files: LiveSetPlan['files'] = [];
  const fileIds = new Map<string, string>();

  /** The asset a file becomes, or why there is none. Every file is brought in once. */
  const asset = (path: string): { id: string; lengthSeconds: number | null } | { refused: string } => {
    const known = options.files?.get(path);
    if (known && 'refused' in known) return known;
    let id = fileIds.get(path);
    if (!id) {
      id = known?.id ?? newId('ast');
      fileIds.set(path, id);
      files.push({ path, id });
    }
    return { id, lengthSeconds: known?.lengthSeconds ?? null };
  };

  //----------------------------------------------------------------------------
  // Tempo and time signature
  const map = tempoMap(summary.tempo);
  const tempo = new TempoLine(map.points);
  const signature = summary.timeSignature;
  const fits = signature !== null && signature.numerator >= 1 && signature.numerator <= 32 && [1, 2, 4, 8, 16].includes(signature.denominator);
  const bar = fits ? { numerator: signature.numerator, denominator: signature.denominator as 1 | 2 | 4 | 8 | 16 } : { numerator: 4, denominator: 4 as const };
  const barBeats = (bar.numerator * 4) / bar.denominator;
  {
    const params: Record<string, unknown> = map.points.length === 1 ? { bpm: map.points[0]!.bpm } : { tempoMap: map.points };
    params.timeSignature = bar;
    // The lowest and highest as the Set has them: the steps of a glide stop short of both
    const lowest = summary.tempo.changes?.lowest ?? Math.min(...map.points.map((point) => point.bpm));
    const highest = summary.tempo.changes?.highest ?? Math.max(...map.points.map((point) => point.bpm));
    const speed = map.points.length === 1 ? `${map.points[0]!.bpm} bpm` : `${rounded(lowest, 2)} to ${rounded(highest, 2)} bpm`;
    steps.push({ kind: 'tempo', commands: [{ command: 'project.setTempo', params }], item: item('tempo', '', `${speed}, in ${bar.numerator}/${bar.denominator}`) });
  }
  if (summary.tempo.bpm === null && !summary.tempo.points.length) changed.push(item('tempo', '', 'The Set does not say its tempo: 120 bpm is used.'));
  if (map.glides) changed.push(item('tempo', '', 'Tempo glides in Live become small steps here, a beat or more apart.'));
  if (map.cut) changed.push(item('tempo', '', `The tempo changes more often than a project can hold: it is followed up to the ${MOST_TEMPO_POINTS}th change, and stays there.`));
  if (summary.tempo.points.length > 20000 - 1) changed.push(item('tempo', '', 'The Set holds more tempo points than are read: the tempo is followed up to the 20000th.'));
  if (signature === null) changed.push(item('time signature', '', 'The Set does not say its time signature: 4/4 is used.'));
  else if (!fits) changed.push(item('time signature', '', `The project cannot use ${signature.numerator}/${signature.denominator}: 4/4 is used.`));
  if (signature?.changes) leftOut.push(item('time signature', '', `The time signature changes during the song in Live. Here it is ${bar.numerator}/${bar.denominator} throughout.`));

  //----------------------------------------------------------------------------
  // Which tracks are carried over
  const tracks = summary.tracks;
  const stems = matchStems(tracks, options.stems ?? []);
  const hasAudio = (track: Track): boolean => [...track.arrangementClips, ...track.sessionClips, ...track.takeLanes.flatMap((lane) => lane.clips)].some((clip) => clip.kind === 'audio');
  const label = (track: Track, i: number): string => printable(track.name, 200) || `Track ${i + 1}`;

  /** audio: from its own clips. stem: from its exported file. bus, return: as such. null: left out. */
  const carried: ('audio' | 'stem' | 'bus' | 'return' | null)[] = tracks.map((track, i) => {
    if (track.kind === 'main') return null;
    if (track.kind === 'return') return stems.byTrack.has(i) ? 'stem' : 'return';
    if (track.kind === 'group') return 'bus';
    if (stems.byTrack.has(i)) return 'stem';
    return track.kind === 'audio' && hasAudio(track) ? 'audio' : null;
  });
  // A group is a bus when something that is carried over plays into it. With nothing in it, its own exported
  // file stands for it. Groups inside groups come after the group they are in, so the list is gone through backwards.
  const inGroup = (group: Track): number[] => tracks.flatMap((track, i) => (group.id !== null && track.groupId === group.id && track.kind !== 'group' ? [i] : []));
  const groupsIn = (group: Track): number[] => tracks.flatMap((track, i) => (group.id !== null && track.groupId === group.id && track.kind === 'group' ? [i] : []));
  for (let i = tracks.length - 1; i >= 0; i--) {
    const track = tracks[i]!;
    if (track.kind !== 'group') continue;
    const filled = inGroup(track).some((child) => carried[child] !== null) || groupsIn(track).some((child) => carried[child] !== null);
    if (filled) {
      if (stems.byTrack.has(i)) leftOut.push(item('file', basename(stems.byTrack.get(i)!), `The exported file of the group "${label(track, i)}" is not used: the tracks in the group are here themselves.`));
    } else carried[i] = stems.byTrack.has(i) ? 'stem' : null;
  }

  const trackIds = tracks.map((_, i) => (carried[i] ? newId('trk') : null));
  const busOf = (track: Track): string | null => {
    if (track.groupId === null) return null;
    const group = tracks.findIndex((other) => other.kind === 'group' && other.id === track.groupId);
    return group >= 0 && carried[group] === 'bus' ? trackIds[group]! : null;
  };
  const returns = tracks.flatMap((track, i) => (track.kind === 'return' ? [i] : []));

  //----------------------------------------------------------------------------
  // The tracks, in the Set's order
  const partIds = new Map<number, string>();
  tracks.forEach((track, i) => {
    const name = label(track, i);
    const how = carried[i];
    const id = trackIds[i];

    // Plugins one by one, by name. Live's own devices in one line for the track: they are many, and none can come along.
    const where = track.kind === 'main' ? 'the main track' : `the track "${name}"`;
    const without = how === 'stem' ? 'in the exported file' : null;
    const own = new Map<string, number>();
    for (const device of track.devices) {
      if (device.plugin) leftOut.push(item('plugin', `${printable(device.plugin.name, 200) || 'A plugin without a name'} (${device.plugin.format})`, `On ${where}. Plugins are not loaded yet: ${without ? `its sound is ${without}.` : 'the track plays without it.'}`));
      else own.set(device.element, (own.get(device.element) ?? 0) + 1);
    }
    if (own.size) {
      const count = [...own.values()].reduce((sum, n) => sum + n, 0);
      const listed = [...own].map(([element, n]) => (n > 1 ? `${printable(element, 60)} ×${n}` : printable(element, 60))).join(', ');
      leftOut.push(item('devices', track.kind === 'main' ? printable(track.name, 200) || 'Main' : name, `${count === 1 ? 'A Live device' : `${count} Live devices`} (${printable(listed, 300)}). ${count === 1 ? 'It only runs' : 'They only run'} inside Live: ${without ? `${count === 1 ? 'its' : 'their'} sound is ${without}.` : `the track plays without ${count === 1 ? 'it' : 'them'}.`}`));
    }
    if (track.automation.settings > 0 && track.kind !== 'main') {
      const what = [track.automation.volume ? 'volume' : '', track.automation.pan ? 'pan' : ''].filter(Boolean).join(' and ');
      leftOut.push(item('automation', name, `${plural(track.automation.settings, 'setting')} of this track ${track.automation.settings === 1 ? 'is' : 'are'} automated in Live${what ? `, including its ${what}` : ''}. Automation is not carried over yet, so each setting keeps its value from the Set.`));
    }
    if (track.kind === 'main') return;

    if (!how || !id) {
      if (track.kind === 'midi') leftOut.push(item('track', name, `A MIDI track: it has to be audio first. ${ADVICE}`));
      else if (track.kind === 'group') leftOut.push(item('track', name, 'A group with nothing in it that is carried over.'));
      else leftOut.push(item('track', name, 'An audio track with no audio on it.'));
      return;
    }
    if (track.frozen && how !== 'stem') changed.push(item('track', name, `Frozen in Live. What Live rendered for it is not used: the track plays its own clips without its devices. ${ADVICE}`));

    const commands: BatchItem[] = [];
    const stem = how === 'stem';
    const kind: 'audio' | 'bus' | 'return' = how === 'bus' ? 'bus' : how === 'return' ? 'return' : 'audio';
    let what = kind === 'bus' ? 'A group in Live: a bus here' : kind === 'return' ? 'A return track' : stem ? 'From its exported file' : 'An audio track';
    if (kind === 'audio') {
      // Every audio track plays a part: its clips of Session View and its take lanes become that part's variants
      const partId = newId('prt');
      partIds.set(i, partId);
      const role = propose([`${name.replace(/[\\/]+/g, ' ')}.wav`]).parts[0]?.role ?? 'unknown';
      commands.push({ command: 'part.create', params: { name, role, id: partId } });
      commands.push({ command: 'track.create', params: { kind, name, ...colourOf(track.colorIndex), partId, id } });
    } else commands.push({ command: 'track.create', params: { kind, name, ...colourOf(track.colorIndex), id } });

    // The mix. An exported file already has its track's volume and pan in it.
    if (!stem) {
      const mixed = mix(track.mixer.volume, track.mixer.pan);
      if (mixed.volumeDb !== 0) commands.push({ command: 'track.setVolume', params: { trackId: id, volumeDb: mixed.volumeDb } });
      if (mixed.pan !== 0) commands.push({ command: 'track.setPan', params: { trackId: id, pan: mixed.pan } });
    }
    let mute = track.mixer.on === false;
    if (kind === 'return' && track.devices.length && !mute) {
      mute = true;
      changed.push(item('track', name, 'Muted here. Its effects are left out, and without them it would only make what is sent to it louder. Unmute it once it has an effect again.'));
    }
    if (mute) commands.push({ command: 'track.setMute', params: { trackId: id, mute: true } });
    if (kind !== 'return' || stem) {
      const bus = busOf(track);
      if (bus) commands.push({ command: 'track.routeTo', params: { trackId: id, outputTrackId: bus } });
    }
    if (track.kind === 'midi') what = 'A MIDI track in Live: audio here, from its exported file';
    else if (track.kind === 'return' && stem) what = 'A return track in Live: audio here, from its exported file';
    else if (track.kind === 'group' && stem) what = 'A group in Live: audio here, from its exported file';
    steps.push({ kind: 'track', commands, item: item('track', name, what), track: i });
  });

  //----------------------------------------------------------------------------
  // Sends. A send is taken after the track's volume, in Live as here, so an exported file sends as its track did.
  tracks.forEach((track, i) => {
    const id = trackIds[i];
    if (!id || carried[i] === 'return' || track.kind === 'return' || track.kind === 'main') return;
    const commands: BatchItem[] = [];
    track.mixer.sends.forEach((send, n) => {
      const to = returns[n];
      if (to === undefined || carried[to] !== 'return' || send.active === false || send.level === null || send.level <= SEND_OFF) return;
      commands.push({ command: 'track.setSend', params: { trackId: id, toTrackId: trackIds[to]!, levelDb: decibels(send.level, -100, 6) } });
    });
    if (commands.length) steps.push({ kind: 'sends', commands, item: item('sends', label(track, i), `${plural(commands.length, 'send')} to return tracks`), track: i });
  });
  returns.forEach((i) => {
    const sending = tracks[i]!.mixer.sends.filter((send) => send.active !== false && send.level !== null && send.level > SEND_OFF).length;
    if (sending && carried[i] === 'return') leftOut.push(item('sends', label(tracks[i]!, i), 'This return track sends to a return track in Live. Here only audio tracks and buses have sends.'));
  });

  //----------------------------------------------------------------------------
  // Clips
  const samples = summary.samples;
  const lost = new Map<number, { clips: number; tracks: Set<string> }>();
  const refused = new Map<string, string>();
  /** The asset for a clip's sample, or null when its file is not there to be had. */
  const sampleAsset = (clip: Clip, name: string): { id: string; whole: number | null } | null => {
    const sample: Sample | undefined = clip.sample === null ? undefined : samples[clip.sample];
    const note = (): null => {
      const entry = lost.get(clip.sample ?? -1) ?? { clips: 0, tracks: new Set<string>() };
      entry.clips++;
      entry.tracks.add(name);
      lost.set(clip.sample ?? -1, entry);
      return null;
    };
    if (!sample || sample.status !== 'found' || !sample.path) return note();
    const made = asset(sample.path);
    if ('refused' in made) {
      refused.set(sample.path, made.refused);
      return note();
    }
    const noted = clip.detail?.sampleFrames && clip.detail.sampleRate ? clip.detail.sampleFrames / clip.detail.sampleRate : null;
    return { id: made.id, whole: made.lengthSeconds ?? noted };
  };

  let warped = 0;
  let faded = 0;
  let songEnd = 0;
  tracks.forEach((track, i) => {
    const trackId = trackIds[i];
    const name = label(track, i);
    for (const clip of track.arrangementClips) if (clip.end !== null) songEnd = Math.max(songEnd, clip.end);
    if (!trackId) return;

    if (carried[i] === 'stem') {
      const path = stems.byTrack.get(i)!;
      const made = asset(path);
      if ('refused' in made) {
        leftOut.push(item('file', basename(path), `The exported file for the track "${name}" could not be used: ${made.refused}`));
        return;
      }
      steps.push({
        kind: 'clip', track: i, item: item('clip', `${name} › ${basename(path)}`, 'The exported file, from the start of the song.'),
        commands: [{ command: 'clip.add', params: { trackId, assetId: made.id, at: { beats: 0 }, id: newId('clp') } }],
      });
      return;
    }
    if (carried[i] !== 'audio') return;

    for (const clip of track.arrangementClips) {
      if (clip.kind !== 'audio') continue;
      const clipName = `${name} › ${printable(clip.name, 80) || 'a clip without a name'}`;
      if (clip.detail?.disabled) {
        leftOut.push(item('clip', clipName, 'Switched off in Live.'));
        continue;
      }
      const file = sampleAsset(clip, name);
      if (!file) continue;
      const placed = place(clip, file.whole, tempo);
      if (placed.leftOut) {
        leftOut.push(item('clip', clipName, placed.leftOut));
        continue;
      }
      for (const note of placed.notes) changed.push(item('clip', clipName, note));
      if (clip.warped) warped++;

      // Fades. Live's lengths are taken as beats: none has been seen in a Set yet.
      const fades = clip.detail!.fades;
      const beats = (length: number | null, isDefault: boolean | null): number => (isDefault === false && length !== null && length > 0 ? length : 0);
      const fadeIn = beats(fades.inLength, fades.defaultIn);
      const fadeOut = beats(fades.outLength, fades.defaultOut);
      if (fadeIn || fadeOut) faded++;
      const gainDb = decibels(clip.detail!.volume ?? 1, -100, 24);

      const commands: BatchItem[] = [];
      placed.pieces.forEach((piece, n) => {
        const clipId = newId('clp');
        const params: Record<string, unknown> = { trackId, assetId: file.id, at: { beats: piece.startBeats }, offsetSeconds: piece.offsetSeconds, lengthSeconds: piece.lengthSeconds, id: clipId };
        if (gainDb !== 0) params.gainDb = gainDb;
        commands.push({ command: 'clip.add', params });
        if (placed.stretch) commands.push({ command: 'clip.setStretch', params: { clipId, stretch: placed.stretch } });
        const last = n === placed.pieces.length - 1;
        const end = tempo.beatAt(tempo.secondsAt(piece.startBeats) + piece.playedSeconds);
        let fadeInSeconds = n === 0 && fadeIn ? tempo.secondsAt(piece.startBeats + fadeIn) - tempo.secondsAt(piece.startBeats) : 0;
        let fadeOutSeconds = last && fadeOut ? tempo.secondsAt(end) - tempo.secondsAt(Math.max(piece.startBeats, end - fadeOut)) : 0;
        // Together no longer than the clip plays
        const room = piece.playedSeconds * 0.999;
        if (fadeInSeconds + fadeOutSeconds > room) {
          const scale = room / (fadeInSeconds + fadeOutSeconds);
          fadeInSeconds *= scale;
          fadeOutSeconds *= scale;
        }
        if (fadeInSeconds > 0 || fadeOutSeconds > 0) commands.push({ command: 'clip.setFades', params: { clipId, fadeInSeconds, fadeOutSeconds } });
      });
      steps.push({ kind: 'clip', commands, item: item('clip', clipName, ''), track: i });
    }
  });
  if (warped) changed.push(item('warp', '', `${plural(warped, 'warped clip')} ${warped === 1 ? 'is' : 'are'} stretched by a different method from Live's. ${warped === 1 ? 'It keeps its' : 'They keep their'} timing but will sound slightly different.`));
  if (faded) changed.push(item('fades', '', `${plural(faded, 'clip')} ${faded === 1 ? 'has a fade' : 'have fades'}. The lengths are read as beats, which has not been checked against Live yet, and a curved fade becomes a straight one.`));

  //----------------------------------------------------------------------------
  // Variants: the clips of Session View and of the take lanes, for the part of their track
  let warpedVariants = 0;
  tracks.forEach((track, i) => {
    const partId = partIds.get(i);
    if (!partId || carried[i] !== 'audio') return;
    const name = label(track, i);
    const offered: { clip: Clip; from: string }[] = [
      ...track.sessionClips.map((clip) => ({ clip, from: 'Session View' })),
      ...track.takeLanes.flatMap((lane) => lane.clips.map((clip) => ({ clip, from: `the take lane "${printable(lane.name, 80)}"` }))),
    ];
    for (const { clip, from } of offered) {
      if (clip.kind !== 'audio') continue;
      const clipName = `${name} › ${printable(clip.name, 80) || 'a clip without a name'}`;
      const file = sampleAsset(clip, name);
      if (!file) continue;
      const part = region(clip, file.whole);
      if (!part) {
        leftOut.push(item('clip', clipName, `From ${from}: the Set does not say which part of its file it plays.`));
        continue;
      }
      const params: Record<string, unknown> = { partId, assetId: file.id, name: printable(clip.name, 200) || name, offsetSeconds: part.offsetSeconds, lengthSeconds: part.lengthSeconds, id: newId('var') };
      steps.push({ kind: 'variant', commands: [{ command: 'part.assignVariant', params }], item: item('variant', clipName, `From ${from}.`), track: i });
      if (clip.warped) warpedVariants++;
    }
  });

  if (warpedVariants) changed.push(item('variants', '', `${plural(warpedVariants, 'variant comes', 'variants come')} from ${warpedVariants === 1 ? 'a clip that is' : 'clips that are'} warped in Live. A variant does not carry the warp: stretching is set when it is placed in the song.`));

  // Files that are not there to be had
  for (const [index, entry] of lost) {
    const sample = samples[index];
    const where = `${plural(entry.clips, 'clip')} on ${[...entry.tracks].slice(0, 5).map((name) => `"${name}"`).join(', ')}${entry.tracks.size > 5 ? ' and other tracks' : ''} ${entry.clips === 1 ? 'is' : 'are'} left out.`;
    if (!sample) leftOut.push(item('file', '', `Clips that name no file: ${where}`));
    else if (sample.status === 'missing') leftOut.push(item('file', sample.name, `Missing: it is not where the Set says. ${where}`));
    else if (sample.status === 'outside') leftOut.push(item('file', sample.name, `Outside the Set's project folder, so it was not looked for. Use "Collect All and Save" in Live, or pick its folder when you import. ${where}`));
    else if (sample.status === 'no-path') leftOut.push(item('file', sample.name, `The Set does not say where it is. ${where}`));
    else leftOut.push(item('file', sample.name, `It could not be read: ${refused.get(sample.path ?? '') ?? 'the reason is not known'} ${where}`));
  }
  for (const path of stems.unmatched) leftOut.push(item('file', basename(path), 'No track in the Set has this name, so the file is not used.'));
  if (tracks.some((track, i) => carried[i] === 'stem')) changed.push(item('stems', '', 'Exported files start at the beginning of the song and play at their own level. This assumes they were exported from the start, with each track\'s volume and pan included.'));
  const unknownColours = tracks.filter((track, i) => carried[i] && track.kind !== 'main' && track.colorIndex !== null && liveColour(track.colorIndex) === null).length;
  if (unknownColours) leftOut.push(item('colours', '', `${plural(unknownColours, 'track')} ${unknownColours === 1 ? 'has' : 'have'} a colour that is not one of Live's ${LIVE_COLOURS}. ${unknownColours === 1 ? 'It is' : 'They are'} shown in the colour of what ${unknownColours === 1 ? 'it is' : 'they are'}.`));

  //----------------------------------------------------------------------------
  // Sections, from the locators: each runs to the next one, the last to the end of the song
  {
    const found = summary.locators.filter((locator) => locator.time !== null && locator.time >= 0).map((locator) => ({ name: locator.name, time: locator.time! })).sort((a, b) => a.time - b.time);
    const placedAt: { name: string; bar: number }[] = [];
    const taken = new Set<number>();
    let moved = 0;
    for (const locator of found) {
      const bar = Math.round(locator.time / barBeats) + 1;
      if (Math.abs(locator.time - (bar - 1) * barBeats) > 0.001) moved++;
      if (taken.has(bar)) leftOut.push(item('locator', printable(locator.name, 200), `Another locator is already in bar ${bar}: only one section can begin there.`));
      else {
        taken.add(bar);
        placedAt.push({ name: locator.name, bar });
      }
    }
    const lastBar = Math.max(Math.ceil(songEnd / barBeats), 1);
    placedAt.forEach((section, n) => {
      const next = placedAt[n + 1];
      const lengthBars = Math.max(1, (next ? next.bar : Math.max(lastBar + 1, section.bar + 1)) - section.bar);
      const name = printable(section.name, 200) || `Section ${n + 1}`;
      steps.push({
        kind: 'section', item: item('section', name, lengthBars === 1 ? `Bar ${section.bar}` : `Bars ${section.bar} to ${section.bar + lengthBars - 1}`),
        commands: [{ command: 'section.create', params: { name, startBar: section.bar, lengthBars, id: newId('sec') } }],
      });
    });
    if (moved) changed.push(item('sections', '', `${plural(moved, 'locator')} ${moved === 1 ? 'is' : 'are'} not at the start of a bar in Live. Sections begin on a bar, so the nearest bar is used.`));
  }

  //----------------------------------------------------------------------------
  // The main track
  const main = tracks.find((track) => track.kind === 'main');
  if (main) {
    const own = main.automation.settings - (summary.tempo.changes ? 1 : 0) - (summary.timeSignature?.changes ? 1 : 0);
    if (own > 0) leftOut.push(item('automation', printable(main.name, 200) || 'Main', `${plural(own, 'setting')} of the main track ${own === 1 ? 'is' : 'are'} automated in Live. Automation is not carried over yet.`));
    const mixed = mix(main.mixer.volume, main.mixer.pan);
    if (options.masterTrackId && mixed.volumeDb !== 0) {
      steps.push({ kind: 'master', commands: [{ command: 'track.setVolume', params: { trackId: options.masterTrackId, volumeDb: mixed.volumeDb } }], item: item('master', '', `The main track's volume: ${mixed.volumeDb.toFixed(1).replace('-', '\u2212')} dB`) });
    }
    if (mixed.pan !== 0) leftOut.push(item('master', '', 'The main track is panned to one side in Live. Here the master has no pan.'));
  }

  const create: LiveSetPlan['create'] = { folder: options.projectFolder, name: options.name, source: 'ableton' };
  if (options.sampleRate) create.sampleRate = options.sampleRate;
  create.bpm = map.points[0]!.bpm;
  return { create, files, steps, changed, leftOut };
}

//==============================================================================
// The report

/**
 * The report for a plan, once it is known which steps the engine refused. A track is listed with what came with
 * it; a step that was refused is listed as left out, with the engine's reason.
 */
export function importReport(plan: LiveSetPlan, refused: { step: Step; why: string }[] = []): ImportReport {
  const failed = new Map(refused.map((entry) => [entry.step, entry.why]));
  const onTrack = new Map<number, { clips: number; pieces: number; variants: number }>();
  for (const step of plan.steps) {
    if (failed.has(step) || step.track === undefined || (step.kind !== 'clip' && step.kind !== 'variant')) continue;
    const counts = onTrack.get(step.track) ?? { clips: 0, pieces: 0, variants: 0 };
    if (step.kind === 'clip') {
      counts.clips++;
      counts.pieces += step.commands.filter((command) => command.command === 'clip.add').length;
    } else counts.variants++;
    onTrack.set(step.track, counts);
  }

  const carriedOver: ReportItem[] = [];
  const leftOut = [...plan.leftOut];
  for (const step of plan.steps) {
    const why = failed.get(step);
    if (why !== undefined) {
      leftOut.push(item(step.item.kind, step.item.name, `It could not be imported: ${why}`));
      continue;
    }
    if (step.kind === 'clip' || step.kind === 'variant') continue;
    if (step.kind !== 'track' || step.track === undefined) {
      carriedOver.push(step.item);
      continue;
    }
    const counts = onTrack.get(step.track);
    const with_ = [];
    if (counts?.clips) with_.push(counts.pieces === counts.clips ? plural(counts.clips, 'clip') : `${plural(counts.clips, 'clip')} of Live's as ${plural(counts.pieces, 'clip')}`);
    if (counts?.variants) with_.push(plural(counts.variants, 'variant'));
    carriedOver.push(item(step.item.kind, step.item.name, with_.length ? `${step.item.note}, with ${with_.join(' and ')}` : step.item.note));
  }

  const fitted = (list: ReportItem[], what: string): ReportItem[] => (list.length <= MOST_ITEMS ? list : [...list.slice(0, MOST_ITEMS - 1), item('more', '', `And ${list.length - MOST_ITEMS + 1} more ${what}.`)]);
  return { carriedOver: fitted(carriedOver, 'things carried over'), changed: fitted(plan.changed, 'changes'), leftOut: fitted(leftOut, 'things left out') };
}

/** The report as text, ending with a line break. Safe to print: it holds no control characters from the Set. */
export function formatImportReport(report: ImportReport): string {
  const lines: string[] = [];
  const list = (title: string, items: ReportItem[]): void => {
    lines.push(`${title} (${items.length})`);
    if (!items.length) lines.push('  nothing');
    for (const entry of items) lines.push(`  ${printable(entry.kind, 60)}${entry.name ? ` ${printable(entry.name, 300)}` : ''}${entry.note ? `: ${printable(entry.note, 600)}` : ''}`);
    lines.push('');
  };
  list('Carried over', report.carriedOver);
  list('Changed on the way', report.changed);
  list('Left out', report.leftOut);
  return `${lines.join('\n')}`;
}
