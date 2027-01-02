// What the window knows: the engine's state, a read-only copy of the project that follows the engine's events, and
// where playback stands. One small store of our own; components read it with useStore (use-store.ts).
//
// Answers and events reach the window by different roads, and not always in the order the engine sent them. So
// nothing here trusts the order: the project goes by its revision, and playback is read again when an event came
// while an answer was on its way.
import type { LogEntry, Project, Transport } from '../../../../packages/protocol/src/generated.ts';
import { ProjectMirror, type ProjectSource } from '../../../../packages/protocol/src/mirror.ts';
import type { Commands } from '../../../../packages/protocol/src/generated.ts';
import type { Job } from '../../../../packages/protocol/src/generated.ts';
import type { SoundRow } from '../agent-view.ts';
import type { AgentAction, AgentView, Answer, Bridge, EngineEvent, EngineState, FlowAction, FlowView, FromPage, Levels, Meter } from './bridge.ts';
import { nothingMeasured, stageAtWork, wantKey, wanted, withMeasured, type Measured } from './measured.ts';
import { inShownOrder, shownOrder, type Shown } from './track-order.ts';

export interface View {
  engine: EngineState | null;
  project: Project | null;
  transport: Transport | null;
  /** The last meter frame while something plays: where playback is, and how loud. */
  meter: Meter | null;
  /**
   * What each track gives while something plays, in the project's order. A level that drops is let down over a
   * few frames, as a meter's needle is: what is shown is read by eye, and a number that jumps about cannot be.
   */
  levels: Levels | null;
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
  /** What was measured of the mix and of the picked track. It follows the project, a moment behind. */
  measured: Measured;
  /** Something of the project as it stands is still to be measured, or is being measured. */
  measuring: boolean;
  /** The AI's work on the open project: its stages, what it says, what it is changing now. null: not told yet. */
  agent: AgentView | null;
  /** The page of the brief is open over the main window. Only the window knows it. */
  briefing: boolean;
  /**
   * Words for the AI that were written somewhere else in the window (a note at a place in the timeline): the
   * field where the AI is written to takes them up, to be read and sent from there. `n` counts them.
   */
  note: { n: number; words: string } | null;
  /** More steps were done than the window keeps to show: the oldest are not in `history`. */
  historyCut: boolean;
}

/** How long the project has to stand unchanged before the window has it measured, and how long until a measurement that could not be made is asked for again. */
export interface Pace {
  measureAfterMs: number;
  retryMs: number;
}
const usualPace: Pace = { measureAfterMs: 1200, retryMs: 1500 };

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
  /** Opens the app's menu at a place in the window. */
  menu(at: { x: number; y: number }): void;
  /** Files the user dropped on the window. */
  dropped(files: File[]): void;
  /** Something the user pressed or wrote in the agent panel. What comes of it is told as `agent`. */
  agentAct(action: AgentAction): void;
  /** The sounds of the user's sample folder, as Settings lists them. */
  sounds(): Promise<SoundRow[]>;
  /** Opens the page of the brief, or closes it. */
  brief(open: boolean): void;
  /** Hands words to the field where the AI is written to. Nothing is sent. */
  note(words: string): void;
  /** Starts the engine again, after it was given up on. What comes of it is told as `engine`. */
  restartEngine(): void;
}

