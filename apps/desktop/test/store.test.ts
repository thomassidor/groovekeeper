// The window's store on a made-up bridge: what it shows when answers and events arrive in an order the engine
// did not send them in, and when the engine is another one than before.
import { describe, expect, test } from 'vitest';
import type { EngineEvent, Project, Transport } from '../../../packages/protocol/src/index.ts';
import type { EngineState } from '../src/engine-state.ts';
import type { Answer, Bridge } from '../src/window/bridge.ts';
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
  const held: Array<() => void> = [];
  const engine = {
    project: { revision: 1, name: 'Song' } as unknown as Project | null,
    transport: standing(false),
    /** While true, answers wait until the test lets them go. */
    holding: false,
    asked: [] as string[],
    /** Commands the engine refuses, each with its words. */
    refuses: {} as Record<string, string>,
  };

  const bridge: Bridge = {
    command: (name) => {
      engine.asked.push(name);
      // What the engine has at the moment of asking
      const value = name === 'transport.get' ? { ...engine.transport } : { detail: 'full', project: engine.project ? { ...engine.project } : undefined };
      const answer = (name === 'project.getState' && !engine.project ? { ok: false, refusal: { message: 'No project is open.', reason: 'NO_PROJECT', data: {} } } : { ok: true, value }) as Answer<never>;
      if (engine.refuses[name]) return Promise.resolve({ ok: false, refusal: { message: engine.refuses[name], reason: 'BUSY', data: {} } } as never);
      if (!engine.holding) return Promise.resolve(answer);
      return new Promise((resolve) => held.push(() => resolve(answer)));
    },
    engineState: () => Promise.resolve(ready(100)),
    onEngineState: (listener) => void (onState = listener),
    onEvent: (listener) => void (onEvent = listener),
    onMeter: (listener) => void (onMeter = listener),
  };

  return {
    bridge,
    engine,
    state: (state: EngineState) => onState(state),
    event: (event: EngineEvent) => onEvent(event),
    meter: (seconds: number, peakDb: [number, number] = [-20, -20]) => onMeter({ seconds, peakDb }),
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
    expect(store.get()).toEqual({ engine: null, project: null, transport: null, meter: null, peakDb: null, refused: null, selected: null });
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
    m.engine.project = { revision: 1, name: 'Song', tracks: [{ id: 'trk_a' }, { id: 'trk_b' }] } as unknown as Project;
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
    m.engine.project = { revision: 5, name: 'Song' } as unknown as Project;
    m.engine.transport = standing(false);
    m.state(ready(200, 1));
    await tick();
    expect(store.get().project!.revision).toBe(5);
    expect(m.engine.asked.slice(asked)).toEqual(['project.getState', 'transport.get']);

    // The same engine saying "ready" again is no reason to fetch
    m.state(ready(200, 1));
    await tick();
    expect(m.engine.asked.slice(asked)).toHaveLength(2);
  });

  test('without a project there is none, and no playback', async () => {
    const m = made();
    m.engine.project = null;
    const store = follow(m.bridge);
    await tick();
    expect(store.get().project).toBeNull();
    expect(store.get().engine!.phase).toBe('ready');
  });
});
