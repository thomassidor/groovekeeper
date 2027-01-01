// Moments: the small moves at the places where the song changes, which are the second half of Arrange. The model
// says which move goes where; the commands that carry it out are worked out here, from the song's own clips, with
// the commands that take it out again. So a moment can be dropped and brought back by the user at a press, with no
// model at work, and what a move does is the same every time.
//
// What a move adds sits on the Flair tracks, which play into one bus: muting that bus gives the song without what
// was added. A move that takes something away from the song's own tracks (a drop-out, the cut under a stutter) or
// changes their clips (a lift) is not on those tracks: dropping the moment puts it back.
import type { Analysis, Clip, Project, Section, Track } from '../../protocol/src/generated.ts';
import { clipSpan, Tempo, type ClipSpan } from '../../protocol/src/time.ts';
import { beatsPerBar } from './say.ts';
import type { Flair } from './stages.ts';

export interface Step {
  command: string;
  params: Record<string, unknown>;
}

export type Move = 'drop_out' | 'throw' | 'tail' | 'fill' | 'stutter' | 'swell' | 'lift';
export const moves: Move[] = ['drop_out', 'throw', 'tail', 'fill', 'stutter', 'swell', 'lift'];
export const moveNames: Record<Move, string> = { drop_out: 'Drop-out', throw: 'Throw', tail: 'Tail', fill: 'Fill', stutter: 'Stutter', swell: 'Swell', lift: 'Lift' };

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
  slice?: '1/8' | '1/16';
  gain_db?: number;
}

export const moveHelp: Record<Move, string> = {
  drop_out: 'drop_out: everything stops just before the section, so that it lands harder. "length": "beat" (usual) or "bar". "keep_track_ids": tracks that play through, such as a voice that holds its note.',
  throw: 'throw: the last bit of one track before the section is sent into an echo or a reverb that rings on over the change. "track_id"; "length_beats" from 0.5 to 4 (1 if left out); "effect": "echo" (usual) or "reverb".',
  tail: 'tail: for a step down. The last beat or bar of one to four tracks rings out in a long reverb over the start of the quieter section, so that the loud one does not just stop. "track_ids"; "length": "bar" (usual) or "beat".',
  fill: 'fill: a recording that is used nowhere plays in the last bar or two before the section. "variant_id"; "bars": 1 (usual) or 2; "from_seconds": where in the recording it starts, 0 if left out.',
  stutter: 'stutter: one track repeats a short slice in the last beat or two before the section, in place of what it played there. "track_id"; "slice": "1/8" (usual) or "1/16"; "length_beats": 1 (usual) or 2.',
  swell: 'swell: what one track plays first in the section is turned round and swells up to the section\'s first beat, pulling into its entry: a voice\'s first word, a hit, a chord. "track_id"; "length_beats" from 1 to 8 (one bar if left out); "effect": "reverb" lets it swell in a long reverb instead of dry.',
  lift: 'lift: one to four tracks play a little louder through the section. "track_ids"; "gain_db" from 0.5 to 3 (1.5 if left out).',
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
  /** The project's revision after the step that put it in: where it stands in the list of what was done. */
  revision: number;
  at: string;
}

/** A move can't be made as it was asked for: said to the model, in words it can act on. */
export class MoveError extends Error {}
const no = (words: string): never => {
  throw new MoveError(words);
};

export const flairBus = 'Flair';
export const flairTracks = { dry: 'Flair dry', echo: 'Flair echo', space: 'Flair space' } as const;
type FlairTrack = keyof typeof flairTracks;

/** A track that holds what moves add, or the bus they play into. */
export const isFlair = (track: Pick<Track, 'name'>): boolean => track.name === flairBus || (Object.values(flairTracks) as string[]).includes(track.name);

/** What sits on the echo and the space track: the effect alone is heard, since the sound itself plays on its own track. */
const flairEffects: Partial<Record<FlairTrack, { type: string; parameters: Record<string, number | boolean | string> }>> = {
  echo: { type: 'delay', parameters: { sync: true, note: '1/4', feedbackPercent: 45, lowCutHz: 200, highCutHz: 6000, mixPercent: 100 } },
  space: { type: 'reverb', parameters: { preDelayMs: 20, decaySeconds: 3.5, sizePercent: 70, mixPercent: 100 } },
};

const letters = '0123456789abcdefghijklmnopqrstuvwxyz';
/** An id as the engine takes them: a prefix and twelve letters or digits. */
export const newId = (prefix: string): string => `${prefix}_${Array.from({ length: 12 }, () => letters[Math.floor(Math.random() * letters.length)]).join('')}`;

const eps = 1e-6;
// Short enough not to be heard as a fade, long enough that a cut does not click
const cutFade = 0.005;
const round = (beats: number): number => Math.round(beats * 1e6) / 1e6;
const list = (names: string[]): string => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const quoted = (names: string[]): string => list(names.map((name) => `"${name}"`));

