// What the page can ask of the main process, and what it is told. The other side is preload.cjs and main.ts.
import type { EngineEvent, Meter } from '../../../../packages/protocol/src/client.ts';
import type { Commands } from '../../../../packages/protocol/src/generated.ts';
import type { EngineState } from '../engine-state.ts';

/** Why a command did not go through: the engine's words, its error code if it gave one, and what it sent to help. */
export interface Refusal {
  message: string;
  reason: string | null;
  data: Record<string, unknown>;
}

export type Answer<T> = { ok: true; value: T } | { ok: false; refusal: Refusal };

/** A command's values without `meta`: who sends it is not the page's to say. */
export type FromPage<K extends keyof Commands> = Omit<Commands[K]['params'], 'meta'>;

export interface Bridge {
  command<K extends keyof Commands>(name: K, params?: FromPage<K>): Promise<Answer<Commands[K]['result']>>;
  engineState(): Promise<EngineState>;
  onEngineState(listener: (state: EngineState) => void): void;
  onEvent(listener: (event: EngineEvent) => void): void;
  onMeter(listener: (meter: Meter) => void): void;
}

declare global {
  interface Window {
    gk: Bridge;
  }
}

export type { EngineEvent, EngineState, Meter };
