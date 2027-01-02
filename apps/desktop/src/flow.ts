// The way into a project and out of it: opening one, making one from an Ableton project or a folder of recordings,
// the import report, and the export. And the settings, as far as there are any: the plugins. The main process
// keeps this, because all of it is about places on the disk, and the page does not choose places: each one comes
// from a dialog of the system, asked for here.
//
// Nothing in here needs Electron: the dialog and the engine are handed in, and the tests run it under Node.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { leaveProjectFile } from './project-file.ts';
import { listStems, matchStems, planLiveSetImport, readLiveSet, runLiveSetImport, type LiveSetSummary } from '../../../packages/ableton-import/src/index.ts';
import { AUDIO_ENDINGS, ROLE_NAMES, listFiles, propose, runFileImport, type Proposal } from '../../../packages/file-import/src/index.ts';
import type { AudioDevices, Commands, EngineClient, PluginProfile } from '../../../packages/protocol/src/index.ts';
import type { AudioView, FilesRow, FlowAction, FlowView, LearnedView, ListeningView, NeedsAudio, PluginRow, RecentView, ScanView, Screen, TaskView } from './flow-view.ts';
import type { LearnAction, LearnView } from './learn-view.ts';

export interface FlowDeps {
  /** A command to the engine. */
  command: EngineClient['command'];
  /** Asks the user for a folder with the system's own dialog. null: they closed it without picking one. */
  pickFolder(title: string): Promise<string | null>;
  /** Where the app keeps what is its own: here, the list of projects that were open. */
  userData: string;
  /** Where new projects are made, each in a folder of its own. */
  projects: string;
  /** Where a scan looks for plugins. null: the system's usual VST3 folders, which the engine knows. */
  pluginFolders: string[] | null;
  /** Listening to plugins, where the app can: asked to start with plugin ids, or to stop. */
  listen?(action: LearnAction): Promise<void>;
  /** Shows a file in its folder, with the system's own file manager. */
  showFile?(path: string): void;
  /** Has the engine let go of the project it holds: after it, none is open there. */
  letGo?(): Promise<void>;
  /** Told whenever what the page shows has changed. */
  changed(view: FlowView): void;
}

/** What listening found, as the settings say it. */
function learnedOf(profile: PluginProfile): LearnedView | null {
  const learned = profile.learned;
  return learned ? { heard: learned.heard, settings: learned.parameters.length, at: learned.at, stale: learned.stale ?? false } : null;
}

/** A row of the settings' list of plugins, with what the page is not told: what the engine calls it and where it is. */
interface KnownPlugin extends PluginRow {
  id: string | null;
  file: string | null;
}

interface Recent {
  folder: string;
  name: string;
  from: 'ableton' | 'files' | null;
  opened: string;
}

const user = { source: 'user' } as const;
const RECENT_KEPT = 12;
/** A folder with more files than this is not a song. */
const MOST_FILES = 20_000;
/** A part that is not brought in. */
export const LEFT_OUT = 'left out';
/** What a part can be: the roles the names are read for, and one for everything else. */
export const ROLES: readonly string[] = [...ROLE_NAMES, 'other'];

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const words = (error: unknown): string => (error instanceof Error ? error.message : String(error));
/** Why an import ended: because it was asked to, said in the app's own words, or as the error says. */
const stoppedBy = (stopper: AbortController, error: unknown): unknown => (stopper.signal.aborted && error === stopper.signal.reason ? new Error('The import was cancelled.') : error);

/** A name that can be a folder or a file on every system. */
export function safeName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 80).trim();
  return cleaned && !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned) ? cleaned : 'Song';
}

/** `base` with `ending`, or with a number before the ending if that is taken. */
function free(base: string, ending = ''): string {
  let path = `${base}${ending}`;
  for (let n = 2; existsSync(path); n++) path = `${base} ${n}${ending}`;
  return path;
}

const isProject = (folder: string): boolean => existsSync(join(folder, 'project.json'));

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The Live Sets in a folder itself, the one saved last first. */
function setsIn(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.als$/i.test(entry.name))
    .map((entry) => ({ path: join(folder, entry.name), saved: statSync(join(folder, entry.name)).mtimeMs }))
    .sort((a, b) => b.saved - a.saved || (a.path < b.path ? -1 : 1))
    .map((entry) => entry.path);
}

interface PendingFiles {
  root: string;
  proposal: Proposal;
  /** For each part of the proposal: its role, "unknown", or LEFT_OUT. */
  roles: string[];
  bpm: number;
  name: string;
}

interface PendingSet {
  folder: string;
  sets: string[];
  chosen: number;
  summary: LiveSetSummary;
  withStems: boolean;
  stemsFolder: string | null;
  stems: string[];
  /** Folders the user pointed to for samples that were not found. */
  approved: string[];
}

interface Exporting {
  folder: string | null;
  bitDepth: 16 | 24 | 32;
  seconds: number;
  sampleRate: number;
  state: 'ready' | 'running' | 'done' | 'failed';
  progress: number;
  jobId: string | null;
  file: string | null;
  message: string | null;
}

export class Flow {
  private readonly deps: FlowDeps;
  private screen: Screen = { at: 'welcome' };
  private recent: Recent[] = [];
  private problem: string | null = null;
  private open: { folder: string; name: string } | null = null;
  private files: PendingFiles | null = null;
  private set: PendingSet | null = null;
  /** The import that runs, for the one who wants it stopped. */
  private importing: AbortController | null = null;
  private exporting: Exporting | null = null;
  /** The rows of the settings' list of plugins, each with what the engine calls it. */
  private plugins: KnownPlugin[] = [];
  private listens = false;
  /** Where the listening to plugins stands, as it was last told. What a row says of it is taken from here, whenever the rows are made. */
  private learn: LearnView = { running: false, items: [] };
  /** The plugin whose own page is open: what the engine calls it, its profile as last read, and which of its settings the page shows. */
  private pluginOpen: { id: string; profile: PluginProfile; shown: Set<string> } | null = null;
  /** The plugin whose page was open last, its row, and when the page was left (null while it is open). */
  private pluginLast: { open: { id: string; profile: PluginProfile; shown: Set<string> }; row: number; leftAt: number | null } | null = null;
  /** The user's words on a plugin, as they are being kept: one after the other, and before anything else is taken. */
  private wording: Promise<void> = Promise.resolve();
  /** Kept beside the page: a scan goes on when the settings are closed. */
  private scan: ScanView & { jobId: string | null } = { state: 'idle', looked: 0, found: 0, blocked: 0, skipped: 0, message: null, jobId: null };
  /** The sound outputs, as the engine last gave them. */
  private audio: AudioDevices | null = null;
  /** The page the settings were opened from. */
  private settingsFrom: 'welcome' | 'project' = 'welcome';
  /** One thing at a time: what is pressed while a dialog is up, or an import runs, is not taken. */
  private busy = false;

