// One stage's work on a project, and the tools a model does it with. Everything that has to hold is checked here and
// not left to the prompt: which commands a stage may use, the limits, small moves, and that an edit which made its own
// goal worse is taken back. The same tools serve the built-in agent and, from milestone 8, the MCP server.
import { checkAnswer, type Tool } from 'keeperkit/llm';
import { join } from 'node:path';
import { EngineError } from '../../protocol/src/client.ts';
import { EFFECTS, type Analysis, type Commands, type Meta, type PluginProfile, type Project, type Section, type Track } from '../../protocol/src/generated.ts';
import { commandLine, effectText, shapeLines } from './protocol-text.ts';
import {
  goalKey,
  goalMeasures,
  goalProblem,
  goalText,
  goalValue,
  goalWords,
  gotWorse,
  measureAsset,
  measureCompared,
  measureMasking,
  loudestBeforeMaster,
  measureMix,
  measureTrack,
  MeasureError,
  NothingPlays,
  type AgentEngine,
  usualQuietMs,
  type Goal,
  type Range,
  type Waiting,
} from './measure.ts';
import { heardAt, pluginText } from './learn.ts';
import { addedSoundOf, brightWords, buildMove, changeHeard, changeWords, copiesFollow, filterFit, filterHeardDb, liftToBeHeard, mixChange, stretchOf, type FilterFit, flairTracks, changesOf, doublePlan, glitchKinds, inTheWay, madeOf, madeSounds, moveHelp, MoveError, momentEffects, momentsText, movesFor, mostMoments, newId, standing, stepsOf, stepWords, tightness, type Given, type Moment, type MoveSpec, type SoundRecipe, type Tightness } from './moments.ts';
import { isFlair } from './moments.ts';
import { samplesText, type SampleSource } from './samples.ts';
import { analysisText, beatsPerBar, clock, comparisonText, maskingText, partsText, projectText, songSeconds, trackText, unusedVariants, type MeasureDetail } from './say.ts';
import { recordedTempo, tempoWords } from './tempo.ts';
import {
  allowed,
  editToolDoes,
  editTools,
  effectsOf,
  mixHeadroomDb,
  presets,
  shapesOf,
  smallMoves,
  stageNames,
  stretchLimit,
  usualLimits,
  type EditTool,
  type Flair,
  type Limits,
  type MasterTarget,
  type Stage,
} from './stages.ts';

export interface EditCommand {
  command: string;
  params: Record<string, unknown>;
}

/** One edit that reached the project, with what it did to its goal. */
export interface Action {
  /** Counted from 1 through the stage, over every run of it. */
  n: number;
  runId: string;
  tool: EditTool;
  reason: string;
  goal: Goal;
  /** The goal in words. */
  goalWords: string;
  commands: EditCommand[];
  before: number | null;
  after: number | null;
  /** kept, or taken back because the goal got worse or could not be measured. */
  outcome: 'kept' | 'reverted';
  /** Why it went beyond a small move, where it did. */
  whyFurther: string | null;
  /** The project's revision right after the edit was applied: the log's line for it has the same. */
  step: number;
  /** The project's revision once the edit, and its taking back, were done. */
  revision: number;
  at: string;
}

export interface Check {
  what: string;
  ok: boolean;
  /** false: said, and does not keep the stage from finishing. */
  must: boolean;
  words: string;
}

export interface ReportedProblem {
  what: string;
  fixed: boolean;
  todo: string | null;
}

export type Ended =
  | { how: 'finished'; summary: string; needsEar: string[]; problems: ReportedProblem[]; unfinished: string | null; checks: Check[] }
  | { how: 'question'; question: string; options: string[] }
  /** One of a stage's short runs is done, and the next takes over with these words. */
  | { how: 'step'; handover: string };

/** One call of a tool, as it went to the model. */
export interface Call {
  tool: string;
  input: unknown;
  text: string;
  isError: boolean;
  ms: number;
  /** The call answered with a picture as well. Here is that there was one and its size; `file` names it where a run has kept it, beside its own file. */
  picture?: { width: number; height: number; file?: string };
}

/** A tool's answer that has a picture with it. */
interface Seen {
  text: string;
  picture: { width: number; height: number; mediaType: string; data: string };
}

export interface SessionOptions {
  engine: AgentEngine;
  stage: Stage;
  runId: string;
  /** Who the commands come from. "mcp": a client from outside. */
  source?: 'agent' | 'mcp';
  limits?: Partial<Limits>;
  /** What the Master stage aims for. */
  target?: MasterTarget;
  /** Arrange: how much may be added beyond putting the song in order. none if left out. */
  flair?: Flair;
  /** Arrange, with flair: the user's sample folder and what was found in it. Without it no sound from outside the song is offered. */
  samples?: SampleSource;
  /** Arrange: true where the arrangement is kept, and only the moments are this stage's work. No clip or section is the model's to change. */
  momentsOnly?: boolean;
  /** Arrange: the moments that are there when the run begins, whatever their state. */
  moments?: Moment[];
  /** Called with all the moments whenever one is added or taken out. */
  onMoments?(moments: Moment[]): void;
  /** What earlier runs of this stage did: they count towards the limits. */
  earlier?: Action[];
  onAction?(action: Action): void;
  onCall?(call: Call): void;
  /** Called when an edit is about to change the project, and when it is over: the window shows what the AI is at. */
  onWorking?(working: { tool: EditTool; reason: string; goal: string; commands: EditCommand[] } | null): void;
  /** How long a plugin is given to draw before a picture of its window is taken, in milliseconds. 500 if left out. */
  drawMs?: number;
  /** true: the pictures that tools answered with are held in `pictures`, for a run to write beside its file. */
  keepPictures?: boolean;
  /** true: this run is one of a stage's short runs and not the last. It ends with next_step, and has no finish_stage. */
  stepOnly?: boolean;
  /** true: the app does the fades at the cuts itself when Prepare or Arrange is finished. */
  routine?: boolean;
}

/** The fade the app gives a clip where it is cut in the middle of its recording: long enough not to click, too short to be heard. */
export const cutFadeSeconds = 0.01;

