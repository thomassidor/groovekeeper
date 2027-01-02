// The window's store on a made-up bridge: what it shows when answers and events arrive in an order the engine
// did not send them in, and when the engine is another one than before.
import { describe, expect, test } from 'vitest';
import type { Analysis, EngineEvent, Job, LogEntry, Project, Transport } from '../../../packages/protocol/src/index.ts';
import type { EngineState } from '../src/engine-state.ts';
import type { AgentView, Answer, Bridge, FlowView } from '../src/window/bridge.ts';
import { follow } from '../src/window/store.ts';

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const ready = (pid: number, restarts = 0): EngineState => ({
  phase: 'ready', pid, device: 'clock (no sound card)', deviceProblem: null, restarts, lastOutageMs: null, projectFolder: '/music/Song', fell: [], message: null,
});

const standing = (playing: boolean, seconds = 0): Transport => ({ playing, seconds, beats: seconds * 2, lengthSeconds: 20, loop: null, listening: { solo: [], mute: [] }, comparing: null, warnings: [] });

function made() {
  let onState: (state: EngineState) => void = () => {};
  let onEvent: (event: EngineEvent) => void = () => {};
  let onMeter: Parameters<Bridge['onMeter']>[0] = () => {};
  let onLevels: Parameters<Bridge['onLevels']>[0] = () => {};
  let onFlow: Parameters<Bridge['onFlow']>[0] = () => {};
  let onAgent: Parameters<Bridge['onAgent']>[0] = () => {};
  const acted: unknown[] = [];
  // What the main process answers when it is asked which page is shown: held back until the test lets it go
  let flowAsked: (flow: FlowView) => void = () => {};
  const held: Array<() => void> = [];
  const engine = {
    project: { id: 'prj_1', revision: 1, name: 'Song', tracks: [] } as unknown as Project | null,
    /** What the engine answers when it is asked to measure: a job, "busy", or null for "there is nothing to measure". */
    measures: null as Job | 'busy' | null,
    transport: standing(false),
    /** While true, answers wait until the test lets them go. */
    holding: false,
    asked: [] as string[],
    /** The checkpoints analyze.mix was asked to measure the mix at. */
    askedAt: [] as string[],
    /** Commands the engine refuses, each with its words. */
    refuses: {} as Record<string, string>,
    /** The steps of its log that are in effect, and those that were taken back, each the latest last. */
    kept: [] as number[],
    back: [] as number[],
  };
  // The log as the engine lists it: newest first
  const listed = (): LogEntry[] =>
    [...engine.kept, ...engine.back]
      .sort((one, two) => two - one)
      .map((seq) => ({ seq, revision: seq, command: 'track.setVolume', source: 'agent', at: '', undone: engine.back.includes(seq), redoable: engine.back.includes(seq), ids: [] }));
  const answerTo = (name: string): unknown => {
    if (name === 'transport.get') return { ...engine.transport };
    if (name === 'history.list') return { entries: listed(), canUndo: engine.kept.length > 0, canRedo: engine.back.length > 0 };
    if (name === 'history.undo') {
      const seq = engine.kept.pop()!;
      engine.back.push(seq);
      return { revision: 0, seq };
    }
    if (name === 'history.redo') {
      const seq = engine.back.pop()!;
      engine.kept.push(seq);
      return { revision: 0, seq };
    }
    return { detail: 'full', project: engine.project ? { ...engine.project } : undefined };
  };

  const bridge: Bridge = {
    command: (name, params) => {
      engine.asked.push(name);
      const at = (params as { checkpointId?: string } | undefined)?.checkpointId;
      if (name === 'analyze.mix' && at) engine.askedAt.push(at);
      // What the engine has at the moment of asking
      if (name === 'history.undo' && !engine.kept.length) return Promise.resolve({ ok: false, refusal: { message: 'There is nothing to take back.', reason: 'NOTHING_TO_UNDO', data: {} } } as never);
      const value = answerTo(name);
      const answer = (name === 'project.getState' && !engine.project ? { ok: false, refusal: { message: 'No project is open.', reason: 'NO_PROJECT', data: {} } } : { ok: true, value }) as Answer<never>;
      if (engine.refuses[name]) return Promise.resolve({ ok: false, refusal: { message: engine.refuses[name], reason: 'BUSY', data: {} } } as never);
      if (name.startsWith('analyze.')) {
        if (engine.measures === null) return Promise.resolve({ ok: false, refusal: { message: 'There is nothing to measure.', reason: 'INVALID', data: {} } } as never);
        if (engine.measures === 'busy') return Promise.resolve({ ok: false, refusal: { message: 'A render is running.', reason: 'BUSY', data: {} } } as never);
        return Promise.resolve({ ok: true, value: { job: { ...engine.measures } } } as never);
      }
      if (name === 'job.status') return Promise.resolve({ ok: true, value: { job: { ...(engine.measures as Job) } } } as never);
      if (!engine.holding) return Promise.resolve(answer);
      return new Promise((resolve) => held.push(() => resolve(answer)));
    },
    engineState: () => Promise.resolve(ready(100)),
    restartEngine: () => Promise.resolve(),
    onEngineState: (listener) => void (onState = listener),
    onEvent: (listener) => void (onEvent = listener),
    onMeter: (listener) => void (onMeter = listener),
    onLevels: (listener) => void (onLevels = listener),
    menu: async () => {},
    windowWidth: async () => 1280,
    flow: () => new Promise<FlowView>((resolve) => void (flowAsked = resolve)),
    act: (action) => {
      acted.push(action);
      return Promise.resolve();
    },
    onFlow: (listener) => void (onFlow = listener),
    dropped: () => Promise.resolve(),
    // The AI's work is not this file's: never asked for, and told only where a test tells it
    agent: () => new Promise(() => {}),
    agentAct: () => Promise.resolve(),
    onAgent: (listener) => void (onAgent = listener),
    sounds: async () => [],
  };

  return {
    bridge,
    engine,
    state: (state: EngineState) => onState(state),
    acted,
    flow: (flow: FlowView) => onFlow(flow),
    agent: (agent: AgentView) => onAgent(agent),
    flowAnswer: (flow: FlowView) => flowAsked(flow),
    event: (event: EngineEvent) => onEvent(event),
    meter: (seconds: number, peakDb: [number, number] = [-20, -20]) => onMeter({ seconds, peakDb }),
    levels: (peakDb: number[], bandsDb: number[][] = peakDb.map(() => []), correlation: number | null = null) => onLevels({ peakDb, bandsDb, correlation }),
    async release() {
      while (held.length) held.shift()!();
      await tick();
    },
  };
}