  constructor(deps: FlowDeps) {
    this.deps = deps;
    this.recent = this.readRecent();
  }

  get view(): FlowView {
    const recent: RecentView[] = this.recent.map(({ name, from, opened }) => ({ name, from, opened }));
    return { screen: this.screen, recent, problem: this.problem, roles: [...ROLES], open: this.open?.name ?? null };
  }

  /** Something the user pressed on one of the pages, or chose in the menu. What is not an action is not taken. */
  async act(action: unknown): Promise<void> {
    if (typeof action !== 'object' || action === null) return;
    const asked = action as FlowAction;
    // These are for while something runs
    if (asked.do === 'dismiss') return this.show({ problem: null });
    if (asked.do === 'import-cancel') return this.cancelImport();
    if (asked.do === 'export-cancel') return this.cancelExport();
    if (asked.do === 'scan-stop') return this.stopScan();
    // Typed words are kept whatever else is going on, in the order they came: the press that leaves the page comes
    // right behind the last of them
    if (asked.do === 'plugin-words') return this.keepWords(asked);
    if (this.busy) return;
    this.busy = true;
    try {
      await this.wording;
      await this.take(asked);
    } catch (error) {
      this.show({ problem: words(error) });
    } finally {
      this.busy = false;
    }
  }

  /** Opens the project in a folder, as when the app is started on one. */
  async openFolder(folder: string): Promise<void> {
    try {
      if (!isProject(folder)) throw new Error(`"${basename(folder)}" is not a Groovekeeper project: there is no project.json in it.`);
      const { project } = await this.deps.command('project.open', { meta: user, folder });
      this.opened(folder, project.name, project.source ?? null);
      this.show({ screen: { at: 'project' }, problem: null });
    } catch (error) {
      this.notOpening();
      throw error;
    }
  }

  /**
   * A project is on its way in from the page a song is started from: the app was started on it, or its file was
   * double-clicked. That page is not shown in between, as if the project had not been asked for: the window says
   * which project it is opening.
   */
  opening(folder: string): void {
    if (this.screen.at !== 'welcome' || !isProject(folder)) return;
    const name = this.recent.find((one) => one.folder === folder)?.name ?? basename(folder);
    this.show({ screen: { at: 'opening', name } });
  }

  /** It did not come to that: back to where a song is started from. */
  notOpening(): void {
    if (this.screen.at === 'opening') this.show({ screen: { at: 'welcome' } });
  }

  /**
   * A project that was asked for from outside the window: by a double-click on its file, or by the words the app
   * was started with. It is opened unless something runs here that it would cut off, and that is said.
   */
  async openAsked(folder: string, aiAtWork = false): Promise<void> {
    if (this.open?.folder === folder && this.screen.at === 'project') return;
    const name = basename(folder);
    if (this.busy) return this.show({ problem: `"${name}" was not opened: something is still running here. Open it again when that has ended.` });
    if (aiAtWork) return this.show({ problem: `"${name}" was not opened: the AI is at work on the project that is open. Stop it first, then open the other one.` });
    this.busy = true;
    try {
      this.opening(folder);
      await this.openFolder(folder);
    } catch (error) {
      this.show({ problem: words(error) });
    } finally {
      this.busy = false;
    }
  }

  /** What was dropped on the window: a folder, a Live Set, or audio files. */
  async dropped(paths: unknown): Promise<void> {
    if (this.busy || this.screen.at !== 'welcome') return;
    if (!Array.isArray(paths) || !paths.length || !paths.every((path) => typeof path === 'string' && path.length > 0)) return;
    this.busy = true;
    try {
      const given = (paths as string[]).map((path) => resolve(path));
      const one = given.length === 1 ? given[0]! : null;
      if (one && isFolder(one)) {
        if (isProject(one)) await this.openFolder(one);
        else if (setsIn(one).length) await this.setFrom(one, null);
        else this.filesFrom(one, listFiles(one, 6, MOST_FILES));
      } else if (one && /\.als$/i.test(one)) {
        await this.setFrom(dirname(one), one);
      } else {
        const audio = given.filter((path) => AUDIO_ENDINGS.includes(extname(path).slice(1).toLowerCase()) && !isFolder(path));
        if (!audio.length) throw new Error('Nothing that was dropped is a folder, a Live Set or an audio file.');
        // The folder all of them are in
        let root = dirname(audio[0]!);
        while (!audio.every((path) => path.startsWith(root.endsWith(sep) ? root : root + sep))) {
          if (dirname(root) === root) throw new Error('The files are on different drives. Drop them from one folder.');
          root = dirname(root);
        }
        this.filesFrom(root, audio.map((path) => relative(root, path).split(sep).join('/')));
      }
    } catch (error) {
      this.show({ problem: words(error) });
    } finally {
      this.busy = false;
    }
  }

