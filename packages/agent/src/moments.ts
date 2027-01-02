// Moments: the small moves at the places where the song changes, which are the second half of Arrange. The model
// says which move goes where; the commands that carry it out are worked out here, from the song's own clips, with
// the commands that take it out again. So a moment can be dropped and brought back by the user at a press, with no
// model at work, and what a move does is the same every time.
//
// What a move adds sits on the Flair tracks, which play into one bus: muting that bus gives the song without what
// was added. A move that takes something away from the song's own tracks (a drop-out) or changes what they play
// there (a lift, a stutter, a glitch, a filter) is not on those tracks: dropping the moment puts it back. A stutter's
// slices are clips of the track itself, and a glitch or a filter is a device at the head of the track's own effects
// with a line drawn for the moment: so what they make goes through the track's effects, its fader and its pan.
import type { Analysis, Clip, Commands, Part, Project, Section, Track, Variant } from '../../protocol/src/generated.ts';
import { clipSpan, Tempo, type ClipSpan } from '../../protocol/src/time.ts';
import { beatsPerBar } from './say.ts';
import { keyFits, kindWords, type Sample } from './samples.ts';
import type { Flair } from './stages.ts';

export interface Step {
  command: string;
  params: Record<string, unknown>;
}

export type Move = 'drop_out' | 'throw' | 'tail' | 'fill' | 'stutter' | 'swell' | 'lift' | 'double' | 'sample' | 'made' | 'glitch' | 'filter';
/** "sample" is offered only where the user has a folder of sounds: see `movesFor`. */
export const moves: Move[] = ['drop_out', 'throw', 'tail', 'fill', 'stutter', 'swell', 'lift', 'double', 'sample', 'made', 'glitch', 'filter'];
export const movesFor = (samples: boolean): Move[] => moves.filter((move) => samples || move !== 'sample');
export const moveNames: Record<Move, string> = { drop_out: 'Drop-out', throw: 'Throw', tail: 'Tail', fill: 'Fill', stutter: 'Stutter', swell: 'Swell', lift: 'Lift', double: 'Double', sample: 'Sample', made: 'Made sound', glitch: 'Glitch', filter: 'Filter' };

/** What the glitch device does to the last beat or bar before a section, as the model names it. */
export const glitchKinds = ['repeat', 'tape_stop', 'crush'] as const;
export type GlitchKind = (typeof glitchKinds)[number];

/** The sounds the app makes itself, as the model names them. */
export const madeSounds = ['riser', 'downer', 'sub_drop', 'impact'] as const;
export type MadeSound = (typeof madeSounds)[number];
export const brightWords = ['dull', 'middle', 'bright'] as const;
export type Bright = (typeof brightWords)[number];
/** The recipe of a made sound, as the engine's asset.make takes it. */
export type SoundRecipe = Commands['asset.make']['params']['recipe'];

/** What the model says of a move. Which of these a move reads is said in `moveHelp`. */
export interface MoveSpec {
  move: Move;
  /** The section the move leads into: it happens at that section's first bar. */
  section_id: string;
  length?: 'beat' | 'bar';
  length_beats?: number;
  track_id?: string;
  track_ids?: string[];
  keep_track_ids?: string[];
  effect?: 'echo' | 'reverb';
  variant_id?: string;
  bars?: number;
  from_seconds?: number;
  slice?: '1/8' | '1/16' | '1/32';
  glitch?: GlitchKind;
  filter?: 'close' | 'open';
  gain_db?: number;
  sample_id?: string;
  sound?: MadeSound;
  bright?: Bright;
  tone?: boolean;
}

/** What a move is given that is not in the project: worked out or fetched before it is built. */
export interface Given {
  /** A double: how tightly the two recordings are played. null: it can't be told. */
  tight?: Tightness | null;
  /** A sample: the sound of the user's folder, and the asset it is in the project as. */
  sample?: { sample: Sample; assetId: string };
  /** A made sound: the asset the engine made of its recipe. */
  made?: { assetId: string };
  /** A filter: how it is set for each track, from what the track sounds like there (see `filterFit`). Closed at 250 Hz from all the way open where it is not said. */
  filters?: Record<string, FilterFit>;
}

export const moveHelp: Record<Move, string> = {
  drop_out: 'drop_out: everything stops just before the section, so that it lands harder. "length": "beat" (usual) or "bar". "keep_track_ids": tracks that play through, such as a voice that holds its note.',
  throw: 'throw: the last bit of one track before the section is sent into an echo or a reverb that rings on over the change. "track_id"; "length_beats" from 0.5 to 4 (1 if left out); "effect": "echo" (usual) or "reverb".',
  tail: 'tail: for a step down. The last beat or bar of one to four tracks rings out in a long reverb over the start of the quieter section, so that the loud one does not just stop. "track_ids"; "length": "bar" (usual) or "beat".',
  fill: 'fill: a recording that is used nowhere plays in the last bar or two before the section. "variant_id"; "bars": 1 (usual) or 2; "from_seconds": where in the recording it starts, 0 if left out.',
  stutter: 'stutter: one track repeats a short slice in the last beat or two before the section, in place of what it played there, through its own effects and pan. "track_id"; "slice": "1/8" (usual) or "1/16"; "length_beats": 1 (usual) or 2.',
  swell: 'swell: what one track plays first in the section is turned round and swells up to the section\'s first beat, pulling into its entry: a voice\'s first word, a hit, a chord. "track_id"; "length_beats" from 1 to 8 (one bar if left out); "effect": "reverb" lets it swell in a long reverb instead of dry.',
  double: 'double: through the section a second recording of one track\'s part plays beside the one that is there, the one to the left and the other to the right: the part gets wide. "track_id", and in "variant_id" another variant of the same part (get_parts lists them). The app compares the two first and refuses a pair that is not played tightly enough; a section that comes back can be doubled each time.',
  sample: 'sample: one of the user\'s own sounds (get_samples lists them) is put at the change, its top on the section\'s first beat: a riser leads up to it and is stretched a little to whole bars, an impact lands on it, a downer falls away from it. "sample_id". A sound with a pitch is used only where its key fits the song\'s.',
  made: 'made: a sound the app makes itself, for a change the song has nothing of its own for. "sound": "riser" (noise that gets louder and brighter over the bars before the section, up to its first beat), "downer" (the other way round, falling away from the first beat), "sub_drop" (one low note that falls from the first beat) or "impact" (a thump under a burst of noise on the first beat). "bars": 1, 2, 4 or 8 (a riser and a downer 2 if left out, an impact 2, a sub drop 1). "bright": "dull", "middle" (usual) or "bright": how bright a riser ends and the others begin. "tone": true builds a riser or a downer on the song\'s key note instead of noise alone; a sub drop and an impact follow the key by themselves.',
  glitch: 'glitch: the last beat or bar of one to four tracks before the section goes through a glitch device at the head of each track\'s own effects, in place of what they played there. "track_ids"; "glitch": "repeat" (their first slice again and again: "slice" "1/8", "1/16" (usual) or "1/32"), "tape_stop" (they slow down to a standstill, like a tape that is stopped, just before the section lands) or "crush" (they get coarse and gritty); "length": "beat" (usual) or "bar".',
  filter: 'filter: the last bar or two of one to four tracks before the section goes through a low-pass filter at the head of each track\'s own effects, in place of what they played there. For tracks with top: a voice, a synth, a guitar, hats. A bass line or a kick sounds under where the filter closes, and the move is refused there. "track_ids"; "filter": "close" (they get duller and duller until the section lands: into a quieter section, or before one that should hit) or "open" (they begin dull and clear up into the section); "bars": 1 (usual) or 2.',
  lift: 'lift: one to four tracks play a little louder through the section. "track_ids"; "gain_db" from 0.5 to 3 (3 if left out). Of one track, under 2.5 dB is not heard in the mix and is taken out again.',
};

export type MomentState = 'proposed' | 'kept' | 'dropped';

/** One move at one change of section, with what puts it in and what takes it out. */
export interface Moment {
  id: string;
  sectionId: string;
  sectionName: string;
  /** The bar the section begins at. */
  bar: number;
  move: Move;
  /** What it does, in a sentence the user reads. */
  words: string;
  /** Why the model chose it, in its words. */
  why: string;
  state: MomentState;
  /** The step in loudness into the section, in LU, before the move and with it. null: one side of the change is silent. */
  stepBefore: number | null;
  stepAfter: number | null;
  /** The commands that put it in, and those that take it out again. */
  apply: Step[];
  undo: Step[];
  /** A double: the stretch of the track that is moved to one side while its second recording plays on the other. */
  pan?: PanStretch;
  /**
   * The copies it put on a Flair track, each with the track its sound was taken from. A copy does not go through
   * that track's fader, so its gain makes up for it: when the fader is moved later, the copy's gain follows.
   */
  copies?: Array<{ clipId: string; trackId: string }>;
  /** The project's revision after the step that put it in: where it stands in the list of what was done. */
  revision: number;
  at: string;
}

/**
 * A stretch of a track that a move pans to one side. The pan of a track is one line of points for the whole song, so
 * what is sent is worked out against the line as it is when the move goes in or out: see `panSteps`.
 */
export interface PanStretch {
  trackId: string;
  fromBeat: number;
  toBeat: number;
  value: number;
}

/** Two recordings of the same part, over the same stretch of each: what is compared to tell how tightly they are played. */
export interface TakePair {
  a: { assetId: string; fromSeconds: number };
  b: { assetId: string; fromSeconds: number };
  seconds: number;
}

/** How tightly two recordings are played: how alike the places are where their sounds start (1: the same), and how late the second is. */
export interface Tightness {
  alike: number;
  lateMs: number;
}

/** Tight enough to double: less alike, or further apart, and the two are heard as two players, not as one part made wide. */
export const tightEnough = { alike: 0.5, lateMs: 30 };
/** How far to each side a doubled part sits: 1 is all the way. */
export const doubleWidth = 0.7;

