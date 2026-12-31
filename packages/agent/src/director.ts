// The stages of a project, one after another: which is done, which is running, which waits for the user. It starts
// the runs, takes what the user says and presses (approve, stop, resume, go back), leaves a checkpoint after every
// stage, and keeps where things stand in the project's runs folder, so that a project opened again goes on from
// there. The project itself is the memory of what was done; this is only the memory of where the work stands.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FakeScript } from 'keeperkit/llm';
import type { AgentEngine } from './measure.ts';
import { runStage, type Backend, type RunOutcome } from './run.ts';
import type { Action, Check, EditCommand, ReportedProblem, Session } from './session.ts';
import { presets, stageNames, stages, usualLimits, type Arrangement, type EditTool, type Limits, type MasterTarget, type Stage } from './stages.ts';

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

export interface DirectorOptions {
  engine: AgentEngine;
  /** What the model runs on. A function is asked when a run begins: the user may have changed it in Settings. */
  backend: Backend | (() => Backend);
  /** api: makes the client for a run, with the user's key. Asked when a run begins, and the client is not kept. */
  client?(): unknown | Promise<unknown>;
  model?: string;
  /** claude-code: where the `claude` command is. */
  command?: string;
  /** fake: the model's answers for a run of a stage. `run` counts that stage's runs from 1. */
  script?(stage: Stage, run: number): FakeScript;
  /** The project's runs folder. Without it nothing is written down. */
  runsFolder?: string;
  /** Which stages there are to do. Arrange is left out when the user keeps the arrangement. */
  skip?: Stage[];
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
  paused: null,
  turns: 0,
  tokens: 0,
  costUsd: null,
  runs: 0,
  checkpointId: null,
});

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

  constructor(options: DirectorOptions) {
    this.options = options;
    const skip = options.skip ?? ['arrange'];
    this.state = {
      mode: 'staged',
      arrangement: skip.includes('arrange') ? 'keep' : 'new',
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
      try {
        const kept = JSON.parse(readFileSync(file, 'utf8')) as Progress;
        this.state = { ...this.state, ...kept, running: null, working: null, since: null, turn: 0 };
        // The app was closed, or fell, while a stage ran: what it did is in the project, and it can be taken up again
        for (const one of this.state.stages) {
          if (one.status === 'running') {
            one.status = 'paused';
            one.paused = { why: 'stopped', message: `${stageNames[one.stage]} was under way when the app was closed. Resume to go on from where it was.` };
          }
        }
      } catch {
        // A file that can't be read is as good as none: the project itself is whole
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
      mkdirSync(this.options.runsFolder!, { recursive: true });
      writeFileSync(file, `${JSON.stringify(this.state, null, 2)}\n`);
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
  configure(set: { mode?: Mode; target?: MasterTarget; limits?: Partial<Limits>; arrangement?: Arrangement }): void {
    if (this.busy) return;
    if (set.mode) this.state.mode = set.mode;
    // The arrangement can be decided until the Arrange stage or a later one has begun
    const arrange = this.state.stages.find((one) => one.stage === 'arrange')!;
    const later = this.state.stages.slice(this.state.stages.indexOf(arrange) + 1).some((one) => one.status !== 'todo' && one.status !== 'skipped');
    if (set.arrangement && !later && (arrange.status === 'todo' || arrange.status === 'skipped')) {
      this.state.arrangement = set.arrangement;
      arrange.status = set.arrangement === 'keep' ? 'skipped' : 'todo';
    }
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

  /** Stops the run under way. The edit that is being made is seen through first. */
  stop(): void {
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
    if (this.session && this.busy) {
      this.session.say(said);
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
    this.toSay = [];
    this.chat({ from: 'app', kind: 'note', words: `Back to before ${stageNames[to]}. The project is as it was then.`, stage: to });
    this.changed();
  }

  private go(): void {
    this.loop = this.runOn()
      .catch((error: unknown) => {
        const stage = this.state.running ? this.stage(this.state.running) : this.current;
        const message = `Something went wrong inside the app: ${error instanceof Error ? error.message : String(error)}. Nothing is lost. Resume to go on.`;
        if (stage) {
          stage.status = 'paused';
          stage.paused = { why: 'failed', message };
        }
        this.chat({ from: 'app', kind: 'paused', words: message, stage: stage?.stage ?? null });
      })
      .finally(() => {
        this.loop = null;
        this.session = null;
        this.stopper = null;
        this.state.running = null;
        this.state.working = null;
        this.state.since = null;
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
      const asked = stage.status === 'question' ? stage.question : null;
      const fromUser = this.toSay;
      this.toSay = [];
      stage.status = 'running';
      stage.paused = null;
      stage.question = null;
      stage.options = [];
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
        model: this.options.model,
        command: this.options.command,
        script: this.options.script?.(stage.stage, stage.runs),
        limits: this.state.limits,
        target: this.state.target,
        arrangement: this.state.arrangement === 'keep' ? 'new' : this.state.arrangement,
        earlier: stage.actions,
        fromUser,
        ...(asked ? { asked } : {}),
        signal: this.stopper.signal,
        runsFolder: this.options.runsFolder,
        onSession: (session) => (this.session = session),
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
        this.chat({ from: 'agent', kind: 'question', words: run.ended.question, stage: stage.stage, options: run.ended.options });
        return;
      }
      stage.status = 'paused';
      stage.paused = { why: run.outcome, message: run.message };
      this.chat({ from: 'app', kind: 'paused', words: run.message, stage: stage.stage });
      return;
    }
  }
}