  private async take(asked: FlowAction): Promise<void> {
    const at = this.screen.at;
    switch (asked.do) {
      case 'open-recent': {
        const recent = Number.isInteger(asked.index) ? this.recent[asked.index] : undefined;
        if (at !== 'welcome' || !recent) return;
        if (!isProject(recent.folder)) {
          this.recent = this.recent.filter((one) => one !== recent);
          this.writeRecent();
          throw new Error(`"${recent.name}" is no longer where it was, and was taken off the list.`);
        }
        return this.openFolder(recent.folder);
      }
      case 'open-project': {
        if (at !== 'welcome') return;
        const folder = await this.deps.pickFolder('Open a Groovekeeper project');
        if (folder) await this.openFolder(folder);
        return;
      }
      case 'pick-set': {
        if (at !== 'welcome') return;
        const folder = await this.deps.pickFolder('Pick the Ableton project folder');
        if (folder) await this.setFrom(folder, null);
        return;
      }
      case 'pick-files': {
        if (at !== 'welcome') return;
        const folder = await this.deps.pickFolder('Pick the folder with your audio files');
        if (folder) this.filesFrom(folder, listFiles(folder, 6, MOST_FILES));
        return;
      }
      case 'choose-set': {
        const set = this.set;
        if (at !== 'set' || !set || !Number.isInteger(asked.index) || !set.sets[asked.index] || asked.index === set.chosen) return;
        set.summary = await readLiveSet(set.sets[asked.index]!, { projectFolder: set.folder, approvedFolders: set.approved });
        set.chosen = asked.index;
        return this.show({ screen: this.setScreen(set) });
      }
      case 'stems': {
        if (at !== 'set' || !this.set || typeof asked.with !== 'boolean') return;
        this.set.withStems = asked.with;
        return this.show({ screen: this.setScreen(this.set) });
      }
      case 'pick-stems': {
        const set = this.set;
        if (at !== 'set' || !set) return;
        const folder = await this.deps.pickFolder('Pick the folder of tracks exported from Live');
        if (!folder) return;
        set.stems = listStems(folder);
        set.stemsFolder = folder;
        set.withStems = true;
        return this.show({ screen: this.setScreen(set), problem: set.stems.length ? null : `There are no audio files in "${basename(folder)}".` });
      }
      case 'approve-folder': {
        const set = this.set;
        if (at !== 'set' || !set) return;
        const folder = await this.deps.pickFolder('Pick the folder with the missing samples');
        if (!folder) return;
        set.approved = [...set.approved, folder];
        set.summary = await readLiveSet(set.sets[set.chosen]!, { projectFolder: set.folder, approvedFolders: set.approved });
        return this.show({ screen: this.setScreen(set) });
      }
      case 'role': {
        const files = this.files;
        if (at !== 'files' || !files || !Number.isInteger(asked.row) || asked.row < 0 || asked.row >= files.roles.length) return;
        if (asked.role !== LEFT_OUT && !ROLES.includes(asked.role)) return;
        files.roles[asked.row] = asked.role;
        return this.show({ screen: this.filesScreen(files) });
      }
      case 'tempo': {
        if (at !== 'files' || !this.files || typeof asked.bpm !== 'number' || !(asked.bpm >= 20 && asked.bpm <= 400)) return;
        this.files.bpm = Math.round(asked.bpm * 100) / 100;
        return this.show({ screen: this.filesScreen(this.files) });
      }
      case 'import':
        if (at === 'files' && this.files) return this.importFiles(this.files);
        if (at === 'set' && this.set) return this.importSet(this.set);
        return;
      case 'back':
      case 'continue':
      case 'welcome': {
        if (asked.do === 'welcome' && at !== 'project') return;
        if (at === 'export' && this.exporting?.state === 'running') return;
        this.files = null;
        this.set = null;
        this.exporting = null;
        // From the welcome page, back is to the project that is open. From everywhere else it is where one came from.
        const toProject = this.open !== null && asked.do !== 'welcome' && (at === 'welcome' || at === 'report' || at === 'export');
        return this.show({ screen: toProject ? { at: 'project' } : { at: 'welcome' }, problem: null });
      }
      case 'report': {
        if (at !== 'project' || !this.open) return;
        const { project } = await this.deps.command('project.getState', { meta: user, detail: 'full' });
        if (!project?.importReport) throw new Error('This project has no import report.');
        const about = project.source === 'ableton' ? 'Made from an Ableton project' : project.source === 'files' ? 'Made from audio files' : '';
        return this.show({ screen: { at: 'report', name: project.name, about, report: project.importReport, fresh: false } });
      }
      case 'export': {
        if (at !== 'project' || !this.open) return;
        const [{ project }, transport] = await Promise.all([this.deps.command('project.getState', { meta: user, detail: 'full' }), this.deps.command('transport.get', { meta: user })]);
        if (!project) return;
        if (!(transport.lengthSeconds > 0)) throw new Error('There is nothing to export yet: the project has no audio.');
        this.exporting = { folder: null, bitDepth: 24, seconds: transport.lengthSeconds, sampleRate: project.sampleRate, state: 'ready', progress: 0, jobId: null, file: null, message: null };
        return this.show({ screen: this.exportScreen() });
      }
      case 'export-folder': {
        if (at !== 'export' || !this.exporting || this.exporting.state === 'running') return;
        const folder = await this.deps.pickFolder('Pick the folder to export to');
        if (!folder) return;
        this.exporting.folder = folder;
        return this.show({ screen: this.exportScreen() });
      }
      case 'bit-depth': {
        if (at !== 'export' || !this.exporting || this.exporting.state === 'running' || ![16, 24, 32].includes(asked.bits)) return;
        this.exporting.bitDepth = asked.bits;
        return this.show({ screen: this.exportScreen() });
      }
      case 'export-run':
        if (at === 'export' && this.exporting && this.exporting.state !== 'running') return this.runExport(this.exporting);
        return;
      case 'export-show':
        // Only the file this export wrote: the page names no other place
        if (at === 'export' && this.exporting?.state === 'done' && this.exporting.file) this.deps.showFile?.(this.exporting.file);
        return;
      case 'settings': {
        if (at !== 'welcome' && at !== 'project') return;
        this.settingsFrom = at;
        const [audio, plugins] = [(await this.deps.command('audio.getDevices', { meta: user })).audio, await this.readPlugins()];
        this.audio = audio;
        this.keep(plugins);
        return this.show({ screen: this.settingsScreen(), problem: null });
      }
      case 'settings-close': {
        if (at !== 'settings') return;
        return this.show({ screen: this.settingsFrom === 'project' && this.open ? { at: 'project' } : { at: 'welcome' }, problem: null });
      }
      case 'scan': {
        if (at !== 'settings' || this.scan.state === 'running') return;
        return this.runScan(this.deps.pluginFolders, false);
      }
      case 'scan-again': {
        const row = this.plugins[asked.row];
        if (at !== 'settings' || this.scan.state === 'running' || row?.state !== 'blocked' || !row.file) return;
        return this.runScan([row.file], true);
      }
      case 'audio-type':
      case 'audio-output':
      case 'audio-rate':
      case 'audio-buffer': {
        if (at !== 'settings' || !this.audio || this.audio.fixed) return;
        // Only what the engine itself offered is asked for
        const types = this.audio.types;
        const now = this.audio.current;
        let choice: { type?: string; output?: string; sampleRate?: number; bufferSize?: number } | null = null;
        if (asked.do === 'audio-type' && types.some((one) => one.name === asked.type)) choice = { type: asked.type };
        if (asked.do === 'audio-output' && types.find((one) => one.name === now?.type)?.outputs.includes(asked.output)) choice = { type: now!.type, output: asked.output };
        if (asked.do === 'audio-rate' && now?.sampleRates.includes(asked.hz)) choice = { sampleRate: asked.hz };
        if (asked.do === 'audio-buffer' && now?.bufferSizes.includes(asked.samples)) choice = { bufferSize: asked.samples };
        if (!choice) return;
        try {
          this.audio = (await this.deps.command('audio.setDevice', { meta: user, ...choice })).audio;
        } catch (error) {
          // What is in use now is to be shown as it is, whatever was asked for
          this.audio = (await this.deps.command('audio.getDevices', { meta: user })).audio;
          this.show({ screen: this.settingsScreen() });
          throw error;
        }
        return this.show({ screen: this.settingsScreen(), problem: null });
      }
      case 'test-tone': {
        if (at !== 'settings' || !this.audio?.current) return;
        await this.deps.command('audio.testTone', { meta: user });
        return;
      }
      case 'ai-may-use': {
        const row = this.plugins[asked.row];
        if ((at !== 'settings' && at !== 'plugin') || row?.state !== 'ready' || !row.id || typeof asked.on !== 'boolean') return;
        // A plugin the AI may not use is not one it may see either: that word goes with this one when it is taken back
        const { profile } = await this.deps.command('plugin.setProfile', { meta: user, plugin: row.id, aiMayUse: asked.on, ...(asked.on ? {} : { aiMayLook: false }) });
        this.read(row, profile);
        return this.show({ screen: this.pluginsScreen() });
      }
      case 'ai-may-look': {
        const row = this.plugins[asked.row];
        if ((at !== 'settings' && at !== 'plugin') || row?.state !== 'ready' || !row.id || !row.aiMayUse || typeof asked.on !== 'boolean') return;
        const { profile } = await this.deps.command('plugin.setProfile', { meta: user, plugin: row.id, aiMayLook: asked.on });
        this.read(row, profile);
        return this.show({ screen: this.pluginsScreen() });
      }
      case 'plugin-open': {
        const row = this.plugins[asked.row];
        if (at !== 'settings' || row?.state !== 'ready' || !row.id) return;
        const { profile } = await this.deps.command('plugin.getProfile', { meta: user, plugin: row.id });
        // The settings the AI is shown. The rest are there when they are asked for.
        this.pluginOpen = { id: row.id, profile, shown: new Set(profile.parameters.filter((one) => one.matters).map((one) => one.id)) };
        this.pluginLast = { open: this.pluginOpen, row: asked.row, leftAt: null };
        this.read(row, profile);
        return this.show({ screen: this.pluginScreen(), problem: null });
      }
      case 'plugin-close': {
        if (at !== 'plugin') return;
        this.pluginOpen = null;
        if (this.pluginLast) this.pluginLast.leftAt = Date.now();
        // A scan may have ended meanwhile
        this.keep(await this.readPlugins());
        return this.show({ screen: this.settingsScreen(), problem: null });
      }
      case 'plugin-more': {
        if (at !== 'plugin' || !this.pluginOpen) return;
        for (const parameter of this.pluginOpen.profile.parameters) this.pluginOpen.shown.add(parameter.id);
        return this.show({ screen: this.pluginScreen() });
      }
      case 'plugin-matters': {
        const open = this.pluginOpen;
        const row = this.plugins.find((one) => one.id === open?.id);
        const parameter = open?.profile.parameters.find((one) => one.id === asked.setting && open.shown.has(one.id));
        if (at !== 'plugin' || !open || !row || !parameter || typeof asked.on !== 'boolean') return;
        const { profile } = await this.deps.command('plugin.setProfile', { meta: user, plugin: open.id, matters: { [parameter.id]: asked.on } });
        this.read(row, profile);
        return this.show({ screen: this.pluginScreen() });
      }
      case 'listen':
      case 'listen-all': {
        if ((at !== 'settings' && !(at === 'plugin' && asked.do === 'listen')) || this.listens || !this.deps.listen) return;
        // One that was asked for; or every one the AI may use that has not been listened to as it is now
        const rows = asked.do === 'listen' ? [this.plugins[asked.row]] : this.plugins.filter((row) => row.aiMayUse && (!row.learned || row.learned.stale));
        const ids = rows.filter((row) => row?.state === 'ready').map((row) => row!.id).filter((id): id is string => !!id);
        if (ids.length) await this.deps.listen({ do: 'start', plugins: ids });
        return;
      }
      case 'listen-stop': {
        if (at !== 'settings' || !this.deps.listen) return;
        await this.deps.listen({ do: 'stop' });
        return;
      }
      default:
        return;
    }
  }

