// The React components against their drawings. docs/identity.html is drawn by scripts/identity: its gallery, section
// 6, shows every component in every state. The React gallery shows the same cells in the same order, and here each
// is held against its drawing: the same elements, the same classes, the same words.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { componentGallery } from '../../../scripts/identity/page.mjs';
import { Button, Check, Choice, Gallery, Input, Link, Segments, Switch, Tabs, TrackHeader, gallery, styleOf } from '../src/index.ts';

interface DrawnCell {
  html: string;
  label: string;
  style: string;
}
interface DrawnGroup {
  name: string;
  why: string;
  top: boolean;
  cells: DrawnCell[];
}

const drawn = componentGallery() as DrawnGroup[];

// What the components have and the drawings lack: they can be reached and worked by keyboard, and say so to a
// screen reader. Tested below by themselves.
const added = new Set(['tabindex', 'aria-pressed', 'aria-disabled']);

const decode = (text: string): string =>
  text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

// One line for each tag and each piece of text, so that two ways of writing the same thing come out alike: the
// attributes in order of their names, the classes in order, `<x/>` as `<x></x>`, entities as their characters.
function lines(html: string, ignore: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const token = /<\/([a-zA-Z0-9-]+)>|<([a-zA-Z0-9-]+)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g;
  let rest = 0;
  for (const m of html.matchAll(token)) {
    if (m.index !== rest) throw new Error(`Can't read the markup at ${rest}: ${html.slice(rest, rest + 40)}`);
    rest = m.index + m[0].length;
    if (m[1]) {
      out.push(`</${m[1]}>`);
    } else if (m[2]) {
      const attributes: string[] = [];
      for (const a of (m[3] ?? '').matchAll(/([^\s=>/]+)(?:="([^"]*)")?/g)) {
        const name = a[1]!;
        if (ignore.has(name)) continue;
        let value = decode(a[2] ?? '');
        if (name === 'class') value = value.split(/\s+/).filter(Boolean).sort().join(' ');
        if (name === 'style')
          value = value
            .split(';')
            .map((part) => part.trim().replace(/\s*:\s*/, ':'))
            .filter(Boolean)
            .join(';');
        if (name === 'class' && !value) continue;
        attributes.push(`${name}="${value}"`);
      }
      out.push(`<${m[2]}${attributes.sort().map((a) => ` ${a}`).join('')}>`);
      if (m[4]) out.push(`</${m[2]}>`);
    } else {
      out.push(decode(m[5]!));
    }
  }
  if (rest !== html.length) throw new Error(`Can't read the markup at ${rest}`);
  return out;
}

