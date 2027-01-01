// The settings, in the real window with the real engine: a scan of a made-up folder of plugins that finds one and
// blocks a file that is none, the switch that lets the AI use a plugin, and the way there and back. The engine of a
// test plays on a clock, so the choice of sound output is only held against its drawing here, with made-up outputs
// shown to the page: choosing a real one needs a computer with a sound card, and a person to hear it.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { engineProgram, testPluginFolder } from '../../../packages/protocol/test/find-engine.ts';
import type { FlowView } from '../src/flow-view.ts';
import { writeSound } from '../../../packages/agent/test/song.ts';
import { appFolder, done, launch, looksAsKept, menu, pickNext, until, type Running } from './in-app.ts';

const built = existsSync(join(appFolder, 'dist', 'window', 'index.html'));

describe.skipIf(!engineProgram || !testPluginFolder || !built)('the settings, in the window', () => {
  let folder: string;
  let running: Running;

  const at = (name: string) => running.page.locator(`[data-gk="page"][data-at="${name}"]`);
  const shown = async (name: string): Promise<void> => {
    await at(name).waitFor({ timeout: 30000 });
  };
  const button = (name: string) => running.page.getByRole('button', { name, exact: true });
  const rows = () => running.page.locator('[data-gk="set-plugins"] .c-table-row');
  // The page shows the part of one tab at a time, and comes back to the tab that was last chosen
  const tab = (name: string) => running.page.locator('.c-tab', { hasText: name });
  const scan = () => running.page.locator('[data-gk="scan"]');
  const scanned = (): Promise<string | null> => until('the scan to end', () => scan().getAttribute('data-state'), (state) => state !== 'running' && state !== 'idle', 90000);

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-settings-'));
    mkdirSync(join(folder, 'plugins'));
    cpSync(join(testPluginFolder!, 'GK Test Gain.vst3'), join(folder, 'plugins', 'GK Test Gain.vst3'), { recursive: true });
    writeFileSync(join(folder, 'plugins', 'Broken.vst3'), 'made up: this is no plugin');
    running = await launch({ userData: join(folder, 'user'), projects: join(folder, 'projects'), plugins: join(folder, 'plugins'), engine: engineProgram! });
  }, 60000);

  afterAll(async () => {
    await running?.app.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  test('from the welcome page: no plugins yet, and the output the engine plays on', async () => {
    const { page } = running;
    await shown('welcome');
    await until('the engine', () => page.evaluate(() => (globalThis as unknown as { gk: { engineState(): Promise<{ phase: string }> } }).gk.engineState()), (state) => state.phase === 'ready', 30000);
    await button('Settings').click();
    await shown('settings');
    await expect(page.locator('.w-title').textContent()).resolves.toBe('Settings');
    await expect(page.locator('.c-tab').allTextContents()).resolves.toEqual(['Audio', 'Plugins', 'AI', 'Sounds', 'From outside']);
    await expect(page.locator('[data-gk="set-audio"] .c-kv').textContent()).resolves.toContain('clock (no sound card)');
    await expect(page.locator('[data-gk="set-audio"] select').count()).resolves.toBe(0);
    // Only the chosen tab's part is there
    await expect(page.locator('[data-gk="set-plugins"]').count()).resolves.toBe(0);
    await tab('Plugins').click();
    await expect(tab('Plugins').getAttribute('aria-selected')).resolves.toBe('true');
    await expect(page.locator('[data-gk="set-audio"]').count()).resolves.toBe(0);
    await expect(page.locator('[data-gk="set-plugins"]').textContent()).resolves.toContain('No VST3 effects found yet.');
    await expect(scan().textContent()).resolves.toBe('1 place is searched, as GK_PLUGIN_FOLDERS says. Each plugin is tested separately first.');
    await looksAsKept(page, 'settings-empty', '[data-gk="page"]');
  }, 60000);

  test('a scan finds the plugin and blocks the file that is none; the AI may use the plugin once the switch says so', async () => {
    const { page } = running;
    await button('Scan for plugins').click();
    await expect(scanned()).resolves.toBe('done');
    await expect(scan().textContent()).resolves.toBe('Looked at 2 files \u00b7 found 1 plugin \u00b7 1 blocked.');
    await until('the rows', () => rows().count(), (count) => count === 2);
    await expect(rows().locator('b').allTextContents()).resolves.toEqual(['GK Test Gain', 'Broken']);
    await expect(rows().locator('.c-tag').allTextContents()).resolves.toEqual(['Ready', 'Blocked']);
    await expect(page.locator('.c-tab .c-tag').allTextContents()).resolves.toEqual(['1 blocked']);
    // Where the files are is not in the page
    await expect(page.locator('[data-gk="page"]').innerHTML()).resolves.not.toMatch(/\.vst3|gk-settings-/);

    const allow = page.getByRole('switch', { name: 'The AI may use GK Test Gain' });
    await expect(allow.getAttribute('aria-checked')).resolves.toBe('false');
    const before = await done(page, 'plugin.list');
    expect(before.plugins.map((one) => one.aiMayUse)).toEqual([false]);
    await allow.click();
    await until('the switch', () => allow.getAttribute('aria-checked'), (on) => on === 'true');
    expect((await done(page, 'plugin.list')).plugins.map((one) => one.aiMayUse)).toEqual([true]);
    await expect(rows().first().textContent()).resolves.toMatch(/\d+ of \d+ settings?/);
    // Only now is there a second switch: pictures of its window, which is another word and starts off
    const look = page.getByRole('switch', { name: /^The AI may see the window of GK Test Gain\./ });
    await expect(look.getAttribute('aria-checked')).resolves.toBe('false');
    await look.click();
    await until('the second switch', () => look.getAttribute('aria-checked'), (on) => on === 'true');
    await look.click();
    await until('the second switch', () => look.getAttribute('aria-checked'), (on) => on === 'false');
    await looksAsKept(page, 'settings-plugins', '[data-gk="page"]');

    // With the keyboard too: the switch is reached and turned
    await allow.focus();
    await page.keyboard.press('Space');
    await until('the switch', () => allow.getAttribute('aria-checked'), (on) => on === 'false');
    expect((await done(page, 'plugin.list')).plugins.map((one) => one.aiMayUse)).toEqual([false]);
    await expect(look.count()).resolves.toBe(0);

    // The file that is none is looked at again when asked, and is what it was
    await button('Try again').click();
    await until('the second scan', () => scan().textContent(), (words) => words === 'Looked at 1 file \u00b7 found 0 plugins \u00b7 1 blocked.', 90000);
    await expect(rows().count()).resolves.toBe(2);
    await button('Scan again').click();
    await until('the third scan', () => scan().textContent(), (words) => words === 'Looked at 1 file \u00b7 found 1 plugin \u00b7 1 skipped, blocked before.', 90000);
  }, 240000);

  test('the plugin is listened to from its row: the row says how far it is, and then what was found', async () => {
    const { page } = running;
    const cell = () => page.locator('[data-gk="listening"]');
    await expect(cell().getAttribute('data-state')).resolves.toBe('none');
    // The AI may not use it, so there is nothing for "all" to listen to; its own button does it
    await expect(button('Listen to all').isDisabled()).resolves.toBe(true);
    await expect(page.locator('[data-gk="to-listen"]').textContent()).resolves.toBe('Nothing needs listening to.');
    await button('Listen to GK Test Gain').click();
    await until('the listening to begin', () => cell().getAttribute('data-state'), (state) => state === 'listening', 30000);
    await expect(button('Stop listening').count()).resolves.toBe(1);
    await until('a setting to be named', () => cell().textContent(), (words) => /^(Gain|Drive|Cutoff|Width|Mode|Invert) \u00b7 \d of 6$/.test(words ?? ''), 60000);
    await until('the listening to end', () => cell().getAttribute('data-state'), (state) => state === 'learned', 120000);
    const today = new Date();
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    await expect(cell().textContent()).resolves.toBe(`Changes level6 settings \u00b7 ${today.getUTCDate()} ${months[today.getUTCMonth()]} ${today.getUTCFullYear()}`);
    // Its engine is ended and what it left is cleared away, and then nothing is said to be listening any more
    await until('the listening to be over', () => button('Stop listening').count(), (count) => count === 0, 30000);

    // It is with the plugin in the engine, where the AI is told of it
    const id = (await done(page, 'plugin.list')).plugins[0]!.id;
    const { profile } = await done(page, 'plugin.getProfile', { plugin: id });
    expect(profile.learned).toMatchObject({ method: 'listening-1', stale: false, heard: ['level'], left: 1 });
    expect(profile.learned!.parameters.find((one) => one.does.startsWith('Level: 0.0 dB at "0.0 dB"'))).toBeDefined();
    expect(running.pageErrors).toEqual([]);
  }, 240000);

  test('the plugin\'s own page: what was heard of each setting, a setting switched off, and words that are kept when the page is left right after typing', async () => {
    const { page } = running;
    const id = (await done(page, 'plugin.list')).plugins[0]!.id;
    const profile = async () => (await done(page, 'plugin.getProfile', { plugin: id })).profile;
    const open = async (): Promise<void> => {
      await button('What the settings of GK Test Gain do').click();
      await shown('plugin');
    };
    const settings = () => page.locator('[data-at="plugin"] .c-table-row');
    const words = (of: string) => page.getByRole('textbox', { name: `Your notes on ${of}`, exact: true });
    await open();
    // Its own six, in the plugin's order. The bypass every VST3 has is not one the AI is shown.
    await expect(settings().locator('b').allTextContents()).resolves.toEqual(['Gain', 'Drive', 'Cutoff', 'Width', 'Mode', 'Invert']);
    await expect(page.locator('[data-gk="more"]').textContent()).resolves.toBe('1 more setting is switched off. The AI does not see it.');
    await expect(settings().nth(1).textContent()).resolves.toContain('0.0 dB to 24.0 dB');
    await expect(settings().nth(1).textContent()).resolves.toContain('Level: 0.0 dB at "0.0 dB"');
    await expect(settings().nth(5).textContent()).resolves.toContain('No change heard on its own');
    await expect(page.locator('[data-at="plugin"] [data-gk="listening"]').textContent()).resolves.toContain('Changes level');

    // Typed, and the page left at once: the words are with the plugin in the engine
    await words('the plugin').fill('A made-up gain, for the tests.');
    await words('Drive').fill('Not past 12 dB');
    await button('Settings').click();
    await shown('settings');
    expect((await profile()).words).toBe('A made-up gain, for the tests.');
    expect((await profile()).parameters.find((one) => one.name === 'Drive')!.words).toBe('Not past 12 dB');
    // The way in is also the line of words under the switch
    await rows().first().locator('.c-link').click();
    await shown('plugin');
    await expect(words('the plugin').inputValue()).resolves.toBe('A made-up gain, for the tests.');
    await expect(words('Drive').inputValue()).resolves.toBe('Not past 12 dB');
    // Typed and left alone: kept a moment after the last key
    await words('Gain').fill('The level');
    await until('the words to be kept', async () => (await profile()).parameters.find((one) => one.name === 'Gain')!.words, (kept) => kept === 'The level');

    // A setting is switched off: it stays on the page, and the AI is not shown it
    const drive = page.getByRole('switch', { name: 'The AI is shown Drive and may set it' });
    await drive.click();
    await until('the switch to be off', () => drive.getAttribute('aria-checked'), (now) => now === 'false');
    expect((await profile()).parameters.find((one) => one.name === 'Drive')!.matters).toBe(false);
    await expect(settings().count()).resolves.toBe(6);
    // With the rest shown, the words stay with their settings
    await button('Show 1 more').click();
    await until('the rest to be shown', () => settings().count(), (count) => count === 7);
    await expect(words('Drive').inputValue()).resolves.toBe('Not past 12 dB');
    await expect(words('Gain').inputValue()).resolves.toBe('The level');
    await expect(words('Bypass').inputValue()).resolves.toBe('');
    await expect(button('Show 1 more').count()).resolves.toBe(0);

    // As it was: the switch on again, and emptied words are taken away
    await drive.click();
    await until('the switch to be on', () => drive.getAttribute('aria-checked'), (now) => now === 'true');
    await words('Gain').fill('');
    await words('Drive').fill('');
    await words('the plugin').fill('');
    await button('Close').click();
    await shown('settings');
    const after = await profile();
    expect(after.words).toBeUndefined();
    expect(after.parameters.filter((one) => one.words !== undefined)).toEqual([]);
    expect(after.parameters.find((one) => one.name === 'Drive')!.matters).toBe(true);
    expect(running.pageErrors).toEqual([]);
  }, 120000);

  test('closed, it is the page it came from; the menu opens it too', async () => {
    const { page, app } = running;
    await button('Close').click();
    await shown('welcome');
    await menu(app, 'settings');
    await shown('settings');
    await expect(rows().count()).resolves.toBe(2);
    // The menu's other entries do nothing from here
    await menu(app, 'export');
    await menu(app, 'report');
    await shown('settings');
    // Escape closes the page, as the button does
    await page.keyboard.press('Escape');
    await shown('welcome');
    expect(running.pageErrors).toEqual([]);
  }, 60000);

  test('the sample folder: chosen, scanned without a sound, each sound sorted, and a sorting the user corrects stays', async () => {
    const { page, app } = running;
    // Made-up sounds: one that gets louder, one that dies away, and a tone that does neither
    const sounds = join(folder, 'my sounds');
    mkdirSync(join(sounds, 'Hits'), { recursive: true });
    let seed = 7;
    const hiss = (): number => ((seed = (seed * 1664525 + 1013904223) >>> 0), seed / 2147483648 - 1);
    writeSound(join(sounds, 'Air up.wav'), 2, (t) => 0.5 * 10 ** ((-40 * (1 - t / 2)) / 20) * hiss());
    writeSound(join(sounds, 'Hits', 'Thud.wav'), 1.5, (t) => 0.8 * Math.exp(-t / 0.12) * Math.sin(2 * Math.PI * 60 * t));
    writeSound(join(sounds, 'Hum.wav'), 1, (t) => 0.2 * Math.sin(2 * Math.PI * 110 * t));
    writeFileSync(join(sounds, 'readme.txt'), 'not a sound');

    await menu(app, 'settings');
    await shown('settings');
    await tab('Sounds').click();
    const line = () => page.locator('[data-gk="sounds"]');
    const list = () => page.locator('[data-gk="set-sounds"] .c-table-row');
    await expect(line().textContent()).resolves.toBe('No folder chosen.');
    await expect(list().count()).resolves.toBe(0);

    // The folder comes from the system's own dialog, which the test answers
    await pickNext(app, sounds);
    await button('Choose a folder').click();
    await until('the scan to end', () => line().getAttribute('data-state'), (state) => state === 'scanned', 60000);
    await expect(line().textContent()).resolves.toBe('3 sounds: 1 riser, 1 impact, 1 other.');
    await expect(page.locator('[data-gk="set-sounds"] .c-kv').textContent()).resolves.toContain('my sounds');
    await until('the list', () => list().count(), (count) => count === 3);
    const kinds = (): Promise<string[]> => page.locator('[data-gk="set-sounds"] select').evaluateAll((all) => all.map((one) => `${one.getAttribute('aria-label')}: ${(one as unknown as { value: string }).value}`));
    await expect(kinds()).resolves.toEqual(['What "Air up" is: riser', 'What "Thud" is: impact', 'What "Hum" is: other']);
    await expect(list().nth(1).innerText()).resolves.toContain('Hits');
    await looksAsKept(page, 'settings-sounds', '[data-gk="page"]', undefined, ['[data-gk="set-sounds"] .c-kv']);

    // The hum is a downer, says the user: the count follows, and only that kind is listed when it is picked
    await page.getByLabel('What "Hum" is').selectOption('downer');
    await until('the count', async () => (await line().textContent()) ?? '', (words) => words === '3 sounds: 1 riser, 1 downer, 1 impact.');
    await page.locator('[data-gk="sound-kinds"]').getByText('Downers', { exact: true }).click();
    await until('the list', () => list().count(), (count) => count === 1);
    await expect(kinds()).resolves.toEqual(['What "Hum" is: downer']);
    await page.locator('[data-gk="sound-kinds"]').getByText('All', { exact: true }).click();

    // A scan again measures nothing anew and keeps the user's word; it is kept in the app's own folder, not in a project
    await button('Scan again').click();
    await until('the scan to end', () => line().getAttribute('data-state'), (state) => state === 'scanned', 60000);
    await expect(line().textContent()).resolves.toBe('3 sounds: 1 riser, 1 downer, 1 impact.');
    const kept = JSON.parse(readFileSync(join(folder, 'user', 'sounds.json'), 'utf8')) as { folder: string; samples: Array<{ name: string; kind: string; sortedBy: string }> };
    expect(kept.folder).toBe(sounds);
    expect(kept.samples.map((sample) => [sample.name, sample.kind, sample.sortedBy])).toEqual([['Air up', 'riser', 'app'], ['Thud', 'impact', 'app'], ['Hum', 'downer', 'user']]);

    // Forgotten, nothing of it is left
    await button('Forget it').click();
    await until('the folder to be gone', async () => (await line().textContent()) ?? '', (words) => words === 'No folder chosen.');
    await expect(list().count()).resolves.toBe(0);
    await page.keyboard.press('Escape');
    await shown('welcome');
    expect(running.pageErrors).toEqual([]);
  }, 120000);

  test('the door for an AI from outside is closed until its switch is pressed, and says where its file is', async () => {
    const { page, app } = running;
    await menu(app, 'settings');
    await shown('settings');
    const line = () => page.locator('[data-gk="outside"]');
    const door = () => page.getByRole('switch', { name: 'Let an AI from outside work on the open project' });
    await tab('From outside').click();
    await expect(line().textContent()).resolves.toBe('Off. Nothing can connect.');
    await door().click();
    const words = await until('the door to be open', async () => (await line().textContent()) ?? '', (now) => now.startsWith('On, at '));
    expect(words).toMatch(/^On, at http:\/\/127\.0\.0\.1:\d+\/mcp\. The address and its token are in .+mcp\.json\.$/);
    // Nothing that looks like the token is on the page
    expect(await page.locator('body').innerText()).not.toMatch(/[0-9a-f]{64}/);
    await door().click();
    await until('the door to be closed', async () => (await line().textContent()) ?? '', (now) => now === 'Off. Nothing can connect.');

    // What the AI runs on: Claude Code until the user says otherwise; a key is kept and never shown again
    await tab('AI').click();
    const runsOn = () => page.locator('[data-gk="runs-on"]');
    const key = () => page.locator('[data-gk="key"]');
    await expect(runsOn().textContent()).resolves.toBe('Claude Code, with your Claude sign-in.');
    // One of two, each with its name: what a press chooses is what it says
    const choice = (name: string) => page.locator('[data-gk="runs-on-choice"] .c-seg-item', { hasText: name });
    await expect(choice('Claude Code').getAttribute('aria-checked')).resolves.toBe('true');
    await choice('API key').click();
    await until('the choice to show it', () => choice('API key').getAttribute('aria-checked'), (now) => now === 'true');
    await until('the API key to be chosen', async () => (await runsOn().textContent()) ?? '', (now) => now === 'Your API key.');
    if ((await key().textContent()) === 'No key is saved.') {
      // (A made-up key, on a computer whose keychain the app can use)
      await page.locator('input[aria-label="API key"]').fill('made-up-key-for-the-test-0123');
      await page.locator('[data-gk="set-runs-on"] .c-btn', { hasText: 'Save key' }).click();
      await until('the key to be kept', async () => (await key().textContent()) ?? '', (now) => now.startsWith('A key is saved'));
      await expect(page.locator('input[aria-label="API key"]').inputValue()).resolves.toBe('');
      expect(await page.content()).not.toContain('made-up-key-for-the-test-0123');
      await page.locator('[data-gk="set-runs-on"] .c-btn', { hasText: 'Remove key' }).click();
      await until('the key to be gone', async () => (await key().textContent()) ?? '', (now) => now === 'No key is saved.');
    } else {
      await expect(key().textContent()).resolves.toBe('This computer has no keychain the app can use, so a key cannot be saved here.');
    }
    await choice('Claude Code').click();
    await until('Claude Code to be chosen again', async () => (await runsOn().textContent()) ?? '', (now) => now === 'Claude Code, with your Claude sign-in.');

    // The model and how hard it thinks: Fable and high until the user says otherwise, and kept for the runs to come
    const picked = (name: string): Promise<string> => page.locator(`select[data-gk="${name}"]`).inputValue();
    await expect(picked('model')).resolves.toBe('fable');
    await expect(picked('effort')).resolves.toBe('high');
    await expect(page.locator('select[data-gk="model"] option').allTextContents()).resolves.toHaveLength(4);
    await page.locator('select[data-gk="model"]').selectOption('sonnet');
    await page.locator('select[data-gk="effort"]').selectOption('medium');
    await until('the model to be chosen', () => picked('model'), (now) => now === 'sonnet');
    await until('the effort to be chosen', () => picked('effort'), (now) => now === 'medium');
    expect(JSON.parse(readFileSync(join(folder, 'user', 'agent.json'), 'utf8'))).toMatchObject({ model: 'sonnet', effort: 'medium' });
    await page.locator('select[data-gk="model"]').selectOption('fable');
    await page.locator('select[data-gk="effort"]').selectOption('high');
    await until('the model to be Fable again', () => picked('model'), (now) => now === 'fable');

    // The two limits of a stage: what every run starts with. A number that cannot be used says so, and is not kept.
    const kept = (): { edits?: number; turns?: number } => JSON.parse(readFileSync(join(folder, 'user', 'agent.json'), 'utf8'));
    const edits = page.locator('input[aria-label="Edits per stage"]');
    const turns = page.locator('input[aria-label="Turns per stage"]');
    await expect(Promise.all([edits.inputValue(), turns.inputValue()])).resolves.toEqual(['40', '80']);
    await expect(page.locator('[data-gk="limits"] .c-help').allInnerTexts()).resolves.toEqual(['The stage pauses after this many edits.', 'A turn is one answer from the AI.']);
    await edits.fill('0');
    await expect(page.locator('[data-gk="limits"] .c-help.is-error').innerText()).resolves.toBe('A whole number, 1 to 200.');
    await edits.fill('25');
    await turns.fill('120');
    await expect(page.locator('[data-gk="limits"] .c-help.is-error').count()).resolves.toBe(0);
    await until('the limits to be kept', async () => kept(), (now) => now.edits === 25 && now.turns === 120);
    await edits.fill('40');
    await turns.fill('80');
    await until('the limits as they were', async () => kept(), (now) => now.edits === 40 && now.turns === 80);
    await tab('Plugins').click();
    await button('Close').click();
    await shown('welcome');
    expect(running.pageErrors).toEqual([]);
  }, 60000);


  test('the choice of sound output, as drawn, with made-up outputs', async () => {
    const { page, app } = running;
    const view: FlowView = {
      screen: {
        at: 'settings',
        audio: {
          types: ['Windows Audio', 'Windows Audio (Exclusive Mode)', 'DirectSound'],
          type: 'Windows Audio',
          outputs: ['Speakers (Made-up Audio 2x2)', 'Headphones (Made-up Audio 2x2)'],
          output: 'Speakers (Made-up Audio 2x2)',
          sampleRates: [44100, 48000, 96000],
          sampleRate: 48000,
          bufferSizes: [128, 256, 512, 1024],
          bufferSize: 256,
          fixed: false,
          problem: null,
        },
        plugins: [
          { name: 'Vintage Plate', maker: 'Greyfield', kind: 'effect', category: null, state: 'ready', reason: null, aiMayUse: true, aiMayLook: true, settings: 31, shown: 9, learned: { heard: ['tone', 'tail', 'width'], settings: 9, at: '2026-12-30T19:04:00Z', stale: false }, listening: null },
          { name: 'Glue Bus', maker: 'Northfield Audio', kind: 'effect', category: null, state: 'ready', reason: null, aiMayUse: true, aiMayLook: false, settings: 14, shown: 7, learned: { heard: ['level', 'dynamics'], settings: 7, at: '2026-11-02T10:30:00Z', stale: true }, listening: null },
          { name: 'Tilt', maker: 'Greyfield', kind: 'effect', category: null, state: 'ready', reason: null, aiMayUse: false, aiMayLook: false, settings: 12, shown: null, learned: null, listening: null },
          { name: 'Tape Deck 2', maker: '', kind: null, category: null, state: 'blocked', reason: 'Its scan stopped without a result (exit code 70).', aiMayUse: false, aiMayLook: false, settings: 0, shown: null, learned: null, listening: null },
          { name: 'Wide Boy', maker: 'Northfield Audio', kind: null, category: null, state: 'missing', reason: null, aiMayUse: false, aiMayLook: false, settings: 0, shown: null, learned: null, listening: null },
        ],
        listens: false,
        scan: { state: 'done', looked: 4, found: 3, blocked: 1, skipped: 0, message: null },
        places: null,
      },
      recent: [],
      problem: null,
      roles: [],
      open: null,
    };
    // Shown to the page as the main process would show it. The app itself is still on its welcome page.
    await app.evaluate(({ BrowserWindow }, shownView) => BrowserWindow.getAllWindows()[0]!.webContents.send('gk:flow', shownView), view);
    await shown('settings');
    await tab('Audio').click();
    const picked = (name: string): Promise<string> => page.locator(`select[data-gk="${name}"]`).inputValue();
    await expect(picked('audio-type')).resolves.toBe('Windows Audio');
    await expect(picked('audio-output')).resolves.toBe('Speakers (Made-up Audio 2x2)');
    await expect(picked('audio-rate')).resolves.toBe('48000');
    await expect(picked('audio-buffer')).resolves.toBe('256');
    await expect(page.locator('select[data-gk="audio-rate"] option').allTextContents()).resolves.toEqual(['44.1 kHz', '48 kHz', '96 kHz']);
    await expect(page.locator('[data-gk="set-audio"]').textContent()).resolves.toContain('5.3 ms');
    await expect(button('Play test tone').count()).resolves.toBe(1);
    await looksAsKept(page, 'settings-audio', '[data-gk="page"]');
    await tab('Plugins').click();
    await expect(rows().locator('.c-tag').allTextContents()).resolves.toEqual(['Ready', 'Ready', 'Changed since then', 'Ready', 'Blocked', 'Not installed']);
    await expect(scan().textContent()).resolves.toBe('Looked at 4 files \u00b7 found 3 plugins \u00b7 1 blocked.');
    // What listening found is said in a few words, with how much of the plugin it was and when
    const listening = (): Promise<string[]> => page.locator('[data-gk="listening"]').evaluateAll((all) => all.map((one) => `${one.getAttribute('data-state')}: ${one.textContent}`));
    await expect(listening()).resolves.toEqual([
      'learned: Changes tone, tail and width9 settings \u00b7 30 Dec 2026',
      'stale: Changes level and dynamics7 settings \u00b7 2 Nov 2026Changed since thenListen again',
      'none: Listen',
    ]);
    await expect(page.locator('[data-gk="to-listen"]').textContent()).resolves.toBe('1 plugin the AI may use needs listening to.');
    await looksAsKept(page, 'settings', '[data-gk="page"]');

    // Each tab shows its own part and nothing of the others
    const parts = (): Promise<string[]> => page.locator('.w-set').evaluateAll((all) => all.map((one) => one.getAttribute('data-gk') ?? ''));
    await tab('From outside').click();
    await expect(parts()).resolves.toEqual(['set-outside']);
    await expect(tab('From outside').getAttribute('aria-selected')).resolves.toBe('true');
    await looksAsKept(page, 'settings-outside', '[data-gk="page"]');
    await tab('AI').click();
    await expect(parts()).resolves.toEqual(['set-runs-on']);
    await looksAsKept(page, 'settings-ai', '[data-gk="page"]');
    await tab('Plugins').click();
    await expect(parts()).resolves.toEqual(['set-plugins']);
    // A list of plugins longer than the window is scrolled by the wheel, and the tabs stay where they are
    await page.locator('[data-gk="set-plugins"]').hover();
    await page.mouse.wheel(0, 4000);
    await expect(tab('Plugins').isVisible()).resolves.toBe(true);

    // While plugins are listened to: how far the one is, that the next one waits, and one that did not go through
    const during: FlowView = {
      ...view,
      screen: {
        ...(view.screen as Extract<FlowView['screen'], { at: 'settings' }>),
        listens: true,
        plugins: [
          { name: 'Vintage Plate', maker: 'Greyfield', kind: 'effect', category: null, state: 'ready', reason: null, aiMayUse: true, aiMayLook: false, settings: 31, shown: 9, learned: null, listening: { state: 'listening', done: 3, of: 9, setting: 'Decay', problem: null } },
          { name: 'Glue Bus', maker: 'Northfield Audio', kind: 'effect', category: null, state: 'ready', reason: null, aiMayUse: true, aiMayLook: false, settings: 14, shown: 7, learned: { heard: ['level', 'dynamics'], settings: 7, at: '2026-11-02T10:30:00Z', stale: true }, listening: { state: 'waiting', done: 0, of: 0, setting: '', problem: null } },
          { name: 'Hum Lifter', maker: 'Greyfield', kind: 'effect', category: null, state: 'ready', reason: null, aiMayUse: true, aiMayLook: false, settings: 5, shown: 5, learned: null, listening: { state: 'failed', done: 0, of: 0, setting: '', problem: 'The plugin stopped working while it was listened to. Nothing was learned about it.' } },
          { name: 'Tilt', maker: 'Greyfield', kind: 'effect', category: null, state: 'ready', reason: null, aiMayUse: false, aiMayLook: false, settings: 12, shown: null, learned: null, listening: null },
        ],
      },
    };
    await app.evaluate(({ BrowserWindow }, shownView) => BrowserWindow.getAllWindows()[0]!.webContents.send('gk:flow', shownView), during);
    await until('the listening to be shown', listening, (now) => now.length === 4);
    await expect(listening()).resolves.toEqual([
      'listening: Decay \u00b7 4 of 9',
      'waiting: Waiting its turn',
      'failed: Not learnedThe plugin stopped working while it was listened to. Nothing was learned about it.Listen again',
      'none: Listen',
    ]);
    await expect(button('Stop listening').count()).resolves.toBe(1);
    await looksAsKept(page, 'settings-listening', '[data-gk="page"]');
    await app.evaluate(({ BrowserWindow }, shownView) => BrowserWindow.getAllWindows()[0]!.webContents.send('gk:flow', shownView), view);
    await until('the settings at rest again', listening, (now) => now.length === 3);

    // Instruments apart: what each plugin says of its kind is under its name, and instruments are not in the list
    // of effects. They are counted in a line below it, and shown on asking, without a switch.
    const kinds: FlowView = {
      ...view,
      screen: {
        ...(view.screen as Extract<FlowView['screen'], { at: 'settings' }>),
        plugins: [
          { name: 'Glue Bus', maker: 'Northfield Audio', kind: 'effect', category: 'Dynamics', state: 'ready', reason: null, aiMayUse: true, aiMayLook: false, settings: 14, shown: 7, learned: { heard: ['level', 'dynamics'], settings: 7, at: '2026-12-30T19:04:00Z', stale: false }, listening: null },
          { name: 'Paper Organ', maker: 'Greyfield', kind: 'instrument', category: 'Synth', state: 'ready', reason: null, aiMayUse: false, aiMayLook: false, settings: 212, shown: null, learned: null, listening: null },
          { name: 'Sample Shelf', maker: 'Northfield Audio', kind: 'instrument', category: null, state: 'ready', reason: null, aiMayUse: false, aiMayLook: false, settings: 4000, shown: null, learned: null, listening: null },
          { name: 'Tilt', maker: 'Greyfield', kind: 'effect', category: 'EQ, Filter', state: 'ready', reason: null, aiMayUse: false, aiMayLook: false, settings: 12, shown: null, learned: null, listening: null },
          { name: 'Vintage Plate', maker: 'Greyfield', kind: 'effect', category: 'Reverb', state: 'ready', reason: null, aiMayUse: true, aiMayLook: false, settings: 31, shown: 9, learned: null, listening: null },
          { name: 'Wire Tools', maker: 'Lone Bench', kind: 'effect', category: null, state: 'ready', reason: null, aiMayUse: false, aiMayLook: false, settings: 2100, shown: null, learned: null, listening: null },
        ],
        scan: { state: 'done', looked: 6, found: 6, blocked: 0, skipped: 0, message: null },
      },
    };
    await app.evaluate(({ BrowserWindow }, shownView) => BrowserWindow.getAllWindows()[0]!.webContents.send('gk:flow', shownView), kinds);
    const names = (): Promise<string[]> => rows().locator('.w-two > b').allTextContents();
    await until('the effects alone to be listed', names, (now) => now.length === 4);
    await expect(names()).resolves.toEqual(['Glue Bus', 'Tilt', 'Vintage Plate', 'Wire Tools']);
    await expect(rows().locator('.w-two > .mut').allTextContents()).resolves.toEqual(['Northfield Audio \u00b7 Dynamics', 'Greyfield \u00b7 EQ, Filter', 'Greyfield \u00b7 Reverb', 'Lone Bench']);
    await expect(page.locator('[data-gk="instruments"] .mut').textContent()).resolves.toBe('2 instruments were found too. The AI works on recorded sound, so it is offered effects only.');
    await looksAsKept(page, 'settings-kinds', '[data-gk="page"]');
    await button('Show them').click();
    await until('the instruments to be listed', names, (now) => now.length === 6);
    await expect(names()).resolves.toEqual(['Glue Bus', 'Tilt', 'Vintage Plate', 'Wire Tools', 'Paper Organ', 'Sample Shelf']);
    await looksAsKept(page, 'settings-kinds-open', '[data-gk="page"]');
    await button('Hide them').click();
    await until('the instruments to be hidden again', names, (now) => now.length === 4);
    await app.evaluate(({ BrowserWindow }, shownView) => BrowserWindow.getAllWindows()[0]!.webContents.send('gk:flow', shownView), view);
    await until('the settings at rest once more', listening, (now) => now.length === 3);

    // The main process is on its welcome page: what is pressed on a page it did not show is not taken
    await tab('Audio').click();
    await page.locator('select[data-gk="audio-rate"]').selectOption('96000');
    await button('Play test tone').click();
    await button('Close').click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.send('gk:flow', null));
    expect(running.pageErrors).toEqual([]);
  }, 60000);

  // A PROPOSAL, for the owner to look at before it is built: the app never shows this page. Its picture is taken here
  // with made-up content.
  test('a plugin\'s own page, as drawn, with made-up content: what was heard of each setting, the user\'s words, and what the AI may set', async () => {
    const { page, app } = running;
    const view: FlowView = {
      screen: {
        at: 'plugin',
        plugin: {
          row: 0,
          name: 'Vintage Plate',
          maker: 'Greyfield',
          aiMayUse: true,
          aiMayLook: true,
          learned: { heard: ['tone', 'tail', 'width'], settings: 9, at: '2026-12-30T10:00:00Z', stale: false },
          listening: null,
          listens: false,
          words: 'A plate reverb. For voices and the snare, not for the bass.',
          settings: [
            { id: 'p1', name: 'Decay', from: '0.2 s', to: '12.0 s', heard: 'Tail: 0.3 s at "0.2 s", 4.1 s at "4.0 s", 11.6 s at "12.0 s".', listened: true, words: 'Under 3 s on a voice', matters: true },
            { id: 'p2', name: 'Pre-delay', from: '0 ms', to: '250 ms', heard: null, listened: true, words: 'Sets the reverb back in time. 20 to 40 ms keeps a voice clear', matters: true },
            { id: 'p3', name: 'Damping', from: '1.0 kHz', to: '16.0 kHz', heard: 'Tone: \u22129.4 dB at 8 kHz at "1.0 kHz", \u22123.1 dB at 8 kHz at "4.0 kHz".', listened: true, words: '', matters: true },
            { id: 'p4', name: 'Low cut', from: '20 Hz', to: '1.0 kHz', heard: 'Tone: \u22127.8 dB at 125 Hz at "500 Hz", \u221212.2 dB at 250 Hz at "1.0 kHz".', listened: true, words: '', matters: true },
            { id: 'p5', name: 'Width', from: '0 %', to: '100 %', heard: 'Width: the sides alike at "0 %", far apart at "100 %".', listened: true, words: '', matters: true },
            { id: 'p6', name: 'Mix', from: '0 %', to: '100 %', heard: 'Tail: none at "0 %", 2.4 s at "100 %". Level: \u22124.2 dB at "100 %".', listened: true, words: 'On a send it stays at 100 %', matters: true },
            { id: 'p7', name: 'Drive', from: '0.0 dB', to: '18.0 dB', heard: 'Level: +6.9 dB at "18.0 dB". Overtones: none at "0.0 dB", clear at "18.0 dB".', listened: true, words: '', matters: true },
            { id: 'p8', name: 'Modulation', from: '0 %', to: '100 %', heard: null, listened: true, words: '', matters: true },
            { id: 'p9', name: 'Freeze', from: 'Off', to: 'On', heard: 'Tail: goes on to the end of the sound at "On".', listened: true, words: 'Never', matters: false },
          ],
          more: 22,
        },
      },
      recent: [],
      problem: null,
      roles: [],
      open: null,
    };
    await app.evaluate(({ BrowserWindow }, shownView) => BrowserWindow.getAllWindows()[0]!.webContents.send('gk:flow', shownView), view);
    await shown('plugin');
    await expect(page.getByRole('switch', { name: /^The AI is shown / }).count()).resolves.toBe(9);
    await expect(page.getByRole('switch', { name: 'The AI is shown Freeze and may set it' }).getAttribute('aria-checked')).resolves.toBe('false');
    await expect(page.getByRole('textbox', { name: 'Your notes on Decay' }).inputValue()).resolves.toBe('Under 3 s on a voice');
    await expect(button('Show 22 more').count()).resolves.toBe(1);
    await looksAsKept(page, 'plugin', '[data-gk="page"]');
    expect(running.pageErrors).toEqual([]);
  }, 60000);
});
