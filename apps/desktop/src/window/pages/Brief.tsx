// The brief: what the song should become, in the user's words, and how the AI is to go about it. Drawn as "brief"
// in docs/identity.html.
//
// It lies over the main window and is the window's own: the brief itself is the project's (project.setBrief),
// the rest is told to the main process, which keeps it with the project's runs.
import { useEffect, useState } from 'react';
import { Button, Choice, Field, Input, Lab, Note, Page, Space, Switch, Tag } from '../../../../../packages/design/src/index.ts';
import type { AgentView } from '../../agent-view.ts';
import { theStore, useStore } from '../use-store.ts';
import { Pick } from './Pick.tsx';

const minus = (value: number): string => String(value).replace('-', '\u2212');
const targetWords = (target: { name: string; lufs: number; ceilingDb: number }): string => `${target.name} \u00b7 ${minus(target.lufs)} LUFS, ${minus(target.ceilingDb)} dBTP`;

function ClaudeTag({ agent }: { agent: AgentView }) {
  if (agent.scripted) return <Tag>A scripted model</Tag>;
  switch (agent.claude.state) {
    case 'ready':
      return <Tag kind="ok">{'Claude Code \u00b7 signed in'}</Tag>;
    case 'signed-out':
      return <Tag kind="warn">{'Claude Code \u00b7 not signed in'}</Tag>;
    case 'missing':
      return <Tag kind="warn">{'Claude Code \u00b7 not found'}</Tag>;
    default:
      return <Tag>{'Claude Code \u00b7 looking'}</Tag>;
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

  // Whether Claude Code is there is looked up when this page opens: it is here that the user decides to use it
  useEffect(() => {
    if (!agent.scripted && agent.claude.state === 'unknown') store.agentAct({ do: 'check-claude' });
  }, [agent.scripted, agent.claude.state, store]);

  const whole = (text: string): number | undefined => (/^\d{1,3}$/.test(text.trim()) ? Number(text) : undefined);
  const real = (text: string): number | undefined => (/^[-\u2212]?\d+(\.\d+)?$/.test(text.trim()) ? Number(text.trim().replace('\u2212', '-')) : undefined);
  // What was typed is kept as it is left: the brief in the project, the numbers with the runs
  const keep = async (): Promise<void> => {
    if (project && brief.trim() !== project.brief) await store.command('project.setBrief', { brief: brief.trim() });
    store.agentAct({ do: 'configure', edits: whole(edits), turns: whole(turns), ...(custom ? { target: 'Custom', lufs: real(lufs), ceilingDb: real(ceiling) } : {}) });
  };
  const close = (): void => void keep().then(() => store.brief(false));
  const start = (): void =>
    void keep().then(() => {
      store.agentAct({ do: 'start' });
      store.brief(false);
    });
  const pick = (name: string): void => {
    if (name === 'Custom') store.agentAct({ do: 'configure', target: 'Custom', lufs: real(lufs) ?? agent.target.lufs, ceilingDb: real(ceiling) ?? agent.target.ceilingDb });
    else store.agentAct({ do: 'configure', target: name });
  };

  const notReady = !agent.scripted && (agent.claude.state === 'missing' || agent.claude.state === 'signed-out');
  const first = agent.stages.find((one) => one.status !== 'skipped');
  const tracks = project?.tracks.filter((track) => track.kind !== 'master') ?? [];
  return (
    <Page
      kind="side"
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
          <span className="mut small">{agent.scripted ? 'A scripted model answers: nothing is sent anywhere.' : 'Uses your Claude plan. Turns and tokens are shown as it works.'}</span>
          {!agent.started && first && (
            <Button kind="primary" icon="play" disabled={notReady} onPress={start}>
              {`Start with ${first.name}`}
            </Button>
          )}
        </>
      }
    >
      <section className="w-col">
        <h1 className="w-h1">What should it become?</h1>
        <Field label="Brief" help="A sentence is enough. You can say more at any stage, in words.">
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
            No sections are moved and no variants are swapped. Only prepare, mix and master.
          </Choice>
          <Choice title="Improve it" on={agent.arrangement === 'improve'} disabled={!agent.arrangementOpen} onPress={() => store.agentAct({ do: 'configure', arrangement: 'improve' })}>
            The AI may change sections and swap variants.
          </Choice>
          <Choice title="Build a new one" on={agent.arrangement === 'new'} disabled={!agent.arrangementOpen} onPress={() => store.agentAct({ do: 'configure', arrangement: 'new' })}>
            Everything is treated as material to choose from.
          </Choice>
        </div>
        {notReady && (
          <Note icon="triangle-alert" kind="warn">
            {agent.claude.hint ?? ''}{' '}
            <Button icon="refresh-cw" onPress={() => store.agentAct({ do: 'check-claude' })}>
              Check again
            </Button>
          </Note>
        )}
      </section>
      <aside className="w-side">
        <Field label="Master for">
          <Pick label="Master for" name="master-for" value={agent.target.name} choices={[...agent.targets.map((one): [string, string] => [one.name, targetWords(one)]), ['Custom', custom ? targetWords(agent.target) : 'Custom']]} onPick={pick} />
        </Field>
        {custom && (
          <div className="w-pair">
            <Field label="Loudness">
              <Input kind="num" value={lufs} unit="LUFS" label="Loudness" onChange={setLufs} />
            </Field>
            <Field label="Ceiling">
              <Input kind="num" value={ceiling} unit="dBTP" label="Ceiling" onChange={setCeiling} />
            </Field>
          </div>
        )}
        <div className="w-pair">
          <Field label="Edits per stage">
            <Input kind="num" value={edits} label="Edits per stage" onChange={setEdits} />
          </Field>
          <Field label="Turns per stage">
            <Input kind="num" value={turns} label="Turns per stage" onChange={setTurns} />
          </Field>
        </div>
        <Field label="Leave as is" help="The AI cannot change a track that is left as is.">
          <div className="w-locks" data-gk="locks">
            {tracks.map((track) => (
              <Switch key={track.id} on={track.locked} onChange={(locked) => void store.command('track.setLocked', { trackId: track.id, locked })}>
                {track.name}
              </Switch>
            ))}
            <span className="mut small">Any track can be switched later, in the timeline.</span>
          </div>
        </Field>
        <Space />
        <Note icon="lock">{'Audio never leaves this computer. Only the brief, names, the project\u2019s structure and measurements go to the model, and pictures of a plugin\u2019s window, if you allow them in Settings. The project\u2019s runs folder shows exactly what was sent.'}</Note>
      </aside>
    </Page>
  );
}
