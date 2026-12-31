// The panel on the right: the project's brief, and the list of what was done to the project, newest at the bottom.
// Each item says what, why and what it set, shows the track it was done to, and can be taken back.
//
// The AI's work stands in the same list: what it says, what it asks, and where a stage ended, each at its time.
// The foot has one line on where the work stands (the stage, its turns, its tokens), the place to write to the AI,
// and the buttons for what can be done now: start, stop, approve, resume. What the engine has to say (a problem
// with the sound device, a clip that cannot be heard) stands in the stream too.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Activity, Agent, Banner, Button, Input, Message, Say, Tooltip } from '../../../../../packages/design/src/index.ts';
import type { AgentView, ChatView, StageView } from '../../agent-view.ts';
import { currentStage, inputAsks, measuredLine, stageNoun, statusLine } from '../agent/words.ts';
import type { EngineState } from '../bridge.ts';
import { theStore, useStore } from '../use-store.ts';
import { count } from '../words.ts';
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

// What the AI said or asked, what the user wrote, and what the app notes, as it stands in the stream
function Line({ line, agent, lastOfStage }: { line: ChatView; agent: AgentView; lastOfStage: boolean }) {
  const store = theStore();
  const stage = agent.stages.find((one) => one.stage === line.stage) ?? null;
  const paragraphs = line.words.split(/\n{2,}/).filter(Boolean);
  if (line.from === 'user') return <Message>{line.words}</Message>;
  if (line.kind === 'summary') {
    // Where the stage ended: how many edits, what the app measured of it, and the way back to before it
    const ended = lastOfStage && stage && (stage.status === 'waiting' || stage.status === 'done');
    return (
      <>
        {ended && (
          <div className="ag-item" data-gk="stage-end" data-stage={stage.stage} data-status={stage.status}>
            <Activity
              state={stage.status === 'waiting' ? 'waiting' : 'kept'}
              what={`${stage.name} \u00b7 ${count(stage.edits, 'edit')}`}
              reason={`${stage.kept} kept, ${stage.edits - stage.kept} taken back. Measured when it finished:`}
              measured={stage.checks.map((check) => check.words).join(' ') || undefined}
              links={agent.running ? [] : [{ label: `Go back to before ${stage.name}`, onPress: () => store.agentAct({ do: 'back', stage: stage.stage }) }]}
            />
          </div>
        )}
        <Say>
          {paragraphs.map((text, index) => (
            <p key={index} data-gk="summary">
              {text}
            </p>
          ))}
          {line.problems.length > 0 && (
            <ul data-gk="problems">
              {line.problems.map((problem, index) => (
                <li key={index}>{`${problem.what} ${problem.fixed ? 'Put right.' : (problem.todo ?? 'Not put right.')}`}</li>
              ))}
            </ul>
          )}
        </Say>
        {line.needsEar.length > 0 && (
          <Say label="Needs your ear">
            <ul data-gk="needs-ear">
              {line.needsEar.map((one, index) => (
                <li key={index}>{one}</li>
              ))}
            </ul>
          </Say>
        )}
      </>
    );
  }
  if (line.kind === 'question') {
    const open = lastOfStage && stage?.status === 'question';
    return (
      <Say>
        <p data-gk="question">{line.words}</p>
        {open && line.options.length > 0 && (
          <div className="ag-options">
            {line.options.map((option) => (
              <Button key={option} onPress={() => store.agentAct({ do: 'say', words: option })}>
                {option}
              </Button>
            ))}
          </div>
        )}
      </Say>
    );
  }
  if (line.kind === 'paused') {
    return (
      <div className="ag-item" data-gk="paused">
        <Activity state="paused" what={`${stage?.name ?? 'The AI'} \u00b7 paused`} reason={line.words} />
      </div>
    );
  }
  return (
    <p className="mut small" data-gk="note">
      {line.words}
    </p>
  );
}

