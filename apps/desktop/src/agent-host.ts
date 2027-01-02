// The AI's work on the open project, kept by the main process: one director of stages per project, the state of
// the user's Claude Code, and what the window asks of both. The window sees none of the model's side: it is told
// where the work stands and says what the user pressed.
import { CLIS, createLlm, onPath, type FakeScript } from 'keeperkit/llm';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Director, noSaving, presets, sampleKinds, savingFrom, scanSamples, stageNames, startMcpServer, type AgentEngine, type McpServer, type Progress, type Sample, type Stage } from '../../../packages/agent/src/index.ts';
import { EFFORTS, MODELS, type ActionView, type AgentAction, type AgentView, type ClaudeView, type EffortName, type ModelName, type SoundRow, type SoundsView, type TargetView } from './agent-view.ts';

export interface AgentHostDeps {
  engine: AgentEngine;
  changed(view: AgentView): void;
  /** The app's own tests put a scripted model here. Never set otherwise. */
  scripted?(): ((stage: Stage, run: number) => FakeScript) | null;
  /** The app's own folder for its data: where the address and token for an AI from outside are written. */
  userData?: string;
  version?: string;
  /** Keeps a secret so that only this user on this computer reads it back: the system's own keychain. Without it no API key is kept. */
  secrets?: { available(): boolean; encrypt(text: string): Buffer; decrypt(data: Buffer): string };
  /** Makes the API client from the key. Tests put a stand-in here. */
  makeClient?(apiKey: string): unknown | Promise<unknown>;
  /** Looks whether Claude Code is there and signed in. Tests put a stand-in here. */
  lookForClaude?(): Promise<ClaudeView>;
  /** Asks the user for a folder, with the system's own dialog. null: they chose none. */
  pickFolder?(): Promise<string | null>;
}

/** The user's sample folder and what a scan found in it: the app's own, not a project's. */
interface Sounds {
  folder: string | null;
  scannedAt: string | null;
  samples: Sample[];
  unread: number;
  more: boolean;
}

const noSounds = (): Sounds => ({ folder: null, scannedAt: null, samples: [], unread: 0, more: false });

const isSample = (one: unknown): one is Sample => {
  const sample = one as Partial<Sample> | null;
  return (
    typeof sample === 'object' &&
    sample !== null &&
    typeof sample.id === 'string' &&
    typeof sample.file === 'string' &&
    typeof sample.name === 'string' &&
    (sampleKinds as readonly unknown[]).includes(sample.kind) &&
    (sample.sortedBy === 'app' || sample.sortedBy === 'user') &&
    (sample.key === null || typeof sample.key === 'string') &&
    [sample.seconds, sample.peakAtSeconds, sample.peakDb, sample.bytes, sample.modifiedMs].every((value) => typeof value === 'number' && Number.isFinite(value))
  );
};

/** A whole number, held within what it may be. undefined: it is none. */
const wholeWithin = (value: unknown, least: number, most: number): number | undefined => (typeof value === 'number' && Number.isInteger(value) ? Math.max(least, Math.min(most, value)) : undefined);

const noKey = 'The AI is set to run on an API key, but none is saved. Add one in Settings, or switch to Claude Code.';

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

/** A file written beside its name and put under it when it is whole: cut off in the middle, the old one stays. */
function writeWhole(file: string, text: string): void {
  writeFileSync(`${file}.new`, text);
  renameSync(`${file}.new`, file);
}

export class AgentHost {
  private readonly deps: AgentHostDeps;
  private director: Director | null = null;
  private folder: string | null = null;
  private claude: ClaudeView = { state: 'unknown', who: null, hint: null };
  private command: string | null = null;
  private looking: Promise<void> | null = null;

  /** What the AI runs on: the user's Claude Code, or their API key. */
  private use: 'claude-code' | 'api' = 'claude-code';
  /** Which model a run is given. Fable until the user chooses another: the owner's word while the app is being built (2027-01-01). */
  private model: ModelName = 'fable';
  /** How hard it thinks. High until the user chooses otherwise. */
  private effort: EffortName = 'high';
  /** How many edits and turns a stage may use: what every run starts with, whatever the project. */
  private limits = { edits: 40, turns: 80 };
  private held: string | null = null;
  private sounds: Sounds = noSounds();
  private scanning: { done: number; of: number } | null = null;
  private scanStopped = false;
  private soundsVersion = 0;

