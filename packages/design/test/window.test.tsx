// The parts of the main window against their drawings: the scenes of docs/identity.html, each at both sizes.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { ReactNode } from 'react';
import { eqDemo, spectrumDemo } from '../../../scripts/identity/curves.mjs';
import { detail, scenes, topBar, trackArea, type Layout, type Scene } from '../../../scripts/identity/main.mjs';
import { SONG, levelAt, tracks } from '../../../scripts/identity/song.mjs';
import { layout } from '../../../scripts/identity/timeline.mjs';
import { Button, Card, Detail, DetailState, DetailTitle, EqGraph, KeyValue, Meter, Num, SpectrumGraph, StateBlock, TopBar, TrackArea, TrackHeader, Mark, type TopBarProps } from '../src/index.ts';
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

describe('the timeline\'s panel is its drawing: the track names and their switches, beside the lanes', () => {
  for (const size of ['compact', 'wide'] as const) {
    test.each(Object.keys(scenes) as Array<keyof typeof scenes>)(`${size}: %s`, (name) => {
      const L = layout(size);
      const scene = scenes[name](L);
      const headers = tracks.map((track) => (
        <TrackHeader
          key={track.id}
          name={track.name}
          kind={track.kind}
          colour={track.colour}
          state={scene.states?.[track.id]}
          locked={track.id === 'lead'}
          selected={track.id === scene.selected && scene.states?.[track.id] !== 'now'}
          solo={scene.solo === track.id}
          level={scene.transport === 'play' ? Math.min(0.8, levelAt(track, scene.timeline.playhead) * 0.72) : 0}
          withMeter={size === 'wide'}
        />
      ));
      // The lanes are a canvas in the app and SVG in the drawing: what is in them is held in gallery-page.test.ts
      const drawn = trackArea(L, scene)
        .replace(/<svg class="c-timeline"[\s\S]*?<\/svg>/, '')
        .replace(/<div class="w-toast">[\s\S]*<\/div>(?=<\/div>\s*<\/section>)/, '');
      expect(lines(renderToStaticMarkup(<TrackArea followAi headers={headers} />))).toEqual(lines(drawn));
    });
  }

  test('with no AI at work there is nothing to follow: the switch is "not now"', () => {
    const markup = renderToStaticMarkup(<TrackArea followAi={null} headers={null} />);
    expect(markup).toContain('class="c-sw is-disabled"');
    expect(markup).not.toContain('tabindex');
  });

  test('the track names go with their rows when those are scrolled', () => {
    expect(renderToStaticMarkup(<TrackArea followAi={null} headers={null} scrollY={66} />)).toContain('class="w-tl-rows" style="transform:translateY(-66px)"');
    expect(renderToStaticMarkup(<TrackArea followAi={null} headers={null} />)).toContain('class="w-tl-rows"></div>');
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

// The detail panel of each drawn scene with a track picked, put together from the components as the app does it.
// (The scene "ab" has the comparison there, which comes with the activity list.)
describe('the detail panel is its drawing', () => {
  const G = (L: Layout) => (L.size === 'wide' ? { eqW: 330, spW: 310, h: 150 } : { eqW: 266, spW: 234, h: 104 });
  const cut = { now: 'EQ curve: a 3 dB cut at 3.1 kHz is being made; the dashed line is the curve before.', done: 'EQ curve: a 3 dB cut at 3.1 kHz; the dashed line is the curve before.' };
  const vocalBand = { colour: '11', fromHz: 2000, toHz: 4000 };
  const banded = 'Spectrum before (dashed) and after, with the lead vocal\u2019s band from 2 to 4 kHz marked.';

  const levels = (L: Layout, level: number, peak = `${minus}11.8 dB`): ReactNode => (
    <Card title="Levels">
      <KeyValue name="Volume" value={`${minus}6.5 dB`} />
      <KeyValue name="Pan" value="centre" />
      <KeyValue name="To Reverb" value={`${minus}18.0 dB`} />
      <KeyValue name="Peak now" value={peak} />
      <Meter value={level} width={L.size === 'wide' ? 180 : 118} target={0.86} />
    </Card>
  );
  const busCompressor = (n: number): ReactNode => (
    <Card n={n} title="Bus compressor">
      <KeyValue name="Ratio" value="2 : 1" />
      <KeyValue name="Threshold" value={`${minus}16.0 dB`} />
      <KeyValue name="Attack" value="30 ms" />
      <KeyValue name="Release" value="120 ms" />
      <KeyValue name="Reducing" value="1.8 dB" />
    </Card>
  );
  const overlap = (value: string): ReactNode => (
    <div className="c-kv">
      <span className="lab">
        <i className="sw tk-11" />
        Overlap with Lead vocal
      </span>
      <Num>{value}</Num>
    </div>
  );
  const guitars = 'bus \u00b7 Guitar L, Guitar R';

  const made: Record<Exclude<keyof typeof scenes, 'ab'>, (L: Layout) => ReactNode> = {
    idle: (L) => (
      <Detail head={<DetailTitle name="Lead vocal" kind={'audio \u00b7 4 takes, take 2 chosen'} />}>
        <Card title="Clip gain" fixed>
          <KeyValue name="Gain" value={`${minus}3.2 dB`} was="0.0" />
          <KeyValue name="Highest peak" value={`${minus}11.6 dB`} />
          <KeyValue name="Fades" value="14 added" />
          <p>Set in Prepare.</p>
        </Card>
        <Card title="Devices">
          <StateBlock kind="empty" title="No devices yet">
            The mix stage adds EQ, compression and space where they are needed.
          </StateBlock>
        </Card>
        {levels(L, 0, 'no signal')}
        <Card title="Spectrum" note="whole song" wide>
          <SpectrumGraph width={G(L).spW} height={G(L).h} levels={spectrumDemo().before} label="Spectrum." />
        </Card>
      </Detail>
    ),
    working: (L) => (
      <Detail
        head={
          <>
            <DetailTitle name="Guitars" kind={guitars} />
            <DetailState state="now" />
          </>
        }
      >
        <Card n={1} title="EQ" note="band 4 of 8" state="now" fixed>
          <EqGraph width={G(L).eqW} height={G(L).h} curve={eqDemo().after} before={eqDemo().before} now tag={{ hz: 3100, db: -3, text: '3.1 kHz' }} label={cut.now} />
          <KeyValue name="Cut at 3.1 kHz" value={`${minus}3.0 dB`} was="0.0" />
        </Card>
        {busCompressor(2)}
        {levels(L, 0.55)}
        <Card title="Before and after" note="spectrum" wide>
          <SpectrumGraph width={G(L).spW} height={G(L).h} levels={spectrumDemo().after} before={spectrumDemo().before} now band={vocalBand} label={banded} />
          {overlap('0.62 before')}
        </Card>
      </Detail>
    ),
    waiting: (L) => (
      <Detail
        head={
          <>
            <DetailTitle name="Guitars" kind={guitars} />
            <DetailState state="changed">{'Changed in Mix \u00b7 2 edits'}</DetailState>
          </>
        }
      >
        <Card n={1} title="EQ" note="band 4 of 8" fixed>
          <EqGraph width={G(L).eqW} height={G(L).h} curve={eqDemo().after} before={eqDemo().before} label={cut.done} />
          <KeyValue name="Cut at 3.1 kHz" value={`${minus}3.0 dB`} was="0.0" />
        </Card>
        {busCompressor(2)}
        {levels(L, 0.52, `${minus}12.4 dB`)}
        <Card title="Before and after" note="spectrum" wide>
          <SpectrumGraph width={G(L).spW} height={G(L).h} levels={spectrumDemo().after} before={spectrumDemo().before} band={vocalBand} label={banded} />
          {overlap('0.41')}
        </Card>
      </Detail>
    ),
    crash: (L) => (
      <Detail
        head={
          <>
            <DetailTitle name="Guitars" kind={guitars} />
            <DetailState state="failed">A plugin stopped working</DetailState>
          </>
        }
      >
        <Card n={1} title="EQ" note="band 4 of 8" fixed>
          <EqGraph width={G(L).eqW} height={G(L).h} curve={eqDemo({ cut: false }).after} label="EQ curve: a high-pass at 80 Hz." />
          <KeyValue name="Cut at 3.1 kHz" value="not made" />
        </Card>
        <Card n={2} title="Tape Deck 2" maker={'VST3 \u00b7 Northfield Audio'} state="crashed">
          <p>Bypassed since 14:31. Its settings are kept.</p>
          <div className="c-card-btns">
            <Button small icon="refresh-cw">
              Try it again
            </Button>
            <Button small disabled>
              Open its window
            </Button>
          </div>
        </Card>
        {busCompressor(3)}
        {levels(L, 0, 'no signal')}
      </Detail>
    ),
    limit: (L) => (
      <Detail
        head={
          <>
            <DetailTitle name="Drums" kind={'bus \u00b7 Kick, Snare, Overheads'} />
            <DetailState state="changed">{'Changed in Mix \u00b7 1 edit'}</DetailState>
          </>
        }
      >
        <Card n={1} title="Bus compressor" fixed>
          <KeyValue name="Ratio" value="2 : 1" />
          <KeyValue name="Threshold" value={`${minus}14.0 dB`} />
          <KeyValue name="Attack" value="30 ms" />
          <KeyValue name="Release" value="auto" />
          <KeyValue name="Reducing" value="2.1 dB" />
        </Card>
        <Card n={2} title="EQ" state="bypassed">
          <p>Bypassed by you at 14:40. The AI leaves a bypassed device alone.</p>
        </Card>
        {levels(L, 0.64, `${minus}8.9 dB`)}
        <Card title="Before and after" note="spectrum" wide>
          <SpectrumGraph width={G(L).spW} height={G(L).h} levels={spectrumDemo(5).after} before={spectrumDemo(5).before} label="Spectrum before (dashed) and after." />
        </Card>
      </Detail>
    ),
  };

  for (const size of ['compact', 'wide'] as const) {
    test.each(Object.keys(made) as Array<keyof typeof made>)(`${size}: %s`, (name) => {
      const L = layout(size);
      expect(lines(renderToStaticMarkup(made[name](L)))).toEqual(lines(detail(L, scenes[name](L))));
    });
  }

  test('a curve that goes beyond 12 dB is drawn at the edge, not outside the graph', () => {
    const markup = renderToStaticMarkup(<EqGraph width={266} height={104} curve={eqDemo().after.map((_, i) => (i < 60 ? -40 : 30))} label="EQ curve." />);
    const curve = /class="g-after" d="([^"]+)"/.exec(markup)![1]!;
    const ys = [...curve.matchAll(/[ML][\d.]+ ([\d.-]+)/g)].map((found) => Number(found[1]));
    expect(ys).toHaveLength(121);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...ys)).toBeLessThanOrEqual(104);
  });
});
