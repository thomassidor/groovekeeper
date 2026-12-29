// From a proposal to the commands that make the project. The import is ordinary commands with the source "import":
// it goes through the same log, undo and checks as everything else.
import { randomInt } from 'node:crypto';
import { resolve } from 'node:path';
import type { Commands, EngineClient, Meta } from '../../protocol/src/index.ts';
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
export function planFileImport(proposal: Proposal, options: PlanOptions): ImportPlan {
  const newId = options.newId ?? randomId;
  const items: BatchItem[] = [];
  const variantOf = new Map<string, string>();

  for (const part of proposal.parts) {
    const partId = newId('prt');
    items.push({ command: 'part.create', params: { name: part.name, role: part.role, id: partId } });
    let first: string | null = null;
    for (const variant of part.variants) {
      const assetId = newId('ast');
      const variantId = newId('var');
      variantOf.set(variant.path, variantId);
      first ??= assetId;
      items.push({ command: 'asset.import', params: { path: resolve(options.root, variant.path), id: assetId } });
      items.push({ command: 'part.assignVariant', params: { partId, assetId, name: variant.name, id: variantId } });
    }
    if (first) {
      const trackId = newId('trk');
      items.push({ command: 'track.create', params: { kind: 'audio', name: part.name, partId, id: trackId } });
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
export async function runImport(client: EngineClient, plan: ImportPlan, meta: Meta = { source: 'import', reason: 'Files brought in' }): Promise<{ revision: number }> {
  let revision = (await client.command('project.create', { meta, ...plan.create })).revision;
  for (const commands of plan.batches) revision = (await client.command('batch.apply', { meta, commands })).revision;
  return { revision };
}
