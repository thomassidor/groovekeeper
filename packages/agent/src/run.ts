// One run of one stage: the model is given the stage's instructions, the project and what it measures now, and works
// with the session's tools until it finishes the stage, asks the user, is stopped, or runs out. The loop itself is
// KeeperKit's: on the user's own Claude Code login, on the Claude API, or on a scripted model in tests.
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { runToolLoop, type FakeScript, type LoopResult } from 'keeperkit/llm';
import { measureMix, MeasureError, type AgentEngine } from './measure.ts';
import { analysisText, partsText, projectText } from './say.ts';
import { Session, type Action, type Call, type Ended, type SessionOptions } from './session.ts';
import { presets, promptVersion, stageInstructions, stageNames, systemPrompt, usualLimits, type Arrangement, type Limits, type MasterTarget, type Stage } from './stages.ts';

export type Backend = 'claude-code' | 'api' | 'fake';

/**
 * How a run ended.
 * finished: the stage is done. question: the model asked the user. stopped: the user stopped it.
 * limit: the turns ran out. usage_limit: the plan's limit was reached. not_ready: Claude Code is not installed or not
 * signed in. failed: anything else. Every one but "finished" can be taken up again with a new run.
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
  effort?: 'low' | 'medium' | 'high';
  limits?: Partial<Limits>;
  target?: MasterTarget;
  /** Arrange: whether the arrangement that is there is improved or a new one is built. */
  arrangement?: Arrangement;
  /** What earlier runs of this stage did, for a run that takes the stage up again. */
  earlier?: Action[];
  /** What the user has said that the stage has to take in: feedback, or the answer to a question. */
  fromUser?: string[];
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

/** What the model is given at the start of a run. */
export async function runPrompt(options: Pick<RunOptions, 'engine' | 'stage' | 'earlier' | 'fromUser' | 'asked' | 'arrangement'>, session: Session): Promise<string> {
  const project = (await options.engine.command('project.getState', { meta: session.meta, detail: 'full' })).project!;
  const parts = [stageInstructions(options.stage, session.limits, session.target, options.arrangement ?? 'new'), `The project as it stands:\n${projectText(project)}`];
  if (options.stage === 'arrange') parts.push(`The parts and their variants:\n${partsText(project)}`);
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
  if (options.asked && options.fromUser?.length) {
    parts.push(`You asked the user: ${JSON.stringify(options.asked)}\nThey answered: ${options.fromUser.map((words) => JSON.stringify(words)).join(' ')}`);
  } else if (options.fromUser?.length) {
    parts.push(`The user says, and this outranks your own goals:\n${options.fromUser.map((words) => JSON.stringify(words)).join('\n')}`);
  }
  return parts.join('\n\n');
}

function ending(loop: LoopResult, session: Session, stage: Stage, limits: Limits, stopped: boolean): { outcome: RunOutcome; message: string } {
  const name = stageNames[stage];
  const done = `${session.actions.length} edit${session.actions.length === 1 ? '' : 's'} so far`;
  if (session.ended?.how === 'finished') return { outcome: 'finished', message: session.ended.summary };
  if (session.ended?.how === 'question') return { outcome: 'question', message: session.ended.question };
  if (stopped || loop.outcome === 'stopped') return { outcome: 'stopped', message: `Stopped. ${name} is not finished: ${done}. Everything that was changed is in the activity list and can be undone. Resume to go on from here.` };
  if (loop.outcome === 'max_turns') return { outcome: 'limit', message: `${name} used all of its ${limits.turns} turns without finishing: ${done}. Resume to give it more, or go on to the next stage as it is.` };
  if (loop.outcome === 'error' && loop.errorCode === 'usage_limit') {
    return { outcome: 'usage_limit', message: `Your Claude plan's limit was reached. ${name} is paused: ${done}, and nothing is lost. Resume when the limit has reset.` };
  }
  if (loop.outcome === 'error' && loop.errorCode === 'not_installed') return { outcome: 'not_ready', message: 'Claude Code was not found on this computer. Install it, or say in Settings where it is, then start again.' };
  if (loop.outcome === 'error' && loop.errorCode === 'not_signed_in') return { outcome: 'not_ready', message: 'Claude Code is not signed in. Run "claude" in a terminal and sign in there, then start again.' };
  if (loop.outcome === 'error' && loop.errorCode === 'timeout') return { outcome: 'failed', message: `${name} took too long and was ended: ${done}. Resume to go on from here.` };
  if (loop.outcome === 'refused') return { outcome: 'failed', message: `The model declined to go on. ${name} is paused: ${done}. Resume, or say in other words what you want.` };
  if (loop.outcome === 'cut_off') return { outcome: 'failed', message: `The model's answer was cut off. ${name} is paused: ${done}. Resume to go on from here.` };
  if (loop.outcome === 'done') return { outcome: 'failed', message: `The model stopped without finishing ${name}: ${done}. Resume to go on from here.` };
  return { outcome: 'failed', message: `${name} could not go on: ${loop.error ?? 'the run failed'}. ${done}; nothing is lost. Resume to go on from here.` };
}