interface Built {
  apply: Step[];
  undo: Step[];
  words: string;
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
    }
    return id;
  }

  /**
   * A copy of what a clip plays from one beat to another, on another track, moved later by `shift` beats. The copy
   * is the clip whole, stretched as it is, and then cut to the stretch: so it plays just what the clip plays there.
   */
  copy(clip: Clip, toTrackId: string, from: number, to: number, shift = 0, fade = cutFade): string {
    const span = this.span(clip);
    const a = Math.max(from, span.fromBeat);
    const b = Math.min(to, span.toBeat);
    const id = this.id('clp');
    this.apply.push({ command: 'clip.add', params: { trackId: toTrackId, assetId: clip.assetId, at: { beats: round(clip.startBeats + shift) }, offsetSeconds: clip.offsetSeconds, lengthSeconds: clip.lengthSeconds, gainDb: clip.gainDb, id } });
    if (clip.stretch) this.apply.push({ command: 'clip.setStretch', params: { clipId: id, stretch: clip.stretch } });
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
    const at = until - (b - from);
    this.apply.push({ command: 'clip.add', params: { trackId: toTrackId, assetId: clip.assetId, at: { beats: round(at) }, offsetSeconds: round(offset), lengthSeconds: round(span.sourceAt(b) - offset), gainDb, id } });
    if (clip.stretch) this.apply.push({ command: 'clip.setStretch', params: { clipId: id, stretch: clip.stretch } });
    const seconds = this.tempo.secondsAt(at + b - a) - this.tempo.secondsAt(at);
    this.apply.push({ command: 'clip.setReversed', params: { clipId: id, reversed: true } }, { command: 'clip.setFades', params: { clipId: id, fadeInSeconds: round(seconds * 0.8), fadeOutSeconds: Math.min(cutFade, seconds / 4) } });
    this.undo.unshift({ command: 'clip.delete', params: { clipId: id } });
    return id;
  }

  /** The clips of a track that play somewhere from one beat to another. */
  playing(track: Track, from: number, to: number): Clip[] {
    return track.clips.filter((clip) => {
      const span = this.span(clip);
      return span.fromBeat < to - eps && span.toBeat > from + eps;
    });
  }

  /** Takes what a track plays from one beat to another out of it. Returns whether anything played there. */
  cut(track: Track, from: number, to: number): boolean {
    const clips = this.playing(track, from, to);
    for (const clip of clips) {
      const span = this.span(clip);
      const before = span.fromBeat < from - eps;
      const after = span.toBeat > to + eps;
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
        this.undo.unshift({ command: 'clip.delete', params: { clipId: rest } }, { command: 'clip.trim', params: { clipId: clip.id, end: { beats: round(span.toBeat) } } }, { command: 'clip.setFades', params: fades });
      } else if (before) {
        this.apply.push({ command: 'clip.trim', params: { clipId: clip.id, end: { beats: round(from) } } }, { command: 'clip.setFades', params: { clipId: clip.id, fadeOutSeconds: cutFade } });
        this.undo.unshift({ command: 'clip.trim', params: { clipId: clip.id, end: { beats: round(span.toBeat) } } }, { command: 'clip.setFades', params: fades });
      } else if (after) {
        this.apply.push({ command: 'clip.trim', params: { clipId: clip.id, start: { beats: round(to) } } }, { command: 'clip.setFades', params: { clipId: clip.id, fadeInSeconds: cutFade } });
        this.undo.unshift({ command: 'clip.trim', params: { clipId: clip.id, start: { beats: round(span.fromBeat) } } }, { command: 'clip.setFades', params: fades });
      } else {
        // The whole clip lies in the stretch: it goes, and comes back as it was
        this.apply.push({ command: 'clip.delete', params: { clipId: clip.id } });
        const back: Step[] = [{ command: 'clip.add', params: { trackId: track.id, assetId: clip.assetId, at: { beats: clip.startBeats }, offsetSeconds: clip.offsetSeconds, lengthSeconds: clip.lengthSeconds, gainDb: clip.gainDb, id: clip.id } }];
        if (clip.stretch) back.push({ command: 'clip.setStretch', params: { clipId: clip.id, stretch: clip.stretch } });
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
export function buildMove(project: Project, spec: MoveSpec, id: (prefix: string) => string = newId): Built {
  const build = new Build(project, id);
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
      const clipId = id('clp');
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
      const slice = spec.slice === '1/16' ? 0.25 : 0.5;
      const from = at - beats;
      const source = build.playing(track, from, from + slice)[0];
      if (!source) return no(`"${track.name}" does not play at the start of the last ${lengthWords(beats, per)} before ${into}: there is nothing to repeat.`);
      const to = build.flair('dry');
      // The copies are made of the clip as it is, before the cut is
      for (let k = 0; k < beats / slice; k++) build.copy(source, to, from, from + slice, k * slice, 0.003);
      build.cut(track, from, at);
      return { apply: build.apply, undo: build.undo, words: `Stutter: "${track.name}" repeats ${slice === 0.5 ? 'an eighth' : 'a sixteenth'} through the last ${lengthWords(beats, per)} before ${into}.` };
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
      for (const clip of first) build.turned(clip, to, at, at + beats, at, Math.round((clip.gainDb - 3) * 10) / 10);
      return { apply: build.apply, undo: build.undo, words: `Swell: the first ${lengthWords(beats, per)} of "${track.name}" in ${into}, turned round, ${reverb ? 'swells up to it in reverb' : 'swells up to it'}.` };
    }

    case 'lift': {
      const ids = [...new Set(spec.track_ids ?? [])];
      if (ids.length < 1 || ids.length > 4) no('A lift takes one to four tracks in "track_ids".');
      const gain = Math.min(3, Math.max(0.5, spec.gain_db ?? 1.5));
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