  constructor(deps: AgentHostDeps) {
    this.deps = deps;
    try {
      if (deps.userData) {
        const kept = JSON.parse(readFileSync(join(deps.userData, 'agent.json'), 'utf8')) as { use?: unknown; model?: unknown; effort?: unknown; edits?: unknown; turns?: unknown };
        if (kept.use === 'api') this.use = 'api';
        this.limits = { edits: wholeWithin(kept.edits, 1, 200) ?? this.limits.edits, turns: wholeWithin(kept.turns, 5, 400) ?? this.limits.turns };
        if (MODELS.includes(kept.model as ModelName)) this.model = kept.model as ModelName;
        if (EFFORTS.includes(kept.effort as EffortName)) this.effort = kept.effort as EffortName;
      }
    } catch {
      // No file yet, or one that cannot be read: Claude Code, as at first
    }
    try {
      if (deps.userData) {
        const kept = JSON.parse(readFileSync(join(deps.userData, 'sounds.json'), 'utf8')) as Partial<Sounds>;
        if (typeof kept.folder === 'string' && Array.isArray(kept.samples))
          this.sounds = { folder: kept.folder, scannedAt: typeof kept.scannedAt === 'string' ? kept.scannedAt : null, samples: kept.samples.filter(isSample), unread: wholeWithin(kept.unread, 0, 1e6) ?? 0, more: kept.more === true };
      }
    } catch {
      // No sample folder was chosen yet
    }
  }

  private keepSounds(): void {
    this.soundsVersion += 1;
    if (!this.deps.userData) return;
    mkdirSync(this.deps.userData, { recursive: true });
    writeWhole(join(this.deps.userData, 'sounds.json'), `${JSON.stringify(this.sounds)}\n`);
  }

  /** The sounds of the folder, as the settings page lists them. Asked for apart from the view: there can be thousands. */
  get soundRows(): SoundRow[] {
    return this.sounds.samples.map((sample) => ({ id: sample.id, name: sample.name, inside: sample.file.split('/').slice(0, -1).join('/'), kind: sample.kind, seconds: sample.seconds, key: sample.key, byUser: sample.sortedBy === 'user' }));
  }

  private get soundsView(): SoundsView {
    const counts = Object.fromEntries(sampleKinds.map((kind) => [kind, 0])) as SoundsView['counts'];
    for (const sample of this.sounds.samples) counts[sample.kind] += 1;
    return { folder: this.sounds.folder, scanning: this.scanning ? { ...this.scanning } : null, scannedAt: this.sounds.scannedAt, counts, unread: this.sounds.unread, more: this.sounds.more, version: this.soundsVersion };
  }

  /**
   * Measures the sounds of the folder, one after the other, and sorts them. It runs on the user's word only. A file
   * that has not changed since the scan before is not measured again, and what the user said a sound is stays.
   */
  private async scanSounds(): Promise<void> {
    const folder = this.sounds.folder;
    if (!folder || this.scanning) return;
    this.scanning = { done: 0, of: 0 };
    this.scanStopped = false;
    this.tell();
    let told = Date.now();
    try {
      const found = await scanSamples({
        engine: this.deps.engine,
        folder,
        known: this.sounds.samples,
        stopped: () => this.scanStopped || this.sounds.folder !== folder,
        onProgress: (done, of) => {
          this.scanning = { done, of };
          // Not for every sound: a folder has thousands
          if (Date.now() - told < 150 && done < of) return;
          told = Date.now();
          this.tell();
        },
      });
      if (this.sounds.folder !== folder) return;
      // Stopped part-way: what was known of the sounds it did not get to stays
      const reached = new Set(found.samples.map((sample) => sample.file));
      const rest = this.scanStopped ? this.sounds.samples.filter((sample) => !reached.has(sample.file)) : [];
      this.sounds = { folder, scannedAt: new Date().toISOString(), samples: [...found.samples, ...rest].sort((a, b) => a.file.localeCompare(b.file)), unread: found.unread, more: found.more };
      this.keepSounds();
    } finally {
      this.scanning = null;
      this.tell();
    }
    // Another folder was chosen while this one was scanned: that one has not been looked at yet
    if (this.sounds.folder && this.sounds.folder !== folder && !this.sounds.scannedAt) await this.scanSounds();
  }