/** A move can't be made as it was asked for: said to the model, in words it can act on. */
export class MoveError extends Error {}
const no = (words: string): never => {
  throw new MoveError(words);
};

export const flairBus = 'Flair';
export const flairTracks = {
  dry: 'Flair dry',
  echo: 'Flair echo',
  space: 'Flair space',
  left: 'Flair left',
  right: 'Flair right',
} as const;
type FlairTrack = keyof typeof flairTracks;

// Tracks that a glitch or a filter was copied to before those two worked in the track itself. A project made then
// may still have them: they stay Flair tracks.
const formerFlair = ['Flair repeat 1/8', 'Flair repeat 1/16', 'Flair repeat 1/32', 'Flair tape stop', 'Flair tape stop, a bar', 'Flair crush', 'Flair filter close', 'Flair filter close, 2 bars', 'Flair filter open', 'Flair filter open, 2 bars'];

/** A track that holds what moves add, or the bus they play into. */
export const isFlair = (track: Pick<Track, 'name'>): boolean => track.name === flairBus || (Object.values(flairTracks) as string[]).includes(track.name) || formerFlair.includes(track.name);

/**
 * The effects that belong to a moment: the glitch and the filter sweep. A move puts one at the head of a track's own
 * effects, with a line drawn for the moment, so that what it makes goes through the track's effects, fader and pan.
 * A stage does not put them in, set them or take them out: the moment is kept or dropped as a whole.
 */
export const momentEffects = ['glitch', 'sweep'];

/** What sits on the echo and the space track: the effect alone is heard, since the sound itself plays on its own track. */
const flairEffects: Partial<Record<FlairTrack, { type: string; parameters: Record<string, number | boolean | string> }>> = {
  echo: { type: 'delay', parameters: { sync: true, note: '1/4', feedbackPercent: 45, lowCutHz: 200, highCutHz: 6000, mixPercent: 100 } },
  space: { type: 'reverb', parameters: { preDelayMs: 20, decaySeconds: 3.5, sizePercent: 70, mixPercent: 100 } },
};

/** Where the tracks of a doubled part's second recording sit. */
const flairPans: Partial<Record<FlairTrack, number>> = { left: -doubleWidth, right: doubleWidth };

const letters = '0123456789abcdefghijklmnopqrstuvwxyz';
/** An id as the engine takes them: a prefix and twelve letters or digits. */
export const newId = (prefix: string): string => `${prefix}_${Array.from({ length: 12 }, () => letters[Math.floor(Math.random() * letters.length)]).join('')}`;

const eps = 1e-6;
/**
 * A hundredth of a beat: what a clip may reach into a stretch, or past its end, and still count as not playing
 * there. Clips that were cut on a beat end a few millionths of a second off it (a length in seconds, rounded), and
 * the engine cuts no clip within a thousandth of a second of its edge: a move that took such a sliver for sound
 * failed on it (two in the owner's run of 2027-01-02, and a double that copied one).
 */
const hair = 0.01;
// How long before a section a glitch goes off, and a closed filter lets go. The engine moves an effect's number every
// 64 samples, so a point is heard up to a millisecond and a half after its beat: these land before the section. The
// filter takes a few milliseconds more to open.
const glitchEarly = 0.0015;
const sweepEarly = 0.006;
// Short enough not to be heard as a fade, long enough that a cut does not click
const cutFade = 0.005;
const round = (beats: number): number => Math.round(beats * 1e6) / 1e6;
const list = (names: string[]): string => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const quoted = (names: string[]): string => list(names.map((name) => `"${name}"`));

interface Built {
  apply: Step[];
  undo: Step[];
  words: string;
  /** A double: the stretch of the track that moves to one side. Its steps are not in apply and undo: `panSteps` gives them. */
  pan?: PanStretch;
  /** The copies made on Flair tracks, each with the track its clip is on: see `Moment.copies`. */
  copies?: Array<{ clipId: string; trackId: string }>;
}

// The pan moves to its side over this many beats before the stretch, and back over as many at its end: no click
const panRamp = 0.125;

const valueAt = (points: ReadonlyArray<{ beat: number; value: number }>, beat: number): number => {
  if (beat <= points[0]!.beat) return points[0]!.value;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (beat <= b.beat) return b.beat - a.beat < eps ? b.value : a.value + ((b.value - a.value) * (beat - a.beat)) / (b.beat - a.beat);
  }
  return points.at(-1)!.value;
};

/**
 * The steps that pan a stretch of a track to its side ("in"), or back to where the track sits ("out"), with the
 * rest of the track's pan line left as it is. Worked out against the project as it is now: two doubles on one
 * track share the line, and either can go out first.
 */
export function panSteps(project: Project, pan: PanStretch, way: 'in' | 'out'): Step[] {
  const track = project.tracks.find((one) => one.id === pan.trackId);
  if (!track) return [];
  const target = { kind: 'pan' as const };
  const lane = track.automation.find((one) => one.target.kind === 'pan');
  const old = lane?.points ?? [];
  const was = (beat: number): number => (old.length ? valueAt(old, beat) : track.pan);
  const from = Math.max(0, pan.fromBeat - panRamp);
  const value = way === 'in' ? pan.value : track.pan;
  const points = [
    ...old.filter((point) => point.beat < from - eps || point.beat > pan.toBeat + eps),
    { beat: round(from), value: was(from) },
    { beat: round(pan.fromBeat), value },
    { beat: round(pan.toBeat - panRamp), value },
    { beat: round(pan.toBeat), value: was(pan.toBeat) },
  ].sort((a, b) => a.beat - b.beat);
  // Nothing of the line is off the track's own pan any more: the line goes, and the plain pan is heard and can be set
  if (points.every((point) => Math.abs(point.value - track.pan) < 1e-9)) return lane ? [{ command: 'automation.clear', params: { trackId: track.id, target } }] : [];
  return [{ command: 'automation.setPoints', params: { trackId: track.id, target, points } }];
}

const idOf = (step: Step, key: string): string | null => (typeof step.params[key] === 'string' ? (step.params[key] as string) : null);

/** The steps that put a moment in, or take it out, as the project is now. */
export function stepsOf(project: Project, moment: Pick<Moment, 'apply' | 'undo' | 'pan'>, way: 'in' | 'out'): Step[] {
  if (way === 'in') {
    // A Flair track the moment made is not taken out with it: put in again, the moment finds it there, as it was
    // set up then
    const there = new Set(project.tracks.map((track) => track.id));
    const made = new Set(moment.apply.flatMap((step) => (step.command === 'track.create' && there.has(idOf(step, 'id') ?? '') ? [idOf(step, 'id')!] : [])));
    const setsUp = (step: Step): boolean =>
      (step.command === 'track.create' && made.has(idOf(step, 'id') ?? '')) || (['track.routeTo', 'plugin.insert', 'track.setPan'].includes(step.command) && made.has(idOf(step, 'trackId') ?? ''));
    return [...moment.apply.filter((step) => !setsUp(step)), ...(moment.pan ? panSteps(project, moment.pan, 'in') : [])];
  }
  const clips = new Map(project.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, clip] as const)));
  const undo = moment.undo.flatMap((step): Step[] => {
    const clip = clips.get(idOf(step, 'clipId') ?? '');
    const put = moment.apply.filter((one) => one.command === step.command && idOf(one, 'clipId') === idOf(step, 'clipId'));
    if (!clip || !put.length) return [step];
    // A lift is taken off the gain the clip has now: what a later stage did to it since stays
    if (step.command === 'clip.setGain') {
      const lifted = (put.at(-1)!.params.gainDb as number) - (step.params.gainDb as number);
      return [{ command: step.command, params: { ...step.params, gainDb: Math.max(-100, Math.min(24, Math.round((clip.gainDb - lifted) * 10) / 10)) } }];
    }
    // A fade the move set comes back only if it is still as the move set it
    if (step.command === 'clip.setFades') {
      const params = { ...step.params };
      for (const key of ['fadeInSeconds', 'fadeOutSeconds'] as const) {
        const set = put.findLast((one) => typeof one.params[key] === 'number')?.params[key] as number | undefined;
        if (set !== undefined && Math.abs(clip[key] - set) > 1e-6) delete params[key];
      }
      return 'fadeInSeconds' in params || 'fadeOutSeconds' in params ? [{ command: step.command, params }] : [];
    }
    return [step];
  });
  return [...(moment.pan ? panSteps(project, moment.pan, 'out') : []), ...undo];
}

// The steps that change which clips there are, and where they begin and end
const shaping = ['clip.split', 'clip.trim', 'clip.delete', 'clip.add'];
const shaped = (steps: readonly Step[]): string[] =>
  steps.flatMap((step) => (shaping.includes(step.command) ? [idOf(step, 'clipId'), idOf(step, 'newId'), step.command === 'clip.add' ? idOf(step, 'id') : null].filter((id): id is string => id !== null) : []));

/**
 * A moment that stands in the way of taking another out, or of putting it in again: one that was made later and
 * cut, split or took out a clip this one's steps name. Its own steps count on the song as this one left it, so it
 * goes first. null: nothing is in the way.
 */
export function inTheWay(moment: Moment, all: readonly Moment[], way: 'in' | 'out'): Moment | null {
  const steps = way === 'in' ? moment.apply : moment.undo;
  const mine = new Set(shaped(steps));
  // A lifted clip that was split since: its other piece would keep the lift
  const lifted = new Set(way === 'out' ? steps.flatMap((step) => (step.command === 'clip.setGain' ? [idOf(step, 'clipId')!] : [])) : []);
  for (const other of standing(all)) {
    if (other.id === moment.id || other.revision <= moment.revision) continue;
    if (shaped([...other.apply, ...other.undo]).some((id) => mine.has(id))) return other;
    if (other.apply.some((step) => step.command === 'clip.split' && lifted.has(idOf(step, 'clipId') ?? ''))) return other;
  }
  return null;
}

