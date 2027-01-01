// The part of the app's main process that holds the AI's work, by itself: no engine, no window, no model.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { AgentHost } from '../src/agent-host.ts';
import type { AgentView, ClaudeView } from '../src/agent-view.ts';

describe('the AI’s work in the main process', () => {
  const folder = mkdtempSync(join(tmpdir(), 'gk-agent-host-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  const made = (look: () => Promise<ClaudeView>) => {
    const told: AgentView[] = [];
    const host = new AgentHost({
      // An engine that answers nothing: no project is read, and nothing here gets as far as a run
      engine: { command: () => Promise.resolve(null), onEvent: () => () => {} } as never,
      changed: (view) => void told.push(view),
      lookForClaude: look,
    });
    host.project(folder);
    return { host, told };
  };

  test('a Start pressed while Claude Code is being looked for waits for that look', async () => {
    let looks = 0;
    let answer: (view: ClaudeView) => void = () => {};
    const { host, told } = made(() => {
      looks += 1;
      return new Promise<ClaudeView>((resolve) => void (answer = resolve));
    });

    // The page of the brief looks when it opens; the user presses Start before the answer is there
    const looking = host.act({ do: 'check-claude' });
    expect(told.at(-1)!.claude.state).toBe('checking');
    let started = false;
    const start = host.act({ do: 'start' }).then(() => void (started = true));
    await new Promise((done) => setTimeout(done, 20));
    expect(started).toBe(false);
    expect(looks).toBe(1);

    // Not signed in: the start ends there, and the view says why
    answer({ state: 'signed-out', who: null, hint: 'Sign in first.' });
    await Promise.all([looking, start]);
    expect(started).toBe(true);
    expect(told.at(-1)!.claude).toEqual({ state: 'signed-out', who: null, hint: 'Sign in first.' });
    expect(told.at(-1)!.stages.every((stage) => stage.status === 'todo' || stage.status === 'skipped')).toBe(true);

    // The next press looks again: the user may have signed in meanwhile
    const again = host.act({ do: 'start' });
    await new Promise((done) => setTimeout(done, 20));
    expect(looks).toBe(2);
    answer({ state: 'missing', who: null, hint: 'Install it.' });
    await again;
    expect(told.at(-1)!.claude.state).toBe('missing');
  });

  test('a look that fails says so, and the next one is not held up by it', async () => {
    let fail = true;
    const { host, told } = made(() => (fail ? Promise.reject(new Error('The command could not be started.')) : Promise.resolve({ state: 'signed-out', who: null, hint: 'Sign in first.' })));
    await host.checkClaude();
    expect(told.at(-1)!.claude).toEqual({ state: 'signed-out', who: null, hint: 'The command could not be started.' });
    fail = false;
    await host.checkClaude();
    expect(told.at(-1)!.claude.hint).toBe('Sign in first.');
  });
});