  private async actOnSounds(action: Extract<AgentAction, { do: 'sounds-folder' | 'sounds-scan' | 'sounds-stop' | 'sounds-forget' | 'sound-kind' }>): Promise<void> {
    if (action.do === 'sounds-stop') {
      this.scanStopped = true;
      return;
    }
    if (action.do === 'sounds-scan') return this.scanSounds();
    if (action.do === 'sound-kind') {
      const sample = this.sounds.samples.find((one) => one.id === action.id);
      if (!sample || !(sampleKinds as readonly unknown[]).includes(action.kind) || this.scanning) return;
      sample.kind = action.kind;
      sample.sortedBy = 'user';
      this.keepSounds();
      return this.tell();
    }
    if (action.do === 'sounds-forget') {
      this.sounds = noSounds();
      this.keepSounds();
      return this.tell();
    }
    // Which folder it is comes from the system's own dialog, never from the page
    const folder = await this.deps.pickFolder?.();
    if (!folder || folder === this.sounds.folder) return;
    this.sounds = { ...noSounds(), folder };
    this.keepSounds();
    await this.scanSounds();
  }

  private get keyFile(): string | null {
    return this.deps.userData ? join(this.deps.userData, 'api-key') : null;
  }

  private get hasKey(): boolean {
    return !!this.keyFile && existsSync(this.keyFile);
  }

  /**
   * Keeps the user's API key, encrypted by the system's keychain, in the app's own folder. It is read back only
   * when a run begins, handed to the client that makes the calls, and held nowhere else: not in the window, a
   * log, the project or its runs files.
   */
  private setKey(given: unknown): void {
    const key = typeof given === 'string' ? given.trim() : '';
    const file = this.keyFile;
    if (!file || !this.deps.secrets?.available() || key.length < 8 || key.length > 400 || /\s/.test(key)) return;
    // Made before the old one goes: if the new key can't be kept, the old one stays
    const kept = this.deps.secrets.encrypt(key);
    mkdirSync(this.deps.userData!, { recursive: true });
    rmSync(`${file}.new`, { force: true });
    writeFileSync(`${file}.new`, kept, { mode: 0o600, flag: 'wx' });
    renameSync(`${file}.new`, file);
    this.held = null;
  }

  private setUse(use: unknown): void {
    if ((use !== 'claude-code' && use !== 'api') || !this.deps.userData || this.director?.busy) return;
    this.use = use;
    this.held = null;
    this.keep();
  }

  /** The model of the runs to come. Not changed while a run is under way: that run has its model. */
  private setModel(model: unknown): void {
    if (!MODELS.includes(model as ModelName) || !this.deps.userData || this.director?.busy) return;
    this.model = model as ModelName;
    this.keep();
  }

  private setEffort(effort: unknown): void {
    if (!EFFORTS.includes(effort as EffortName) || !this.deps.userData || this.director?.busy) return;
    this.effort = effort as EffortName;
    this.keep();
  }

  /** The limits of the runs to come. Not changed while a run is under way: that run has its limits. */
  private setLimits(edits: unknown, turns: unknown): void {
    if (this.director?.busy) return;
    this.limits = { edits: wholeWithin(edits, 1, 200) ?? this.limits.edits, turns: wholeWithin(turns, 5, 400) ?? this.limits.turns };
    this.director?.configure({ limits: this.limits });
    if (this.deps.userData) this.keep();
  }

  private keep(): void {
    mkdirSync(this.deps.userData!, { recursive: true });
    writeWhole(join(this.deps.userData!, 'agent.json'), `${JSON.stringify({ use: this.use, model: this.model, effort: this.effort, ...this.limits })}\n`);
  }

  private async client(): Promise<unknown> {
    const key = this.deps.secrets!.decrypt(readFileSync(this.keyFile!));
    if (this.deps.makeClient) return this.deps.makeClient(key);
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    // Named here, so that an address in the environment (set for another tool) does not get the user's key
    return new Anthropic({ apiKey: key, baseURL: 'https://api.anthropic.com' });
  }

