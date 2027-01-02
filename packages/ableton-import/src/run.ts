// Runs the import of a Live Set against the engine: the project is made, the files are brought in, and then the
// commands of the plan are sent. A thing the engine does not take is left out and listed; the rest goes through.
import { resolve } from 'node:path';
import { AUDIO_ENDINGS, listFiles } from '../../file-import/src/index.ts';
import { EngineError, fitReport } from '../../protocol/src/index.ts';
import type { Commands, EngineClient, ImportReport, Meta } from '../../protocol/src/index.ts';
import { importReport, planLiveSetImport } from './plan.ts';
import type { ImportedFile, LiveSetPlan, LiveSetPlanOptions, Step } from './plan.ts';
import type { LiveSetSummary } from './summary.ts';

type BatchItem = Commands['batch.apply']['params']['commands'][number];

/** The engine takes 500 commands in one batch. The size is kept well below what one message may hold. */
const MOST_COMMANDS = 500;
const MOST_CHARACTERS = 1_000_000;

/** The audio files in a folder of tracks exported from Live, for "Set plus stems". Folders inside it are not looked into. */
export function listStems(folder: string): string[] {
  return listFiles(folder, 0).filter((name) => AUDIO_ENDINGS.includes(name.slice(name.lastIndexOf('.') + 1).toLowerCase())).map((name) => resolve(folder, name));
}

interface Refused {
  step: Step;
  why: string;
}

/**
 * Sends the steps in batches. A batch goes through whole or not at all, so when one is refused its steps are sent
 * again one by one: the step that is at fault is left out, the others go through.
 * Calls `done` for each step that went through, with what its commands answered.
 */
async function send(
  client: Pick<EngineClient, 'command'>, meta: Meta, steps: { commands: BatchItem[] }[], done: (step: number, results: object[]) => void, signal?: AbortSignal,
): Promise<{ step: number; why: string }[]> {
  const refused: { step: number; why: string }[] = [];
  const batch = async (from: number, to: number): Promise<void> => {
    const commands = steps.slice(from, to).flatMap((step) => step.commands);
    if (!commands.length) return;
    // Asked to stop: nothing more is sent. (What it throws is no refusal, so it ends the import.)
    signal?.throwIfAborted();
    const answer = await client.command('batch.apply', { meta, commands });
    let at = 0;
    for (let i = from; i < to; i++) {
      done(i, answer.results.slice(at, at + steps[i]!.commands.length));
      at += steps[i]!.commands.length;
    }
  };
  /** Refusals are answers. Anything else, such as a lost connection, ends the import. */
  const why = (error: unknown): string => {
    // The engine says which command of the batch it was. The report names the thing, so only the reason is kept.
    if (error instanceof EngineError && error.reason) return error.message.replace(/^Command \d+ of the batch \([\w.]+\): /, '').replace(/ None of the batch was applied\.$/, '');
    throw error;
  };

  let from = 0;
  while (from < steps.length) {
    let to = from;
    let commands = 0;
    let characters = 0;
    while (to < steps.length) {
      const size = JSON.stringify(steps[to]!.commands).length;
      if (to > from && (commands + steps[to]!.commands.length > MOST_COMMANDS || characters + size > MOST_CHARACTERS)) break;
      commands += steps[to]!.commands.length;
      characters += size;
      to++;
    }
    try {
      await batch(from, to);
    } catch (error) {
      const reason = why(error);
      if (to - from === 1) refused.push({ step: from, why: reason });
      else {
        for (let i = from; i < to; i++) {
          try {
            await batch(i, i + 1);
          } catch (one) {
            refused.push({ step: i, why: why(one) });
          }
        }
      }
    }
    from = to;
  }
  return refused;
}

export interface LiveSetImportResult {
  revision: number;
  plan: LiveSetPlan;
  report: ImportReport;
  /** The steps the engine did not take. They are in the report as left out. */
  refused: Refused[];
}

/**
 * Makes a project from a Live Set that was read. The Set and its samples stay as they are: the engine copies the
 * files it is given into the new project.
 *
 * `signal` stops it on the way: once it is aborted no further command is sent, and the import ends by throwing the
 * signal's reason. What the engine was doing at that moment it finishes, and what was made up to then stays: the
 * project is there, half made, and open in the engine.
 */
export async function runLiveSetImport(
  client: Pick<EngineClient, 'command'>, summary: LiveSetSummary, options: LiveSetPlanOptions, meta: Meta = { source: 'import', reason: 'Live Set imported' }, signal?: AbortSignal,
): Promise<LiveSetImportResult> {
  // 1. The project and its files. Only then is it known how long each file is, and which the engine can't read.
  const first = planLiveSetImport(summary, options);
  signal?.throwIfAborted();
  await client.command('project.create', { meta, ...first.create });
  const files = new Map<string, ImportedFile>();
  const imports = first.files.map((file) => ({ commands: [{ command: 'asset.import', params: { path: file.path, id: file.id } }] }));
  const unread = await send(client, meta, imports, (step, results) => {
    const made = (results[0] as Commands['asset.import']['result']).asset;
    files.set(first.files[step]!.path, { id: made.id, lengthSeconds: made.lengthSeconds });
  }, signal);
  for (const entry of unread) files.set(first.files[entry.step]!.path, { refused: entry.why });

  // 2. Everything else, planned again with what the engine made of the files
  signal?.throwIfAborted();
  const state = await client.command('project.getState', { meta, detail: 'full' });
  const master = state.project?.tracks.find((track) => track.kind === 'master')?.id;
  const plan = planLiveSetImport(summary, { ...options, files, ...(master ? { masterTrackId: master } : {}) });
  const refused = (await send(client, meta, plan.steps, () => {}, signal)).map((entry) => ({ step: plan.steps[entry.step]!, why: entry.why }));

  // 3. The report, kept with the project
  signal?.throwIfAborted();
  const report = fitReport(importReport(plan, refused));
  const { revision } = await client.command('project.setImportReport', { meta, report });
  return { revision, plan, report, refused };
}
