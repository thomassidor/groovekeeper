// Keeps an engine running. The engine is a separate program so that a crash in it, or in a plugin it hosts, can't
// take the app down. When the engine goes away, for whatever reason, this starts a new one, opens the project that
// was open and says so. Nothing in here needs Electron: the tests run it under Node.
import { join } from 'node:path';
import {
  EngineClient, EngineError, pluginMarksFile, readPluginMarks, startEngine, type Commands, type EngineEvent, type Levels, type Meter, type RunningEngine,
} from '../../../packages/protocol/src/index.ts';
import type { EnginePhase, EngineState, FellPlugin } from './engine-state.ts';

export type { EnginePhase, EngineState, FellPlugin };

export interface SupervisorOptions {
  program: string;
  device: 'system' | 'clock';
  /** Where the engine keeps what it knows of this computer between runs. */
  settings?: string;
  onState?: (state: EngineState) => void;
  onMeter?: (meter: Meter) => void;
  /** With each meter while a project plays: what each of its tracks gives. */
  onLevels?: (levels: Levels) => void;
  /** What the engine says without being asked: the project changed, another one is open, playback moved, a job went on. */
  onEvent?: (event: EngineEvent) => void;
  /** Give up when the engine has gone away this often within a minute. Default 5. */
  maxOutagesPerMinute?: number;
  /** How an engine is started and connected to. Only the tests put their own here, to take one away at a moment they choose. */
  parts?: { startEngine?: typeof startEngine; connect?: typeof EngineClient.connect };
}

interface Hello {
  device: string | null;
  deviceProblem?: string;
}

const pauses = [0, 250, 1000, 2000, 4000]; // before each new try to start, in milliseconds
/** A project that has taken this many new engines away in a row, as they opened it, is not opened again by itself. */
const MOST_FALLS_AT_OPENING = 2;

export class EngineSupervisor {
  private readonly options: SupervisorOptions;
  private engine: RunningEngine | null = null;
  private client: EngineClient | null = null;
  private generation = 0; // goes up with every engine: late news from an old one is ignored
  private stopping = false;
  private outages: number[] = [];
  private fellIds: string[] = []; // the plugins the engine that went away was inside, for the next one to switch off
  private fellOpening = 0; // how many new engines in a row went away while they opened the project again
  private fellOpeningWhy = '';
  private current: EngineState = {
    phase: 'stopped', pid: null, device: null, deviceProblem: null, restarts: 0, lastOutageMs: null, projectFolder: null, fell: [], message: null,
  };

  constructor(options: SupervisorOptions) {
    this.options = options;
  }

  get state(): EngineState {
    return { ...this.current };
  }

  /** Starts the engine. Resolves when it is ready, rejects when it could not be started at all. */
  async start(): Promise<void> {
    this.stopping = false;
    this.set({ phase: 'starting', message: null });
    try {
      await this.bringUp();
    } catch (error) {
      this.set({ phase: 'failed', pid: null, message: reason(error) });
      throw error;
    }
  }

  /**
   * Runs a command of the protocol. Rejects with EngineError when the engine refuses it, and with a plain Error
   * while there is no engine to ask.
   */
  async command<K extends keyof Commands>(name: K, params: Commands[K]['params']): Promise<Commands[K]['result']> {
    if (this.current.phase !== 'ready' || !this.client) {
      throw new Error(this.current.phase === 'restarting' ? 'The engine is starting again. Try again in a moment.' : 'The engine is not running.');
    }
    const result = await this.client.command(name, params);
    // Which project is open is remembered here, to open it again should the engine go away
    if (name === 'project.open' || name === 'project.create') {
      this.fellOpening = 0;
      this.set({ projectFolder: (params as Commands['project.open']['params']).folder });
    }
    return result;
  }

