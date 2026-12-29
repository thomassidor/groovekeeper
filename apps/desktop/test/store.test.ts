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
  };

  const bridge: Bridge = {
    command: (name) => {
      engine.asked.push(name);
      // What the engine has at the moment of asking
      const value = name === 'transport.get' ? { ...engine.transport } : { detail: 'full', project: engine.project ? { ...engine.project } : undefined };
      const answer = (name === 'project.getState' && !engine.project ? { ok: false, refusal: { message: 'No project is open.', reason: 'NO_PROJECT', data: {} } } : { ok: true, value }) as Answer<never>;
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
    meter: (seconds: number) => onMeter({ seconds, peakDb: [-20, -20] }),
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
    expect(store.get()).toEqual({ engine: null, project: null, transport: null, meter: null });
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