/** The sums of one build: the project as it is, and the Flair tracks that are made on the way. */
class Build {
  readonly apply: Step[] = [];
  /** In the order they are to be done: what was done last is taken out first. */
  readonly undo: Step[] = [];
  readonly tempo: Tempo;
  readonly per: number;
  readonly project: Project;
  readonly id: (prefix: string) => string;
  /** The copies made on Flair tracks, each with the track its clip is on. */
  readonly copies: Array<{ clipId: string; trackId: string }> = [];
  private readonly made = new Map<string, string>();

  constructor(project: Project, id: (prefix: string) => string) {
    this.project = project;
    this.id = id;
    this.tempo = new Tempo(project.tempoMap);
    this.per = beatsPerBar(project);
  }

  span(clip: Clip): ClipSpan {
    return clipSpan(clip, this.tempo);
  }

  /** The song's own audio tracks: not the Flair tracks. */
  own(): Track[] {
    return this.project.tracks.filter((track) => track.kind === 'audio' && !isFlair(track));
  }

  track(id: string | undefined, what: string): Track {
    const track = this.project.tracks.find((one) => one.id === id);
    if (!track) return no(`${what} needs a track of the project: there is no track ${id ?? '(none given)'}. get_project lists the tracks with their ids.`);
    if (track.kind !== 'audio' || isFlair(track)) return no(`${what} takes one of the song's own audio tracks. "${track.name}" is ${isFlair(track) ? 'a Flair track' : `a ${track.kind}`}.`);
    return track;
  }

  /** The id of a Flair track, which is made, routed and given its effect if it is not there. */
  flair(which: FlairTrack): string {
    const named = (name: string): string | undefined => this.made.get(name) ?? this.project.tracks.find((track) => track.name === name)?.id;
    let bus = named(flairBus);
    if (!bus) {
      bus = this.id('trk');
      this.made.set(flairBus, bus);
      this.apply.push({ command: 'track.create', params: { kind: 'bus', name: flairBus, id: bus } });
    }
    const name = flairTracks[which];
    let id = named(name);
    if (!id) {
      id = this.id('trk');
      this.made.set(name, id);
      this.apply.push({ command: 'track.create', params: { kind: 'audio', name, id } }, { command: 'track.routeTo', params: { trackId: id, outputTrackId: bus } });
      const effect = flairEffects[which];
      if (effect) this.apply.push({ command: 'plugin.insert', params: { trackId: id, type: effect.type, parameters: effect.parameters } });
      const pan = flairPans[which];
      if (pan !== undefined) this.apply.push({ command: 'track.setPan', params: { trackId: id, pan } });
    }
    return id;
  }

  /** What the faders do to a track's clips, in dB: its own and those of the buses it plays into. Not the master's. */
  private level(trackId: string | null | undefined): number {
    let sum = 0;
    const seen = new Set<string>();
    for (let id = trackId; id && !seen.has(id); ) {
      seen.add(id);
      const track = this.project.tracks.find((one) => one.id === id);
      if (!track || track.kind === 'master') break;
      sum += track.volumeDb;
      id = track.outputTrackId;
    }
    return sum;
  }

  /**
   * The gain of a clip's copy on a Flair track, `more` dB over the clip's own: so that the copy is as loud there as
   * the clip is on its own track, whose fader the copy does not go through. (Its pan and its effects it does not
   * go through either, and those a clip can't make up for.)
   */
  gainThere(clip: Clip, toTrackId: string, more = 0): number {
    const own = this.project.tracks.find((one) => one.clips.some((other) => other.id === clip.id));
    // A Flair track made in this build is at 0, and plays into the Flair bus, which may be there already
    const there = this.project.tracks.some((one) => one.id === toTrackId) ? this.level(toTrackId) : this.level(this.project.tracks.find((one) => one.name === flairBus)?.id);
    return Math.max(-100, Math.min(24, Math.round((clip.gainDb + more + this.level(own?.id) - there) * 10) / 10));
  }

  private copied(clip: Clip, id: string): void {
    const own = this.project.tracks.find((one) => one.clips.some((other) => other.id === clip.id));
    if (own) this.copies.push({ clipId: id, trackId: own.id });
  }

  /**
   * A copy of what a clip plays from one beat to another, on another track, moved later by `shift` beats. The copy
   * is the clip whole, stretched as it is, and then cut to the stretch: so it plays just what the clip plays there.
   */
  copy(clip: Clip, toTrackId: string, from: number, to: number, shift = 0, fade = cutFade, other?: { assetId: string; laterSeconds: number }): string {
    const span = this.span(clip);
    const a = Math.max(from, span.fromBeat);
    const b = Math.min(to, span.toBeat);
    const id = this.id('clp');
    // Of another recording of the same part: the same stretch of it, which lies `laterSeconds` further into its file
    const later = other?.laterSeconds ?? 0;
    this.copied(clip, id);
    this.apply.push({ command: 'clip.add', params: { trackId: toTrackId, assetId: other?.assetId ?? clip.assetId, at: { beats: round(clip.startBeats + shift) }, offsetSeconds: round(clip.offsetSeconds + later), lengthSeconds: clip.lengthSeconds, gainDb: this.gainThere(clip, toTrackId), id } });
    const stretch = clip.stretch?.markers && later ? { ...clip.stretch, markers: clip.stretch.markers.map((marker) => ({ ...marker, seconds: round(marker.seconds + later) })) } : clip.stretch;
    if (stretch) this.apply.push({ command: 'clip.setStretch', params: { clipId: id, stretch } });
    const trim: Record<string, unknown> = { clipId: id };
    if (a > span.fromBeat + eps) trim.start = { beats: round(a + shift) };
    if (b < span.toBeat - eps) trim.end = { beats: round(b + shift) };
    if (trim.start || trim.end) this.apply.push({ command: 'clip.trim', params: trim });
    const seconds = this.tempo.secondsAt(b) - this.tempo.secondsAt(a);
    const f = Math.min(fade, seconds / 4);
    this.apply.push({ command: 'clip.setFades', params: { clipId: id, fadeInSeconds: f, fadeOutSeconds: f } });
    this.undo.unshift({ command: 'clip.delete', params: { clipId: id } });
    return id;
  }

  /**
   * What a clip plays from one beat to another, turned round, on another track: it ends at `until` as far before it
   * as the piece began after `from`, so what sounded first sounds last. It fades in over most of its length.
   */
  turned(clip: Clip, toTrackId: string, from: number, to: number, until: number, gainDb: number): string {
    const span = this.span(clip);
    const a = Math.max(from, span.fromBeat);
    const b = Math.min(to, span.toBeat);
    const offset = span.sourceAt(a);
    const id = this.id('clp');
    this.copied(clip, id);
    const at = until - (b - from);
    this.apply.push({ command: 'clip.add', params: { trackId: toTrackId, assetId: clip.assetId, at: { beats: round(at) }, offsetSeconds: round(offset), lengthSeconds: round(span.sourceAt(b) - offset), gainDb, id } });
    if (clip.stretch) this.apply.push({ command: 'clip.setStretch', params: { clipId: id, stretch: clip.stretch } });
    const seconds = this.tempo.secondsAt(at + b - a) - this.tempo.secondsAt(at);
    this.apply.push({ command: 'clip.setReversed', params: { clipId: id, reversed: true } }, { command: 'clip.setFades', params: { clipId: id, fadeInSeconds: round(seconds * 0.8), fadeOutSeconds: Math.min(cutFade, seconds / 4) } });
    this.undo.unshift({ command: 'clip.delete', params: { clipId: id } });
    return id;
  }

  /**
   * What a clip plays from one beat to another, as a clip of its own on the clip's own track, at another beat. It
   * goes through the track's effects, fader and pan as the clip does.
   */
  piece(clip: Clip, track: Track, from: number, to: number, at: number, fade: number): string {
    const span = this.span(clip);
    const a = span.sourceAt(Math.max(from, span.fromBeat));
    const b = span.sourceAt(Math.min(to, span.toBeat));
    const id = this.id('clp');
    // (A clip that plays backwards: its later beat is earlier in the file)
    this.apply.push({ command: 'clip.add', params: { trackId: track.id, assetId: clip.assetId, at: { beats: round(at) }, offsetSeconds: round(Math.min(a, b)), lengthSeconds: round(Math.abs(b - a)), gainDb: clip.gainDb, id } });
    if (clip.stretch) this.apply.push({ command: 'clip.setStretch', params: { clipId: id, stretch: clip.stretch } });
    if (clip.reversed) this.apply.push({ command: 'clip.setReversed', params: { clipId: id, reversed: true } });
    const seconds = this.tempo.secondsAt(at + to - from) - this.tempo.secondsAt(at);
    const f = Math.min(fade, seconds / 4);
    this.apply.push({ command: 'clip.setFades', params: { clipId: id, fadeInSeconds: f, fadeOutSeconds: f } });
    this.undo.unshift({ command: 'clip.delete', params: { clipId: id } });
    return id;
  }

  /** The beat that lies some seconds before another. */
  before(beat: number, seconds: number): number {
    return round(this.tempo.beatsAt(this.tempo.secondsAt(beat) - seconds));
  }

  /**
   * A moment's device: an effect at the head of a track's own effects, with a line for one of its numbers. Outside
   * the line's stretch the number is at rest, and the device lets the sound pass as it is. Taking the device out
   * takes its line with it.
   */
  device(track: Track, type: string, parameters: Record<string, number | boolean | string>, parameterId: string, points: Array<{ beat: number; value: number }>): string {
    const id = this.id('plg');
    this.apply.push(
      { command: 'plugin.insert', params: { trackId: track.id, type, index: 0, parameters, id } },
      { command: 'automation.setPoints', params: { trackId: track.id, target: { kind: 'parameter', pluginId: id, parameterId }, points: points.map((point) => ({ beat: round(point.beat), value: point.value })) } },
    );
    this.undo.unshift({ command: 'plugin.remove', params: { pluginId: id } });
    return id;
  }

