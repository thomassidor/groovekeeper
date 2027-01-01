// The detail panel with what the engine has: the picked track's effects as cards, with their values as text and
// the EQ's curve, and the track's levels. With no track picked it shows the whole song: how loud it is against
// what it is mastered for, what is in its sound, and how wide it is, each of them live while the song plays.
// Nothing in it sets a value: the AI does that, and the user reads it.
// What can be pressed is what belongs to the user: a third-party plugin's own window, and switching a plugin on
// again that stopped the engine.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, Card, Detail, DetailTitle, EqGraph, KeyValue, Meter, SpectrumGraph, StateBlock } from '../../../../../packages/design/src/index.ts';
import type { Analysis, Project, Track } from '../../../../../packages/protocol/src/generated.ts';
import { graphLevels } from '../measured.ts';
import { meterValue } from '../transport.ts';
import { theStore, useStore } from '../use-store.ts';
import { trackColours } from '../colours.ts';
import { againstTarget, level, loudness, truePeak, widthValue, widthWords } from '../words.ts';
import { deviceCards, kindOf, levelRows, outsideRows, type DeviceCard, type Row } from './cards.ts';

// The graphs have the two sizes of their drawings, with the window's
const large = '(min-width: 1920px) and (min-height: 1080px)';
function useLarge(): boolean {
  const [is, setIs] = useState(() => window.matchMedia(large).matches);
  useEffect(() => {
    const query = window.matchMedia(large);
    const changed = (): void => setIs(query.matches);
    query.addEventListener('change', changed);
    return () => query.removeEventListener('change', changed);
  }, []);
  return is;
}

// More rows than a card is high stand in columns beside each other
const rowsHigh = 6;
function Rows({ rows }: { rows: Row[] }) {
  // (By their place: two bands of an EQ at one frequency, or two settings of a plugin, can have one name)
  const all = rows.map((row, index) => <KeyValue key={index} name={row.name} value={row.value} />);
  return rows.length > rowsHigh ? <div className="dv-rows">{all}</div> : <>{all}</>;
}

// The third-party plugins found on this computer, by their ids: asked once of each engine, and only when a track
// with such a plugin is looked at. null until it is known.
function useInstalled(needed: boolean, enginePid: number | null): ReadonlySet<string> | null {
  const [found, setFound] = useState<{ of: number | null; ids: ReadonlySet<string> } | null>(null);
  useEffect(() => {
    if (!needed || enginePid === null || found?.of === enginePid) return;
    let wanted = true;
    void theStore()
      .ask('plugin.list')
      .then((answer) => {
        if (wanted && answer.ok) setFound({ of: enginePid, ids: new Set(answer.value.plugins.map((plugin) => plugin.id)) });
      });
    return () => {
      wanted = false;
    };
  }, [needed, enginePid, found]);
  return found?.of === enginePid ? found.ids : null;
}

// What a third-party plugin shows for its parameters: asked of the engine, and again after every change to the
// project (a change in the plugin's own window is one)
function useOutsideRows(card: DeviceCard, revision: number): Row[] | null {
  const [rows, setRows] = useState<{ of: string; rows: Row[] } | null>(null);
  const wanted = card.thirdParty && card.state === null;
  useEffect(() => {
    if (!wanted) return;
    let on = true;
    void theStore()
      .ask('plugin.getParameters', { pluginId: card.pluginId })
      .then((answer) => {
        if (on && answer.ok) setRows({ of: card.pluginId, rows: outsideRows(answer.value) });
      });
    return () => {
      on = false;
    };
  }, [wanted, card.pluginId, revision]);
  return wanted && rows?.of === card.pluginId ? rows.rows : null;
}

