// The panel on the right: the project's brief, and the list of what was done to the project, newest at the bottom.
// Each item says what, why and what it set, shows the track it was done to, and can be taken back.
//
// The AI's work stands in the same list: what it says, what it asks, and where a stage ended, each at its time.
// On top stands, in one line, where the work is and what the user can do now, with the one button for it: start,
// stop, approve, resume. A stage that is finished and approved is one line in the list, which folds out to every
// step of it. The foot has one line on what the work used (the stage, its turns, its tokens) and the place to
// write to the AI. What the engine has to say (a problem with the sound device, a clip that cannot be heard)
// stands in the stream too.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Activity, Agent, Banner, Button, Dialog, Fold, Input, Message, Moment, Say } from '../../../../../packages/design/src/index.ts';
import type { AgentView, ChatView, MomentView, StageView } from '../../agent-view.ts';
import { approveWords, currentStage, foldWords, inputAsks, levelsShown, measuredLine, momentMeasured, momentTrying, momentWhere, momentWords, nowLine, pointsOf, stageNoun, statusLine } from '../agent/words.ts';
import type { EngineState } from '../bridge.ts';
import { theStore, useStore } from '../use-store.ts';
import { count } from '../words.ts';
import { activityItems, type Item } from './items.ts';

const phases: Record<EngineState['phase'], string> = {
  starting: 'The engine is starting.',
  ready: 'The engine is running.',
  restarting: 'The engine stopped and is starting again. Your project is as it was at the last change.',
  failed: 'The engine is not running.',
  stopped: 'The engine is not running.',
};

// An answer that was pressed is on its way: a second press right behind it is not a second answer
let answered: { words: string; at: number } | null = null;
function answerOnce(words: string, send: () => void): void {
  if (answered && Date.now() - answered.at < 3000) return;
  answered = { words, at: Date.now() };
  send();
}

// What is being written to the AI, and the last note that was put into it: kept outside the panel, which is taken
// away while another page is open
let draft = '';
let draftFor: string | null = null;
let notedSoFar = 0;

// Going back to before a stage undoes a whole stage, and the ones after it: it is asked first.
function AskBack({ stage, agent, onClose }: { stage: StageView; agent: AgentView; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  // The keys go to the question while it is there: Cancel has the focus, Escape is Cancel wherever the focus is,
  // and Tab stays among its buttons. When it goes, the focus is back where it was.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const buttons = (): HTMLElement[] => [...(box.current?.querySelectorAll<HTMLElement>('.c-dialog .c-btn') ?? [])];
    buttons()[0]?.focus();
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const all = buttons();
      if (!all.length) return;
      const at = all.indexOf(document.activeElement as HTMLElement);
      event.preventDefault();
      all[(at + (event.shiftKey ? -1 : 1) + all.length) % all.length]!.focus();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (before?.isConnected) before.focus();
    };
  }, []);
  const later = agent.stages.slice(agent.stages.indexOf(stage) + 1).some((one) => one.status !== 'todo' && one.status !== 'skipped');
  const go = (): void => {
    theStore().agentAct({ do: 'back', stage: stage.stage });
    onClose();
  };
  return (
    <div className="w-ask" data-gk="ask-back" ref={box}>
      <div className="c-scrim" onClick={onClose} />
      <Dialog
        title={`Go back to before ${stage.name}?`}
        buttons={
          <>
            <Button onPress={onClose}>Cancel</Button>
            <Button kind="primary" onPress={go}>{`Go back to before ${stage.name}`}</Button>
          </>
        }
      >
        <p>{`The project goes back to how it was before ${stage.name}. ${stage.name}${later ? ' and the stages after it' : ''} will have to run again.`}</p>
        <p>The edits are not lost: going back is a step in the list, and can be undone.</p>
      </Dialog>
    </div>
  );
}