/** Starts following the engine through the bridge. */
export function follow(bridge: Bridge, pace: Pace = usualPace): Store {
  let view: View = { engine: null, project: null, transport: null, meter: null, levels: null, peakDb: null, refused: null, selected: null, history: null, compareProgress: null, flow: null, agent: null, briefing: false, note: null, historyCut: false, measured: nothingMeasured, measuring: false };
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
  // Whoever has to know that the list is as the log is now waits for what this gives back.
  let historyRead: Promise<void> | null = null;
  let historyWanted = false;
  // Undo and redo go a step at a time, and one run of steps at a time: the number of the run that is on its way.
  // A press meanwhile does nothing, and the list stays as it was when the run began. The run ends with the first
  // list that was asked for after its last step (`stepsDoneAt`, counted in `asked`), at the moment that list is
  // shown. So the list changes and presses are taken again in one go: a press on what the list shows of a run is
  // never one that does nothing. (A list asked for between the last step and its answer shows the same steps,
  // and shown early it would be pressed on while the run still stands.)
  let stepping: number | null = null;
  let runs = 0;
  let asked = 0;
  let stepsDoneAt: number | null = null;
  const readHistory = (): Promise<void> => {
    historyWanted = true;
    historyRead ??= (async () => {
      try {
        while (historyWanted) {
          historyWanted = false;
          const mine = ++asked;
          const answer = await bridge.command('history.list', { limit: historyKept, detail: true });
          const entries = answer.ok ? (answer.value.entries ?? null) : null;
          if (stepsDoneAt !== null && mine > stepsDoneAt) {
            stepping = null;
            stepsDoneAt = null;
          }
          if (stepping !== null) continue;
          // The steps are numbered from 1: a list that is full and does not reach the first has left older ones out
          set({ history: entries, historyCut: !!entries && entries.length >= historyKept && (entries.at(-1)?.seq ?? 1) > 1 });
        }
      } finally {
        historyRead = null;
      }
    })();
    return historyRead;
  };

  // What the top bar and the detail panel show of loudness and spectrum is measured by the engine, a moment after
  // the project last changed or another track was picked: one measurement at a time, the mix first. Each is asked for
  // as one that gives way, so nothing the user or the AI asks of the engine waits for it; a measurement that gave
  // way, or found the engine busy, is asked for again later. The engine keeps what it measured by the sound itself,
  // so what the AI has just measured is there at once.
  const givenUp = new Map<string, number>();
  const jobsEnded = new Map<string, Job>();
  const jobWaits = new Map<string, (job: Job | null) => void>();
  let measureOut = false;
  let measureTimer: ReturnType<typeof setTimeout> | null = null;
  let changedAt = 0;
  let measuredProject: string | null = null;

  const jobEnded = (id: string): Promise<Job | null> =>
    new Promise((resolve) => {
      const seen = jobsEnded.get(id);
      if (seen) return resolve(seen);
      // News of the end can be lost, with an engine that went away: asked now and then
      const poll = setInterval(() => {
        void bridge.command('job.status', { jobId: id }).then((answer) => {
          if (!answer.ok) settle(null);
          else if (answer.value.job.stage !== 'running') settle(answer.value.job);
        });
      }, 2000);
      const settle = (job: Job | null): void => {
        clearInterval(poll);
        jobWaits.delete(id);
        resolve(job);
      };
      jobWaits.set(id, settle);
    });

  const measureSoon = (afterMs: number): void => {
    if (measureTimer) clearTimeout(measureTimer);
    measureTimer = setTimeout(() => void measureNow(), afterMs);
  };

  const measureNow = async (): Promise<void> => {
    if (measureOut) return;
    const project = view.project;
    // Another project: nothing that was measured is of it
    if ((project?.id ?? null) !== measuredProject) {
      measuredProject = project?.id ?? null;
      givenUp.clear();
      set({ measured: nothingMeasured });
    }
    const want = wanted(project, view.selected, view.measured, givenUp, stageAtWork(view.agent)?.fromCheckpointId ?? null);
    if (view.measuring !== (want !== null)) set({ measuring: want !== null });
    if (!want || !project) return;
    // Not while it is still being changed
    const quietFor = Date.now() - changedAt;
    if (quietFor < pace.measureAfterMs) return measureSoon(pace.measureAfterMs - quietFor);

    measureOut = true;
    let again = 0;
    try {
      const answer = want.what === 'mix' ? await bridge.command('analyze.mix', { background: true }) : want.what === 'mixAt' ? await bridge.command('analyze.mix', { checkpointId: want.checkpointId, background: true }) : await bridge.command('analyze.track', { trackId: want.trackId, where: want.where, background: true });
      if (!answer.ok) {
        // Busy: later. Anything else: there is nothing to measure of it as the project stands.
        if (answer.refusal.reason === 'BUSY' || answer.refusal.reason === null) again = pace.retryMs;
        else givenUp.set(wantKey(want), project.revision);
      } else {
        const job = answer.value.job.stage === 'running' ? await jobEnded(answer.value.job.id) : answer.value.job;
        // Another project was opened while it was measured: what it found is not of the one that is shown
        if ((view.project?.id ?? null) !== project.id) again = 0;
        else if (job?.stage === 'done' && job.analysis) set({ measured: withMeasured(view.measured, want, job.revision, job.analysis) });
        else if (job?.stage === 'failed') givenUp.set(wantKey(want), project.revision);
        else again = pace.retryMs;
      }
    } finally {
      measureOut = false;
    }
    measureSoon(again);
  };

  /** The project changed, or another track was picked. */
  const measureAgain = (changed: boolean): void => {
    if (changed) changedAt = Date.now();
    void measureNow();
  };

  // The project as the window shows it: its tracks in the order of track-order.ts. `order` says where each shown
  // track is in the engine's own list.
  let order: Shown[] = [];
  const shown = (project: Project | null): Project | null => {
    order = project ? shownOrder(project.tracks) : [];
    return project ? inShownOrder(project, order) : null;
  };

  // Another project than the one before: the levels, the clip mark and what was measured are the other one's, and
  // are not shown for this one. (A measurement that is still on its way is of the other one too: its answer is
  // held against the project it was asked for, in measureNow.)
  let shownProject: string | null = null;
  const ofAnother = (project: Project | null): Partial<View> => {
    const id = project?.id ?? null;
    if (id === shownProject) return {};
    shownProject = id;
    measuredProject = id;
    givenUp.clear();
    return { peakDb: null, meter: null, levels: null, measured: nothingMeasured };
  };

  // A new engine is another process, with the project opened anew: everything is fetched from it. While the engine
  // is away, the window keeps showing what it had.
  const engineChanged = async (engine: EngineState): Promise<void> => {
    set({ engine });
    if (engine.phase !== 'ready' || engine.pid === enginePid) return;
    enginePid = engine.pid;
    set({ meter: null, levels: null });

    if (mirror) {
      await mirror.refresh();
    } else {
      mirror = await ProjectMirror.follow(source);
      // A picked track that is no longer there is no longer picked
      mirror.onChange((engines) => {
        const project = shown(engines);
        set({ project, ...(view.selected && !project?.tracks.some((track) => track.id === view.selected) ? { selected: null } : {}), ...ofAnother(project) });
        void readHistory();
        measureAgain(true);
      });
      set({ project: shown(mirror.project), ...ofAnother(mirror.project) });
    }
    measureAgain(true);
    await Promise.all([readTransport(), readHistory()]);
  };

  bridge.onEngineState((engine) => void engineChanged(engine));
  bridge.onEvent((event) => {
    for (const listener of eventListeners) listener(event);
    if (event.name === 'transport.changed') {
      transportNews++;
      // A new start is a new count of the highest level; after a stop, the last count stays to be read
      const started = event.params.transport.playing && !view.transport?.playing;
      // (A new start has no frame yet: the last one of the time before would put the playhead where that one ended)
      set({ transport: event.params.transport, ...(event.params.transport.playing ? {} : { meter: null, levels: null }), ...(started ? { peakDb: null, meter: null } : {}) });
    }
    if (event.name === 'job.progress' && event.params.job.kind === 'compare') set({ compareProgress: event.params.job.stage === 'running' ? event.params.job.progress : null });
    if (event.name === 'job.progress' && event.params.job.kind === 'analyze' && event.params.job.stage !== 'running') {
      const job = event.params.job;
      // The answer to the command that started it may come after this
      jobsEnded.set(job.id, job);
      if (jobsEnded.size > 20) jobsEnded.delete(jobsEnded.keys().next().value!);
      jobWaits.get(job.id)?.(job);
    }
    // What can be played follows the project
    if (event.name === 'project.opened' || event.name === 'project.changed') void readTransport();
  });
  // A frame that comes after the stop is not kept as where playback is: it would be shown at the next start. Its
  // level still counts towards the highest that was reached.
  bridge.onMeter((meter) => set({ ...(view.transport?.playing ? { meter } : {}), peakDb: Math.max(view.peakDb ?? -Infinity, meter.peakDb[0], meter.peakDb[1]) }));
  // A frame that comes after the stop is not shown: nothing plays. A level falls 3 dB a frame at most (60 dB a
  // second), a band 2 dB. How alike the two sides are goes a fifth of the way to each new value, as a needle would.
  bridge.onLevels((engines) => {
    if (!view.transport?.playing) return;
    // The engine counts the tracks as the project has them; the window shows them in its own order
    const sorted = order.length === engines.peakDb.length;
    const levels = sorted ? { ...engines, peakDb: order.map((one) => engines.peakDb[one.index]!), bandsDb: order.map((one) => engines.bandsDb[one.index] ?? []) } : engines;
    const had = view.levels;
    const same = had && had.peakDb.length === levels.peakDb.length;
    set({
      levels: {
        peakDb: levels.peakDb.map((db, i) => (same ? Math.max(db, had.peakDb[i]! - 3) : db)),
        bandsDb: levels.bandsDb.map((bands, i) => (same && had.bandsDb[i]?.length === bands.length ? bands.map((db, b) => Math.max(db, had.bandsDb[i]![b]! - 2)) : bands)),
        correlation: same && had.correlation !== null && levels.correlation !== null ? had.correlation + (levels.correlation - had.correlation) * 0.2 : levels.correlation,
      },
    });
  });
  void bridge.engineState().then(engineChanged);

  // What is told goes before what was asked for: an answer that news overtook is old
  let flowTold = false;
  bridge.onFlow((flow) => {
    flowTold = true;
    // The brief lies over the main window only: on any other page it is closed, and is not there on the way back
    set({ flow, ...(flow?.screen.at !== 'project' ? { briefing: false } : {}) });
  });
  void bridge.flow().then((flow) => {
    if (!flowTold) set({ flow });
  });

  // The end of a run of undo or redo steps: the list is read again, and the run is over when it is shown
  const stepsDone = async (run: number): Promise<void> => {
    stepsDoneAt = ++asked;
    await readHistory().catch(() => undefined);
    if (stepping !== run) return;
    stepping = null;
    stepsDoneAt = null;
  };
  // Electron puts its own words before what the main process said: only the latter is for the user
  const said = (error: unknown): void => set({ refused: (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']*': (Error: )?/, '') });

  // The same for the AI's work
  let agentTold = false;
  // A stage that begins has a "before" to measure: the mix where it began
  const agentIs = (agent: AgentView | null): void => {
    const from = stageAtWork(view.agent)?.fromCheckpointId ?? null;
    set({ agent });
    if ((stageAtWork(agent)?.fromCheckpointId ?? null) !== from) measureAgain(false);
  };
  bridge.onAgent((agent) => {
    agentTold = true;
    agentIs(agent);
  });
  void bridge.agent().then((agent) => {
    if (!agentTold) agentIs(agent);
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
    select: (trackId) => {
      set({ selected: trackId });
      measureAgain(false);
    },
    // What goes wrong in the main process on the way is said, as a refusal of the engine's is
    act: (action) => void bridge.act(action).catch(said),
    menu: (at) => void bridge.menu(at).catch(said),
    dropped: (files) => void bridge.dropped(files).catch(said),
    agentAct: (action) => void bridge.agentAct(action).catch(said),
    sounds: () => bridge.sounds().catch(() => []),
    brief: (open) => set({ briefing: open }),
    note: (words) => set({ note: { n: (view.note?.n ?? 0) + 1, words } }),
    restartEngine: () => void bridge.restartEngine().catch(said),
    async undoTo(seq) {
      // One at a time, and the next only once the list shows what this one did: a second press on a list that is
      // not yet up to date would take back a step too many
      if (stepping !== null) return;
      const run = ++runs;
      stepping = run;
      try {
        // No more steps than there are to take back: the log may have gone on while this was on its way
        for (let left = historyKept; left > 0; left--) {
          // Already taken back, by a press before this one
          if (view.history?.find((entry) => entry.seq === seq)?.undone) return;
          const answer = await bridge.command('history.undo');
          set({ refused: answer.ok ? null : answer.refusal.message });
          if (!answer.ok || answer.value.seq <= seq) return;
        }
      } finally {
        await stepsDone(run);
      }
    },
    async redoTo(seq) {
      if (stepping !== null) return;
      const run = ++runs;
      stepping = run;
      try {
        for (let left = historyKept; left > 0; left--) {
          const answer = await bridge.command('history.redo');
          set({ refused: answer.ok ? null : answer.refusal.message });
          if (!answer.ok || answer.value.seq >= seq) return;
        }
      } finally {
        await stepsDone(run);
      }
    },
  };
}