  /** Where the listening to plugins stands, told by the one who does it. What was learned is read from the engine. */
  async learning(view: LearnView): Promise<void> {
    const before = this.learn;
    this.learn = view;
    this.listens = view.running;
    for (const row of this.plugins) row.listening = this.listeningOf(row.id);
    for (const item of view.items) {
      // Read once, when it has just ended
      const was = before.items.find((one) => one.plugin === item.plugin);
      if (item.state !== 'done' || !was || was.state === 'done' || !this.plugins.some((row) => row.id === item.plugin)) continue;
      const { profile } = await this.deps.command('plugin.getProfile', { meta: user, plugin: item.plugin });
      // Into the row as it is now: the rows may have been read anew while the engine was asked
      const row = this.plugins.find((one) => one.id === item.plugin);
      if (row) this.read(row, profile);
    }
    if (this.screen.at === 'settings' || this.screen.at === 'plugin') this.show({ screen: this.pluginsScreen() });
  }

  /** What a plugin's row says of the listening to it: while it waits or is listened to, and after that went wrong or was stopped. */
  private listeningOf(id: string | null): ListeningView | null {
    const item = id === null ? undefined : this.learn.items.find((one) => one.plugin === id);
    if (!item || item.state === 'done') return null;
    return { state: item.state, done: item.done, of: item.of, setting: item.parameter, problem: item.problem };
  }

  /**
   * Rows that were just read from the engine become the list. Reading them takes a while, and the one who listens
   * may have said something meanwhile, its last word among it: so what a row says of the listening is not carried
   * over from the row before it, but taken from what was last told, here, in the same breath as the rows are kept.
   */
  private keep(rows: KnownPlugin[]): void {
    for (const row of rows) row.listening = this.listeningOf(row.id);
    this.plugins = rows;
  }

