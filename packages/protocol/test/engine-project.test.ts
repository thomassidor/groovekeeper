// The command layer of the real engine program, over its WebSocket: commands, events, a copy that follows them,
// and what is left of a project when the engine is killed in the middle of work.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { COMMANDS, EFFECTS, EngineClient, EngineError, PROTOCOL, ProjectMirror, startEngine, type EngineEvent, type Meta, type RunningEngine } from '../src/index.ts';
import { engineProgram } from './find-engine.ts';

const user: Meta = { source: 'user' };

async function refusal(promise: Promise<unknown>): Promise<EngineError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof EngineError) return error;
    throw error;
  }
  throw new Error('The command was not refused.');
}

describe.skipIf(!engineProgram)('the command layer over the WebSocket', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let other: EngineClient;
  let scratch: string;

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-project-link-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    other = await EngineClient.connect(engine.port, engine.token);
  });

  afterAll(async () => {
    client?.close();
    other?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true });
  });

  test('the engine speaks the protocol version the types were generated from', async () => {
    expect(engine.protocol).toBe(PROTOCOL);
    const hello = await client.call<{ protocol: number }>('engine.hello');
    expect(hello.protocol).toBe(PROTOCOL);
  });

  test('without a project, commands say so', async () => {
    const error = await refusal(client.command('project.getState', { meta: user }));
    expect(error.reason).toBe('NO_PROJECT');
  });

  test('the bundled effects are listed without a project, and are the ones the types hold', async () => {
    const { effects } = await client.command('plugin.list', { meta: user });
    expect(effects).toEqual(EFFECTS);
    expect(effects.map((effect) => effect.type)).toContain('eq');
  });

  test('a refused command says why and where', async () => {
    const error = await refusal(client.command('project.create', { meta: user, folder: join(scratch, 'x'), name: 'x', bpm: 5000 }));
    expect(error.reason).toBe('INVALID');
    expect(error.code).toBe(-32602);
    expect(error.data.at).toBe('/bpm');
    expect(existsSync(join(scratch, 'x'))).toBe(false);

    // What is not a command of the protocol is not found, as before
    expect((await refusal(client.call('project.explode', { meta: user }))).code).toBe(-32601);
  });

  test('every command the types know is one the engine knows', async () => {
    for (const name of Object.keys(COMMANDS)) {
      // No params at all: the engine has to find the command and refuse the params, not the method
      const error = await refusal(client.call(name, {}));
      expect(error.reason, name).toBe('INVALID');
    }
  });

  test('a new project is announced to every client, and a change reaches them before the answer', async () => {
    const seen: EngineEvent[] = [];
    const seenByOther: EngineEvent[] = [];
    client.onEvent((event) => seen.push(event));
    other.onEvent((event) => seenByOther.push(event));

    const folder = join(scratch, 'My Song ÆØÅ 音');
    const summary = await client.command('project.create', { meta: user, folder, name: 'My Song' });
    expect(summary.revision).toBe(1);
    expect(seen.map((event) => event.name)).toEqual(['project.opened']);
    expect(JSON.parse(readFileSync(join(folder, 'project.json'), 'utf8')).name).toBe('My Song');

    const changed = await client.command('project.setBrief', { meta: user, brief: 'Warm, slow, vocals up front.' });
    expect(changed.revision).toBe(2);
    // The event was already here when the answer came
    expect(seen.map((event) => event.name)).toEqual(['project.opened', 'project.changed']);
    const event = seen[1]!;
    expect(event.name === 'project.changed' && event.params).toMatchObject({ fromRevision: 1, revision: 2 });

    await other.command('project.getState', { meta: user }); // a round trip: everything sent before it has arrived
    expect(seenByOther.map((e) => e.name)).toEqual(['project.opened', 'project.changed']);
  });

  test('a copy that follows the events stays equal to the engine\'s project, whatever happens', async () => {
    const mirror = await ProjectMirror.follow(other);
    expect(mirror.project?.brief).toBe('Warm, slow, vocals up front.');

    let random = 12345;
    const next = (below: number): number => {
      random = (random * 1103515245 + 12345) & 0x7fffffff;
      return random % below;
    };

    for (let i = 0; i < 150; i++) {
      const pick = next(12);
      const run =
        pick < 4
          ? client.command('project.setBrief', { meta: user, brief: `brief ${next(1000)}` })
          : pick < 6
            ? client.command('project.setTempo', { meta: user, bpm: 60 + next(120) })
            : pick < 7
              ? client.command('project.setKey', { meta: user, key: next(2) ? null : { tonic: 'G', mode: 'minor' } })
              : pick < 8
                ? client.command('batch.apply', {
                    meta: user,
                    commands: [
                      { command: 'project.setBrief', params: { brief: `batch ${next(1000)}` } },
                      { command: 'project.setTempo', params: { tempoMap: [{ beat: 0, bpm: 100 }, { beat: 16 + next(16), bpm: 110 }] } },
                    ],
                  })
                : pick < 10
                  ? client.command('history.undo', { meta: user })
                  : pick < 11
                    ? client.command('history.redo', { meta: user })
                    : client.command('history.checkpoint', { meta: user, name: `checkpoint ${i}` });

      await run.catch((error: unknown) => {
        if (!(error instanceof EngineError) || error.reason !== 'NOTHING_TO_UNDO') throw error;
      });
    }

    const truth = await other.command('project.getState', { meta: user, detail: 'full' });
    expect(mirror.project).toEqual(truth.project);
    expect(mirror.project!.revision).toBeGreaterThan(50);
    expect(mirror.refetched).toBe(0); // every event fitted: none was missed and none came out of order
  });

  test('a command based on an old revision is refused with what is there now', async () => {
    const now = await client.command('project.getState', { meta: user });
    await client.command('project.setBrief', { meta: user, brief: 'Changed by the user in the meantime.' });
    const error = await refusal(client.command('project.setBrief', { meta: { source: 'agent', baseRevision: now.summary!.revision }, brief: 'From the agent.' }));
    expect(error.reason).toBe('CONFLICT');
    expect(error.data.current).toBe('Changed by the user in the meantime.');
  });
});

