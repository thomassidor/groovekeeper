// The gallery as a page, in the browser the app has. Three things are held here:
//
// 1. Each component, as React draws it, against its drawing from docs/identity.html, pixel for pixel. Both are
//    put on a page with the same styles in the same browser on the same computer, so nothing may differ: but for
//    the last step of rounding at the edge of a letter, where the browser itself is not the same twice (measured:
//    now and then 4 pixels of 390 000, each 1 of 255 away in one colour). The clips and the timeline are painted
//    on a canvas where the drawing is SVG: those are held to be alike to the eye (see the test).
// 2. Each against the screenshot that is kept for this system in packages/design/screenshots, where one is kept.
//    Those are the pictures the owner approves. Another computer smooths letters a little differently, so a few
//    pixels may differ; a changed colour, size or word is far more than that.
//    GK_UPDATE_SHOTS=1 writes them anew. Where none is kept for the system, they are written to
//    packages/design/dist/shots to be looked at.
// 3. That the components are worked by pointer and by keyboard, under "Try them" on the same page.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { componentGallery } from '../../../scripts/identity/page.mjs';
import { timelineDefs } from '../../../scripts/identity/timeline.mjs';
import { pixelsApart, readPng } from './png.ts';

interface DrawnGroup {
  name: string;
  why: string;
  top: boolean;
  cells: Array<{ html: string; label: string; style: string }>;
}

const design = resolve(import.meta.dirname, '..');
const built = join(design, 'dist', 'gallery');
const kept = join(design, 'screenshots', process.platform);
const fresh = join(design, 'dist', 'shots', process.platform);
const update = process.env.GK_UPDATE_SHOTS === '1';

// The electron package's main export is the path of the program it downloaded
const electronProgram = (): string => createRequire(import.meta.url)('electron') as unknown as string;
// A window needs a screen to open on: Linux without one (a build machine, outside xvfb-run) has none
const hasScreen = process.platform !== 'linux' || !!process.env.DISPLAY || !!process.env.WAYLAND_DISPLAY;
const hasElectron = ((): boolean => {
  try {
    return hasScreen && existsSync(electronProgram());
  } catch {
    return false;
  }
})();
// Where the engine must be there, the browser must be too: a skipped test is then a failure
if (!hasElectron && process.env.GK_ENGINE_REQUIRED === '1') throw new Error('Electron is not installed or has no screen, and the tests of the gallery page need it.');

const idOf = (name: string): string => `c-${name.toLowerCase().replace(/[^a-z]+/g, '-')}`;
const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');

// Which groups have a cell that is painted on a canvas where the drawing is SVG
let painted: boolean[] = [];

