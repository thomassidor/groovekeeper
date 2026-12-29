// The supervisor with the real engine program, under Node: no Electron needed for this part.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, afterAll, describe, expect, test } from 'vitest';
import type { EngineEvent, Meta } from '../../../packages/protocol/src/index.ts';
import { writeTone } from '../../../packages/protocol/test/tone.ts';
import { EngineSupervisor, type EngineState } from '../src/engine-supervisor.ts';
import { engineProgram } from './find-engine.ts';

const user: Meta = { source: 'user' };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, test: () => boolean, timeoutMs = 15000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!test()) {
    if (Date.now() > end) throw new Error(`Waited ${timeoutMs} ms for: ${what}`);
    await sleep(20);
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe.skipIf(!engineProgram)('the engine supervisor', () => {
  let folder: string;
  let tone: string;
  let supervisor: EngineSupervisor | null = null;
  let states: EngineState[] = [];
  let events: EngineEvent[] = [];
  let onState: ((state: EngineState) => void) | null = null;
  let projects = 0;

  // A project with one track and three seconds of tone on it, made through the supervisor
  const song = async (s: EngineSupervisor): Promise<{ folder: string; trackId: string }> => {
    const made = join(folder, `Song ${++projects}`);
    await s.command('project.create', { meta: user, folder: made, name: 'Song' });
    const { asset } = await s.command('asset.import', { meta: user, path: tone });
    const { track } = await s.command('track.create', { meta: user, kind: 'audio', name: 'Tone' });
    await s.command('clip.add', { meta: user, trackId: track.id, assetId: asset.id, at: { beats: 0 } });
    return { folder: made, trackId: track.id };
  };

  const make = (options: { maxOutagesPerMinute?: number } = {}): EngineSupervisor => {
    states = [];
    events = [];
    onState = null;
    supervisor = new EngineSupervisor({
      program: engineProgram!,
      device: 'clock',
      onState: (state) => {
        states.push(state);
        onState?.(state);
      },
      onEvent: (event) => events.push(event),
      ...options,
    });
    return supervisor;
  };

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'gk-supervisor-'));
    tone = join(folder, 'tone.wav');
    writeTone(tone, 3);
  });

  afterEach(async () => {
    await supervisor?.shutdown();
    supervisor = null;
  });

  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  test('starts the engine and says so', async () => {
    const s = make();
    expect(s.state.phase).toBe('stopped');
    await s.start();
    expect(s.state).toMatchObject({ phase: 'ready', device: 'clock (no sound card)', restarts: 0, lastOutageMs: null, projectFolder: null });
    expect(alive(s.state.pid!)).toBe(true);
    expect(states.map((state) => state.phase)).toEqual(['starting', 'ready']);
  });

  test('commands go to the engine, and what the engine says comes back', async () => {
    const s = make();
    await s.start();
    const { folder: made, trackId } = await song(s);
    expect(s.state.projectFolder).toBe(made);
    expect(events.map((event) => event.name)).toEqual(['project.opened', 'project.changed', 'project.changed', 'project.changed']);

    await expect(s.command('track.setVolume', { meta: user, trackId, volumeDb: 40 })).rejects.toMatchObject({ reason: 'INVALID', data: { at: '/volumeDb' } });
    expect(s.state.phase).toBe('ready'); // a refused command is no outage
  });

  test('a killed engine comes back within 10 seconds, with the project open again as it was', async () => {
    const s = make();
    await s.start();
    const { folder: made, trackId } = await song(s);
    await s.command('track.setVolume', { meta: user, trackId, volumeDb: -7 });
    const before = (await s.command('project.getState', { meta: user, detail: 'full' })).project!;
    await s.command('transport.play', { meta: user });
    await sleep(300);
    expect((await s.command('transport.get', { meta: user })).playing).toBe(true);

    // While it is away, a call fails with the reason. The call is made the moment the supervisor says the engine is
    // away: the engine can be back within 20 ms, sooner than a test that looks now and then would notice.
    let whileAway: Promise<unknown> | null = null;
    onState = (state) => {
      if (state.phase === 'restarting' && !whileAway) {
        whileAway = s.command('transport.play', { meta: user });
        whileAway.catch(() => {}); // looked at below
      }
    };

    const first = s.state.pid!;
    process.kill(first);
    await until('the supervisor to notice', () => whileAway !== null);
    await expect(whileAway!).rejects.toThrow('starting again');

    await until('the engine to be ready again', () => s.state.phase === 'ready');
    expect(s.state.pid).not.toBe(first);
    expect(alive(first)).toBe(false);
    expect(s.state.restarts).toBe(1);
    expect(s.state.lastOutageMs).toBeLessThan(10_000); // SPEC section 7's target for coming back
    expect(s.state.projectFolder).toBe(made);
    expect(s.state.message).toBeNull();

    // the project is there again with every confirmed change, nothing plays by itself, and play works
    expect((await s.command('project.getState', { meta: user, detail: 'full' })).project).toEqual(before);
    expect(await s.command('transport.get', { meta: user })).toMatchObject({ lengthSeconds: 3, playing: false });
    await s.command('transport.play', { meta: user, at: { seconds: 0.5 } });
    await sleep(500);
    const position = await s.command('transport.get', { meta: user });
    expect(position.playing).toBe(true);
    expect(position.seconds).toBeGreaterThan(0.5);
    expect(states.map((state) => state.phase)).toContain('restarting');
  });

  test('a project that is gone when the engine comes back does not keep the engine away', async () => {
    const s = make();
    await s.start();
    const { folder: made } = await song(s);
    const pid = s.state.pid!;
    process.kill(pid);
    // Windows lets go of the project's files only when the engine's process is gone
    await until('the engine process to be gone', () => !alive(pid), 5000);
    rmSync(made, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });

    await until('a new engine', () => s.state.phase === 'ready' && s.state.pid !== pid);
    expect(s.state.projectFolder).toBeNull();
    expect(s.state.message).toContain('could not be opened again');
    await expect(s.command('project.getState', { meta: user })).rejects.toMatchObject({ reason: 'NO_PROJECT' });
  });

  test('it comes back a second time too', async () => {
    const s = make();
    await s.start();
    for (const expected of [1, 2]) {
      const pid = s.state.pid!;
      process.kill(pid);
      await until('a new engine', () => s.state.phase === 'ready' && s.state.pid !== pid);
      expect(s.state.restarts).toBe(expected);
    }
  });

  test('an engine that keeps dying is not started for ever', async () => {
    const s = make({ maxOutagesPerMinute: 2 });
    await s.start();
    for (let round = 0; round < 3; round++) {
      const pid = s.state.pid;
      if (s.state.phase === 'failed' || pid === null) break;
      process.kill(pid);
      await until('the next phase', () => s.state.pid !== pid && (s.state.phase === 'ready' || s.state.phase === 'failed'));
    }
    expect(s.state.phase).toBe('failed');
    expect(s.state.message).toContain('keeps stopping');
    await expect(s.command('transport.get', { meta: user })).rejects.toThrow('not running');
  });

  test('shutdown stops the engine and nothing starts it again', async () => {
    const s = make();
    await s.start();
    const pid = s.state.pid!;
    await s.shutdown();
    expect(s.state.phase).toBe('stopped');
    await until('the engine process to be gone', () => !alive(pid), 5000);
    await sleep(500);
    expect(s.state.phase).toBe('stopped');
  });
});

describe('the engine supervisor without an engine', () => {
  test('says why it could not start', async () => {
    const states: EngineState[] = [];
    const s = new EngineSupervisor({ program: join(tmpdir(), 'no-such-engine-program'), device: 'clock', onState: (state) => states.push(state) });
    await expect(s.start()).rejects.toThrow('could not be started');
    expect(s.state.phase).toBe('failed');
    expect(s.state.message).toContain('could not be started');
    await expect(s.command('transport.get', { meta: { source: 'user' } })).rejects.toThrow('not running');
  });
});
