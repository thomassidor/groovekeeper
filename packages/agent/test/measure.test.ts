// Waiting for a measurement, without an engine: a made-up one answers as an engine would whose render moves, stands
// still, or is no longer wanted. And what counts as the same goal twice.
import { describe, expect, test } from 'vitest';
import type { Job } from '../../protocol/src/index.ts';
import { goalKey, jobDone, MeasureError, type AgentEngine, type Goal } from '../src/index.ts';

const meta = { source: 'agent' as const };
const job = (more: Partial<Job> = {}): Job => ({ id: 'job_aaaaaaaaaaaa', kind: 'analyze', stage: 'running', progress: 0, revision: 1, warnings: [], ...more });

/** An engine whose one job is as `now` says each time it is asked. */
function engineWith(now: () => Job): { engine: AgentEngine; sent: string[] } {
  const sent: string[] = [];
  const engine = {
    command: async (name: string) => {
      sent.push(name);
      return { job: name === 'job.cancel' ? job({ stage: 'cancelled' }) : now() };
    },
  } as unknown as AgentEngine;
  return { engine, sent };
}

describe('waiting for a measurement', () => {
  test('a job that stands still is given up, and the engine is told to let it go', async () => {
    const { engine, sent } = engineWith(() => job({ progress: 0.4 }));
    const waited = jobDone(engine, meta, async () => ({ job: job({ progress: 0.4 }) }), 1000, { quietMs: 120 });
    await expect(waited).rejects.toThrow(MeasureError);
    await expect(waited).rejects.toThrow(/^The measurement did not end: it stood still for \d+ seconds and was stopped\./);
    expect(sent.at(-1)).toBe('job.cancel');
  });

  test('a job that moves is waited for, however long it takes', async () => {
    const started = Date.now();
    let progress = 0;
    // Four times as long as a job may stand still, and moving all the while
    const { engine, sent } = engineWith(() => (Date.now() - started > 480 ? job({ stage: 'done', progress: 1 }) : job({ progress: (progress += 0.001) })));
    const done = await jobDone(engine, meta, async () => ({ job: job() }), 1000, { quietMs: 120 });
    expect(done.stage).toBe('done');
    expect(sent).not.toContain('job.cancel');
  });

  test('how long a job may stand still is asked anew at every look: it can grow shorter while the job runs', async () => {
    const { engine, sent } = engineWith(() => job({ progress: 0.4 }));
    let stopped = false;
    setTimeout(() => (stopped = true), 100);
    const began = Date.now();
    await expect(jobDone(engine, meta, async () => ({ job: job({ progress: 0.4 }) }), 1000, { quietMs: () => (stopped ? 50 : 60000) })).rejects.toThrow(/^The measurement did not end/);
    expect(Date.now() - began).toBeLessThan(5000);
    expect(sent.at(-1)).toBe('job.cancel');
  });

  test('a measurement that is no longer wanted is cancelled at once, and none is begun', async () => {
    const stop = new AbortController();
    const { engine, sent } = engineWith(() => job({ progress: 0.4 }));
    const waited = jobDone(engine, meta, async () => ({ job: job() }), 1000, { signal: stop.signal });
    setTimeout(() => stop.abort(), 100);
    await expect(waited).rejects.toThrow('The run was stopped while this was being measured.');
    expect(sent.at(-1)).toBe('job.cancel');

    let begun = 0;
    await expect(jobDone(engine, meta, async () => ({ job: job({ id: `job_${++begun}` }) }), 1000, { signal: stop.signal })).rejects.toThrow('The run was stopped before this was measured.');
    expect(begun).toBe(0);
  });
});

describe('the same goal twice', () => {
  test('the stretch of the song is part of the goal: each section has its own tries', () => {
    const loudness: Goal = { measure: 'integrated_lufs', of: 'mix', direction: 'up' };
    const verse = { ...loudness, range: { from: { bar: 1 }, to: { bar: 9 } } };
    const chorus = { ...loudness, range: { from: { bar: 9 }, to: { bar: 17 } } };
    expect(new Set([goalKey(loudness), goalKey(verse), goalKey(chorus)]).size).toBe(3);
    expect(goalKey({ ...loudness, range: { from: { bar: 1 }, to: { bar: 9 } } })).toBe(goalKey(verse));
  });
});