// The drawn gallery as a page: the drawings' own markup, in the same frame and with the same styles as the React one
function drawnPage(groups: DrawnGroup[], styles: string[]): string {
  const body = groups
    .map((group) => {
      const cells = group.cells.map((cell) => `<div class="doc-cell"${cell.style ? ` style="${cell.style}"` : ''}>${cell.html}<span class="lab">${escape(cell.label)}</span></div>`).join('');
      return `<div class="doc-comp ${group.top ? 'is-top' : ''}" id="${idOf(group.name)}"><div class="doc-comp-head"><b>${escape(group.name)}</b><span class="mut">${escape(group.why)}</span></div><div class="doc-comp-body gk">${cells}</div></div>`;
    })
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Drawn</title>${styles.map((href) => `<link rel="stylesheet" href="${href}">`).join('')}</head><body>${timelineDefs('compact')}<div id="page">${body}</div></body></html>`;
}

describe.skipIf(!hasElectron)('the gallery page, in the browser the app has', () => {
  const groups = componentGallery() as DrawnGroup[];
  let app: ElectronApplication;
  let page: Page;
  const pageErrors: string[] = [];
  const react: Buffer[] = [];
  const drawn: Buffer[] = [];

  const shots = async (): Promise<Buffer[]> => {
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const out: Buffer[] = [];
    // Each group by itself on the page: its picture then does not depend on how tall the groups above it are
    // (a group that ends between two pixels moves every later one by a part of a pixel)
    const only = (id: string | null): Promise<void> =>
      page.evaluate((shown) => {
        for (const group of document.querySelectorAll<HTMLElement>('.doc-comp')) group.style.display = shown === null || group.id === shown ? '' : 'none';
      }, id);
    for (const group of groups) {
      await only(idOf(group.name));
      out.push(await page.locator(`#${idOf(group.name)}`).screenshot({ animations: 'disabled', caret: 'hide' }));
    }
    await only(null);
    return out;
  };

  beforeAll(async () => {
    await build({ configFile: join(design, 'gallery', 'vite.config.ts') });

    app = await electron.launch({ executablePath: electronProgram(), args: [join(design, 'gallery', 'electron-main.cjs'), join(built, 'index.html')] });
    page = await app.firstWindow();
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') pageErrors.push(message.text());
    });
    // The page is as wide as the design's small window whatever screen there is: a build machine's is smaller,
    // and a window can't be larger than its screen
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator('#live').waitFor();
    expect(await page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1280, 800]);

    painted = await page.evaluate(() => [...document.querySelectorAll('.doc-comp:not(.doc-live)')].map((group) => group.querySelector('[data-canvas]') !== null));
    react.push(...(await shots()));

    // The drawings, on a page beside the built one so that it finds the same styles
    const styles = await page.evaluate(() => [...document.querySelectorAll('link[rel="stylesheet"]')].map((link) => link.getAttribute('href') ?? ''));
    writeFileSync(join(built, 'drawn.html'), drawnPage(groups, styles));
    await page.goto(new URL('drawn.html', page.url()).href);
    await page.locator(`#${idOf(groups[groups.length - 1]!.name)}`).waitFor();
    drawn.push(...(await shots()));

    await page.goto(new URL('index.html', page.url()).href);
    await page.locator('#live').waitFor();
  }, 120000);

  afterAll(async () => {
    await app?.close();
  });

  test('the page has every component, and nothing on it goes wrong', () => {
    expect(react).toHaveLength(groups.length);
    expect(drawn).toHaveLength(groups.length);
    expect(pageErrors).toEqual([]);
  });

  test('each component as React draws it is its drawing, pixel for pixel', () => {
    const apart: string[] = [];
    for (const [i, group] of groups.entries()) {
      const a = readPng(react[i]!);
      const b = readPng(drawn[i]!);
      // A picture of nothing would be alike too
      expect(a.width, group.name).toBeGreaterThan(600);
      expect(a.height, group.name).toBeGreaterThan(60);
      expect(new Set(a.pixels.subarray(0, a.width * a.height * 4).filter((_, at) => at % 4 === 0)).size, group.name).toBeGreaterThan(2);
      // A canvas and SVG are two painters. They put the same shapes in the same places, but smooth an edge that
      // lies between two pixels each in their own way. Measured: of the timeline's 763 059 pixels, 4 807 differ at
      // all and 54 by more than 48 of 255; of the clips' 307 901, 221 and none. So 1 pixel in 2 000 may differ by
      // more than 48: a line that is missing, a waveform moved by a pixel or another colour is far more than that.
      // What is not painted is the same markup drawn twice, and is the same picture. But for the smoothing of
      // letters on macOS, which is not the same each time: measured there, two pixels of one letter apart by 6 of
      // 255. So 8 is let through: nothing that an eye sees, and a wrong colour or a moved line is far more.
      const { count, where } = painted[i] ? pixelsApart(a, b, 48) : pixelsApart(a, b, 8);
      // (And on macOS a pixel or two of a letter can be apart by a little more than that, in one run and not the
      // next: seen in CI, 2 of 659 120 and 2 of 498 960. A handful is let through there.)
      if (count > (painted[i] ? a.width * a.height * 0.0005 : process.platform === 'darwin' ? 6 : 0)) {
        apart.push(`${group.name}: ${count} of ${a.width * a.height} pixels, ${where}`);
        // Both pictures, for a person who goes looking
        const folder = join(design, 'dist', 'shots', 'apart');
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, `${idOf(group.name).slice(2)}-react.png`), react[i]!);
        writeFileSync(join(folder, `${idOf(group.name).slice(2)}-drawn.png`), drawn[i]!);
      }
    }
    expect(apart).toEqual([]);
  });

  test('each component against the screenshot kept for this system', () => {
    const name = (i: number): string => `${String(i + 1).padStart(2, '0')}-${idOf(groups[i]!.name).slice(2)}.png`;
    if (update || !existsSync(kept)) {
      const folder = update ? kept : fresh;
      rmSync(folder, { recursive: true, force: true });
      mkdirSync(folder, { recursive: true });
      for (const [i, shot] of react.entries()) writeFileSync(join(folder, name(i)), shot);
      return;
    }
    expect(readdirSync(kept).sort()).toEqual(groups.map((_, i) => name(i)));
    const apart: string[] = [];
    for (const [i, group] of groups.entries()) {
      const now = readPng(react[i]!);
      const then = readPng(readFileSync(join(kept, name(i))));
      // Smoothing of letters may differ a little between two computers: a few pixels, each by a little
      const { count, where } = pixelsApart(now, then, 40);
      if (count > now.width * now.height * 0.002) apart.push(`${group.name}: ${count} of ${now.width * now.height} pixels, ${where}`);
    }
    if (apart.length > 0) {
      mkdirSync(fresh, { recursive: true });
      for (const [i, shot] of react.entries()) writeFileSync(join(fresh, name(i)), shot);
    }
    expect(apart, `What the page looks like now is in ${fresh}`).toEqual([]);
  });

  // ---- worked by pointer and keyboard

  const css = (selector: string, property: string): Promise<string> => page.locator(selector).first().evaluate((element, p) => getComputedStyle(element).getPropertyValue(p), property);
  const token = (name: string): Promise<string> =>
    page.evaluate((n) => {
      const probe = document.createElement('i');
      probe.style.color = `var(${n})`;
      document.body.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    }, name);

  test('a button is pressed by a click, by Enter and by Space, and one that is not now by none of them', async () => {
    const button = page.locator('[data-gk="live-button"] .c-btn').first();
    const notNow = page.locator('[data-gk="live-button"] .c-btn.is-disabled');
    const presses = page.locator('[data-gk="presses"]');

    await button.click();
    await expect.poll(() => presses.textContent()).toBe('1');
    await button.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await expect.poll(() => presses.textContent()).toBe('3');

    await notNow.click({ force: true });
    expect(await notNow.getAttribute('tabindex')).toBeNull();
    expect(await presses.textContent()).toBe('3');
  });

  test('Tab reaches what can be pressed, in order, with the focus outline, and passes what is not now', async () => {
    const button = page.locator('[data-gk="live-button"] .c-btn').first();
    await button.focus();
    // The button is the first thing on the page that Tab reaches. Back from it, the focus leaves the page by the
    // window and comes in again at the page's end, and forward from there the same way round: the browser does
    // that in its own time, after the key has been taken. So each key waits for the focus to have landed: a key
    // that came before it had was followed by the landing of the one before, at the wrong end of the page.
    await page.keyboard.press('Shift+Tab');
    await expect.poll(() => button.evaluate((element) => document.activeElement !== element && document.activeElement !== document.body && document.activeElement !== null)).toBe(true);
    await page.keyboard.press('Tab');
    await expect.poll(() => button.evaluate((element) => element === document.activeElement)).toBe(true);
    // Reached by keyboard, it has the outline of the design: 2 px, in the focus colour
    expect(await css('[data-gk="live-button"] .c-btn', 'outline-style')).toBe('solid');
    expect(await css('[data-gk="live-button"] .c-btn', 'outline-width')).toBe('2px');
    expect(await css('[data-gk="live-button"] .c-btn', 'outline-color')).toBe(await token('--gk-color-line-focus'));

    // The next is the switch: the button that is not now is passed
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.className)).toContain('c-sw');
    // A switch has its outline on the box, not around its words
    expect(await css('[data-gk="live-switch"] .c-sw i', 'outline-style')).toBe('solid');
    expect(await css('[data-gk="live-switch"] .c-sw', 'outline-style')).toBe('none');
  });

  test('a click does not leave the focus outline behind', async () => {
    await page.locator('[data-gk="live-button"] .c-btn').first().click();
    expect(await css('[data-gk="live-button"] .c-btn', 'outline-style')).toBe('none');
  });

  test('the pointer over a button raises it, and not one that is not now', async () => {
    const raised = await token('--gk-color-ground-raised');
    await page.locator('[data-gk="live-button"] .c-btn').first().hover();
    expect(await css('[data-gk="live-button"] .c-btn', 'background-color')).toBe(raised);
    await page.locator('[data-gk="live-button"] .c-btn.is-disabled').hover({ force: true });
    expect(await css('[data-gk="live-button"] .c-btn.is-disabled', 'background-color')).not.toBe(raised);
    await page.mouse.move(0, 0);
  });

  test('a switch, a checkbox, segments, a choice and tabs change what they show', async () => {
    const toggle = page.locator('[data-gk="live-switch"] .c-sw');
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('true');
    expect(await toggle.getAttribute('class')).toContain('is-on');
    await toggle.click();
    await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false');

    const check = page.locator('[data-gk="live-switch"] .c-check');
    await check.click();
    await expect.poll(() => check.getAttribute('aria-checked')).toBe('true');
    expect(await check.locator('svg').count()).toBe(1);

    const b = page.locator('[data-gk="live-segments"] .c-seg-item', { hasText: 'B' });
    await b.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => b.getAttribute('aria-checked')).toBe('true');

    const second = page.locator('[data-gk="live-choice"] .c-choice').nth(1);
    await second.click();
    await expect.poll(() => second.getAttribute('aria-checked')).toBe('true');
    expect(await page.locator('[data-gk="live-choice"] .c-choice').first().getAttribute('aria-checked')).toBe('false');

    const audio = page.locator('[data-gk="live-tabs"] .c-tab', { hasText: 'Audio' });
    await audio.click();
    await expect.poll(() => audio.getAttribute('aria-selected')).toBe('true');
  });

  test('an input is typed in, in the drawn box, which has the outline while it is', async () => {
    const field = page.locator('[data-gk="live-input"] input');
    expect(await field.getAttribute('placeholder')).toBe('Say what to change');
    await field.click();
    await page.keyboard.type('Less reverb');
    expect(await field.inputValue()).toBe('Less reverb');
    await expect.poll(() => page.locator('[data-gk="live-input"] .c-help').textContent()).toBe('11 characters');
    expect(await css('[data-gk="live-input"] .c-in', 'outline-style')).toBe('solid');
    // What is typed has the face and colour of the box, not the browser's own
    expect(await css('[data-gk="live-input"] input', 'font-family')).toBe(await css('[data-gk="live-input"] .c-in', 'font-family'));
    expect(await css('[data-gk="live-input"] input', 'color')).toBe(await token('--gk-color-text-primary'));
  });

  test('on a track, solo, mute and "as is" each do their own thing, and a click on the name selects it', async () => {
    const track = page.locator('[data-gk="live-track"] .c-tr');
    await track.getByRole('button', { name: 'Solo, for listening only' }).click();
    await expect.poll(() => track.getByRole('button', { name: 'Solo, for listening only' }).getAttribute('aria-pressed')).toBe('true');
    await track.getByRole('switch', { name: 'Leave Lead vocal as is' }).click();
    await expect.poll(() => track.getAttribute('class')).toContain('is-locked');
    await track.locator('.c-tr-name').click();
    await expect.poll(() => track.getAttribute('class')).toContain('is-selected');
    expect(pageErrors).toEqual([]);
  });
});