  /** The clips of a track that play somewhere from one beat to another. */
  playing(track: Track, from: number, to: number): Clip[] {
    return track.clips.filter((clip) => {
      const span = this.span(clip);
      return Math.min(span.toBeat, to) - Math.max(span.fromBeat, from) > hair;
    });
  }

  /** Takes what a track plays from one beat to another out of it. Returns whether anything played there. */
  cut(track: Track, from: number, to: number): boolean {
    const clips = this.playing(track, from, to);
    for (const clip of clips) {
      const span = this.span(clip);
      // (A sliver of the clip before the stretch or after it goes with what is taken out: it could not be cut off)
      const before = span.fromBeat < from - hair;
      const after = span.toBeat > to + hair;
      const fades = { clipId: clip.id, fadeInSeconds: clip.fadeInSeconds, fadeOutSeconds: clip.fadeOutSeconds };
      if (before && after) {
        // The middle goes: the clip is cut in three, and the last third is a clip of its own from here on
        const middle = this.id('clp');
        const rest = this.id('clp');
        this.apply.push(
          { command: 'clip.split', params: { clipId: clip.id, at: { beats: round(from) }, newId: middle } },
          { command: 'clip.split', params: { clipId: middle, at: { beats: round(to) }, newId: rest } },
          { command: 'clip.delete', params: { clipId: middle } },
          { command: 'clip.setFades', params: { clipId: clip.id, fadeOutSeconds: cutFade } },
          { command: 'clip.setFades', params: { clipId: rest, fadeInSeconds: cutFade } },
        );
        // (The clip's own end, not rounded: a rounded one can lie a hair past the end of its file, and is refused)
        this.undo.unshift({ command: 'clip.delete', params: { clipId: rest } }, { command: 'clip.trim', params: { clipId: clip.id, end: { beats: span.toBeat } } }, { command: 'clip.setFades', params: fades });
      } else if (before) {
        this.apply.push({ command: 'clip.trim', params: { clipId: clip.id, end: { beats: round(from) } } }, { command: 'clip.setFades', params: { clipId: clip.id, fadeOutSeconds: cutFade } });
        this.undo.unshift({ command: 'clip.trim', params: { clipId: clip.id, end: { beats: span.toBeat } } }, { command: 'clip.setFades', params: fades });
      } else if (after) {
        this.apply.push({ command: 'clip.trim', params: { clipId: clip.id, start: { beats: round(to) } } }, { command: 'clip.setFades', params: { clipId: clip.id, fadeInSeconds: cutFade } });
        this.undo.unshift({ command: 'clip.trim', params: { clipId: clip.id, start: { beats: span.fromBeat } } }, { command: 'clip.setFades', params: fades });
      } else {
        // The whole clip lies in the stretch: it goes, and comes back as it was
        this.apply.push({ command: 'clip.delete', params: { clipId: clip.id } });
        const back: Step[] = [{ command: 'clip.add', params: { trackId: track.id, assetId: clip.assetId, at: { beats: clip.startBeats }, offsetSeconds: clip.offsetSeconds, lengthSeconds: clip.lengthSeconds, gainDb: clip.gainDb, id: clip.id } }];
        if (clip.stretch) back.push({ command: 'clip.setStretch', params: { clipId: clip.id, stretch: clip.stretch } });
        if (clip.reversed) back.push({ command: 'clip.setReversed', params: { clipId: clip.id, reversed: true } });
        back.push({ command: 'clip.setFades', params: fades });
        this.undo.unshift(...back);
      }
    }
    return clips.length > 0;
  }
}

const lengthWords = (beats: number, per: number): string => (beats === per ? 'bar' : beats === 1 ? 'beat' : beats === per * 2 ? 'two bars' : beats < 1 ? (beats === 0.5 ? 'half beat' : `${beats} of a beat`) : `${beats} beats`);

/**
 * The commands of a move, and those that take it out again, worked out from the project as it stands. Nothing is
 * sent to the engine here. Throws a MoveError where the move can't be made as asked.
 */
/**
 * What a double is made of: the track, the second recording, the clips it plays beside, and the stretches of the two
 * recordings that are to be compared before it is made. Refuses what can't be doubled, in words for the model.
 */
export function doublePlan(project: Project, spec: MoveSpec): { track: Track; part: Part; variant: Variant; clips: Array<{ clip: Clip; laterSeconds: number }>; pairs: TakePair[]; fromBeat: number; toBeat: number } {
  const build = new Build(project, newId);
  const section = project.sections.find((one) => one.id === spec.section_id) ?? no(`There is no section ${spec.section_id}. get_moments lists the changes of section with the id of the section each leads into.`);
  const into = `"${section.name}"`;
  const fromBeat = (section.startBar - 1) * build.per;
  const toBeat = fromBeat + section.lengthBars * build.per;
  const track = build.track(spec.track_id, 'A double');
  if (track.locked) no(`"${track.name}" is left as it is by the user: a double moves it to one side, so it can't be doubled. Pick another track or another move.`);
  const part = project.parts.find((one) => one.id === track.partId) ?? no(`"${track.name}" plays no part with more than one recording: there is nothing to double it with. get_parts lists the parts and their variants.`);
  const variant = part.variants.find((one) => one.id === spec.variant_id) ?? no(`A double takes a second recording of the same part in "variant_id". ${spec.variant_id ?? '(none given)'} is not a variant of ${part.name}: get_parts lists them.`);
  const clips: Array<{ clip: Clip; laterSeconds: number }> = [];
  const pairs: TakePair[] = [];
  for (const clip of build.playing(track, fromBeat, toBeat)) {
    if (clip.reversed) no(`A clip of "${track.name}" in ${into} is reversed: it can't be doubled.`);
    const end = clip.offsetSeconds + clip.lengthSeconds;
    const own = part.variants.find((one) => one.assetId === clip.assetId && clip.offsetSeconds >= one.offsetSeconds - 0.001 && end <= one.offsetSeconds + one.lengthSeconds + 0.001);
    if (!own) return no(`What "${track.name}" plays in ${into} is not one of the recordings of ${part.name}: the second recording can't be laid beside it.`);
    if (own.assetId === variant.assetId && Math.abs(own.offsetSeconds - variant.offsetSeconds) < 0.001) no(`"${variant.name}" is what "${track.name}" plays in ${into} already. A double takes another recording of the part.`);
    const laterSeconds = variant.offsetSeconds - own.offsetSeconds;
    if (end + laterSeconds > variant.offsetSeconds + variant.lengthSeconds + 0.001) no(`"${variant.name}" is shorter than what "${track.name}" plays in ${into}: it does not reach to the end of it.`);
    const span = build.span(clip);
    const a = span.sourceAt(Math.max(fromBeat, span.fromBeat));
    const b = span.sourceAt(Math.min(toBeat, span.toBeat));
    clips.push({ clip, laterSeconds });
    pairs.push({ a: { assetId: clip.assetId, fromSeconds: a }, b: { assetId: variant.assetId, fromSeconds: a + laterSeconds }, seconds: b - a });
  }
  if (!clips.length) no(`"${track.name}" does not play in ${into}: there is nothing to double.`);
  return { track, part, variant, clips, pairs, fromBeat, toBeat };
}

/**
 * How tightly two recordings are played, from their outlines (`asset.getPeaks`: a level for every `perSecond`th of
 * a second, in steps of decibels). Where a sound starts the level jumps up: the jumps of the two are laid over each
 * other, and moved against each other by up to a tenth of a second to find how late the second is.
 */
export function tightness(pairs: ReadonlyArray<TakePair>, outlines: ReadonlyMap<string, { perSecond: number; peaks: Uint8Array }>): Tightness | null {
  const rises = (assetId: string, fromSeconds: number, seconds: number): number[] => {
    const { perSecond, peaks } = outlines.get(assetId)!;
    const first = Math.round(fromSeconds * perSecond);
    // A rise of less than about a decibel is the sound wavering, not a sound starting
    return Array.from({ length: Math.max(0, Math.round(seconds * perSecond)) }, (_, i) => Math.max(0, (peaks[first + i] ?? 0) - (peaks[first + i - 1] ?? 0) - 4));
  };
  const perSecond = outlines.get(pairs[0]?.a.assetId ?? '')?.perSecond ?? 50;
  const most = Math.max(1, Math.round(perSecond / 10));
  const sums = new Array<number>(2 * most + 1).fill(0);
  let aa = 0;
  let bb = 0;
  for (const pair of pairs) {
    const a = rises(pair.a.assetId, pair.a.fromSeconds, pair.seconds);
    const b = rises(pair.b.assetId, pair.b.fromSeconds, pair.seconds);
    for (let i = 0; i < a.length; i++) {
      aa += a[i]! * a[i]!;
      bb += b[i]! * b[i]!;
      for (let lag = -most; lag <= most; lag++) sums[lag + most]! += a[i]! * (b[i + lag] ?? 0);
    }
  }
  // One of the two has no sound that starts there: silence, or one held note
  if (aa === 0 || bb === 0) return null;
  const best = sums.indexOf(Math.max(...sums));
  // Between two levels of the outline: where the top of a curve through the best one and its neighbours lies
  const [l, m, r] = [sums[best - 1] ?? 0, sums[best]!, sums[best + 1] ?? 0];
  const between = l + r - 2 * m < 0 ? (0.5 * (l - r)) / (l + r - 2 * m) : 0;
  return { alike: Math.round((m / Math.sqrt(aa * bb)) * 100) / 100, lateMs: Math.round(((best - most + between) * 1000) / perSecond) };
}

const tonics = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const brightness: Record<Bright, number> = { dull: 0.3, middle: 0.6, bright: 0.9 };
const madeKinds: Record<MadeSound, SoundRecipe['kind']> = { riser: 'riser', downer: 'downer', sub_drop: 'subDrop', impact: 'impact' };

/**
 * The recipe of a made sound at a change of section: as long as its bars are at the tempo there, on the song's key
 * note where it has a tone, and with a hiss of its own for each change. The same change gives the same recipe.
 */
