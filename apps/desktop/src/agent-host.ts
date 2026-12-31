// The AI's work on the open project, kept by the main process: one director of stages per project, the state of
// the user's Claude Code, and what the window asks of both. The window sees none of the model's side: it is told
// where the work stands and says what the user pressed.
import { CLIS, createLlm, onPath, type FakeScript } from 'keeperkit/llm';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Director, presets, stageNames, type AgentEngine, type Progress, type Stage } from '../../../packages/agent/src/index.ts';
import type { AgentAction, AgentView, ClaudeView, TargetView } from './agent-view.ts';

export interface AgentHostDeps {
  engine: AgentEngine;
  changed(view: AgentView): void;
  /** The app's own tests put a scripted model here. Never set otherwise. */
  scripted?(): ((stage: Stage, run: number) => FakeScript) | null;
}

const targets: TargetView[] = [presets.streaming, presets.loud, presets.dynamic];

/**
 * Where the `claude` command is. An app started from the desktop often gets a shorter PATH than a terminal, so the
 * usual places are looked in too. null: not found.
 */
export function findClaude(env: NodeJS.ProcessEnv = process.env): string | null {
  const named = env.GK_CLAUDE_COMMAND;
  if (named) return onPath(named) ? named : null;
  const usual = CLIS['claude-code'].command;
  if (onPath(usual)) return usual;
  const home = homedir();
  const places =
    process.platform === 'win32'
      ? [join(home, '.local', 'bin', 'claude.exe'), join(env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'npm', 'claude.cmd'), join(home, '.claude', 'local', 'claude.exe')]
      : [join(home, '.local', 'bin', 'claude'), join(home, '.claude', 'local', 'claude'), '/usr/local/bin/claude', '/opt/homebrew/bin/claude', join(home, '.npm-global', 'bin', 'claude')];
  return places.find((place) => existsSync(place)) ?? null;
}

export class AgentHost {
  private readonly deps: AgentHostDeps;
  private director: Director | null = null;
  private folder: string | null = null;
  private claude: ClaudeView = { state: 'unknown', who: null, hint: null };
  private command: string | null = null;

  constructor(deps: AgentHostDeps) {
    this.deps = deps;
  }

  /** The project that is open, by its folder. null: none. A director is made for each, and reads where its work stood. */
  project(folder: string | null): void {
    // The engine being started again names no project for a moment: the work on the one that was open stays
    if (folder === null || folder === this.folder) return;
    this.director?.stop();
    this.folder = folder;
    const script = this.deps.scripted?.() ?? null;
    this.director = new Director({
      engine: this.deps.engine,
      backend: script ? 'fake' : 'claude-code',
      ...(script ? { script } : {}),
      ...(this.command ? { command: this.command } : {}),
      runsFolder: join(folder, 'runs'),
      onChange: () => this.tell(),
    });
    this.tell();
    // Nothing on the timeline and variants to choose from, as a Live Set with only Session View clips comes in:
    // there is no arrangement to keep, so a new one is what the brief starts out with
    const made = this.director;
    void this.deps.engine
      .command('project.getState', { meta: { source: 'user' }, detail: 'full' })
      .then((state) => {
        const project = state?.project;
        if (!project || this.director !== made || made.progress.started) return;
        if (!project.tracks.some((track) => track.clips.length) && project.parts.some((part) => part.variants.length)) made.configure({ arrangement: 'new' });
      })
      .catch(() => undefined);
  }

  /** Makes the director of the open project anew: for a test that scripts the model after the project was opened. */
  renew(): void {
    const folder = this.folder;
    this.folder = null;
    this.project(folder);
  }

  private get scripted(): boolean {
    return !!this.deps.scripted?.();
  }

  get view(): AgentView {
    const progress: Progress | null = this.director?.progress ?? null;
    const touched = (key: string): string[] => [...new Set((progress?.working?.commands ?? []).flatMap((one) => (typeof one.params[key] === 'string' ? [one.params[key] as string] : [])))];
    return {
      open: progress !== null,
      started: progress?.started ?? false,
      mode: progress?.mode ?? 'staged',
      arrangement: progress?.arrangement ?? 'keep',
      arrangementOpen: !!progress && progress.stages.filter((one) => one.stage !== 'prepare').every((one) => one.status === 'todo' || one.status === 'skipped'),
      target: progress?.target ?? presets.streaming,
      targets,
      limits: { edits: progress?.limits.edits ?? 40, turns: progress?.limits.turns ?? 80 },
      stages: (progress?.stages ?? []).map((one, index, all) => ({
        stage: one.stage,
        fromCheckpointId: all.slice(0, index).reduce<string | null>((from, before) => before.checkpointId ?? from, progress?.startCheckpointId ?? null),
        name: stageNames[one.stage],
        status: one.status,
        edits: one.actions.length,
        kept: one.actions.filter((action) => action.outcome === 'kept').length,
        turns: one.turns,
        tokens: one.tokens,
        pausedWhy: one.paused?.why ?? null,
        pausedMessage: one.paused?.message ?? null,
        checks: one.checks.map((check) => ({ ok: check.ok, must: check.must, words: check.words })),
      })),
      running: progress?.running ?? null,
      working: progress?.working ? { reason: progress.working.reason, goal: progress.working.goal, trackIds: touched('trackId'), pluginIds: touched('pluginId'), clipIds: touched('clipId') } : null,
      since: progress?.since ?? null,
      turn: progress?.turn ?? 0,
      chat: (progress?.chat ?? []).map((line) => ({ from: line.from, kind: line.kind, words: line.words, stage: line.stage, at: line.at, needsEar: line.needsEar ?? [], problems: line.problems ?? [], options: line.options ?? [] })),
      actions: (progress?.stages ?? []).flatMap((one) => one.actions.map((action) => ({ step: action.step, stage: one.stage, goal: action.goalWords, before: action.before, after: action.after, outcome: action.outcome }))),
      claude: this.scripted ? { state: 'ready', who: null, hint: null } : this.claude,
      scripted: this.scripted,
    };
  }

