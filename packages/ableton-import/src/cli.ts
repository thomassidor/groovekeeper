// Prints the report for one Live Set. It reads the Set where it is and writes nothing.
//
//   node packages/ableton-import/src/cli.ts <file.als> [options]
//
// Node runs this file as it is, by removing the types: Node 22.18 or later, no build step.
import { pathToFileURL } from 'node:url';
import { LiveSetError } from './errors.ts';
import { readLiveSet } from './read.ts';
import type { ReadOptions } from './read.ts';
import { formatReport } from './report.ts';
import { printable } from './text.ts';

const USAGE = `Usage: node packages/ableton-import/src/cli.ts <file.als> [options]

Reads an Ableton Live Set and prints what it holds. Nothing is written or changed.

Options:
  --project <folder>   The Set's project folder. Default: the folder the file is in.
  --approve <folder>   Another folder in which sample files may be checked for existence.
                       May be given more than once.
  --max-mb <number>    Stop when the file unpacks to more than this. Default: 200.
  --json               Print the result as JSON, not as a report.
  --help               Show this text.
`;

interface Arguments {
  file: string | null;
  json: boolean;
  help: boolean;
  options: ReadOptions;
}

/** Reads the command line. Throws an Error with a message for the user when it makes no sense. */
export function parseArguments(args: string[]): Arguments {
  const result: Arguments = { file: null, json: false, help: false, options: {} };
  const approved: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const value = (): string => {
      const next = args[++i];
      if (next === undefined) throw new Error(`${arg} needs a value.`);
      return next;
    };
    if (arg === '--help' || arg === '-h') result.help = true;
    else if (arg === '--json') result.json = true;
    else if (arg === '--project') result.options.projectFolder = value();
    else if (arg === '--approve') approved.push(value());
    else if (arg === '--max-mb') {
      const megabytes = Number(value());
      if (!Number.isFinite(megabytes) || megabytes <= 0) throw new Error('--max-mb needs a number above 0.');
      result.options.maxUnpackedBytes = Math.floor(megabytes * 1024 * 1024);
    } else if (arg.startsWith('--')) throw new Error(`Unknown option: ${printable(arg)}`);
    else if (result.file !== null) throw new Error('Give one file.');
    else result.file = arg;
  }
  if (approved.length) result.options.approvedFolders = approved;
  return result;
}

/** Runs the command. Returns the exit code: 0 done, 1 the file can't be read, 2 the command line is wrong. */
export async function main(args: string[], out: (text: string) => void, err: (text: string) => void): Promise<number> {
  let parsed: Arguments;
  try {
    parsed = parseArguments(args);
  } catch (error) {
    err(`${(error as Error).message}\n\n${USAGE}`);
    return 2;
  }
  if (parsed.help) {
    out(USAGE);
    return 0;
  }
  if (parsed.file === null) {
    err(USAGE);
    return 2;
  }
  try {
    const summary = await readLiveSet(parsed.file, parsed.options);
    out(parsed.json ? `${JSON.stringify(summary, null, 2)}\n` : formatReport(summary));
    return 0;
  } catch (error) {
    if (!(error instanceof LiveSetError)) throw error;
    err(`Can't read ${printable(parsed.file, 400)}\n${error.message}\n`);
    return 1;
  }
}

// Only when run as a program, not when a test imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2), (text) => process.stdout.write(text), (text) => process.stderr.write(text));
}
