// What the page can ask of the main process, and what it is told. The other side is preload.cjs and main.ts.
import type { EngineEvent, Levels, Meter } from '../../../../packages/protocol/src/client.ts';
import type { Commands } from '../../../../packages/protocol/src/generated.ts';
import type { AgentAction, AgentView, SoundRow } from '../agent-view.ts';
import type { EngineState } from '../engine-state.ts';
import type { FlowAction, FlowView } from '../flow-view.ts';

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
  /** Starts the engine again, when it was given up on. Does nothing while there is one. */
  restartEngine(): Promise<void>;
  onEngineState(listener: (state: EngineState) => void): void;
  onEvent(listener: (event: EngineEvent) => void): void;
  onMeter(listener: (meter: Meter) => void): void;
  /** With each meter while a project plays: what each of its tracks gives, in the project's order. */
  onLevels(listener: (levels: Levels) => void): void;
  /** Which page is shown, and what it holds. */
  flow(): Promise<FlowView>;
  /** Something the user pressed on a page that is not the main window. */
  act(action: FlowAction): Promise<void>;
  onFlow(listener: (flow: FlowView) => void): void;
  /** The AI's work on the open project: where it stands. */
  agent(): Promise<AgentView>;
  /** Something the user pressed or wrote in the agent panel. */
  agentAct(action: AgentAction): Promise<void>;
  onAgent(listener: (agent: AgentView) => void): void;
  /** The sounds of the user's sample folder, as Settings lists them. */
  sounds(): Promise<SoundRow[]>;
  /** How wide the window itself is, in pixels, whatever the page takes its own width to be. */
  windowWidth(): Promise<number>;
  /** Opens the app's menu (open, export, settings) at a place in the window. */
  menu(at: { x: number; y: number }): Promise<void>;
  /** Files the user dropped on the window. */
  dropped(files: File[]): Promise<void>;
}

declare global {
  interface Window {
    gk: Bridge;
  }
}

export type { AgentAction, AgentView, EngineEvent, EngineState, FlowAction, FlowView, Levels, Meter };
