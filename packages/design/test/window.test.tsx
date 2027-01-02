// The parts of the main window against their drawings: the scenes of docs/identity.html, each at both sizes.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { Fragment, type ReactNode } from 'react';
import { eqDemo, spectrumDemo } from '../../../scripts/identity/curves.mjs';
import { agent, detail, scenes, topBar, trackArea, type Layout, type Scene } from '../../../scripts/identity/main.mjs';
import { SONG, levelAt, tracks } from '../../../scripts/identity/song.mjs';
import { layout } from '../../../scripts/identity/timeline.mjs';
import {
  Activity,
  Fold,
  Agent,
  Banner,
  Button,
  Card,
  Detail,
  DetailSpace,
  DetailState,
  DetailTitle,
  EqGraph,
  Input,
  KeyValue,
  Link,
  Mark,
  Message,
  Meter,
  Num,
  Say,
  Segments,
  SpectrumGraph,
  StateBlock,
  Tag,
  TopBar,
  TrackArea,
  TrackHeader,
  type TopBarProps,
} from '../src/index.ts';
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

  test('the mark has its late square in the signal colour, as the logo has it, and that square pulses only while the AI works', () => {
    const lit = (markup: string): number => (markup.match(/signal-default/g) ?? []).length;
    const pulses = (markup: string): number => (markup.match(/gk-pulse/g) ?? []).length;
    expect(lit(renderToStaticMarkup(<Mark />))).toBe(1);
    expect(pulses(renderToStaticMarkup(<Mark />))).toBe(0);
    expect(lit(renderToStaticMarkup(<Mark working />))).toBe(1);
    expect(pulses(renderToStaticMarkup(<Mark working />))).toBe(1);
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
          depth={track.depth}
          locked={track.id === 'lead'}
          selected={track.id === scene.selected && scene.states?.[track.id] !== 'now'}
          solo={scene.solo === track.id}
          volumeDb={track.db}
          pan={size === 'wide' ? track.pan : undefined}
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
    expect(renderToStaticMarkup(<TrackArea followAi={null} headers={null} scrollY={66} />)).toContain('class="w-tl-rows" role="group" aria-label="Tracks" style="transform:translateY(-66px)"');
    expect(renderToStaticMarkup(<TrackArea followAi={null} headers={null} />)).toContain('class="w-tl-rows" role="group" aria-label="Tracks"></div>');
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

  test('in the app: the name says itself in full, the meter is named for what moves it, and the bar ends in the way to the settings', () => {
    const plain = renderToStaticMarkup(<TopBar {...idle} />);
    expect(plain).not.toContain('aria-label="Settings"');
    expect(plain).toContain('>Loudness<');
    let opened = 0;
    const markup = renderToStaticMarkup(<TopBar {...idle} name="Song idea 2026-11-03 v4" hints meterLabel="Level" onSettings={() => void opened++} />);
    expect(markup).toContain('title="Song idea 2026-11-03 v4">Song idea 2026-11-03 v4<');
    expect(markup).toContain('>Level<');
    expect(markup).toContain('aria-label="Settings"');
  });

  test('the timeline\'s corner has two buttons for more and less of the song, when there is something for them to do', () => {
    expect(renderToStaticMarkup(<TrackArea followAi headers={null} />)).not.toContain('Zoom');
    const withZoom = renderToStaticMarkup(<TrackArea followAi headers={null} onZoom={nothing} zoomEnds={{ in: false, out: true }} />);
    expect(withZoom).toContain('aria-label="Zoom in +"');
    expect(withZoom).toContain(`aria-disabled="true" aria-label="Zoom out ${minus}"`);
    // "Follow AI" is still there, beside them
    expect(withZoom).toContain('Follow AI');
  });
});