function Device({ card, track, revision, wide }: { card: DeviceCard; track: Track; revision: number; wide: boolean }) {
  const store = theStore();
  const outside = useOutsideRows(card, revision);
  // The device the AI is changing this moment has the brackets round it, as its track has in the timeline
  const atWork = useStore((view) => !!view.agent?.working?.pluginIds.includes(card.pluginId));
  const about = { n: card.n, title: card.title, maker: card.maker ?? undefined, state: card.state ?? (atWork ? ('now' as const) : undefined) };

  if (card.state === 'crashed') {
    return (
      <Card {...about}>
        <p>It stopped the engine and is bypassed. Its settings are kept.</p>
        <div className="c-card-btns">
          <Button small icon="refresh-cw" onPress={() => void store.command('plugin.bypass', { pluginId: card.pluginId, bypass: false })}>
            Try again
          </Button>
          <Button small disabled>
            Open its window
          </Button>
        </div>
      </Card>
    );
  }
  if (card.state === 'missing') {
    return (
      <Card {...about}>
        <p>Its settings are kept until it is installed.</p>
      </Card>
    );
  }
  if (card.state === 'bypassed') {
    return (
      <Card {...about}>
        <p>Bypassed. Its settings are kept.</p>
      </Card>
    );
  }
  if (card.eq) {
    const graph = <LiveEq track={track} eq={card.eq} wide={wide} />;
    return (
      <Card {...about} fixed>
        {card.rows.length > 1 ? (
          <div className="dv-beside">
            {graph}
            <div className="dv-rows">
              <Rows rows={card.rows} />
            </div>
          </div>
        ) : (
          <>
            {graph}
            {card.rows.length === 1 ? <Rows rows={card.rows} /> : <p>Flat: nothing is switched on.</p>}
          </>
        )}
      </Card>
    );
  }
  if (card.thirdParty) {
    return (
      <Card {...about}>
        {outside && <Rows rows={outside} />}
        <div className="c-card-btns">
          <Button small onPress={() => void store.command('plugin.openWindow', { pluginId: card.pluginId })}>
            Open its window
          </Button>
        </div>
      </Card>
    );
  }
  return (
    <Card {...about} fixed={card.rows.length > rowsHigh}>
      <Rows rows={card.rows} />
    </Card>
  );
}

// The track's levels: what is set, and under it what the engine measured of the track alone, after its devices and
// fader (of the mix, for the master). While it plays the engine tells the level of the whole mix and of nothing
// else, so "Peak now" and the meter are the master's.
function Levels({ track, project, wide }: { track: Track; project: Project; wide: boolean }) {
  const { after } = useMeasured(track);
  const playing = useStore((view) => !!view.transport?.playing);
  const meter = useStore((view) => view.meter);
  // The master's is the level of what goes out, left and right; any other track's is its own, after its fader
  const own = useStore((view) => view.levels?.peakDb[view.project?.tracks.findIndex((one) => one.id === track.id) ?? -1] ?? -100);
  const heard = !playing ? -100 : track.kind === 'master' ? (meter ? Math.max(meter.peakDb[0], meter.peakDb[1]) : -100) : own;
  const ofMix: ReactNode = (
    <>
      <KeyValue name="Peak now" value={heard <= -100 ? 'no signal' : level(heard)} />
      <Meter value={meterValue(heard)} width={wide ? 180 : 118} clipped={heard >= 0} />
    </>
  );
  return (
    <Card title="Levels">
      <Rows rows={levelRows(track, project)} />
      {after && (
        <div className="dv-rows" data-gk="measured-rows">
          <KeyValue name="Loudness" value={after.loudness.integratedLufs === null ? 'too quiet to measure' : loudness(after.loudness.integratedLufs)} />
          <KeyValue name="True peak" value={after.peaks.trueDb === null ? 'no signal' : truePeak(after.peaks.trueDb)} />
        </div>
      )}
      {ofMix}
    </Card>
  );
}

// What the track sounds like this moment, on the scale of its graphs: undefined while the song stands. With what
// was measured of it, it is on the same scale as those lines; without, as it comes.
function useLive(track: Track): number[] | undefined {
  const { after, before } = useMeasured(track);
  const bands = useStore((view) => view.levels?.bandsDb[view.project?.tracks.findIndex((one) => one.id === track.id) ?? -1]);
  if (!bands || bands.length === 0) return undefined;
  const top = !after ? [-17] : before ? after.spectrum.map((db, band) => Math.max(db, before.spectrum[band] ?? db)) : after.spectrum;
  return graphLevels(bands, top);
}

