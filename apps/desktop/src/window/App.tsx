// The app's frame: one window, four panels, always in the same places (docs/design.md, section 5): the top bar, the
// timeline with the track names on its left, the detail panel under it, and the agent panel on the right.
//
// All four are the drawn ones (packages/design). The agent panel has the list of what was done to the project; the
// AI that writes there comes later.
//
// Before there is a project, and on the way out of one, the window is a page of its own instead (pages/): the
// main process says which (flow.ts).
import { useEffect, useState } from 'react';
import { Toast } from '../../../../packages/design/src/index.ts';
import tokens from '../../../../packages/design/tokens.json' with { type: 'json' };
import { AgentPanel } from './activity/Agent.tsx';
import { Compare } from './compare/Compare.tsx';
import { TrackDetail } from './detail/Detail.tsx';
import { Brief } from './pages/Brief.tsx';
import { Export } from './pages/Export.tsx';
import { Plugin } from './pages/Plugin.tsx';
import { Settings } from './pages/Settings.tsx';
import { CheckFiles, OpenSet, Report, Working } from './pages/Import.tsx';
import { Opening, Welcome } from './pages/Welcome.tsx';
import { Timeline } from './timeline/Timeline.tsx';
import { TopBar } from './TopBar.tsx';
import { theStore, useStore } from './use-store.ts';

// Why the last thing asked for did not happen, in the engine's words. It goes away by itself.
// `over`: on a page that lies over the main window, where it stands at the foot of the page.
function Refused({ over = false }: { over?: boolean }) {
  const refused = useStore((view) => view.refused);
  useEffect(() => {
    if (!refused) return;
    const later = setTimeout(() => theStore().dismiss(), 8000);
    return () => clearTimeout(later);
  }, [refused]);

  if (!refused) return null;
  return (
    <div className={over ? 'pg-toast' : 'w-toast'} data-gk="refused">
      <Toast kind="warn" action="Close" onAction={() => theStore().dismiss()}>
        {refused}
      </Toast>
    </div>
  );
}

// Under the timeline: the track that is picked, or the two versions that are being compared
function Under() {
  const comparing = useStore((view) => view.transport?.comparing ?? null);
  const project = useStore((view) => view.project);
  return comparing && project ? <Compare comparing={comparing} project={project} /> : <TrackDetail />;
}

// Why something asked for on the way into a project did not happen, or why there is no engine to ask
function Problem() {
  const problem = useStore((view) => view.flow?.problem ?? (view.engine?.phase === 'failed' ? view.engine.message : null));
  const fromFlow = useStore((view) => !!view.flow?.problem);
  if (!problem) return null;
  return (
    <div className="pg-toast" data-gk="problem">
      {fromFlow ? (
        <Toast kind="warn" action="Close" onAction={() => theStore().act({ do: 'dismiss' })}>
          {problem}
        </Toast>
      ) : (
        // The engine is not running and was not started again. What state things are in, and what can be done.
        <Toast kind="warn" action="Start it again" onAction={() => theStore().restartEngine()}>
          {`${problem} Your project is as it was at the last change.`}
        </Toast>
      )}
    </div>
  );
}

// The size from which the wide layout is used, as the tokens have it
const [wideWidth, wideHeight] = tokens.layout.wide.window.value;
const WIDE = `(min-width: ${wideWidth}px) and (min-height: ${wideHeight}px)`;

// The pages are drawn at two sizes, as the main window is
function useWide(): boolean {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const media = window.matchMedia(WIDE);
    const changed = (): void => setWide(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  return wide;
}

// Files held over the window, and files let go on it. Only the welcome page takes them; anywhere else a drop does
// nothing, and above all does not make the window show the file.
function useDrop(takes: boolean): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const held = (event: DragEvent): void => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = takes ? 'copy' : 'none';
      setOver(takes);
    };
    const left = (): void => setOver(false);
    const dropped = (event: DragEvent): void => {
      event.preventDefault();
      setOver(false);
      const files = [...(event.dataTransfer?.files ?? [])];
      if (takes && files.length) theStore().dropped(files);
    };
    window.addEventListener('dragover', held);
    window.addEventListener('dragleave', left);
    window.addEventListener('drop', dropped);
    return () => {
      window.removeEventListener('dragover', held);
      window.removeEventListener('dragleave', left);
      window.removeEventListener('drop', dropped);
    };
  }, [takes]);
  return over;
}

// `under`: a page lies over it (the brief). It stays as it is, with what was zoomed, scrolled and typed, and is
// neither seen nor reached until the page is closed.
function Main({ under }: { under: boolean }) {
  const revision = useStore((view) => view.project?.revision);
  // For whoever looks at the window from outside (the tests): what is shown of loudness and spectrum is of the
  // project as it stands, or is still on its way
  const measuring = useStore((view) => view.measuring);
  return (
    <div className={under ? 'gk w-main is-under' : 'gk w-main'} aria-hidden={under || undefined} data-gk="frame" data-revision={revision ?? ''} data-measuring={measuring ? 'yes' : 'no'}>
      <TopBar />
      <Timeline>
        <Refused />
      </Timeline>
      <Under />
      <AgentPanel />
      <Problem />
    </div>
  );
}

export function App() {
  const flow = useStore((view) => view.flow);
  const briefing = useStore((view) => view.briefing);
  const agent = useStore((view) => view.agent);
  const wide = useWide();
  const over = useDrop(flow?.screen.at === 'welcome');
  // Not told yet which page: the ground alone, for the moment that takes
  if (!flow) return <div className="gk pg" data-gk="page" data-at="" />;
  const screen = flow.screen;
  if (screen.at === 'project') {
    const brief = briefing && agent?.open ? agent : null;
    return (
      <>
        <Main under={!!brief} />
        {brief && (
          <div className={`gk pg pg-over has-side ${wide ? 'is-wide' : 'is-compact'}`} data-gk="page" data-at="brief">
            <Brief agent={brief} />
            <Refused over />
            <Problem />
          </div>
        )}
      </>
    );
  }
  return (
    <div className={`gk pg ${wide ? 'is-wide' : 'is-compact'}`} data-gk="page" data-at={screen.at}>
      {screen.at === 'welcome' && <Welcome flow={flow} over={over} />}
      {screen.at === 'opening' && <Opening name={screen.name} />}
      {screen.at === 'files' && <CheckFiles screen={screen} flow={flow} />}
      {screen.at === 'set' && <OpenSet screen={screen} />}
      {screen.at === 'working' && <Working screen={screen} />}
      {screen.at === 'report' && <Report screen={screen} />}
      {screen.at === 'export' && <Export screen={screen} />}
      {screen.at === 'settings' && <Settings screen={screen} />}
      {screen.at === 'plugin' && <Plugin screen={screen} />}
      <Problem />
    </div>
  );
}
