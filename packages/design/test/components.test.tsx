// The React components against their drawings. docs/identity.html is drawn by scripts/identity: its gallery, section
// 6, shows every component in every state. The React gallery shows the same cells in the same order, and here each
// is held against its drawing: the same elements, the same classes, the same words.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { componentGallery } from '../../../scripts/identity/page.mjs';
import { Button, Check, Choice, Gallery, Input, Link, Segments, Switch, Tabs, TrackHeader, gallery, styleOf } from '../src/index.ts';
import { added, lines } from './markup.ts';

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
    // A cell that is painted on a canvas has no markup to hold against the drawing's: its picture is held
    // against the drawing's picture, in gallery-page.test.ts
    const cells = group.cells.map((cell, j) => ({ cell, drawing: drawn[i]?.cells[j] })).filter(({ cell }) => !cell.canvas);
    if (cells.length === 0) continue;
    test.each(cells.map(({ cell, drawing }) => [cell.label, cell, drawing] as const))(`${group.name}: %s`, (_label, cell, drawing) => {
      expect(lines(renderToStaticMarkup(cell.body), added)).toEqual(lines(drawing!.html, added));
    });
  }

  test('every cell of the drawn gallery is a React component here', () => {
    const empty = gallery.flatMap((group) => group.cells.filter((cell) => cell.body === null || cell.body === undefined).map((cell) => `${group.name} / ${cell.label}`));
    expect(empty).toEqual([]);
  });

  test('the clips and the timeline are painted on a canvas, of the size their drawings have', () => {
    const canvases = gallery.flatMap((group, i) =>
      group.cells.flatMap((cell, j) => {
        if (!cell.canvas) return [];
        const size = /<svg class="[^"]*" width="(\d+)" height="(\d+)"/.exec(drawn[i]!.cells[j]!.html)!;
        const markup = renderToStaticMarkup(cell.body);
        expect(markup, cell.label).toContain(`style="width:${size[1]}px;height:${size[2]}px"`);
        expect(markup, cell.label).toMatch(/^<canvas class="c-timeline[^"]*" role="img" aria-label="[^"]+"/);
        return [`${group.name} / ${cell.label}`];
      }),
    );
    expect(canvases).toHaveLength(11);
  });

  test('the page of them all is laid out as the drawn one', () => {
    const page = renderToStaticMarkup(<Gallery />);
    expect(page.match(/class="doc-comp /g)).toHaveLength(drawn.length);
    expect(page.match(/class="doc-cell"/g)).toHaveLength(drawn.reduce((n, group) => n + group.cells.length, 0));
    expect(page).toContain('<div class="doc-comp is-top" id="c-activity-item">');
    expect(page).toContain('<div class="doc-cell" style="width:296px;--row:33px">');
  });

  test('a style is read as the drawings write it', () => {
    expect(styleOf('width:296px;--row:33px')).toEqual({ width: '296px', '--row': '33px' });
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

  test('in the app a track says more when pointed at: its whole name, whose solo and mute these are, what the switch is for', () => {
    const markup = renderToStaticMarkup(<TrackHeader hints name="Bass" kind="audio" colour="05" onSolo={() => undefined} onMute={() => undefined} onLock={() => undefined} />);
    expect(markup).toContain('<span class="c-tr-name" title="Bass">');
    expect(markup).toContain('aria-label="Solo Bass, for listening only"');
    expect(markup).toContain('aria-label="Mute Bass, for listening only"');
    expect(markup).toContain('aria-label="Leave Bass as is" title="Leave Bass as is: the AI does not change it"');
    // The master is everything, and has no solo: its S is "not now", and says why
    const master = renderToStaticMarkup(<TrackHeader hints name="Master" kind="master" colour="neutral" onSolo={() => undefined} onMute={() => undefined} />);
    expect(master).toContain('aria-disabled="true" aria-label="The master is everything: it has no solo"');
    expect(master.match(/tabindex="0"/g)).toHaveLength(1);
    // Without it, a switch has a name for a screen reader and nothing to show
    expect(renderToStaticMarkup(<Switch on title="Leave Bass as is" />)).not.toContain(' title=');
  });
});
