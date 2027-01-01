// The stages of a project, one after another: which is done, which is running, which waits for the user. It starts
// the runs, takes what the user says and presses (approve, stop, resume, go back), leaves a checkpoint after every
// stage, and keeps where things stand in the project's runs folder, so that a project opened again goes on from
// there. The project itself is the memory of what was done; this is only the memory of where the work stands.
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { FakeScript } from 'keeperkit/llm';
import { goalMeasures, type AgentEngine } from './measure.ts';
import { runStage, writeWhole, type Backend, type RunOutcome } from './run.ts';
import type { Action, Check, EditCommand, ReportedProblem, Session } from './session.ts';
import { EngineError } from '../../protocol/src/client.ts';
import { moveNames, moves, standing, stepsOf, type Moment } from './moments.ts';
import type { SampleSource } from './samples.ts';
import { editTools, flairFor, flairs, presets, stageNames, stages, usualLimits, type Arrangement, type EditTool, type Flair, type Limits, type MasterTarget, type Stage } from './stages.ts';

/**
 * todo: not begun. running: the model is at work. waiting: finished, and the user has to approve it.
 * question: the model asked the user something. paused: stopped part-way, by the user, a limit or a failure.
 * done: finished and approved. skipped: left out.
 */
export type StageStatus = 'todo' | 'running' | 'waiting' | 'question' | 'paused' | 'done' | 'skipped';

export interface StageProgress {
  stage: Stage;
  status: StageStatus;
  /** Every edit of the stage that reached the project. */
  actions: Action[];
  summary: string | null;
  needsEar: string[];
  problems: ReportedProblem[];
  unfinished: string | null;
  checks: Check[];
  question: string | null;
  options: string[];
  /**
   * What the user said to a run of the stage that is not over yet, or that did not end by itself: their answer to
   * its question, their words before and while it worked. The run that takes the stage up again is told them too.
   * Emptied when a run finishes the stage or asks something new.
   */
  told: string[];
  /** Why it is paused, and what to do. */
  paused: { why: RunOutcome; message: string } | null;
  /** Answers of the model and tokens over every run of the stage. */
  turns: number;
  tokens: number;
  /** What its runs on an API key cost, in dollars at list prices. null when none ran on a key: on a plan there is no bill. */
  costUsd: number | null;
  runs: number;
  /** The checkpoint left when the stage finished. */
  checkpointId: string | null;
}

export interface ChatLine {
  from: 'user' | 'agent' | 'app';
  /** summary: what a stage did. question: what the model asks. paused: why the work stopped. */
  kind: 'words' | 'summary' | 'question' | 'paused' | 'note';
  words: string;
  stage: Stage | null;
  at: string;
  /** With a summary: what needs a person's ear, and the problems that were found. */
  needsEar?: string[];
  problems?: ReportedProblem[];
  options?: string[];
}

export type Mode = 'staged' | 'finish';

export interface Progress {
  mode: Mode;
  /** What is done about the arrangement that is there. keep: there is no Arrange stage. */
  arrangement: Arrangement;
  /** Arrange: how much may be added beyond putting the song in order. */
  flair: Flair;
  /** Arrange: the moves at the changes of section, each proposed, kept or dropped. */
  moments: Moment[];
  /** The section at whose change another move is being tried, while Arrange runs for it. */
  tryingAt: string | null;
  target: MasterTarget;
  limits: Limits;
  /** false until the user has started the work once. */
  started: boolean;
  stages: StageProgress[];
  chat: ChatLine[];
  /** The stage whose run is under way. */
  running: Stage | null;
  /** The edit that is changing the project this moment. */
  working: { tool: EditTool; reason: string; goal: string; commands: EditCommand[] } | null;
  /** Since when the model has been thinking, or a tool working. */
  since: string | null;
  /** The answers of the model in the run under way. */
  turn: number;
  /** The checkpoint from before the first stage ran. */
  startCheckpointId: string | null;
}

