// The app's frame: one window, four panels, always in the same places (docs/design.md, section 5): the top bar, the
// timeline with the track names on its left, the detail panel under it, and the agent panel on the right.
//
// The frame, the top bar and the timeline are the drawn ones (packages/design). The other two panels still say
// what the engine has in plain words: the track detail and the activity list come in the steps after this one.
import { useEffect } from 'react';
import { Toast } from '../../../../packages/design/src/index.ts';
import type { EngineState } from './bridge.ts';
import { Timeline } from './timeline/Timeline.tsx';
import { TopBar } from './TopBar.tsx';
import { theStore, useStore } from './use-store.ts';

// Why the last thing asked for did not happen, in the engine's words. It goes away by itself.
function Refused() {
  const refused = useStore((view) => view.refused);
  useEffect(() => {
    if (!refused) return;
    const later = setTimeout(() => theStore().dismiss(), 8000);
    return () => clearTimeout(later);
  }, [refused]);

  if (!refused) return null;
  return (
    <div className="w-toast" data-gk="refused">
      <Toast kind="warn" action="Close" onAction={() => theStore().dismiss()}>
        {refused}
      </Toast>
    </div>
  );
}

const phases: Record<EngineState['phase'], string> = {
  starting: 'The engine is starting.',
  ready: 'The engine is running.',
  restarting: 'The engine stopped. It is being started again. Your project is as it was at the last change.',
  failed: 'The engine is not running.',
  stopped: 'The engine is not running.',
};

function AgentPanel() {
  const engine = useStore((view) => view.engine);
  const warnings = useStore((view) => view.transport?.warnings);

  return (
    <aside className="w-agent" aria-label="The AI">
      <p className="quiet">No run yet.</p>
      <div className="engine" role="status">
        <p data-gk="engine" data-phase={engine?.phase ?? 'starting'} data-pid={engine?.pid ?? ''} data-restarts={engine?.restarts ?? 0}>
          {phases[engine?.phase ?? 'starting']}
        </p>
        {engine?.message && engine.phase !== 'restarting' && <p data-gk="engine-message">{engine.message}</p>}
        {engine?.deviceProblem && <p data-gk="device-problem">{engine.deviceProblem}</p>}
        {warnings?.map((warning) => (
          <p key={warning} data-gk="warning">
            {warning}
          </p>
        ))}
      </div>
    </aside>
  );
}

export function App() {
  const revision = useStore((view) => view.project?.revision);

  return (
    <div className="gk w-main" data-gk="frame" data-revision={revision ?? ''}>
      <TopBar />
      <Timeline>
        <Refused />
      </Timeline>
      <section className="w-detail" aria-label="Detail">
        <p className="quiet">Nothing is selected.</p>
      </section>
      <AgentPanel />
    </div>
  );
}