  /** What the engine says of a plugin now, taken into its row and, if its own page is open, into that. */
  private read(row: KnownPlugin, profile: PluginProfile): void {
    Object.assign(row, { aiMayUse: profile.aiMayUse, aiMayLook: profile.aiMayLook, shown: profile.aiMayUse ? profile.parameters.filter((one) => one.matters).length : null, learned: learnedOf(profile) });
    if (this.pluginOpen?.id === row.id) this.pluginOpen.profile = profile;
  }

  /** The user's words on the open plugin or on one of its settings: kept with it by the engine. */
  private keepWords(asked: Extract<FlowAction, { do: 'plugin-words' }>): Promise<void> {
    // Words typed just before the page was left (Escape, the menu) come a moment after it: they name the plugin's
    // row, and are still kept with that plugin
    const last = this.pluginLast;
    const justLeft = last !== null && last.leftAt !== null && Date.now() - last.leftAt < 5000 && asked.row === last.row;
    const open = this.screen.at === 'plugin' ? this.pluginOpen : justLeft ? last.open : null;
    if (!open || typeof asked.words !== 'string') return Promise.resolve();
    const parameter = asked.setting === null ? null : open.profile.parameters.find((one) => one.id === asked.setting && open.shown.has(one.id));
    if (parameter === undefined) return Promise.resolve();
    const said = parameter ? { parameters: { [parameter.id]: asked.words.trim().slice(0, 300) } } : { plugin: asked.words.trim().slice(0, 600) };
    this.wording = this.wording
      .then(async () => {
        const { profile } = await this.deps.command('plugin.setProfile', { meta: user, plugin: open.id, words: said });
        // What the page shows is what was typed: it is not shown again for this
        if (this.pluginOpen?.id === open.id) this.pluginOpen.profile = profile;
      })
      .catch((error: unknown) => this.show({ problem: words(error) }));
    return this.wording;
  }

  //============================================================================
  // A folder of recordings

  private filesFrom(root: string, files: string[]): void {
    const proposal = propose(files);
    if (!proposal.parts.length) throw new Error(`No audio files were found in "${basename(root)}". WAV, AIFF, FLAC, Ogg Vorbis and MP3 can be used.`);
    this.files = { root, proposal, roles: proposal.parts.map((part) => part.role), bpm: 120, name: safeName(basename(root)) };
    this.show({ screen: this.filesScreen(this.files), problem: null });
  }

  private filesScreen(files: PendingFiles): Screen {
    const rows: FilesRow[] = files.proposal.parts.map((part, i) => {
      const folders = new Set(part.variants.map((variant) => (variant.path.includes('/') ? variant.path.slice(0, variant.path.lastIndexOf('/')) : '')));
      const from = part.variants.length === 1 ? part.variants[0]!.path : folders.size === 1 && !folders.has('') ? `${part.variants.length} files in ${[...folders][0]}` : `${part.variants.length} files`;
      return { part: part.name, role: files.roles[i]!, recordings: part.variants.length, first: part.variants[0]?.name ?? '', from, sets: [...new Set(part.variants.map((variant) => variant.set).filter((set): set is string => !!set))] };
    });
    return { at: 'files', name: files.name, folder: files.root, rows, bpm: files.bpm, skipped: files.proposal.skipped.length };
  }

  private async importFiles(files: PendingFiles): Promise<void> {
    if (files.roles.includes('unknown')) throw new Error('Every part needs a role, or to be left out.');
    const parts = files.proposal.parts.map((part, i) => ({ ...part, role: files.roles[i]! }));
    const kept = parts.filter((part) => part.role !== LEFT_OUT);
    if (!kept.length) throw new Error('Every part is left out, so there is nothing to import.');
    const proposal: Proposal = {
      ...files.proposal,
      parts: kept,
      skipped: [...files.proposal.skipped, ...parts.filter((part) => part.role === LEFT_OUT).flatMap((part) => part.variants.map((variant) => ({ path: variant.path, why: 'Left out in the table.' })))],
    };
    const count = kept.reduce((sum, part) => sum + part.variants.length, 0);
    const folder = this.newFolder(files.name);

    const tasks: TaskView[] = [
      { state: 'doing', title: 'Copying the audio', note: `0 of ${plural(count, 'file')}`, done: 0, of: count },
      { state: 'todo', title: 'Making parts and tracks', note: '' },
    ];
    const stopper = (this.importing = new AbortController());
    const working = (failed: string | null = null): Screen => ({ at: 'working', name: files.name, from: files.root, tasks: tasks.map((task) => ({ ...task })), stopping: failed === null && stopper.signal.aborted, failed });
    this.show({ screen: working(), problem: null });
    try {
      const said = (done: number, of: number): void => {
        tasks[0] = { ...tasks[0]!, state: done === of ? 'done' : 'doing', note: `${done} of ${plural(of, 'file')}`, done, of };
        if (done === of) tasks[1] = { ...tasks[1]!, state: 'doing' };
        this.show({ screen: working() });
      };
      const { report } = await runFileImport(this.deps, proposal, { root: files.root, projectFolder: folder, name: files.name, bpm: files.bpm }, said, undefined, stopper.signal);
      this.files = null;
      this.opened(folder, files.name, 'files');
      this.show({ screen: { at: 'report', name: files.name, about: `${plural(count, 'audio file')} from "${basename(files.root)}". The files there were not changed.`, report, fresh: true } });
    } catch (error) {
      await this.failed(tasks, working, stoppedBy(stopper, error), folder);
    } finally {
      this.importing = null;
    }
  }

  //============================================================================
  // An Ableton project

  private async setFrom(folder: string, file: string | null): Promise<void> {
    const sets = setsIn(folder);
    if (!sets.length) throw new Error(`No Live Set (.als) was found in "${basename(folder)}". Pick the folder the Set is in.`);
    const chosen = file ? Math.max(0, sets.indexOf(file)) : 0;
    const summary = await readLiveSet(sets[chosen]!, { projectFolder: folder });
    this.set = { folder, sets, chosen, summary, withStems: summary.tracks.some((track) => track.kind === 'midi'), stemsFolder: null, stems: [], approved: [] };
    this.show({ screen: this.setScreen(this.set), problem: null });
  }

  private setName(set: PendingSet): string {
    return safeName(basename(set.sets[set.chosen]!).replace(/\.als$/i, ''));
  }