describe('the gallery of React components is the gallery of the drawings', () => {
  test('the same components, in the same order, each with the same cells', () => {
    expect(gallery.map((group) => group.name)).toEqual(drawn.map((group) => group.name));
    for (const [i, group] of gallery.entries()) {
      const d = drawn[i]!;
      expect(group.why, group.name).toBe(d.why);
      expect(!!group.top, group.name).toBe(d.top);
      expect(group.cells.map((cell) => cell.label), group.name).toEqual(d.cells.map((cell) => cell.label));
      expect(group.cells.map((cell) => cell.style ?? ''), group.name).toEqual(d.cells.map((cell) => cell.style));
    }
  });

  for (const [i, group] of gallery.entries()) {
    const cells = group.cells.map((cell, j) => ({ cell, drawing: drawn[i]?.cells[j] })).filter(({ cell }) => cell.body !== null);
    if (cells.length === 0) continue;
    test.each(cells.map(({ cell, drawing }) => [cell.label, cell, drawing] as const))(`${group.name}: %s`, (_label, cell, drawing) => {
      expect(lines(renderToStaticMarkup(cell.body), added)).toEqual(lines(drawing!.html, added));
    });
  }

  test('what is not a React component is named, with the step that draws it', () => {
    const later = gallery.flatMap((group) => group.cells.filter((cell) => cell.body === null).map((cell) => `${group.name} / ${cell.label}: ${cell.later}`));
    expect(later).toEqual([
      'Clip and automation / Clip: W4',
      'Clip and automation / On a track left as is: W4',
      'Clip and automation / Bus: the sum, fainter, no body: W4',
      'Clip and automation / The AI is changing it: W4',
      'Clip and automation / With automation: W4',
      'Clip and automation / The AI is writing automation: W4',
      'Timeline / With the AI at work on one lane, the bars it is measuring, a loop, and the playhead: W4',
      'Device card / The AI is changing it: W5',
      'Device card / Graph card: W5',
    ]);
  });

  test('the page of them all is laid out as the drawn one', () => {
    const page = renderToStaticMarkup(<Gallery />);
    expect(page.match(/class="doc-comp /g)).toHaveLength(drawn.length);
    expect(page.match(/class="doc-cell"/g)).toHaveLength(drawn.reduce((n, group) => n + group.cells.length, 0));
    expect(page).toContain('<div class="doc-comp is-top" id="c-activity-item">');
    expect(page).toContain('<div class="doc-cell" style="width:216px;--row:33px">');
  });

  test('a style is read as the drawings write it', () => {
    expect(styleOf('width:216px;--row:33px')).toEqual({ width: '216px', '--row': '33px' });
    expect(styleOf('display:flex;flex-direction:column;gap:10px')).toEqual({ display: 'flex', flexDirection: 'column', gap: '10px' });
    expect(styleOf(undefined)).toBeUndefined();
  });
});

// A component without hooks is a plain function: called, it gives its element, whose handlers can be tried here
// without a page.
type Handlers = { tabIndex?: number; onClick?: (event: { stopPropagation: () => void }) => void; onKeyDown?: (event: { key: string; preventDefault: () => void; stopPropagation: () => void }) => void; 'aria-disabled'?: string; 'aria-pressed'?: boolean; 'aria-checked'?: boolean };
const press = (props: Handlers, key: string): boolean => {
  let prevented = false;
  props.onKeyDown?.({ key, preventDefault: () => void (prevented = true), stopPropagation: () => undefined });
  return prevented;
};

// A click is the part's own: it does not go on to what the part sits in
const click = (props: Handlers): boolean => {
  let stopped = false;
  props.onClick?.({ stopPropagation: () => void (stopped = true) });
  return stopped;
};

describe('what the components add to the drawings: they can be worked, by mouse and by keyboard', () => {
  test('a button with something to do is reached with Tab and pressed with Enter, Space or a click', () => {
    let pressed = 0;
    const props = Button({ children: 'Go', onPress: () => void pressed++ }).props as Handlers;
    expect(props.tabIndex).toBe(0);
    click(props);
    expect(press(props, 'Enter')).toBe(true);
    expect(press(props, ' ')).toBe(true);
    expect(press(props, 'a')).toBe(false);
    expect(pressed).toBe(3);
    expect(click(props)).toBe(true);
  });

  test('a button that is not now, or has nothing to do, is not reached and does nothing', () => {
    let pressed = 0;
    const off = Button({ children: 'Go', disabled: true, onPress: () => void pressed++ }).props as Handlers;
    expect(off.tabIndex).toBeUndefined();
    expect(off.onClick).toBeUndefined();
    expect(off['aria-disabled']).toBe('true');
    press(off, 'Enter');
    expect(pressed).toBe(0);
    expect((Button({ children: 'Go' }).props as Handlers).tabIndex).toBeUndefined();
  });

  test('a button that stays down says whether it is', () => {
    expect((Button({ children: 'S', on: true }).props as Handlers)['aria-pressed']).toBe(true);
    expect((Button({ children: 'S', on: false }).props as Handlers)['aria-pressed']).toBe(false);
    expect((Button({ children: 'Go' }).props as Handlers)['aria-pressed']).toBeUndefined();
  });

  test('a switch and a checkbox turn over, and say the other state', () => {
    const said: boolean[] = [];
    press(Switch({ on: false, onChange: (on) => void said.push(on) }).props as Handlers, ' ');
    click(Switch({ on: true, onChange: (on) => void said.push(on) }).props as Handlers);
    press(Check({ children: 'Stems', on: false, onChange: (on) => void said.push(on) }).props as Handlers, 'Enter');
    expect(said).toEqual([true, false, true]);
    expect((Switch({ on: true, disabled: true, onChange: () => void said.push(true) }).props as Handlers).tabIndex).toBeUndefined();
  });

  test('a link, a choice, a select and a tab are pressed the same way', () => {
    const pressed: string[] = [];
    click(Link({ children: 'Undo', onPress: () => void pressed.push('link') }).props as Handlers);
    press(Choice({ title: 'Staged', children: 'Stops.', onPress: () => void pressed.push('choice') }).props as Handlers, 'Enter');
    press(Input({ kind: 'select', value: 'A major', onPress: () => void pressed.push('select') }).props as Handlers, ' ');
    expect(pressed).toEqual(['link', 'choice', 'select']);
    // A plain input is not pressed: it is typed in
    expect((Input({ value: 'x', onPress: () => void pressed.push('no') }).props as Handlers).tabIndex).toBeUndefined();

    const markup = renderToStaticMarkup(<Tabs items={[{ name: 'Claude', icon: 'terminal' }, { name: 'Audio', icon: 'volume-2' }]} on="Claude" onChange={() => undefined} />);
    expect(markup.match(/tabindex="0"/g)).toHaveLength(2);
    expect(renderToStaticMarkup(<Segments items={['A', 'B']} on="A" onChange={() => undefined} />).match(/tabindex="0"/g)).toHaveLength(2);
    expect(renderToStaticMarkup(<Segments items={['A', 'B']} on="A" disabled onChange={() => undefined} />)).not.toContain('tabindex');
  });

  test('on a track, solo, mute and "as is" are each given their own thing to do', () => {
    const markup = renderToStaticMarkup(<TrackHeader name="Bass" kind="audio" colour="05" onSolo={() => undefined} onMute={() => undefined} onLock={() => undefined} />);
    expect(markup.match(/tabindex="0"/g)).toHaveLength(3);
    expect(markup).toContain('aria-label="Solo, for listening only"');
    expect(markup).toContain('aria-label="Leave Bass as is"');
    // The master can't be left as is
    expect(renderToStaticMarkup(<TrackHeader name="Master" kind="master" colour="neutral" onSolo={() => undefined} onMute={() => undefined} onLock={() => undefined} />).match(/tabindex="0"/g)).toHaveLength(2);
  });
});