/** How hard the model thinks about each step: more is slower and uses more of a plan, or costs more on a key. */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface DirectorOptions {
  engine: AgentEngine;
  /** What the model runs on. A function is asked when a run begins: the user may have changed it in Settings. */
  backend: Backend | (() => Backend);
  /** api: makes the client for a run, with the user's key. Asked when a run begins, and the client is not kept. */
  client?(): unknown | Promise<unknown>;
  /** Which model a run is given. A function is asked when a run begins, as for what it runs on. */
  model?: string | (() => string);
  /** How hard the model thinks. A function is asked when a run begins. Without it: high. */
  effort?: Effort | (() => Effort);
  /** claude-code: where the `claude` command is. */
  command?: string;
  /** fake: the model's answers for a run of a stage. `run` counts that stage's runs from 1. */
  script?(stage: Stage, run: number): FakeScript;
  /** The project's runs folder. Without it nothing is written down. */
  runsFolder?: string;
  /** Which stages there are to do. Arrange is left out when the user keeps the arrangement. */
  skip?: Stage[];
  /** The user's sample folder with what was found in it, asked when a run begins. null: they have none. */
  samples?(): SampleSource | null;
  onChange?(progress: Progress): void;
}

const freshStage = (stage: Stage, status: StageStatus = 'todo'): StageProgress => ({
  stage,
  status,
  actions: [],
  summary: null,
  needsEar: [],
  problems: [],
  unfinished: null,
  checks: [],
  question: null,
  options: [],
  told: [],
  paused: null,
  turns: 0,
  tokens: 0,
  costUsd: null,
  runs: 0,
  checkpointId: null,
});

//======================================================================================================================
// What was kept is read with care: the file may come from another build, from someone else, or from a disk that
// lost part of it. Each thing is taken only if it has the shape this build writes; what does not fit is left as a
// fresh start has it. The window reads the result without looking again.
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string';
const textOrNull = (value: unknown): string | null => (isText(value) ? value : null);
const numberOr = (value: unknown, otherwise: number): number => (typeof value === 'number' && Number.isFinite(value) ? value : otherwise);
const listOf = <T>(value: unknown, fits: (one: unknown) => one is T): T[] => (Array.isArray(value) ? value.filter(fits) : []);
const statuses: StageStatus[] = ['todo', 'running', 'waiting', 'question', 'paused', 'done', 'skipped'];
const outcomes: RunOutcome[] = ['finished', 'question', 'stopped', 'limit', 'usage_limit', 'not_ready', 'failed'];

// An edit as the tools wrote it down: the limits are counted by its goal, and the window shows the rest
const isAction = (one: unknown): one is Action =>
  isObject(one) &&
  typeof one.n === 'number' &&
  isText(one.runId) &&
  (editTools as string[]).includes(one.tool as string) &&
  isText(one.reason) &&
  isObject(one.goal) &&
  (goalMeasures as readonly string[]).includes(one.goal.measure as string) &&
  isText(one.goal.of) &&
  ['up', 'down', 'to'].includes(one.goal.direction as string) &&
  isText(one.goalWords) &&
  Array.isArray(one.commands) &&
  one.commands.every((command) => isObject(command) && isText(command.command) && isObject(command.params)) &&
  (one.before === null || typeof one.before === 'number') &&
  (one.after === null || typeof one.after === 'number') &&
  (one.outcome === 'kept' || one.outcome === 'reverted') &&
  typeof one.step === 'number' &&
  typeof one.revision === 'number' &&
  isText(one.at);