/** "Verse 2" and "verse" are the same kind of section: its name without a number at the end. */
const kindOf = (name: string): string => name.trim().replace(/[\s#]*\d+$/, '').trim().toLowerCase();

/**
 * The sections that play just what the one before them of their kind plays: the same recordings, at the same
 * places from the section's first beat, for as long. Each with the name of that earlier one.
 */
export function repeatsAlike(project: Project): Array<[later: string, earlier: string]> {
  const per = beatsPerBar(project);
  const plays = (section: Project['sections'][number]): string => {
    const from = (section.startBar - 1) * per;
    const to = from + section.lengthBars * per;
    const lines: string[] = [];
    for (const track of project.tracks) {
      for (const clip of track.clips) {
        if (clip.startBeats < from - 1e-6 || clip.startBeats >= to - 1e-6) continue;
        lines.push(`${track.id} ${clip.assetId} ${(clip.startBeats - from).toFixed(2)} ${clip.offsetSeconds.toFixed(2)} ${clip.lengthSeconds.toFixed(2)}`);
      }
    }
    return lines.sort().join('|');
  };
  const last = new Map<string, { name: string; plays: string; lengthBars: number }>();
  const alike: Array<[string, string]> = [];
  for (const section of [...project.sections].sort((a, b) => a.startBar - b.startBar)) {
    const kind = kindOf(section.name);
    const now = { name: section.name, plays: plays(section), lengthBars: section.lengthBars };
    const before = last.get(kind);
    if (before && now.plays !== '' && before.lengthBars === now.lengthBars && before.plays === now.plays) alike.push([now.name, before.name]);
    last.set(kind, now);
  }
  return alike;
}

/** A tool says no, in words the model can act on. */
class Refusal extends Error {}
const refuse = (words: string): never => {
  throw new Refusal(words);
};

// About 2,000 tokens
const mostCharacters = 7000;

// Once the run has been stopped, a measurement that has to be seen through is given this long without moving
const quietAfterStopMs = 30000;

/**
 * What the lengths in a tool's schema say of an input that has the right shape: texts too short (blank space does not
 * count), lists too short or too long. No loop checks these, so a "reason" of nothing or an edit of no commands
 * would go through. A text longer than asked for is not turned away here.
 */
function lengthProblems(schema: Record<string, unknown>, value: unknown, at: string, out: string[] = []): string[] {
  if (typeof value === 'string' && typeof schema.minLength === 'number' && value.trim().length < schema.minLength) {
    out.push(`${at} should be at least ${schema.minLength} characters long`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) out.push(`${at} should have at least ${schema.minItems}`);
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) out.push(`${at} should have at most ${schema.maxItems}`);
    const items = schema.items as Record<string, unknown> | undefined;
    if (items) value.forEach((one, index) => lengthProblems(items, one, `${at}[${index}]`, out));
  } else if (value && typeof value === 'object') {
    const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
    for (const [key, one] of Object.entries(value)) {
      if (Object.hasOwn(properties, key)) lengthProblems(properties[key]!, one, `${at}.${key}`, out);
    }
  }
  return out;
}

/**
 * What the check of an arrangement says when no variant is chosen. The user reads it too, so the tool's name is not
 * in it: the model is told what to do about it where finishing the stage is refused.
 */
const NONE_CHOSEN = 'No variant is chosen in any section.';

const fixed = (value: number | null): string => (value === null ? 'nothing to measure' : (Math.round(value * 100) / 100).toFixed(2));

const object = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({ type: 'object', additionalProperties: false, required, properties });

export class Session {
  readonly stage: Stage;
  readonly limits: Limits;
  readonly target: MasterTarget;
  /** Every edit of this stage that reached the project: the earlier runs' and this one's. */
  readonly actions: Action[];
  /** Arrange: the moves at the changes of section, the earlier runs' and this one's. */
  readonly moments: Moment[];
  readonly calls: Call[] = [];
  /** With keepPictures: each picture a tool answered with, and which of `calls` it belongs to. */
  readonly pictures: Array<{ call: number; mediaType: string; data: string }> = [];
  ended: Ended | null = null;

  private readonly options: SessionOptions;
  private readonly engine: AgentEngine;
  private readonly rounds = new Map<string, number>();
  /** By device id: the last picture of its window that was given, to tell a window that has not drawn again. */
  private readonly looked = new Map<string, string>();
  private said: string[] = [];
  private carried: string[] = [];
  /** The revision at which the model last saw the whole project. null: it has not looked yet. */
  private seen: number | null = null;
  private line: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private readonly halt = new AbortController();

  constructor(options: SessionOptions) {
    this.options = options;
    this.engine = options.engine;
    this.stage = options.stage;
    this.limits = { ...usualLimits, ...options.limits };
    this.target = options.target ?? presets.streaming;
    this.actions = [...(options.earlier ?? [])];
    this.moments = [...(options.moments ?? [])];
    for (const action of this.actions) this.rounds.set(goalKey(action.goal), (this.rounds.get(goalKey(action.goal)) ?? 0) + 1);
  }

  get meta(): Meta {
    return { source: this.options.source ?? 'agent', runId: this.options.runId };
  }

  /** Words of the user for the model: they go out with the next tool result. */
  say(words: string): void {
    if (words.trim()) this.said.push(words.trim());
  }

  /** What the user said that no tool result has carried yet. */
  get unheard(): string[] {
    return [...this.said];
  }

  /** What the user said that went out with a tool result: a run that takes the stage up again is told it too. */
  get heard(): string[] {
    return [...this.carried];
  }

  /** The model was shown the whole project as it is at this revision: the prompt of a run does that. */
  saw(revision: number): void {
    this.seen = revision;
  }

  /**
   * From now on every tool refuses. An edit that has reached the project is seen through to its end, kept or taken
   * back. What only measures, and an edit that has not reached the project yet, ends at once: its measurement is
   * cancelled.
   */
  stop(): void {
    this.stopped = true;
    this.halt.abort();
  }

  /** For what changes nothing, and for what comes before an edit reaches the project: Stop ends it at once. */
  private get untilStopped(): Waiting {
    return { signal: this.halt.signal };
  }

  /**
   * For what has to be seen through, Stop or not: the measurement after an edit, and the checks of a stage that is
   * finishing. Once stopped it is given only a short while without moving, so that a render that hangs does not hold
   * the run open.
   */
  private get seenThrough(): Waiting {
    return { quietMs: () => (this.stopped ? quietAfterStopMs : usualQuietMs) };
  }

  /** The mix as it is, measured, for the steps at the changes of section. null where there is nothing to measure. */
  private async mixOrNone(): Promise<Analysis | null> {
    try {
      return await measureMix(this.engine, this.meta, {}, null, this.seenThrough);
    } catch (error) {
      if (!(error instanceof MeasureError) || this.stopped) throw error;
      return null;
    }
  }

  /**
   * How the filter of a moment is set on each of its tracks, from what the track sounds like over the bars the
   * filter works in. On a sound that lies under where the filter closes it changes next to nothing: the owner
   * heard none on a bass line ("no noticeable effect", 2027-01-02), where closed at 250 Hz it took 3 dB off what
   * is heard. So it closes lower where it has to, and begins at the sound's top. Where even that is not heard
   * the move is not made: the model is told why, and picks other tracks or another move.
   */
  private async filterFits(project: Project, spec: MoveSpec, section: Section): Promise<Record<string, FilterFit>> {
    const bars = spec.bars === 2 ? 2 : 1;
    const range = { from: { bar: section.startBar - bars }, to: { bar: section.startBar } };
    const closes: Record<string, FilterFit> = {};
    const unheard: string[] = [];
    for (const id of new Set(spec.track_ids?.length ? spec.track_ids : spec.track_id ? [spec.track_id] : [])) {
      const track = project.tracks.find((one) => one.id === id);
      if (!track) continue;
      let sound: Analysis;
      try {
        sound = await measureTrack(this.engine, this.meta, id, 'source', range, this.untilStopped);
      } catch (error) {
        // Not measured: the filter is made as it always was
        if (!(error instanceof MeasureError) || this.stopped) throw error;
        continue;
      }
      const fit = filterFit(sound.spectrum, sound.bandsHz);
      if (fit.closedHz === null) unheard.push(`"${track.name}" (${fit.takesDb === null ? 'no sound there' : `${fit.takesDb} dB`})`);
      else closes[id] = fit;
    }
    if (unheard.length) {
      const one = unheard.length === 1;
      throw new MoveError(
        `A filter would not be heard on ${unheard.join(' and ')}: closed as far as it goes, it takes that little off what is heard of ${one ? 'it' : 'them'}, and under ${filterHeardDb} dB can not be told. ${one ? 'Its sound lies' : 'Their sound lies'} under where the filter closes, as a bass line's does. Pick tracks with more top for the filter, or another move at this change.`,
      );
    }
    return closes;
  }

  /**
   * A sound that a moment added is made to be heard: it is measured against the mix at its own place, and its
   * clips are lifted where it is too far under it (see `addedSound` in moments.ts). What was found, in words for
   * the model. The lift is part of the moment: it is put in again as loud as it was made here.
   */
  private async madeHeard(moment: Moment): Promise<{ words: string; silent?: boolean }> {
    const said = await this.levelled(moment);
    return said === null ? { words: '', silent: true } : { words: said };
  }

  /** null: what the moment added makes no sound. */
  private async levelled(moment: Moment): Promise<string | null> {
    const project = await this.project();
    const sound = addedSoundOf(project, moment);
    if (!sound) return '';
    const range = { from: { seconds: sound.fromSeconds }, to: { seconds: sound.toSeconds } };
    let mix: number | null;
    let own: number | null;
    try {
      // (As it goes into the master: what a limiter there adds is not the mix the sound stands in)
      mix = await loudestBeforeMaster(this.engine, this.meta, project, range, this.untilStopped);
      own = (await measureTrack(this.engine, this.meta, sound.trackId, 'output', range, this.untilStopped)).loudness.momentaryMaxLufs;
    } catch (error) {
      // Not measured: the moment is in as it was made
      if (!(error instanceof MeasureError) || this.stopped) throw error;
      return '';
    }
    if (own === null) return null;
    if (mix === null) return '';
    const under = Math.round((mix - own) * 10) / 10;
    const lift = liftToBeHeard(mix, own);
    if (!lift) return ` What it added is ${under <= 0 ? 'as loud as the mix' : `${under} dB under the mix`} there, at its loudest.`;
    const gains = sound.clips.map((clip) => ({ clipId: clip.clipId, gainDb: Math.max(-100, Math.min(24, Math.round((clip.gainDb + lift) * 10) / 10)) }));
    const done = await this.engine.command('batch.apply', {
      meta: { ...this.meta, reason: `What was added is lifted ${lift} dB: it was ${under} dB under the mix there, too quiet to be heard`, baseRevision: project.revision },
      commands: gains.map((params) => ({ command: 'clip.setGain' as const, params })),
    });
    if (this.seen !== null && this.seen === project.revision) this.seen = done.revision;
    for (const step of moment.apply) {
      const gain = step.command === 'clip.add' ? gains.find((one) => one.clipId === step.params.id) : undefined;
      if (gain) step.params.gainDb = gain.gainDb;
    }
    moment.revision = done.revision;
    return ` What it added was ${under} dB under the mix there, too quiet to be heard: it was lifted ${lift} dB, and is about ${Math.round((under - lift) * 10) / 10} dB under the mix now.`;
  }

  /** Arrange with the arrangement kept: only the moments are the stage's work. */
  private get momentsOnly(): boolean {
    return this.stage === 'arrange' && this.options.momentsOnly === true && (this.options.flair ?? 'none') !== 'none';
  }

  private toldOfMoments(): void {
    try {
      this.options.onMoments?.(this.moments.map((moment) => ({ ...moment })));
    } catch {
      // As with onAction: the move is made, whoever was told of it
    }
  }

  /** Resolves when no tool is at work. */
  async idle(): Promise<void> {
    await this.line.catch(() => undefined);
  }

  //====================================================================================================================
  private async project(): Promise<Project> {
    return (await this.engine.command('project.getState', { meta: this.meta, detail: 'full' })).project!;
  }

  private rangeOf(project: Project, input: { section_id?: string; from?: unknown; to?: unknown }): Range {
    if (input.section_id) {
      const section = project.sections.find((one) => one.id === input.section_id);
      if (!section) return refuse(`There is no section ${input.section_id}. The sections are: ${project.sections.map((one) => `"${one.name}" (${one.id})`).join(', ') || 'none'}.`);
      return { from: { bar: section.startBar }, to: { bar: section.startBar + section.lengthBars } };
    }
    return { ...(input.from ? { from: input.from as Range['from'] } : {}), ...(input.to ? { to: input.to as Range['to'] } : {}) };
  }

  private trackOf(project: Project, id: string): Track {
    return project.tracks.find((track) => track.id === id) ?? refuse(`There is no track ${id}. get_project lists the tracks with their ids.`);
  }

  /** The track a command changes, or null where it is not about one track. */
  private touched(project: Project, edit: EditCommand): Track | null {
    const { params } = edit;
    const byPlugin = typeof params.pluginId === 'string' ? project.tracks.find((track) => track.plugins.some((plugin) => plugin.id === params.pluginId)) : undefined;
    const byClip = typeof params.clipId === 'string' ? project.tracks.find((track) => track.clips.some((clip) => clip.id === params.clipId)) : undefined;
    const byId = typeof params.trackId === 'string' ? project.tracks.find((track) => track.id === params.trackId) : undefined;
    return byId ?? byPlugin ?? byClip ?? null;
  }

  /** The plugin of the user's whose parameters an edit sets, if that is what it does. */
  private ownPluginSet(project: Project, edit: EditCommand): Track['plugins'][number] | null {
    if (edit.command !== 'plugin.setParameters') return null;
    const device = project.tracks.flatMap((track) => track.plugins).find((plugin) => plugin.id === edit.params.pluginId);
    return device?.type === 'vst3' ? device : null;
  }

  /**
   * An edit that puts a plugin of the user's in and sets it: plugin.insert with type "vst3", then
   * plugin.setParameters for the plugin it makes, named by the id the insert gives it or as "new". The two are
   * sent one after the other and judged as one: the plugin's own starting settings are nobody's choice, so the
   * edit is measured once the plugin stands as the AI wants it.
   */
  private ownPluginPair(edits: EditCommand[]): boolean {
    const [put, set] = edits;
    if (edits.length !== 2 || put!.command !== 'plugin.insert' || put!.params.type !== 'vst3' || set!.command !== 'plugin.setParameters') return false;
    return set!.params.pluginId === 'new' || (typeof put!.params.id === 'string' && set!.params.pluginId === put!.params.id);
  }

  /**
   * An edit that switches a plugin of the user's on and sets it: plugin.bypass with "bypass": false, then
   * plugin.setParameters for the same plugin. A plugin takes settings only while sound runs through it, so one
   * that was put in switched off (to look at its window first) can't be set before it is on; and switched on as it
   * comes it is heard with settings that are nobody's choice. The two are sent one after the other and judged as one.
   */
  private ownPluginOn(project: Project, edits: EditCommand[]): boolean {
    const [on, set] = edits;
    if (edits.length !== 2 || on!.command !== 'plugin.bypass' || on!.params.bypass !== false || set!.command !== 'plugin.setParameters' || set!.params.pluginId !== on!.params.pluginId) return false;
    return this.ownPluginSet(project, set!) !== null;
  }

  /** What a stage does not do, whatever the commands allow. */
  private rules(project: Project, edits: EditCommand[]): void {
    const effects = effectsOf[this.stage];
    // Setting a plugin of the user's that this same edit puts in goes with that one insert, and with nothing else
    const made = new Set(edits.flatMap((edit) => (edit.command === 'plugin.insert' && edit.params.type === 'vst3' && typeof edit.params.id === 'string' ? [edit.params.id] : [])));
    if (edits.some((edit) => edit.command === 'plugin.setParameters' && (edit.params.pluginId === 'new' || made.has(String(edit.params.pluginId)))) && !this.ownPluginPair(edits)) {
      refuse('A plugin of the user\'s is put in and set by an edit that holds those two commands and nothing else: plugin.insert with type "vst3", then plugin.setParameters with "pluginId": "new". Send the rest as another edit.');
    }
    // A plugin of the user's keeps its settings itself: the engine sets them in the plugin it has loaded, which it
    // cannot do as one of several commands that are applied together or not at all
    const own = edits.map((edit) => this.ownPluginSet(project, edit)).find((device) => device);
    if (own && edits.length > 1) {
      refuse(`Setting "${own.plugin?.name ?? own.id}", a plugin of the user's, is an edit of its own: the plugin is set while it is loaded, which does not go together with other commands. Send plugin.setParameters for it alone, with as many of its parameters as you want to set, and the rest as another edit.`);
    }
    for (const edit of edits) {
      const track = this.touched(project, edit);
      if (this.stage === 'master' && (!track || track.kind !== 'master')) {
        const master = project.tracks.find((one) => one.kind === 'master');
        refuse(`The Master stage works on the master track only (${master?.id}). ${edit.command} would change ${track ? `"${track.name}"` : 'something else'}. If the mix itself needs work, say so in finish_stage: that is the Mix stage's.`);
      }
      if (edit.command === 'track.delete' && track && track.kind !== 'bus' && track.kind !== 'return') {
        refuse(`"${track.name}" holds the user's recordings and is not yours to delete. Only a bus or a return can be deleted. To silence a track, mute it.`);
      }
      if (edit.command === 'plugin.insert' && momentEffects.includes(String(edit.params.type))) {
        refuse(`"${String(edit.params.type)}" is put in by a moment at a change of section (add_moment in Arrange, with the move "${edit.params.type === 'glitch' ? 'glitch' : 'filter'}"), with its line drawn for it. It is not an effect to put on a track by hand.`);
      }
      if (edit.command === 'plugin.insert' && effects && !effects.includes(String(edit.params.type))) {
        refuse(`The ${stageNames[this.stage]} stage has these effects: ${effects.join(', ') || 'none'}. "${String(edit.params.type)}" belongs to a later stage.`);
      }
      // A moment's device and its line are the moment: the user keeps it or drops it as a whole
      const target = edit.params.target as { pluginId?: unknown } | undefined;
      const deviceId = typeof edit.params.pluginId === 'string' ? edit.params.pluginId : typeof target?.pluginId === 'string' ? target.pluginId : null;
      const device = deviceId ? project.tracks.flatMap((one) => one.plugins).find((plugin) => plugin.id === deviceId) : undefined;
      if (device && momentEffects.includes(device.type)) {
        refuse(`${device.id} is the ${device.type === 'glitch' ? 'glitch' : 'filter'} of a moment at a change of section: it is on for that moment only and lets the sound pass otherwise. It is not set, moved, bypassed or taken out by an edit. If the moment is in the way, say so in finish_stage: the user keeps or drops it.`);
      }
    }
  }

  /** The asset of a made sound: the one the project has of the same recipe, or a new one from the engine. */
  private async make(project: Project, made: { recipe: SoundRecipe; name: string }): Promise<string> {
    const same = JSON.stringify(made.recipe, Object.keys(made.recipe).sort());
    const there = project.assets.find((asset) => asset.made && JSON.stringify(asset.made, Object.keys(asset.made).sort()) === same);
    if (there) return there.id;
    const result = await this.engine.command('asset.make', { meta: { ...this.meta, reason: `Made for a change of section: ${made.name}` }, recipe: made.recipe, name: made.name });
    return result.asset.id;
  }

  /** Copies a sound of the user's folder into the project, unless it is there from an earlier move. Gives its asset. */
  private async bring(project: Project, source: SampleSource, sample: SampleSource['samples'][number]): Promise<string> {
    // A project knows a sound it was given by its name and its size. Two files of the folder that share both (a
    // "Kick" in each of two packs) would be taken for one: such a sound comes in under its name with where it lies.
    const twin = source.samples.some((other) => other.id !== sample.id && other.name === sample.name && other.bytes === sample.bytes);
    const inside = sample.file.split('/').slice(0, -1).join('/') || 'top of the folder';
    const name = twin ? `${sample.name.slice(0, 120)} (${inside.slice(-70)})` : sample.name;
    const there = project.assets.find((asset) => asset.name === name && asset.bytes === sample.bytes);
    if (there) return there.id;
    const brought = await this.engine.command('asset.import', { meta: { ...this.meta, reason: `Copied in from the sample folder: ${sample.name}` }, path: join(source.folder, ...sample.file.split('/')), name });
    if (this.seen !== null && this.seen === project.revision) this.seen = brought.revision;
    return brought.asset.id;
  }

  /** How tightly two recordings are played, from their outlines: the engine makes an outline once and keeps it. */
  private async tightness(pairs: Parameters<typeof tightness>[0]): Promise<Tightness | null> {
    const outlines = new Map<string, { perSecond: number; peaks: Uint8Array }>();
    for (const assetId of new Set(pairs.flatMap((pair) => [pair.a.assetId, pair.b.assetId]))) {
      for (let tries = 0; ; tries++) {
        const outline = await this.engine.command('asset.getPeaks', { meta: this.meta, assetId });
        if (outline.ready) {
          outlines.set(assetId, { perSecond: outline.perSecond, peaks: new Uint8Array(Buffer.from(outline.peaks, 'base64')) });
          break;
        }
        if (tries >= 600) refuse('The outline of a recording is still being made. Ask again in a moment.');
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    return tightness(pairs, outlines);
  }

  /** The moves of an edit that go beyond small ones, each in a line. */
  private async bigMoves(project: Project, edits: EditCommand[]): Promise<string[]> {
    const big: string[] = [];
    const eqGain = /^band\d+\.gainDb$/;
    const peaks = new Map<string, number | null>();
    // The level that reaches a track's devices at its loudest moment: what it puts out, less its fader
    const peakInto = async (track: Track): Promise<number | null> => {
      if (!peaks.has(track.id)) {
        let peak: number | null = null;
        try {
          const out = (await measureTrack(this.engine, this.meta, track.id, 'output', {}, this.untilStopped)).peaks.sampleDb;
          peak = out === null ? null : out - track.volumeDb;
        } catch (error) {
          if (!(error instanceof MeasureError)) throw error;
        }
        peaks.set(track.id, peak);
      }
      return peaks.get(track.id)!;
    };

    // What is known of a plugin of the user's, read once for an edit. null: nothing is, and the engine says why
    // when the command itself is sent
    const profiles = new Map<string, PluginProfile | null>();
    const profileOf = async (plugin: string): Promise<PluginProfile | null> => {
      if (!profiles.has(plugin)) {
        let profile: PluginProfile | null = null;
        try {
          profile = (await this.engine.command('plugin.getProfile', { meta: this.meta, plugin })).profile;
        } catch (error) {
          if (!(error instanceof EngineError)) throw error;
        }
        profiles.set(plugin, profile);
      }
      return profiles.get(plugin)!;
    };

    // The commands of one edit build on each other: a device is set, or automated, in the step that inserts it, and a
    // bus is made with its compressor on it. So every device is followed through the edit, those it makes by the id
    // the model gave them, each with its parameters as the commands so far leave them.
    const devices = new Map<string, { type: string; trackId: string | undefined; plugin: string | undefined; parameters: Record<string, unknown> }>();
    // How far the automation of a compressor takes what decides how hard it works: while a lane is there, it is
    // what is heard, and the plain value is not
    const squashing = ['thresholdDb', 'ratio', 'mixPercent'];
    const automated = new Map<string, Record<string, number>>();
    const furthest = (parameterId: string, values: number[]): number => (parameterId === 'thresholdDb' ? Math.min(...values) : Math.max(...values));
    for (const track of project.tracks) {
      for (const plugin of track.plugins) devices.set(plugin.id, { type: plugin.type, trackId: track.id, plugin: plugin.plugin?.id, parameters: { ...plugin.parameters } });
      for (const lane of track.automation) {
        if (lane.target.kind === 'parameter' && squashing.includes(lane.target.parameterId) && lane.points.length) {
          automated.set(lane.target.pluginId, { ...automated.get(lane.target.pluginId), [lane.target.parameterId]: furthest(lane.target.parameterId, lane.points.map((point) => point.value)) });
        }
      }
    }
    const newTracks = new Map<string, string>();
    const nameOf = (trackId: unknown): string => project.tracks.find((track) => track.id === trackId)?.name ?? (typeof trackId === 'string' ? newTracks.get(trackId) : undefined) ?? 'a track';

    // How much a compressor that stands like this takes off at the loudest moment of what reaches it
    const squash = async (type: string, trackId: string | undefined, now: Record<string, unknown>, how = ''): Promise<void> => {
      const threshold = Number(now.thresholdDb);
      const ratio = Number(now.ratio);
      const mix = Number(now.mixPercent ?? 100) / 100;
      if (!Number.isFinite(threshold) || !(ratio > 1)) return;
      const name = type === 'compressor' ? 'compressor' : 'bus compressor';
      const track = project.tracks.find((one) => one.id === trackId);
      if (track) {
        const peak = await peakInto(track);
        if (peak === null) return;
        const takesOff = Math.max(0, peak - threshold) * (1 - 1 / ratio) * mix;
        if (takesOff > smallMoves.compressionDb + 0.05) {
          big.push(`the ${name} on "${track.name}"${how} would take off about ${takesOff.toFixed(1)} dB at the loudest moment (peak ${peak.toFixed(1)} dB, threshold ${threshold} dB, ratio ${ratio}:1)`);
        }
      } else if (trackId !== undefined && newTracks.has(trackId)) {
        // A track that this same edit makes has nothing to measure yet. The compressor is held to what it would take
        // off sound that reaches full scale: within that it is a small move whatever comes to play into the track.
        const takesOff = Math.max(0, -threshold) * (1 - 1 / ratio) * mix;
        if (takesOff > smallMoves.compressionDb + 0.05) {
          big.push(`the ${name} on "${newTracks.get(trackId)}", a track this edit makes and that can't be measured yet,${how} would take off about ${takesOff.toFixed(1)} dB of sound that reaches full scale (threshold ${threshold} dB, ratio ${ratio}:1)`);
        }
      }
    };
    const defaultsOf = (type: string): Record<string, unknown> => Object.fromEntries(EFFECTS.find((effect) => effect.type === type)!.parameters.map((parameter) => [parameter.id, parameter.default]));

    for (const edit of edits) {
      const { params } = edit;
      const set = (params.parameters ?? {}) as Record<string, unknown>;
      const track = this.touched(project, edit);
      if (edit.command === 'track.create' && typeof params.id === 'string') newTracks.set(params.id, typeof params.name === 'string' ? params.name : params.id);
      // A recording is stretched to fit only so far: beyond that it no longer sounds like itself
      const ratio = edit.command === 'clip.setStretch' ? (params.stretch as { timeRatio?: number } | null)?.timeRatio : undefined;
      if (typeof ratio === 'number' && Math.abs(ratio - 1) > stretchLimit + 1e-9) big.push(`a clip on "${track?.name}" stretched to ${ratio.toFixed(2)} of its length (the limit is ${Math.round(stretchLimit * 100)}% either way)`);
      if (edit.command === 'plugin.insert' || edit.command === 'plugin.setParameters') {
        const inserting = edit.command === 'plugin.insert';
        const id = inserting ? params.id : params.pluginId;
        const device = inserting
          ? { type: String(params.type), trackId: typeof params.trackId === 'string' ? params.trackId : undefined, plugin: typeof params.plugin === 'string' ? params.plugin : undefined, parameters: {} as Record<string, unknown> }
          : typeof id === 'string'
            ? devices.get(id)
            : undefined;
        // Not a device of the project and not one this edit makes: the engine refuses the command, with the ids there are
        if (!device) continue;
        if (inserting && typeof id === 'string') devices.set(id, device);
        const { type } = device;
        const on = nameOf(device.trackId);
        if (type === 'eq') {
          for (const [parameter, value] of Object.entries(set)) {
            if (eqGain.test(parameter) && typeof value === 'number' && Math.abs(value) > smallMoves.eqDb) big.push(`${parameter} of the EQ on "${on}" at ${value} dB`);
          }
        }
        // A plugin of the user's has no ranges that are known beforehand. Once it has been listened to, what a
        // setting was heard to do to the test sound is: its greatest change of tone, and how far it held loud
        // sound back. Where that is not known, nothing is said.
        const profile = type === 'vst3' && device.plugin !== undefined ? await profileOf(device.plugin) : null;
        if (profile?.learned) {
          for (const [parameterId, value] of Object.entries(set)) {
            const parameter = profile.parameters.find((one) => one.id === parameterId);
            const kept = profile.learned.parameters.find((one) => one.id === parameterId);
            if (!parameter || !kept || (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')) continue;
            const heard = heardAt(parameter, kept.places, value);
            if (!heard) continue;
            const where = `"${parameter.name}" of "${profile.name}" on "${on}" at ${typeof value === 'string' ? `"${value}"` : String(value)}`;
            if (Math.abs(heard.toneDb) > smallMoves.eqDb + 0.05) {
              big.push(`${where}, which was heard to change the tone by about ${heard.toneDb > 0 ? '+' : '\u2212'}${Math.abs(heard.toneDb).toFixed(1)} dB when the plugin was listened to`);
            }
            if (-heard.dynamicsDb > smallMoves.compressionDb + 0.05) {
              big.push(`${where}, which was heard to hold loud sound back by about ${(-heard.dynamicsDb).toFixed(1)} dB when the plugin was listened to`);
            }
          }
        }
        Object.assign(device.parameters, set);
        if (type === 'compressor' || type === 'busCompressor') {
          await squash(type, device.trackId, { ...defaultsOf(type), ...device.parameters, ...(typeof id === 'string' ? automated.get(id) : undefined) });
        }
      }
      if (edit.command === 'automation.setPoints' || edit.command === 'automation.clear') {
        const target = (params.target ?? {}) as { kind?: string; pluginId?: string; parameterId?: string };
        const device = target.kind === 'parameter' && typeof target.pluginId === 'string' ? devices.get(target.pluginId) : undefined;
        const parameterId = target.parameterId ?? '';
        const values = edit.command === 'automation.clear' ? [] : ((params.points ?? []) as Array<{ value?: unknown }>).map((point) => Number(point.value)).filter((value) => Number.isFinite(value));
        if (device?.type === 'eq' && eqGain.test(parameterId) && values.length) {
          const most = Math.max(...values.map((value) => Math.abs(value)));
          if (most > smallMoves.eqDb) big.push(`${parameterId} of the EQ on "${nameOf(device.trackId)}" automated to ${most} dB`);
        }
        // A compressor worked by automation is a compressor all the same: it is judged where the lane takes it furthest
        if (device && (device.type === 'compressor' || device.type === 'busCompressor') && squashing.includes(parameterId)) {
          const lanes = { ...automated.get(target.pluginId!) };
          if (values.length) lanes[parameterId] = furthest(parameterId, values);
          else delete lanes[parameterId];
          automated.set(target.pluginId!, lanes);
          if (values.length) await squash(device.type, device.trackId, { ...defaultsOf(device.type), ...device.parameters, ...lanes }, ', where its automation goes furthest,');
        }
      }
    }
    return big;
  }

  /**
   * Takes this run's own step back, if it is still the newest thing that happened to the project. Gives the
   * project's revision after it, or why it was not done, in words that end the sentence "could not be taken back: …".
   */
  private async takeBack(revision: number, why: string): Promise<{ revision: number } | { why: string }> {
    const newest = (await this.engine.command('history.list', { meta: this.meta, limit: 1 })).entries[0];
    // Someone changed the project while the edit was measured: an undo would take their change, not this one
    if (!newest || newest.revision !== revision || newest.runId !== this.options.runId || newest.undone || /^history\./.test(newest.command)) {
      return { why: 'the project was changed by someone else meanwhile' };
    }
    try {
      // The engine is told which revision the undo is meant for, and holds it to that where it checks
      const undone = await this.engine.command('history.undo', { meta: { ...this.meta, reason: why, baseRevision: revision } });
      return { revision: undone.revision };
    } catch (error) {
      if (!(error instanceof EngineError)) throw error;
      return { why: `the engine refused to undo it (${error.reason ?? 'ERROR'}: ${error.message})` };
    }
  }

  /**
   * Routine work the app does itself: a clip that is cut in the middle of its recording, at its start or at its
   * end, and has no fade there gets a short one, so that the cut does not click. One step, with its reason, that
   * can be undone like any other. Not on a track the user leaves as it is, and not on the Flair tracks, whose
   * clips the moments fade themselves. Returns how many clips it changed.
   */
  private async fadesAtCuts(): Promise<number> {
    const project = await this.project();
    const lengths = new Map(project.assets.map((asset) => [asset.id, asset.lengthSeconds]));
    const commands: Array<{ command: 'clip.setFades'; params: { clipId: string; fadeInSeconds: number; fadeOutSeconds: number } }> = [];
    for (const track of project.tracks) {
      if (track.kind !== 'audio' || track.locked || isFlair(track)) continue;
      for (const clip of track.clips) {
        const whole = lengths.get(clip.assetId);
        const cutAtStart = clip.offsetSeconds > 0.02;
        const cutAtEnd = whole !== undefined && clip.offsetSeconds + clip.lengthSeconds < whole - 0.02;
        const fadeInSeconds = cutAtStart && clip.fadeInSeconds === 0 ? cutFadeSeconds : clip.fadeInSeconds;
        const fadeOutSeconds = cutAtEnd && clip.fadeOutSeconds === 0 ? cutFadeSeconds : clip.fadeOutSeconds;
        if (fadeInSeconds !== clip.fadeInSeconds || fadeOutSeconds !== clip.fadeOutSeconds) commands.push({ command: 'clip.setFades', params: { clipId: clip.id, fadeInSeconds, fadeOutSeconds } });
      }
    }
    if (!commands.length) return 0;
    const done = await this.engine.command('batch.apply', { meta: { ...this.meta, reason: `A short fade on ${commands.length} clip${commands.length === 1 ? '' : 's'} cut in the middle of a recording (the app's routine work)`, baseRevision: project.revision }, commands });
    if (this.seen !== null && this.seen === project.revision) this.seen = done.revision;
    return commands.length;
  }

  private async edit(tool: EditTool, input: { reason: string; goal: Record<string, unknown>; commands: EditCommand[]; why_further?: string }): Promise<string> {
    const { limits } = this;
    if (this.actions.length >= limits.edits) {
      refuse(this.options.stepOnly ? `This stage's limit of ${limits.edits} edits is reached. Call next_step now, and say in the hand-over what is left undone.` : `This stage's limit of ${limits.edits} edits is reached. Call finish_stage now, and say in "unfinished" what is left undone.`);
    }
    const mine = allowed[this.stage][tool] ?? [];
    const edits = input.commands.map((edit) => {
      if (!mine.includes(edit.command as keyof Commands)) refuse(`"${edit.command}" is not a command of ${tool} in the ${stageNames[this.stage]} stage. It takes: ${mine.join(', ')}.`);
      // The step's own meta counts for all
      const { meta: _meta, ...params } = edit.params ?? {};
      return { command: edit.command, params };
    });

    const project = await this.project();
    const raw = input.goal as { measure: Goal['measure']; of: string; by?: string; hz?: number; direction: Goal['direction']; target?: number; section_id?: string; from?: unknown; to?: unknown };
    const range = this.rangeOf(project, raw);
    const goal: Goal = {
      measure: raw.measure,
      of: raw.of,
      ...(raw.by !== undefined ? { by: raw.by } : {}),
      ...(raw.hz !== undefined ? { hz: raw.hz } : {}),
      direction: raw.direction,
      ...(raw.target !== undefined ? { target: raw.target } : {}),
      ...(range.from || range.to ? { range } : {}),
    };
    const wrong = goalProblem(goal);
    if (wrong) refuse(wrong);
    if (goal.of !== 'mix') this.trackOf(project, goal.of);
    if (goal.by) this.trackOf(project, goal.by);
    const inWords = goalText(goal).replace(/trk_[0-9a-z]{12}/g, (id) => `"${project.tracks.find((track) => track.id === id)?.name ?? id}"`);

    const key = goalKey(goal);
    const tried = this.rounds.get(key) ?? 0;
    if (tried >= limits.roundsPerGoal) {
      refuse(`${tried} edits have been made towards this goal (${inWords}), which is the limit. Leave it where it is and go on to another goal, or finish the stage and say what was reached.`);
    }

    const pair = this.ownPluginPair(edits);
    if (pair) {
      // One id for both, so that what is known of the plugin counts for the settings too
      const id = typeof edits[0]!.params.id === 'string' ? edits[0]!.params.id : `plg_${Array.from({ length: 12 }, () => '0123456789abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 36)]).join('')}`;
      edits[0] = { command: edits[0]!.command, params: { ...edits[0]!.params, id } };
      edits[1] = { command: edits[1]!.command, params: { ...edits[1]!.params, pluginId: id } };
    }
    const on = !pair && this.ownPluginOn(project, edits);
    const two = pair || on;
    // The settings of a plugin that is not there yet touch the track it is put on: the insert says which
    this.rules(project, two ? [edits[0]!] : edits);
    const big = await this.bigMoves(project, edits);
    const why = input.why_further?.trim() ?? '';
    if (big.length && !why) {
      refuse(`This goes beyond a small move: ${big.join('; ')}. Stay within ${smallMoves.eqDb} dB of EQ, ${smallMoves.compressionDb} dB of compression and ${Math.round(stretchLimit * 100)}% of stretch, or send it again with "why_further" saying why this case needs more.`);
    }

    // A fader moved under a moment's copy: the copy's gain goes with it, in the same step, so that it is measured,
    // kept and taken back with the edit
    const follow = two ? [] : copiesFollow(project, this.moments, edits);
    const sent = follow.length ? [...edits, ...follow.map((one) => ({ command: 'clip.setGain', params: { clipId: one.clipId, gainDb: one.gainDb } }))] : edits;

    let before: number | null;
    try {
      before = await goalValue(this.engine, this.meta, goal, this.untilStopped);
    } catch (error) {
      // Stopped before the edit reached the project: it is not made
      if (error instanceof MeasureError && this.stopped) refuse('The run has been stopped. Nothing was done.');
      // An arrangement that starts from an empty timeline has nothing to measure before its first clips are placed:
      // the edit stands if what it made can be measured
      if (!(error instanceof MeasureError) || this.stage !== 'arrange' || project.tracks.some((track) => track.clips.length)) throw error;
      before = null;
    }
    this.options.onWorking?.({ tool, reason: input.reason, goal: inWords, commands: edits });
    try {
      const meta = { ...this.meta, reason: input.reason.slice(0, 300), ...(this.seen !== null ? { baseRevision: this.seen } : {}) };
      let applied: { revision: number; results: unknown[] };
      // The revision of the edit's first step, where it makes more than one
      let first: number | null = null;
      if (two) {
        const [did, undid] = pair ? ['put in', 'taken out again'] : ['switched on', 'switched off again'];
        const put = await this.engine.command('batch.apply', { meta, commands: [edits[0]!] });
        first = put.revision;
        try {
          const set = await this.engine.command('plugin.setParameters', { ...(edits[1]!.params as Omit<Commands['plugin.setParameters']['params'], 'meta'>), meta: { ...meta, baseRevision: put.revision } });
          applied = { revision: set.revision, results: [...put.results, set] };
        } catch (error) {
          if (!(error instanceof EngineError)) throw error;
          // Not set as asked: the plugin is not left in the song as it came
          const inStep = this.seen === null || put.revision === this.seen + 1;
          if (inStep) this.seen = put.revision;
          let out = `It was ${undid}, and the project is as it was before this edit.`;
          try {
            const took = await this.takeBack(put.revision, 'Taken back: the plugin could not be set as asked.');
            if ('revision' in took) {
              if (inStep) this.seen = took.revision;
            } else out = `It could not be ${undid} (${took.why}): it stands in the project as it came. Look at the project with get_project before you go on.`;
          } catch (undoError) {
            out = `It could not be ${undid} (${undoError instanceof Error ? undoError.message : String(undoError)}): it stands in the project as it came. Look at the project with get_project before you go on.`;
          }
          return refuse(`The plugin was ${did}, but could not be set: ${error.message} ${out} No edit is counted.`);
        }
      } else if (this.ownPluginSet(project, edits[0]!)) {
        // Alone, as the rules have seen to, and sent as itself: a step like any other, which undo takes back
        const set = await this.engine.command('plugin.setParameters', { ...(edits[0]!.params as Omit<Commands['plugin.setParameters']['params'], 'meta'>), meta });
        applied = { revision: set.revision, results: [set] };
      } else {
        applied = await this.engine.command('batch.apply', { meta, commands: sent });
      }

      // From here on nothing is thrown: the edit may be in the project, and whatever fails after it, the edit is
      // written down, counted, and told to the model as what it is.
      //
      // Commands that leave everything as it was make no step. The engine then answers with the revision the
      // project had already, which is the step of whoever changed it last: not one to count, and never one to undo.
      let changed = applied.revision > project.revision;
      if (changed) {
        try {
          const newest = (await this.engine.command('history.list', { meta: this.meta, limit: 1 })).entries[0];
          if (newest && newest.revision === applied.revision && (newest.runId !== this.options.runId || /^history\./.test(newest.command))) changed = false;
        } catch {
          // The log can't be asked: the edit counts as made, and taking it back looks again
        }
      }
      if (!changed) return 'Nothing changed: the project already was as these commands leave it. No edit was made, and none is counted.';

      this.rounds.set(key, tried + 1);
      // The model has seen what it did itself. Where someone else changed the project since it last looked, it
      // has not seen that, and its view stays as old as it is: a later edit of what they changed is a CONFLICT.
      const inStep = this.seen === null || (first ?? applied.revision) === this.seen + 1;
      if (inStep) this.seen = applied.revision;

      let after: number | null = null;
      let unmeasured: string | null = null;
      try {
        after = await goalValue(this.engine, this.meta, goal, this.seenThrough);
      } catch (error) {
        // Nothing plays there any more, where something did: the edit took it all away. That is a value, none,
        // and whether it is worse is for the goal to say: see below.
        // Otherwise: a measurement that can't be made, or the engine itself falling over what the edit put in
        if (!(error instanceof NothingPlays && before !== null)) unmeasured = error instanceof Error ? error.message : String(error);
      }
      // Worse too: what could be measured before and is silent now, unless less of it was the goal
      const worse = unmeasured !== null || (before !== null && after !== null && gotWorse(goal, before, after)) || (before !== null && after === null && goal.direction !== 'down');
      let back = false;
      let notBack = '';
      let revision = applied.revision;
      if (worse) {
        try {
          const why = unmeasured ? 'Taken back: its effect could not be measured.' : 'Taken back: it made its own goal worse.';
          let took = await this.takeBack(applied.revision, why);
          // An edit of two steps: the one under it too, which is this run's own and was the newest before it
          if ('revision' in took && first !== null && applied.revision > first) {
            if (inStep) this.seen = took.revision;
            try {
              took = { revision: (await this.engine.command('history.undo', { meta: { ...this.meta, reason: why, baseRevision: took.revision } })).revision };
            } catch (error) {
              if (!(error instanceof EngineError)) throw error;
              took = { why: `its settings were taken back, but the engine refused to take the plugin out again (${error.reason ?? 'ERROR'}: ${error.message})` };
            }
          }
          if ('revision' in took) {
            back = true;
            revision = took.revision;
            if (inStep) this.seen = took.revision;
          } else notBack = took.why;
        } catch (error) {
          notBack = `the engine did not answer (${error instanceof Error ? error.message : String(error)})`;
        }
      }

      // The copies that followed a fader are as the moment would put them in again
      if (follow.length && !back) {
        for (const one of follow) {
          const put = one.moment.apply.find((step) => step.command === 'clip.add' && step.params.id === one.clipId);
          if (put) put.params = { ...put.params, gainDb: one.gainDb };
        }
        this.toldOfMoments();
      }

      const action: Action = {
        n: this.actions.length + 1,
        runId: this.options.runId,
        tool,
        reason: input.reason,
        goal,
        goalWords: inWords,
        commands: edits,
        before,
        after,
        outcome: back ? 'reverted' : 'kept',
        whyFurther: why || null,
        step: applied.revision,
        revision,
        at: new Date().toISOString(),
      };
      this.actions.push(action);
      try {
        this.options.onAction?.(action);
      } catch {
        // The one who listens failed, not the edit: it is in the list all the same
      }

      const count = `Edit ${this.actions.length} of ${limits.edits} in this stage. Try ${tried + 1} of ${limits.roundsPerGoal} at this goal.`;
      const stale = inStep ? [] : ['The project was changed by someone else since you last read it. Read it again with get_project before you go on.'];
      if (back) {
        const what = unmeasured ? `its effect could not be measured (${unmeasured})` : `the goal got worse. ${inWords}: ${fixed(before)} before, ${fixed(after)} after`;
        return [`TAKEN BACK: ${what}. The project is as it was before this edit. Try something else, or leave this goal.`, ...stale, count].join('\n');
      }
      if (unmeasured) {
        return `The edit was applied, but its effect could not be measured (${unmeasured}), and it could not be taken back: ${notBack}. It stands, unmeasured. Look at the project again with get_project before you go on, and undo it with an edit of your own if it should go.\n${count}`;
      }
      if (worse) {
        return `The goal got worse (${inWords}: ${fixed(before)} before, ${fixed(after)} after), but ${notBack}, so this edit could not be taken back as one step. It stands. Look at the project again and undo it with an edit of your own if it should go.\n${count}`;
      }
      // What the edit made, by the names the engine gave
      const made: string[] = [];
      applied.results.forEach((result, index) => {
        for (const kind of ['track', 'plugin', 'clip', 'section'] as const) {
          const thing = (result as Record<string, { id?: string } | undefined>)[kind];
          if (thing?.id && /\.(create|insert|add|split)$/.test(edits[index]?.command ?? '')) made.push(`${kind} ${thing.id}`);
        }
      });
      const moved = before !== null && after === null ? `${fixed(before)} before, and nothing sounds there now` : before === null || after === null ? 'there is nothing to compare: one of the two could not be measured' : `${fixed(before)} before, ${fixed(after)} after`;
      // An edit that left its goal where it was is kept, and said to have done nothing for it
      const still = before !== null && after !== null && fixed(before) === fixed(after);
      const followed = follow.length ? [`${follow.length === 1 ? 'The copy a moment made of this sound went' : `${follow.length} copies that moments made of these sounds went`} with the fader, so ${follow.length === 1 ? 'it is' : 'they are'} as loud against ${follow.length === 1 ? 'its' : 'their'} track as before.`] : [];
      return [`Kept${still ? ', but the goal did not move' : ''}. ${inWords}: ${moved}.`, ...(made.length ? [`New: ${made.join(', ')}.`] : []), ...followed, ...stale, count].join('\n');
    } finally {
      try {
        this.options.onWorking?.(null);
      } catch {
        // As with onAction: the edit is done, whoever was told of it
      }
    }
  }

  /** What an arrangement has to be: sections without gaps, none of them silent, and what is chosen is on the timeline. */
  private arrangeChecks(project: Project, mix: Analysis): Check[] {
    const checks: Check[] = [];
    const sections = [...project.sections].sort((a, b) => a.startBar - b.startBar);
    const gaps: string[] = [];
    let next = 1;
    for (const section of sections) {
      if (section.startBar > next) gaps.push(`bars ${next} to ${section.startBar - 1}`);
      next = section.startBar + section.lengthBars;
    }
    checks.push({
      what: 'sections from the first bar on, without gaps',
      ok: sections.length > 0 && gaps.length === 0,
      must: true,
      words: !sections.length ? 'The song has no sections.' : gaps.length ? `No section holds ${gaps.join(', ')}.` : `${sections.length} sections hold bars 1 to ${next - 1}, without a gap.`,
    });
    const silent = mix.sections.filter((one) => one.integratedLufs === null || one.integratedLufs < -60).map((one) => `"${one.name}"`);
    checks.push({ what: 'no section is silent', ok: silent.length === 0, must: true, words: silent.length ? `Nothing sounds in ${silent.join(', ')}.` : 'Something sounds in every section.' });

    // What a section says is chosen has to be there: a clip of that recording on the part's track, beginning in the section
    const per = beatsPerBar(project);
    const missing: string[] = [];
    for (const section of sections) {
      const from = (section.startBar - 1) * per;
      const to = from + section.lengthBars * per;
      for (const choice of section.choices) {
        const part = project.parts.find((one) => one.id === choice.partId);
        const variant = part?.variants.find((one) => one.id === choice.variantId);
        const track = project.tracks.find((one) => one.partId === choice.partId);
        const there = !!variant && !!track?.clips.some((clip) => clip.assetId === variant.assetId && clip.startBeats >= from - 1e-6 && clip.startBeats < to - 1e-6);
        if (!there) missing.push(`"${variant?.name ?? choice.variantId}" of ${part?.name ?? choice.partId} in "${section.name}"`);
      }
    }
    const chosen = sections.reduce((sum, section) => sum + section.choices.length, 0);
    checks.push({
      what: 'what is chosen is on the timeline',
      ok: chosen > 0 && missing.length === 0,
      must: true,
      words: !chosen ? NONE_CHOSEN : missing.length ? `Chosen and not placed with a clip that begins in its section: ${missing.join('; ')}.` : `${chosen} choices, each with its clip in place.`,
    });

    // Where a part has alternatives and plays in several sections, the same one throughout is worth a word
    const same = project.parts
      .filter((part) => part.variants.length > 1)
      .filter((part) => {
        const used = sections.flatMap((section) => section.choices.filter((choice) => choice.partId === part.id).map((choice) => choice.variantId));
        return used.length > 1 && new Set(used).size === 1;
      })
      .map((part) => part.name);
    if (same.length) checks.push({ what: 'variants change across the song', ok: false, must: false, words: `The same variant plays in every section it is in, though there are others: ${same.join(', ')}.` });
    // With flair: a section that comes back is not a copy of the time before
    if ((this.options.flair ?? 'none') !== 'none') {
      const copies = repeatsAlike(project).map(([later, earlier]) => `"${later}" plays just what "${earlier}" plays`);
      checks.push({ what: 'a section that comes back differs', ok: copies.length === 0, must: false, words: copies.length ? `${copies.join('; ')}.` : 'No section is a copy of the one before it of its kind.' });
    }
    const unused = unusedVariants(project);
    checks.push({ what: 'variants left unused', ok: true, must: false, words: unused.length ? `Left unused: ${unused.join('; ')}.` : 'Every variant is used.' });
    return checks;
  }

  /** What the stage has to have reached, measured now. */
  async checks(): Promise<Check[]> {
    const checks: Check[] = [];
    // A Live Set that held only Session View clips comes in with parts and variants and an empty timeline: there is
    // nothing to prepare before the arrangement is built, and the Mix stage holds the headroom afterwards
    if (this.stage === 'prepare' && !(await this.project()).tracks.some((track) => track.clips.length)) {
      return [{ what: 'something on the timeline', ok: true, must: false, words: 'Nothing is on the timeline yet. Levels are checked once the arrangement is built.' }];
    }
    let mix;
    try {
      mix = await measureMix(this.engine, this.meta, {}, null, this.seenThrough);
    } catch (error) {
      if (!(error instanceof MeasureError)) throw error;
      return [{ what: 'the mix can be measured', ok: false, must: true, words: `The mix could not be measured: ${error.message}` }];
    }
    const peak = mix.peaks.trueDb;
    const clipping = mix.problems.find((problem) => problem.kind === 'clipping');
    checks.push({ what: 'nothing clips', ok: !clipping, must: true, words: clipping ? clipping.words : 'Nothing clips in the mix.' });
    if (this.stage === 'master') {
      const lufs = mix.loudness.integratedLufs;
      const off = lufs === null ? null : lufs - this.target.lufs;
      checks.push({
        what: 'loudness on target',
        ok: off !== null && Math.abs(off) <= 0.5,
        must: true,
        words: lufs === null ? 'The mix has no loudness: next to nothing sounds.' : `Integrated loudness ${fixed(lufs)} LUFS; the target is ${this.target.lufs} LUFS, within 0.5.`,
      });
      checks.push({
        what: 'true peak under the ceiling',
        ok: peak !== null && peak <= this.target.ceilingDb + 0.05,
        must: true,
        words: `True peak ${fixed(peak)} dBTP; the ceiling is ${this.target.ceilingDb} dBTP.`,
      });
    } else {
      // A master fader that is turned down hides how loud the tracks add up: mastering raises it again, and the
      // room has to be there then. So the peak is taken as it would be with the fader at 0 dB.
      const fader = (await this.project()).tracks.find((track) => track.kind === 'master')?.volumeDb ?? 0;
      const down = fader < 0 && Number.isFinite(fader) ? fader : 0;
      const raised = peak === null ? null : peak - down;
      checks.push({
        what: 'room left for mastering',
        ok: raised !== null && raised <= mixHeadroomDb + 0.05,
        // Arrange has no faders: a mix that got louder with more parts playing is said, and is the Mix stage's to put right
        must: this.stage !== 'arrange',
        words: down
          ? `True peak of the mix ${fixed(peak)} dBTP with the master fader at ${fixed(fader)} dB, so ${fixed(raised)} dBTP with it at 0 dB; it should be at or below ${mixHeadroomDb} dBTP.`
          : `True peak of the mix ${fixed(peak)} dBTP; it should be at or below ${mixHeadroomDb} dBTP.`,
      });
    }
    // Where the arrangement is kept, what it has to be is not this stage's to answer for
    if (this.stage === 'arrange' && !this.momentsOnly) checks.push(...this.arrangeChecks(await this.project(), mix));
    if (this.stage !== 'prepare' && mix.channels === 2) {
      const worst = Math.min(...mix.stereo.monoLossByBand);
      const at = mix.bandsHz[mix.stereo.monoLossByBand.indexOf(worst)]!;
      checks.push({ what: 'mono holds up', ok: worst >= -3, must: false, words: `Summed to mono, the most that is lost in any band is ${fixed(worst)} dB, around ${at} Hz. More than 3 dB is too much.` });
    }
    return checks;
  }

  //====================================================================================================================
  /** The tools of this stage. */
  tools(): Tool[] {
    const stage = this.stage;
    const position = { type: 'object', description: 'A place: {"bar": 9}, {"bar": 9, "beat": 3}, {"beats": 32} or {"seconds": 12.5}.' };
    const tools: Tool[] = [];
    const add = (name: string, description: string, input_schema: Record<string, unknown>, run: (input: never) => Promise<string | Seen>): void => {
      tools.push({
        name,
        description,
        input_schema,
        run: (input: unknown) =>
          this.inLine(name, input, async () => {
            // Checked here, whoever calls: not every loop holds what a model sends against the tool's schema, and
            // none of them looks at lengths. A command of another stage is left to the edit itself, which says in
            // words what this stage takes.
            const problems = [...checkAnswer(input_schema, input).map((problem) => problem.replace(/^answer/, 'the input')), ...lengthProblems(input_schema, input, 'the input')].filter(
              (problem) => !/\.commands\[\d+\]\.command should be one of /.test(problem),
            );
            if (problems.length) refuse(`The input does not fit ${name}: ${problems.slice(0, 8).join('; ')}. Nothing was done.`);
            return run(input as never);
          }),
      });
    };

    add('get_project', 'The project in a screenful: tempo, key, brief, sections, and every track in a line with its id, level, routing and devices. Start here.', object({}), async () => {
      const project = await this.project();
      this.seen = project.revision;
      // Where the project is not at the tempo of its recordings, that is said first of all
      const recorded = recordedTempo(project).tempo;
      const tempo = recorded ? `TEMPO: ${tempoWords(recorded)} ${this.stage === 'prepare' ? `set_tempo puts the project at ${recorded.bpm} bpm.` : 'The Prepare stage can put that right.'}\n` : '';
      return `${tempo}${projectText(project)}`;
    });

    add(
      'get_track',
      'One track with everything on it: each device with what is set on it, each automation lane, each clip with its id.',
      object({ track_id: { type: 'string' } }, ['track_id']),
      async (input: { track_id: string }) => {
        const project = await this.project();
        // One track is not the whole project: what else has changed since the model last saw all of it, it has
        // still not seen. Only where it has seen nothing yet does this count as its first look.
        this.seen ??= project.revision;
        return trackText(project, input.track_id) ?? refuse(`There is no track ${input.track_id}. get_project lists the tracks with their ids.`);
      },
    );

    add('get_parts', 'The parts with their variants: the alternative recordings of each musical role, the track that plays it, which variant is chosen in which section, and what is used nowhere.', object({}), async () => {
      const project = await this.project();
      this.seen ??= project.revision;
      return partsText(project);
    });

    add(
      'get_effect',
      'The bundled effects you can put on a track in this stage. With "type": every parameter of that effect, with its id, its range and its default. With "plugin_id": a device that is on a track, with what each parameter stands at. With "plugin": a plugin of the user\u2019s before it is on a track, with its parameters and what listening to it found each to do.',
      object({ type: { type: 'string' }, plugin_id: { type: 'string' }, plugin: { type: 'string' } }),
      async (input: { type?: string; plugin_id?: string; plugin?: string }) => {
        const mine = effectsOf[stage];
        if (input.plugin_id) {
          const got = await this.engine.command('plugin.getParameters', { meta: this.meta, pluginId: input.plugin_id });
          if (got.plugin.type !== 'vst3') {
            return `${got.plugin.id} on ${got.trackId}${got.plugin.bypass ? ', bypassed' : ''}:\n${effectText(got.plugin.type)}\nSet now: ${JSON.stringify(got.plugin.parameters)}`;
          }
          const { profile } = await this.engine.command('plugin.getProfile', { meta: this.meta, plugin: got.plugin.plugin!.id });
          return `${got.plugin.id} on ${got.trackId}${got.plugin.bypass ? ', bypassed' : ''}: "${profile.name}", a plugin of the user's. Its parameters are set by what the plugin shows, as text, with plugin.setParameters in an edit that holds nothing else.${got.plugin.bypass ? ' It is switched off, and a plugin takes settings only while sound runs through it: switch it on and set it in one edit that holds plugin.bypass with "bypass": false and then plugin.setParameters for it, and nothing else. That edit is judged once, with the plugin set as you asked.' : ''}${profile.aiMayLook ? ' look_at_plugin shows its window.' : ''}\n${pluginText(profile, got.shown ?? {})}`;
        }
        if (input.plugin) {
          const { plugins } = await this.engine.command('plugin.list', { meta: this.meta });
          const found = plugins.find((plugin) => plugin.id === input.plugin && plugin.aiMayUse);
          if (!found) return refuse(`There is no plugin "${input.plugin}" that the user lets you use. The ones you may use: ${plugins.filter((plugin) => plugin.aiMayUse).map((plugin) => `"${plugin.name}" (${plugin.id})`).join('; ') || 'none'}.`);
          const { profile } = await this.engine.command('plugin.getProfile', { meta: this.meta, plugin: found.id });
          return `"${profile.name}" by ${profile.maker}, a plugin of the user's (plugin.insert with type "vst3" and "plugin": "${found.id}"; it starts as it comes and takes no parameters there). Its parameters are set by what the plugin shows, as text, with plugin.setParameters. Put it in and set it in one edit that holds those two commands and nothing else: plugin.insert, then plugin.setParameters with "pluginId": "new" and the settings you want it to start with. The edit is judged once, on its goal, with the plugin set as you asked; the plugin's own starting settings are never judged. Set what matters for the goal there (a compressor's threshold and makeup, a reverb's mix): a plugin that is put in without settings is judged as it comes. After that, each change to it is a plugin.setParameters edit that holds nothing else.${profile.aiMayLook ? ' To see its window before it is heard: put it in alone with "bypass": true, call look_at_plugin, then switch it on and set it in one edit that holds plugin.bypass with "bypass": false and then plugin.setParameters for it, and nothing else.' : ''}\n${pluginText(profile)}`;
        }
        if (input.type) {
          if (momentEffects.includes(input.type)) return refuse(`"${input.type}" belongs to a moment at a change of section: add_moment puts it in, in Arrange. It is not an effect to put on a track by hand.`);
          if (mine && !mine.includes(input.type)) return refuse(`The ${stageNames[stage]} stage has these effects: ${mine.join(', ') || 'none'}.`);
          return effectText(input.type) ?? refuse(`There is no effect "${input.type}". The effects are: ${EFFECTS.map((effect) => effect.type).join(', ')}.`);
        }
        const lines = EFFECTS.filter((effect) => !momentEffects.includes(effect.type) && (!mine || mine.includes(effect.type))).map((effect) => `${effect.type} - ${effect.name}. ${effect.summary}`);
        if (!mine) {
          const { plugins } = await this.engine.command('plugin.list', { meta: this.meta });
          const usable = plugins.filter((plugin) => plugin.aiMayUse);
          if (usable.length) {
            const said: string[] = [];
            for (const plugin of usable.slice(0, 30)) {
              const { profile } = await this.engine.command('plugin.getProfile', { meta: this.meta, plugin: plugin.id });
              const heard = profile.learned?.heard ?? [];
              said.push(`"${plugin.name}" by ${plugin.maker} (${plugin.id})${profile.learned ? (heard.length ? `, heard to change: ${heard.join(', ')}` : ', heard to change nothing by one parameter alone') : ', not listened to yet'}`);
            }
            lines.push(`Plugins of the user's that you may use (plugin.insert with type "vst3" and "plugin"; get_effect with "plugin" says what one's parameters do): ${said.join('; ')}`);
          }
        }
        return lines.join('\n') || 'This stage puts no effects on tracks.';
      },
    );

    // Where the user's own plugins can be used, one can be looked at
    if (!effectsOf[stage]) {
      add(
        'look_at_plugin',
        'A picture of the window of a plugin of the user\'s that is on a track ("plugin_id", a device id from get_track), as the plugin draws it now: its controls, their labels and what they stand at. For finding out which control is which parameter and what kind of plugin it is: set one parameter, look again, and see what moved. Only for a plugin the user has allowed pictures of. It opens the plugin\'s window on the user\'s screen and leaves it open. A picture costs far more than text: for what the parameters stand at, use get_effect.',
        object({ plugin_id: { type: 'string' } }, ['plugin_id']),
        async (input: { plugin_id: string }): Promise<Seen> => {
          const got = await this.engine.command('plugin.getParameters', { meta: this.meta, pluginId: input.plugin_id });
          if (got.plugin.type !== 'vst3') return refuse(`${got.plugin.id} is a bundled effect, which has no window of its own. get_effect with "plugin_id" says all there is to it.`);
          // Asked before the window is opened: a window that opens and then shows nothing to you is no use to the user
          const { profile } = await this.engine.command('plugin.getProfile', { meta: this.meta, plugin: got.plugin.plugin!.id });
          if (!profile.aiMayLook) return refuse(`The user has not allowed pictures of "${profile.name}". Work from what get_effect says of it, or ask the user to allow pictures of it in Settings.`);
          await this.engine.command('plugin.openWindow', { meta: this.meta, pluginId: got.plugin.id });
          // A plugin draws a moment after its window opened or a value changed, and the engine does not wait inside a command
          await new Promise((resolve) => setTimeout(resolve, this.options.drawMs ?? 500));
          let { picture } = await this.engine.command('plugin.picture', { meta: this.meta, pluginId: got.plugin.id });
          // The same picture as at the last look, to the pixel: most likely the plugin has not drawn again yet after
          // a change (some only look at their values a few times a second, and later on a busy computer). Once more,
          // after a longer while; if nothing changed, that is what it is.
          if (this.looked.get(got.plugin.id) === picture.data) {
            await new Promise((resolve) => setTimeout(resolve, 2 * (this.options.drawMs ?? 500)));
            ({ picture } = await this.engine.command('plugin.picture', { meta: this.meta, pluginId: got.plugin.id }));
          }
          this.looked.set(got.plugin.id, picture.data);
          return { text: `The window of "${profile.name}" (${got.plugin.id} on ${got.trackId}) as it is drawn now, ${picture.width} by ${picture.height} pixels. Its window is open on the user's screen.`, picture };
        },
      );
    }

    add(
      'measure',
      [
        'Measures sound. "what" says of what:',
        '"mix": the whole mix. "track": one track alone, after its devices and fader (needs track_id). "track_source": the same track before its devices and fader. "masking": which tracks cover which (track_ids: 2 to 8; left out: all that sound). "file": a recording as it was imported, with its tempo and key (needs asset_id). "checkpoint": the mix as it was at a checkpoint (needs checkpoint_id).',
        'A stretch of the song can be given by section_id, or by from and to.',
        'The answer has loudness, true peak, crest, the fullest bands, stereo, problems, and each section. "detail" adds more: "spectrum" every third-octave band, "stereo" the width and mono loss of every band, "sections" the fullest bands of each section.',
      ].join('\n'),
      object(
        {
          what: { enum: ['mix', 'track', 'track_source', 'masking', 'file', 'checkpoint'] },
          track_id: { type: 'string' },
          track_ids: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 8 },
          asset_id: { type: 'string' },
          checkpoint_id: { type: 'string' },
          section_id: { type: 'string' },
          from: position,
          to: position,
          detail: { enum: ['summary', 'spectrum', 'stereo', 'sections'] },
        },
        ['what'],
      ),
      async (input: { what: string; track_id?: string; track_ids?: string[]; asset_id?: string; checkpoint_id?: string; section_id?: string; from?: unknown; to?: unknown; detail?: MeasureDetail }) => {
        const project = await this.project();
        const range = this.rangeOf(project, input);
        const detail = input.detail ?? 'summary';
        switch (input.what) {
          case 'mix':
            return analysisText(await measureMix(this.engine, this.meta, range, null, this.untilStopped), 'The whole mix', detail);
          case 'checkpoint': {
            const checkpoint = project.checkpoints.find((one) => one.id === input.checkpoint_id) ?? refuse(`There is no checkpoint ${input.checkpoint_id}. get_project lists them.`);
            return analysisText(await measureMix(this.engine, this.meta, range, checkpoint.id, this.untilStopped), `The mix as it was at "${checkpoint.name}"`, detail);
          }
          case 'track':
          case 'track_source': {
            const track = this.trackOf(project, input.track_id ?? refuse(`"${input.what}" needs track_id.`));
            const source = input.what === 'track_source';
            return analysisText(await measureTrack(this.engine, this.meta, track.id, source ? 'source' : 'output', range, this.untilStopped), `"${track.name}" alone, ${source ? 'before its devices and fader' : 'after its devices and fader'}`, detail);
          }
          case 'masking':
            for (const id of input.track_ids ?? []) this.trackOf(project, id);
            return maskingText(await measureMasking(this.engine, this.meta, input.track_ids ?? null, range, this.untilStopped), project);
          default: {
            const asset = project.assets.find((one) => one.id === input.asset_id) ?? refuse(`There is no file ${input.asset_id ?? '(asset_id is missing)'}. get_track names the file of each clip; its id starts with ast_.`);
            return analysisText(await measureAsset(this.engine, this.meta, asset.id, this.untilStopped), `The file "${asset.name}" as it was imported`, detail);
          }
        }
      },
    );

    add(
      'compare',
      'Two states of the mix against each other: a checkpoint by its id, or "now" for the project as it stands. Says how loudness, true peak, dynamics and each band differ. Louder is not better.',
      object({ a: { type: 'string' }, b: { type: 'string' }, section_id: { type: 'string' }, from: position, to: position }, ['a', 'b']),
      async (input: { a: string; b: string; section_id?: string; from?: unknown; to?: unknown }) => {
        const project = await this.project();
        const side = (id: string): string | null => (id === 'now' ? null : (project.checkpoints.find((one) => one.id === id)?.id ?? refuse(`There is no checkpoint ${id}. Give a checkpoint's id, or "now".`)));
        return comparisonText(await measureCompared(this.engine, this.meta, side(input.a), side(input.b), this.rangeOf(project, input), this.untilStopped));
      },
    );

    // The second half of Arrange: a move at a change of section, which the user keeps or drops afterwards
    const flair = this.options.flair ?? 'none';
    if (stage === 'arrange' && flair !== 'none') {
      // The user's own sounds, where they have a folder with a riser, a downer, an impact or a sweep in it
      const sounds = this.options.samples?.samples.some((sample) => sample.kind !== 'other') ? this.options.samples : null;
      const offered = movesFor(!!sounds);
      if (sounds)
        add('get_samples', "The user's own sounds for a change of section, from their sample folder: risers, downers, impacts and sweeps, each with its length, where its top is, and its key if it has one.", object({}), async () =>
          samplesText(sounds.samples, await this.project()),
        );
      add('get_moments', 'The changes from one section to the next, each with the step in loudness there, the moment that is at it if there is one, and how many more moments the song may have.', object({}), async () => {
        const project = await this.project();
        return momentsText(project, await this.mixOrNone(), this.moments, flair);
      });

      add(
        'add_moment',
        [
          'Makes one move at a change of section, from the song\'s own material. The app works out the clips and puts what it adds on the Flair tracks. It is measured, and stays for the user to keep or drop: it is not taken back by a measurement. One change takes one moment.',
          'The moves, and what each reads:',
          ...offered.map((move) => `- ${moveHelp[move]}`),
        ].join('\n'),
        object(
          {
            section_id: { type: 'string', description: 'The section the move leads into.' },
            move: { enum: [...offered] },
            why: { type: 'string', minLength: 8, maxLength: 160, description: 'One plain line for the person watching: why this move at this change.' },
            length: { enum: ['beat', 'bar'] },
            length_beats: { type: 'number', minimum: 0.5, maximum: 4 },
            track_id: { type: 'string' },
            track_ids: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'string' } },
            keep_track_ids: { type: 'array', maxItems: 8, items: { type: 'string' } },
            effect: { enum: ['echo', 'reverb'] },
            variant_id: { type: 'string' },
            bars: { enum: [1, 2, 4, 8] },
            sound: { enum: [...madeSounds] },
            bright: { enum: [...brightWords] },
            tone: { type: 'boolean' },
            from_seconds: { type: 'number', minimum: 0 },
            slice: { enum: ['1/8', '1/16', '1/32'] },
            glitch: { enum: [...glitchKinds] },
            filter: { enum: ['close', 'open'] },
            gain_db: { type: 'number', minimum: 0.5, maximum: 3 },
            ...(sounds ? { sample_id: { type: 'string' } } : {}),
          },
          ['section_id', 'move', 'why'],
        ),
        async (input: MoveSpec & { why: string }) => {
          const project = await this.project();
          const changes = changesOf(project, await this.mixOrNone());
          const change = changes.find((one) => one.section.id === input.section_id);
          const there = standing(this.moments);
          const taken = there.find((one) => one.sectionId === input.section_id);
          if (taken) refuse(`The change into "${taken.sectionName}" has a moment already (${taken.id}: ${taken.words}). One change takes one moment: take that one out with remove_moment first, or pick another change.`);
          const most = mostMoments(flair, changes.length);
          if (there.length >= most) refuse(`The song has its ${most} moment${most === 1 ? '' : 's'}: with flair at "${flair === 'little' ? 'a little' : 'plenty'}" no more may be added. Take one out with remove_moment if another change needs one more.`);
          let built;
          let now = project;
          const given: Given = {};
          try {
            // A double is made only of two recordings that are played tightly: they are compared first
            if (input.move === 'double') given.tight = await this.tightness(doublePlan(project, input).pairs);
            if (input.move === 'sample') {
              const sample = sounds?.samples.find((one) => one.id === input.sample_id);
              if (sample) {
                // Built once with no asset, so that a sound that can't be used is not copied into the project
                buildMove(project, input, newId, { sample: { sample, assetId: 'ast_000000000000' } });
                given.sample = { sample, assetId: await this.bring(project, sounds!, sample) };
              }
            }
            // A filter is heard only on a sound that has something above where it closes: each track is measured
            if (input.move === 'filter') {
              buildMove(project, input, newId);
              given.filters = await this.filterFits(project, input, change!.section);
            }
            // A sound of the app's own is made by the engine from its recipe: once for the same recipe
            if (input.move === 'made') given.made = { assetId: await this.make(project, madeOf(project, input)) };
            // Comparing recordings and bringing a sound in takes time, and changes the project: the move is built
            // on the project as it is now, and goes in only if that is still so
            now = await this.project();
            built = buildMove(now, input, newId, given);
          } catch (error) {
            if (!(error instanceof MoveError)) throw error;
            return refuse(`${error.message} Nothing was changed.`);
          }
          const section = change!.section;
          // A moment has to be heard (the owner, 2027-01-02: "a general fix so flair actually adds something"). A
          // move that changes what the song's own tracks play is measured in the mix, over the stretch it works
          // in, before it and with it; one that adds a sound of its own is held against the mix by itself
          const stretch = stretchOf(now, input);
          const range = stretch ? { from: { beats: stretch.fromBeat }, to: { beats: stretch.toBeat } } : null;
          const mixThere = async (): Promise<Analysis | null> => {
            try {
              return await measureMix(this.engine, this.meta, range!, null, this.untilStopped);
            } catch (error) {
              if (!(error instanceof MeasureError) || this.stopped) throw error;
              return null;
            }
          };
          const before = range ? await mixThere() : null;
          const done = await this.engine.command('batch.apply', { meta: { ...this.meta, reason: built.words, baseRevision: now.revision }, commands: stepsOf(now, built, 'in') });
          // Its own change: the model has seen the project up to here as far as it had before
          if (this.seen !== null && (this.seen === project.revision || this.seen === now.revision)) this.seen = done.revision;
          // In the list as soon as it is in the song: measuring it can be stopped, and the moment is there all the same
          const moment: Moment = { id: newId('mom'), sectionId: section.id, sectionName: section.name, bar: section.startBar, move: input.move, words: built.words, why: input.why, state: 'proposed', stepBefore: change!.step, stepAfter: null, apply: built.apply, undo: built.undo, ...(built.pan ? { pan: built.pan } : {}), ...(built.copies ? { copies: built.copies } : {}), revision: done.revision, at: new Date().toISOString() };
          this.moments.push(moment);
          this.toldOfMoments();
          // (A filter: where it closes on each track, and what that takes off what is heard of it)
          const fits = Object.entries(given.filters ?? {}).map(([id, fit]) => `at ${fit.closedHz} Hz on "${now.tracks.find((track) => track.id === id)?.name ?? id}", which takes ${fit.takesDb} dB off what is heard of it`);
          let heard = fits.length ? ` The filter closes ${fits.join('; ')}.` : '';
          // What can not be heard is taken out again, and the model is told why: it makes another move there
          const unheard = async (why: string): Promise<never> => {
            const as = await this.project();
            const out = await this.engine.command('batch.apply', { meta: { ...this.meta, reason: `Taken out again, since it would not be heard: ${built.words}`, baseRevision: as.revision }, commands: stepsOf(as, moment, 'out') });
            if (this.seen !== null && this.seen === as.revision) this.seen = out.revision;
            this.moments.splice(this.moments.indexOf(moment), 1);
            this.toldOfMoments();
            return refuse(`${built.words} It was made and taken out again: ${why} A moment has to be heard. Make the move of a track that is in front at this change, or pick another move: a drop_out is always heard, and the move "made" adds a sound of its own, a riser or an impact. The song is as it was.`);
          };
          if (!range) {
            const added = await this.madeHeard(moment);
            if (added.silent) await unheard('what it added makes no sound there.');
            heard += added.words;
          } else if (before) {
            const after = await mixThere();
            if (after) {
              const change = mixChange(before, after);
              if (!change.heard) await unheard(`in the mix it changes next to nothing over its stretch (${changeWords(change)}; under ${changeHeard.levelDb} dB of level and ${changeHeard.bandDb} dB in any part of the spectrum can not be told).`);
              heard += ` In the mix it changes ${changeWords(change)}.`;
            }
          }
          const after = changesOf(await this.project(), await this.mixOrNone()).find((one) => one.section.id === section.id)?.step ?? null;
          moment.stepAfter = after;
          this.toldOfMoments();
          return `${moment.id} is in. ${built.words}${heard} The step into "${section.name}": ${stepWords(moment.stepBefore)} before, ${stepWords(after)} with it. The user will keep it or drop it.`;
        },
      );

      add('remove_moment', 'Takes a moment of yours out of the song again, as if it had not been made. Not one the user has kept.', object({ moment_id: { type: 'string' } }, ['moment_id']), async (input: { moment_id: string }) => {
        const moment = standing(this.moments).find((one) => one.id === input.moment_id) ?? refuse(`There is no moment ${input.moment_id} in the song. get_moments lists them.`);
        if (moment.state === 'kept') refuse(`The user has kept ${moment.id}. It stays.`);
        const later = inTheWay(moment, this.moments, 'out');
        if (later) refuse(`${later.id} (${later.words}) was made after it and works in the same clip. Take that one out first, then this one. Nothing was changed.`);
        const project = await this.project();
        const done = await this.engine.command('batch.apply', { meta: { ...this.meta, reason: `Taken out: ${moment.words}` }, commands: stepsOf(project, moment, 'out') });
        if (this.seen !== null && this.seen === project.revision) this.seen = done.revision;
        this.moments.splice(this.moments.indexOf(moment), 1);
        this.toldOfMoments();
        return `${moment.id} is out of the song.`;
      });
    }

    add('get_actions', 'What has been done in this stage so far: each edit with its reason, its goal and what was measured before and after, kept or taken back.', object({}), async () => {
      if (!this.actions.length) return 'No edit has been made in this stage yet.';
      return this.actions.map((action) => `${action.n}. ${action.outcome === 'kept' ? 'Kept' : 'Taken back'}: ${action.reason} Goal: ${action.goalWords}: ${fixed(action.before)} before, ${fixed(action.after)} after.`).join('\n');
    });

    const goal = object(
      {
        measure: { enum: [...goalMeasures], description: goalMeasures.map((measure) => `${measure}: ${goalWords[measure]}`).join('. ') },
        of: { type: 'string', description: '"mix", or the id of a track that is measured alone. For masking: the track that is covered.' },
        by: { type: 'string', description: 'For masking: the track that covers.' },
        hz: { type: 'number', minimum: 20, maximum: 20000, description: 'For band_db: the frequency whose band is meant.' },
        direction: { enum: ['up', 'down', 'to'], description: 'The way the number should move. "to": nearer to "target".' },
        target: { type: 'number', description: 'With "to": the value to come nearer to.' },
        section_id: { type: 'string', description: 'Measure only this section.' },
        from: position,
        to: position,
      },
      ['measure', 'of', 'direction'],
    );

    for (const tool of editTools) {
      const commands = allowed[stage][tool];
      if (!commands?.length || this.momentsOnly) continue;
      const shapes = shapeLines(shapesOf[tool]);
      add(
        tool,
        [
          `${editToolDoes[tool]} The commands are applied as one step, all or none. The goal is measured before and after; if it got worse, the step is taken back and you are told.`,
          'The commands of this stage, each with its params (a "?" marks what may be left out):',
          ...commands.map((command) => commandLine(command)),
          ...(shapes.length ? ['Shapes:', ...shapes] : []),
        ].join('\n'),
        object(
          {
            reason: { type: 'string', minLength: 8, maxLength: 200, description: 'One plain line of at most about 100 characters for the person watching: what this changes and why.' },
            goal,
            commands: {
              type: 'array',
              minItems: 1,
              maxItems: 40,
              items: object({ command: { enum: commands }, params: { type: 'object' } }, ['command', 'params']),
            },
            why_further: { type: 'string', maxLength: 300, description: `Only when the edit goes beyond a small move (EQ beyond ${smallMoves.eqDb} dB, more than ${smallMoves.compressionDb} dB of compression): why this case needs it.` },
          },
          ['reason', 'goal', 'commands'],
        ),
        (input: { reason: string; goal: Record<string, unknown>; commands: EditCommand[]; why_further?: string }) => this.edit(tool, input),
      );
    }

    if (this.stage === 'prepare')
      add(
        'set_tempo',
        'Puts the project at the tempo its recordings were made at. Only where get_project says, under TEMPO, that the two disagree: a Set saved at one tempo while the music was played at another, so that every recording runs too slowly or too fast. The app reads the tempo from the clips\' warp markers: you give none. Every clip stays on its bar and plays as it was recorded. Do this before anything else, and measure after it: what was measured before was at the wrong speed. Leave it where the brief asks for the song slowed down or sped up.',
        object({ reason: { type: 'string', minLength: 8, maxLength: 200, description: 'One plain line for the person watching.' } }, ['reason']),
        async (input: { reason: string }) => {
          const project = await this.project();
          const found = recordedTempo(project);
          if (!found.tempo) return refuse(`${found.why} Nothing was changed.`);
          const locked = project.tracks.filter((track) => track.locked && track.clips.length);
          if (locked.length) return refuse(`${locked.map((track) => `"${track.name}"`).join(', ')} ${locked.length === 1 ? 'is' : 'are'} left as ${locked.length === 1 ? 'it is' : 'they are'} by the user, and a change of tempo changes how fast ${locked.length === 1 ? 'it plays' : 'they play'}. Nothing was changed: say in finish_stage that the tempo is off, and by how much.`);
          // What a moment put in was made for the tempo there was: a riser of so many seconds, an echo of a beat, a
          // copy cut at a bar. At another tempo it would lie off the bar, and it is not made again.
          const flair = new Set<string>(Object.values(flairTracks));
          const made = new Set(project.assets.filter((asset) => asset.made).map((asset) => asset.id));
          const built = standing(this.moments).length > 0 || project.tracks.some((track) => track.clips.length > 0 && (flair.has(track.name) || track.clips.some((clip) => made.has(clip.assetId))));
          if (built) return refuse('The song has moments in it, and they were built for the tempo it has: at another they would lie off the bar. Nothing was changed: say in finish_stage that the tempo is off and by how much, and that going back to before Arrange and running Prepare again puts it right.');
          const done = await this.engine.command('project.setTempo', { meta: { ...this.meta, reason: input.reason }, bpm: found.tempo.bpm });
          // Its own change: the model has seen the project up to here as far as it had before
          if (this.seen !== null && this.seen === project.revision) this.seen = done.revision;
          return `The project is at ${found.tempo.bpm} bpm now; it was at ${found.tempo.projectBpm}. Every clip is on the bar it was on, and the recordings play as they were made. The song is ${clock(songSeconds(await this.project()))} long now. Say so in your summary: the person did not ask for it.`;
        },
      );

    add(
      'ask_user',
      'Puts a question to the user and ends your turn; their answer starts a new one. For what only they can decide: which track is the lead, a choice of taste, a tempo or key the measurement is unsure of. Not for what you can measure.',
      object({ question: { type: 'string', minLength: 5, maxLength: 500 }, options: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 80 }, description: 'Answers to choose from, if there are a few clear ones.' } }, ['question']),
      async (input: { question: string; options?: string[] }) => {
        this.ended = { how: 'question', question: input.question, options: input.options ?? [] };
        return 'The question has been put to the user. Your turn ends here.';
      },
    );

    if (this.options.stepOnly) {
      add(
        'next_step',
        `Ends this run of the ${stageNames[stage]} stage and hands over to the next, which starts fresh: it sees the project as it stands, every edit so far with its reason, and your hand-over, and nothing else of this run.`,
        object({ handover: { type: 'string', minLength: 20, maxLength: 700, description: 'For the next run, in at most five short lines: what you did and why, what it should leave alone, and what is still open.' } }, ['handover']),
        async (input: { handover: string }) => {
          this.ended = { how: 'step', handover: input.handover.trim() };
          return 'Handed over. This run ends here.';
        },
      );
      return tools;
    }

    add(
      'finish_stage',
      `Ends the ${stageNames[stage]} stage. The app measures what the stage has to have reached; if that is not met, it says what is off and the stage is not finished, unless "unfinished" says what could not be done and why.`,
      object(
        {
          summary: { type: 'string', minLength: 20, maxLength: 700, description: 'For the user: at most five bullets, one to a line, each beginning with "- " and no longer than about 90 characters. What you changed and what the numbers are now. Not how it sounds: you have not heard it.' },
          needs_ear: { type: 'array', minItems: 1, maxItems: 5, items: { type: 'string', maxLength: 160 }, description: 'What a person has to listen to before trusting this: at most four, each one short question with its place.' },
          problems: {
            type: 'array',
            maxItems: 30,
            description: 'Problems found in the recordings or the mix, each in a few words (what and where), with whether it is fixed.',
            items: object({ what: { type: 'string', maxLength: 200 }, fixed: { type: 'boolean' }, todo: { type: 'string', maxLength: 200, description: 'What the user should do about it, if it is not fixed.' } }, ['what', 'fixed']),
          },
          unfinished: { type: 'string', maxLength: 400, description: 'Only if a goal of the stage could not be reached: which, and why.' },
        },
        ['summary', 'needs_ear'],
      ),
      async (input: { summary: string; needs_ear: string[]; problems?: Array<{ what: string; fixed: boolean; todo?: string }>; unfinished?: string }) => {
        const judged = /\bsounds?\s+(?:\w+\s+)?(good|great|better|best|nice|warm|clear|clean|full|rich|punchy|tight|amazing|perfect|professional|polished)\b/i.exec(input.summary);
        if (judged) refuse(`The summary says "${judged[0]}". You have not heard it. Say what was measured and which way it moved, and leave how it sounds to the user.`);
        const needsEar = input.needs_ear.map((one) => one.trim()).filter((one) => one);
        if (!needsEar.length) refuse('"needs_ear" has to name at least one thing a person should listen to before trusting this. Nothing was done.');
        const faded = this.options.routine && (stage === 'prepare' || (stage === 'arrange' && !this.momentsOnly)) ? await this.fadesAtCuts() : 0;
        const checks = await this.checks();
        const off = checks.filter((check) => check.must && !check.ok);
        const unfinished = input.unfinished?.trim() || null;
        if (off.length && !unfinished) {
          refuse(`Not finished: ${off.map((check) => (check.words === NONE_CHOSEN ? 'No variant is chosen in any section: record each choice with section.choose.' : check.words)).join(' ')} Put it right, or call finish_stage again with "unfinished" saying what could not be reached and why.`);
        }
        this.ended = {
          how: 'finished',
          summary: input.summary,
          needsEar,
          problems: (input.problems ?? []).map((problem) => ({ what: problem.what, fixed: problem.fixed, todo: problem.todo ?? null })),
          unfinished,
          checks,
        };
        return `The ${stageNames[stage]} stage is finished. ${faded ? `The app gave ${faded} clip${faded === 1 ? '' : 's'} a short fade where ${faded === 1 ? 'it is' : 'they are'} cut in the middle of a recording. ` : ''}${checks.map((check) => check.words).join(' ')}`;
      },
    );

    return tools;
  }

  /** Runs one tool at a time, in the order the calls came, and writes each down with what it answered. */
  private inLine(tool: string, input: unknown, run: () => Promise<string | Seen>): Promise<{ text: string; isError: boolean; image?: { mediaType: string; data: string } }> {
    const next = this.line.then(async () => {
      const started = Date.now();
      let text: string;
      let isError = false;
      let picture: Seen['picture'] | null = null;
      if (this.stopped) {
        text = 'The run has been stopped. Nothing was done.';
        isError = true;
      } else if (this.ended) {
        // Not every loop stops at the call that ended the run: what comes in the same answer after it is not done
        text = `The run has ended with ${this.ended.how === 'finished' ? 'finish_stage' : this.ended.how === 'step' ? 'next_step' : 'ask_user'}. Nothing was done.`;
        isError = true;
      } else {
        try {
          const answer = await run();
          text = typeof answer === 'string' ? answer : answer.text;
          if (typeof answer !== 'string') picture = answer.picture;
        } catch (error) {
          isError = true;
          if (error instanceof Refusal || error instanceof MeasureError) text = error.message;
          else if (error instanceof EngineError) {
            const more = ['at', 'range', 'options', 'current'].filter((key) => error.data[key] !== undefined).map((key) => `${key}: ${JSON.stringify(error.data[key])}`);
            // The model is shown how the thing stands now, and has then seen the project up to that change of it.
            // Not further: what else was changed later it has still not seen.
            if (error.reason === 'CONFLICT' && error.data.current !== undefined && typeof error.data.changedAt === 'number' && this.seen !== null) this.seen = Math.max(this.seen, error.data.changedAt);
            text = `${error.reason ?? 'ERROR'}: ${error.message}${more.length ? ` (${more.join(', ')})` : ''} Nothing was changed.`;
          } else text = `Something went wrong inside the app, not in what you sent: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      if (text.length > mostCharacters) text = `${text.slice(0, mostCharacters)}\n… cut here. Ask for less at a time: one track, one section, or a narrower detail.`;
      // What the user said meanwhile goes out with whatever comes next. Not with the result that ends the run, which
      // no model reads: those words stay unheard, and the next run is given them.
      if (this.said.length && !this.stopped && !this.ended) {
        text += `\n\nMESSAGE FROM THE USER, sent while you worked. It outranks your own goals; act on it first:\n${this.said.map((words) => JSON.stringify(words)).join('\n')}`;
        this.carried.push(...this.said);
        this.said = [];
      }
      const call: Call = { tool, input, text, isError, ms: Date.now() - started, ...(picture ? { picture: { width: picture.width, height: picture.height } } : {}) };
      this.calls.push(call);
      if (picture && this.options.keepPictures) this.pictures.push({ call: this.calls.length - 1, mediaType: picture.mediaType, data: picture.data });
      try {
        this.options.onCall?.(call);
      } catch {
        // The one who listens failed, not the tool: the model is answered all the same
      }
      return picture ? { text, isError, image: { mediaType: picture.mediaType, data: picture.data } } : { text, isError };
    });
    this.line = next.catch(() => undefined);
    return next;
  }
}