// What can be done now, by where the work stands
function buttonsFor(agent: AgentView | null, stage: StageView | null, compare: ReactNode): { buttons: ReactNode; tip?: ReactNode } {
  const store = theStore();
  if (!agent?.open) return { buttons: compare };
  const act = store.agentAct;
  const name = stage ? stageNoun[stage.stage] : '';
  if (!stage) {
    return {
      buttons: (
        <>
          {compare}
          <Button kind="primary" icon="download" onPress={() => store.act({ do: 'export' })}>
            Export
          </Button>
        </>
      ),
    };
  }
  switch (stage.status) {
    case 'running':
      return {
        buttons: (
          <>
            <Button kind="primary" icon="square" onPress={() => act({ do: 'stop' })}>
              Stop
            </Button>
            <Button disabled>{`Approve ${name}`}</Button>
          </>
        ),
      };
    case 'waiting':
      return {
        buttons: (
          <>
            {compare}
            <Button kind="primary" icon="check" onPress={() => act({ do: 'approve' })}>
              {`Approve ${name}`}
            </Button>
          </>
        ),
      };
    case 'question':
      return { buttons: compare };
    case 'paused':
      return {
        buttons: (
          <>
            <Button disabled>{`Approve ${name}`}</Button>
            <Button kind="primary" icon="play" onPress={() => act({ do: 'resume' })}>
              {`Resume ${name}`}
            </Button>
          </>
        ),
        tip: <Tooltip>{`The ${name} has to finish before it can be approved`}</Tooltip>,
      };
    default:
      return {
        buttons: (
          <>
            {compare}
            <Button kind="primary" icon="play" onPress={() => act({ do: 'start' })}>
              {agent.started ? `Start ${name}` : `Start with ${stage.name}`}
            </Button>
          </>
        ),
      };
  }
}

