// The agent run of M2 against the real engine, with a scripted model in place of Claude (KeeperKit's "fake"
// backend): the tools really run, the engine really renders and measures.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { writeTone } from '../../protocol/test/tone.ts';
import { byTheBook, levelPrompt, runLevelTask } from '../src/index.ts';

describe.skipIf(!engineProgram)('one agent run: measure, change, measure, finish', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let folder: string;

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-agent-'));
    const tone = join(folder, 'tone.wav');
    writeTone(tone, 2); // left at half of full scale, right at a quarter: -11.07 dBFS RMS over both
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    await client.call('probe.load', { path: tone });
  });

  beforeEach(async () => {
    await client.call('probe.gain', { db: 0 });
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(folder, { recursive: true, force: true });
  });

  test('by the book: the track ends at the target, as measured after the run', async () => {
    const run = await runLevelTask({ engine: client, backend: 'fake', script: byTheBook(-18), targetRmsDb: -18 });

    expect(run.outcome).toBe('finished');
    expect(run.error).toBeNull();
    expect(run.steps.map((step) => step.tool)).toEqual(['measure_level', 'set_track_gain', 'measure_level', 'finish_task']);
    expect(run.steps.every((step) => !step.isError)).toBe(true);
    expect(run.steps[0]!.text).toMatch(/^RMS -11\.07 dBFS, peak -6\.02 dBFS, over 2\.0 s\. Track gain 0\.00 dB\.$/);
    expect(run.steps[1]!.input).toEqual({ gain_db: -6.93 });
    expect(run.finalGainDb).toBeCloseTo(-6.93, 1);
    expect(run.finalLevels.rmsDb).toBeCloseTo(-18, 1);
    expect(run.reachedTarget).toBe(true);
    expect(run.summary).toContain('dBFS RMS');
  });

  test('finishing straight after a change is refused until the result has been measured', async () => {
    const run = await runLevelTask({
      engine: client,
      backend: 'fake',
      targetRmsDb: -18,
      script: [
        { calls: [{ name: 'measure_level', input: {} }] },
        { calls: [{ name: 'set_track_gain', input: { gain_db: -6.93 } }] },
        { calls: [{ name: 'finish_task', input: { summary: 'Done, I think.' } }] },
        { calls: [{ name: 'measure_level', input: {} }] },
        { calls: [{ name: 'finish_task', input: { summary: 'Gain -6.93 dB, now -18.00 dBFS RMS.' } }] },
      ],
    });

    expect(run.steps.map((step) => [step.tool, step.isError])).toEqual([
      ['measure_level', false],
      ['set_track_gain', false],
      ['finish_task', true],
      ['measure_level', false],
      ['finish_task', false],
    ]);
    expect(run.steps[2]!.text).toContain('Measure first');
    expect(run.outcome).toBe('finished');
    expect(run.summary).toBe('Gain -6.93 dB, now -18.00 dBFS RMS.');
    expect(run.reachedTarget).toBe(true);
  });

  test('a gain outside the range changes nothing', async () => {
    const run = await runLevelTask({
      engine: client,
      backend: 'fake',
      targetRmsDb: -18,
      script: [{ calls: [{ name: 'set_track_gain', input: { gain_db: 40 } }] }, { calls: [{ name: 'measure_level', input: {} }] }],
    });

    // KeeperKit holds the input against the tool's schema and answers the model itself: the tool never runs
    expect(run.steps.map((step) => step.tool)).toEqual(['measure_level']);
    expect(run.steps[0]!.text).toContain('Track gain 0.00 dB.');
    expect(run.finalGainDb).toBeCloseTo(0, 2);
    expect(run.outcome).toBe('done');
    expect(run.reachedTarget).toBe(false);
  });

  test('a model that says it is done at the wrong level has not reached the target', async () => {
    const run = await runLevelTask({
      engine: client,
      backend: 'fake',
      targetRmsDb: -18,
      script: [
        { calls: [{ name: 'set_track_gain', input: { gain_db: -3 } }] },
        { calls: [{ name: 'measure_level', input: {} }] },
        { calls: [{ name: 'finish_task', input: { summary: 'It is at -18 dBFS RMS now.' } }] },
      ],
    });

    expect(run.outcome).toBe('finished');
    expect(run.finalLevels.rmsDb).toBeCloseTo(-14.07, 1);
    expect(run.reachedTarget).toBe(false);
  });

  test('a model that stops without finishing leaves the run unfinished', async () => {
    const run = await runLevelTask({ engine: client, backend: 'fake', targetRmsDb: -18, script: [{ text: 'I would rather not.' }] });
    expect(run.outcome).toBe('done');
    expect(run.steps).toEqual([]);
    expect(run.summary).toBeNull();
    expect(run.reachedTarget).toBe(false);
  });

  test('when the engine is gone, the tools say so and the run does not hang', async () => {
    const doomed = await startEngine({ program: engineProgram!, device: 'clock' });
    const link = await EngineClient.connect(doomed.port, doomed.token);
    await link.call('probe.load', { path: join(folder, 'tone.wav') });
    doomed.process.kill();
    await doomed.exited;

    await expect(
      runLevelTask({ engine: link, backend: 'fake', targetRmsDb: -18, script: [{ calls: [{ name: 'measure_level', input: {} }] }] }),
    ).rejects.toThrow();
    link.close();
  });

  test('the brief names the target and the tolerance', () => {
    expect(levelPrompt(-18, 0.5)).toContain('-18 dBFS RMS, within 0.5 dB');
  });
});
