// One run of one stage: the model is given the stage's instructions, the project and what it measures now, and works
// with the session's tools until it finishes the stage, asks the user, is stopped, or runs out. The loop itself is
// KeeperKit's: on the user's own Claude Code login, on the Claude API, or on a scripted model in tests.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { runToolLoop, type FakeScript, type LoopResult } from 'keeperkit/llm';
import { measureMix, MeasureError, type AgentEngine } from './measure.ts';
import { analysisText, partsText, projectText } from './say.ts';
import type { Moment } from './moments.ts';
import { Session, type Action, type Call, type Ended, type SessionOptions } from './session.ts';
import type { SampleSource } from './samples.ts';
import { presets, promptVersion, stageInstructions, stageNames, systemPrompt, usualLimits, type Arrangement, type Flair, type Limits, type MasterTarget, type Stage } from './stages.ts';

export type Backend = 'claude-code' | 'api' | 'fake';

/**
 * How a run ended.
 * finished: the stage is done. question: the model asked the user. stopped: the user stopped it.
 * limit: the turns ran out. usage_limit: the plan's limit was reached. not_ready: Claude Code is not installed or not
 * signed in, or the API did not take the key. failed: anything else. Every one but "finished" can be taken up again
 * with a new run.
 */
export type RunOutcome = 'finished' | 'question' | 'stopped' | 'limit' | 'usage_limit' | 'not_ready' | 'failed';

export interface RunOptions {
  engine: AgentEngine;
  stage: Stage;
  backend: Backend;
  /** fake: what the model answers. */
  script?: FakeScript;
  /** api: the Anthropic client the calls go through. It carries the user's key; nothing here reads or keeps it. */
  client?: unknown;
  /** A name the backend takes. claude-code: "opus". */
  model?: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  limits?: Partial<Limits>;
  target?: MasterTarget;
  /** Arrange: whether the arrangement that is there is improved or a new one is built. */
  arrangement?: Arrangement;
  /** Arrange: how much may be added beyond putting the song in order. none if left out. */
  flair?: Flair;
  /** Arrange, with flair: the user's sample folder and what was found in it. */
  samples?: SampleSource;
  /** Arrange: true where the arrangement is kept and only the moments are the stage's work. */
  momentsOnly?: boolean;
  /** Arrange: the moments there are, and who is told when one is added or taken out. */
  moments?: Moment[];
  onMoments?: SessionOptions['onMoments'];
  /** What earlier runs of this stage did, for a run that takes the stage up again. */
  earlier?: Action[];
  /** What the user has said that the stage has to take in: feedback, or the answer to a question. */
  fromUser?: string[];
  /**
   * What the user said to an earlier run of the stage that did not end by itself (stopped, out of turns, failed).
   * That run may have acted on some of it, or on none: this one is told it again, as said before.
   */
  toldBefore?: string[];
  /** The question an earlier run ended on, which `fromUser` answers. */
  asked?: string;
  signal?: AbortSignal;
  /** claude-code: where the `claude` command is, if it is not on the path. */
  command?: string;
  /** The project's runs folder. Each run leaves one file there that shows what was sent and what came back. */
  runsFolder?: string;
  source?: SessionOptions['source'];
  /** Given the session as soon as there is one: to pass on what the user says, and to stop. */
  onSession?(session: Session): void;
  onAction?(action: Action): void;
  onCall?(call: Call): void;
  onWorking?: SessionOptions['onWorking'];
  onTurn?(turn: { turns: number; usage: LoopResult['usage']; costUsd: number }): void;
}

export interface RunResult {
  runId: string;
  stage: Stage;
  outcome: RunOutcome;
  /** What to tell the user, and what they can do next. */
  message: string;
  ended: Ended | null;
  /** Every edit of the stage so far, this run's and the earlier ones'. */
  actions: Action[];
  /** What the user said that the model never got to see: it goes into the next run. */
  unheard: string[];
  /** What the user said during the run that went out with a tool result. */
  heard: string[];
  turns: number;
  /** What the run cost by Anthropic's list prices, as KeeperKit works it out. Only a bill on the API. */
  costUsd: number;
  usage: LoopResult['usage'];
  /** What Claude Code said of the plan's limits, if it did. */
  rateLimit: Record<string, unknown> | null;
  cliVersion: string | null;
  /** The file this run left, if a runs folder was given. */
  file: string | null;
}

