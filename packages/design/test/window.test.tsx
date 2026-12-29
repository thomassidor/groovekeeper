// The parts of the main window against their drawings: the scenes of docs/identity.html, each at both sizes.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { scenes, topBar, type Scene } from '../../../scripts/identity/main.mjs';
import { SONG } from '../../../scripts/identity/song.mjs';
import { layout } from '../../../scripts/identity/timeline.mjs';
import { Button, Mark, TopBar, type TopBarProps } from '../src/index.ts';
import { lines } from './markup.ts';

const minus = '\u2212';
const nothing = (): void => undefined;

// What the app would hand the top bar to show a drawn scene
const shown = (scene: Scene): TopBarProps => ({
  name: SONG.name,
  working: scene.stages.some(([, state]) => state === 'now'),
  playing: scene.transport === 'play',
  looping: !!scene.loop,
  bar: scene.bar,
  time: scene.time,
  length: SONG.length,
  tempo: `${SONG.bpm} bpm`,
  musicalKey: SONG.key,
  level: scene.level,
  target: 0.86,
  loudness: `${minus}${scene.lufs} LUFS`,
  peak: `${minus}${scene.peak} dBTP`,
  stages: scene.stages.map(([name, state, note]) => ({ name, state, note })),
  onPlay: nothing,
  onStop: nothing,
  onLoop: nothing,
});

describe('the top bar is its drawing', () => {
  for (const size of ['compact', 'wide'] as const) {
    test.each(Object.keys(scenes) as Array<keyof typeof scenes>)(`${size}: %s`, (name) => {
      const L = layout(size);
      const scene = scenes[name](L);
      expect(lines(renderToStaticMarkup(<TopBar {...shown(scene)} />))).toEqual(lines(topBar(L, scene)));
    });
  }

  test('the mark lights its late square only while the AI works', () => {
    const lit = (markup: string): number => (markup.match(/signal-default/g) ?? []).length;
    expect(lit(renderToStaticMarkup(<Mark />))).toBe(0);
    expect(lit(renderToStaticMarkup(<Mark working />))).toBe(1);
    expect(renderToStaticMarkup(<Mark />).match(/<rect /g)).toHaveLength(9);
  });
});

describe('what the top bar adds to its drawing', () => {
  const idle = shown(scenes.idle(layout('compact')));

  test('each transport button says what was pressed', () => {
    const pressed: string[] = [];
    const bar = TopBar({ ...idle, onPlay: () => void pressed.push('play'), onStop: () => void pressed.push('stop'), onLoop: () => void pressed.push('loop') });
    // The buttons are the children of the transport group, the second part of the bar
    const group = (bar.props as { children: Array<{ props: { children: Array<{ type: unknown; props: { onPress?: () => void; title: string } }> } }> }).children[1]!;
    const buttons = group.props.children.filter((child) => child.type === Button);
    expect(buttons.map((button) => button.props.title)).toEqual(['Play', 'Stop', 'Loop']);
    for (const button of buttons) button.props.onPress?.();
    expect(pressed).toEqual(['play', 'stop', 'loop']);
  });

  test('without something to do, a transport button is "not now"', () => {
    const markup = renderToStaticMarkup(<TopBar {...idle} onPlay={undefined} onStop={undefined} onLoop={undefined} />);
    expect(markup.match(/is-disabled/g)).toHaveLength(3);
    expect(markup).not.toContain('tabindex');
  });

  test('what is not measured says so, and shows a dash, not a number', () => {
    const markup = renderToStaticMarkup(<TopBar {...idle} loudness={null} peak={null} />);
    expect(markup).toContain('title="Not measured yet">\u2013 LUFS<');
    expect(markup).toContain('title="Not measured yet">\u2013 dBTP<');
    const measured = renderToStaticMarkup(<TopBar {...idle} peak={`${minus}6.5 dB`} peakMeans="Highest level since playback started" />);
    expect(measured).toContain(`title="Highest level since playback started">${minus}6.5 dB<`);
  });

  test('the level that clipped stays lit', () => {
    expect(renderToStaticMarkup(<TopBar {...idle} level={1} clipped />)).toContain('m-clip');
    expect(renderToStaticMarkup(<TopBar {...idle} level={1} />)).not.toContain('m-clip');
  });
});
