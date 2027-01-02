// From a proposal to the commands that make the project. The import is ordinary commands with the source "import":
// it goes through the same log, undo and checks as everything else.
import { randomInt } from 'node:crypto';
import { resolve } from 'node:path';
import { EngineError, fitReport, sendable } from '../../protocol/src/index.ts';
import type { Commands, EngineClient, ImportReport, Meta, ReportItem } from '../../protocol/src/index.ts';
import type { Proposal } from './propose.ts';

type BatchItem = Commands['batch.apply']['params']['commands'][number];

export interface PlanOptions {
  /** The folder the proposal's paths are relative to. Paths that are already full are taken as they are. */
  root: string;
  /** Where the project is made: a folder that is not there yet, or is empty. */
  projectFolder: string;
  name: string;
  sampleRate?: Commands['project.create']['params']['sampleRate'];
  bpm?: number;
  /** Files that are in the project already, each with the id of what it became. They are not brought in again. */
  imported?: ReadonlyMap<string, string>;
  /** For tests: the ids to hand out instead of random ones. */
  newId?: (kind: 'ast' | 'prt' | 'var' | 'trk' | 'clp' | 'set') => string;
}

export interface ImportPlan {
  create: Omit<Commands['project.create']['params'], 'meta'>;
  /** In order. Each batch goes through whole or not at all; the engine takes 500 commands in one. */
  batches: BatchItem[][];
}

const LETTERS = '0123456789abcdefghijklmnopqrstuvwxyz';
const randomId = (kind: string): string => `${kind}_${Array.from({ length: 12 }, () => LETTERS[randomInt(36)]).join('')}`;

/**
 * The commands for a proposal, as the user left it after checking:
 * every file becomes an asset; every part a part with its variants, and a track of its own that plays the part's
 * first variant from the start. Which variant plays where is for the arrangement to say (M5): until then a part with
 * several variants is heard as its first.
 */
/** A name as long as the engine takes one: 200 characters. File and folder names can be longer, and joined they often are. */
const named = (name: string): string => Array.from(name).slice(0, 200).join('').trim() || 'Unnamed';

export function planFileImport(proposal: Proposal, options: PlanOptions): ImportPlan {
  const newId = options.newId ?? randomId;
  const items: BatchItem[] = [];
  const variantOf = new Map<string, string>();

  for (const part of proposal.parts) {
    const partId = newId('prt');
    items.push({ command: 'part.create', params: { name: named(part.name), role: part.role, id: partId } });
    let first: string | null = null;
    for (const variant of part.variants) {
      const assetId = options.imported?.get(variant.path) ?? newId('ast');
      const variantId = newId('var');
      variantOf.set(variant.path, variantId);
      first ??= assetId;
      if (!options.imported?.has(variant.path)) items.push({ command: 'asset.import', params: { path: resolve(options.root, variant.path), id: assetId } });
      items.push({ command: 'part.assignVariant', params: { partId, assetId, name: named(variant.name), id: variantId } });
    }
    if (first) {
      const trackId = newId('trk');
      items.push({ command: 'track.create', params: { kind: 'audio', name: named(part.name), partId, id: trackId } });
      items.push({ command: 'clip.add', params: { trackId, assetId: first, at: { beats: 0 }, id: newId('clp') } });
    }
  }

  for (const set of proposal.sets) {
    const variantIds = set.paths.map((path) => variantOf.get(path)).filter((id): id is string => !!id);
    if (variantIds.length >= 2) items.push({ command: 'part.linkVariantSet', params: { variantIds, variantSetId: newId('set') } });
  }

  const batches: BatchItem[][] = [];
  for (let i = 0; i < items.length; i += 500) batches.push(items.slice(i, i + 500));

  const create: ImportPlan['create'] = { folder: options.projectFolder, name: options.name, source: 'files' };
  if (options.sampleRate) create.sampleRate = options.sampleRate;
  if (options.bpm) create.bpm = options.bpm;
  return { create, batches };
}

/** Makes the project and sends the batches. If one is refused, the error is the engine's and what went before stays. */
export async function runImport(client: Pick<EngineClient, 'command'>, plan: ImportPlan, meta: Meta = { source: 'import', reason: 'Files imported' }): Promise<{ revision: number }> {
  let revision = (await client.command('project.create', { meta, ...plan.create })).revision;
  for (const commands of plan.batches) revision = (await client.command('batch.apply', { meta, commands })).revision;
  return { revision };
}

// (Cut by whole signs: half a pair of code units is no text the engine reads)
const cut = (text: string, most: number): string => Array.from(sendable(text)).slice(0, most).join('');
const reportItem = (kind: string, name: string, note: string): ReportItem => ({ kind, name: cut(name, 300), note: cut(note, 600) });
const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