const letters = '0123456789abcdefghijklmnopqrstuvwxyz';
export function newRunId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return `run_${Array.from(bytes, (byte) => letters[byte % 36]).join('')}`;
}

/**
 * Writes a file whole or not at all: beside it first, then moved into its place. A crash or a power cut in the
 * middle leaves the file as it was before, never half written.
 */
export function writeWhole(file: string, text: string): void {
  const beside = `${file}.part`;
  writeFileSync(beside, text);
  renameSync(beside, file);
}

/** What the model is given at the start of a run. */
export async function runPrompt(options: Pick<RunOptions, 'engine' | 'stage' | 'earlier' | 'fromUser' | 'toldBefore' | 'asked' | 'arrangement' | 'flair' | 'momentsOnly' | 'samples'>, session: Session): Promise<string> {
  const project = (await options.engine.command('project.getState', { meta: session.meta, detail: 'full' })).project!;
  // The prompt shows the project whole: a change by someone else after this is one the model has not seen
  session.saw(project.revision);
  const parts = [stageInstructions(options.stage, session.limits, session.target, options.arrangement ?? 'new', options.flair ?? 'none', options.momentsOnly === true), `The project as it stands:\n${projectText(project)}`];
  if (options.stage === 'arrange') parts.push(`The parts and their variants:\n${partsText(project)}`);
  // The user's own risers and impacts: said to be there, and listed when the model asks
  const sounds = options.stage === 'arrange' && (options.flair ?? 'none') !== 'none' ? (options.samples?.samples ?? []).filter((sample) => sample.kind !== 'other') : [];
  if (sounds.length) {
    const count = (kind: string): number => sounds.filter((sample) => sample.kind === kind).length;
    const kinds = (['riser', 'downer', 'impact', 'sweep'] as const).filter((kind) => count(kind)).map((kind) => `${count(kind)} ${kind}${count(kind) === 1 ? '' : 's'}`);
    parts.push(`The user has a folder of their own sounds for changes of section: ${kinds.join(', ')}. get_samples lists them, and add_moment with the move "sample" puts one in. One of theirs where it fits is worth more than a move they have heard before; none where none fits.`);
  }
  try {
    parts.push(`The mix, measured now:\n${analysisText(await measureMix(options.engine, session.meta), 'The whole mix')}`);
  } catch (error) {
    if (!(error instanceof MeasureError)) throw error;
    parts.push(`The mix can't be measured yet: ${error.message}`);
  }
  if (options.earlier?.length) {
    const lines = options.earlier.map((action) => `${action.n}. ${action.outcome === 'kept' ? 'Kept' : 'Taken back'}: ${action.reason} (${action.goalWords}: ${action.before ?? 'nothing'} before, ${action.after ?? 'nothing'} after)`);
    parts.push(`This stage was begun earlier and is taken up again here. Done so far, and still in the project unless taken back:\n${lines.join('\n')}\nGo on from there. Do not do the same again.`);
  }
  const before = options.toldBefore ?? [];
  const now = options.fromUser ?? [];
  if (options.asked && (before.length || now.length)) {
    parts.push(`You asked the user: ${JSON.stringify(options.asked)}\nThey answered: ${[...before, ...now].map((words) => JSON.stringify(words)).join(' ')}`);
  } else {
    if (before.length) {
      parts.push(`The user said this to the run before this one, which did not finish. It outranks your own goals. Hold what was done so far against it, and do what is still missing:\n${before.map((words) => JSON.stringify(words)).join('\n')}`);
    }
    if (now.length) parts.push(`The user says, and this outranks your own goals:\n${now.map((words) => JSON.stringify(words)).join('\n')}`);
  }
  return parts.join('\n\n');
}