// An EQ's curve, and behind it what the track sounds like while the song plays
function LiveEq({ track, eq, wide }: { track: Track; eq: NonNullable<DeviceCard['eq']>; wide: boolean }) {
  return <EqGraph width={wide ? 330 : 266} height={wide ? 150 : 104} curve={eq.curve} label={eq.label} live={useLive(track)} />;
}

// What the engine measured: of the mix for the master, of the track alone for any other
function useMeasured(track: Track): { after: Analysis | null; before: Analysis | null } {
  const mix = useStore((view) => view.measured.mix);
  const alone = useStore((view) => (view.measured.track?.trackId === track.id ? view.measured.track : null));
  return track.kind === 'master' ? { after: mix?.analysis ?? null, before: null } : { after: alone?.after ?? null, before: alone?.before ?? null };
}

// The spectrum. A track is drawn twice: before its devices and fader (dashed) and after them.
function Measured({ track, wide }: { track: Track; wide: boolean }) {
  const { after, before } = useMeasured(track);
  const measuring = useStore((view) => view.measuring);
  const live = useLive(track);
  const master = track.kind === 'master';
  // Which line is which stands beside the title, where there are two
  const note = master ? 'the whole mix' : before && after ? 'dashed before \u00b7 solid after' : 'this track alone';
  const title = 'Spectrum';

  if (!after) {
    return (
      <Card title={title} note={note} wide>
        <p data-gk="measured">{measuring ? 'Measuring.' : master ? 'Nothing to measure yet: the project has no clips.' : 'Nothing to measure: nothing plays on this track or into it.'}</p>
      </Card>
    );
  }

  // Both lines on one scale: the fullest band of either stands just under the top
  const top = before ? after.spectrum.map((db, band) => Math.max(db, before.spectrum[band] ?? db)) : after.spectrum;
  const label = master
    ? 'The spectrum of the whole mix, in bands of a third of an octave.'
    : `The spectrum of ${track.name} alone${before ? ', before its devices and fader (dashed) and after them' : ', after its devices and fader'}, in bands of a third of an octave.`;
  return (
    <Card title={title} note={note} wide>
      <div data-gk="measured">
        <SpectrumGraph width={wide ? 330 : 234} height={wide ? 150 : 104} levels={graphLevels(after.spectrum, top)} before={before ? graphLevels(before.spectrum, top) : undefined} label={label} live={live} measured />
      </div>
    </Card>
  );
}

// The whole song's loudness: what was measured of the mix against what it is mastered for, and its level now
function SongLoudness({ wide }: { wide: boolean }) {
  const mix = useStore((view) => view.measured.mix?.analysis ?? null);
  const measuring = useStore((view) => view.measuring);
  const target = useStore((view) => view.agent?.target ?? null);
  const playing = useStore((view) => !!view.transport?.playing);
  const meter = useStore((view) => view.meter);
  const heard = playing && meter ? Math.max(meter.peakDb[0], meter.peakDb[1]) : -100;
  const lufs = mix?.loudness.integratedLufs ?? null;
  return (
    <Card title="Loudness" note={target ? `for ${target.name.toLowerCase()}: ${loudness(target.lufs)}` : undefined}>
      {mix ? (
        <div className="dv-rows" data-gk="song-loudness">
          <KeyValue name="Loudness" value={lufs === null ? 'too quiet to measure' : loudness(lufs)} />
          {target && lufs !== null && <KeyValue name="To the target" value={againstTarget(lufs, target.lufs)} />}
          <KeyValue name="True peak" value={mix.peaks.trueDb === null ? 'no signal' : truePeak(mix.peaks.trueDb)} />
        </div>
      ) : (
        <p data-gk="song-loudness">{measuring ? 'Measuring.' : 'Nothing to measure yet: the project has no clips.'}</p>
      )}
      <KeyValue name="Peak now" value={heard <= -100 ? 'no signal' : level(heard)} />
      <Meter value={meterValue(heard)} width={wide ? 180 : 118} clipped={heard >= 0} />
    </Card>
  );
}