  private readLine(summary: LiveSetSummary): string {
    const live = summary.version.live;
    const count = summary.totals.tracks;
    const said = [plural(count.audio + count.midi, 'track'), count.group ? plural(count.group, 'group') : '', count.return ? plural(count.return, 'return') : '', summary.locators.length ? plural(summary.locators.length, 'locator') : ''];
    return `${live ? `Live ${live.major}.${live.minor}` : 'Live, version unknown'} \u00b7 ${said.filter(Boolean).join(', ')}`;
  }

  private setScreen(set: PendingSet): Screen {
    const summary = set.summary;
    const stems = set.withStems ? matchStems(summary.tracks, set.stems) : { byTrack: new Map<number, string>(), unmatched: [] };
    const needs: NeedsAudio[] = [];
    summary.tracks.forEach((track, i) => {
      if (track.kind !== 'midi') return;
      const device = track.devices.find((one) => one.depth === 0);
      const found = stems.byTrack.get(i);
      needs.push({ track: track.name, why: device ? `MIDI \u00b7 ${device.plugin?.name ?? device.element}` : 'MIDI', found: found ? basename(found) : null });
    });
    const lost = summary.samples.filter((sample) => sample.status !== 'found');
    const why = { missing: 'It is not in the project folder.', outside: 'It is outside the project folder, and was not looked for there.', 'no-path': 'The Set does not say where it is.' } as const;

    const tasks: TaskView[] = [{ state: 'done', title: 'Read the Set', note: this.readLine(summary) }];
    for (const warning of summary.warnings.slice(0, 3)) tasks.push({ state: 'problem', title: 'Note', note: warning });
    if (needs.length) tasks.push({ state: 'problem', title: needs.length === 1 ? '1 track is MIDI' : `${needs.length} tracks are MIDI`, note: `${needs.length === 1 ? 'It needs' : 'They need'} to become audio. Choose on the right.` });
    if (lost.length) tasks.push({ state: 'problem', title: lost.length === 1 ? '1 sample was not found' : `${lost.length} samples were not found`, note: lost.slice(0, 3).map((sample) => sample.name).join(', ') + (lost.length > 3 ? ` and ${lost.length - 3} more` : '') });
    tasks.push({ state: 'todo', title: 'Copy the audio', note: '' }, { state: 'todo', title: 'Build the project', note: '' });

    let stemsNote = '';
    if (set.stemsFolder) {
      const matched = stems.byTrack.size;
      const left = needs.filter((need) => !need.found).map((need) => need.track);
      stemsNote = `${plural(set.stems.length, 'file')}, ${matched} matched to a track by name.${left.length ? ` ${left.join(', ')} will be left out unless a file with ${left.length === 1 ? 'that name' : 'those names'} is added.` : ''}`;
    }
    return {
      at: 'set', name: this.setName(set), file: set.sets[set.chosen]!, sets: set.sets.map((path) => basename(path)), chosen: set.chosen, tasks, needs,
      withStems: set.withStems, stemsFolder: set.stemsFolder, stemsNote,
      notFound: lost.slice(0, 8).map((sample) => ({ name: sample.name, why: why[sample.status as keyof typeof why] ?? '' })), notFoundCount: lost.length,
    };
  }

  private async importSet(set: PendingSet): Promise<void> {
    if (set.withStems && !set.stemsFolder && set.summary.tracks.some((track) => track.kind === 'midi')) throw new Error('Pick the folder of exported tracks, or choose to continue without them.');
    const name = this.setName(set);
    const file = set.sets[set.chosen]!;
    const folder = this.newFolder(name);
    const options = { projectFolder: folder, name, ...(set.withStems && set.stems.length ? { stems: set.stems } : {}) };
    const count = planLiveSetImport(set.summary, options).files.length;

    const tasks: TaskView[] = [
      { state: 'done', title: 'Read the Set', note: this.readLine(set.summary) },
      { state: 'doing', title: 'Copying the audio', note: `0 of ${plural(count, 'file')}`, done: 0, of: count },
      { state: 'todo', title: 'Building the project', note: '' },
    ];
    const stopper = (this.importing = new AbortController());
    const working = (failed: string | null = null): Screen => ({ at: 'working', name, from: file, tasks: tasks.map((task) => ({ ...task })), stopping: failed === null && stopper.signal.aborted, failed });
    this.show({ screen: working(), problem: null });

    // The import sends ordinary commands. Counting the files as they go through says how far it is.
    let copied = 0;
    const counting = {
      command: (async (commandName: keyof Commands, params: never) => {
        const answer = await this.deps.command(commandName, params);
        if (commandName === 'batch.apply') {
          const files = (params as Commands['batch.apply']['params']).commands.filter((one) => one.command === 'asset.import').length;
          if (files) {
            copied += files;
            tasks[1] = { ...tasks[1]!, note: `${copied} of ${plural(count, 'file')}`, done: Math.min(copied, count) };
            this.show({ screen: working() });
          }
        } else if (commandName === 'project.getState') {
          // The files are in: what follows is the tracks, the clips and the rest
          tasks[1] = { ...tasks[1]!, state: 'done' };
          tasks[2] = { ...tasks[2]!, state: 'doing' };
          this.show({ screen: working() });
        }
        return answer;
      }) as EngineClient['command'],
    };

    try {
      const { report } = await runLiveSetImport(counting, set.summary, options, undefined, stopper.signal);
      this.set = null;
      this.opened(folder, name, 'ableton');
      const live = set.summary.version.live;
      this.show({ screen: { at: 'report', name, about: `${basename(file)}${live ? ` \u00b7 Live ${live.major}.${live.minor}` : ''} \u00b7 the original project was not changed`, report, fresh: true } });
    } catch (error) {
      await this.failed(tasks, working, stoppedBy(stopper, error), folder);
    } finally {
      this.importing = null;
    }
  }

  /**
   * Cancel, pressed while an import runs. Nothing more is sent to the engine; the import ends when the engine has
   * done what it was at, and then as one that stopped on the way does (see `failed`).
   */
  private cancelImport(): void {
    const stopper = this.importing;
    if (this.screen.at !== 'working' || !stopper || stopper.signal.aborted) return;
    stopper.abort();
    this.show({ screen: { ...this.screen, stopping: true } });
  }