describe('the window\'s store', () => {
  test('it starts with what the engine has', async () => {
    const m = made();
    const store = follow(m.bridge);
    expect(store.get()).toEqual({ engine: null, project: null, transport: null, meter: null, levels: null, peakDb: null, refused: null, selected: null, history: null, compareProgress: null, flow: null, agent: null, briefing: false, note: null, historyCut: false, measured: { mix: null, track: null, mixAt: null }, measuring: false });
    await tick();
    expect(store.get().engine).toMatchObject({ phase: 'ready', pid: 100 });
    expect(store.get().project).toMatchObject({ name: 'Song', revision: 1 });
    expect(store.get().transport).toEqual(standing(false));
  });

  test('whoever listens is told of each change, until they stop listening', async () => {
    const m = made();
    const store = follow(m.bridge);
    await tick();
    let told = 0;
    const stop = store.subscribe(() => told++);
    m.event({ name: 'transport.changed', params: { transport: standing(true) } });
    expect(told).toBe(1);
    stop();
    m.event({ name: 'transport.changed', params: { transport: standing(false) } });
    expect(told).toBe(1);
  });

  test('an answer about playback that an event overtook is not believed', async () => {
    const m = made();
    const store = follow(m.bridge);
    await tick();

    // The project changes, so the store asks where playback stands. The engine answers "stopped". Then playback
    // starts, and that news arrives first.
    m.engine.holding = true;
    m.event({ name: 'project.changed', params: { fromRevision: 1, revision: 2, patch: [{ op: 'replace', path: '/revision', value: 2 }] } });
    m.engine.transport = standing(true, 0.1);
    m.event({ name: 'transport.changed', params: { transport: standing(true, 0.1) } });
    expect(store.get().transport!.playing).toBe(true);

    m.engine.holding = false;
    await m.release(); // the old answer, "stopped", arrives now
    await tick();
    expect(store.get().transport!.playing).toBe(true);
    expect(store.get().project!.revision).toBe(2);
  });

  test('the place follows the meter while it plays, and the meter is forgotten when playback stops', async () => {
    const m = made();
    const store = follow(m.bridge);
    await tick();
    m.event({ name: 'transport.changed', params: { transport: standing(true) } });
    m.meter(1.25);
    expect(store.get().meter).toEqual({ seconds: 1.25, peakDb: [-20, -20] });
    m.event({ name: 'transport.changed', params: { transport: standing(false, 1.3) } });
    expect(store.get().meter).toBeNull();
    expect(store.get().transport!.seconds).toBe(1.3);
  });

  test('each track\'s level follows the engine while it plays, is let down a little a frame, and is forgotten at the stop', async () => {
    const m = made();
    const store = follow(m.bridge);
    await tick();
    // Nothing plays: a frame that comes late is not shown
    m.levels([-10, -20]);
    expect(store.get().levels).toBeNull();

    m.event({ name: 'transport.changed', params: { transport: standing(true) } });
    m.levels([-10, -20], [[-30, -40], [-50, -60]]);
    expect(store.get().levels).toEqual({ peakDb: [-10, -20], bandsDb: [[-30, -40], [-50, -60]], correlation: null });
    // Up at once; down 3 dB a frame at most, and a band 2 dB
    m.levels([-4, -100], [[-100, -35], [-50, -100]], 1);
    expect(store.get().levels).toEqual({ peakDb: [-4, -23], bandsDb: [[-32, -35], [-50, -62]], correlation: 1 });
    // How alike the sides are moves a fifth of the way a frame; with nothing to compare there is no number
    m.levels([-4, -100], [[-100, -35], [-50, -100]], 0);
    expect(store.get().levels?.correlation).toBeCloseTo(0.8, 6);
    m.levels([-4, -100], [[-100, -35], [-50, -100]], null);
    expect(store.get().levels?.correlation).toBeNull();
    // Another number of tracks is another project's frame: as it comes
    m.levels([-100], [[]], 0.3);
    expect(store.get().levels).toEqual({ peakDb: [-100], bandsDb: [[]], correlation: 0.3 });

    m.event({ name: 'transport.changed', params: { transport: standing(false, 1) } });
    expect(store.get().levels).toBeNull();
  });

  test('a note for the AI is handed on with a count: the same words twice are two notes', async () => {
    const m = made();
    const store = follow(m.bridge);
    await tick();
    expect(store.get().note).toBeNull();
    store.note('At bar 3 (0:04): louder');
    expect(store.get().note).toEqual({ n: 1, words: 'At bar 3 (0:04): louder' });
    store.note('At bar 3 (0:04): louder');
    expect(store.get().note).toEqual({ n: 2, words: 'At bar 3 (0:04): louder' });
  });

  test('the highest level is kept from the start of playback until the next start', async () => {
    const m = made();
    const store = follow(m.bridge);
    await tick();
    expect(store.get().peakDb).toBeNull();

    m.event({ name: 'transport.changed', params: { transport: standing(true) } });
    m.meter(0.1, [-12, -30]);
    m.meter(0.2, [-20, -6.5]);
    m.meter(0.3, [-40, -40]);
    expect(store.get().peakDb).toBe(-6.5);

    // News of playback that goes on is not a new start
    m.event({ name: 'transport.changed', params: { transport: standing(true, 0.3) } });
    expect(store.get().peakDb).toBe(-6.5);

    // After the stop it stays to be read
    m.event({ name: 'transport.changed', params: { transport: standing(false, 0.4) } });
    expect(store.get().peakDb).toBe(-6.5);

    m.event({ name: 'transport.changed', params: { transport: standing(true, 0.4) } });
    expect(store.get().peakDb).toBeNull();
    m.meter(0.5, [-18, -18]);
    expect(store.get().peakDb).toBe(-18);
  });

  test('a refusal of what the user asked for is kept to be shown, until it is put away or something goes through', async () => {
    const m = made();
    const store = follow(m.bridge);
    await tick();
    m.engine.refuses['transport.play'] = 'A render is running. Wait for it, or cancel it.';

    const refused = await store.command('transport.play');
    expect(refused.ok).toBe(false);
    expect(store.get().refused).toBe('A render is running. Wait for it, or cancel it.');
    store.dismiss();
    expect(store.get().refused).toBeNull();

    await store.command('transport.play');
    expect(store.get().refused).not.toBeNull();
    const done = await store.command('transport.stop');
    expect(done.ok).toBe(true);
    expect(store.get().refused).toBeNull();
    expect(m.engine.asked.slice(-3)).toEqual(['transport.play', 'transport.play', 'transport.stop']);
  });

  test('what the window asks by itself is not said when it is refused: nobody pressed anything', async () => {
    const m = made();
    const store = follow(m.bridge);
    await tick();
    m.engine.refuses['asset.getPeaks'] = 'Can\'t read it as audio.';

    const answer = await store.ask('asset.getPeaks', { assetId: 'ast_0123456789ab' });
    expect(answer.ok).toBe(false);
    expect(store.get().refused).toBeNull();
    // And it does not put away a refusal that is being shown
    m.engine.refuses['transport.play'] = 'A render is running.';
    await store.command('transport.play');
    await store.ask('transport.get');
    expect(store.get().refused).toBe('A render is running.');
  });

  test('a picked track stays picked until another is, or none, or it is no longer there', async () => {
    const m = made();
    m.engine.project = { id: 'prj_1', revision: 1, name: 'Song', tracks: [{ id: 'trk_a', kind: 'audio', clips: [] }, { id: 'trk_b', kind: 'audio', clips: [] }] } as unknown as Project;
    const store = follow(m.bridge);
    await tick();
    expect(store.get().selected).toBeNull();

    store.select('trk_a');
    expect(store.get().selected).toBe('trk_a');
    store.select('trk_b');
    expect(store.get().selected).toBe('trk_b');
    // A change elsewhere in the project leaves it picked
    m.event({ name: 'project.changed', params: { fromRevision: 1, revision: 2, patch: [{ op: 'replace', path: '/revision', value: 2 }] } });
    await tick();
    expect(store.get().selected).toBe('trk_b');
    // The track is deleted: nothing is picked
    m.event({ name: 'project.changed', params: { fromRevision: 2, revision: 3, patch: [{ op: 'remove', path: '/tracks/1' }, { op: 'replace', path: '/revision', value: 3 }] } });
    await tick();
    expect(store.get().project!.tracks).toHaveLength(1);
    expect(store.get().selected).toBeNull();

    store.select('trk_a');
    store.select(null);
    expect(store.get().selected).toBeNull();
  });

  test('while the engine is away the project stays; from a new engine everything is fetched anew', async () => {
    const m = made();
    const store = follow(m.bridge);
    await tick();
    const before = store.get().project;

    m.state({ ...ready(100), phase: 'restarting', pid: null, message: 'The engine stopped. Starting it again.' });
    expect(store.get().engine!.phase).toBe('restarting');
    expect(store.get().project).toBe(before);
    const asked = m.engine.asked.length;

    // The new engine has the project as its log left it
    m.engine.project = { id: 'prj_1', revision: 5, name: 'Song', tracks: [] } as unknown as Project;
    m.engine.transport = standing(false);
    m.state(ready(200, 1));
    await tick();
    expect(store.get().project!.revision).toBe(5);
    // The project, where playback stands, and the log
    const fetched = m.engine.asked.slice(asked);
    expect(fetched.filter((name) => name !== 'history.list')).toEqual(['project.getState', 'transport.get']);
    expect(fetched).toContain('history.list');

    // The same engine saying "ready" again is no reason to fetch
    m.state(ready(200, 1));
    await tick();
    expect(m.engine.asked.slice(asked)).toHaveLength(fetched.length);
  });

  test('the log is read at the start and after every change, one question at a time', async () => {
    const m = made();
    m.engine.kept = [2, 3];
    const store = follow(m.bridge);
    await tick();
    expect(store.get().history!.map((entry) => entry.seq)).toEqual([3, 2]);

    // Five changes while the first question is still out: one more question, not five
    m.engine.holding = true;
    const asked = m.engine.asked.length;
    for (let revision = 2; revision <= 6; revision++) {
      m.engine.kept.push(revision + 2);
      m.event({ name: 'project.changed', params: { fromRevision: revision - 1, revision, patch: [{ op: 'replace', path: '/revision', value: revision }] } });
    }
    await m.release();
    m.engine.holding = false;
    await m.release();
    await tick();
    expect(store.get().project!.revision).toBe(6);
    expect(store.get().history!.map((entry) => entry.seq)).toEqual([8, 7, 6, 5, 4, 3, 2]);
    expect(m.engine.asked.slice(asked).filter((name) => name === 'history.list').length).toBeLessThanOrEqual(2);
  });

  test('undo to a step takes back that step and all after it, the latest first; redo brings them forward again', async () => {
    const m = made();
    m.engine.kept = [2, 3, 4, 5];
    const store = follow(m.bridge);
    await tick();

    await store.undoTo(3);
    expect(m.engine.kept).toEqual([2]);
    expect(m.engine.back).toEqual([5, 4, 3]);
    expect(store.get().refused).toBeNull();

    // What was taken back last comes forward first
    await store.redoTo(4);
    expect(m.engine.kept).toEqual([2, 3, 4]);
    expect(m.engine.back).toEqual([5]);

    await store.undoTo(4);
    expect(m.engine.kept).toEqual([2, 3]);
  });

  test('a second press while steps are being taken back does nothing: no step too many is taken back', async () => {
    const m = made();
    m.engine.kept = [2, 3, 4, 5];
    const store = follow(m.bridge);
    await tick();

    // Two presses on "Undo" of the newest step, the second before the first is through
    const first = store.undoTo(5);
    const second = store.undoTo(5);
    await Promise.all([first, second]);
    expect(m.engine.kept).toEqual([2, 3, 4]);
    expect(m.engine.asked.filter((name) => name === 'history.undo')).toHaveLength(1);

    // A redo pressed where the undo was, while an undo to an older step is on its way, does not run beside it
    const back = store.undoTo(3);
    const forward = store.redoTo(5);
    await Promise.all([back, forward]);
    expect(m.engine.kept).toEqual([2]);
    expect(m.engine.asked.filter((name) => name === 'history.redo')).toHaveLength(0);

    // Once it is through, the list is as the log is, and a press on a step that is taken back already takes back nothing
    expect(store.get().history!.filter((entry) => entry.undone).map((entry) => entry.seq)).toEqual([5, 4, 3]);
    await store.undoTo(3);
    expect(m.engine.kept).toEqual([2]);
    await store.redoTo(4);
    expect(m.engine.kept).toEqual([2, 3, 4]);
  });

  test('a press on what the list shows after an undo is never one that does nothing', async () => {
    const m = made();
    m.engine.kept = [2, 3, 4, 5];
    const store = follow(m.bridge);
    await tick();

    // Pressed at the very moment the list shows the step as taken back. The engine tells of the change before it
    // answers the undo, as it does: the list is asked for once before the run is over, and once after
    const changed = (revision: number): void => m.event({ name: 'project.changed', params: { fromRevision: revision - 1, revision, patch: [{ op: 'replace', path: '/revision', value: revision }] } });
    let pressed: Promise<void> | null = null;
    store.subscribe(() => {
      if (pressed || !store.get().history?.find((entry) => entry.seq === 5)?.undone) return;
      pressed = store.redoTo(5);
    });
    const back = store.undoTo(5);
    changed(2);
    await back;
    await pressed;
    await tick();
    expect(pressed).not.toBeNull();
    expect(m.engine.asked.filter((name) => name === 'history.redo')).toHaveLength(1);
    expect(m.engine.kept).toEqual([2, 3, 4, 5]);
    expect(store.get().history!.some((entry) => entry.undone)).toBe(false);
  });

  test('while steps are being taken back the list stays as it was, and then shows them all at once', async () => {
    const m = made();
    m.engine.kept = [2, 3, 4, 5];
    const store = follow(m.bridge);
    await tick();
    const changed = (revision: number): void => m.event({ name: 'project.changed', params: { fromRevision: revision - 1, revision, patch: [{ op: 'replace', path: '/revision', value: revision }] } });

    const seen: number[][] = [];
    store.subscribe(() => {
      const back = store.get().history!.filter((entry) => entry.undone).map((entry) => entry.seq);
      if (JSON.stringify(back) !== JSON.stringify(seen.at(-1))) seen.push(back);
    });
    m.engine.holding = true;
    const run = store.undoTo(3);
    for (let revision = 2; revision <= 4; revision++) {
      changed(revision);
      await m.release();
    }
    m.engine.holding = false;
    await m.release();
    await run;
    await tick();
    expect(m.engine.kept).toEqual([2]);
    // Never a part of the run: as before it, then all of it
    expect(seen).toEqual([[], [5, 4, 3]]);
  });

  test('an undo that the engine refuses ends it, and is said', async () => {
    const m = made();
    m.engine.kept = [4, 5];
    const store = follow(m.bridge);
    await tick();
    // The step asked for is no longer in the log's reach: the engine runs out of steps to take back
    await store.undoTo(2);
    expect(m.engine.kept).toEqual([]);
    expect(store.get().refused).toBe('There is nothing to take back.');
    expect(m.engine.asked.filter((name) => name === 'history.undo')).toHaveLength(3);
  });

  test('how far the two versions of a comparison are', async () => {
    const m = made();
    const store = follow(m.bridge);
    await tick();
    const job: Job = { id: 'job_1', kind: 'compare', stage: 'running', progress: 0.4, revision: 1, warnings: [] };
    m.event({ name: 'job.progress', params: { job } });
    expect(store.get().compareProgress).toBe(0.4);
    // Another kind of job is not it
    m.event({ name: 'job.progress', params: { job: { ...job, kind: 'render', progress: 0.9 } } });
    expect(store.get().compareProgress).toBe(0.4);
    m.event({ name: 'job.progress', params: { job: { ...job, stage: 'done', progress: 1 } } });
    expect(store.get().compareProgress).toBeNull();
  });

  // A song with something on it, and an engine that measures at once
  const analysis = (lufs: number): Analysis => ({ of: 'mix', loudness: { integratedLufs: lufs }, peaks: { trueDb: -1 }, spectrum: [], bandsHz: [] }) as unknown as Analysis;
  const measuredJob = (revision: number, lufs: number, stage: Job['stage'] = 'done'): Job =>
    ({ id: `job_${revision}_${stage}`, kind: 'analyze', stage, progress: stage === 'done' ? 1 : 0, revision, warnings: [], ...(stage === 'done' ? { analysis: analysis(lufs) } : {}) }) as Job;
  const withClips = (revision: number): Project =>
    ({ id: 'prj_1', revision, name: 'Song', tracks: [{ id: 'trk_voice', kind: 'audio', clips: [{}] }, { id: 'trk_master', kind: 'master', clips: [] }] }) as unknown as Project;
  const quick = { measureAfterMs: 30, retryMs: 30 };
  const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  test('the mix is measured a moment after the project stands, and the picked track after that', async () => {
    const m = made();
    m.engine.project = withClips(1);
    m.engine.measures = measuredJob(1, -14.2);
    const store = follow(m.bridge, quick);
    await tick();
    // Wanted at once, asked for when the project has stood for a moment
    expect(store.get().measuring).toBe(true);
    expect(m.engine.asked.filter((name) => name.startsWith('analyze.'))).toEqual([]);
    await wait(80);
    // (On a slow machine the answer can be a moment behind the clock: waited for, and not for long)
    for (let waited = 0; waited < 2000 && store.get().measuring; waited += 10) await wait(10);
    expect(m.engine.asked.filter((name) => name.startsWith('analyze.'))).toEqual(['analyze.mix']);
    expect(store.get().measured.mix).toMatchObject({ revision: 1, analysis: { loudness: { integratedLufs: -14.2 } } });
    expect(store.get().measuring).toBe(false);

    // A picked track: after its devices, then before them
    store.select('trk_voice');
    await wait(40);
    expect(m.engine.asked.filter((name) => name.startsWith('analyze.'))).toEqual(['analyze.mix', 'analyze.track', 'analyze.track']);
    expect(store.get().measured.track).toMatchObject({ trackId: 'trk_voice', revision: 1, beforeRevision: 1 });
    expect(store.get().measuring).toBe(false);

    // After a change, again: what was measured stays to be seen until the new is there
    m.engine.measures = measuredJob(2, -12);
    m.event({ name: 'project.changed', params: { fromRevision: 1, revision: 2, patch: [{ op: 'replace', path: '/revision', value: 2 }] } });
    await tick();
    expect(store.get().measuring).toBe(true);
    expect(store.get().measured.mix!.revision).toBe(1);
    await wait(120);
    expect(store.get().measured.mix).toMatchObject({ revision: 2, analysis: { loudness: { integratedLufs: -12 } } });
    expect(store.get().measured.track).toMatchObject({ revision: 2, beforeRevision: 2 });
    expect(store.get().measuring).toBe(false);
  });

  test('while the AI is at a stage, the mix where that stage began is measured too, once', async () => {
    const m = made();
    m.engine.project = withClips(1);
    m.engine.measures = measuredJob(1, -14.2);
    const store = follow(m.bridge, quick);
    await wait(80);
    expect(store.get().measured.mixAt).toBeNull();
    expect(m.engine.askedAt).toEqual([]);

    // The Arrange stage begins, from a checkpoint
    const stages = (status: string, from: string | null): AgentView => ({ stages: [{ status: 'done', fromCheckpointId: 'chk_prepare' }, { status, fromCheckpointId: from }], working: null, running: null }) as unknown as AgentView;
    m.agent(stages('running', 'chk_arrange'));
    await wait(40);
    expect(m.engine.askedAt).toEqual(['chk_arrange']);
    expect(store.get().measured.mixAt).toMatchObject({ checkpointId: 'chk_arrange', analysis: { loudness: { integratedLufs: -14.2 } } });
    expect(store.get().measuring).toBe(false);

    // The AI changes the song: the mix is measured again, the checkpoint's is not
    m.engine.measures = measuredJob(2, -12);
    m.event({ name: 'project.changed', params: { fromRevision: 1, revision: 2, patch: [{ op: 'replace', path: '/revision', value: 2 }] } });
    await wait(120);
    expect(store.get().measured.mix!.revision).toBe(2);
    // It is done and waits for the user: still the same "before"
    m.agent(stages('waiting', 'chk_arrange'));
    await wait(40);
    expect(m.engine.askedAt).toEqual(['chk_arrange']);
    expect(store.get().measured.mixAt!.checkpointId).toBe('chk_arrange');

    // Approved: nothing more is asked
    m.agent(stages('done', 'chk_arrange'));
    await wait(40);
    expect(m.engine.askedAt).toEqual(['chk_arrange']);
  });

  test('a busy engine is asked again; what it will not measure is left until the project changes', async () => {
    const m = made();
    m.engine.project = withClips(1);
    m.engine.measures = 'busy';
    const store = follow(m.bridge, quick);
    await wait(150);
    const asked = m.engine.asked.filter((name) => name === 'analyze.mix').length;
    expect(asked).toBeGreaterThan(1);
    expect(store.get().measuring).toBe(true);
    // Nobody pressed anything: it is not said
    expect(store.get().refused).toBeNull();

    m.engine.measures = null;
    await wait(100);
    const then = m.engine.asked.filter((name) => name === 'analyze.mix').length;
    expect(store.get().measuring).toBe(false);
    await wait(100);
    expect(m.engine.asked.filter((name) => name === 'analyze.mix')).toHaveLength(then);

    m.engine.measures = measuredJob(2, -9);
    m.event({ name: 'project.changed', params: { fromRevision: 1, revision: 2, patch: [{ op: 'replace', path: '/revision', value: 2 }] } });
    await wait(100);
    expect(store.get().measured.mix?.revision).toBe(2);
  });

  test('a measurement that runs is waited for, and its end is news: also when the news comes before the answer', async () => {
    const m = made();
    m.engine.project = withClips(1);
    m.engine.measures = measuredJob(1, -20, 'running');
    const store = follow(m.bridge, quick);
    await wait(80);
    expect(store.get().measured.mix).toBeNull();
    expect(store.get().measuring).toBe(true);
    m.event({ name: 'job.progress', params: { job: { ...measuredJob(1, -20), id: 'job_1_running' } } });
    await tick();
    expect(store.get().measured.mix).toMatchObject({ revision: 1, analysis: { loudness: { integratedLufs: -20 } } });

    // The news first, then the answer to the command that started it
    m.engine.holding = true;
    m.engine.measures = measuredJob(2, -18, 'running');
    m.event({ name: 'project.changed', params: { fromRevision: 1, revision: 2, patch: [{ op: 'replace', path: '/revision', value: 2 }] } });
    await wait(80);
    m.event({ name: 'job.progress', params: { job: { ...measuredJob(2, -18), id: 'job_2_running' } } });
    await m.release();
    await wait(40);
    await m.release();
    expect(store.get().measured.mix).toMatchObject({ revision: 2, analysis: { loudness: { integratedLufs: -18 } } });

    // A measurement that gave way is asked for again
    m.engine.holding = false;
    m.engine.measures = measuredJob(3, -16, 'running');
    m.event({ name: 'project.changed', params: { fromRevision: 2, revision: 3, patch: [{ op: 'replace', path: '/revision', value: 3 }] } });
    await wait(80);
    m.engine.measures = measuredJob(3, -16);
    m.event({ name: 'job.progress', params: { job: { ...measuredJob(3, -16, 'cancelled'), id: 'job_3_running' } } });
    await wait(100);
    expect(store.get().measured.mix).toMatchObject({ revision: 3, analysis: { loudness: { integratedLufs: -16 } } });
  });

  test('another project: nothing that was measured is of it', async () => {
    const m = made();
    m.engine.project = withClips(1);
    m.engine.measures = measuredJob(1, -14);
    const store = follow(m.bridge, quick);
    await wait(80);
    expect(store.get().measured.mix).not.toBeNull();
    m.engine.project = { ...withClips(1), id: 'prj_2' } as Project;
    m.engine.measures = null;
    m.event({ name: 'project.opened', params: { summary: {} } } as unknown as EngineEvent);
    await wait(100);
    expect(store.get().project?.id).toBe('prj_2');
    expect(store.get().measured.mix).toBeNull();
  });

  test('without a project there is none, and no playback', async () => {
    const m = made();
    m.engine.project = null;
    const store = follow(m.bridge);
    await tick();
    expect(store.get().project).toBeNull();
    expect(store.get().engine!.phase).toBe('ready');
  });

  test('what goes wrong in the main process with a press is said, in its own words', async () => {
    const m = made();
    m.bridge.agentAct = () => Promise.reject(new Error("Error invoking remote method 'gk:agent-act': Error: There is no checkpoint to go back to."));
    m.bridge.act = () => Promise.reject(new Error('The folder is gone.'));
    const store = follow(m.bridge);
    await tick();
    store.agentAct({ do: 'back', stage: 'mix' });
    await tick();
    expect(store.get().refused).toBe('There is no checkpoint to go back to.');
    store.dismiss();
    store.act({ do: 'export' });
    await tick();
    expect(store.get().refused).toBe('The folder is gone.');
  });

  test('another project: the highest level and the clip mark of the one before are not shown for it', async () => {
    const m = made();
    const store = follow(m.bridge);
    await tick();
    m.event({ name: 'transport.changed', params: { transport: standing(true) } });
    m.meter(1, [0.4, -3]);
    m.event({ name: 'transport.changed', params: { transport: standing(false) } });
    expect(store.get().peakDb).toBe(0.4);

    m.engine.project = { id: 'prj_2', revision: 1, name: 'Other', tracks: [] } as unknown as Project;
    m.event({ name: 'project.opened', params: { project: m.engine.project } } as unknown as EngineEvent);
    await tick();
    expect(store.get().project!.name).toBe('Other');
    expect(store.get().peakDb).toBeNull();
    expect(store.get().meter).toBeNull();
  });

  // Which page is shown comes from the main process, asked for once and told from then on
  test('the page that is shown: what is told goes before an answer that it overtook, and a press is passed on', async () => {
    const page = (at: 'welcome' | 'project', problem: string | null = null): FlowView => ({ screen: { at }, recent: [], problem, roles: [], open: null });

    const first = made();
    const store = follow(first.bridge);
    expect(store.get().flow).toBeNull();
    first.flowAnswer(page('welcome'));
    await tick();
    expect(store.get().flow).toEqual(page('welcome'));
    first.flow(page('project'));
    expect(store.get().flow!.screen).toEqual({ at: 'project' });
    store.act({ do: 'export' });
    store.act({ do: 'role', row: 2, role: 'bass' });
    expect(first.acted).toEqual([{ do: 'export' }, { do: 'role', row: 2, role: 'bass' }]);

    // The brief lies over the main window: on another page it is closed, and stays closed on the way back
    store.brief(true);
    expect(store.get().briefing).toBe(true);
    first.flow(page('welcome'));
    expect(store.get().briefing).toBe(false);
    first.flow(page('project'));
    expect(store.get().briefing).toBe(false);

    // News first, the answer to the first question after it: the answer is old
    const second = made();
    const other = follow(second.bridge);
    second.flow(page('project'));
    second.flowAnswer(page('welcome', 'old news'));
    await tick();
    expect(other.get().flow).toEqual(page('project'));
  });
});
