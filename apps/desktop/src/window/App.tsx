// The app's frame: one window, four panels, always in the same places (docs/design.md, section 5): the top bar, the
// timeline with the track names on its left, the detail panel under it, and the agent panel on the right.
//
// All four are the drawn ones (packages/design). The agent panel has the list of what was done to the project; the
// AI that writes there comes later.
import { useEffect } from 'react';
import { Toast } from '../../../../packages/design/src/index.ts';
import { AgentPanel } from './activity/Agent.tsx';
import { Compare } from './compare/Compare.tsx';
import { TrackDetail } from './detail/Detail.tsx';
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

// Under the timeline: the track that is picked, or the two versions that are being compared
function Under() {
  const comparing = useStore((view) => view.transport?.comparing ?? null);
  const project = useStore((view) => view.project);
  return comparing && project ? <Compare comparing={comparing} project={project} /> : <TrackDetail />;
}

export function App() {
  const revision = useStore((view) => view.project?.revision);

  return (
    <div className="gk w-main" data-gk="frame" data-revision={revision ?? ''}>
      <TopBar />
      <Timeline>
        <Refused />
      </Timeline>
      <Under />
      <AgentPanel />
    </div>
  );
}
