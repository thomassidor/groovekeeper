// One agent run from the command line, against the engine built in this repository.
//
//   node packages/agent/src/cli.ts                       on your own Claude Code login (a few cents of a plan's use)
//   node packages/agent/src/cli.ts --backend fake        with a scripted model: no login, no network
//   node packages/agent/src/cli.ts --model opus --target -20
//
// The engine runs without a sound card ("--device clock"): nothing is heard. Run it from a plain terminal:
// inside a Claude Code session the CLI inherits that session's settings.
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeTone } from '../../../apps/desktop/src/tone.ts';
import { EngineClient, startEngine } from '../../protocol/src/index.ts';
import { byTheBook, runLevelTask } from './index.ts';

const args = process.argv.slice(2);
const arg = (name: string, fallback: string): string => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? fallback) : fallback);
const backend = arg('--backend', 'claude-code');
const target = Number(arg('--target', '-18'));

if ((backend !== 'claude-code' && backend !== 'fake') || !Number.isFinite(target)) {
  console.error('Usage: node packages/agent/src/cli.ts [--backend claude-code|fake] [--model sonnet] [--target -18]');
  process.exit(2);
}

const root = resolve(import.meta.dirname, '../../..');
const name = process.platform === 'win32' ? 'groovekeeper-engine.exe' : 'groovekeeper-engine';
const program = [process.env.GK_ENGINE, `engine/build/Release/${name}`, `engine/build/${name}`]
  .filter((place): place is string => !!place)
  .map((place) => resolve(root, place))
  .find((place) => existsSync(place));

if (!program) {
  console.error('No built engine was found. Build it first (see engine/CMakeLists.txt), or set GK_ENGINE.');
  process.exit(2);
}

const folder = mkdtempSync(join(tmpdir(), 'gk-agent-run-'));
const engine = await startEngine({ program, device: 'clock' });
let ok = false;

try {
  const client = await EngineClient.connect(engine.port, engine.token);
  const tone = join(folder, 'tone.wav');
  writeTone(tone, 5, 0.5);
  await client.call('probe.load', { path: tone });

  console.log(`Target: ${target} dBFS RMS, within 0.5 dB. Model: ${backend === 'fake' ? 'a script' : arg('--model', 'sonnet')}.`);
  const started = Date.now();
  const run = await runLevelTask({
    engine: client,
    backend,
    script: backend === 'fake' ? byTheBook(target) : undefined,
    model: arg('--model', 'sonnet'),
    targetRmsDb: target,
    onStep: (step) => console.log(`  ${step.isError ? 'refused ' : ''}${step.tool} ${JSON.stringify(step.input)}\n      -> ${step.text}`),
  });
  client.close();

  console.log(`Outcome: ${run.outcome}${run.error ? ` (${run.error})` : ''}, ${run.turns} answers, ${((Date.now() - started) / 1000).toFixed(1)} s.`);
  if (run.summary !== null) console.log(`The model's summary: ${run.summary}`);
  console.log(`Measured after the run: ${run.finalLevels.rmsDb.toFixed(2)} dBFS RMS, peak ${run.finalLevels.peakDb.toFixed(2)} dBFS, track gain ${run.finalGainDb.toFixed(2)} dB.`);
  if (backend === 'claude-code') {
    const limit = run.rateLimit ? `${String(run.rateLimit.status)} (${String(run.rateLimit.rateLimitType)})` : 'not reported';
    console.log(`Claude Code ${run.cliVersion ?? 'version not reported'}. Tokens: ${JSON.stringify(run.usage)}.`);
    console.log(`At list price this is $${run.costUsd.toFixed(4)}; on a plan nothing is charged per run. Plan limit: ${limit}.`);
  }
  ok = run.reachedTarget;
  console.log(ok ? 'The target was reached.' : 'The target was NOT reached.');
} finally {
  await engine.stop();
  rmSync(folder, { recursive: true, force: true });
}

process.exit(ok ? 0 : 1);
