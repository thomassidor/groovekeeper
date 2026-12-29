// Two commands for checking an import against Live itself (M3's check):
//
//   node packages/ableton-import/src/check-cli.ts import <file.als> --into <new folder> [--stems <folder>] [--render <file.wav>]
//   node packages/ableton-import/src/check-cli.ts compare <file.als> --ours <render.wav> --live <export from Live.wav>
//
// "import" makes a project from the Set with the real engine, which copies the Set's audio into the new folder, and
// can render it. No sound is played. "compare" holds that render against Live's own export of the same Set, at every
// clip start. The Set and its samples are never changed.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EngineClient, EngineError, startEngine } from '../../protocol/src/index.ts';
import type { Job } from '../../protocol/src/index.ts';
import { compare, formatComparison } from './align.ts';
import type { Place } from './align.ts';
import { AudioFileError, readAudioFile } from './audio-file.ts';
import { LiveSetError } from './errors.ts';
import { TempoLine, formatImportReport, planLiveSetImport, tempoMap } from './plan.ts';
import { readLiveSet } from './read.ts';
import { listStems, runLiveSetImport } from './run.ts';
import type { LiveSetSummary } from './summary.ts';
import { printable } from './text.ts';

const USAGE = `Usage:
  node packages/ableton-import/src/check-cli.ts import <file.als> --into <new folder> [options]
  node packages/ableton-import/src/check-cli.ts compare <file.als> --ours <render.wav> --live <export.wav> [options]

import   Makes a project from the Live Set in a folder that is not there yet. The Set's audio is copied
         into it. The Set itself is not changed. No sound is played.
  --into <folder>      Where the project is made.
  --name <name>        The project's name. Default: the folder's name.
  --stems <folder>     A folder of tracks exported from Live ("Set plus stems").
  --approve <folder>   Another folder from which the Set's samples may be taken. May be given more than once.
  --render <file.wav>  Also render the song to this file.
  --engine <program>   The engine program. Default: the one built in engine/build, or GK_ENGINE.

compare  Holds a render of the imported Set against Live's own export of it, at every clip start.
  --ours <file>        The render made by "import --render". WAV or AIFF.
  --live <file>        The same song exported from Live, from the start. WAV or AIFF.
  --stems <folder>     Give it again if the import had it.
  --within <ms>        How far apart is still lined up. Default: 10.
`;

type Out = (text: string) => void;

class UsageError extends Error {}

/** The options of a command line, by name. An option that takes no value is not known here. */
function options(args: string[], known: string[], repeated: string[] = []): { file: string; values: Map<string, string>; lists: Map<string, string[]> } {
  const values = new Map<string, string>();
  const lists = new Map<string, string[]>();
  let file: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith('--')) {
      if (file !== null) throw new UsageError('Give one Live Set.');
      file = arg;
      continue;
    }
    const name = arg.slice(2);
    if (!known.includes(name) && !repeated.includes(name)) throw new UsageError(`Unknown option: ${printable(arg)}`);
    const value = args[++i];
    if (value === undefined) throw new UsageError(`${arg} needs a value.`);
    if (repeated.includes(name)) lists.set(name, [...(lists.get(name) ?? []), value]);
    else values.set(name, value);
  }
  if (file === null) throw new UsageError('Give the Live Set (.als).');
  return { file, values, lists };
}

function engineProgram(given: string | undefined): string {
  const name = process.platform === 'win32' ? 'groovekeeper-engine.exe' : 'groovekeeper-engine';
  const root = resolve(import.meta.dirname, '../../..');
  const places = [given, process.env.GK_ENGINE, `engine/build/Release/${name}`, `engine/build/${name}`, `engine/build/Debug/${name}`].filter((place): place is string => !!place).map((place) => resolve(root, place));
  const found = places.find((place) => existsSync(place));
  if (!found) throw new UsageError(`The engine program was not found. Build it (see engine/CMakeLists.txt), or give it with --engine. Looked in:\n${places.map((place) => `  ${place}`).join('\n')}`);
  return found;
}

function stemsIn(folder: string | undefined): string[] {
  if (folder === undefined) return [];
  try {
    return listStems(folder);
  } catch {
    throw new UsageError(`Can't read the folder ${printable(folder, 400)}`);
  }
}

