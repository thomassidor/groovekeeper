// M2's agent probe: one run in which a model measures a track, changes its gain, measures again and finishes.
// It shows that KeeperKit's tool loop can drive the engine, on the Claude Code CLI's own login or, in tests, on
// a scripted model. The tools sit on the engine's probe methods and go when those go: the agent proper is M6.
import { runToolLoop, type FakeScript, type LoopResult, type Tool } from 'keeperkit/llm';
import type { EngineClient } from '../../protocol/src/index.ts';

export interface Levels {
  rmsDb: number;
  peakDb: number;
  seconds: number;
}

export interface Step {
  tool: string;
  input: unknown;
  text: string;
  isError: boolean;
}

export interface LevelRunOptions {
  /** A connected engine with a file loaded. */
  engine: EngineClient;
  /** The level the track should end at, in dBFS RMS, and how far off it may be. */
  targetRmsDb: number;
  toleranceDb?: number;
  /** "claude-code": the user's own Claude Code login. "fake": a scripted model, for tests. */
  backend: 'claude-code' | 'fake';
  script?: FakeScript;
  /** A name the Claude Code CLI takes, such as "sonnet". */
  model?: string;
  timeoutSeconds?: number;
  signal?: AbortSignal;
  onStep?(step: Step): void;
}

export interface LevelRunResult {
  /** How the run ended, as KeeperKit reports it. "finished" is the only good one. */
  outcome: LoopResult['outcome'];
  error: string | null;
  steps: Step[];
  /** What the model said when it finished. */
  summary: string | null;
  /** Measured by this code after the run, not by the model. */
  finalLevels: Levels;
  finalGainDb: number;
  /** The run finished, and the level measured afterwards is within the tolerance. */
  reachedTarget: boolean;
  turns: number;
  costUsd: number;
  usage: LoopResult['usage'];
  rateLimit: Record<string, unknown> | null;
  cliVersion: string | null;
}

export const gainRange = { min: -60, max: 6 } as const;

const system =
  "You set the level of one audio track in a digital audio workstation's engine. " +
  'Use only the tools you are given. Say very little.';

export function levelPrompt(targetRmsDb: number, toleranceDb: number): string {
  return (
    `The track should measure ${targetRmsDb} dBFS RMS, within ${toleranceDb} dB. ` +
    "Measure it, change the track's gain, and measure again to check. " +
    'When the reading is within the tolerance, call finish_task with one line that says what you changed and the final reading.'
  );
}

// A gain read back from the engine can be a hair below zero. Rounded, that is 0.00 and not -0.00.
const db = (value: number): string => `${(Math.abs(value) < 0.005 ? 0 : value).toFixed(2)} dB`;