export function madeOf(project: Project, spec: MoveSpec): { recipe: SoundRecipe; sound: MadeSound; bars: number; name: string } {
  const build = new Build(project, newId);
  const { per } = build;
  const sections = [...project.sections].sort((a, b) => a.startBar - b.startBar);
  const section = sections.find((one) => one.id === spec.section_id) ?? no(`There is no section ${spec.section_id}. get_moments lists the changes of section with the id of the section each leads into.`);
  const sound = madeSounds.includes(spec.sound as MadeSound) ? (spec.sound as MadeSound) : no(`A made sound needs "sound": ${madeSounds.map((one) => `"${one}"`).join(', ')}.`);
  const asked = spec.bars ?? (sound === 'sub_drop' ? 1 : 2);
  if (![1, 2, 4, 8].includes(asked)) no('"bars" is 1, 2, 4 or 8.');
  const at = (section.startBar - 1) * per;
  const into = `"${section.name}"`;
  let bars = asked;
  if (sound === 'riser') {
    if (at - bars * per < -eps) no(`There are not ${bars === 1 ? 'a bar' : `${bars} bars`} before ${into} for a riser: ${section.startBar - 1} at most.`);
  } else {
    // What begins on the first beat is over before the section is
    bars = Math.min(bars, Math.max(1, section.lengthBars));
  }
  const seconds = Math.round((sound === 'riser' ? build.tempo.secondsAt(at) - build.tempo.secondsAt(at - bars * per) : build.tempo.secondsAt(at + bars * per) - build.tempo.secondsAt(at)) * 1000) / 1000;
  if (seconds > 60) no(`${bars} bars are ${seconds.toFixed(0)} seconds at this tempo: a made sound is a minute at most. Fewer bars.`);
  if (seconds < 0.2) no('That is too short to make a sound of.');
  const pitched = sound === 'sub_drop' || sound === 'impact' ? !!project.key : !!spec.tone;
  if (pitched && !project.key) no('The song has no key set: a tone has no note to be on. Leave "tone" out, and it is made of noise.');
  const toneHz = pitched ? Math.round(440 * 2 ** ((tonics.indexOf(project.key!.tonic) - 9) / 12) * 100) / 100 : 0;
  // A hiss of its own for each change of section, and the same one every time for the same change
  let seed = 7;
  for (const letter of `${section.id} ${sound}`) seed = (seed * 31 + letter.charCodeAt(0)) % 2147483647;
  const names: Record<MadeSound, string> = { riser: 'Riser', downer: 'Downer', sub_drop: 'Sub drop', impact: 'Impact' };
  return { recipe: { kind: madeKinds[sound], seconds, bright: brightness[spec.bright ?? 'middle'] ?? 0.6, toneHz, seed }, sound, bars, name: `${names[sound]} into ${section.name}`.slice(0, 80) };
}

export function buildMove(project: Project, spec: MoveSpec, id: (prefix: string) => string = newId, given: Given = {}): Built {
  const build = new Build(project, id);
  const built = moveOf(build, project, spec, given);
  return build.copies.length ? { ...built, copies: build.copies } : built;
}

/**
 * The gains the copies of standing moments get when faders are moved: a copy on a Flair track was made as loud as
 * its clip is through its own track's fader and those of the buses it plays into. Where an edit moves one of those
 * (and the copy does not play through the same one), the copy moves by as much. A fader of the Flair tracks
 * themselves is meant for the copies, and is not made up for.
 */
export function copiesFollow(project: Project, moments: readonly Moment[], edits: readonly Step[]): Array<{ moment: Moment; clipId: string; gainDb: number }> {
  const moved = new Map<string, number>();
  for (const edit of edits) {
    if (edit.command !== 'track.setVolume' || typeof edit.params.volumeDb !== 'number') continue;
    const track = project.tracks.find((one) => one.id === edit.params.trackId);
    if (track && track.kind !== 'master') moved.set(track.id, edit.params.volumeDb - track.volumeDb);
  }
  if (!moved.size) return [];
  const chain = (from: string): string[] => {
    const ids: string[] = [];
    for (let id: string | null | undefined = from; id && !ids.includes(id); ) {
      const track = project.tracks.find((one) => one.id === id);
      if (!track || track.kind === 'master') break;
      ids.push(id);
      id = track.outputTrackId;
    }
    return ids;
  };
  const follow: Array<{ moment: Moment; clipId: string; gainDb: number }> = [];
  for (const moment of standing(moments)) {
    for (const copy of moment.copies ?? []) {
      const on = project.tracks.find((track) => track.clips.some((clip) => clip.id === copy.clipId));
      const clip = on?.clips.find((one) => one.id === copy.clipId);
      if (!on || !clip) continue;
      const shared = new Set(chain(on.id));
      const by = chain(copy.trackId).reduce((sum, id) => sum + (shared.has(id) ? 0 : (moved.get(id) ?? 0)), 0);
      const gainDb = Math.max(-100, Math.min(24, Math.round((clip.gainDb + by) * 10) / 10));
      if (gainDb !== clip.gainDb) follow.push({ moment, clipId: copy.clipId, gainDb });
    }
  }
  return follow;
}

/**
 * The moves that add a sound of their own to the song: an echo, a reverb that rings out, a swell, a sound that was
 * made or brought in. Such a sound is made as loud as the one track it was taken from, and a quiet track is far
 * under a full mix: in a real run a swell was 17 dB under the mix where it played. So what a move added is
 * measured against the mix at its own place, as it goes into the master, and lifted until it is heard.
 */
export const addedSound: readonly Move[] = ['throw', 'tail', 'swell', 'sample', 'made'];
/** How far under the mix's loudest 0.4 seconds there an added sound's own loudest 0.4 seconds may be. */
export const heardUnderDb = 7;
/** The most a sound is lifted for that: what is further down was next to nothing to begin with. */
export const mostLiftDb = 15;

export interface AddedSound {
  /** What is measured: the Flair bus where the clips play into it, or else their track. */
  trackId: string;
  clips: Array<{ clipId: string; gainDb: number }>;
  /** The stretch it sounds in: from its first clip to the end of its last, and on while an echo or a reverb rings. */
  fromSeconds: number;
  toSeconds: number;
}

export function addedSoundOf(project: Project, moment: Pick<Moment, 'move' | 'apply'>): AddedSound | null {
  if (!addedSound.includes(moment.move)) return null;
  const added = new Set(moment.apply.flatMap((step) => (step.command === 'clip.add' && idOf(step, 'id') ? [idOf(step, 'id')!] : [])));
  const tempo = new Tempo(project.tempoMap);
  const on: Track[] = [];
  const clips: AddedSound['clips'] = [];
  let from = Infinity;
  let to = 0;
  let songEnds = 0;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      const span = clipSpan(clip, tempo);
      songEnds = Math.max(songEnds, tempo.secondsAt(span.toBeat));
      if (track.kind !== 'audio' || !isFlair(track) || !added.has(clip.id)) continue;
      if (!on.includes(track)) on.push(track);
      clips.push({ clipId: clip.id, gainDb: clip.gainDb });
      from = Math.min(from, tempo.secondsAt(span.fromBeat));
      to = Math.max(to, tempo.secondsAt(span.toBeat));
    }
  }
  if (!clips.length) return null;
  // An echo and a reverb ring on after the clip; no further than the song goes
  to = Math.max(to, Math.min(to + (moment.move === 'throw' || moment.move === 'tail' ? 2 : 0.5), songEnds));
  // (A measurement takes half a second at least)
  if (to - from < 0.6) from = Math.max(0, to - 0.6);
  const bus = project.tracks.find((track) => track.kind === 'bus' && track.name === flairBus);
  return { trackId: bus && on.every((track) => track.outputTrackId === bus.id) ? bus.id : on[0]!.id, clips, fromSeconds: round(from), toSeconds: round(to) };
}

/** By how much an added sound is lifted, from the loudest 0.4 seconds of the mix there and of the sound alone. 0: it is heard, or there is nothing to go by. */
export function liftToBeHeard(mixDb: number | null, ownDb: number | null): number {
  if (mixDb === null || ownDb === null) return 0;
  const lift = mixDb - heardUnderDb - ownDb;
  return lift < 1 ? 0 : Math.min(mostLiftDb, Math.round(lift * 10) / 10);
}

/**
 * Where a move that changes what the song's own tracks play does so, in beats: the stretch over which the mix is
 * measured before the move and with it. null for a move that adds a sound of its own (`addedSound`): that one is
 * held against the mix by itself.
 */
export function stretchOf(project: Project, spec: MoveSpec): { fromBeat: number; toBeat: number } | null {
  if (addedSound.includes(spec.move)) return null;
  const section = project.sections.find((one) => one.id === spec.section_id);
  if (!section) return null;
  const per = beatsPerBar(project);
  const at = (section.startBar - 1) * per;
  const before = (beats: number): { fromBeat: number; toBeat: number } => ({ fromBeat: Math.max(0, at - beats), toBeat: at });
  switch (spec.move) {
    case 'drop_out':
    case 'glitch':
      return before(spec.length === 'bar' ? per : 1);
    case 'stutter':
      return before(spec.length_beats === 2 ? 2 : 1);
    case 'fill':
    case 'filter':
      return before((spec.bars === 2 ? 2 : 1) * per);
    // A lift and a double go through the section: its first bars say whether they are heard
    default:
      return { fromBeat: at, toBeat: at + Math.min(2, section.lengthBars) * per };
  }
}

/**
 * What a move has to change in the mix over its stretch to count as heard: the level of the whole, or one part of
 * the spectrum. Set by the moment the owner heard nothing of (a filter on a bass line: 0.7 dB of level, 1.2 dB
 * at 63 Hz) and by two in the same song that stand out (3.2 dB and 4 dB in a band).
 */
export const changeHeard = { levelDb: 1, bandDb: 2.5 };

export interface MixChange {
  /** The level of the mix over the stretch with the move, less the level before it. null: one side is silent. */
  levelDb: number | null;
  /** The third of an octave that changed most, among those that carry sound, and by how much. null: none carries sound. */
  bandHz: number | null;
  bandDb: number;
  heard: boolean;
}