  /**
   * Lets go of the open project: after this the engine holds none, and none is opened after a restart.
   *
   * The engine has no command that closes a project. A new engine is what leaves nothing of the old project behind
   * (its plugins, their windows, what was being made for it), so the engine is started anew, without one. That is
   * asked for, and not counted as an outage. While no engine is ready the project is only forgotten: the engine
   * that is on its way comes without it.
   */
  async withoutProject(): Promise<void> {
    const old = this.current.phase === 'ready' ? this.engine : null;
    this.fellOpening = 0;
    this.fellIds = [];
    this.set({ projectFolder: null, fell: [] });
    if (!old) return;

    this.generation++; // the old engine's end is not news
    this.client?.close();
    this.client = null;
    this.engine = null;
    this.set({ phase: 'starting', pid: null, message: null });
    await old.stop();
    if (this.stopping) return;
    try {
      await this.bringUp();
    } catch (error) {
      if (!this.stopping) this.set({ phase: 'failed', pid: null, message: `The engine could not be started again. ${reason(error)}` });
    }
  }

  /** For finding a fault: where the supervisor stands and what the engine has not answered yet. */
  diagnose(): { phase: string; restarts: number; unsentBytes: number | null; outstanding: Array<{ id: number; method: string; waitedMs: number }> } {
    return { phase: this.current.phase, restarts: this.current.restarts, unsentBytes: this.client?.unsentBytes() ?? null, outstanding: this.client?.outstanding() ?? [] };
  }

  /** For finding a fault: the last things that went over the engine's link, as the engine saw them. */
  async trace(): Promise<string[]> {
    const got = (await this.client?.call('engine.trace', {})) as { lines?: string[] } | undefined;
    return got?.lines ?? [];
  }

  /** Stops the engine for good. */
  async shutdown(): Promise<void> {
    this.stopping = true;
    this.generation++;
    const engine = this.engine;
    this.client?.close();
    this.client = null;
    this.engine = null;
    if (engine) await engine.stop();
    this.set({ phase: 'stopped', pid: null, message: null });
  }

  private async bringUp(): Promise<void> {
    const generation = ++this.generation;
    const engine = await (this.options.parts?.startEngine ?? startEngine)({ program: this.options.program, device: this.options.device, settings: this.options.settings });
    if (this.stopping || generation !== this.generation) {
      await engine.stop();
      return;
    }

    let client: EngineClient;
    let hello: Hello;
    let notOpened: string | null = null;
    // The connection can end at any moment from here on, also before this engine is the one in use. Whoever
    // listens only later is not told of an end that has been: so it is listened for from the start, and kept.
    let lost = false;
    let whenLost: (() => void) | null = null;
    try {
      client = await (this.options.parts?.connect ?? EngineClient.connect)(engine.port, engine.token);
      client.onClose(() => {
        lost = true;
        whenLost?.();
      });
      // Passed on only once this engine is the one in use. What happens while it is brought up (the project opening
      // again) is covered by the state turning "ready": whoever follows the project fetches it then.
      client.onEvent((event) => {
        if (this.client === client) this.options.onEvent?.(event);
      });
      client.onMeter((meter) => {
        if (this.client === client) this.options.onMeter?.(meter);
      });
      client.onLevels((levels) => {
        if (this.client === client) this.options.onLevels?.(levels);
      });
      hello = await client.call<Hello>('engine.hello');
    } catch (error) {
      engine.process.kill();
      throw error;
    }

    // The engine wrote every confirmed command to the project's log before it answered, so what opens here is the
    // project as it was at the last answer. A project that can't be opened again does not keep the engine from
    // coming back: the engine is there, without a project, and the reason is said.
    //
    // A plugin the old engine was inside when it went is told to the new one first: it switches that plugin off as
    // it opens the project, before any sound is asked of it.
    const fellIds = this.fellIds;
    const fell: FellPlugin[] = [];
    const folder = this.current.projectFolder;
    if (this.current.projectFolder && this.fellOpening >= MOST_FALLS_AT_OPENING) {
      // Opening it took the last engines away, one after the other. This one stays, without the project.
      notOpened = `The project could not be opened again. ${this.fellOpeningWhy}`;
      this.fellOpening = 0;
    } else if (this.current.projectFolder) {
      try {
        if (fellIds.length) await client.call('engine.fell', { plugins: fellIds });
        await client.command('project.open', { meta: { source: 'user' }, folder: this.current.projectFolder });
        if (fellIds.length) {
          const { project } = await client.command('project.getState', { meta: { source: 'user' }, detail: 'full' });
          for (const track of project?.tracks ?? []) {
            for (const plugin of track.plugins) {
              if (fellIds.includes(plugin.id)) fell.push({ pluginId: plugin.id, name: plugin.plugin?.name ?? plugin.type, track: track.name });
            }
          }
        }
        this.fellOpening = 0;
      } catch (error) {
        if (error instanceof EngineError) {
          // The engine is there and says no: the project is gone, or can't be read
          notOpened = `The project could not be opened again. ${reason(error)}`;
        } else {
          // No refusal: this engine went away while it opened the project. That says nothing against the project
          // yet. The project stays remembered, and whoever brought this engine up tries with another one. What
          // this one was inside when it went is told to the next, as after any fall.
          const marks = await this.marksOf(engine);
          engine.process.kill();
          if (this.stopping || generation !== this.generation) return;
          this.fellIds = [...new Set([...fellIds, ...marks])];
          this.fellOpening++;
          this.fellOpeningWhy = reason(error);
          throw error;
        }
      }
    }

    if (this.stopping || generation !== this.generation) {
      client.close();
      await engine.stop();
      return;
    }
    if (lost) {
      engine.process.kill();
      throw new Error('The connection to the engine was lost.');
    }
    // The project was let go of while this engine opened it: it is not the engine that was asked for
    if (folder && this.current.projectFolder === null && !notOpened) {
      client.close();
      await engine.stop();
      return this.bringUp();
    }

    this.engine = engine;
    this.client = client;

    // Either sign means the engine is gone: its process ended, or the connection did.
    const gone = (): void => {
      if (generation === this.generation && !this.stopping) void this.recover();
    };
    void engine.exited.then(gone);
    whenLost = gone;

    this.fellIds = [];
    this.set({
      phase: 'ready',
      pid: engine.process.pid ?? null,
      device: hello.device,
      deviceProblem: hello.deviceProblem ?? null,
      fell,
      message: notOpened ?? (fell.length ? fellMessage(fell) : null),
      ...(notOpened ? { projectFolder: null } : {}),
    });
  }