  /**
   * An import that stopped on the way: the task it was at is marked, and where its half-made project is, is said.
   *
   * The engine went over to the new project when it made it, and is there still. The project that was open before
   * is opened in it again: "Back to" that project would else show its page over an engine that holds the half-made
   * one. If it can't be opened (the engine may be gone), no project counts as open. With none open, before or now,
   * the engine lets go of the half-made one: nothing is shown of it, and nobody who asks the engine finds it.
   */
  private async failed(tasks: TaskView[], working: (failed: string | null) => Screen, error: unknown, folder: string): Promise<void> {
    const at = tasks.findIndex((task) => task.state === 'doing');
    if (at >= 0) tasks[at] = { ...tasks[at]!, state: 'failed' };
    // The folder is new with this import: it is there only if the engine made the project
    const made = existsSync(folder);
    if (made && this.open) {
      try {
        await this.deps.command('project.open', { meta: user, folder: this.open.folder });
      } catch {
        this.open = null;
      }
    }
    if (made && !this.open) await this.deps.letGo?.().catch(() => {});
    this.show({ screen: working(`${words(error)}${made ? ` What was made so far is in ${folder}.` : ''}`) });
  }

  //============================================================================
  // Export

  private exportScreen(): Screen {
    const { folder, bitDepth, seconds, sampleRate, state, progress, file, message } = this.exporting!;
    return { at: 'export', name: this.open?.name ?? '', folder, bitDepth, seconds, sampleRate, state, progress, file, message };
  }

  private async runExport(exporting: Exporting): Promise<void> {
    // A file of the user's is never written over: the name gets a number instead
    const path = exporting.folder ? free(join(exporting.folder, `${safeName(this.open?.name ?? 'Song')} - master`), '.wav') : null;
    const started = await this.deps.command('render.export', { meta: user, bitDepth: exporting.bitDepth, ...(path ? { path } : {}) }).catch((error: unknown) => {
      // Refused after the page was left (see below): there is no page to say it on
      if (this.exporting === exporting) throw error;
      return null;
    });
    if (!started) return;
    const { job } = started;
    // Close was pressed while the engine was asked, and the page is left. Nobody would follow this export, and the
    // next one would be refused while it runs: it is stopped.
    if (this.exporting !== exporting) {
      await this.deps.command('job.cancel', { meta: user, jobId: job.id }).catch(() => {});
      return;
    }
    Object.assign(exporting, { state: 'running', progress: 0, jobId: job.id, file: null, message: null });
    this.show({ screen: this.exportScreen(), problem: null });

    // Followed here and not by the page: the page may be told of a job that is another's
    void (async () => {
      let now = job;
      try {
        while (now.stage === 'running' && this.exporting === exporting) {
          await sleep(120);
          now = (await this.deps.command('job.status', { meta: user, jobId: job.id })).job;
          if (now.stage === 'running' && now.progress !== exporting.progress) {
            exporting.progress = now.progress;
            if (this.exporting === exporting) this.show({ screen: this.exportScreen() });
          }
        }
        if (now.stage === 'done' && now.result) Object.assign(exporting, { state: 'done', progress: 1, file: now.result.path, seconds: now.result.seconds, message: now.warnings.length ? now.warnings.join(' ') : null });
        else if (now.stage === 'cancelled') Object.assign(exporting, { state: 'ready', progress: 0, message: 'The export was cancelled. No file was written.' });
        else Object.assign(exporting, { state: 'failed', progress: 0, message: now.error ?? 'The export could not be written.' });
      } catch (error) {
        Object.assign(exporting, { state: 'failed', progress: 0, message: words(error) });
      }
      exporting.jobId = null;
      if (this.exporting === exporting) this.show({ screen: this.exportScreen() });
    })();
  }

  private async cancelExport(): Promise<void> {
    const exporting = this.exporting;
    if (this.screen.at !== 'export' || !exporting) return;
    if (exporting.state === 'running' && exporting.jobId) {
      try {
        await this.deps.command('job.cancel', { meta: user, jobId: exporting.jobId });
      } catch (error) {
        this.show({ problem: words(error) });
      }
      return;
    }
    this.exporting = null;
    this.show({ screen: this.open ? { at: 'project' } : { at: 'welcome' }, problem: null });
  }

  //============================================================================
  // Settings: the plugins

  /** A plugin's own page: its settings with what was heard of each and the user's words on them. */
  private pluginScreen(): Screen {
    const open = this.pluginOpen!;
    const at = this.plugins.findIndex((one) => one.id === open.id);
    const row = this.plugins[at]!;
    const heard = new Map((open.profile.learned?.parameters ?? []).map((one) => [one.id, one]));
    const settings = open.profile.parameters
      .filter((one) => open.shown.has(one.id))
      .map((one) => {
        const found = heard.get(one.id);
        return { id: one.id, name: one.name, from: one.texts[0]?.text ?? '', to: one.texts.at(-1)?.text ?? '', heard: found?.heard.length ? found.does : null, listened: !!found, words: one.words ?? '', matters: one.matters };
      });
    return {
      at: 'plugin',
      plugin: {
        row: at,
        name: row.name,
        maker: row.maker,
        aiMayUse: row.aiMayUse,
        aiMayLook: row.aiMayLook,
        learned: row.learned,
        listening: row.listening,
        listens: this.listens,
        words: open.profile.words ?? '',
        settings,
        more: open.profile.parameters.length - settings.length,
      },
    };
  }

  /** The settings, or the page of the one plugin that is open from them. */
  private pluginsScreen(): Screen {
    return this.screen.at === 'plugin' && this.pluginOpen && this.plugins.some((one) => one.id === this.pluginOpen!.id) ? this.pluginScreen() : this.settingsScreen();
  }

  private settingsScreen(): Screen {
    const { jobId: _jobId, ...scan } = this.scan;
    const plugins = this.plugins.map(({ id: _id, file: _file, ...row }) => row);
    const devices = this.audio;
    const now = devices?.current ?? null;
    const audio: AudioView = {
      types: devices?.types.map((one) => one.name) ?? [],
      type: now?.type ?? null,
      outputs: devices?.types.find((one) => one.name === now?.type)?.outputs ?? [],
      output: now?.output ?? null,
      sampleRates: now?.sampleRates ?? [],
      sampleRate: now?.sampleRate ?? null,
      bufferSizes: now?.bufferSizes ?? [],
      bufferSize: now?.bufferSize ?? null,
      fixed: devices?.fixed ?? true,
      problem: devices?.problem ?? null,
    };
    return { at: 'settings', audio, plugins, listens: this.listens, scan, places: this.deps.pluginFolders?.length ?? null };
  }

