// The app's frame: one window, four panels, always in the same places (docs/design.md, section 5): the top bar, the
// timeline with the track names on its left, the detail panel under it, and the agent panel on the right.
//
// The frame and the top bar are the drawn ones (packages/design). Under the top bar the panels still say what the
// engine has in plain words: the timeline, the track detail and the activity list come in the steps after this one.
import { useEffect } from 'react';
import { Toast } from '../../../../packages/design/src/index.ts';
import type { Project, Track } from '../../../../packages/protocol/src/generated.ts';
import type { EngineState } from './bridge.ts';
import { TopBar } from './TopBar.tsx';
import { theStore, useStore } from './use-store.ts';
import { count } from './words.ts';

const kinds: Record<Track['kind'], string> = { audio: '', bus: 'bus', return: 'return', master: 'master' };

function TrackRow({ track }: { track: Track }) {
  const notes = [kinds[track.kind], track.locked ? 'left as is' : '', track.mute ? 'muted' : '', track.solo ? 'solo' : ''].filter(Boolean);

  return (
    <li className="track-row" data-gk="track" data-track-id={track.id}>
      <div className="track-name">
        <span className="name" data-gk="track-name">
          {track.name}
        </span>
        {notes.length > 0 && (
          <span className="notes" data-gk="track-notes">
            {notes.join(', ')}
          </span>
        )}
      </div>
      <div className="lane" data-gk="lane">
        {track.kind !== 'master' && track.kind !== 'bus' && track.kind !== 'return' && <span>{count(track.clips.length, 'clip')}</span>}
        {track.plugins.length > 0 && <span>{count(track.plugins.length, 'device')}</span>}
      </div>
    </li>
  );
}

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

function Timeline({ project }: { project: Project | null }) {
  return (
    <section className="w-tl" aria-label="Timeline">
      {project ? (
        <div className="tracks-for-now">
          <div className="ruler" />
          <ol className="tracks" data-gk="tracks">
            {project.tracks.map((track) => (
              <TrackRow key={track.id} track={track} />
            ))}
          </ol>
        </div>
      ) : (
        <div className="tracks-for-now empty">
          <p data-gk="no-project">No project is open.</p>
        </div>
      )}
      <Refused />
    </section>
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
  const project = useStore((view) => view.project);

  return (
    <div className="gk w-main" data-gk="frame" data-revision={project?.revision ?? ''}>
      <TopBar />
      <Timeline project={project} />
      <section className="w-detail" aria-label="Detail">
        <p className="quiet">Nothing is selected.</p>
      </section>
      <AgentPanel />
    </div>
  );
}
