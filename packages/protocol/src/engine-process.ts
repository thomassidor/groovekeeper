// Starts the engine program and waits until it says it is ready.
//
// The token goes to the engine as the first line of its input: never as an argument, because other programs can
// read command lines. The engine quits by itself when that input closes, so it can't outlive the app.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { forgetLastWords, tellLastWords } from './last-words.ts';

export interface EngineOptions {
  /** Path of the groovekeeper-engine program. */
  program: string;
  /** "system" plays on the default output. "clock" needs no sound card: for tests and CI. */
  device?: 'system' | 'clock';
  /** A folder, as a full path, where the engine keeps what it knows of this computer: the plugins its scans found. Without it that is forgotten. */
  settings?: string;
  /** Origins a web page may connect from. Clients that send no Origin header only need the token. */
  allowOrigins?: string[];
  /** How long to wait for the engine to say it is ready. */
  timeoutMs?: number;
  /** Environment variables for the engine, on top of this process's own. */
  env?: Record<string, string>;
}

export interface RunningEngine {
  port: number;
  token: string;
  protocol: number;
  process: ChildProcess;
  /** Settles when the engine has gone, with its exit code (null when it was killed). */
  exited: Promise<number | null>;
  /** Closes the engine's input and waits for it to go. Kills it if it doesn't. */
  stop(): Promise<number | null>;
}

/** 32 random bytes as 43 characters out of A-Z a-z 0-9 _ - */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function startEngine(options: EngineOptions): Promise<RunningEngine> {
  const args = ['--serve', '--device', options.device ?? 'system'];
  if (options.settings) args.push('--settings', options.settings);
  for (const origin of options.allowOrigins ?? []) args.push('--allow-origin', origin);

  const token = newToken();
  const child = spawn(options.program, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: options.env ? { ...process.env, ...options.env } : process.env,
  });
  let endedBy: string | null = null;
  const exited = new Promise<number | null>((resolve) =>
    child.once('exit', (code, signal) => {
      endedBy = signal;
      resolve(code);
    }),
  );

  const stop = async (): Promise<number | null> => {
    child.stdin?.end();
    const timer = setTimeout(() => child.kill(), 5000);
    try {
      return await exited;
    } finally {
      clearTimeout(timer);
    }
  };

  return new Promise<RunningEngine>((resolve, reject) => {
    let out = '';
    let err = '';
    let settled = false;

    const fail = (why: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      reject(new Error(err.trim() ? `${why} The engine said: ${err.trim().slice(0, 500)}` : why));
    };

    const timer = setTimeout(() => fail('The engine did not get ready in time.'), options.timeoutMs ?? 20000);

    child.once('error', (error) => fail(`The engine could not be started: ${error.message}`));
    child.once('exit', (code) => fail(`The engine stopped before it was ready (exit code ${code}).`));
    // The first of what it says explains a start that failed, the last an end that was not asked for
    let lastSaid = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      const said = chunk.toString('utf8');
      if (err.length < 4000) err += said;
      lastSaid = (lastSaid + said).slice(-1500);
    });
    child.stdin?.on('error', () => {}); // the engine may be gone already; "exit" reports that

    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return;
      out += chunk.toString('utf8');
      if (out.length > 4000) return fail('The engine wrote something other than its ready line.');
      const end = out.indexOf('\n');
      if (end < 0) return;

      let ready: unknown;
      try {
        ready = JSON.parse(out.slice(0, end));
      } catch {
        return fail('The engine wrote something other than its ready line.');
      }

      const { port, protocol } = ready as { port?: unknown; protocol?: unknown };
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 || typeof protocol !== 'number') {
        return fail('The engine wrote something other than its ready line.');
      }

      settled = true;
      clearTimeout(timer);
      // For finding a fault (last-words.ts): how this engine ended, for a client whose commands it left unanswered.
      // The link closes a moment before the program is known to be gone, so that is waited for, but not for long.
      let asked = false;
      const stopping = stop;
      tellLastWords(port, async () => {
        const still = Symbol('still');
        const code = await Promise.race([exited, new Promise<typeof still>((done) => setTimeout(() => done(still), 1000))]);
        const how =
          code === still
            ? 'Its program was still running a second later.'
            : endedBy
              ? `Its program was ended by ${endedBy}.`
              : `Its program ended with exit code ${code}${typeof code === 'number' && code > 255 ? ` (0x${code.toString(16).toUpperCase()})` : ''}${asked ? ', after it was asked to stop' : ', without being asked to'}.`;
        return lastSaid.trim() ? `${how} The last it said: ${lastSaid.trim().slice(-800)}` : `${how} It said nothing.`;
      });
      void exited.then(() => setTimeout(() => forgetLastWords(port), 5000).unref());
      resolve({
        port,
        token,
        protocol,
        process: child,
        exited,
        stop: () => {
          asked = true;
          return stopping();
        },
      });
    });

    child.stdin?.write(`${token}\n`);
  });
}