const isCheck = (one: unknown): one is Check => isObject(one) && isText(one.what) && typeof one.ok === 'boolean' && typeof one.must === 'boolean' && isText(one.words);
const isProblem = (one: unknown): one is ReportedProblem => isObject(one) && isText(one.what) && typeof one.fixed === 'boolean' && (one.todo === null || isText(one.todo));
// A moment as the Arrange stage wrote it down, with the commands that put it in and take it out
const isStep = (one: unknown): one is Moment['apply'][number] => isObject(one) && isText(one.command) && isObject(one.params);
const isStepOrNone = (one: unknown): boolean => one === null || typeof one === 'number';
const isMoment = (one: unknown): one is Moment =>
  isObject(one) &&
  isText(one.id) &&
  isText(one.sectionId) &&
  isText(one.sectionName) &&
  typeof one.bar === 'number' &&
  (moves as string[]).includes(one.move as string) &&
  isText(one.words) &&
  isText(one.why) &&
  ['proposed', 'kept', 'dropped'].includes(one.state as string) &&
  isStepOrNone(one.stepBefore) &&
  isStepOrNone(one.stepAfter) &&
  Array.isArray(one.apply) &&
  one.apply.every(isStep) &&
  Array.isArray(one.undo) &&
  one.undo.every(isStep) &&
  (one.pan === undefined || (isObject(one.pan) && isText(one.pan.trackId) && [one.pan.fromBeat, one.pan.toBeat, one.pan.value].every((value) => typeof value === 'number' && Number.isFinite(value)))) &&
  typeof one.revision === 'number' &&
  isText(one.at);

const isChatLine = (one: unknown): one is ChatLine =>
  isObject(one) &&
  ['user', 'agent', 'app'].includes(one.from as string) &&
  ['words', 'summary', 'question', 'paused', 'note'].includes(one.kind as string) &&
  isText(one.words) &&
  (one.stage === null || stages.includes(one.stage as Stage)) &&
  isText(one.at) &&
  (one.needsEar === undefined || (Array.isArray(one.needsEar) && one.needsEar.every(isText))) &&
  (one.problems === undefined || (Array.isArray(one.problems) && one.problems.every(isProblem))) &&
  (one.options === undefined || (Array.isArray(one.options) && one.options.every(isText)));

/** One stage as it was kept, laid over a fresh one. */
function stageFrom(kept: unknown, fresh: StageProgress): StageProgress {
  if (!isObject(kept)) return fresh;
  const paused = isObject(kept.paused) && outcomes.includes(kept.paused.why as RunOutcome) && isText(kept.paused.message) ? { why: kept.paused.why as RunOutcome, message: kept.paused.message } : null;
  return {
    stage: fresh.stage,
    status: statuses.includes(kept.status as StageStatus) ? (kept.status as StageStatus) : fresh.status,
    actions: listOf(kept.actions, isAction),
    summary: textOrNull(kept.summary),
    needsEar: listOf(kept.needsEar, isText),
    problems: listOf(kept.problems, isProblem),
    unfinished: textOrNull(kept.unfinished),
    checks: listOf(kept.checks, isCheck),
    question: textOrNull(kept.question),
    options: listOf(kept.options, isText),
    told: listOf(kept.told, isText),
    paused,
    turns: numberOr(kept.turns, 0),
    tokens: numberOr(kept.tokens, 0),
    costUsd: typeof kept.costUsd === 'number' && Number.isFinite(kept.costUsd) ? kept.costUsd : null,
    runs: numberOr(kept.runs, 0),
    checkpointId: textOrNull(kept.checkpointId),
  };
}

/**
 * Where the work stood, from the text of the file, laid over a fresh start. null: the text is not what this app
 * writes at all (not JSON, or without its list of stages), and nothing can be taken from it.
 */
