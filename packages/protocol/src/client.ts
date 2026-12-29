// JSON-RPC 2.0 over the engine's WebSocket. Meters come as binary frames beside it.
// Uses the WebSocket that Node 24 (and so Electron's main process) has built in.

export interface Meter {
  seconds: number;
  /** Highest level since the last frame, in dBFS, left and right. -100 stands for silence. */
  peakDb: [number, number];
}

export class EngineError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
  }
}

interface Waiting {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

/** A meter frame is 20 bytes, little-endian: "GKM1", seconds as float64, two levels as float32. */
export function readMeterFrame(frame: ArrayBuffer): Meter | null {
  if (frame.byteLength !== 20) return null;
  const view = new DataView(frame);
  if (view.getUint32(0, false) !== 0x474b4d31) return null; // "GKM1"
  return { seconds: view.getFloat64(4, true), peakDb: [view.getFloat32(12, true), view.getFloat32(16, true)] };
}

export class EngineClient {
  private readonly socket: WebSocket;
  private readonly waiting = new Map<number, Waiting>();
  private nextId = 1;
  private meterListeners: Array<(meter: Meter) => void> = [];
  private closeListeners: Array<() => void> = [];

  private constructor(socket: WebSocket) {
    this.socket = socket;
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
          resolve(new EngineClient(socket));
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
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.socket.send(JSON.stringify(params === undefined ? { jsonrpc: '2.0', id, method } : { jsonrpc: '2.0', id, method, params }));
    });
  }

  /** Meters arrive about 20 times a second while something plays. */
  onMeter(listener: (meter: Meter) => void): void {
    this.meterListeners.push(listener);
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
      return;
    }
    if (typeof data !== 'string') return;

    let message: { id?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } };
    try {
      message = JSON.parse(data);
    } catch {
      return; // the engine only sends JSON; anything else is dropped
    }

    if (typeof message.id !== 'number') return;
    const waiting = this.waiting.get(message.id);
    if (!waiting) return;
    this.waiting.delete(message.id);

    if (message.error) {
      const code = typeof message.error.code === 'number' ? message.error.code : -32603;
      waiting.reject(new EngineError(code, typeof message.error.message === 'string' ? message.error.message : 'The engine reported an error.'));
    } else {
      waiting.resolve(message.result);
    }
  }

  private closed(): void {
    for (const waiting of this.waiting.values()) waiting.reject(new Error('The engine went away before it answered.'));
    this.waiting.clear();
    for (const listener of this.closeListeners) listener();
    this.closeListeners = [];
  }
}