// One move at a change of section: what it does, what it measured, and the user's word on it. "Try another" asks
// for a word first, which may be left empty.
function MomentCard({ moment, another }: { moment: MomentView; another: boolean }) {
  const store = theStore();
  const [asking, setAsking] = useState(false);
  const [word, setWord] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (asking) box.current?.querySelector('input')?.focus();
  }, [asking]);
  // A press that is on its way is not sent again: the button is still there until the answer has come
  const sent = useRef<{ state: string; at: number } | null>(null);
  const act = (what: 'keep' | 'drop' | 'back' | 'another'): void => {
    if (sent.current && sent.current.state === moment.state && Date.now() - sent.current.at < 3000) return;
    sent.current = { state: moment.state, at: Date.now() };
    store.agentAct({ do: 'moment', id: moment.id, what, ...(what === 'another' ? { word } : {}) });
  };
  const state = moment.state === 'proposed' && asking && another ? 'asking' : moment.state;
  return (
    <div ref={box} className="ag-item" data-gk="moment" data-id={moment.id} data-state={state} data-bar={moment.bar}>
      <Moment
        state={state}
        where={momentWhere(moment)}
        words={momentWords(moment)}
        measured={momentMeasured(moment) ?? undefined}
        another={another}
        word={word}
        onWord={setWord}
        // From two bars before, so that the change is heard as it comes
        onPlay={() => void store.command('transport.play', { at: { bar: Math.max(1, moment.bar - 2) } })}
        onKeep={() => act('keep')}
        onDrop={() => act('drop')}
        onAnother={() => setAsking(true)}
        onTry={() => {
          setAsking(false);
          act('another');
        }}
        onCancel={() => setAsking(false)}
        onBack={() => act('back')}
      />
    </div>
  );
}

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
function Line({ line, agent, lastOfStage, onBack }: { line: ChatView; agent: AgentView; lastOfStage: boolean; onBack: (stage: StageView) => void }) {
  const store = theStore();
  const stage = agent.stages.find((one) => one.stage === line.stage) ?? null;
  if (line.from === 'user') return <Message>{line.words}</Message>;
  if (line.kind === 'summary') {
    // Where the stage ended: how many edits, what the app measured of it, and the way back to before it
    const ended = lastOfStage && stage && (stage.status === 'waiting' || stage.status === 'done');
    // Arrange also says how many moments stand in the song
    const standing = stage?.stage === 'arrange' ? agent.moments.filter((one) => one.state !== 'dropped').length : 0;
    return (
      <>
        {ended && (
          <div className="ag-item" data-gk="stage-end" data-stage={stage.stage} data-status={stage.status}>
            <Activity
              state={stage.status === 'waiting' ? 'waiting' : 'kept'}
              what={`${stage.name} \u00b7 ${count(stage.edits, 'edit')}${standing ? `, ${count(standing, 'moment')}` : ''}`}
              reason={`${stage.kept} kept, ${stage.edits - stage.kept} reverted. Measured when it finished:`}
              measured={levelsShown(stage.checks.map((check) => check.words).join(' ')) || undefined}
              links={agent.running ? [] : [{ label: `Back to before ${stage.name}`, onPress: () => onBack(stage) }]}
            />
          </div>
        )}
        <Say>
          {pointsOf(line.words).map((block, index) =>
            block.list ? (
              <ul key={index} data-gk="summary">
                {block.lines.map((point, at) => (
                  <li key={at}>{point}</li>
                ))}
              </ul>
            ) : (
              <p key={index} data-gk="summary">
                {block.lines[0]}
              </p>
            ),
          )}
          {line.problems.length > 0 && (
            <ul data-gk="problems">
              {line.problems.map((problem, index) => (
                <li key={index}>{`${problem.what} ${problem.fixed ? 'Fixed.' : (problem.todo ?? 'Not fixed.')}`}</li>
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
              <Button key={option} onPress={() => answerOnce(option, () => store.agentAct({ do: 'say', words: option }))}>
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

// The one thing to do now, by where the work stands: the button on top of the panel. null: there is none (the AI
// asked something, and the answer is written below).
function mainFor(agent: AgentView, stage: StageView | null, now: { hasBrief: boolean; stopping: boolean; onStop: () => void }): ReactNode {
  const store = theStore();
  const act = store.agentAct;
  const name = stage ? stageNoun[stage.stage] : '';
  if (!stage) {
    return (
      <Button kind="primary" icon="download" onPress={() => store.act({ do: 'export' })}>
        Export
      </Button>
    );
  }
  switch (stage.status) {
    case 'running':
      // Stopping lets the edit under way end: until the run has ended, the button says that it was pressed
      return now.stopping ? (
        <Button disabled icon="square">
          Stopping
        </Button>
      ) : (
        <Button kind="primary" icon="square" onPress={now.onStop}>
          Stop
        </Button>
      );
    case 'waiting': {
      // Approving sets the next stage to work at once, and the button says so. The sign of "done" only where it is.
      const words = approveWords(agent, stage);
      return (
        <Button kind="primary" icon={words.includes(',') ? undefined : 'check'} onPress={() => act({ do: 'approve' })}>
          {words}
        </Button>
      );
    }
    case 'question':
      return null;
    case 'paused':
      return (
        <Button kind="primary" icon="play" onPress={() => act({ do: 'resume' })}>
          {`Resume ${name}`}
        </Button>
      );
    default:
      // Before the first start the brief comes first: its page says what a run is, and has the start on it
      if (!agent.started && !now.hasBrief) {
        return (
          <Button kind="primary" icon="pencil" onPress={() => store.brief(true)}>
            Write brief
          </Button>
        );
      }
      return (
        <Button kind="primary" icon="play" onPress={() => act({ do: 'start' })}>
          {agent.started ? `Start ${name}` : `Start with ${stage.name}`}
        </Button>
      );
  }
}

export function AgentPanel() {
  const store = theStore();
  const agent = useStore((view) => view.agent);
  const engine = useStore((view) => view.engine);
  const project = useStore((view) => view.project);
  const history = useStore((view) => view.history);
  const cut = useStore((view) => view.historyCut);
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
  // After every drawing, not only when an entry is added: what stands in the list also grows in place (a summary
  // that gets its words, what a step measured, a step that was reverted). A list that had grown out of sight
  // without this was then taken for one the user had scrolled up in, and never came back to its end.
  useLayoutEffect(() => {
    if (stream.current && atEnd.current) stream.current.scrollTop = stream.current.scrollHeight;
  });

  // What the AI's edits measured, by the revision each made
  const measured = useMemo(() => new Map((agent?.actions ?? []).map((action) => [action.step, measuredLine(action)])), [agent?.actions]);
  // The steps of the log and what was said, as one list in the order it happened
  const chat = agent?.chat;
  const moments = useMemo(() => agent?.moments ?? [], [agent?.moments]);
  const entries = useMemo(() => {
    const said = chat ?? [];
    // A moment stands where the step that put it in would: the card says all that step would, and is the user's to answer
    const made = new Set(moments.map((moment) => moment.revision));
    const all: Array<{ at: string; order: number; item?: Item; line?: ChatView; moment?: MomentView; lastOfStage?: boolean }> = [
      ...items.filter((item) => !made.has(item.revision)).map((item, index) => ({ at: item.at, order: index, item })),
      ...moments.map((moment, index) => ({ at: moment.at, order: items.length + said.length + index, moment })),
      ...said.map((line, index) => ({ at: line.at, order: items.length + index, line, lastOfStage: !said.slice(index + 1).some((later) => later.stage === line.stage && later.kind === line.kind) })),
    ];
    return all.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.order - b.order);
  }, [items, chat, moments]);
  // The list in parts: what each stage did and said, and what was done outside any stage. An entry says its stage
  // itself (a word of the AI's, an edit of its, a moment) or is of the part it stands in (a step of the user's in
  // between). What follows a stage's last own entry is not of that stage, and neither is what an AI from outside
  // did: its work is not folded away with a stage that was approved before it came.
  const actions = agent?.actions;
  const parts = useMemo(() => {
    const byStep = new Map((actions ?? []).map((action) => [action.step, action]));
    const stageOf = (entry: (typeof entries)[number]): StageView['stage'] | null => entry.line?.stage ?? (entry.moment ? 'arrange' : null) ?? (entry.item && entry.item.source !== 'mcp' ? (byStep.get(entry.item.revision)?.stage ?? null) : null);
    const all: Array<{ stage: StageView['stage'] | null; entries: typeof entries; own: number }> = [];
    for (const entry of entries) {
      const stage = stageOf(entry);
      const last = all.at(-1);
      if (last && (stage === null || stage === last.stage)) last.entries.push(entry);
      else all.push({ stage, entries: [entry], own: 0 });
      if (stage !== null) all.at(-1)!.own = all.at(-1)!.entries.length;
    }
    return all.flatMap((part, index) => {
      const of = part.entries.slice(0, part.own);
      const after = part.entries.slice(part.own);
      const edits = of.flatMap((entry) => (entry.item ? (byStep.get(entry.item.revision) ?? []) : []));
      const words = foldWords(edits.filter((one) => one.outcome === 'kept').length, edits.filter((one) => one.outcome === 'reverted').length, of.filter((entry) => entry.moment && entry.moment.state !== 'dropped').length);
      return [...(of.length ? [{ key: `${part.stage}-${index}`, stage: part.stage, entries: of, words }] : []), ...(after.length ? [{ key: `after-${index}`, stage: null, entries: after, words: '' }] : [])];
    });
  }, [entries, actions]);
  // The stages that are folded out, each part by its place
  const [unfolded, setUnfolded] = useState<string[]>([]);
  // The change at which another move is being tried, and what it is tried in place of
  const trying = agent?.tryingAt && !moments.some((one) => one.state !== 'dropped' && one.sectionId === agent.tryingAt) ? (moments.findLast((one) => one.sectionId === agent.tryingAt) ?? null) : null;

  const stage = agent ? currentStage(agent) : null;
  // (Words written for one project are not there for the next one)
  const projectName = useStore((view) => view.project?.name ?? null);
  if (projectName !== null && projectName !== draftFor) {
    if (draftFor !== null) draft = '';
    draftFor = projectName;
  }
  const [words, setWordsNow] = useState(draft);
  const setWords = (next: string | ((now: string) => string)): void =>
    setWordsNow((now) => {
      draft = typeof next === 'function' ? next(now) : next;
      return draft;
    });
  const asks = agent ? inputAsks(agent) : null;
  // What was sent stays in the field until it stands in the list: words that were not taken (Claude Code is not
  // signed in, there is no key) are still there to send again.
  const sent = useRef<{ words: string; said: number; at: number } | null>(null);
  const saidSoFar = agent?.chat.length ?? 0;
  const send = (): void => {
    if (!words.trim()) return;
    // The same words a moment ago, and no answer yet: not twice
    if (sent.current && sent.current.words === words && Date.now() - sent.current.at < 2000) return;
    sent.current = { words, said: saidSoFar, at: Date.now() };
    store.agentAct({ do: 'say', words });
  };
  useEffect(() => {
    const last = sent.current;
    if (!last || saidSoFar <= last.said) return;
    sent.current = null;
    setWords((now) => (now === last.words ? '' : now));
  }, [saidSoFar]);
  // A note that was written at a place in the timeline is put in the field, under what stands there, and the
  // field is gone to: it is read, finished and sent from here
  const note = useStore((view) => view.note);
  const sayField = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!note || note.n === notedSoFar) return;
    notedSoFar = note.n;
    setWords((now) => (now.trim() ? `${now.replace(/\s+$/, '')}\n${note.words}` : note.words));
    const field = sayField.current?.querySelector('textarea');
    field?.focus();
    // After what was put there, when it has been drawn
    requestAnimationFrame(() => field?.setSelectionRange(field.value.length, field.value.length));
  }, [note]);
  // Enter sends, Shift+Enter begins a new line
  const sendByKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    send();
  };

  // Stop was pressed: said until the run has ended, which is after the edit that is being made
  const running = agent?.running ?? null;
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    if (!running) setStopping(false);
  }, [running]);
  const stop = (): void => {
    setStopping(true);
    store.agentAct({ do: 'stop' });
  };
  // While a run is under way, the time the AI has been thinking is counted up once a second
  const since = running ? (agent?.since ?? null) : null;
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since]);

  // The stage that "Go back to before" was pressed for, while it is being asked
  const [backTo, setBackTo] = useState<StageView['stage'] | null>(null);
  const askedBack = backTo && !running ? (agent?.stages.find((one) => one.stage === backTo) ?? null) : null;
  // A run that begins takes the question away for good: it does not come up again by itself when the run ends
  useEffect(() => {
    if (running) setBackTo(null);
  }, [running]);

  // "Keep it bypassed" puts the banner away for that plugin: it stays said on the plugin's card
  const fallen = useFallen();
  const [left, setLeft] = useState<string[]>([]);
  let banner: ReactNode = null;
  // While this banner is up, the engine's own message tells the same story and is not shown under it
  const fallSaid = !!fallen && !left.includes(fallen.pluginId);
  if (fallSaid && fallen) {
    banner = (
      <Banner
        kind="danger"
        title="A plugin stopped working"
        buttons={
          <>
            <Button icon="refresh-cw" onPress={() => void store.command('plugin.bypass', { pluginId: fallen.pluginId, bypass: false })}>
              Try again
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
      <Banner title="Your Claude plan has reached its limit" buttons={<Button onPress={() => store.agentAct({ do: 'resume' })}>Resume now</Button>}>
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
  const main = agent?.open ? mainFor(agent, stage, { hasBrief: !!project?.brief, stopping, onStop: stop }) : null;
  // While a stage runs there is nothing to compare: its work is not done
  const buttons = agent?.open && stage?.status === 'running' ? undefined : compareButton;
  const next = agent?.open && project ? nowLine(agent, { hasBrief: !!project.brief, stopping }) : null;
  const line = agent && engine?.phase === 'ready' ? statusLine(agent, { nowMs: since ? nowMs : undefined, stopping }) : null;

  const said = [engine?.message && engine.phase !== 'restarting' && !(fallSaid && engine.phase === 'ready') ? { gk: 'engine-message', text: engine.message } : null, engine?.deviceProblem ? { gk: 'device-problem', text: engine.deviceProblem } : null, ...(warnings ?? []).map((text) => ({ gk: 'warning', text }))].filter(
    (one): one is { gk: string; text: string } => !!one,
  );

  return (
    <>
      <Agent
        streamRef={stream}
        brief={
          <>
            {project?.brief ? <p data-gk="brief">{project.brief}</p> : <p className="mut small">{project ? 'No brief yet.' : 'No project is open.'}</p>}
            {/* The brief is written and changed on a page of its own. Not while the AI works: it reads the brief as a
                run starts. Before the first start and without a brief, the way to its page is the filled button below. */}
            {agent?.open && !agent.running && (agent.started || !!project?.brief) && (
              <div className="ag-options">
                <Button small onPress={() => store.brief(true)}>
                  {project?.brief ? 'Change brief' : 'Write brief'}
                </Button>
              </div>
            )}
          </>
        }
        banner={banner}
        now={next ? <span data-gk="next">{next}</span> : undefined}
        main={main}
        status={
          <span data-gk="engine" data-phase={engine?.phase ?? 'starting'} data-pid={engine?.pid ?? ''} data-restarts={engine?.restarts ?? 0}>
            {/* The engine's state stands here until the AI has been set to work, and whenever the engine is not running */}
            {line ? <span data-gk="agent-status">{line}</span> : phases[engine?.phase ?? 'starting']}
          </span>
        }
        input={
          asks !== null ? (
            <div ref={sayField} className="ag-say" data-gk="say" onKeyDown={sendByKey}>
              <Input kind="area" value={words} placeholder={asks} label="Write to the AI" onChange={setWords} />
              <Button small disabled={!words.trim()} title="Send to the AI (Enter). Shift+Enter begins a new line." onPress={send}>
                Send
              </Button>
            </div>
          ) : undefined
        }
        buttons={buttons}
      >
        <div className="ag-fill" />
        {/* The list holds the newest steps only: said where the older ones would begin */}
        {cut && (
          <p className="mut small" data-gk="history-cut">
            Older steps are not listed.
          </p>
        )}
        {entries.length === 0 && <p className="mut small">{project ? 'No changes yet.' : ''}</p>}
        {parts.map((part) => {
          const drawn = part.entries.map((entry) =>
            entry.moment ? (
              <MomentCard key={`moment-${entry.moment.id}`} moment={entry.moment} another={!!agent?.momentsOpen} />
            ) : entry.item ? (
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
              // By its place in what was said, which stays the same when a step is added to the list
              <Line key={`said-${entry.order - items.length}`} line={entry.line!} agent={agent!} lastOfStage={!!entry.lastOfStage} onBack={(one) => setBackTo(one.stage)} />
            ),
          );
          // A stage that is finished and approved is one line, and folds out to all of it
          const of = part.stage ? agent?.stages.find((one) => one.stage === part.stage) : null;
          if (of?.status !== 'done') return drawn;
          const open = unfolded.includes(part.key);
          return (
            <div key={part.key} className="ag-item" data-gk="stage-fold" data-stage={of.stage} data-open={open}>
              <Fold name={of.name} words={part.words} open={open} onToggle={() => setUnfolded((before) => (open ? before.filter((one) => one !== part.key) : [...before, part.key]))}>
                {drawn}
              </Fold>
            </div>
          );
        })}
        {trying && (
          <div className="ag-item" data-gk="moment" data-id="" data-state="trying" data-bar={trying.bar}>
            <Moment state="trying" where={momentWhere(trying)} words={momentTrying(trying)} />
          </div>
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
            {/* No sound output: where another is chosen */}
            {engine?.deviceProblem && (
              <div className="ag-options">
                <Button small icon="settings" onPress={() => store.act({ do: 'settings' })}>
                  Choose an output
                </Button>
              </div>
            )}
          </Say>
        )}
      </Agent>
      {askedBack && agent && <AskBack stage={askedBack} agent={agent} onClose={() => setBackTo(null)} />}
    </>
  );
}