export function AgentPanel() {
  const store = theStore();
  const agent = useStore((view) => view.agent);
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
  }, [newest, items.length, warnings?.length, agent?.chat.length, agent?.working?.reason]);

  // What the AI's edits measured, by the revision each made
  const measured = useMemo(() => new Map((agent?.actions ?? []).map((action) => [action.step, measuredLine(action)])), [agent?.actions]);
  // The steps of the log and what was said, as one list in the order it happened
  const chat = agent?.chat;
  const entries = useMemo(() => {
    const said = chat ?? [];
    const all: Array<{ at: string; order: number; item?: Item; line?: ChatView; lastOfStage?: boolean }> = [
      ...items.map((item, index) => ({ at: item.at, order: index, item })),
      ...said.map((line, index) => ({ at: line.at, order: items.length + index, line, lastOfStage: !said.slice(index + 1).some((later) => later.stage === line.stage && later.kind === line.kind) })),
    ];
    return all.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.order - b.order);
  }, [items, chat]);

  const stage = agent ? currentStage(agent) : null;
  const [words, setWords] = useState('');
  const asks = agent ? inputAsks(agent) : null;
  const send = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' || event.shiftKey || !words.trim()) return;
    event.preventDefault();
    store.agentAct({ do: 'say', words });
    setWords('');
  };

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

  if (!banner && agent && stage?.status === 'paused' && stage.pausedWhy === 'usage_limit') {
    banner = (
      <Banner title="Your Claude plan has reached its limit" buttons={<Button onPress={() => store.agentAct({ do: 'resume' })}>Try again now</Button>}>
        {stage.pausedMessage ?? ''}
      </Banner>
    );
  } else if (!banner && agent?.open && agent.runsOn.held) {
    banner = <Banner title="No API key">{agent.runsOn.held}</Banner>;
  } else if (!banner && agent?.open && agent.runsOn.use === 'claude-code' && (agent.claude.state === 'missing' || agent.claude.state === 'signed-out')) {
    banner = (
      <Banner
        title={agent.claude.state === 'missing' ? 'Claude Code was not found' : 'Claude Code is not signed in'}
        buttons={
          <Button icon="refresh-cw" onPress={() => store.agentAct({ do: 'check-claude' })}>
            Check again
          </Button>
        }
      >
        {agent.claude.hint ?? ''}
      </Banner>
    );
  }

  // What is compared: the project as it stands with how it was before the stage at hand (when all are done, with
  // how it was before the AI). Without a stage: with the newest checkpoint.
  const latest = project?.checkpoints.reduce<{ id: string; seq: number } | null>((best, one) => (!best || one.seq > best.seq ? one : best), null) ?? null;
  const from = (stage ?? agent?.stages[0])?.fromCheckpointId ?? null;
  const against = from && project?.checkpoints.some((one) => one.id === from) ? from : (latest?.id ?? null);
  const compare = (): void => {
    if (comparing) void store.command('transport.hear', { side: 'project' });
    else if (against) void store.command('transport.compare', { a: against, b: null });
  };
  const compareButton = (
    <Button icon="headphones" on={comparing} disabled={!comparing && !against} title={!comparing && !against ? 'There is no checkpoint to compare with yet' : undefined} onPress={compare}>
      Compare A/B
    </Button>
  );
  const { buttons, tip } = buttonsFor(agent, stage, compareButton);
  const line = agent && engine?.phase === 'ready' ? statusLine(agent) : null;

  const said = [engine?.message && engine.phase !== 'restarting' ? { gk: 'engine-message', text: engine.message } : null, engine?.deviceProblem ? { gk: 'device-problem', text: engine.deviceProblem } : null, ...(warnings ?? []).map((text) => ({ gk: 'warning', text }))].filter(
    (one): one is { gk: string; text: string } => !!one,
  );

  return (
    <Agent
      streamRef={stream}
      brief={
        <>
          {project?.brief ? <p data-gk="brief">{project.brief}</p> : <p className="mut small">{project ? 'No brief yet.' : 'No project is open.'}</p>}
          {/* The brief is written and changed on a page of its own. Not while the AI works: it reads the brief as a run starts. */}
          {agent?.open && !agent.running && (
            <div className="ag-options">
              <Button small onPress={() => store.brief(true)}>
                {project?.brief ? 'Change brief' : 'Write the brief'}
              </Button>
            </div>
          )}
        </>
      }
      banner={banner}
      status={
        <span data-gk="engine" data-phase={engine?.phase ?? 'starting'} data-pid={engine?.pid ?? ''} data-restarts={engine?.restarts ?? 0}>
          {/* The engine's state stands here until the AI has been set to work, and whenever the engine is not running */}
          {line ? <span data-gk="agent-status">{line}</span> : phases[engine?.phase ?? 'starting']}
        </span>
      }
      input={
        asks !== null ? (
          <div className="ag-say" data-gk="say" onKeyDown={send}>
            <Input value={words} placeholder={asks} label="Write to the AI" onChange={setWords} />
          </div>
        ) : undefined
      }
      buttons={buttons}
      tip={tip}
    >
      <div className="ag-fill" />
      {entries.length === 0 && <p className="mut small">{project ? 'Nothing has been done to this project yet.' : ''}</p>}
      {entries.map((entry) =>
        entry.item ? (
          <div key={`step-${entry.item.seq}`} className="ag-item" data-gk="step" data-seq={entry.item.seq} data-state={entry.item.state}>
            <Activity
              state={entry.item.state}
              what={entry.item.what}
              reason={entry.item.reason ?? undefined}
              // An edit of the AI's says what it measured; any other step, what it set
              measured={((entry.item.source === 'agent' || entry.item.source === 'mcp') && measured.get(entry.item.revision)) || entry.item.said || undefined}
              time={entry.item.time}
              links={linksOf(entry.item)}
            />
          </div>
        ) : (
          <Line key={`said-${entry.order}`} line={entry.line!} agent={agent!} lastOfStage={!!entry.lastOfStage} />
        ),
      )}
      {agent?.working && stage && (
        <div className="ag-item" data-gk="working">
          <Activity state="now" what={`${stage.name} \u00b7 edit ${stage.edits + 1}`} reason={agent.working.reason} measured={`Measuring ${agent.working.goal}.`} />
        </div>
      )}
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
