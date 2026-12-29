// What the window knows: the engine's state, a read-only copy of the project that follows the engine's events, and
// where playback stands. One small store of our own; components read it with useStore (use-store.ts).
//
// Answers and events reach the window by different roads, and not always in the order the engine sent them. So
// nothing here trusts the order: the project goes by its revision, and playback is read again when an event came
// while an answer was on its way.
import type { LogEntry, Project, Transport } from '../../../../packages/protocol/src/generated.ts';
import { ProjectMirror, type ProjectSource } from '../../../../packages/protocol/src/mirror.ts';
import type { Commands } from '../../../../packages/protocol/src/generated.ts';
import type { Answer, Bridge, EngineEvent, EngineState, FlowAction, FlowView, FromPage, Meter } from './bridge.ts';

export interface View {
  engine: EngineState | null;
  project: Project | null;
  transport: Transport | null;
  /** The last meter frame while something plays: where playback is, and how loud. */
  meter: Meter | null;
  /** The highest level of either side since playback last started, in dBFS. null: nothing has played. */
  peakDb: number | null;
  /** Why the last thing the user asked for did not happen, in the engine's words, until it is put away. */
  refused: string | null;
  /** The track the user has picked, whose devices the detail panel shows. Only the window knows it. */
  selected: string | null;
  /** The newest steps of the project's command log, newest first, as they stand now. null: not read yet. */
  history: LogEntry[] | null;
  /** How far the two renders of a comparison are, from 0 to 1, while they are being made. */
  compareProgress: number | null;
  /** Which page is shown, and what it holds: the main window, or one of the pages into a project and out of it. null: not told yet. */
  flow: FlowView | null;
}

/** How many steps of the log the window keeps to show. */
export const historyKept = 200;

export interface Store {
  get(): View;
  subscribe(listener: () => void): () => void;
  /** Something the user asked for in the window. A refusal is shown; the answer comes back either way. */
  command<K extends keyof Commands>(name: K, params?: FromPage<K>): Promise<Answer<Commands[K]['result']>>;
  /** Something the window asks by itself, to show it. A refusal is not said: nobody pressed anything. */
  ask<K extends keyof Commands>(name: K, params?: FromPage<K>): Promise<Answer<Commands[K]['result']>>;
  /** Puts the refusal away. */
  dismiss(): void;
  /** Picks a track, or none. */
  select(trackId: string | null): void;
  /**
   * Takes back a step of the log and every step after it: the project is then as it was before that step. The
   * engine takes back one step at a time, the latest first. A refusal on the way is shown, and ends it.
   */
  undoTo(seq: number): Promise<void>;
  /** Brings a step that was taken back forward again, with those taken back before it. */
  redoTo(seq: number): Promise<void>;
  /** Something the user pressed on a page that is not the main window. What comes of it is told as `flow`. */
  act(action: FlowAction): void;
  /** Files the user dropped on the window. */
  dropped(files: File[]): void;
}