function ending(loop: LoopResult, session: Session, stage: Stage, limits: Limits, stopped: boolean, backend: Backend): { outcome: RunOutcome; message: string } {
  const name = stageNames[stage];
  const done = `${session.actions.length} edit${session.actions.length === 1 ? '' : 's'} so far`;
  if (session.ended?.how === 'finished') return { outcome: 'finished', message: session.ended.summary };
  if (session.ended?.how === 'question') return { outcome: 'question', message: session.ended.question };
  if (stopped || loop.outcome === 'stopped') return { outcome: 'stopped', message: `Stopped. ${name} is not finished: ${done}. Every change is in the activity list and can be undone. Resume to continue.` };
  if (loop.outcome === 'max_turns') return { outcome: 'limit', message: `${name} used all ${limits.turns} turns without finishing: ${done}. Resume to give it more.` };
  if (loop.outcome === 'error' && loop.errorCode === 'usage_limit') {
    return { outcome: 'usage_limit', message: `Your Claude plan's limit was reached. ${name} is paused: ${done}, and nothing is lost. Resume when the limit has reset.` };
  }
  // On an API key the same two codes mean other things: the key was not taken, or the part of the app that speaks
  // to the API is not there. Claude Code has nothing to do with either.
  if (loop.outcome === 'error' && loop.errorCode === 'not_installed' && backend === 'api') {
    return { outcome: 'not_ready', message: 'Could not reach the Claude API: the part of the app that does it is missing. Choose Claude Code in Settings, or install Groovekeeper again.' };
  }
  if (loop.outcome === 'error' && loop.errorCode === 'not_signed_in' && backend === 'api') {
    return { outcome: 'not_ready', message: 'Anthropic did not accept the API key. Enter a working key in Settings, then start again.' };
  }
  if (loop.outcome === 'error' && loop.errorCode === 'not_installed') return { outcome: 'not_ready', message: 'Claude Code was not found on this computer. Install it, then start again.' };
  if (loop.outcome === 'error' && loop.errorCode === 'not_signed_in') return { outcome: 'not_ready', message: 'Claude Code is not signed in. Run "claude" in a terminal and sign in there, then start again.' };
  if (loop.outcome === 'error' && loop.errorCode === 'timeout') return { outcome: 'failed', message: `${name} took too long and was stopped: ${done}. Resume to continue.` };
  if (loop.outcome === 'refused') return { outcome: 'failed', message: `The AI declined to go on. ${name} is paused: ${done}. Resume, or say in other words what you want.` };
  if (loop.outcome === 'cut_off') return { outcome: 'failed', message: `The AI's answer was cut off. ${name} is paused: ${done}. Resume to continue.` };
  if (loop.outcome === 'done') return { outcome: 'failed', message: `The AI stopped without finishing ${name}: ${done}. Resume to continue.` };
  return { outcome: 'failed', message: `${name} could not go on: ${loop.error ?? 'the reason is not known'}. ${done}; nothing is lost. Resume to continue.` };
}