async function importSet(args: string[], out: Out): Promise<number> {
  const { file, values, lists } = options(args, ['into', 'name', 'stems', 'render', 'engine'], ['approve']);
  const into = values.get('into');
  if (!into) throw new UsageError('Say where the project is made: --into <new folder>.');
  const folder = resolve(into);
  const render = values.get('render');
  if (render !== undefined && !render.toLowerCase().endsWith('.wav')) throw new UsageError('--render needs a file name that ends in .wav.');
  const program = engineProgram(values.get('engine'));
  const stems = stemsIn(values.get('stems'));
  const approved = lists.get('approve');
  const summary = await readLiveSet(file, approved ? { approvedFolders: approved } : {});

  // "clock": the engine counts time itself and plays nothing on the sound card
  const engine = await startEngine({ program, device: 'clock' });
  try {
    const client = await EngineClient.connect(engine.port, engine.token);
    try {
      const name = values.get('name') ?? (folder.split(/[\\/]/).filter(Boolean).pop() || 'Song');
      const result = await runLiveSetImport(client, summary, { projectFolder: folder, name, stems });
      out(`Project made in ${folder}\n\n${formatImportReport(result.report)}`);
      if (render !== undefined) {
        const meta = { source: 'user' } as const;
        let job: Job = (await client.command('render.export', { meta, path: resolve(render) })).job;
        out('Rendering. Stretched clips are worked out first, which can take minutes for long files.\n');
        while (job.stage === 'running') {
          await new Promise((done) => setTimeout(done, 200));
          job = (await client.command('job.status', { meta, jobId: job.id })).job;
        }
        if (job.stage !== 'done') {
          out(`The render did not finish: ${job.error ?? job.stage}\n`);
          return 1;
        }
        for (const warning of job.warnings) out(`Warning: ${printable(warning, 400)}\n`);
        out(`Rendered ${job.result ? `${job.result.seconds.toFixed(2)} seconds ` : ''}to ${resolve(render)}\n`);
      }
      return 0;
    } finally {
      client.close();
    }
  } finally {
    await engine.stop();
  }
}

/** Where every clip of the Arrangement begins, in seconds, as the import places them. */
export function clipStarts(summary: LiveSetSummary, stems: string[] = []): Place[] {
  const plan = planLiveSetImport(summary, { projectFolder: summary.projectFolder, name: 'Song', stems });
  const tempo = new TempoLine(tempoMap(summary.tempo).points);
  const places: Place[] = [];
  for (const step of plan.steps) {
    if (step.kind !== 'clip') continue;
    for (const command of step.commands) {
      if (command.command !== 'clip.add') continue;
      const at = (command.params as { at: { beats: number } }).at.beats;
      places.push({ seconds: tempo.secondsAt(at), what: step.item.name });
    }
  }
  return places.sort((a, b) => a.seconds - b.seconds);
}

async function compareRenders(args: string[], out: Out): Promise<number> {
  const { file, values } = options(args, ['ours', 'live', 'stems', 'within']);
  const ours = values.get('ours');
  const live = values.get('live');
  if (!ours || !live) throw new UsageError('Give both files: --ours <render.wav> --live <export from Live.wav>.');
  const within = Number(values.get('within') ?? 10);
  if (!Number.isFinite(within) || within <= 0) throw new UsageError('--within needs a number of milliseconds above 0.');
  const summary = await readLiveSet(file);
  const places = clipStarts(summary, stemsIn(values.get('stems')));
  if (!places.length) {
    out('The import carries no clip of this Set over, so there is nothing to compare.\n');
    return 1;
  }
  const result = compare(readAudioFile(ours), readAudioFile(live), places, within);
  out(`Where this engine's render is, against Live's export, at each clip start:\n\n${formatComparison(result)}`);
  return result.withinLimit ? 0 : 1;
}

/** Runs a command. Returns the exit code: 0 done (and lined up), 1 it could not be done or is not lined up, 2 the command line is wrong. */
export async function main(args: string[], out: Out, err: Out): Promise<number> {
  try {
    const [command, ...rest] = args;
    if (command === '--help' || command === '-h') {
      out(USAGE);
      return 0;
    }
    if (command === 'import') return await importSet(rest, out);
    if (command === 'compare') return await compareRenders(rest, out);
    throw new UsageError(command ? `Unknown command: ${printable(command)}` : 'Give a command: import or compare.');
  } catch (error) {
    if (error instanceof UsageError) {
      err(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    if (error instanceof LiveSetError || error instanceof AudioFileError || error instanceof EngineError) {
      err(`${error.message}\n`);
      return 1;
    }
    if (error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      err(`There is no such file: ${printable((error as NodeJS.ErrnoException).path, 400)}\n`);
      return 1;
    }
    throw error;
  }
}

// Only when run as a program, not when a test imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2), (text) => process.stdout.write(text), (text) => process.stderr.write(text));
}