describe.skipIf(!engineProgram)('a project after the engine was killed', () => {
  let scratch: string;

  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-project-kill-'));
  });

  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  test('comes back to the last confirmed command, every time', async () => {
    const folder = join(scratch, 'song');
    let confirmedBrief = '';
    let confirmedRevision = 0;
    let sent = 0;
    /** How many of each burst of 200 had been applied when the engine died. */
    const burstsLanded: number[] = [];

    for (let round = 0; round < 5; round++) {
      const engine = await startEngine({ program: engineProgram!, device: 'clock' });
      const client = await EngineClient.connect(engine.port, engine.token);

      if (round === 0) {
        await client.command('project.create', { meta: user, folder, name: 'Kill me' });
        confirmedRevision = 1;
      } else {
        const opened = await client.command('project.open', { meta: user, folder });
        // Nothing that was confirmed is missing. Commands that were on their way when the engine died may be there or not.
        expect(opened.project.revision).toBeGreaterThanOrEqual(confirmedRevision);
        const state = await client.command('project.getState', { meta: user, detail: 'full' });
        const number = Number(/^brief (\d+)$/.exec(state.project!.brief)?.[1]);
        expect(number).toBeGreaterThanOrEqual(Number(/^brief (\d+)$/.exec(confirmedBrief)![1]));
        expect(number).toBeLessThanOrEqual(sent);
        expect(state.project!.revision).toBe(number + 1); // one revision for each brief: no command was lost in the middle or applied twice
        burstsLanded.push(number - (sent - 200));
        confirmedRevision = state.project!.revision;
        sent = number;
      }

      // A stream of commands, each confirmed before the next...
      for (let i = 0; i < 40; i++) {
        const brief = `brief ${++sent}`;
        const answer = await client.command('project.setBrief', { meta: user, brief });
        confirmedBrief = brief;
        confirmedRevision = answer.revision;
      }

      // ...then a burst that is not waited for, and the engine is killed in the middle of it
      const burst: Array<Promise<unknown>> = [];
      for (let i = 0; i < 200; i++) burst.push(client.command('project.setBrief', { meta: user, brief: `brief ${++sent}` }).catch(() => undefined));
      await new Promise((resolve) => setTimeout(resolve, round * 3));
      engine.process.kill('SIGKILL');
      await engine.exited;
      await Promise.all(burst);
      client.close();
    }

    // And once more, to see the last round's project
    const engine = await startEngine({ program: engineProgram!, device: 'clock' });
    const client = await EngineClient.connect(engine.port, engine.token);
    const opened = await client.command('project.open', { meta: user, folder });
    expect(opened.project.revision).toBeGreaterThanOrEqual(confirmedRevision);
    client.close();
    await engine.stop();
    // On the PC this was written on, 17 to 36 of each burst had been applied when the engine died
    expect(burstsLanded).toHaveLength(4);
    for (const landed of burstsLanded) expect(landed).toBeGreaterThanOrEqual(0);
  }, 120_000);
});
