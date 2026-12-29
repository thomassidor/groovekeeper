// The detail panel with what the engine has: the picked track's effects as cards, with their values as text and
// the EQ's curve, and the track's levels. Nothing in it sets a value: the AI does that, and the user reads it.
// What can be pressed is what belongs to the user: a third-party plugin's own window, and switching a plugin on
// again that stopped the engine.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, Card, Detail, DetailTitle, EqGraph, KeyValue, Meter, StateBlock } from '../../../../../packages/design/src/index.ts';
import type { Project, Track } from '../../../../../packages/protocol/src/generated.ts';
import { meterValue } from '../transport.ts';
import { theStore, useStore } from '../use-store.ts';
import { level } from '../words.ts';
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
  const all = rows.map((row) => <KeyValue key={row.name} name={row.name} value={row.value} />);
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

function Device({ card, revision, wide }: { card: DeviceCard; revision: number; wide: boolean }) {
  const store = theStore();
  const outside = useOutsideRows(card, revision);
  const about = { n: card.n, title: card.title, maker: card.maker ?? undefined, state: card.state ?? undefined };

  if (card.state === 'crashed') {
    return (
      <Card {...about}>
        <p>It stopped the engine and is bypassed. Its settings are kept.</p>
        <div className="c-card-btns">
          <Button small icon="refresh-cw" onPress={() => void store.command('plugin.bypass', { pluginId: card.pluginId, bypass: false })}>
            Try it again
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
    const graph = <EqGraph width={wide ? 330 : 266} height={wide ? 150 : 104} curve={card.eq.curve} label={card.eq.label} />;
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

// The track's levels. The engine measures the level of the whole mix and of nothing else yet, so "Peak now" and
// the meter are the master's; a track's own come with the measurements.
function Levels({ track, project, wide }: { track: Track; project: Project; wide: boolean }) {
  const playing = useStore((view) => !!view.transport?.playing);
  const meter = useStore((view) => view.meter);
  const heard = playing && meter ? Math.max(meter.peakDb[0], meter.peakDb[1]) : -100;
  let ofMix: ReactNode = null;
  if (track.kind === 'master') {
    ofMix = (
      <>
        <KeyValue name="Peak now" value={heard <= -100 ? 'no signal' : level(heard)} />
        <Meter value={meterValue(heard)} width={wide ? 180 : 118} />
      </>
    );
  }
  return (
    <Card title="Levels">
      <Rows rows={levelRows(track, project)} />
      {ofMix}
    </Card>
  );
}

export function TrackDetail() {
  const project = useStore((view) => view.project);
  const selected = useStore((view) => view.selected);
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

  if (!project || !track) {
    return (
      <section className="w-detail" aria-label="Detail">
        <StateBlock kind="empty" title={project ? 'No track is picked' : 'No project is open'}>
          {project ? 'Click the name of a track to see its devices and its levels.' : 'The devices and levels of a track are shown here.'}
        </StateBlock>
      </section>
    );
  }

  return (
    <Detail bodyRef={body} head={<DetailTitle name={track.name} kind={kindOf(track, project)} />}>
      {cards.length === 0 ? (
        <Card title="Devices">
          <StateBlock kind="empty" title="No devices yet">
            The mix stage adds EQ, compression and space where they are needed.
          </StateBlock>
        </Card>
      ) : (
        cards.map((card) => <Device key={card.pluginId} card={card} revision={project.revision} wide={wide} />)
      )}
      <Levels track={track} project={project} wide={wide} />
    </Detail>
  );
}