/**
 * What a move changed in the mix over its stretch, from the mix measured there before it and with it. A band
 * counts where it is within 30 dB of the loudest on either side: further down nothing is heard of it in the mix.
 */
export function mixChange(before: Pick<Analysis, 'dynamics' | 'spectrum' | 'bandsHz'>, after: Pick<Analysis, 'dynamics' | 'spectrum' | 'bandsHz'>): MixChange {
  const [was, is] = [before.dynamics.rmsDb, after.dynamics.rmsDb];
  const levelDb = was === null || is === null ? null : Math.round((is - was) * 10) / 10;
  const top = Math.max(...before.spectrum, ...after.spectrum);
  let bandHz: number | null = null;
  let bandDb = 0;
  before.spectrum.forEach((db, i) => {
    const with_ = after.spectrum[i] ?? db;
    if (Math.max(db, with_) < top - 30) return;
    // (What is under the floor of what counts is as good as there: a band that empties does not read as 90 dB)
    const by = Math.max(with_, top - 40) - Math.max(db, top - 40);
    if (Math.abs(by) > Math.abs(bandDb)) [bandHz, bandDb] = [before.bandsHz[i] ?? null, Math.round(by * 10) / 10];
  });
  // Sound where there was none, or none where there was sound, is heard
  const heard = (was === null) !== (is === null) || (levelDb !== null && Math.abs(levelDb) >= changeHeard.levelDb) || Math.abs(bandDb) >= changeHeard.bandDb;
  return { levelDb, bandHz, bandDb, heard };
}

/** A change of the mix, in words for the model: "the level by -0.8 dB, and most at 2.5 kHz, by +4.2 dB". */
export function changeWords(change: MixChange): string {
  const signed = (db: number): string => `${db > 0 ? '+' : ''}${db} dB`;
  const hz = change.bandHz === null ? null : change.bandHz >= 1000 ? `${Math.round(change.bandHz / 100) / 10} kHz` : `${change.bandHz} Hz`;
  return `the level by ${change.levelDb === null ? 'all there is' : signed(change.levelDb)}${hz ? `, and most at ${hz}, by ${signed(change.bandDb)}` : ''}`;
}

/** The A-weighting of a frequency in dB: about how much the ear makes of it at a moderate level. 0 at 1 kHz. */
export function aWeightDb(hz: number): number {
  const f2 = hz * hz;
  const ra = (12194 ** 2 * f2 * f2) / ((f2 + 20.6 ** 2) * Math.sqrt((f2 + 107.7 ** 2) * (f2 + 737.9 ** 2)) * (f2 + 12194 ** 2));
  return 20 * Math.log10(ra) + 2;
}

/**
 * How much the filter of a moment, closed at `closedHz`, takes off what is heard of a sound with this spectrum, in
 * dB: the sound's A-weighted level as it is, less that level through 12 dB an octave above `closedHz`. A bass line
 * sounds almost wholly under where the filter closes, and loses next to nothing; a voice or a synth loses most of
 * itself. null: there is no sound to go by.
 */
export function filterTakesDb(spectrum: ReadonlyArray<number | null>, bandsHz: readonly number[], closedHz: number): number | null {
  let whole = 0;
  let through = 0;
  spectrum.forEach((db, i) => {
    const hz = bandsHz[i];
    // (-120 is the measurement's floor: no sound in that band)
    if (db === null || db <= -110 || hz === undefined) return;
    const power = 10 ** ((db + aWeightDb(hz)) / 10);
    whole += power;
    through += power / (1 + (hz / closedHz) ** 4);
  });
  return whole > 0 && through > 0 ? Math.round(10 * Math.log10(whole / through) * 10) / 10 : null;
}

/** Where the filter may close to: as it was made first, and lower for a sound that has little above that. The last is the device's lowest. */
export const filterClosedHz = [250, 160, 100] as const;
/** What the closed filter has to take off what is heard of a track, in dB, for the move to be heard. */
export const filterHeardDb = 8;
/** Where the device's filter is when it is open: it moves evenly in pitch from here to where it is closed. */
const filterOpenHz = 20000;

export interface FilterFit {
  /** Where the filter closes to, in Hz. */
  closedHz: number;
  /**
   * The amount (0 open, 1 closed) at which the filter reaches the top of the sound. It goes there at once and on
   * from there over the stretch: moved evenly from all the way open, it spends most of a bar above a bass line's
   * top, where nothing is heard of it, and does all its work in the last beat.
   */
  fromAmount: number;
  /** What it takes off what is heard when it is closed, in dB. */
  takesDb: number;
}

/**
 * How the filter of a moment is set for a track with this spectrum: closed no lower than it has to be to be
 * heard, and beginning where the sound's top is. closedHz null: closed as far as it goes it would not be heard.
 */
export function filterFit(spectrum: ReadonlyArray<number | null>, bandsHz: readonly number[]): FilterFit | { closedHz: null; takesDb: number | null } {
  let most: number | null = null;
  for (const closedHz of filterClosedHz) {
    const takesDb = filterTakesDb(spectrum, bandsHz, closedHz);
    if (takesDb !== null) most = Math.max(most ?? takesDb, takesDb);
    if (takesDb === null || takesDb < filterHeardDb) continue;
    // The top of the sound: the highest place where the filter begins to take something that is heard
    const topHz = [...bandsHz].sort((a, b) => b - a).find((hz) => hz > closedHz && (filterTakesDb(spectrum, bandsHz, hz) ?? 0) >= 1) ?? closedHz;
    const fromAmount = Math.max(0, Math.min(0.8, Math.log(filterOpenHz / Math.min(filterOpenHz, topHz)) / Math.log(filterOpenHz / closedHz)));
    return { closedHz, fromAmount: Math.round(fromAmount * 1000) / 1000, takesDb };
  }
  return { closedHz: null, takesDb: most };
}

