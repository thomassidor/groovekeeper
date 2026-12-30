// The evaluation from a terminal: every folder of recordings under --songs is one song.
//
//   node packages/agent/src/evaluate-cli.ts --songs <folder> --out <folder> [--backend fake|claude-code] [--target streaming|loud|dynamic] [--lead vocal] [--model opus]
//
// --backend fake (the default) uses a scripted model: no login, nothing is sent. It shows that the way through
// works, not how good the agent is. --backend claude-code uses your own Claude Code login and your plan.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { EngineClient, startEngine } from '../../protocol/src/index.ts';
import { evaluateSong, writeReport, type SongReport } from './evaluate.ts';
import { presets } from './stages.ts';

const { values } = parseArgs({ options: { songs: { type: 'string' }, out: { type: 'string' }, backend: { type: 'string', default: 'fake' }, target: { type: 'string', default: 'streaming' }, lead: { type: 'string' }, model: { type: 'string' } } });
const target = presets[values.target as keyof typeof presets];
if (!values.songs || !values.out || !target || (values.backend !== 'fake' && values.backend !== 'claude-code')) {
  console.error('Usage: node packages/agent/src/evaluate-cli.ts --songs <folder> --out <folder> [--backend fake|claude-code] [--target streaming|loud|dynamic] [--lead <part of a track name>] [--model opus]');
  process.exit(2);
}
const root = resolve(import.meta.dirname, '../../..');
const name = process.platform === 'win32' ? 'groovekeeper-engine.exe' : 'groovekeeper-engine';
const program = [process.env.GK_ENGINE, `engine/build/Release/${name}`, `engine/build/${name}`].filter((place): place is string => !!place).map((place) => resolve(root, place)).find((place) => existsSync(place));
if (!program) {
  console.error('No built engine was found. Build it first (see engine/CMakeLists.txt), or set GK_ENGINE.');
  process.exit(2);
}
const songs = readdirSync(values.songs).map((one) => join(resolve(values.songs!), one)).filter((one) => statSync(one).isDirectory());
if (!songs.length) {
  console.error(`No folders of recordings were found in ${values.songs}.`);
  process.exit(2);
}

const engine = await startEngine({ program, device: 'clock' });
const client = await EngineClient.connect(engine.port, engine.token);
const reports: SongReport[] = [];
try {
  for (const songFolder of songs) {
    reports.push(await evaluateSong({ engine: client, songFolder, workFolder: resolve(values.out), target, backend: values.backend, ...(values.lead ? { lead: values.lead } : {}), ...(values.model ? { model: values.model } : {}), said: (words) => console.log(words) }));
    console.log(`Written: ${writeReport(resolve(values.out), reports, target)}`);
  }
} finally {
  client.close();
  await engine.stop();
}
const all = reports.every((one) => Object.values(one.passes).every(Boolean));
console.log(all ? 'Every measured criterion is met. The listening is still to do.' : 'Not every measured criterion is met: see evaluation.md.');
process.exit(all ? 0 : 1);