  /** The project that is open, by its folder. null: none. A director is made for each, and reads where its work stood. */
  project(folder: string | null): void {
    // The engine being started again names no project for a moment: the work on the one that was open stays
    if (folder === null || folder === this.folder) return;
    this.director?.stop();
    this.folder = folder;
    this.outsideActions = [];
    const script = this.deps.scripted?.() ?? null;
    // The ways of spending fewer tokens are off in the app until the owner has compared a song with and without
    // them (docs/decisions/0020-fewer-tokens.md). GK_SAVE turns them on for a trial: "all", or names with commas.
    let saving = noSaving;
    try {
      saving = savingFrom(process.env.GK_SAVE);
    } catch {
      // A name that is not one of them: none is on
    }
    this.director = new Director({
      saving,
      engine: this.deps.engine,
      backend: script ? 'fake' : () => this.use,
      model: () => this.model,
      effort: () => this.effort,
      client: () => this.client(),
      ...(script ? { script } : {}),
      ...(this.command ? { command: this.command } : {}),
      runsFolder: join(folder, 'runs'),
      // The user's own risers and impacts, as they are when a run begins
      samples: () => (this.sounds.folder && this.sounds.samples.length && !this.scanning ? { folder: this.sounds.folder, samples: this.sounds.samples } : null),
      onChange: () => this.tell(),
    });
    // The limits are the app's, not the project's: a project opened again runs on what Settings says now
    this.director.configure({ limits: this.limits });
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
      flair: progress?.flair ?? 'none',
      arrangementOpen: !!progress && progress.stages.filter((one) => one.stage !== 'prepare').every((one) => one.status === 'todo' || one.status === 'skipped'),
      // Not the commands a moment is made of: the window has no use for them
      moments: (progress?.moments ?? []).map(({ id, sectionId, sectionName, bar, words, why, state, stepBefore, stepAfter, revision, at }) => ({ id, sectionId, sectionName, bar, words, why, state, stepBefore, stepAfter, revision, at })),
      momentsOpen: this.director?.momentsOpen ?? false,
      tryingAt: progress?.tryingAt ?? null,
      target: progress?.target ?? presets.streaming,
      targets,
      limits: { ...this.limits },
      stages: (progress?.stages ?? []).map((one, index, all) => ({
        stage: one.stage,
        fromCheckpointId: all.slice(0, index).reduce<string | null>((from, before) => before.checkpointId ?? from, progress?.startCheckpointId ?? null),
        name: stageNames[one.stage],
        status: one.status,
        edits: one.actions.length,
        kept: one.actions.filter((action) => action.outcome === 'kept').length,
        turns: one.turns,
        tokens: one.tokens,
        costUsd: one.costUsd,
        pausedWhy: one.paused?.why ?? null,
        pausedMessage: one.paused?.message ?? null,
        checks: one.checks.map((check) => ({ ok: check.ok, must: check.must, words: check.words })),
      })),
      running: progress?.running ?? null,
      working: progress?.working ? { reason: progress.working.reason, goal: progress.working.goal, trackIds: touched('trackId'), pluginIds: touched('pluginId'), clipIds: touched('clipId') } : null,
      since: progress?.since ?? null,
      turn: progress?.turn ?? 0,
      chat: (progress?.chat ?? []).map((line) => ({ from: line.from, kind: line.kind, words: line.words, stage: line.stage, at: line.at, needsEar: line.needsEar ?? [], problems: line.problems ?? [], options: line.options ?? [] })),
      actions: [
        ...(progress?.stages ?? []).flatMap((one) => one.actions.map((action) => ({ step: action.step, stage: one.stage, goal: action.goalWords, before: action.before, after: action.after, outcome: action.outcome }))),
        ...this.outsideActions,
      ],
      claude: this.scripted ? { state: 'ready', who: null, hint: null } : this.claude,
      scripted: this.scripted,
      runsOn: { use: this.use, model: this.model, effort: this.effort, hasKey: this.hasKey, canKeep: !!this.deps.secrets?.available() && !!this.deps.userData, held: this.held },
      outside: { on: !!this.outside, address: this.outside?.url ?? null, file: this.outside ? this.outsideFile : null, stage: this.outsideStage },
      sounds: this.soundsView,
    };
  }

  private tell(): void {
    this.deps.changed(this.view);
  }

  private outside: McpServer | null = null;
  private outsideStage: string | null = null;
  private outsideKey: Stage | null = null;
  /** What the edits of a client from outside measured, for the list in the window. */
  private outsideActions: ActionView[] = [];
  private switching = false;

  private get outsideFile(): string | null {
    return this.deps.userData ? join(this.deps.userData, 'mcp.json') : null;
  }

  /**
   * Opens or closes the door for an AI from outside. It is closed when the app starts, every time. Open, the address
   * and the token are in a file in the app's own folder, for the user to point their client at; the token is made
   * anew each time and is given to nothing else: not to the window, a log or a command line.
   */
  private async setOutside(on: boolean): Promise<void> {
    const file = this.outsideFile;
    if (on === !!this.outside || this.switching || !file) return;
    this.switching = true;
    try {
      if (!on) {
        await this.outside!.stop();
        this.outside = null;
        this.outsideStage = null;
        rmSync(file, { force: true });
      } else {
        const server = await startMcpServer({
          engine: this.deps.engine,
          busy: () => this.director?.busy ?? false,
          ...(this.deps.version ? { version: this.deps.version } : {}),
          target: () => this.director?.progress.target ?? presets.streaming,
          limits: () => this.director?.progress.limits ?? {},
          arrangement: () => (this.director?.progress.arrangement === 'new' ? 'new' : 'improve'),
          flair: () => this.director?.progress.flair ?? 'none',
          momentsOnly: () => this.director?.progress.arrangement === 'keep',
          moments: () => this.director?.progress.moments ?? [],
          onMoments: (moments) => this.director?.momentsAre(moments),
          onStage: (stage, state) => {
            this.outsideStage = state === 'begun' ? stageNames[stage] : null;
            this.outsideKey = stage;
            this.tell();
          },
          onAction: (action) => {
            this.outsideActions.push({ step: action.step, stage: this.outsideKey ?? 'mix', goal: action.goalWords, before: action.before, after: action.after, outcome: action.outcome });
            this.tell();
          },
        });
        try {
          mkdirSync(this.deps.userData!, { recursive: true });
          // Made anew, so that the file is only the user's to read from its first byte (where the system knows of that)
          rmSync(file, { force: true });
          writeFileSync(file, `${JSON.stringify({ url: server.url, token: server.token }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
        } catch (error) {
          await server.stop();
          throw error;
        }
        this.outside = server;
      }
    } finally {
      this.switching = false;
      this.tell();
    }
  }

  /** Looks whether Claude Code is there and signed in. It asks the user's own `claude`; nothing of it is kept. */
  checkClaude(): Promise<void> {
    if (this.scripted) return Promise.resolve();
    // One look at a time. Whoever asks while one is on its way waits for that one: a Start pressed while the page
    // of the brief is still looking must not come back as if Claude Code were not there.
    this.looking ??= (async () => {
      try {
        this.claude = { state: 'checking', who: this.claude.who, hint: null };
        this.tell();
        this.claude = await (this.deps.lookForClaude ?? (() => this.lookForClaude()))();
      } catch (error) {
        this.claude = { state: 'signed-out', who: null, hint: error instanceof Error ? error.message : String(error) };
      } finally {
        this.looking = null;
        this.tell();
      }
    })();
    return this.looking;
  }

  private async lookForClaude(): Promise<ClaudeView> {
    this.command = findClaude();
    if (!this.command) return { state: 'missing', who: null, hint: 'Install Claude Code (claude.com/claude-code), then check again.' };
    const llm = createLlm({ backend: 'claude-code', command: this.command, ignoreApiKeys: true });
    try {
      const status = await llm.status();
      return status?.loggedIn ? { state: 'ready', who: status.who, hint: null } : { state: 'signed-out', who: null, hint: llm.signInHint() };
    } catch (error) {
      return { state: 'signed-out', who: null, hint: error instanceof Error ? error.message : llm.signInHint() };
    }
  }

  /** What the user pressed or wrote. Anything that is not one of the known actions does nothing. */
  async act(asked: unknown): Promise<void> {
    if (typeof asked !== 'object' || asked === null) return;
    const action = asked as AgentAction;
    if (action.do === 'check-claude') return this.checkClaude();
    if (action.do === 'outside') return this.setOutside(action.on === true);
    if (action.do === 'limits') {
      this.setLimits(action.edits, action.turns);
      return this.tell();
    }
    if (action.do === 'sounds-folder' || action.do === 'sounds-scan' || action.do === 'sounds-stop' || action.do === 'sounds-forget' || action.do === 'sound-kind') return this.actOnSounds(action);
    if (action.do === 'runs-on' || action.do === 'model' || action.do === 'effort' || action.do === 'api-key' || action.do === 'api-key-clear') {
      if (action.do === 'runs-on') this.setUse(action.use);
      else if (action.do === 'model') this.setModel(action.model);
      else if (action.do === 'effort') this.setEffort(action.effort);
      else if (action.do === 'api-key') this.setKey(action.key);
      else if (this.keyFile) rmSync(this.keyFile, { force: true });
      return this.tell();
    }
    const director = this.director;
    if (!director) return;
    // Anything that sets the AI to work needs Claude Code there and signed in. It is looked for when it is first
    // needed, and again each time it was not there: the user may have signed in meanwhile.
    // (Approving is never held up: the stage after it then says for itself that Claude Code is not ready.)
    const starts = action.do === 'start' || action.do === 'resume' || action.do === 'say' || (action.do === 'moment' && action.what === 'another');
    if (starts && !this.scripted && !director.busy) {
      if (this.use === 'api') {
        // The user's own key: Claude Code is not asked for, and nothing begins without a key
        this.held = this.hasKey && this.deps.secrets?.available() ? null : noKey;
        if (this.held) return this.tell();
      } else {
        if (this.claude.state !== 'ready') await this.checkClaude();
        if (this.claude.state !== 'ready') return;
        // The look can take seconds, and another project may have been opened meanwhile. What was pressed was
        // pressed for the project that was open then: its work is stopped, and the engine holds another project now.
        if (this.director !== director) return;
      }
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
      case 'moment':
        if (typeof action.id === 'string' && (action.what === 'keep' || action.what === 'drop' || action.what === 'back' || action.what === 'another')) await director.moment(action.id, action.what, typeof action.word === 'string' ? action.word : '');
        return;
      case 'configure': {
        const within = (value: unknown, least: number, most: number): number | null => (typeof value === 'number' && Number.isFinite(value) ? Math.round(Math.max(least, Math.min(most, value)) * 10) / 10 : null);
        const lufs = within(action.lufs, -30, -5);
        const ceilingDb = within(action.ceilingDb, -6, 0);
        // A target of the user's own: both numbers, within what a master can be
        const custom = action.target === 'Custom' && lufs !== null && ceilingDb !== null ? { name: 'Custom', lufs, ceilingDb } : null;
        const target = custom ?? targets.find((one) => one.name === action.target);
        director.configure({
          ...(action.mode === 'staged' || action.mode === 'finish' ? { mode: action.mode } : {}),
          ...(action.arrangement === 'keep' || action.arrangement === 'improve' || action.arrangement === 'new' ? { arrangement: action.arrangement } : {}),
          ...(action.flair === 'none' || action.flair === 'little' || action.flair === 'plenty' ? { flair: action.flair } : {}),
          ...(target ? { target } : {}),
        });
        return;
      }
      default:
        return;
    }
  }

  /** Stops what is under way, as the app closes. */
  /**
   * The project is about to be let go of, or another opened: the AI's work on this one is stopped and seen to its
   * end first, so that nothing of it reaches the other. Not waited for longer than twenty seconds.
   */
  async leave(): Promise<void> {
    if (!this.director?.busy) return;
    this.director.stop();
    await Promise.race([this.director.settled(), new Promise((done) => setTimeout(done, 20000))]);
  }

  async shutdown(): Promise<void> {
    if (this.outside) await this.setOutside(false).catch(() => undefined);
    this.director?.stop();
    await this.director?.settled();
  }
}
