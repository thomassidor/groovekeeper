// What the app knows about its engine. Only types: the window's page reads them too, and has no Node.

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
  /** The folder of the project that is open, and is opened again after a restart. */
  projectFolder: string | null;
  /** Why the phase is what it is, when there is something to say. */
  message: string | null;
}
