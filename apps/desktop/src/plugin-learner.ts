// Learning the user's plugins by listening to them, as the app does it: each plugin in an engine of its own, beside
// the one the app plays with. A plugin that takes its engine down takes only that one, and what is open in the app
// is not touched. Those engines have no sound card: nothing of this is heard.
//
// What is learned is kept by the app's own engine, with the plugin, as the user's.
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { learnAndKeep, type AgentEngine } from '../../../packages/agent/src/index.ts';
import { EngineClient, startEngine, type RunningEngine } from '../../../packages/protocol/src/index.ts';
import type { LearnItem, LearnView } from './learn-view.ts';

export interface PluginLearnerOptions {
  /** The engine program. */
  program: string;
  /** The settings folder of the app's engine: the list of the plugins its scans found is read from here. */
  settings: string;
  /** A folder of the app's own for what learning needs while it runs. Emptied before and after. */
  folder: string;
  /** The app's engine, as the user: it says which plugins there are and keeps what is learned. */
  keeper: AgentEngine;
  changed(view: LearnView): void;
}

// The engine's list of plugins, and beside it the folder with what it read of each plugin's parameters
const libraryFile = 'plugins.json';
const libraryFolder = 'plugins';

export class PluginLearner {
  private items: LearnItem[] = [];
  private running = false;
  private stopper: AbortController | null = null;
  private bench: { engine: RunningEngine; client: EngineClient } | null = null;
  private work: Promise<void> = Promise.resolve();
  private ending: Promise<void> = Promise.resolve();

  private readonly options: PluginLearnerOptions;

  constructor(options: PluginLearnerOptions) {
    this.options = options;
  }

  get view(): LearnView {
    return { running: this.running, items: this.items.map((item) => ({ ...item })) };
  }

  /** What the window sent: `{ do: 'start', plugins: [ids] }` or `{ do: 'stop' }`. Anything else is not acted on. */
  async act(action: unknown): Promise<void> {
    if (typeof action !== 'object' || action === null) return;
    const what = action as { do?: unknown; plugins?: unknown };
    if (what.do === 'stop') return this.stop();
    if (what.do !== 'start' || !Array.isArray(what.plugins) || this.running) return;
    const asked = new Set(what.plugins.filter((one): one is string => typeof one === 'string'));
    // Only plugins a scan has found, by the names the engine has for them
    const { plugins } = await this.options.keeper.command('plugin.list', { meta: { source: 'user' } });
    const found = plugins.filter((plugin) => asked.has(plugin.id));
    if (!found.length || this.running) return;
    this.items = found.map((plugin) => ({ plugin: plugin.id, name: plugin.name, state: 'waiting', done: 0, of: 0, parameter: '', problem: null }));
    this.running = true;
    this.stopper = new AbortController();
    this.changed();
    this.work = this.run(this.stopper.signal);
  }

  /** Stops what is running. What was learned so far stays. */
  async stop(): Promise<void> {
    this.stopper?.abort();
    await this.endBench();
    await this.work;
  }

  async shutdown(): Promise<void> {
    await this.stop();
  }

  private changed(): void {
    this.options.changed(this.view);
  }

  private async run(signal: AbortSignal): Promise<void> {
    for (const [index, item] of this.items.entries()) {
      if (signal.aborted) {
        item.state = 'stopped';
        continue;
      }
      item.state = 'listening';
      this.changed();
      const folder = join(this.options.folder, `bench-${index + 1}`);
      try {
        const bench = await this.startBench();
        await learnAndKeep(bench.client, this.options.keeper, {
          plugin: item.plugin,
          folder,
          signal,
          onProgress: (done, of, name) => {
            item.done = done;
            item.of = of;
            item.parameter = name;
            this.changed();
          },
        });
        item.state = 'done';
      } catch (error) {
        const bench = this.bench as { client: EngineClient } | null;
        const gone = bench !== null && !bench.client.connected;
        item.state = signal.aborted ? 'stopped' : 'failed';
        item.problem = signal.aborted
          ? null
          : gone
            ? 'The plugin stopped working while it was listened to. Nothing was learned about it.'
            : error instanceof Error ? error.message : String(error);
      }
      item.parameter = '';
      await this.endBench();
      this.changed();
    }
    await this.endBench();
    await this.clear();
    this.running = false;
    this.stopper = null;
    this.changed();
  }

  /**
   * Empties the folder. An engine that has just gone may still hold a file for a moment, so this tries for a while;
   * what will not go is left for the next time, which clears first.
   */
  private async clear(): Promise<void> {
    for (let attempt = 0; attempt < 25; attempt++) {
      try {
        rmSync(this.options.folder, { recursive: true, force: true });
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  }

  /** A fresh engine with no sound card, which knows the plugins the app's engine knows. */
  private async startBench(): Promise<{ engine: RunningEngine; client: EngineClient }> {
    await this.clear();
    const settings = join(this.options.folder, 'engine');
    mkdirSync(settings, { recursive: true });
    const library = join(this.options.settings, libraryFile);
    if (!existsSync(library)) throw new Error('No scan has found any plugins yet.');
    copyFileSync(library, join(settings, libraryFile));
    const parameters = join(this.options.settings, libraryFolder);
    if (existsSync(parameters)) cpSync(parameters, join(settings, libraryFolder), { recursive: true });
    const engine = await startEngine({ program: this.options.program, device: 'clock', settings });
    try {
      const client = await EngineClient.connect(engine.port, engine.token);
      this.bench = { engine, client };
      return this.bench;
    } catch (error) {
      await engine.stop();
      throw error;
    }
  }

  /** Ends the engine that is listened in, if there is one. Whoever asks waits until it has really gone. */
  private endBench(): Promise<void> {
    const bench = this.bench;
    if (bench) {
      this.bench = null;
      bench.client.close();
      this.ending = bench.engine.stop().then(() => {}, () => {});
    }
    return this.ending;
  }
}