/** Runs one stage until it ends, one way or another. Never throws for what a run can end on. */
export async function runStage(options: RunOptions): Promise<RunResult> {
  const runId = newRunId();
  const started = new Date();
  const limits = { ...usualLimits, ...options.limits };
  // The run's file is written when the run begins and again after every call of a tool, so that a run that is cut
  // short (the app closed, the power gone) still shows what was sent up to then. `keep` is set once there is
  // something to write.
  let keep: () => void = () => undefined;
  const session = new Session({
    keepPictures: !!options.runsFolder,
    engine: options.engine,
    stage: options.stage,
    runId,
    source: options.source,
    limits,
    target: options.target ?? presets.streaming,
    flair: options.flair,
    ...(options.samples ? { samples: options.samples } : {}),
    momentsOnly: options.momentsOnly,
    moments: options.moments,
    onMoments: options.onMoments,
    earlier: options.earlier,
    onAction: options.onAction,
    onCall: (call) => {
      keep();
      options.onCall?.(call);
    },
    onWorking: options.onWorking,
  });
  options.onSession?.(session);

  const system = systemPrompt();
  const prompt = await runPrompt(options, session);
  let stopped = false;
  const onAbort = (): void => {
    stopped = true;
    session.stop();
  };
  if (options.signal?.aborted) onAbort();
  options.signal?.addEventListener('abort', onAbort, { once: true });

  // Everything that went to the model, and everything that came back. No sound: words and numbers, and of pictures
  // the files beside it. While the run is under way `ended`, `outcome` and `message` are null.
  const sent = { system, prompt, tools: session.tools().map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.input_schema })) };
  const sofar: { turns: number; usage: LoopResult['usage']; costUsd: number } = { turns: 0, usage: {}, costUsd: 0 };
  let over: { loop: LoopResult; outcome: RunOutcome; message: string } | null = null;
  let file: string | null = null;
  let pictures = 0;
  if (options.runsFolder) {
    const folder = options.runsFolder;
    const path = join(folder, `${started.toISOString().replace(/[:.]/g, '-')} ${options.stage} ${runId}.json`);
    keep = (): void => {
      // The file is for reading afterwards. A folder that can't be written to at this moment (another program
      // holds it, the disk is full) does not end the run or fail the call that was just made: the next one tries again.
      try {
        mkdirSync(folder, { recursive: true });
        // A picture of a plugin's window that went to the model is kept beside the run's file, and the call names
        // it: the folder shows all that was sent
        for (; pictures < session.pictures.length; pictures += 1) {
          const picture = session.pictures[pictures]!;
          const name = `${basename(path, '.json')} picture ${pictures + 1}.png`;
          writeFileSync(join(folder, name), Buffer.from(picture.data, 'base64'));
          const call = session.calls[picture.call];
          if (call?.picture) call.picture.file = name;
        }
        const record = {
          runId,
          stage: options.stage,
          started: started.toISOString(),
          ended: over ? new Date().toISOString() : null,
          backend: options.backend,
          model: options.backend === 'fake' ? null : (options.model ?? 'fable'),
          prompts: promptVersion,
          cliVersion: over?.loop.cliVersion ?? null,
          outcome: over?.outcome ?? null,
          message: over?.message ?? null,
          error: over?.loop.error ?? null,
          turns: over?.loop.turns ?? sofar.turns,
          costUsd: over ? (over.loop.costUsd ?? 0) : sofar.costUsd,
          usage: over?.loop.usage ?? sofar.usage,
          sent,
          calls: session.calls,
          actions: session.actions.filter((action) => action.runId === runId),
          ended_with: session.ended,
        };
        writeWhole(path, `${JSON.stringify(record, null, 2)}\n`);
        file = path;
      } catch {
        // Said above: the run goes on
      }
    };
    keep();
  }

  let loop: LoopResult;
  try {
    loop = await runToolLoop({
      backend: options.backend,
      ...(options.backend === 'fake' ? { script: options.script } : { model: options.model ?? 'fable', effort: options.effort ?? 'high' }),
      // The user's own login, never an API key that happens to be in the environment
      ...(options.backend === 'claude-code' ? { name: 'groovekeeper', ignoreApiKeys: true, timeoutSeconds: 3600, toolTimeoutSeconds: 600, ...(options.command ? { command: options.command } : {}) } : {}),
      ...(options.backend === 'api' && options.client ? { client: options.client } : {}),
      system,
      prompt,
      tools: session.tools(),
      maxTurns: limits.turns,
      isFinished: (call: { name: string }, result) => (call.name === 'finish_stage' || call.name === 'ask_user') && !result.isError,
      // KeeperKit counts the answers from 0: the first answer is turn 0, and one answer has been given
      onTurn: ({ turn, usage, costUsd }: { turn: number; usage: LoopResult['usage']; costUsd?: number }) => {
        sofar.turns = turn + 1;
        sofar.usage = usage;
        sofar.costUsd = costUsd ?? 0;
        options.onTurn?.({ turns: turn + 1, usage, costUsd: costUsd ?? 0 });
      },
      signal: options.signal,
    });
  } catch (error) {
    // What KeeperKit throws before a run begins: the command is not there, or an option is wrong
    const code = (error as { code?: string }).code ?? null;
    loop = { outcome: 'error', error: error instanceof Error ? error.message : String(error), errorCode: code as LoopResult['errorCode'], messages: [], usage: {}, byModel: {}, costUsd: 0, lastText: '', turns: 0 };
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }
  // An edit that was under way is seen through, kept or taken back, before the run counts as over
  await session.idle();
  session.stop();

  const { outcome, message } = ending(loop, session, options.stage, limits, stopped, options.backend);
  over = { loop, outcome, message };
  keep();

  return {
    runId,
    stage: options.stage,
    outcome,
    message,
    ended: session.ended,
    actions: session.actions,
    unheard: session.unheard,
    heard: session.heard,
    turns: loop.turns,
    costUsd: loop.costUsd ?? 0,
    usage: loop.usage,
    rateLimit: loop.rateLimit ?? null,
    cliVersion: loop.cliVersion ?? null,
    file,
  };
}