// How wide the whole song is: this moment while it plays, and over all of it as it was measured
function SongStereo({ wide }: { wide: boolean }) {
  const stereo = useStore((view) => view.measured.mix?.analysis.stereo ?? null);
  const playing = useStore((view) => !!view.transport?.playing);
  const sounding = useStore((view) => !!view.meter && Math.max(view.meter.peakDb[0], view.meter.peakDb[1]) > -100);
  const alike = useStore((view) => view.levels?.correlation ?? null);
  const now = playing && sounding;
  return (
    <Card title="Stereo">
      <KeyValue name="Width now" value={now ? widthWords(alike) : 'no signal'} />
      <Meter value={now ? widthValue(alike) : 0} width={wide ? 180 : 118} clipped={now && alike !== null && alike < 0} />
      {stereo && (
        <div className="dv-rows" data-gk="song-stereo">
          <KeyValue name="Over the song" value={widthWords(stereo.correlation)} />
          <KeyValue name="Lost in mono" value={stereo.monoLossDb === null ? 'nothing to add' : level(Math.min(0, stereo.monoLossDb))} />
        </div>
      )}
    </Card>
  );
}

// No track is picked: the whole song
function SongDetail({ project, wide }: { project: Project; wide: boolean }) {
  const master = project.tracks.find((one) => one.kind === 'master');
  return (
    <Detail label="The whole song" head={<DetailTitle name={project.name} kind="the whole song" />}>
      <SongLoudness wide={wide} />
      {master && <Measured track={master} wide={wide} />}
      <SongStereo wide={wide} />
    </Detail>
  );
}

export function TrackDetail() {
  const project = useStore((view) => view.project);
  const selected = useStore((view) => view.selected);
  const mixed = useStore((view) => view.agent?.stages.find((one) => one.stage === 'mix')?.status === 'done');
  const fell = useStore((view) => view.engine?.fell);
  const enginePid = useStore((view) => view.engine?.pid ?? null);
  const wide = useLarge();

  const track = project?.tracks.find((one) => one.id === selected) ?? null;
  const installed = useInstalled(!!track?.plugins.some((plugin) => plugin.type === 'vst3'), enginePid);
  const fellIds = useMemo(() => (fell ?? []).map((plugin) => plugin.pluginId), [fell]);
  const cards = useMemo(() => (track && project ? deviceCards(track, project, { fell: fellIds, installed }) : []), [track, project, fellIds, installed]);

  // More cards than the panel is wide: the wheel moves along them, as it moves down a list
  const body = useRef<HTMLDivElement>(null);
  const trackId = track?.id;
  useEffect(() => {
    const row = body.current;
    if (!row) return;
    const onWheel = (event: WheelEvent): void => {
      if (event.ctrlKey || event.metaKey || row.scrollWidth <= row.clientWidth) return;
      event.preventDefault();
      row.scrollLeft += Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    };
    row.addEventListener('wheel', onWheel, { passive: false });
    return () => row.removeEventListener('wheel', onWheel);
  }, [trackId]);
  // Another track starts at its first card
  useEffect(() => {
    if (body.current) body.current.scrollLeft = 0;
  }, [trackId]);

  if (!project) {
    return (
      <section className="w-detail" aria-label="Detail">
        <StateBlock kind="empty" title="No project is open">
          {'The song\u2019s loudness, and a track\u2019s devices and levels, are shown here.'}
        </StateBlock>
      </section>
    );
  }
  if (!track) return <SongDetail project={project} wide={wide} />;

  return (
    <Detail bodyRef={body} head={<DetailTitle name={track.name} kind={kindOf(track, project)} colour={trackColours(project).get(track.id)} />}>
      {/* The track's own levels and spectrum come first: they are there for every track, and stay in sight when the
          devices are more than the panel is wide */}
      <Levels track={track} project={project} wide={wide} />
      <Measured track={track} wide={wide} />
      {cards.length === 0 ? (
        <Card title="Devices">
          {/* Once the mix is made there is nothing more to wait for: the track was left without any */}
          <StateBlock kind="empty" title={mixed ? 'No devices' : 'No devices yet'}>
            {mixed ? 'The Mix stage added none to this track.' : 'The Mix stage adds EQ, compression and space where needed.'}
          </StateBlock>
        </Card>
      ) : (
        cards.map((card) => <Device key={card.pluginId} card={card} track={track} revision={project.revision} wide={wide} />)
      )}
    </Detail>
  );
}
