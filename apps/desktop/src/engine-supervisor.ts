// Keeps an engine running. The engine is a separate program so that a crash in it, or in a plugin it hosts, can't
// take the app down. When the engine goes away, for whatever reason, this starts a new one, loads what was loaded
// and says so. Nothing in here needs Electron: the tests run it under Node.
import { EngineClient, startEngine, type Meter, type RunningEngine } from '../../../packages/protocol/src/index.ts';

export type EnginePhase = 'starting' | 'ready' | 'restarting' | 'failed' | 'stopped';

export interface EngineState {
  phase: EnginePhase;
  /** The engine program's process id while it runs. */
  pid: number | null;
  /** The sound output in use, or null with the reason in deviceProblem. */
  device: string | null;
  deviceProblem: string | null;
  /** How often the engine has been started again since the app started. */
  restarts: number;
  /** How long the last outage took, from the engine going away to being ready again. */
  lastOutageMs: number | null;
  /** The audio file that is loaded, and loaded again after a restart. */
  file: string | null;
  /** Why the phase is what it is, when there is something to say. */
  message: string | null;
}

export interface SupervisorOptions {
  program: string;
  device: 'system' | 'clock';
  onState?: (state: EngineState) => void;
  onMeter?: (meter: Meter) => void;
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
  private current: EngineState = {
    phase: 'stopped', pid: null, device: null, deviceProblem: null, restarts: 0, lastOutageMs: null, file: null, message: null,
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

  async load(file: string): Promise<{ seconds: number; sampleRate: number; channels: number }> {
    const loaded = await this.call<{ seconds: number; sampleRate: number; channels: number }>('probe.load', { path: file });
    this.set({ file });
    return loaded;
  }

  play(from = 0): Promise<unknown> {
    return this.call('probe.play', { from });
  }

  stop(): Promise<unknown> {
    return this.call('probe.stop');
  }

  position(): Promise<{ seconds: number; length: number; playing: boolean }> {
    return this.call('probe.position');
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

  private call<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (this.current.phase !== 'ready' || !this.client) {
      return Promise.reject(new Error(this.current.phase === 'restarting' ? 'The engine is starting again. Try in a moment.' : 'The engine is not running.'));
    }
    return this.client.call<T>(method, params);
  }

  private async bringUp(): Promise<void> {
    const generation = ++this.generation;
    const engine = await startEngine({ program: this.options.program, device: this.options.device });
    if (this.stopping || generation !== this.generation) {
      await engine.stop();
      return;
    }

    let client: EngineClient;
    let hello: Hello;
    try {
      client = await EngineClient.connect(engine.port, engine.token);
      hello = await client.call<Hello>('engine.hello');
      if (this.current.file) await client.call('probe.load', { path: this.current.file });
    } catch (error) {
      engine.process.kill();
      throw error;
    }

    this.engine = engine;
    this.client = client;
    client.onMeter((meter) => this.options.onMeter?.(meter));

    // Either sign means the engine is gone: its process ended, or the connection did.
    const gone = (): void => {
      if (generation === this.generation && !this.stopping) void this.recover();
    };
    void engine.exited.then(gone);
    client.onClose(gone);

    this.set({ phase: 'ready', pid: engine.process.pid ?? null, device: hello.device, deviceProblem: hello.deviceProblem ?? null, message: null });
  }

  private async recover(): Promise<void> {
    const wentAt = Date.now();
    this.generation++; // the old engine's other sign arrives too: it finds a new generation and is ignored
    const old = this.engine;
    this.client?.close();
    this.client = null;
    this.engine = null;
    old?.process.kill(); // if only the connection went, the process may still be there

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

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