function moveOf(build: Build, project: Project, spec: MoveSpec, given: Given): Built {
  const { per } = build;
  const sections = [...project.sections].sort((a, b) => a.startBar - b.startBar);
  const section = sections.find((one) => one.id === spec.section_id) ?? no(`There is no section ${spec.section_id}. get_moments lists the changes of section with the id of the section each leads into.`);
  if (sections[0] === section) no(`"${section.name}" is the song's first section: nothing leads into it. A moment sits at a change from one section to the next.`);
  const at = (section.startBar - 1) * per;
  const into = `"${section.name}"`;

  switch (spec.move) {
    case 'drop_out': {
      const beats = spec.length === 'bar' ? per : 1;
      const keep = new Set(spec.keep_track_ids ?? []);
      const left: string[] = [];
      let any = false;
      for (const track of build.own()) {
        if (keep.has(track.id)) continue;
        if (!build.playing(track, at - beats, at).length) continue;
        // A track the user leaves as it is plays on: the engine would refuse the cut
        if (track.locked) {
          left.push(track.name);
          continue;
        }
        any = build.cut(track, at - beats, at) || any;
      }
      if (!any) no(`Nothing that may be cut plays in the ${lengthWords(beats, per)} before ${into}: there is nothing to drop out.`);
      const through = [...project.tracks.filter((track) => keep.has(track.id)).map((track) => track.name), ...left];
      return { apply: build.apply, undo: build.undo, words: `Drop-out: everything stops for the last ${lengthWords(beats, per)} before ${into}${through.length ? `, but ${quoted(through)} ${through.length === 1 ? 'plays' : 'play'} on` : ''}.` };
    }

    case 'throw': {
      const track = build.track(spec.track_id, 'A throw');
      const beats = Math.min(4, Math.max(0.5, spec.length_beats ?? 1));
      const clips = build.playing(track, at - beats, at);
      if (!clips.length) no(`"${track.name}" does not play in the last ${lengthWords(beats, per)} before ${into}: there is nothing to throw.`);
      const reverb = spec.effect === 'reverb';
      const to = build.flair(reverb ? 'space' : 'echo');
      for (const clip of clips) build.copy(clip, to, at - beats, at);
      return { apply: build.apply, undo: build.undo, words: `${reverb ? 'Reverb' : 'Echo'} throw: the last ${lengthWords(beats, per)} of "${track.name}" before ${into} ${lengthWords(beats, per).endsWith('s') ? 'ring' : 'rings'} on into it.` };
    }

    case 'tail': {
      const ids = [...new Set(spec.track_ids ?? [])];
      if (ids.length < 1 || ids.length > 4) no('A tail takes one to four tracks in "track_ids".');
      const beats = spec.length === 'beat' ? 1 : per;
      const to = build.flair('space');
      const names: string[] = [];
      for (const trackId of ids) {
        const track = build.track(trackId, 'A tail');
        const clips = build.playing(track, at - beats, at);
        if (!clips.length) continue;
        names.push(track.name);
        for (const clip of clips) build.copy(clip, to, at - beats, at);
      }
      if (!names.length) no(`None of these tracks plays in the last ${lengthWords(beats, per)} before ${into}: there is nothing to ring out.`);
      return { apply: build.apply, undo: build.undo, words: `Tail: the last ${lengthWords(beats, per)} of ${quoted(names)} rings out in reverb over the start of ${into}.` };
    }

    case 'fill': {
      const part = project.parts.find((one) => one.variants.some((variant) => variant.id === spec.variant_id));
      const variant = part?.variants.find((one) => one.id === spec.variant_id);
      if (!part || !variant) return no(`There is no variant ${spec.variant_id ?? '(none given)'}. get_parts lists the variants with their ids, and which are used nowhere.`);
      const bars = spec.bars === 2 ? 2 : 1;
      const from = at - bars * per;
      if (from < -eps) no(`There are not ${bars === 1 ? 'a bar' : 'two bars'} before ${into} for a fill.`);
      const skip = Math.max(0, spec.from_seconds ?? 0);
      const room = build.tempo.secondsAt(at) - build.tempo.secondsAt(from);
      const there = variant.lengthSeconds - skip;
      if (there < 0.1) no(`"${variant.name}" is ${variant.lengthSeconds.toFixed(1)} seconds long: nothing of it is left from ${skip} seconds on.`);
      const clipId = build.id('clp');
      const to = build.flair('dry');
      const seconds = Math.min(room, there);
      build.apply.push(
        { command: 'clip.add', params: { trackId: to, assetId: variant.assetId, at: { beats: round(from) }, offsetSeconds: variant.offsetSeconds + skip, lengthSeconds: seconds, id: clipId } },
        { command: 'clip.setFades', params: { clipId, fadeInSeconds: Math.min(0.01, seconds / 4), fadeOutSeconds: Math.min(0.01, seconds / 4) } },
      );
      build.undo.unshift({ command: 'clip.delete', params: { clipId } });
      return { apply: build.apply, undo: build.undo, words: `Fill: ${bars === 1 ? 'a bar' : 'two bars'} of "${variant.name}" of ${part.name} leads into ${into}.` };
    }

    case 'stutter': {
      const track = build.track(spec.track_id, 'A stutter');
      if (track.locked) no(`"${track.name}" is left as it is by the user: a stutter would cut into it. Pick another track or another move.`);
      const beats = spec.length_beats === 2 ? 2 : 1;
      const slice = spec.slice === '1/16' ? 0.25 : spec.slice === '1/32' ? 0.125 : 0.5;
      const from = at - beats;
      const source = build.playing(track, from, from + slice)[0];
      if (!source) return no(`"${track.name}" does not play at the start of the last ${lengthWords(beats, per)} before ${into}: there is nothing to repeat.`);
      // In the track itself, so that the slices go through its effects, its fader and its pan as the sound did.
      // They are made of the clip as it is in the project now: the cut does not change what they are made of.
      build.cut(track, from, at);
      for (let k = 0; k < beats / slice; k++) build.piece(source, track, from, from + slice, from + k * slice, 0.003);
      return { apply: build.apply, undo: build.undo, words: `Stutter: "${track.name}" repeats ${slice === 0.5 ? 'an eighth' : slice === 0.25 ? 'a sixteenth' : 'a thirty-second'} through the last ${lengthWords(beats, per)} before ${into}.` };
    }

    case 'swell': {
      const track = build.track(spec.track_id, 'A swell');
      const beats = Math.min(8, Math.max(1, spec.length_beats ?? per));
      if (at - beats < -eps) no(`There ${beats === 1 ? 'is not a beat' : `are not ${beats} beats`} before ${into} for a swell.`);
      // What it plays first in the section: from its first sound there, as long as the swell is
      const first = build.playing(track, at, at + beats).sort((a, b) => a.startBeats - b.startBeats);
      if (!first.length) no(`"${track.name}" does not play in the first ${lengthWords(beats, per)} of ${into}: there is nothing to turn round.`);
      const reverb = spec.effect === 'reverb';
      const to = build.flair(reverb ? 'space' : 'dry');
      // A little under the sound itself: it leads up to it, and is not it
      for (const clip of first) build.turned(clip, to, at, at + beats, at, build.gainThere(clip, to, -3));
      return { apply: build.apply, undo: build.undo, words: `Swell: the first ${lengthWords(beats, per)} of "${track.name}" in ${into}, turned round, ${reverb ? 'swells up to it in reverb' : 'swells up to it'}.` };
    }

    case 'lift': {
      const ids = [...new Set(spec.track_ids ?? [])];
      if (ids.length < 1 || ids.length > 4) no('A lift takes one to four tracks in "track_ids".');
      const gain = Math.min(3, Math.max(0.5, spec.gain_db ?? 3));
      const end = at + section.lengthBars * per;
      const names: string[] = [];
      for (const trackId of ids) {
        const track = build.track(trackId, 'A lift');
        if (track.locked) no(`"${track.name}" is left as it is by the user: it can't be lifted. Pick other tracks or another move.`);
        const clips = track.clips.filter((clip) => clip.startBeats >= at - eps && clip.startBeats < end - eps);
        if (!clips.length) continue;
        names.push(track.name);
        for (const clip of clips) {
          build.apply.push({ command: 'clip.setGain', params: { clipId: clip.id, gainDb: Math.round((clip.gainDb + gain) * 10) / 10 } });
          build.undo.unshift({ command: 'clip.setGain', params: { clipId: clip.id, gainDb: clip.gainDb } });
        }
      }
      if (!names.length) no(`None of these tracks has a clip that begins in ${into}: there is nothing to lift.`);
      return { apply: build.apply, undo: build.undo, words: `Lift: ${quoted(names)} ${names.length === 1 ? 'plays' : 'play'} ${gain} dB louder through ${into}.` };
    }

    case 'double': {
      const plan = doublePlan(project, spec);
      const { track, variant } = plan;
      const heard = given.tight;
      if (heard === undefined) no('A double is made only of two recordings that were compared first.');
      if (heard === null) no(`"${variant.name}" or what "${track.name}" plays in ${into} has no sounds that start there (silence, or one held note): how tightly the two are played can't be told, so they are not doubled.`);
      const { alike, lateMs } = heard!;
      const apart = `${alike.toFixed(2)} alike in where their sounds start (1 is the same), "${variant.name}" ${lateMs === 0 ? 'neither early nor late' : `${Math.abs(lateMs)} ms ${lateMs > 0 ? 'late' : 'early'}`}`;
      if (alike < tightEnough.alike || Math.abs(lateMs) > tightEnough.lateMs)
        no(`"${variant.name}" is not played tightly enough against what "${track.name}" plays in ${into}: ${apart}. A double needs at least ${tightEnough.alike} and at most ${tightEnough.lateMs} ms. Pick another variant or another move.`);
      // The track goes to the side it leans to, or to the left; its second recording to the other
      const lane = track.automation.find((one) => one.target.kind === 'pan');
      const sits = lane?.points.length ? valueAt(lane.points, plan.fromBeat - panRamp) : track.pan;
      const side = sits > 0.1 ? 1 : -1;
      const to = build.flair(side > 0 ? 'left' : 'right');
      for (const { clip, laterSeconds } of plan.clips) build.copy(clip, to, plan.fromBeat, plan.toBeat, 0, cutFade, { assetId: variant.assetId, laterSeconds });
      return {
        apply: build.apply,
        undo: build.undo,
        pan: { trackId: track.id, fromBeat: round(plan.fromBeat), toBeat: round(plan.toBeat), value: side * doubleWidth },
        words: `Double: through ${into} "${variant.name}" of ${plan.part.name} plays beside "${track.name}", the one to the ${side > 0 ? 'left' : 'right'} and the other to the ${side > 0 ? 'right' : 'left'}.`,
      };
    }

    case 'sample': {
      const brought = given.sample ?? no(`There is no sound ${spec.sample_id ?? '(none given)'} in the user's sample folder. get_samples lists the sounds with their ids.`);
      const { sample, assetId } = brought;
      if (sample.kind === 'other') no(`"${sample.name}" is not sorted as a riser, a downer, an impact or a sweep: it is not put at a change of section. get_samples lists the sounds that are.`);
      if (!keyFits(sample.key, project.key)) no(`"${sample.name}" is in ${sample.key}, and the song in ${project.key!.tonic} ${project.key!.mode}: a sound with a pitch is used only where its key fits. get_samples says which fit.`);
      const tempo = build.tempo;
      const barSeconds = tempo.secondsAt(at) - tempo.secondsAt(at - per);
      // What sounds before its top leads up to the first beat. A riser is stretched a little, so that it leads up
      // over whole bars: not by more than a quarter, which would be heard
      const lead = sample.peakAtSeconds;
      let ratio = 1;
      let bars = 0;
      if (sample.kind === 'riser' && lead >= barSeconds / 2) {
        bars = Math.max(1, Math.round(lead / barSeconds));
        const fit = (bars * barSeconds) / lead;
        if (fit >= 0.8 && fit <= 1.25 && at - bars * per >= -eps) ratio = Math.round(fit * 1e4) / 1e4;
        else bars = 0;
      }
      // One that is longer than the song before the section is cut at its start
      // (Not one that is laid over whole bars: it begins on a bar line, which is there)
      const starts = tempo.secondsAt(at) - lead * ratio;
      const skipped = !bars && starts < 0 ? -starts / ratio : 0;
      const clipId = build.id('clp');
      const to = build.flair('dry');
      // Sounds from a folder come at any level: its top goes to 10 dB under full scale, and the mix takes it from there
      const gainDb = Math.max(-24, Math.min(12, Math.round((-10 - sample.peakDb) * 10) / 10));
      build.apply.push({ command: 'clip.add', params: { trackId: to, assetId, at: { beats: round(bars ? at - bars * per : tempo.beatsAt(Math.max(0, starts))) }, offsetSeconds: round(skipped), lengthSeconds: round(sample.seconds - skipped), gainDb, id: clipId } });
      if (ratio !== 1) build.apply.push({ command: 'clip.setStretch', params: { clipId, stretch: { timeRatio: ratio } } });
      build.apply.push({ command: 'clip.setFades', params: { clipId, fadeInSeconds: cutFade, fadeOutSeconds: Math.min(0.05, sample.seconds / 4) } });
      build.undo.unshift({ command: 'clip.delete', params: { clipId } });
      const what = `"${sample.name}" (${kindWords[sample.kind]} of the user's)`;
      const words = bars ? `${what} rises over ${bars === 1 ? 'a bar' : `${bars} bars`} into ${into}` : lead < 0.1 ? `${what} lands on the first beat of ${into}` : `${what} leads into ${into}, its top on the first beat`;
      return { apply: build.apply, undo: build.undo, words: `Sample: ${words}.` };
    }

    case 'glitch': {
      const kind = glitchKinds.includes(spec.glitch as GlitchKind) ? (spec.glitch as GlitchKind) : no(`A glitch needs "glitch": ${glitchKinds.map((one) => `"${one}"`).join(', ')}.`);
      const ids = spec.track_ids?.length ? spec.track_ids : spec.track_id ? [spec.track_id] : no('A glitch needs "track_ids": the one to four tracks whose last beat or bar goes through it.');
      if (ids.length > 4) no('A glitch takes four tracks at most.');
      const bar = spec.length === 'bar';
      const beats = bar ? per : 1;
      const from = at - beats;
      if (from < -eps) no(`There is not ${bar ? 'a bar' : 'a beat'} before ${into} for a glitch.`);
      const tracks = [...new Set(ids)].map((one) => build.track(one, 'A glitch'));
      for (const track of tracks) {
        if (track.locked) no(`"${track.name}" is left as it is by the user: a glitch would change what it plays. Pick another track or another move.`);
        if (!build.playing(track, from, at).length) no(`"${track.name}" does not play in the last ${lengthWords(beats, per)} before ${into}: there is nothing to put through the glitch.`);
      }
      const slice = spec.slice === '1/8' ? '1/8' : spec.slice === '1/32' ? '1/32' : '1/16';
      const set: Record<string, number | string> =
        kind === 'repeat' ? { mode: 'repeat', slice, on: 0 } : kind === 'tape_stop' ? { mode: 'tapeStop', stopBeats: Math.min(8, beats), on: 0 } : { mode: 'crush', bits: 6, holdHz: 6000, on: 0 };
      // A device in each track itself, on for the stretch: what it makes goes through the track's effects, fader and
      // pan. It goes off a moment before the section, since the engine moves a number every millisecond or so and
      // the section's first sound is not to be caught in it.
      const off = build.before(at, glitchEarly);
      for (const track of tracks) {
        build.device(track, 'glitch', set, 'on', [
          { beat: from, value: 0 },
          { beat: from, value: 1 },
          { beat: off, value: 1 },
          { beat: off, value: 0 },
        ]);
      }
      const names = tracks.map((track) => `"${track.name}"`);
      const who = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
      const one = names.length === 1;
      const last = `the last ${lengthWords(beats, per)} before ${into}`;
      const words =
        kind === 'repeat'
          ? `${who} ${one ? 'repeats' : 'repeat'} ${slice === '1/8' ? 'an eighth' : slice === '1/16' ? 'a sixteenth' : 'a thirty-second'} through ${last}`
          : kind === 'tape_stop'
            ? `${who} ${one ? 'slows' : 'slow'} to a standstill over ${last}, like a tape that is stopped`
            : `${who} ${one ? 'is' : 'are'} crushed to a coarse sound through ${last}`;
      return { apply: build.apply, undo: build.undo, words: `Glitch: ${words}.` };
    }

    case 'filter': {
      const way = spec.filter === 'close' || spec.filter === 'open' ? spec.filter : no('A filter needs "filter": "close" or "open".');
      const ids = spec.track_ids?.length ? spec.track_ids : spec.track_id ? [spec.track_id] : no('A filter needs "track_ids": the one to four tracks whose last bar or two go through it.');
      if (ids.length > 4) no('A filter takes four tracks at most.');
      const bars = spec.bars ?? 1;
      if (bars !== 1 && bars !== 2) no('For a filter "bars" is 1 or 2.');
      const beats = bars * per;
      const from = at - beats;
      if (from < -eps) no(`There ${bars === 1 ? 'is not a bar' : 'are not two bars'} before ${into} for a filter.`);
      const tracks = [...new Set(ids)].map((one) => build.track(one, 'A filter'));
      for (const track of tracks) {
        if (track.locked) no(`"${track.name}" is left as it is by the user: a filter would change what it plays. Pick another track or another move.`);
        if (!build.playing(track, from, at).length) no(`"${track.name}" does not play in the last ${lengthWords(beats, per)} before ${into}: there is nothing for the filter to close on.`);
      }
      // A filter in each track itself, with its amount drawn over the stretch: 0 is open, 1 closed. Closing, it lets
      // go a few milliseconds before the section, so that it is open where the section's first sound comes.
      const letGo = build.before(at, sweepEarly);
      for (const track of tracks) {
        const fit = given.filters?.[track.id] ?? { closedHz: filterClosedHz[0], fromAmount: 0 };
        // (From where the sound's top is: a step there at the start, or from there at the end, changes nothing that is heard)
        const top = fit.fromAmount > 0 ? [{ beat: from, value: fit.fromAmount }] : [];
        build.device(
          track,
          'sweep',
          { amount: 0, lowHz: fit.closedHz },
          'amount',
          way === 'close'
            ? [{ beat: from, value: 0 }, ...top, { beat: letGo, value: 1 }, { beat: letGo, value: 0 }]
            : [{ beat: from, value: 0 }, { beat: from, value: 1 }, ...(fit.fromAmount > 0 ? [{ beat: at, value: fit.fromAmount }] : []), { beat: at, value: 0 }],
        );
      }
      const names = tracks.map((track) => `"${track.name}"`);
      const who = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
      const one = names.length === 1;
      const last = `the last ${lengthWords(beats, per)} before ${into}`;
      const words = way === 'close' ? `${who} ${one ? 'gets' : 'get'} duller and duller over ${last}, as a filter closes` : `${who} ${one ? 'begins' : 'begin'} dull and ${one ? 'clears' : 'clear'} over ${last}, as a filter opens`;
      return { apply: build.apply, undo: build.undo, words: `Filter: ${words}.` };
    }

    case 'made': {
      const { recipe, sound, bars } = madeOf(project, spec);
      const assetId = given.made?.assetId ?? no('The sound has not been made yet.');
      const before = sound === 'riser';
      const clipId = build.id('clp');
      const to = build.flair('dry');
      // The engine makes it with its top 3 dB under full scale: it goes to 10 under, and the mix takes it from there
      build.apply.push({ command: 'clip.add', params: { trackId: to, assetId, at: { beats: round(before ? at - bars * per : at) }, offsetSeconds: 0, lengthSeconds: recipe.seconds, gainDb: -7, id: clipId } });
      build.undo.unshift({ command: 'clip.delete', params: { clipId } });
      const over = bars === 1 ? 'a bar' : `${bars} bars`;
      const of = recipe.toneHz > 0 && (sound === 'riser' || sound === 'downer') ? ` on the song's note (${project.key!.tonic})` : '';
      const words =
        sound === 'riser'
          ? `a riser${of} rises over ${over} into ${into}`
          : sound === 'downer'
            ? `a downer${of} falls away over ${over} from the first beat of ${into}`
            : sound === 'sub_drop'
              ? `a sub drop falls over ${over} from the first beat of ${into}`
              : `an impact lands on the first beat of ${into}`;
      return { apply: build.apply, undo: build.undo, words: `Made sound: ${words}.` };
    }

    default:
      return no(`There is no move "${String(spec.move)}". The moves are: ${moves.join(', ')}.`);
  }
}