/** Runs one stage until it ends, one way or another. Never throws for what a run can end on. */
export async function runStage(options: RunOptions): Promise<RunResult> {
  const runId = newRunId();
  const started = new Date();
  const limits = { ...usualLimits, ...options.limits };
  const session = new Session({
    keepPictures: !!options.runsFolder,
    engine: options.engine,
    stage: options.stage,
    runId,
    source: options.source,
    limits,
    target: options.target ?? presets.streaming,
    earlier: options.earlier,
    onAction: options.onAction,
    onCall: options.onCall,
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

  let loop: LoopResult;
  try {
    loop = await runToolLoop({
      backend: options.backend,
      ...(options.backend === 'fake' ? { script: options.script } : { model: options.model ?? 'opus', effort: options.effort ?? 'high' }),
      // The user's own login, never an API key that happens to be in the environment
      ...(options.backend === 'claude-code' ? { name: 'groovekeeper', ignoreApiKeys: true, timeoutSeconds: 3600, toolTimeoutSeconds: 600, ...(options.command ? { command: options.command } : {}) } : {}),
      ...(options.backend === 'api' && options.client ? { client: options.client } : {}),
      system,
      prompt,
      tools: session.tools(),
      maxTurns: limits.turns,
      isFinished: (call: { name: string }, result) => (call.name === 'finish_stage' || call.name === 'ask_user') && !result.isError,
      onTurn: ({ turn, usage, costUsd }: { turn: number; usage: LoopResult['usage']; costUsd?: number }) => options.onTurn?.({ turns: turn, usage, costUsd: costUsd ?? 0 }),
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

  const { outcome, message } = ending(loop, session, options.stage, limits, stopped);
  let file: string | null = null;
  if (options.runsFolder) {
    mkdirSync(options.runsFolder, { recursive: true });
    file = join(options.runsFolder, `${started.toISOString().replace(/[:.]/g, '-')} ${options.stage} ${runId}.json`);
    // A picture of a plugin's window that went to the model is kept beside the run's file, and the call names it:
    // the folder shows all that was sent
    for (const [index, picture] of session.pictures.entries()) {
      const name = `${basename(file, '.json')} picture ${index + 1}.png`;
      writeFileSync(join(options.runsFolder, name), Buffer.from(picture.data, 'base64'));
      const call = session.calls[picture.call];
      if (call?.picture) call.picture.file = name;
    }
    // Everything that went to the model, and everything that came back. No sound: words and numbers, and of
    // pictures the files above.
    const record = {
      runId,
      stage: options.stage,
      started: started.toISOString(),
      ended: new Date().toISOString(),
      backend: options.backend,
      model: options.backend === 'fake' ? null : (options.model ?? 'opus'),
      prompts: promptVersion,
      cliVersion: loop.cliVersion ?? null,
      outcome,
      message,
      error: loop.error,
      turns: loop.turns,
      costUsd: loop.costUsd ?? 0,
      usage: loop.usage,
      sent: { system, prompt, tools: session.tools().map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.input_schema })) },
      calls: session.calls,
      actions: session.actions.filter((action) => action.runId === runId),
      ended_with: session.ended,
    };
    writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  }

  return {
    runId,
    stage: options.stage,
    outcome,
    message,
    ended: session.ended,
    actions: session.actions,
    unheard: session.unheard,
    turns: loop.turns,
    costUsd: loop.costUsd ?? 0,
    usage: loop.usage,
    rateLimit: loop.rateLimit ?? null,
    cliVersion: loop.cliVersion ?? null,
    file,
  };
}