export async function runLevelTask(options: LevelRunOptions): Promise<LevelRunResult> {
  const { engine } = options;
  const tolerance = options.toleranceDb ?? 0.5;
  const steps: Step[] = [];
  let summary: string | null = null;
  // finish_task is refused until a measurement has been taken after the last change: the model has to have seen
  // the result of what it did.
  let measuredSinceChange = false;

  const tools: Tool[] = [
    {
      name: 'measure_level',
      description: "Measures the track as it would be bounced, with its gain: RMS and peak level in dBFS. Also says the track's gain.",
      input_schema: { type: 'object', additionalProperties: false, properties: {} },
      run: async () => {
        const levels = await engine.call<Levels>('probe.measure');
        const gain = await engine.call<{ db: number }>('probe.gain');
        measuredSinceChange = true;
        return `RMS ${levels.rmsDb.toFixed(2)} dBFS, peak ${levels.peakDb.toFixed(2)} dBFS, over ${levels.seconds.toFixed(1)} s. Track gain ${db(gain.db)}.`;
      },
    },
    {
      name: 'set_track_gain',
      description: `Sets the track's gain to gain_db decibels (${gainRange.min} to ${gainRange.max}). This is the gain itself, not a change to it.`,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['gain_db'],
        properties: { gain_db: { type: 'number', minimum: gainRange.min, maximum: gainRange.max } },
      },
      run: async (input: { gain_db?: unknown }) => {
        const wanted = input.gain_db;
        if (typeof wanted !== 'number' || !Number.isFinite(wanted) || wanted < gainRange.min || wanted > gainRange.max) {
          return { text: `gain_db has to be a number from ${gainRange.min} to ${gainRange.max}. Nothing was changed.`, isError: true };
        }
        const gain = await engine.call<{ db: number }>('probe.gain', { db: wanted });
        measuredSinceChange = false;
        return `Track gain is now ${db(gain.db)}. Measure again to see the result.`;
      },
    },
    {
      name: 'finish_task',
      description: 'Ends the task. Call it once, when the level is within the tolerance.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['summary'],
        properties: { summary: { type: 'string', maxLength: 400 } },
      },
      run: (input: { summary?: unknown }) => {
        if (!measuredSinceChange) {
          return { text: 'Nothing has been measured since the last change. Measure first, then finish.', isError: true };
        }
        summary = typeof input.summary === 'string' ? input.summary : '';
        return 'Finished.';
      },
    },
  ];

  // Every call is written down, with what it returned or how it failed
  const recorded: Tool[] = tools.map((tool) => ({
    ...tool,
    run: async (input, context) => {
      let text: string;
      let isError = false;
      try {
        const result = await tool.run(input, context);
        text = typeof result === 'string' ? result : result.text;
        isError = typeof result !== 'string' && !!result.isError;
      } catch (error) {
        text = `The engine could not do that: ${error instanceof Error ? error.message : String(error)}`;
        isError = true;
      }
      const step: Step = { tool: tool.name, input, text, isError };
      steps.push(step);
      options.onStep?.(step);
      return { text, isError };
    },
  }));

  const run = await runToolLoop({
    backend: options.backend,
    ...(options.backend === 'fake'
      ? { script: options.script }
      : { model: options.model ?? 'sonnet', effort: 'low', name: 'groovekeeper', ignoreApiKeys: true, timeoutSeconds: options.timeoutSeconds ?? 300 }),
    system,
    prompt: levelPrompt(options.targetRmsDb, tolerance),
    tools: recorded,
    isFinished: (call: { name: string }, result) => call.name === 'finish_task' && !result.isError,
    // A model that goes round in circles is stopped
    shouldStop: () => (steps.length >= 20 ? 'More than 20 tool calls for one gain change.' : null),
    signal: options.signal,
  });

  // The model's word is not the result: measure once more here
  const finalLevels = await engine.call<Levels>('probe.measure');
  const finalGain = await engine.call<{ db: number }>('probe.gain');

  return {
    outcome: run.outcome,
    error: run.error,
    steps,
    summary,
    finalLevels,
    finalGainDb: finalGain.db,
    reachedTarget: run.outcome === 'finished' && Math.abs(finalLevels.rmsDb - options.targetRmsDb) <= tolerance,
    turns: run.turns,
    costUsd: run.costUsd,
    usage: run.usage,
    rateLimit: run.rateLimit ?? null,
    cliVersion: run.cliVersion ?? null,
  };
}

/**
 * A scripted model that does the task by the book: measure, set the gain that closes the gap, measure, finish.
 * For tests and for trying the run without a model.
 */
export function byTheBook(targetRmsDb: number, toleranceDb = 0.5): FakeScript {
  return ({ results }) => {
    const last = results.at(-1);
    if (!last || last.name === 'set_track_gain') return { text: 'Measuring.', calls: [{ name: 'measure_level', input: {} }] };
    if (last.name !== 'measure_level' || last.isError) return null;

    const reading = /RMS (-?[\d.]+) dBFS.*Track gain (-?[\d.]+) dB/.exec(last.text);
    if (!reading) return null;
    const rms = Number(reading[1]);
    const gain = Number(reading[2]);
    if (Math.abs(rms - targetRmsDb) <= toleranceDb) {
      return { calls: [{ name: 'finish_task', input: { summary: `Track gain set to ${gain.toFixed(2)} dB. It now measures ${rms.toFixed(2)} dBFS RMS.` } }] };
    }
    return { calls: [{ name: 'set_track_gain', input: { gain_db: Math.round((gain + targetRmsDb - rms) * 100) / 100 } }] };
  };
}
