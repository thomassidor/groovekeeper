// The app's frame: one window, four panels, always in the same places (docs/design.md, section 5): the top bar, the
// timeline with the track names on its left, the detail panel under it, and the agent panel on the right.
//
// This is the frame and what the engine has, in plain words. The components that belong in each panel (transport,
// track headers, the timeline itself, device cards, the activity list) come in the steps after this one.
import type { Project, Track } from '../../../../packages/protocol/src/generated.ts';
import type { EngineState } from './bridge.ts';
import { useStore } from './use-store.ts';
import { barBeat, beatsAt, count, tempo, time } from './words.ts';

function TopBar({ project }: { project: Project | null }) {
  const transport = useStore((view) => view.transport);
  const meter = useStore((view) => view.meter);
  const seconds = transport?.playing && meter ? meter.seconds : (transport?.seconds ?? 0);

  return (
    <header className="top-bar" aria-label="Project">
      <h1 className="project-name" data-gk="project-name">
        {project ? project.name : 'Groovekeeper'}
      </h1>
      {project && (
        <>
          <dl className="facts">
            <div>
              <dt>Tempo</dt>
              <dd data-gk="tempo">{tempo(project.tempoMap[0]?.bpm ?? 120)}</dd>
            </div>
            <div>
              <dt>Time</dt>
              <dd data-gk="time-signature">
                {project.timeSignature.numerator}/{project.timeSignature.denominator}
              </dd>
            </div>
            <div>
              <dt>Key</dt>
              <dd data-gk="key">{project.key ? `${project.key.tonic} ${project.key.mode}` : 'not set'}</dd>
            </div>
          </dl>
          <dl className="facts position" aria-label="Position">
            <div>
              <dt>Bar</dt>
              <dd data-gk="bar">{barBeat(beatsAt(project.tempoMap, seconds), project.timeSignature)}</dd>
            </div>
            <div>
              <dt>Time</dt>
              <dd data-gk="time">{time(seconds)}</dd>
            </div>
            <div>
              <dt>Playback</dt>
              <dd data-gk="playback">{transport?.playing ? 'playing' : 'stopped'}</dd>
            </div>
          </dl>
        </>
      )}
    </header>
  );
}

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

function Timeline({ project }: { project: Project | null }) {
  if (!project) {
    return (
      <section className="timeline empty" aria-label="Timeline">
        <p data-gk="no-project">No project is open.</p>
      </section>
    );
  }

  return (
    <section className="timeline" aria-label="Timeline">
      <div className="ruler" />
      <ol className="tracks" data-gk="tracks">
        {project.tracks.map((track) => (
          <TrackRow key={track.id} track={track} />
        ))}
      </ol>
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
    <aside className="agent-panel" aria-label="The AI">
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
    <div className="frame" data-gk="frame" data-revision={project?.revision ?? ''}>
      <TopBar project={project} />
      <main className="work">
        <Timeline project={project} />
        <section className="detail-panel" aria-label="Detail">
          <p className="quiet">Nothing is selected.</p>
        </section>
      </main>
      <AgentPanel />
    </div>
  );
}
