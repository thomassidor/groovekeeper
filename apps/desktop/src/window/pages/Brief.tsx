// The brief: what the song should become, in the user's words, and how the AI is to go about it. Drawn as "brief"
// in docs/identity.html.
//
// It lies over the main window and is the window's own: the brief itself is the project's (project.setBrief),
// the rest is told to the main process, which keeps it with the project's runs.
import { useEffect, useRef, useState } from 'react';
import { Button, Choice, Field, Input, Lab, Note, Page, Segments, Space, Switch, Tag } from '../../../../../packages/design/src/index.ts';
import type { AgentView } from '../../agent-view.ts';
import { theStore, useStore } from '../use-store.ts';
import { Pick } from './Pick.tsx';

const minus = (value: number): string => String(value).replace('-', '\u2212');

// How much the AI may add in Arrange beyond putting the song in order: the pick, its name, what it means where the
// AI makes the arrangement, and what it means where the arrangement is kept (the moments are then all Arrange does)
const FLAIRS: ReadonlyArray<readonly [AgentView['flair'], string, string, string]> = [
  ['none', 'None', 'Nothing is added. A section that comes back may be a copy.', 'Nothing is added: only Prepare, Mix and Master run.'],
  ['little', 'A little', 'Up to three small moves where the song changes most. A section that comes back differs in one thing.', 'Arrange adds up to three small moves where the song changes most, and nothing else.'],
  ['plenty', 'Plenty', 'A move at each change of section where one helps. Sections that come back differ more, and a breakdown may be built.', 'Arrange adds a move at each change of section where one helps, and nothing else.'],
];
const targetWords = (target: { name: string; lufs: number; ceilingDb: number }): string => `${target.name} \u00b7 ${minus(target.lufs)} LUFS, ${minus(target.ceilingDb)} dBTP`;

// What the run will go on, and whether that is there to go on
function ClaudeTag({ agent }: { agent: AgentView }) {
  if (agent.scripted) return <Tag>A scripted model</Tag>;
  if (agent.runsOn.use === 'api') return agent.runsOn.hasKey ? <Tag kind="ok">{'API key \u00b7 saved'}</Tag> : <Tag kind="warn">{'API key \u00b7 none saved'}</Tag>;
  switch (agent.claude.state) {
    case 'ready':
      return <Tag kind="ok">{'Claude Code \u00b7 signed in'}</Tag>;
    case 'signed-out':
      return <Tag kind="warn">{'Claude Code \u00b7 not signed in'}</Tag>;
    case 'missing':
      return <Tag kind="warn">{'Claude Code \u00b7 not found'}</Tag>;
    default:
      return <Tag>{'Claude Code \u00b7 checking'}</Tag>;
  }
}

