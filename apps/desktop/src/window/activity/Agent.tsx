// The panel on the right: the project's brief, and the list of what was done to the project, newest at the bottom.
// Each item says what, why and what it set, shows the track it was done to, and can be taken back.
//
// There is no AI in the app yet, so there is nowhere to write to one: the foot has the engine's state and the
// button that compares two versions. What the engine has to say (a problem with the sound device, a clip that
// cannot be heard) stands in the stream, where the AI's words will stand.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Activity, Agent, Banner, Button, Say } from '../../../../../packages/design/src/index.ts';
import type { EngineState } from '../bridge.ts';
import { theStore, useStore } from '../use-store.ts';
import { activityItems, type Item } from './items.ts';

const phases: Record<EngineState['phase'], string> = {
  starting: 'The engine is starting.',
  ready: 'The engine is running.',
  restarting: 'The engine stopped. It is being started again. Your project is as it was at the last change.',
  failed: 'The engine is not running.',
  stopped: 'The engine is not running.',
};

function linksOf(item: Item): Array<{ label: string; onPress: () => void }> {
  const store = theStore();
  const links: Array<{ label: string; onPress: () => void }> = [];
  if (item.trackId) links.push({ label: 'Show', onPress: () => store.select(item.trackId) });
  if (item.undo) links.push({ label: item.undo === 'this' ? 'Undo' : 'Undo to here', onPress: () => void store.undoTo(item.seq) });
  if (item.redo) links.push({ label: item.redo === 'this' ? 'Redo' : 'Redo to here', onPress: () => void store.redoTo(item.seq) });
  return links;
}

/** A plugin that stopped the engine and is still switched off: the first one there is. */
function useFallen(): { pluginId: string; name: string; track: string } | null {
  const fell = useStore((view) => view.engine?.fell);
  const project = useStore((view) => view.project);
  return useMemo(() => {
    for (const one of fell ?? []) {
      const still = project?.tracks.some((track) => track.plugins.some((plugin) => plugin.id === one.pluginId && plugin.bypass));
      if (still) return one;
    }
    return null;
  }, [fell, project]);
}

export function AgentPanel() {
  const store = theStore();
  const engine = useStore((view) => view.engine);
  const project = useStore((view) => view.project);
  const history = useStore((view) => view.history);
  const warnings = useStore((view) => view.transport?.warnings);
  const comparing = useStore((view) => !!view.transport?.comparing);
  const items = useMemo(() => (project && history ? activityItems(history, project) : []), [project, history]);

  // The newest is at the bottom, and stays in sight while the list is at its end. Scrolled up to read, it stays put.
  const stream = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useEffect(() => {
    const list = stream.current;
    if (!list) return;
    const onScroll = (): void => void (atEnd.current = list.scrollHeight - list.scrollTop - list.clientHeight < 8);
    list.addEventListener('scroll', onScroll, { passive: true });
    return () => list.removeEventListener('scroll', onScroll);
  }, []);
  const newest = items.at(-1)?.seq;
  useLayoutEffect(() => {
    if (stream.current && atEnd.current) stream.current.scrollTop = stream.current.scrollHeight;
  }, [newest, items.length, warnings?.length]);

  // "Keep it bypassed" puts the banner away for that plugin: it stays said on the plugin's card
  const fallen = useFallen();
  const [left, setLeft] = useState<string[]>([]);
  let banner: ReactNode = null;
  if (fallen && !left.includes(fallen.pluginId)) {
    banner = (
      <Banner
        kind="danger"
        title="A plugin stopped working"
        buttons={
          <>
            <Button icon="refresh-cw" onPress={() => void store.command('plugin.bypass', { pluginId: fallen.pluginId, bypass: false })}>
              Try it again
            </Button>
            <Button onPress={() => setLeft((before) => [...before, fallen.pluginId])}>Keep it bypassed</Button>
          </>
        }
      >
        {`${fallen.name} on ${fallen.track}. The engine restarted and your project is as it was. The plugin is bypassed, so ${fallen.track} sounds different until it is back.`}
      </Banner>
    );
  }

  const latest = project?.checkpoints.reduce<{ id: string; seq: number } | null>((best, one) => (!best || one.seq > best.seq ? one : best), null) ?? null;
  const compare = (): void => {
    if (comparing) void store.command('transport.hear', { side: 'project' });
    else if (latest) void store.command('transport.compare', { a: latest.id, b: null });
  };

  const said = [engine?.message && engine.phase !== 'restarting' ? { gk: 'engine-message', text: engine.message } : null, engine?.deviceProblem ? { gk: 'device-problem', text: engine.deviceProblem } : null, ...(warnings ?? []).map((text) => ({ gk: 'warning', text }))].filter(
    (one): one is { gk: string; text: string } => !!one,
  );

  return (
    <Agent
      streamRef={stream}
      brief={project?.brief ? <p data-gk="brief">{project.brief}</p> : <p className="mut small">{project ? 'No brief yet.' : 'No project is open.'}</p>}
      banner={banner}
      status={
        <span data-gk="engine" data-phase={engine?.phase ?? 'starting'} data-pid={engine?.pid ?? ''} data-restarts={engine?.restarts ?? 0}>
          {phases[engine?.phase ?? 'starting']}
        </span>
      }
      buttons={
        <Button icon="headphones" on={comparing} disabled={!comparing && !latest} title={!comparing && !latest ? 'There is no checkpoint to compare with yet' : undefined} onPress={compare}>
          Compare A/B
        </Button>
      }
    >
      <div className="ag-fill" />
      {items.length === 0 && <p className="mut small">{project ? 'Nothing has been done to this project yet.' : ''}</p>}
      {items.map((item) => (
        <div key={item.seq} className="ag-item" data-gk="step" data-seq={item.seq} data-state={item.state}>
          <Activity state={item.state} what={item.what} reason={item.reason ?? undefined} measured={item.said ?? undefined} time={item.time} links={linksOf(item)} />
        </div>
      ))}
      {said.length > 0 && (
        <Say label="The engine">
          {said.map((one) => (
            <p key={one.gk + one.text} data-gk={one.gk}>
              {one.text}
            </p>
          ))}
        </Say>
      )}
    </Agent>
  );
}