function progressFrom(text: string, fresh: Progress): Progress | null {
  let kept: unknown;
  try {
    kept = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(kept) || !Array.isArray(kept.stages)) return null;
  const list = kept.stages;
  const target = isObject(kept.target) && isText(kept.target.name) && typeof kept.target.lufs === 'number' && typeof kept.target.ceilingDb === 'number' ? { name: kept.target.name, lufs: kept.target.lufs, ceilingDb: kept.target.ceilingDb } : fresh.target;
  const limits = isObject(kept.limits) ? kept.limits : {};
  const atLeastOne = (value: unknown, otherwise: number): number => (typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : otherwise);
  const arrangement = kept.arrangement === 'keep' || kept.arrangement === 'improve' || kept.arrangement === 'new' ? kept.arrangement : fresh.arrangement;
  return {
    mode: kept.mode === 'finish' || kept.mode === 'staged' ? kept.mode : fresh.mode,
    arrangement,
    // What was kept before there was such a pick: as the pick starts out
    flair: (flairs as unknown[]).includes(kept.flair) ? (kept.flair as Flair) : flairFor(arrangement),
    moments: listOf(kept.moments, isMoment),
    // No run outlives the app: nothing is being tried when it opens
    tryingAt: null,
    target,
    limits: { edits: atLeastOne(limits.edits, fresh.limits.edits), turns: atLeastOne(limits.turns, fresh.limits.turns), roundsPerGoal: atLeastOne(limits.roundsPerGoal, fresh.limits.roundsPerGoal) },
    started: kept.started === true,
    stages: fresh.stages.map((one) => stageFrom(list.find((other) => isObject(other) && other.stage === one.stage), one)),
    chat: listOf(kept.chat, isChatLine),
    running: null,
    working: null,
    since: null,
    turn: 0,
    startCheckpointId: textOrNull(kept.startCheckpointId),
  };
}

const tokensOf = (usage: Record<string, unknown>): number =>
  ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'].reduce((sum, key) => sum + (typeof usage[key] === 'number' ? (usage[key] as number) : 0), 0);

export class Director {
  private state: Progress;
  private readonly options: DirectorOptions;
  private session: Session | null = null;
  private stopper: AbortController | null = null;
  private loop: Promise<void> | null = null;
  /** What the user said that the next run has to take in. */
  private toSay: string[] = [];
  /** Stop was pressed while the work was under way: no further run begins, also where none is there to abort. */
  private stopAsked = false;