export function Brief({ agent }: { agent: AgentView }) {
  const store = theStore();
  const project = useStore((view) => view.project);
  const [brief, setBrief] = useState(project?.brief ?? '');
  const [edits, setEdits] = useState(String(agent.limits.edits));
  const [turns, setTurns] = useState(String(agent.limits.turns));
  const [lufs, setLufs] = useState(String(agent.target.lufs));
  const [ceiling, setCeiling] = useState(String(agent.target.ceilingDb));
  const custom = agent.target.name === 'Custom';

  // Whether Claude Code is there is looked up when this page opens: it is here that the user decides to use it.
  // Not when the run goes on an API key: Claude Code is not asked for then.
  const onClaude = !agent.scripted && agent.runsOn.use === 'claude-code';
  useEffect(() => {
    if (onClaude && agent.claude.state === 'unknown') store.agentAct({ do: 'check-claude' });
  }, [onClaude, agent.claude.state, store]);

  // A number as it was typed, if it is one that can be kept (the main process takes the same ranges)
  const whole = (text: string, least: number, most: number): number | undefined => (/^\d{1,3}$/.test(text.trim()) && Number(text) >= least && Number(text) <= most ? Number(text) : undefined);
  const real = (text: string, least: number, most: number): number | undefined => {
    const value = /^[-\u2212]?\d+(\.\d+)?$/.test(text.trim()) ? Number(text.trim().replace('\u2212', '-')) : NaN;
    return value >= least && value <= most ? value : undefined;
  };
  const typed = { edits: whole(edits, 1, 200), turns: whole(turns, 5, 400), lufs: real(lufs, -30, -5), ceilingDb: real(ceiling, -6, 0) };
  const wrong = typed.edits === undefined || typed.turns === undefined || (custom && (typed.lufs === undefined || typed.ceilingDb === undefined));

  // What was typed is kept as it is left: the brief in the project, the numbers with the runs. A number that is
  // not one is not kept: its field says so. false: the engine did not take the brief, and says why.
  const keep = async (): Promise<boolean> => {
    if (project && brief.trim() !== project.brief && !(await store.command('project.setBrief', { brief: brief.trim() })).ok) return false;
    store.agentAct({ do: 'configure', edits: typed.edits, turns: typed.turns, ...(custom ? { target: 'Custom', lufs: typed.lufs, ceilingDb: typed.ceilingDb } : {}) });
    return true;
  };
  // One leaving at a time, and the page stays when the brief was not taken: what was typed is still there
  const leaving = useRef(false);
  const leave = (then?: () => void): void => {
    if (leaving.current) return;
    leaving.current = true;
    void keep()
      .then((kept) => {
        if (!kept) return void (leaving.current = false);
        then?.();
        store.brief(false);
      })
      .catch(() => void (leaving.current = false));
  };
  const close = (): void => leave();
  const start = (): void => leave(() => store.agentAct({ do: 'start' }));
  // Taken away from outside (the menu opened another page): what was typed is kept all the same
  const last = useRef(keep);
  last.current = keep;
  useEffect(
    () => () => {
      if (!leaving.current) void last.current().catch(() => undefined);
    },
    [],
  );
  const pick = (name: string): void => {
    if (name === 'Custom') store.agentAct({ do: 'configure', target: 'Custom', lufs: typed.lufs ?? agent.target.lufs, ceilingDb: typed.ceilingDb ?? agent.target.ceilingDb });
    else store.agentAct({ do: 'configure', target: name });
  };

  // What the run would go on is not there: Claude Code, or the API key that was chosen in its place
  const noKey = !agent.scripted && agent.runsOn.use === 'api' && !agent.runsOn.hasKey;
  const noClaude = onClaude && (agent.claude.state === 'missing' || agent.claude.state === 'signed-out');
  const notReady = noClaude || noKey;
  const first = agent.stages.find((one) => one.status !== 'skipped');
  const tracks = project?.tracks.filter((track) => track.kind !== 'master') ?? [];
  return (
    <Page
      kind="side"
      onClose={close}
      bar={
        <>
          <span className="w-title">{project?.name ?? ''}</span>
          <Lab>Brief</Lab>
          <Space />
          <ClaudeTag agent={agent} />
          <Button icon="x" title="Close" onPress={close} />
        </>
      }
      foot={
        <>
          <Button icon="arrow-left" onPress={close}>
            Back
          </Button>
          <Space />
          <span className="mut small">
            {agent.scripted ? 'A scripted model answers: nothing is sent anywhere.' : agent.runsOn.use === 'api' ? 'Uses your API key. Anthropic bills what is used.' : 'Uses your Claude plan. Turns and tokens are shown as it works.'}
          </span>
          {!agent.started && first && (
            <Button kind="primary" icon="play" disabled={notReady || wrong} title={wrong && !notReady ? 'A number on this page cannot be used' : undefined} onPress={start}>
              {`Start with ${first.name}`}
            </Button>
          )}
        </>
      }
    >
      <section className="w-col">
        <h1 className="w-h1">What should it become?</h1>
        <Field label="Brief" help="A sentence is enough. You can say more at any stage.">
          <div className="w-brief" data-gk="brief-text">
            <Input kind="area" value={brief} placeholder="Warm indie rock, about 3:30, vocals up front." label="Brief" onChange={(text) => setBrief(text.slice(0, 4000))} />
          </div>
        </Field>
        <h2 className="w-h2">How much do you want to decide?</h2>
        <div className="w-pair" role="radiogroup">
          <Choice title="Staged" tag="Usual" on={agent.mode === 'staged'} onPress={() => store.agentAct({ do: 'configure', mode: 'staged' })}>
            The AI stops after each stage. You approve, say what to change, or go back.
          </Choice>
          <Choice title="Just finish it" on={agent.mode === 'finish'} onPress={() => store.agentAct({ do: 'configure', mode: 'finish' })}>
            All stages run without stopping. Each still leaves a checkpoint to return to.
          </Choice>
        </div>
        <h2 className="w-h2">The arrangement</h2>
        <div className="w-trio" role="radiogroup" data-gk="arrangement">
          <Choice title="Keep it" on={agent.arrangement === 'keep'} disabled={!agent.arrangementOpen} onPress={() => store.agentAct({ do: 'configure', arrangement: 'keep' })}>
            Sections and variants stay as they are.
          </Choice>
          <Choice title="Improve it" on={agent.arrangement === 'improve'} disabled={!agent.arrangementOpen} onPress={() => store.agentAct({ do: 'configure', arrangement: 'improve' })}>
            The AI may change sections and swap variants.
          </Choice>
          <Choice title="Build a new one" on={agent.arrangement === 'new'} disabled={!agent.arrangementOpen} onPress={() => store.agentAct({ do: 'configure', arrangement: 'new' })}>
            The AI chooses from everything that was recorded.
          </Choice>
        </div>
        <div className="w-flair" data-gk="flair" data-flair={agent.flair}>
          <Lab>Flair</Lab>
          <Segments items={FLAIRS.map(([, name]) => name)} on={FLAIRS.find(([flair]) => flair === agent.flair)![1]} disabled={!agent.arrangementOpen} onChange={(name) => store.agentAct({ do: 'configure', flair: FLAIRS.find(([, one]) => one === name)![0] })} />
          <span className="c-help">{FLAIRS.find(([flair]) => flair === agent.flair)![agent.arrangement === 'keep' ? 3 : 2]}</span>
        </div>
        {noClaude && (
          <Note icon="triangle-alert" kind="warn">
            {/* The note has no title to say what is wrong, as the banner in the AI's panel has */}
            {agent.claude.state === 'missing' ? 'Claude Code was not found. ' : ''}
            {agent.claude.hint ?? ''}{' '}
            <Button icon="refresh-cw" onPress={() => store.agentAct({ do: 'check-claude' })}>
              Check again
            </Button>
          </Note>
        )}
        {noKey && (
          <Note icon="triangle-alert" kind="warn">
            <span data-gk="no-key">The AI is set to run on an API key, but none is saved. Add one in Settings, or switch to Claude Code.</span>{' '}
            <Button icon="settings" onPress={() => leave(() => store.act({ do: 'settings' }))}>
              Settings
            </Button>
          </Note>
        )}
      </section>
      <aside className="w-side pg-scroll">
        <Field label="Master for">
          <Pick label="Master for" name="master-for" value={agent.target.name} choices={[...agent.targets.map((one): [string, string] => [one.name, targetWords(one)]), ['Custom', custom ? targetWords(agent.target) : 'Custom']]} onPick={pick} />
        </Field>
        {custom && (
          <div className="w-pair">
            <Field label="Loudness" error={typed.lufs === undefined ? 'From \u221230 to \u22125.' : undefined}>
              <Input kind="num" value={lufs} unit="LUFS" label="Loudness" error={typed.lufs === undefined} onChange={setLufs} />
            </Field>
            <Field label="Ceiling" error={typed.ceilingDb === undefined ? 'From \u22126 to 0.' : undefined}>
              <Input kind="num" value={ceiling} unit="dBTP" label="Ceiling" error={typed.ceilingDb === undefined} onChange={setCeiling} />
            </Field>
          </div>
        )}
        <div className="w-pair">
          <Field label="Edits per stage" help="The stage pauses after this many edits." error={typed.edits === undefined ? 'A whole number, 1 to 200.' : undefined}>
            <Input kind="num" value={edits} label="Edits per stage" error={typed.edits === undefined} onChange={setEdits} />
          </Field>
          <Field label="Turns per stage" help="A turn is one answer from the AI." error={typed.turns === undefined ? 'A whole number, 5 to 400.' : undefined}>
            <Input kind="num" value={turns} label="Turns per stage" error={typed.turns === undefined} onChange={setTurns} />
          </Field>
        </div>
        <Field label="Leave as is" help="The AI cannot change these tracks. You can switch any track later, in the timeline.">
          <div className="w-locks" data-gk="locks">
            {tracks.map((track) => (
              <Switch key={track.id} on={track.locked} onChange={(locked) => void store.command('track.setLocked', { trackId: track.id, locked })}>
                {track.name}
              </Switch>
            ))}
          </div>
        </Field>
        <Space />
        <Note icon="lock">{'Audio never leaves this computer. Only the brief, names, the project\u2019s structure and measurements go to the model, and pictures of a plugin\u2019s window, if you allow them in Settings. The project\u2019s runs folder shows exactly what was sent.'}</Note>
      </aside>
    </Page>
  );
}