  private async recover(): Promise<void> {
    const wentAt = Date.now();
    this.generation++; // the old engine's other sign arrives too: it finds a new generation and is ignored
    const old = this.engine;
    this.client?.close();
    this.client = null;
    this.engine = null;

    this.fellIds = old ? await this.marksOf(old) : [];
    old?.process.kill(); // if only the connection went, the process may still be there
    if (this.stopping) return;

    this.outages = this.outages.filter((time) => wentAt - time < 60_000);
    this.outages.push(wentAt);
    if (this.outages.length > (this.options.maxOutagesPerMinute ?? 5)) {
      this.set({ phase: 'failed', pid: null, message: 'The engine keeps stopping. It was not started again.' });
      return;
    }

    this.set({ phase: 'restarting', pid: null, message: 'The engine stopped. Starting it again.' });

    let last: unknown = null;
    for (const pause of pauses) {
      if (pause) await new Promise((resolve) => setTimeout(resolve, pause));
      if (this.stopping) return;
      try {
        await this.bringUp();
        if (!this.stopping) this.set({ restarts: this.current.restarts + 1, lastOutageMs: Date.now() - wentAt });
        return;
      } catch (error) {
        last = error;
      }
    }
    this.set({ phase: 'failed', pid: null, message: `The engine could not be started again. ${reason(last)}` });
  }

  /**
   * The third-party plugins an engine was inside when it went. Did the program end by itself? Then what it left
   * behind says which. If only the connection went, the program is still running, and its marks mean nothing: they
   * come and go with every block of sound.
   */
  private async marksOf(engine: RunningEngine): Promise<string[]> {
    if (!this.options.settings) return [];
    const ended = await Promise.race([engine.exited.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500))]);
    return ended ? readPluginMarks(join(this.options.settings, pluginMarksFile)) : [];
  }

  private set(change: Partial<EngineState>): void {
    this.current = { ...this.current, ...change };
    this.options.onState?.(this.state);
  }
}

function fellMessage(fell: FellPlugin[]): string {
  const named = fell.map((one) => `"${one.name}" on "${one.track}"`);
  const list = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named[0];
  return `The engine stopped while it was running ${list}. It was started again, and ${fell.length > 1 ? 'those plugins are' : 'that plugin is'} bypassed.`;
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