/** Starts following the engine through the bridge. */
export function follow(bridge: Bridge): Store {
  let view: View = { engine: null, project: null, transport: null, meter: null, peakDb: null, refused: null, selected: null, history: null, compareProgress: null, flow: null };
  const listeners = new Set<() => void>();
  const eventListeners: Array<(event: EngineEvent) => void> = [];

  const set = (change: Partial<View>): void => {
    view = { ...view, ...change };
    for (const listener of listeners) listener();
  };

  // The mirror asks for the whole state through the bridge, and is told of events as the bridge brings them
  const source: ProjectSource = {
    async command(name, params) {
      const answer = await bridge.command(name, { detail: params.detail });
      if (!answer.ok) throw new Error(answer.refusal.message);
      return answer.value;
    },
    onEvent: (listener) => void eventListeners.push(listener),
  };

  let mirror: ProjectMirror | null = null;
  let enginePid: number | null = null;

  // Where playback stands has no revision to go by. An answer that an event overtook may be older than what the
  // event said, so it is thrown away and asked for again.
  let transportNews = 0;
  const readTransport = async (): Promise<void> => {
    for (;;) {
      const seen = transportNews;
      const answer = await bridge.command('transport.get');
      if (seen !== transportNews) continue;
      set({ transport: answer.ok ? answer.value : null });
      return;
    }
  };

  // The log is read again after every change. Changes can come faster than answers: one question is out at a
  // time, and one more is asked when something changed while it was.
  let historyAsked = false;
  let historyWanted = false;
  const readHistory = async (): Promise<void> => {
    historyWanted = true;
    if (historyAsked) return;
    historyAsked = true;
    while (historyWanted) {
      historyWanted = false;
      const answer = await bridge.command('history.list', { limit: historyKept, detail: true });
      set({ history: answer.ok ? (answer.value.entries ?? null) : null });
    }
    historyAsked = false;
  };

  // A new engine is another process, with the project opened anew: everything is fetched from it. While the engine
  // is away, the window keeps showing what it had.
  const engineChanged = async (engine: EngineState): Promise<void> => {
    set({ engine });
    if (engine.phase !== 'ready' || engine.pid === enginePid) return;
    enginePid = engine.pid;
    set({ meter: null });

    if (mirror) {
      await mirror.refresh();
    } else {
      mirror = await ProjectMirror.follow(source);
      // A picked track that is no longer there is no longer picked
      mirror.onChange((project) => {
        set({ project, ...(view.selected && !project?.tracks.some((track) => track.id === view.selected) ? { selected: null } : {}) });
        void readHistory();
      });
      set({ project: mirror.project });
    }
    await Promise.all([readTransport(), readHistory()]);
  };

  bridge.onEngineState((engine) => void engineChanged(engine));
  bridge.onEvent((event) => {
    for (const listener of eventListeners) listener(event);
    if (event.name === 'transport.changed') {
      transportNews++;
      // A new start is a new count of the highest level; after a stop, the last count stays to be read
      const started = event.params.transport.playing && !view.transport?.playing;
      set({ transport: event.params.transport, ...(event.params.transport.playing ? {} : { meter: null }), ...(started ? { peakDb: null } : {}) });
    }
    if (event.name === 'job.progress' && event.params.job.kind === 'compare') set({ compareProgress: event.params.job.stage === 'running' ? event.params.job.progress : null });
    // What can be played follows the project
    if (event.name === 'project.opened' || event.name === 'project.changed') void readTransport();
  });
  bridge.onMeter((meter) => set({ meter, peakDb: Math.max(view.peakDb ?? -Infinity, meter.peakDb[0], meter.peakDb[1]) }));
  void bridge.engineState().then(engineChanged);

  // What is told goes before what was asked for: an answer that news overtook is old
  let flowTold = false;
  bridge.onFlow((flow) => {
    flowTold = true;
    set({ flow });
  });
  void bridge.flow().then((flow) => {
    if (!flowTold) set({ flow });
  });

  return {
    get: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async command(name, params) {
      const answer = await bridge.command(name, params);
      set({ refused: answer.ok ? null : answer.refusal.message });
      return answer;
    },
    ask: (name, params) => bridge.command(name, params),
    dismiss: () => set({ refused: null }),
    select: (trackId) => set({ selected: trackId }),
    act: (action) => void bridge.act(action),
    dropped: (files) => void bridge.dropped(files),
    async undoTo(seq) {
      // No more steps than there are to take back: the log may have gone on while this was on its way
      for (let left = historyKept; left > 0; left--) {
        const answer = await bridge.command('history.undo');
        set({ refused: answer.ok ? null : answer.refusal.message });
        if (!answer.ok || answer.value.seq <= seq) return;
      }
    },
    async redoTo(seq) {
      for (let left = historyKept; left > 0; left--) {
        const answer = await bridge.command('history.redo');
        set({ refused: answer.ok ? null : answer.refusal.message });
        if (!answer.ok || answer.value.seq >= seq) return;
      }
    },
  };
}
