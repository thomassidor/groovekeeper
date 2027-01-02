// JSON-RPC 2.0 over the engine's WebSocket. Meters come as binary frames beside it.
// Uses the WebSocket that Node 24 (and so Electron's main process) has built in.

import type { Commands, ErrorCode, Events } from './generated.ts';
import { lastWordsOf } from './last-words.ts';

export interface Meter {
  seconds: number;
  /** Highest level since the last frame, in dBFS, left and right. -100 stands for silence. */
  peakDb: [number, number];
}

/** What each track of the open project gives this moment, in the project's order (the master among them). */
export interface Levels {
  /** Each track's highest level since the last frame, after its effects and fader, in dBFS. -100 stands for silence. */
  peakDb: number[];
  /** What is in each track's sound: the level of each band of a third of an octave (those of analysis.*), in dB. */
  bandsDb: number[][];
  /**
   * How alike the two sides of the mix were since the last frame: 1 the same on both (mono), 0 nothing in common
   * (wide), -1 opposites (gone when summed to mono). null: nothing to compare (silence, or one side silent).
   */
  correlation: number | null;
}

export class EngineError extends Error {
  /** The JSON-RPC number. For a refused command, `reason` says more. */
  readonly code: number;
  /** Why a command of the protocol was refused. */
  readonly reason?: ErrorCode;
  /** What the engine sent along to help correct the command: at, range, options, current. */
  readonly data: Record<string, unknown>;

  constructor(code: number, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
    this.data = data;
    if (typeof data.code === 'string') this.reason = data.code as ErrorCode;
  }
}

export type EngineEvent = { [K in keyof Events]: { name: K; params: Events[K] } }[keyof Events];

interface Waiting {
  resolve(value: unknown): void;
  reject(error: Error): void;
  method: string;
  askedAt: number;
}

/** A meter frame is 20 bytes, little-endian: "GKM1", seconds as float64, two levels as float32. */
export function readMeterFrame(frame: ArrayBuffer): Meter | null {
  if (frame.byteLength !== 20) return null;
  const view = new DataView(frame);
  if (view.getUint32(0, false) !== 0x474b4d31) return null; // "GKM1"
  return { seconds: view.getFloat64(4, true), peakDb: [view.getFloat32(12, true), view.getFloat32(16, true)] };
}

/**
 * A levels frame, little-endian: "GKL2", how many tracks and bands as uint32, how alike the two sides of the mix
 * are as float32 (2 for nothing to compare), each track's peak as float32, then each track's bands.
 */
export function readLevelsFrame(frame: ArrayBuffer): Levels | null {
  if (frame.byteLength < 16) return null;
  const view = new DataView(frame);
  if (view.getUint32(0, false) !== 0x474b4c32) return null; // "GKL2"
  const tracks = view.getUint32(4, true);
  const bands = view.getUint32(8, true);
  if (frame.byteLength !== 16 + 4 * (tracks + tracks * bands)) return null;
  const alike = view.getFloat32(12, true);
  const peakDb = Array.from({ length: tracks }, (_, i) => view.getFloat32(16 + 4 * i, true));
  const from = 16 + 4 * tracks;
  const bandsDb = Array.from({ length: tracks }, (_, t) => Array.from({ length: bands }, (_, b) => view.getFloat32(from + 4 * (t * bands + b), true)));
  return { peakDb, bandsDb, correlation: alike >= -1 && alike <= 1 ? alike : null };
}

export class EngineClient {
  private readonly socket: WebSocket;
  private readonly waiting = new Map<number, Waiting>();
  private nextId = 1;
  private meterListeners: Array<(meter: Meter) => void> = [];
  private levelsListeners: Array<(levels: Levels) => void> = [];
  private eventListeners: Array<(event: EngineEvent) => void> = [];
  private closeListeners: Array<() => void> = [];
  private readonly port: number;

  private constructor(socket: WebSocket, port: number) {
    this.socket = socket;
    this.port = port;
    socket.binaryType = 'arraybuffer';
    socket.addEventListener('message', (event) => this.received(event.data));
    socket.addEventListener('close', () => this.closed());
  }

  /** Connects to an engine on this computer. Rejects when the engine refuses the token or is not there. */
  static connect(port: number, token: string): Promise<EngineClient> {
    return new Promise((resolve, reject) => {
      // `headers` is Node's own addition to the WebSocket constructor: a browser can't set this header
      const init = { headers: { Authorization: `Bearer ${token}` } } as unknown as string[];
      const socket = new WebSocket(`ws://127.0.0.1:${port}/`, init);
      const refused = (): void => reject(new Error('The engine did not accept the connection.'));
      socket.addEventListener('error', refused, { once: true });
      socket.addEventListener(
        'open',
        () => {
          socket.removeEventListener('error', refused);
          resolve(new EngineClient(socket, port));
        },
        { once: true },
      );
    });
  }