/** How many files are sent to the engine at once. One that it can't take costs that many single tries. */
const FILES_AT_ONCE = 50;

export interface FileImportResult {
  revision: number;
  /** What was carried over and what was left out, as it is kept with the project. */
  report: ImportReport;
}

/**
 * Makes the project from a proposal, and goes on when the engine can't take a file: the files are brought in first,
 * one that can't be read as audio is left out and listed, and the parts are made from the files that are in. A part
 * none of whose files could be read is left out as a whole. `said` is told how far the files are.
 *
 * `signal` stops it on the way: once it is aborted no further command is sent, and the import ends by throwing the
 * signal's reason. What the engine was doing at that moment it finishes, and what was made up to then stays: the
 * project is there, half made, and open in the engine.
 */
export async function runFileImport(
  client: Pick<EngineClient, 'command'>, proposal: Proposal, options: PlanOptions, said: (done: number, of: number) => void = () => {}, meta: Meta = { source: 'import', reason: 'Files imported' },
  signal?: AbortSignal,
): Promise<FileImportResult> {
  signal?.throwIfAborted();
  const newId = options.newId ?? randomId;
  const create: ImportPlan['create'] = { folder: options.projectFolder, name: options.name, source: 'files' };
  if (options.sampleRate) create.sampleRate = options.sampleRate;
  if (options.bpm) create.bpm = options.bpm;
  await client.command('project.create', { meta, ...create });

  // 1. The files. A refusal is an answer; anything else, such as a lost connection, ends the import.
  const paths = [...new Set(proposal.parts.flatMap((part) => part.variants.map((variant) => variant.path)))];
  const imported = new Map<string, string>();
  const unread = new Map<string, string>();
  const bring = async (some: string[]): Promise<void> => {
    // Asked to stop: nothing more is sent. (What it throws is no refusal, so it ends the import.)
    signal?.throwIfAborted();
    const ids = some.map(() => newId('ast'));
    await client.command('batch.apply', { meta, commands: some.map((path, i) => ({ command: 'asset.import', params: { path: resolve(options.root, path), id: ids[i]! } })) });
    some.forEach((path, i) => imported.set(path, ids[i]!));
  };
  const why = (error: unknown): string => {
    if (error instanceof EngineError && error.reason) return error.message.replace(/^Command \d+ of the batch \([\w.]+\): /, '').replace(/ None of the batch was applied\.$/, '');
    throw error;
  };
  for (let from = 0; from < paths.length; from += FILES_AT_ONCE) {
    const some = paths.slice(from, from + FILES_AT_ONCE);
    try {
      await bring(some);
    } catch (error) {
      why(error);
      for (const path of some) {
        try {
          await bring([path]);
        } catch (one) {
          unread.set(path, why(one));
        }
      }
    }
    said(Math.min(paths.length, from + FILES_AT_ONCE), paths.length);
  }

  // 2. The parts, from the files that are in
  const parts = proposal.parts.map((part) => ({ ...part, variants: part.variants.filter((variant) => imported.has(variant.path)) }));
  const kept: Proposal = {
    ...proposal,
    parts: parts.filter((part) => part.variants.length > 0),
    sets: proposal.sets.map((set) => ({ ...set, paths: set.paths.filter((path) => imported.has(path)) })),
  };
  const plan = planFileImport(kept, { ...options, imported, newId });
  let revision = 0;
  for (const commands of plan.batches) {
    signal?.throwIfAborted();
    revision = (await client.command('batch.apply', { meta, commands })).revision;
  }

  // 3. The report, kept with the project
  const carriedOver = kept.parts.map((part) => reportItem('part', part.name, `${part.role === 'unknown' ? 'No role' : part.role}, ${part.variants.length === 1 ? 'one variant' : `${part.variants.length} variants, the first is used`}`));
  const sets = kept.sets.filter((set) => set.paths.length >= 2);
  if (sets.length) carriedOver.push(reportItem('sets', '', `${plural(sets.length, 'set')} of variants that belong together: ${sets.map((set) => set.name).join(', ')}`));
  const leftOut = [
    ...[...unread].map(([path, reason]) => reportItem('file', path, reason)),
    ...parts.filter((part) => part.variants.length === 0).map((part) => reportItem('part', part.name, 'None of its files could be read.')),
    ...proposal.skipped.map((file) => reportItem('file', file.path, file.why)),
  ];
  const report: ImportReport = fitReport({ carriedOver, changed: [], leftOut: leftOut.slice(0, 4999) });
  signal?.throwIfAborted();
  revision = (await client.command('project.setImportReport', { meta, report })).revision;
  return { revision, report };
}
