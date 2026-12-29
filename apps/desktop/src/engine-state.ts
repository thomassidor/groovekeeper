// What the app knows about its engine. Only types: the window's page reads them too, and has no Node.

export type EnginePhase = 'starting' | 'ready' | 'restarting' | 'failed' | 'stopped';

/** A third-party plugin of the project that the engine was running when it went away. */
export interface FellPlugin {
  /** Its id in the project. */
  pluginId: string;
  name: string;
  /** The name of the track it is on. */
  track: string;
}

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
  /**
   * The plugins the engine was running when it last went away by itself. They were switched off when the project was
   * opened again, and stay out of the song until the user switches them on.
   */
  fell: FellPlugin[];
  /** Why the phase is what it is, when there is something to say. */
  message: string | null;
}