  private tell(): void {
    this.deps.changed(this.view);
  }

  /** Looks whether Claude Code is there and signed in. It asks the user's own `claude`; nothing of it is kept. */
  async checkClaude(): Promise<void> {
    if (this.scripted || this.claude.state === 'checking') return;
    this.claude = { state: 'checking', who: this.claude.who, hint: null };
    this.tell();
    this.command = findClaude();
    if (!this.command) {
      this.claude = { state: 'missing', who: null, hint: `Claude Code was not found. ${CLIS['claude-code'].install}` };
      this.tell();
      return;
    }
    const llm = createLlm({ backend: 'claude-code', command: this.command, ignoreApiKeys: true });
    try {
      const status = await llm.status();
      this.claude = status?.loggedIn ? { state: 'ready', who: status.who, hint: null } : { state: 'signed-out', who: null, hint: llm.signInHint() };
    } catch (error) {
      this.claude = { state: 'signed-out', who: null, hint: error instanceof Error ? error.message : llm.signInHint() };
    }
    this.tell();
  }

  /** What the user pressed or wrote. Anything that is not one of the known actions does nothing. */
  async act(asked: unknown): Promise<void> {
    if (typeof asked !== 'object' || asked === null) return;
    const action = asked as AgentAction;
    if (action.do === 'check-claude') return this.checkClaude();
    const director = this.director;
    if (!director) return;
    // Anything that sets the AI to work needs Claude Code there and signed in. It is looked for when it is first
    // needed, and again each time it was not there: the user may have signed in meanwhile.
    // (Approving is never held up: the stage after it then says for itself that Claude Code is not ready.)
    const starts = action.do === 'start' || action.do === 'resume' || action.do === 'say';
    if (starts && !this.scripted && !director.busy) {
      if (this.claude.state !== 'ready') await this.checkClaude();
      if (this.claude.state !== 'ready') return;
    }
    switch (action.do) {
      case 'start':
        return director.start();
      case 'approve':
        return director.approve();
      case 'stop':
        return director.stop();
      case 'resume':
        return director.resume();
      case 'say':
        if (typeof action.words === 'string') director.say(action.words.slice(0, 2000));
        return;
      case 'back':
        if (typeof action.stage === 'string' && Object.hasOwn(stageNames, action.stage)) await director.back(action.stage);
        return;
      case 'configure': {
        const within = (value: unknown, least: number, most: number): number | null => (typeof value === 'number' && Number.isFinite(value) ? Math.round(Math.max(least, Math.min(most, value)) * 10) / 10 : null);
        const lufs = within(action.lufs, -30, -5);
        const ceilingDb = within(action.ceilingDb, -6, 0);
        // A target of the user's own: both numbers, within what a master can be
        const custom = action.target === 'Custom' && lufs !== null && ceilingDb !== null ? { name: 'Custom', lufs, ceilingDb } : null;
        const target = custom ?? targets.find((one) => one.name === action.target);
        const whole = (value: unknown, least: number, most: number): number | undefined => (typeof value === 'number' && Number.isInteger(value) ? Math.max(least, Math.min(most, value)) : undefined);
        const edits = whole(action.edits, 1, 200);
        const turns = whole(action.turns, 5, 400);
        director.configure({
          ...(action.mode === 'staged' || action.mode === 'finish' ? { mode: action.mode } : {}),
          ...(action.arrangement === 'keep' || action.arrangement === 'improve' || action.arrangement === 'new' ? { arrangement: action.arrangement } : {}),
          ...(target ? { target } : {}),
          limits: { ...(edits !== undefined ? { edits } : {}), ...(turns !== undefined ? { turns } : {}) },
        });
        return;
      }
      default:
        return;
    }
  }

  /** Stops what is under way, as the app closes. */
  async shutdown(): Promise<void> {
    this.director?.stop();
    await this.director?.settled();
  }
}
