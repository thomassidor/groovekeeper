// A read-only copy of the engine's project, kept up to date by its events (SPEC section 3: "The engine owns the
// project state. The UI holds a read-only copy, updated by events.").

import type { EngineClient } from './client.ts';
import type { Project } from './generated.ts';

/** One step of a JSON Patch (RFC 6902). The engine sends only these three kinds. */
export interface PatchStep {
  op: 'add' | 'remove' | 'replace';
  path: string;
  value?: unknown;
}

function tokens(path: string): string[] {
  if (path === '') return [];
  if (!path.startsWith('/')) throw new Error(`"${path}" is not a JSON pointer.`);
  return path
    .slice(1)
    .split('/')
    .map((token) => token.replaceAll('~1', '/').replaceAll('~0', '~'));
}

function indexIn(list: unknown[], token: string, forAdd: boolean): number {
  if (forAdd && token === '-') return list.length;
  if (!/^(0|[1-9][0-9]*)$/.test(token)) throw new Error(`"${token}" is not a place in a list.`);
  const index = Number(token);
  if (index > (forAdd ? list.length : list.length - 1)) throw new Error(`The list has no place ${token}.`);
  return index;
}

/** Applies a patch and gives the new document. The old one is left as it was; what did not change is shared. */
export function applyPatch<T>(document: T, patch: readonly PatchStep[]): T {
  let root: unknown = document;

  for (const step of patch) {
    const path = tokens(step.path);

    if (path.length === 0) {
      if (step.op === 'remove') throw new Error('The whole document can\'t be removed.');
      root = step.value;
      continue;
    }

    // Copy along the path, so that nobody holding the old document sees it change
    const copy = (value: unknown): unknown => {
      if (Array.isArray(value)) return [...value];
      if (typeof value === 'object' && value !== null) return { ...value };
      throw new Error(`There is nothing at ${step.path} to change.`);
    };

    root = copy(root);
    let at = root as Record<string, unknown> | unknown[];

    for (const token of path.slice(0, -1)) {
      const key = Array.isArray(at) ? indexIn(at, token, false) : token;
      if (!Array.isArray(at) && !Object.hasOwn(at, token)) throw new Error(`There is nothing at ${step.path} to change.`);
      const next = copy((at as Record<string | number, unknown>)[key]);
      (at as Record<string | number, unknown>)[key] = next;
      at = next as Record<string, unknown> | unknown[];
    }

    const last = path[path.length - 1] as string;

    if (Array.isArray(at)) {
      const index = indexIn(at, last, step.op === 'add');
      if (step.op === 'add') at.splice(index, 0, step.value);
      else if (step.op === 'remove') at.splice(index, 1);
      else at[index] = step.value;
    } else {
      if (step.op !== 'add' && !Object.hasOwn(at, last)) throw new Error(`There is nothing at ${step.path} to change.`);
      if (step.op === 'remove') delete at[last];
      else Object.defineProperty(at, last, { value: step.value, enumerable: true, writable: true, configurable: true });
    }
  }

  return root as T;
}

/**
 * Follows the project of one engine. `project` is null while none is open.
 * If an event does not fit the copy (one was missed), the whole state is fetched anew.
 */
export class ProjectMirror {
  private current: Project | null = null;
  private listeners: Array<(project: Project | null) => void> = [];
  private fetching: Promise<void> | null = null;
  private readonly client: EngineClient;
  /** How often the whole state had to be fetched because an event did not fit. Stays 0 when all is well. */
  refetched = 0;

  private constructor(client: EngineClient) {
    this.client = client;
  }

  static async follow(client: EngineClient): Promise<ProjectMirror> {
    const mirror = new ProjectMirror(client);

    client.onEvent((event) => {
      if (event.name === 'project.opened') {
        void mirror.fetch();
      } else if (event.name === 'project.changed') {
        // While the whole state is on its way, events are covered by it
        if (mirror.fetching) return;

        if (mirror.current && mirror.current.revision === event.params.fromRevision) {
          try {
            mirror.set(applyPatch(mirror.current, event.params.patch as unknown as PatchStep[]));
            return;
          } catch {
            // fall through: fetch anew
          }
        }

        mirror.refetched++;
        void mirror.fetch();
      }
    });

    await mirror.fetch();
    return mirror;
  }

  get project(): Project | null {
    return this.current;
  }

  /** Called after every change with the new copy. */
  onChange(listener: (project: Project | null) => void): void {
    this.listeners.push(listener);
  }

  /** Resolves when nothing is being fetched. */
  async settled(): Promise<void> {
    while (this.fetching) await this.fetching;
  }

  private fetch(): Promise<void> {
    this.fetching ??= (async () => {
      try {
        const state = await this.client.command('project.getState', { meta: { source: 'user' }, detail: 'full' });
        this.set(state.project ?? null);
      } catch {
        this.set(null); // no project is open, or the engine has gone
      } finally {
        this.fetching = null;
      }
    })();

    return this.fetching;
  }

  private set(project: Project | null): void {
    this.current = project;
    for (const listener of this.listeners) listener(project);
  }
}