// The detail panel of each drawn scene, put together from the components as the app does it: a track that is
// picked, and in the scene "ab" the comparison of two versions.
describe('a spectrum that was measured', () => {
  test('the line goes through each band where its frequency stands, and a band with nothing in it ends at the foot of the scale', () => {
    const levels = spectrumDemo().before.map((db: number, i: number) => (i === 10 ? -120 : db));
    const d = (markup: string, of = 'g-after'): string => new RegExp(`class="${of}" d="([^"]*)"`).exec(markup)![1]!;
    const drawnMarkup = renderToStaticMarkup(<SpectrumGraph width={234} height={104} levels={levels} label="Spectrum." />);
    const drawn = d(drawnMarkup);
    const measured = d(renderToStaticMarkup(<SpectrumGraph width={234} height={104} levels={levels} label="Spectrum." measured />));
    // Where the line is at each band: its start, and the end of each bend after it
    const points = (path: string): Array<[number, number]> => [...path.matchAll(/(?:M|C[\d.]+ [\d.]+ [\d.]+ [\d.]+ )([\d.]+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(points(drawn)).toHaveLength(31);
    expect(points(drawn)[0]![0]).toBe(0); // 20 Hz at the left edge
    expect(points(drawn)[10]![0]).toBeCloseTo(234 / 3, 0); // ten bands on: ten times the frequency, a third of the width
    // The empty band: at the foot of the picture as drawn, above the words of the axis when measured (12 px of
    // axis, and 4 above it)
    expect(points(drawn)[10]![1]).toBe(104);
    expect(points(measured)[10]![1]).toBe(104 - 16);
    // What is under the line is filled faintly: the same line, closed along the foot
    expect(d(drawnMarkup, 'g-fill')).toBe(`${drawn}V104H0Z`);
    // While the song plays, what sounds this moment is filled in, in place of that
    const playing = renderToStaticMarkup(<SpectrumGraph width={234} height={104} levels={levels} live={levels.map((db: number) => db - 6)} label="Spectrum." />);
    expect(playing).toContain('class="g-live"');
    expect(playing).not.toContain('class="g-fill"');
    expect(d(playing)).toBe(drawn);
  });
});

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

  const made: Record<keyof typeof scenes, (L: Layout) => ReactNode> = {
    idle: (L) => (
      <Detail label="The whole song" head={<DetailTitle name="Harbour Lights" kind="the whole song" />}>
        <Card title="Loudness" note={`for streaming: ${minus}14.0 LUFS`}>
          <KeyValue name="Loudness" value={`${minus}19.8 LUFS`} />
          <KeyValue name="To the target" value="5.8 LU under" />
          <KeyValue name="True peak" value={`${minus}7.1 dBTP`} />
          <KeyValue name="Peak now" value="no signal" />
          <Meter value={0} width={L.size === 'wide' ? 180 : 118} />
        </Card>
        <Card title="Spectrum" note="the whole mix" wide>
          <SpectrumGraph width={G(L).spW} height={G(L).h} levels={spectrumDemo().before} label="Spectrum." />
        </Card>
        <Card title="Stereo">
          <KeyValue name="Width now" value="no signal" />
          <Meter value={0} width={L.size === 'wide' ? 180 : 118} />
          <KeyValue name="Over the song" value="wide" />
          <KeyValue name="Lost in mono" value={`${minus}0.8 dB`} />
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
    ab: (L) => (
      <Detail
        label="Compare"
        head={
          <>
            <span className="dt-title">Compare</span>
            <Segments items={['A', 'B']} on="B" />
            <Tag icon="gauge">{'Matched loudness \u00b7 B played 3.7 dB quieter'}</Tag>
            <DetailSpace />
            <Button small icon="x">
              Close
            </Button>
          </>
        }
      >
        <Card title="A" note="checkpoint" fixed>
          <Input kind="select" value={'Before mix \u00b7 14:02'} />
          <KeyValue name="Loudness" value={`${minus}19.8 LUFS`} />
          <KeyValue name="Range" value="9.1 LU" />
          <KeyValue name="True peak" value={`${minus}7.1 dBTP`} />
        </Card>
        <Card title="B" note={'checkpoint \u00b7 playing'} fixed>
          <Input kind="select" value={'Mix \u00b7 now'} />
          <KeyValue name="Loudness" value={`${minus}16.1 LUFS`} />
          <KeyValue name="Range" value="6.4 LU" />
          <KeyValue name="True peak" value={`${minus}3.2 dBTP`} />
        </Card>
        <Card title="What changed">
          <KeyValue name="Tracks changed" value="6 of 14" />
          <KeyValue name="Edits kept" value="19" />
          <KeyValue name="Vocal overlap" value="0.41" was="0.62" />
          <KeyValue name="Low end range" value="4.1 LU" was="7.2" />
          <p>Switch with the A and B buttons or keys while it plays. There is no gap.</p>
        </Card>
        <Card title="Spectrum" note={'A dashed \u00b7 B solid \u00b7 master'} wide>
          <SpectrumGraph width={G(L).spW} height={G(L).h} levels={spectrumDemo(12).after} before={spectrumDemo(12).before} label="Spectrum before (dashed) and after." />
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
              Try again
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

// The agent panel of each drawn scene: the brief, a banner when the work stopped, the stream, and the foot.
describe('the agent panel is its drawing', () => {
  const links = [{ label: 'Show' }, { label: 'Undo' }];
  const acts = {
    prep: <Fold name="Prepare" words="3 edits kept" />,
    gain: <Activity state="kept" what={'All tracks \u00b7 gain'} reason={`Clip gain set so peaks sit near ${minus}12 dB, leaving room for the mix.`} measured={`Highest peak ${minus}2.1 to ${minus}11.6 dB`} time="13:41" links={links} />,
    align: <Activity state="kept" what={'Bass \u00b7 timing'} reason="Moved 4 ms earlier, so it lines up with the kick." measured="Correlation with kick 0.71 to 0.88" time="13:43" links={links} />,
    fades: <Activity state="kept" what={'Lead vocal \u00b7 fades'} reason="14 short fades at clip edges, so the cuts do not click." measured="Clicks found 6 to 0" time="13:44" links={links} />,
    bass: <Activity state="kept" what={'Bass \u00b7 compressor'} reason="Ratio 3 : 1 with a slow attack, so the low end is even between verse and chorus." measured="Loudness range 7.2 to 4.1 LU" time="14:18" links={links} />,
    vox: <Activity state="kept" what={'Lead vocal \u00b7 level'} reason="Rides of up to 1.5 dB, so quiet words in the verses stay in front." measured="Loudness range 9.1 to 6.4 LU" time="14:21" links={links} />,
    oh: <Activity state="reverted" what={'Overheads \u00b7 EQ'} reason="A 2 dB shelf above 10 kHz for air. It covered more of the vocal, so it was put back." measured="Overlap 0.48 to 0.55" time="14:24" />,
    gtrsDone: <Activity state="kept" what={'Guitars \u00b7 EQ'} reason="Cut 3 dB at 3.1 kHz, so the vocal is clear in the chorus." measured={'Overlap 2\u20134 kHz 0.62 to 0.41'} time="14:31" links={links} />,
    drums: <Activity state="kept" what={'Drums \u00b7 bus compressor'} reason="Ratio 2 : 1, about 2 dB of reduction, so kick and snare sit together." measured="Crest factor 14.2 to 11.9 dB" time="14:36" links={links} />,
    verb: <Activity state="kept" what={'Lead vocal \u00b7 reverb send'} reason={`Send raised to ${minus}14 dB in the choruses only, for lift without washing out the verses.`} measured="Vocal level against the band unchanged" time="14:44" links={links} />,
  };
  type Act = keyof typeof acts;
  const brief = (
    <>
      <p>Warm indie rock, about 3:30, vocals up front.</p>
      <p className="mut small">{`Staged \u00b7 arrangement kept \u00b7 master at ${minus}14 LUFS`}</p>
    </>
  );
  const write = (placeholder = 'Say what to change, or click something in the timeline'): ReactNode => <Input kind="area" placeholder={placeholder} />;
  // The wide window has room for older actions above the ones the compact one shows
  const stream = (L: Layout, older: Act[], newer: Act[], rest?: ReactNode): ReactNode => (
    <>
      {(L.size === 'wide' ? [...older, ...newer] : newer).map((name) => (
        <Fragment key={name}>{acts[name]}</Fragment>
      ))}
      {rest}
    </>
  );
  const waitingStream = (L: Layout): ReactNode =>
    stream(
      L,
      ['prep', 'bass', 'vox', 'oh'],
      ['gtrsDone', 'verb'],
      <>
        <Activity state="waiting" what={'Mix \u00b7 23 edits'} reason="19 kept, 4 reverted. Measured against the start of the stage, at matched loudness:" measured={`Loudness ${minus}19.8 to ${minus}16.1 LUFS \u00b7 vocal overlap in choruses 0.62 to 0.41`} time="14:52" />
        <Say label="Needs your ear">
          <p>Two things a measurement cannot settle:</p>
          <ul>
            <li>
              <span>The snare reverb in the bridge</span>
              <Link>Play</Link>
            </li>
            <li>
              <span>Whether the vocal is far enough forward in verse 2</span>
              <Link>Play</Link>
            </li>
          </ul>
        </Say>
      </>,
    );
  const approve = (
    <Button kind="primary" icon="check">
      Approve mix
    </Button>
  );

  const made: Record<keyof typeof scenes, (L: Layout) => ReactNode> = {
    idle: (L) => (
      <Agent
        brief={brief}
        status={'Ready \u00b7 Prepare took 9 turns \u00b7 14,300 tokens'}
        input={write()}
        now="Prepare is approved. Mix is next."
        main={
          <Button kind="primary" icon="play">
            Start mix
          </Button>
        }
        buttons={<Button icon="headphones">Compare A/B</Button>}
      >
        {stream(
          L,
          [],
          ['prep'],
          <Say>
            <p>Arrange was skipped, because you chose to keep the arrangement.</p>
          </Say>,
        )}
      </Agent>
    ),
    working: (L) => (
      <Agent
        brief={brief}
        status={'Mix \u00b7 turn 23 of 80 \u00b7 41,200 tokens'}
        input={write()}
        now="Mix is under way. Its edits are listed as they are made."
        main={
          <Button kind="primary" icon="square">
            Stop
          </Button>
        }
      >
        {stream(
          L,
          ['prep', 'bass'],
          ['vox', 'oh'],
          <>
            <Message context={['Chorus 1 \u00b7 bars 25\u201332']}>The guitars bury the vocal here.</Message>
            <Activity state="now" what={'Guitars \u00b7 EQ'} reason="Cutting 3 dB at 3.1 kHz, so the vocal is clear in the chorus." measured={'Overlap 2\u20134 kHz: 0.62 before \u00b7 measuring bars 25\u201332\u2026'} time="0:08" />
          </>,
        )}
      </Agent>
    ),
    waiting: (L) => (
      <Agent
        brief={brief}
        status={'Mix \u00b7 finished in 61 turns \u00b7 118,900 tokens'}
        input={write('Say what to change')}
        now="Mix is done. Listen, then approve."
        main={approve}
        buttons={<Button icon="headphones">Compare A/B</Button>}
      >
        {waitingStream(L)}
      </Agent>
    ),
    ab: (L) => (
      <Agent
        brief={brief}
        status={'Mix \u00b7 finished in 61 turns \u00b7 118,900 tokens'}
        input={write('Say what to change')}
        now="Mix is done. Listen, then approve."
        main={approve}
        buttons={
          <Button icon="headphones" on>
            Compare A/B
          </Button>
        }
      >
        {waitingStream(L)}
      </Agent>
    ),
    crash: (L) => (
      <Agent
        brief={brief}
        banner={
          <Banner
            kind="danger"
            title="A plugin stopped working"
            buttons={
              <>
                <Button icon="refresh-cw">Try again</Button>
                <Button>Keep it bypassed</Button>
              </>
            }
          >
            Tape Deck 2 on Guitars. The engine restarted and your project is as it was. The plugin is bypassed, so the guitars sound different until it is back.
          </Banner>
        }
        status={'Mix \u00b7 paused at edit 6 of 40 \u00b7 41,200 tokens'}
        input={write()}
        now="Mix is paused at edit 6 of 40."
        main={
          <Button kind="primary" icon="play">
            Resume mix
          </Button>
        }
        buttons={<Button icon="headphones">Compare A/B</Button>}
      >
        {stream(
          L,
          ['prep'],
          ['bass', 'vox'],
          <Activity state="failed" what={'Guitars \u00b7 EQ'} reason="The cut at 3.1 kHz was not finished when the plugin stopped. It has been put back, so nothing is half done." measured={'Edit 6 of 40 \u00b7 not counted'} time="14:31" />,
        )}
      </Agent>
    ),
    limit: (L) => (
      <Agent
        brief={brief}
        banner={
          <Banner
            title="Your Claude plan has reached its limit"
            buttons={<Button icon="refresh-cw">Resume now</Button>}
          >
            The mix is paused after edit 17 of 40. Everything up to the last finished edit is kept. The plan says the limit resets at 16:00.
          </Banner>
        }
        status={'Mix \u00b7 paused \u00b7 turn 52 of 80 \u00b7 96,400 tokens'}
        input={write()}
        now="Mix is paused: your plan reached its limit."
        main={
          <Button kind="primary" icon="play">
            Resume mix
          </Button>
        }
        buttons={<Button icon="headphones">Compare A/B</Button>}
      >
        {stream(L, ['prep', 'bass', 'vox'], ['gtrsDone', 'drums'], <Activity state="paused" what={'Mix \u00b7 edit 18'} reason="Not started. When you resume, the AI gets the project as it is now and the list of what was done." time="14:58" />)}
      </Agent>
    ),
  };

  for (const size of ['compact', 'wide'] as const) {
    test.each(Object.keys(made) as Array<keyof typeof made>)(`${size}: %s`, (name) => {
      const L = layout(size);
      expect(lines(renderToStaticMarkup(made[name](L)))).toEqual(lines(agent(L, scenes[name](L))));
    });
  }
});