/** One change of section: the section it leads into, and the step in loudness there. */
export interface Change {
  section: Section;
  from: Section;
  /** In LU: the first two bars of the section against the last two before it. null: one side is silent or not measured. */
  step: number | null;
}

const mean = (values: Array<number | null | undefined>): number | null => {
  const there = values.filter((value): value is number => typeof value === 'number');
  return there.length ? there.reduce((sum, value) => sum + value, 0) / there.length : null;
};

/** The changes of section of a song, in its order, with the step in loudness at each as the mix was measured. */
export function changesOf(project: Project, mix: Pick<Analysis, 'bars'> | null): Change[] {
  const sections = [...project.sections].sort((a, b) => a.startBar - b.startBar);
  const bars = mix?.bars;
  const at = (bar: number): number | null | undefined => (bars ? bars.lufs[bar - bars.first] : undefined);
  return sections.slice(1).map((section, i) => {
    const before = mean([at(section.startBar - 2), at(section.startBar - 1)]);
    const after = mean([at(section.startBar), at(section.startBar + 1)]);
    return { section, from: sections[i]!, step: before === null || after === null ? null : Math.round((after - before) * 10) / 10 };
  });
}

/** How many moments a song may have: none, three at most, or one at every change of section. */
export const mostMoments = (flair: Flair, changes: number): number => (flair === 'none' ? 0 : flair === 'little' ? Math.min(3, changes) : changes);

/** The moments that are in the song: proposed or kept, not dropped. */
export const standing = (moments: readonly Moment[]): Moment[] => moments.filter((moment) => moment.state !== 'dropped');

export const stepWords = (step: number | null): string => (step === null ? 'not measured' : `${step > 0 ? '+' : step < 0 ? '\u2212' : ''}${Math.abs(step).toFixed(1)} LU`);

/** What the model is shown: each change of section with its step, what is there already, and how many more may come. */
export function momentsText(project: Project, mix: Pick<Analysis, 'bars'> | null, moments: readonly Moment[], flair: Flair): string {
  const changes = changesOf(project, mix);
  if (!changes.length) return 'The song has fewer than two sections: there is no change of section for a moment to sit at.';
  const most = mostMoments(flair, changes.length);
  const there = standing(moments);
  const lines = changes.map(({ section, from, step }) => {
    const moment = there.find((one) => one.sectionId === section.id);
    const dropped = moments.filter((one) => one.state === 'dropped' && one.sectionId === section.id).map((one) => moveNames[one.move].toLowerCase());
    return `bar ${section.startBar} · "${from.name}" into "${section.name}" (${section.id}) · step ${stepWords(step)}${moment ? ` · ${moment.id}: ${moment.words}${moment.state === 'kept' ? ' Kept by the user.' : ''}` : ' · no moment'}${dropped.length ? ` · the user dropped: ${dropped.join(', ')}` : ''}`;
  });
  const free = Math.max(0, most - there.length);
  return `Changes of section, with the step in loudness from the two bars before to the two bars after:\n${lines.join('\n')}\n${there.length} of at most ${most} moments are in the song${free ? `: ${free} more may be added` : ': no more may be added'}. One change takes one moment.`;
}
