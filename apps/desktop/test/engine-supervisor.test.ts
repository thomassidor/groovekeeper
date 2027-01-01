// The supervisor with the real engine program, under Node: no Electron needed for this part.
import { cpSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, afterAll, describe, expect, test } from 'vitest';
import type { EngineEvent, Meta, RunningEngine } from '../../../packages/protocol/src/index.ts';
import { EngineClient, readPluginMarks, pluginMarksFile, startEngine } from '../../../packages/protocol/src/index.ts';
import { testPluginFolder } from '../../../packages/protocol/test/find-engine.ts';
import { writeTone } from '../../../packages/protocol/test/tone.ts';
import { EngineSupervisor, type EngineState, type SupervisorOptions } from '../src/engine-supervisor.ts';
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

  const make = (options: Partial<SupervisorOptions> = {}): EngineSupervisor => {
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

  test('a project is let go of: a new engine without it, which is not an outage, and no project after a fall either', async () => {
    const s = make();
    await s.start();
    await song(s);
    const first = s.state.pid!;

    await s.withoutProject();
    expect(s.state).toMatchObject({ phase: 'ready', projectFolder: null, restarts: 0, lastOutageMs: null, message: null });
    expect(s.state.pid).not.toBe(first);
    expect(alive(first)).toBe(false);
    expect(states.map((state) => state.phase)).not.toContain('restarting');
    await expect(s.command('project.getState', { meta: user, detail: 'full' })).rejects.toThrow('No project is open');

    // The engine that comes after a fall opens nothing
    const second = s.state.pid!;
    process.kill(second);
    await until('the engine to be away', () => s.state.pid !== second);
    await until('the engine to be ready again', () => s.state.phase === 'ready');
    expect(s.state).toMatchObject({ projectFolder: null, restarts: 1, message: null });
    await expect(s.command('project.getState', { meta: user, detail: 'full' })).rejects.toThrow('No project is open');

    // Another project opens in it as in any engine
    const { folder: next } = await song(s);
    expect(s.state.projectFolder).toBe(next);
  });

  test('a project let go of while a new engine is opening it is not open in the engine that comes', async () => {
    // Asked at the very moment the engine that came after a fall is told to open the project again
    let asked: Promise<void> | null = null;
    const s = make({
      parts: {
        connect: async (port, token) => {
          const client = await EngineClient.connect(port, token);
          const command = client.command.bind(client);
          client.command = ((name: string, params: unknown) => {
            if (name === 'project.open' && !asked) asked = s.withoutProject();
            return command(name as never, params as never);
          }) as typeof client.command;
          return client;
        },
      },
    });
    await s.start();
    await song(s);
    process.kill(s.state.pid!);
    await until('the project to be let go of', () => asked !== null);
    await asked;
    await until('the engine to be ready again', () => s.state.phase === 'ready');
    expect(s.state.projectFolder).toBeNull();
    await expect(s.command('project.getState', { meta: user, detail: 'full' })).rejects.toThrow('No project is open');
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

  // An engine that is started and connected to as ever, but for this: each of the first `falls` engines that come
  // after the first one is taken away at the moment it is asked to open the project again. "program": it ends, as
  // in a crash at that point. "connection": only its connection ends, and the program runs on.
  const falling = (falls: number, what: 'program' | 'connection'): { parts: NonNullable<SupervisorOptions['parts']>; started: RunningEngine[] } => {
    const started: RunningEngine[] = [];
    let left = falls;
    return {
      started,
      parts: {
        startEngine: async (options) => {
          const engine = await startEngine(options);
          started.push(engine);
          return engine;
        },
        connect: async (port, token) => {
          const client = await EngineClient.connect(port, token);
          const engine = started.find((one) => one.port === port)!;
          const command = client.command.bind(client);
          client.command = ((name: never, params: never) => {
            if (name === 'project.open' && engine !== started[0] && left > 0) {
              left--;
              if (what === 'program') engine.process.kill();
              else client.close();
            }
            return command(name, params);
          }) as typeof client.command;
          return client;
        },
      },
    };
  };

  test.each(['program', 'connection'] as const)('a new engine whose %s ends while it opens the project again is followed by another, and the project is open as it was', async (what) => {
    const { parts, started } = falling(1, what);
    const s = make({ parts });
    await s.start();
    const { folder: made, trackId } = await song(s);
    await s.command('track.setVolume', { meta: user, trackId, volumeDb: -5 });
    const before = (await s.command('project.getState', { meta: user, detail: 'full' })).project!;

    const first = s.state.pid!;
    process.kill(first);
    await until('an engine with the project', () => s.state.phase === 'ready' && s.state.pid !== first);
    // Three engines: the one that was killed, the one that went as it opened the project, and the one that stays
    expect(started.map((engine) => engine.process.pid)).toHaveLength(3);
    expect(s.state.pid).toBe(started[2]!.process.pid);
    await until('the second engine to be gone', () => !alive(started[1]!.process.pid!), 5000);
    expect(s.state).toMatchObject({ restarts: 1, projectFolder: made, message: null });
    expect((await s.command('project.getState', { meta: user, detail: 'full' })).project).toEqual(before);
    // It is not told "ready" with an engine that is gone, and an end of this one is noticed as ever
    expect([...new Set(states.filter((state) => state.phase === 'ready').map((state) => state.pid))]).toEqual([first, started[2]!.process.pid]);
    const third = s.state.pid!;
    process.kill(third);
    await until('a fourth engine', () => s.state.phase === 'ready' && s.state.pid !== third);
    expect(s.state).toMatchObject({ restarts: 2, projectFolder: made });
  });

  test('a project that takes every new engine away as it is opened is given up on after two: the engine is there without it, and says why', async () => {
    const { parts, started } = falling(99, 'program');
    const s = make({ parts });
    await s.start();
    await song(s);
    const first = s.state.pid!;
    process.kill(first);
    await until('an engine that stays', () => s.state.phase === 'ready' && s.state.pid !== first);
    expect(started).toHaveLength(4);
    expect(s.state.projectFolder).toBeNull();
    expect(s.state.message).toContain('could not be opened again');
    expect(s.state.message).toContain('went away');
    await expect(s.command('project.getState', { meta: user })).rejects.toMatchObject({ reason: 'NO_PROJECT' });
    expect(s.state.restarts).toBe(1);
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

  // The check of step E9. "GK Falls" is the test plugin under another name: by that name it writes where nothing is
  // in its hundredth block of sound, as a plugin with a fault does, and the engine that runs it goes with it.
  test.skipIf(!testPluginFolder)(
    'a plugin that crashes takes the engine down: it is back within ten seconds with the project open, and the plugin is switched off and named',
    async () => {
      const plugins = join(folder, 'plugins');
      const copy = join(plugins, 'GK Falls.vst3');
      cpSync(join(testPluginFolder!, 'GK Test Gain.vst3'), copy, { recursive: true });
      rmSync(join(copy, 'Contents', 'Resources', 'moduleinfo.json'), { force: true }); // so that a scan runs the plugin's own code
      if (process.platform !== 'darwin') {
        // On Windows and Linux the file inside is called what the bundle is called
        for (const entry of readdirSync(join(copy, 'Contents'), { recursive: true, withFileTypes: true })) {
          if (entry.isFile() && entry.name.startsWith('GK Test Gain.')) renameSync(join(entry.parentPath, entry.name), join(entry.parentPath, entry.name.replace('GK Test Gain', 'GK Falls')));
        }
      }

      const settings = join(folder, 'settings');
      const s = make({ settings });
      await s.start();
      const { job } = await s.command('plugin.scan', { meta: user, folders: [plugins] });
      await until('the scan to end', () => events.some((event) => event.name === 'job.progress' && event.params.job.id === job.id && event.params.job.stage !== 'running'), 60000);
      const listed = await s.command('plugin.list', { meta: user });
      expect(listed.plugins).toHaveLength(1); // a scan makes the plugin, and plays nothing through it: it is found well
      expect(readPluginMarks(join(settings, pluginMarksFile))).toEqual([]);

      const made = await song(s);
      const first = s.state.pid!;
      const { plugin } = await s.command('plugin.insert', { meta: user, trackId: made.trackId, type: 'vst3', plugin: listed.plugins[0]!.id });
      await s.command('transport.play', { meta: user }).catch(() => undefined); // the engine may be gone before it answers

      await until('the engine to be back', () => s.state.phase === 'ready' && s.state.restarts === 1, 30000);
      const state = s.state;
      console.log(`a plugin that crashes: the engine was back, with the project open, after ${state.lastOutageMs} ms`);
      expect(state.pid).not.toBe(first);
      expect(state.lastOutageMs).toBeLessThan(10000);
      expect(state.projectFolder).toBe(made.folder);
      expect(state.fell).toEqual([{ pluginId: plugin.id, name: 'GK Test Gain', track: 'Tone' }]);
      expect(state.message).toBe('The engine stopped while it was running "GK Test Gain" on "Tone". It was started again, and that plugin is bypassed.');

      // The project is as it was, but for the plugin: switched off, by a command of the user that says why
      const { project } = await s.command('project.getState', { meta: user, detail: 'full' });
      expect(project!.tracks[0]!.plugins[0]).toMatchObject({ id: plugin.id, type: 'vst3', bypass: true });
      expect(project!.tracks[0]!.clips).toHaveLength(1);
      const { warnings } = await s.command('transport.get', { meta: user });
      expect(warnings.join(' ')).toContain('stopped the engine the last time it ran');

      // It plays without it, well past where it fell, and an agent does not switch it on again
      await s.command('transport.play', { meta: user });
      await sleep(2000);
      expect(s.state).toMatchObject({ phase: 'ready', restarts: 1 });
      await expect(s.command('plugin.bypass', { meta: { source: 'agent', runId: 'run_0123456789ab' }, pluginId: plugin.id, bypass: false })).rejects.toMatchObject({ reason: 'UNSUPPORTED' });

      // Undone by the user, it is switched on, is tried again, falls again, and is switched off again
      await s.command('plugin.bypass', { meta: user, pluginId: plugin.id, bypass: false }).catch(() => undefined);
      await until('the engine to be back a second time', () => s.state.phase === 'ready' && s.state.restarts === 2, 30000);
      expect(s.state.fell).toEqual([{ pluginId: plugin.id, name: 'GK Test Gain', track: 'Tone' }]);
      expect((await s.command('project.getState', { meta: user, detail: 'full' })).project!.tracks[0]!.plugins[0]!.bypass).toBe(true);
    },
    90000,
  );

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