  /** What the scans have found and what they blocked, and what the open project uses that is not here. */
  private async readPlugins(): Promise<KnownPlugin[]> {
    const listed = await this.deps.command('plugin.list', { meta: user });
    const byName = (a: KnownPlugin, b: KnownPlugin): number => a.name.localeCompare(b.name);
    const ready: KnownPlugin[] = [];
    for (const plugin of listed.plugins) {
      // A plugin's settings are only asked for where something of them is shown: a plugin can have thousands, and
      // there can be a hundred plugins. Which of them matter only says something for a plugin the AI may use.
      const profile = plugin.aiMayUse || plugin.listened ? (await this.deps.command('plugin.getProfile', { meta: user, plugin: plugin.id })).profile : null;
      const shown = plugin.aiMayUse && profile ? profile.parameters.filter((one) => one.matters).length : null;
      // (what is said of the listening to it comes when the rows are kept: see keep)
      ready.push({ id: plugin.id, file: plugin.file, name: plugin.name, maker: plugin.maker, kind: plugin.kind, category: plugin.category ?? null, state: 'ready', reason: null, aiMayUse: plugin.aiMayUse, aiMayLook: plugin.aiMayLook, settings: plugin.parameters, shown, learned: profile ? learnedOf(profile) : null, listening: null });
    }
    const blocked: KnownPlugin[] = listed.blocked.map((one) => ({
      id: null, file: one.file, name: basename(one.file).replace(/\.vst3$/i, ''), maker: '', kind: null, category: null, state: 'blocked', reason: one.reason, aiMayUse: false, aiMayLook: false, settings: 0, shown: null, learned: null, listening: null,
    }));
    const missing = new Map<string, KnownPlugin>();
    if (this.open) {
      const { project } = await this.deps.command('project.getState', { meta: user, detail: 'full' });
      for (const track of project?.tracks ?? []) {
        for (const { plugin } of track.plugins) {
          if (!plugin || listed.plugins.some((one) => one.id === plugin.id)) continue;
          missing.set(plugin.id, { id: null, file: null, name: plugin.name, maker: plugin.maker, kind: null, category: null, state: 'missing', reason: null, aiMayUse: false, aiMayLook: false, settings: 0, shown: null, learned: null, listening: null });
        }
      }
    }
    return [...ready.sort(byName), ...blocked.sort(byName), ...[...missing.values()].sort(byName)];
  }

  /** Starts a scan and follows it. `retry`: files on the blocklist are looked at again. */
  private async runScan(folders: string[] | null, retry: boolean): Promise<void> {
    const { job } = await this.deps.command('plugin.scan', { meta: user, ...(folders ? { folders } : {}), ...(retry ? { retry } : {}) });
    const scan = this.scan;
    Object.assign(scan, { state: 'running', looked: 0, found: 0, blocked: 0, skipped: 0, message: null, jobId: job.id });
    const showIt = (): void => {
      if (this.screen.at === 'settings') this.show({ screen: this.settingsScreen() });
    };
    this.show({ screen: this.settingsScreen(), problem: null });

    void (async () => {
      let now = job;
      try {
        while (now.stage === 'running') {
          await sleep(150);
          now = (await this.deps.command('job.status', { meta: user, jobId: job.id })).job;
          const counted = now.scan;
          if (counted && (counted.looked !== scan.looked || counted.found !== scan.found || counted.blocked !== scan.blocked || counted.skipped !== scan.skipped)) {
            Object.assign(scan, counted);
            if (now.stage === 'running') showIt();
          }
        }
        if (now.stage === 'done') Object.assign(scan, { state: 'done', message: now.warnings.length ? now.warnings.join(' ') : null });
        else if (now.stage === 'cancelled') Object.assign(scan, { state: 'stopped', message: null });
        else Object.assign(scan, { state: 'failed', message: now.error ?? 'The scan could not finish.' });
      } catch (error) {
        Object.assign(scan, { state: 'failed', message: words(error) });
      }
      scan.jobId = null;
      if (this.screen.at !== 'settings') return;
      try {
        this.keep(await this.readPlugins());
      } catch (error) {
        scan.message = words(error);
      }
      showIt();
    })();
  }

  private async stopScan(): Promise<void> {
    if (this.screen.at !== 'settings' || this.scan.state !== 'running' || !this.scan.jobId) return;
    try {
      await this.deps.command('job.cancel', { meta: user, jobId: this.scan.jobId });
    } catch (error) {
      this.show({ problem: words(error) });
    }
  }

  //============================================================================

  private newFolder(name: string): string {
    mkdirSync(this.deps.projects, { recursive: true });
    return free(join(this.deps.projects, safeName(name)));
  }

  private opened(folder: string, name: string, from: 'ableton' | 'files' | null): void {
    this.open = { folder, name };
    // The file the project is opened by from the file manager, if it is not there yet
    leaveProjectFile(folder, name);
    this.recent = [{ folder, name, from, opened: new Date().toISOString() }, ...this.recent.filter((one) => one.folder !== folder)].slice(0, RECENT_KEPT);
    this.writeRecent();
  }

  private readRecent(): Recent[] {
    try {
      const kept = JSON.parse(readFileSync(join(this.deps.userData, 'recent.json'), 'utf8')) as { projects?: unknown };
      if (!Array.isArray(kept.projects)) return [];
      return (kept.projects as Recent[])
        .filter((one) => one && typeof one.folder === 'string' && typeof one.name === 'string' && typeof one.opened === 'string' && isProject(one.folder))
        .map((one) => ({ folder: one.folder, name: one.name, from: one.from === 'ableton' || one.from === 'files' ? one.from : null, opened: one.opened }))
        .slice(0, RECENT_KEPT);
    } catch {
      return []; // no list yet, or one that can't be read: the app starts without
    }
  }

  private writeRecent(): void {
    try {
      mkdirSync(this.deps.userData, { recursive: true });
      const file = join(this.deps.userData, 'recent.json');
      writeFileSync(`${file}.new`, JSON.stringify({ projects: this.recent }, null, 2));
      renameSync(`${file}.new`, file);
    } catch {
      // the list is a convenience: a project opens without it
    }
  }

  private show(change: { screen?: Screen; problem?: string | null }): void {
    if (change.screen) this.screen = change.screen;
    if (change.problem !== undefined) this.problem = change.problem;
    this.deps.changed(this.view);
  }
}