  /** Calls a method and gives its result. Throws EngineError with the engine's code and reason when it fails. */
  call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (this.socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('The engine is not connected.'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject, method, askedAt: Date.now() });
      this.socket.send(JSON.stringify(params === undefined ? { jsonrpc: '2.0', id, method } : { jsonrpc: '2.0', id, method, params }));
    });
  }

  /** For finding a fault: how many bytes were given to the socket and have not gone out yet. */
  unsentBytes(): number {
    return this.socket.bufferedAmount;
  }

  /** What was asked and is not answered yet, oldest first, with how long each has waited. For finding a fault. */
  outstanding(): Array<{ id: number; method: string; waitedMs: number }> {
    const now = Date.now();
    return [...this.waiting].map(([id, one]) => ({ id, method: one.method, waitedMs: now - one.askedAt }));
  }

  /** Runs a command of the protocol. Throws EngineError, with `reason`, when the engine refuses it. */
  command<K extends keyof Commands>(name: K, params: Commands[K]['params']): Promise<Commands[K]['result']> {
    return this.call<Commands[K]['result']>(name, params as unknown as Record<string, unknown>);
  }

  /** Events arrive in the order things happened, and before the answer to the command that caused them. */
  /**
   * Starts a render as soon as the engine can. While stretched audio for the project is still being made the engine
   * refuses a render with BUSY and the id of that job: this waits for the job to end and asks again. Any other
   * refusal, a running render among them, is thrown as it is.
   */
  async renderWhenReady(params: Commands['render.export']['params'], pollMs = 50): Promise<Commands['render.export']['result']> {
    for (;;) {
      try {
        return await this.command('render.export', params);
      } catch (error) {
        const jobId = error instanceof EngineError && error.reason === 'BUSY' ? error.data.jobId : undefined;
        if (typeof jobId !== 'string') throw error;
        const waited = { meta: params.meta, jobId: jobId as Commands['job.status']['params']['jobId'] };
        if ((await this.command('job.status', waited)).job.kind !== 'stretch') throw error;
        while ((await this.command('job.status', waited)).job.stage === 'running') await new Promise((resolve) => setTimeout(resolve, pollMs));
      }
    }
  }

  onEvent(listener: (event: EngineEvent) => void): void {
    this.eventListeners.push(listener);
  }

  /** Meters arrive about 20 times a second while something plays. */
  onMeter(listener: (meter: Meter) => void): void {
    this.meterListeners.push(listener);
  }

  /** With each meter while a project plays: what each of its tracks gives. */
  onLevels(listener: (levels: Levels) => void): void {
    this.levelsListeners.push(listener);
  }

  /** Called once when the connection ends, whoever ended it. */
  onClose(listener: () => void): void {
    this.closeListeners.push(listener);
  }

  get connected(): boolean {
    return this.socket.readyState === WebSocket.OPEN;
  }

  close(): void {
    this.socket.close();
  }

  private received(data: unknown): void {
    if (data instanceof ArrayBuffer) {
      const meter = readMeterFrame(data);
      if (meter) for (const listener of this.meterListeners) listener(meter);
      const levels = meter ? null : readLevelsFrame(data);
      if (levels) for (const listener of this.levelsListeners) listener(levels);
      return;
    }
    if (typeof data !== 'string') return;

    let message: { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown; data?: unknown } };
    try {
      message = JSON.parse(data);
    } catch {
      return; // the engine only sends JSON; anything else is dropped
    }

    if (message.id === undefined && typeof message.method === 'string') {
      const event = { name: message.method, params: message.params } as EngineEvent;
      for (const listener of this.eventListeners) listener(event);
      return;
    }

    // An error with no id: the engine could not read a message at all (too long, or no JSON), so it can't say which
    // request that was. None of those that wait may be left waiting for good: they all end with the engine's words.
    if (message.id === null && message.error) {
      const words = typeof message.error.message === 'string' ? message.error.message : 'The engine could not read a message.';
      const code = typeof message.error.code === 'number' ? message.error.code : -32700;
      const all = [...this.waiting.values()];
      this.waiting.clear();
      for (const one of all) one.reject(new EngineError(code, words, {}));
      return;
    }

    if (typeof message.id !== 'number') return;
    const waiting = this.waiting.get(message.id);
    if (!waiting) return;
    this.waiting.delete(message.id);

    if (message.error) {
      const code = typeof message.error.code === 'number' ? message.error.code : -32603;
      const data = typeof message.error.data === 'object' && message.error.data !== null ? (message.error.data as Record<string, unknown>) : {};
      waiting.reject(new EngineError(code, typeof message.error.message === 'string' ? message.error.message : 'The engine reported an error.', data));
    } else {
      waiting.resolve(message.result);
    }
  }

  private closed(): void {
    // What was asked and never answered is refused with how the engine ended, where this process started it and
    // so can know (last-words.ts). That takes a moment; who listens for the close is told at once.
    const unanswered = [...this.waiting.values()];
    this.waiting.clear();
    if (unanswered.length) {
      void lastWordsOf(this.port).then((words) => {
        for (const waiting of unanswered) waiting.reject(new Error(`The engine went away before it answered.${words ? ` ${words}` : ''}`));
      });
    }
    for (const listener of this.closeListeners) listener();
    this.closeListeners = [];
  }
}
