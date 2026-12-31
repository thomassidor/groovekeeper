// Keeps an engine running. The engine is a separate program so that a crash in it, or in a plugin it hosts, can't
// take the app down. When the engine goes away, for whatever reason, this starts a new one, opens the project that
// was open and says so. Nothing in here needs Electron: the tests run it under Node.
import { join } from 'node:path';
import {
  EngineClient, pluginMarksFile, readPluginMarks, startEngine, type Commands, type EngineEvent, type Meter, type RunningEngine,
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
  /** What the engine says without being asked: the project changed, another one is open, playback moved, a job went on. */
  onEvent?: (event: EngineEvent) => void;
  /** Give up when the engine has gone away this often within a minute. Default 5. */
  maxOutagesPerMinute?: number;
}

interface Hello {
  device: string | null;
  deviceProblem?: string;
}

const pauses = [0, 250, 1000, 2000, 4000]; // before each new try to start, in milliseconds

export class EngineSupervisor {
  private readonly options: SupervisorOptions;
  private engine: RunningEngine | null = null;
  private client: EngineClient | null = null;
  private generation = 0; // goes up with every engine: late news from an old one is ignored
  private stopping = false;
  private outages: number[] = [];
  private fellIds: string[] = []; // the plugins the engine that went away was inside, for the next one to switch off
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
      throw new Error(this.current.phase === 'restarting' ? 'The engine is starting again. Try in a moment.' : 'The engine is not running.');
    }
    const result = await this.client.command(name, params);
    // Which project is open is remembered here, to open it again should the engine go away
    if (name === 'project.open' || name === 'project.create') this.set({ projectFolder: (params as Commands['project.open']['params']).folder });
    return result;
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
    const engine = await startEngine({ program: this.options.program, device: this.options.device, settings: this.options.settings });
    if (this.stopping || generation !== this.generation) {
      await engine.stop();
      return;
    }

    let client: EngineClient;
    let hello: Hello;
    let notOpened: string | null = null;
    try {
      client = await EngineClient.connect(engine.port, engine.token);
      // Passed on only once this engine is the one in use. What happens while it is brought up (the project opening
      // again) is covered by the state turning "ready": whoever follows the project fetches it then.
      client.onEvent((event) => {
        if (this.client === client) this.options.onEvent?.(event);
      });
      client.onMeter((meter) => {
        if (this.client === client) this.options.onMeter?.(meter);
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
    if (this.current.projectFolder) {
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
      } catch (error) {
        notOpened = `The project could not be opened again. ${reason(error)}`;
      }
    }

    if (this.stopping || generation !== this.generation) {
      client.close();
      await engine.stop();
      return;
    }

    this.engine = engine;
    this.client = client;

    // Either sign means the engine is gone: its process ended, or the connection did.
    const gone = (): void => {
      if (generation === this.generation && !this.stopping) void this.recover();
    };
    void engine.exited.then(gone);
    client.onClose(gone);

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

    // Did the program end by itself? Then what it left behind says which third-party plugins it was inside. If only
    // the connection went, the program is still running, and its marks mean nothing: they come and go with every
    // block of sound.
    this.fellIds = [];
    if (old && this.options.settings) {
      const ended = await Promise.race([old.exited.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500))]);
      if (ended) this.fellIds = readPluginMarks(join(this.options.settings, pluginMarksFile));
    }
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

  private set(change: Partial<EngineState>): void {
    this.current = { ...this.current, ...change };
    this.options.onState?.(this.state);
  }
}

function fellMessage(fell: FellPlugin[]): string {
  const named = fell.map((one) => `"${one.name}" on "${one.track}"`);
  const list = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named[0];
  return `The engine stopped while it was running ${list}. It was started again, and ${fell.length > 1 ? 'those plugins are' : 'that plugin is'} switched off.`;
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