  constructor(options: DirectorOptions) {
    this.options = options;
    const skip = options.skip ?? ['arrange'];
    this.state = {
      mode: 'staged',
      arrangement: skip.includes('arrange') ? 'keep' : 'new',
      flair: flairFor(skip.includes('arrange') ? 'keep' : 'new'),
      moments: [],
      tryingAt: null,
      target: presets.streaming,
      limits: usualLimits,
      started: false,
      stages: stages.map((stage) => freshStage(stage, skip.includes(stage) ? 'skipped' : 'todo')),
      chat: [],
      running: null,
      working: null,
      since: null,
      turn: 0,
      startCheckpointId: null,
    };
    const file = this.file();
    if (file && existsSync(file)) {
      let kept: Progress | null = null;
      try {
        kept = progressFrom(readFileSync(file, 'utf8'), this.state);
      } catch {
        // It is there and can't be opened: as below
      }
      if (kept) {
        this.state = kept;
        // The app was closed, or fell, while a stage ran: what it did is in the project, and it can be taken up again
        for (const one of this.state.stages) {
          if (one.status === 'running') {
            one.status = 'paused';
            one.paused = { why: 'stopped', message: `${stageNames[one.stage]} was running when the app closed. Resume to continue.` };
          }
        }
      } else {
        // The project itself is whole, and the work can only start again from the first stage. The file is not
        // written over: it is set aside, in case it can still be read by hand, and the user is told.
        const aside = `progress unreadable ${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
        let moved = false;
        try {
          renameSync(file, join(this.options.runsFolder!, aside));
          moved = true;
        } catch {
          // It stays where it is until the next change is written over it
        }
        this.chat({
          from: 'app',
          kind: 'note',
          words: `Could not read where the AI's work stood (runs/progress.json).${moved ? ` The file was set aside as "${aside}".` : ''} The stages start again from the first. The project itself is not changed.`,
          stage: null,
        });
      }
    }
  }

  private file(): string | null {
    return this.options.runsFolder ? join(this.options.runsFolder, 'progress.json') : null;
  }

  get progress(): Progress {
    return structuredClone(this.state);
  }

  private changed(): void {
    const file = this.file();
    if (file) {
      // Whole or not at all, so that a crash in the middle leaves the file as it was. A folder that can't be written
      // to at this moment does not fail the tool call or the run that led here: where the work stands is in memory,
      // and the next change writes it again.
      try {
        mkdirSync(this.options.runsFolder!, { recursive: true });
        writeWhole(file, `${JSON.stringify(this.state, null, 2)}\n`);
      } catch {
        // Said above
      }
    }
    this.options.onChange?.(this.progress);
  }

  private stage(stage: Stage): StageProgress {
    return this.state.stages.find((one) => one.stage === stage)!;
  }

  private chat(line: Omit<ChatLine, 'at'>): void {
    this.state.chat.push({ ...line, at: new Date().toISOString() });
    // The oldest go: the project's log has what was done, this is the talk about it
    if (this.state.chat.length > 200) this.state.chat.splice(0, this.state.chat.length - 200);
  }

  /** The stage that is next to run or to be answered: the first that is not done. */
  get current(): StageProgress | null {
    return this.state.stages.find((one) => one.status !== 'done' && one.status !== 'skipped') ?? null;
  }

  get busy(): boolean {
    return this.loop !== null;
  }

  /** Resolves when no run is under way. */
  async settled(): Promise<void> {
    while (this.loop) await this.loop;
  }

  /** How the work is to go. Not while a stage runs. */
  configure(set: { mode?: Mode; target?: MasterTarget; limits?: Partial<Limits>; arrangement?: Arrangement; flair?: Flair }): void {
    if (this.busy) return;
    if (set.mode) this.state.mode = set.mode;
    // The arrangement can be decided until the Arrange stage or a later one has begun
    const arrange = this.state.stages.find((one) => one.stage === 'arrange')!;
    const later = this.state.stages.slice(this.state.stages.indexOf(arrange) + 1).some((one) => one.status !== 'todo' && one.status !== 'skipped');
    const open = !later && (arrange.status === 'todo' || arrange.status === 'skipped');
    if (set.arrangement && open) {
      // The flair pick starts anew with the arrangement's: a little, and none where the arrangement is kept
      if (set.arrangement !== this.state.arrangement) this.state.flair = flairFor(set.arrangement);
      this.state.arrangement = set.arrangement;
    }
    if (set.flair && open) this.state.flair = set.flair;
    // With the arrangement kept, Arrange has the moments to add where there is flair, and nothing at all where there is none
    if (open) arrange.status = this.state.arrangement === 'keep' && this.state.flair === 'none' ? 'skipped' : 'todo';
    if (set.target) this.state.target = set.target;
    if (set.limits) this.state.limits = { ...this.state.limits, ...set.limits };
    this.changed();
  }

  /** Begins the work, or goes on with the stage that is next. */
  start(): void {
    const next = this.current;
    if (this.busy || !next || next.status === 'waiting' || next.status === 'question') return;
    this.go();
  }

  /** Takes up a paused stage again. */
  resume(): void {
    if (!this.busy && this.current?.status === 'paused') this.go();
  }

  /** The user is content with a finished stage: the next one begins. */
  approve(): void {
    const stage = this.current;
    if (this.busy || stage?.status !== 'waiting') return;
    stage.status = 'done';
    this.chat({ from: 'app', kind: 'note', words: `${stageNames[stage.stage]} is approved.`, stage: stage.stage });
    if (this.current) this.go();
    else this.changed();
  }

  /** Stops the run under way. The edit that is being made is seen through first. Between two runs: the next does not begin. */
  stop(): void {
    if (this.busy) this.stopAsked = true;
    this.stopper?.abort();
  }

  /**
   * Words of the user. While a stage runs they reach the model with its next tool result. Otherwise they start a
   * run: of the stage that waits, asked or is paused, or, when all is done, of the last stage again.
   */
  say(words: string): void {
    const said = words.trim();
    if (!said) return;
    this.chat({ from: 'user', kind: 'words', words: said, stage: this.state.running ?? this.current?.stage ?? null });
    // While the work is under way nothing new is started. Between two runs, or before a run has its session, the
    // words wait for the next chance: the session as soon as there is one, or the run after this.
    if (this.busy) {
      if (this.session) this.session.say(said);
      else this.toSay.push(said);
      this.changed();
      return;
    }
    this.toSay.push(said);
    const stage = this.current ?? this.state.stages.findLast((one) => one.status === 'done') ?? null;
    if (!stage || !this.state.started) {
      this.changed();
      return;
    }
    // A stage that was done is opened again by what the user says of it
    if (stage.status === 'done') stage.status = 'waiting';
    this.go();
  }

  /** What an outside client's Arrange stage added or took out: kept as the app's own AI's are. */
  momentsAre(moments: Moment[]): void {
    this.state.moments = moments;
    this.changed();
  }

  /** true: "try another" can be asked for. Arrange waits for the user's word, and nothing runs. */
  get momentsOpen(): boolean {
    return !this.busy && this.stage('arrange').status === 'waiting' && this.current?.stage === 'arrange';
  }

  /**
   * The user's word on a moment. keep: it stays. drop: it is taken out of the song. back: a dropped one is put in
   * again. another: it is taken out, and Arrange is asked for another move at that change, with a word of the
   * user's if they gave one. Nothing is done while a run is under way, but to keep one.
   */
  async moment(id: string, what: 'keep' | 'drop' | 'back' | 'another', word = ''): Promise<void> {
    const moment = this.state.moments.find((one) => one.id === id);
    if (!moment) return;
    const engine = this.options.engine;
    const say = (words: string): void => this.chat({ from: 'app', kind: 'note', words, stage: 'arrange' });
    const send = async (way: 'in' | 'out', reason: string): Promise<boolean> => {
      try {
        // A double's pan is worked out against the track's pan line as it is now
        const project = moment.pan ? (await engine.command('project.getState', { meta: { source: 'user' }, detail: 'full' })).project : null;
        const commands = project ? stepsOf(project, moment, way) : way === 'in' ? moment.apply : moment.undo;
        await engine.command('batch.apply', { meta: { source: 'user', reason }, commands });
        return true;
      } catch (error) {
        if (!(error instanceof EngineError)) throw error;
        // What it was made of is no longer as it was: the song was changed since, by a later stage or by an undo
        say(`${what === 'back' ? 'It could not be put in again' : 'It could not be taken out'}: ${error.message} The song is as it was a moment ago.`);
        return false;
      }
    };
    if (what === 'keep') {
      if (moment.state !== 'proposed') return;
      moment.state = 'kept';
      this.changed();
      return;
    }
    if (this.busy) return;
    if (what === 'back') {
      if (moment.state !== 'dropped') return;
      const there = standing(this.state.moments).find((one) => one.sectionId === moment.sectionId);
      if (there) {
        say(`The change into "${moment.sectionName}" has another moment now. Drop that one first.`);
        this.changed();
        return;
      }
      if (await send('in', `Put in again: ${moment.words}`)) moment.state = 'kept';
      this.changed();
      return;
    }
    if (what === 'another' && !this.momentsOpen) return;
    if (moment.state === 'dropped') return;
    if (!(await send('out', `Dropped: ${moment.words}`))) {
      this.changed();
      return;
    }
    moment.state = 'dropped';
    if (what === 'drop') {
      this.changed();
      return;
    }
    const wish = word.trim().slice(0, 200);
    this.state.tryingAt = moment.sectionId;
    this.say(`At the change into "${moment.sectionName}" (bar ${moment.bar}) I dropped your ${(moment.words.split(':')[0] ?? moveNames[moment.move]).toLowerCase()}. Try another move there, and change nothing else.${wish ? ` My word for it: ${wish}` : ''}`);
  }

  /** Back to before a stage: the project as it was then, and that stage and the ones after it to do again. */
  async back(to: Stage): Promise<void> {
    if (this.busy) return;
    const at = stages.indexOf(to);
    const before = this.state.stages.slice(0, at).findLast((one) => one.checkpointId !== null);
    const checkpointId = before?.checkpointId ?? this.state.startCheckpointId;
    if (!checkpointId) return;
    await this.options.engine.command('history.restore', { meta: { source: 'user', reason: `Back to before ${stageNames[to]}.` }, checkpointId });
    for (const one of this.state.stages.slice(at)) {
      if (one.status !== 'skipped') Object.assign(one, freshStage(one.stage));
    }
    // The project is as it was before Arrange: what that stage added is gone with it
    if (at <= stages.indexOf('arrange')) this.state.moments = [];
    this.toSay = [];
    this.chat({ from: 'app', kind: 'note', words: `Back to before ${stageNames[to]}. The project is as it was then.`, stage: to });
    this.changed();
  }

  private go(): void {
    this.stopAsked = false;
    this.loop = this.runOn()
      .catch((error: unknown) => {
        const stage = this.state.running ? this.stage(this.state.running) : this.current;
        const message = `Something went wrong inside the app: ${error instanceof Error ? error.message : String(error)}. Nothing is lost. Resume to continue.`;
        if (stage) {
          stage.status = 'paused';
          stage.paused = { why: 'failed', message };
          // What the user said to the run that fell is in `told` since it began; what they said while it worked is
          // taken from its session
          if (this.session) stage.told.push(...this.session.heard, ...this.session.unheard);
        }
        this.chat({ from: 'app', kind: 'paused', words: message, stage: stage?.stage ?? null });
      })
      .finally(() => {
        this.loop = null;
        this.session = null;
        this.stopper = null;
        this.stopAsked = false;
        this.state.running = null;
        this.state.working = null;
        this.state.since = null;
        this.state.tryingAt = null;
        this.changed();
      });
  }

  /** Runs stages until one has to wait for the user. */
  private async runOn(): Promise<void> {
    const { engine } = this.options;
    if (!this.state.started) {
      this.state.started = true;
      this.state.startCheckpointId = (await engine.command('history.checkpoint', { meta: { source: 'agent' }, name: 'Before the AI' })).checkpoint.id;
    }
    for (;;) {
      const stage = this.current;
      if (!stage) return;
      const name = stageNames[stage.stage];
      // Stop, pressed while no run was there to abort (a checkpoint was being taken, or one stage had just ended):
      // the stage that would be next does not begin
      if (this.stopAsked) {
        this.chat({ from: 'app', kind: 'note', words: `Stopped before ${name} began.`, stage: stage.stage });
        return;
      }
      // The question stays with the stage, and what the user said with it, until a run has ended by itself: a run
      // that dies on the way (a limit, a failure, the app closed) has not carried them through, and the next one
      // is given them again.
      const asked = stage.question;
      const toldBefore = stage.told;
      const fromUser = this.toSay;
      this.toSay = [];
      stage.told = [...toldBefore, ...fromUser];
      stage.status = 'running';
      stage.paused = null;
      stage.runs += 1;
      this.state.running = stage.stage;
      this.state.turn = 0;
      this.state.since = new Date().toISOString();
      this.stopper = new AbortController();
      const turnsBefore = stage.turns;
      const tokensBefore = stage.tokens;
      const costBefore = stage.costUsd;
      this.changed();

      const backend = typeof this.options.backend === 'function' ? this.options.backend() : this.options.backend;
      const run = await runStage({
        engine,
        stage: stage.stage,
        backend,
        ...(backend === 'api' ? { client: await this.options.client?.() } : {}),
        model: typeof this.options.model === 'function' ? this.options.model() : this.options.model,
        effort: typeof this.options.effort === 'function' ? this.options.effort() : this.options.effort,
        command: this.options.command,
        script: this.options.script?.(stage.stage, stage.runs),
        limits: this.state.limits,
        target: this.state.target,
        arrangement: this.state.arrangement === 'keep' ? 'new' : this.state.arrangement,
        flair: this.state.flair,
        ...(this.options.samples?.() ? { samples: this.options.samples()! } : {}),
        momentsOnly: this.state.arrangement === 'keep',
        moments: this.state.moments,
        onMoments: (moments) => {
          this.state.moments = moments;
          this.changed();
        },
        earlier: stage.actions,
        fromUser,
        toldBefore,
        ...(asked ? { asked } : {}),
        signal: this.stopper.signal,
        runsFolder: this.options.runsFolder,
        onSession: (session) => {
          this.session = session;
          // Said after this run had taken its words and before it had a session: it hears them with its first tool result
          for (const words of this.toSay.splice(0)) session.say(words);
        },
        onAction: (action) => {
          stage.actions.push(action);
          this.changed();
        },
        onCall: () => {
          this.state.since = new Date().toISOString();
          this.changed();
        },
        onWorking: (working) => {
          this.state.working = working;
          this.changed();
        },
        onTurn: ({ turns, usage, costUsd }) => {
          this.state.turn = turns;
          stage.turns = turnsBefore + turns;
          stage.tokens = tokensBefore + tokensOf(usage);
          if (backend === 'api') stage.costUsd = (costBefore ?? 0) + costUsd;
          this.changed();
        },
      });
      this.session = null;
      stage.actions = run.actions;
      stage.turns = turnsBefore + run.turns;
      stage.tokens = tokensBefore + tokensOf(run.usage);
      if (backend === 'api') stage.costUsd = (costBefore ?? 0) + run.costUsd;
      this.state.working = null;
      // What the user said too late for the model to see goes into the next run
      this.toSay.push(...run.unheard);

      if (run.outcome === 'finished' && run.ended?.how === 'finished') {
        const { ended } = run;
        stage.question = null;
        stage.options = [];
        stage.told = [];
        stage.summary = ended.summary;
        stage.needsEar = ended.needsEar;
        stage.problems = ended.problems;
        stage.unfinished = ended.unfinished;
        stage.checks = ended.checks;
        stage.checkpointId = (await engine.command('history.checkpoint', { meta: { source: 'agent', runId: run.runId }, name: `After ${name}` })).checkpoint.id;
        this.chat({ from: 'agent', kind: 'summary', words: ended.unfinished ? `${ended.summary}\n\nNot reached: ${ended.unfinished}` : ended.summary, stage: stage.stage, needsEar: ended.needsEar, problems: ended.problems });
        // Words that came too late are feedback on the finished stage: it runs once more with them
        if (this.toSay.length) {
          stage.status = 'waiting';
          continue;
        }
        if (this.state.mode === 'staged') {
          stage.status = 'waiting';
          return;
        }
        stage.status = 'done';
        continue;
      }
      if (run.outcome === 'question' && run.ended?.how === 'question') {
        stage.status = 'question';
        stage.question = run.ended.question;
        stage.options = run.ended.options;
        stage.told = [];
        this.chat({ from: 'agent', kind: 'question', words: run.ended.question, stage: stage.stage, options: run.ended.options });
        return;
      }
      // Not ended by itself: what the user said while it worked is kept with the rest, for the run that goes on
      stage.told.push(...run.heard);
      stage.status = 'paused';
      stage.paused = { why: run.outcome, message: run.message };
      this.chat({ from: 'app', kind: 'paused', words: run.message, stage: stage.stage });
      return;
    }
  }
}
