// The evaluation, end to end with the scripted model: a folder of recordings becomes a baseline and an agent's
// mix, both are measured, and two files are left to listen to blind.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { evaluateSong, reportText, writeReport } from '../src/evaluate.ts';
import { presets } from '../src/index.ts';
import { writeSound } from './song.ts';

describe.skipIf(!engineProgram)('the evaluation against a baseline', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-agent-eval-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    // A made-up song: a quiet voice, a guitar that sounds where the voice does and louder, and a bass
    const song = join(scratch, 'songs', 'Paper Kites');
    mkdirSync(song, { recursive: true });
    const tone = (hz: number, level: number) => (t: number) => level * Math.sin(2 * Math.PI * hz * t);
    writeSound(join(song, 'Lead vocal.wav'), 4, tone(1000, 0.1));
    writeSound(join(song, 'Guitar.wav'), 4, (t) => tone(1000, 0.3)(t) + tone(250, 0.3)(t));
    writeSound(join(song, 'Bass.wav'), 4, tone(63, 0.4));
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('a song is mixed both ways, measured, and left as two files that do not say which is which', async () => {
    const said: string[] = [];
    const out = join(scratch, 'out');
    const report = await evaluateSong({ engine: client, songFolder: join(scratch, 'songs', 'Paper Kites'), workFolder: out, target: presets.streaming, backend: 'fake', said: (words) => said.push(words) });

    expect(report).toMatchObject({ song: 'Paper Kites', lead: 'Lead vocal' });
    expect(report.run.stages).toEqual(['prepare done', 'arrange skipped', 'mix done', 'master done']);
    expect(report.run.kept).toBeGreaterThanOrEqual(2);
    // Both land on the target: the baseline by its limiter, the agent by its own
    for (const one of [report.baseline, report.agent]) {
      expect(Math.abs(one.lufs! - -14)).toBeLessThanOrEqual(0.5);
      expect(one.truePeakDb!).toBeLessThanOrEqual(-0.95);
    }
    // In the baseline the guitar is as loud as the voice and covers it; the scripted model turned it down
    expect(report.baseline.leadMasking!).toBeGreaterThan(0);
    expect(report.agent.leadMasking!).toBeLessThan(report.baseline.leadMasking!);
    expect(report.passes).toEqual({ targets: true, lessMasking: true, monoHolds: true, clean: true });

    // The two files are there, and nothing in their names says which is the agent's
    expect(report.listen!.x).toBe(join(out, 'Paper Kites X.wav'));
    expect(statSync(report.listen!.x).size).toBeGreaterThan(100000);
    expect(statSync(report.listen!.y).size).toBeGreaterThan(100000);
    expect(said[0]).toBe('Paper Kites: the baseline');
    expect(said).toContain('Paper Kites: mix \u00b7 What covers the lead most comes down 4 dB.');
    // What was sent in each run is kept with the agent's project
    expect(existsSync(join(out, 'Paper Kites agent', 'runs', 'progress.json'))).toBe(true);

    const file = writeReport(out, [report], presets.streaming);
    const page = readFileSync(file, 'utf8');
    expect(page).toContain('| Paper Kites | Lead vocal | yes | yes | yes | yes |');
    expect(page).toContain('| Paper Kites | baseline | -14.');
    expect(page).not.toMatch(/agent.{0,20}\b[XY]\b|\b[XY]\b.{0,20}is the agent/);
    expect(JSON.parse(readFileSync(join(out, 'key.json'), 'utf8'))).toEqual({ 'Paper Kites': { agent: report.listen!.agentIs.toUpperCase(), baseline: report.listen!.agentIs === 'x' ? 'Y' : 'X' } });
  }, 240000);

  test('a criterion that is not met is said plainly', () => {
    const m = { lufs: -11, truePeakDb: 0.2, rangeLu: 3, leadMasking: 0.5, worstMonoLossDb: -4.5, problems: ['Clipping: 12 samples.'] };
    const { report } = reportText([{ song: 'Loud One', lead: null, baseline: { ...m, leadMasking: 0.4 }, agent: m, run: { stages: ['mix paused (usage_limit)'], turns: 3, tokens: 100, kept: 1, reverted: 2 }, passes: { targets: false, lessMasking: false, monoHolds: false, clean: false }, listen: null }], presets.streaming);
    expect(report).toContain('| Loud One | none named | **no** | **no** | **no** | **no** |');
    expect(report).toContain('| Loud One | agent | -11.0 | 0.2 | 3.0 | 0.50 | -4.5 | Clipping: 12 samples. |');
    expect(report).toContain('| Loud One | mix paused (usage_limit) | 3 | 100 | 1 | 2 |');
  });
});
