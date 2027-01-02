// The app as it is installed: the folder that scripts/package.mjs makes, started by its own program. It is run only
// where GK_PACKAGED names that program, as CI does after it has made the installers. What is held here is that the
// pieces found each other once they were put together: the main process as one file, the window's page, the engine
// beside the app, and the prompts and the schema the agent reads. A scripted model stands in for Claude: no login
// is used and nothing is sent. The engine runs on the clock, so nothing is heard.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { FakeStep } from 'keeperkit/llm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { makeSong, type Song } from '../../../packages/agent/test/song.ts';
import { EngineClient, startEngine } from '../../../packages/protocol/src/index.ts';
import { projectFileEnding } from '../src/project-file.ts';
import { done, launch, until, type Running } from './in-app.ts';

const packaged = process.env.GK_PACKAGED ? resolve(process.env.GK_PACKAGED) : undefined;
if (packaged && !existsSync(packaged)) throw new Error(`GK_PACKAGED names ${packaged}, which is not there. Make it first: node scripts/package.mjs`);

/** The program a running process was started from. */
function programOf(pid: number): string {
  if (process.platform === 'win32') return execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).Path`], { encoding: 'utf8' }).trim();
  return readlinkSync(`/proc/${pid}/exe`);
}

describe.skipIf(!packaged)('the app as it is installed', () => {
  let folder: string;
  let running: Running;
  let song: Song;
  const ownEngine = packaged ? join(dirname(packaged), 'resources', 'engine', process.platform === 'win32' ? 'groovekeeper-engine.exe' : 'groovekeeper-engine') : '';

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-packaged-'));
    // The song is made with the engine that came with the app, started by the test
    expect(existsSync(ownEngine)).toBe(true);
    const own = await startEngine({ program: ownEngine, device: 'clock', settings: join(folder, 'user', 'engine') });
    const client = await EngineClient.connect(own.port, own.token);
    song = await makeSong(client, folder, 'Paper Kites');
    client.close();
    await own.stop();
    // Another engine is named to it, as someone's environment might: it is to take the one that came with it
    running = await launch({ packaged, project: join(folder, 'Paper Kites'), userData: join(folder, 'user'), engine: join(folder, 'another-engine') });
  }, 240000);

  afterAll(async () => {
    await running?.app.close();
    if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  test('it starts, with the engine that came with it, and opens a project that plays', async () => {
    const { page } = running;
    await page.locator('[data-gk="timeline"]').waitFor({ timeout: 60000 });
    const state = await until('the engine', () => page.evaluate(() => (globalThis as unknown as { gk: { engineState(): Promise<{ phase: string; pid: number | null }> } }).gk.engineState()), (one) => one.phase === 'ready', 30000);
    expect(programOf(state.pid!).toLowerCase()).toBe(ownEngine.toLowerCase());
    await expect(page.locator('.w-proj').textContent()).resolves.toBe('Paper Kites');

    await done(page, 'transport.play', { at: { seconds: 0 } });
    const moved = await until('playback to move', () => done(page, 'transport.get'), (transport) => transport.playing && transport.seconds > 0.15);
    expect(moved.lengthSeconds).toBeGreaterThan(1);
    await done(page, 'transport.stop');
  }, 120000);

  test('a stage of the AI runs in it, with a scripted model', async () => {
    const { page, app } = running;
    const prepare: FakeStep[] = [
      { calls: [{ name: 'measure', input: { what: 'mix' } }] },
      { calls: [{ name: 'edit_mix', input: { reason: 'The bass is brought in line with the others.', goal: { measure: 'integrated_lufs', of: song.bass, direction: 'down' }, commands: [{ command: 'track.setVolume', params: { trackId: song.bass, volumeDb: -14 } }] } }] },
      { calls: [{ name: 'finish_stage', input: { summary: 'The bass was turned down 2 dB.', needs_ear: ['Whether the bass still carries the song.'] } }] },
    ];
    await app.evaluate((_electron, given) => (globalThis as unknown as { gkScriptAgent: (scripts: unknown) => void }).gkScriptAgent(given), { prepare: [prepare] });
    // Without a brief the panel offers to write one. With one, the stage can be started from the panel.
    await done(page, 'project.setBrief', { brief: 'Bring the bass in line with the others.' });
    await page.locator('.ag-now .c-btn', { hasText: 'Start with Prepare' }).click();
    await until('Prepare to finish', () => page.locator('.ag-status').innerText(), (line) => /^Prepare \u00b7 finished in 3 turns/.test(line), 90000);
    const project = (await done(page, 'project.getState', { detail: 'full' })).project!;
    expect(project.tracks.find((track) => track.id === song.bass)!.volumeDb).toBe(-14);
    expect(running.pageErrors).toEqual([]);
  }, 180000);

  test("started again on a project's file, as a double-click starts it, the copy that runs opens that project", async () => {
    // Another project, made with the engine that came with the app, and its file
    const own = await startEngine({ program: ownEngine, device: 'clock', settings: join(folder, 'other engine') });
    const client = await EngineClient.connect(own.port, own.token);
    await client.command('project.create', { meta: { source: 'user' }, folder: join(folder, 'Paper Boat'), name: 'Paper Boat', bpm: 100 });
    client.close();
    await own.stop();
    const file = join(folder, 'Paper Boat', `Paper Boat${projectFileEnding}`);
    writeFileSync(file, 'A project file.\n');

    // What the system runs for a double-click: the program, with the file as its last word
    const second = spawn(packaged!, [`--user-data-dir=${join(folder, 'user')}`, file], { stdio: 'ignore', env: { ...(process.env as Record<string, string>), GK_ENGINE_DEVICE: 'clock', GK_OPEN_PROJECT: '' } });
    const ended = await new Promise<number | string | null>((resolve) => {
      const late = setTimeout(() => resolve('it was still running after 30 seconds'), 30000);
      second.once('exit', (code) => (clearTimeout(late), resolve(code)));
      second.once('error', (error) => (clearTimeout(late), resolve(`it could not be started: ${error.message}`)));
    });
    if (typeof ended === 'string') second.kill();
    expect(ended).toBe(0);
    await until('the project to be named', () => running.page.locator('.w-proj').textContent(), (name) => name === 'Paper Boat', 30000);
    expect(running.pageErrors).toEqual([]);
  }, 120000);
});
