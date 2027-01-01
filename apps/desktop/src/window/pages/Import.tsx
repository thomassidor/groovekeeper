// The pages between picking something and having a project: the table to check a folder of recordings, what a Live
// Set needs before it is brought in, the import as it runs, and the report of what came of it. Drawn as "importing",
// "check" and "report" in docs/identity.html.
import { useEffect, useState, type ReactNode } from 'react';
import {
  Button, Choice, Field, Icon, Input, Note, Num, Page, Progress, ReportList, Space, Steps, Table, Tag, Task,
} from '../../../../../packages/design/src/index.ts';
import type { FlowView } from '../bridge.ts';
import type { Screen, TaskView } from '../../flow-view.ts';
import { roleColour } from '../../../../../packages/design/src/track-colour.ts';
import { theStore } from '../use-store.ts';
import { Pick } from './Pick.tsx';
import { reportLines, roleWord } from './words.ts';

type At<K extends Screen['at']> = Extract<Screen, { at: K }>;

// The steps as they are drawn. The brief and the run come with the AI.
const flowSteps = (on: number): ReactNode => <Steps items={['Open', 'Check', 'Brief', 'Run']} on={on} />;
const LEFT_OUT = 'left out';
const READ_ONLY = 'The original project is only read. The audio is copied into a new project folder.';

function Tasks({ tasks }: { tasks: TaskView[] }) {
  return (
    <div className="w-tasks" data-gk="tasks">
      {tasks.map((task, i) => (
        <Task key={i} state={task.state} title={task.title} note={task.note || undefined}>
          {task.state === 'doing' && task.of ? <Progress done={Math.round(((task.done ?? 0) / task.of) * 20)} total={20} /> : undefined}
        </Task>
      ))}
    </div>
  );
}

/** A folder of recordings, as parts: each with what it is in the song. Nothing is brought in before this is right. */
export function CheckFiles({ screen, flow }: { screen: At<'files'>; flow: FlowView }) {
  const act = theStore().act;
  const unknown = screen.rows.filter((row) => row.role === 'unknown').length;
  const [tempo, setTempo] = useState(String(screen.bpm));
  useEffect(() => setTempo((typed) => (Number(typed) === screen.bpm ? typed : String(screen.bpm))), [screen.bpm]);
  const typedTempo = (text: string): void => {
    setTempo(text);
    const bpm = Number(text.replace(',', '.'));
    if (text.trim() && bpm >= 20 && bpm <= 400) act({ do: 'tempo', bpm });
  };
  const tempoWrong = !(Number(tempo.replace(',', '.')) >= 20 && Number(tempo.replace(',', '.')) <= 400);
  const choices: Array<readonly [string, string]> = [...flow.roles.map((role) => [role, roleWord(role)] as const), [LEFT_OUT, 'Left out']];

  return (
    <Page
      kind="side"
      bar={
        <>
          {flowSteps(1)}
          <Space />
        </>
      }
      foot={
        <>
          <Button icon="arrow-left" onPress={() => act({ do: 'back' })}>
            Back
          </Button>
          <Space />
          {unknown > 0 && <Tag kind="warn">{unknown === 1 ? '1 part needs a role' : `${unknown} parts need a role`}</Tag>}
          <Button kind="primary" icon="arrow-right" disabled={unknown > 0 || tempoWrong} onPress={() => act({ do: 'import' })}>
            Import
          </Button>
        </>
      }
    >
      <section className="w-col pg-scroll">
        <div className="w-headrow">
          <h1 className="w-h1">Check what was found</h1>
          <span className="mut">Correct anything that is wrong. The AI works from this table.</span>
        </div>
        <Table
          head={['Part', 'Role', 'Variants', 'From', 'Note']}
          columns="minmax(0,1fr) 170px 170px minmax(0,1fr) 216px"
          rows={screen.rows.map((row, i) => ({
            state: row.role === LEFT_OUT ? ('off' as const) : row.role === 'unknown' ? ('selected' as const) : undefined,
            cells: [
              <>
                <i className={`sw tk-${row.role === LEFT_OUT ? 'neutral' : (roleColour(row.role) ?? 'neutral')}`} />
                <b>{row.part}</b>
              </>,
              <Pick label={`Role of ${row.part}`} name="role" value={row.role} choices={choices} placeholder="Choose a role" error={row.role === 'unknown'} onPick={(role) => act({ do: 'role', row: i, role })} />,
              row.recordings === 1 ? (
                <Num>1</Num>
              ) : (
                <>
                  <Num>{String(row.recordings)}</Num>
                  <span className="mut">{`${row.first} used`}</span>
                </>
              ),
              row.from,
              row.role === 'unknown' ? <Tag kind="warn">Unclear name</Tag> : row.sets.length ? <Tag icon="list-checks">{`Set: ${row.sets.join(', ')}`}</Tag> : '',
            ],
          }))}
        />
      </section>
      <aside className="w-side">
        <Field label="Project">
          <b>{screen.name}</b>
        </Field>
        <Field label="Tempo" help="Audio files do not say their tempo. Set it if you know it: bars are counted from it." error={tempoWrong ? 'Enter a tempo from 20 to 400 bpm.' : undefined}>
          <Input kind="num" value={tempo} unit="bpm" label="Tempo" error={tempoWrong || undefined} onChange={typedTempo} />
        </Field>
        <Field label="From">
          <span className="mut num small pg-path">{screen.folder}</span>
        </Field>
        {screen.skipped > 0 && (
          <Field label="Not audio">
            <span className="mut small">{`${screen.skipped === 1 ? '1 file' : `${screen.skipped} files`}. The import report lists ${screen.skipped === 1 ? 'it' : 'them'}.`}</span>
          </Field>
        )}
        <Space />
        <Note icon="lock">The folder is only read. The audio is copied into a new project folder.</Note>
      </aside>
    </Page>
  );
}

/** A Live Set that was read: what it holds, what only plays inside Live, and which samples were not found. */
export function OpenSet({ screen }: { screen: At<'set'> }) {
  const act = theStore().act;
  const waits = screen.needs.length > 0 && screen.withStems && !screen.stemsFolder;
  const left = screen.needs.filter((need) => !need.found || !screen.withStems).map((need) => need.track);
  return (
    <Page
      bar={
        <>
          {flowSteps(1)}
          <Space />
        </>
      }
      foot={
        <>
          <Button icon="arrow-left" onPress={() => act({ do: 'back' })}>
            Back
          </Button>
          <Space />
          {waits && <span className="mut small">Pick the folder of exported tracks, or continue without them</span>}
          <Button kind="primary" icon="arrow-right" disabled={waits} onPress={() => act({ do: 'import' })}>
            Import
          </Button>
        </>
      }
    >
      <section className="w-col is-narrow">
        {/* Nothing is copied yet: the Set was read, and this is what was found. "Import" begins it. */}
        <h1 className="w-h1">{`Check ${screen.name}`}</h1>
        <p className="mut num small pg-path">{screen.file}</p>
        <Tasks tasks={screen.tasks} />
        <Space />
        <Note icon="lock">{READ_ONLY}</Note>
      </section>
      <section className="w-col pg-scroll">
        {screen.sets.length > 1 && (
          <Field label="Set" help={`The folder holds ${screen.sets.length} Sets. The one saved last was read first.`}>
            <Pick label="Set" name="set" value={String(screen.chosen)} choices={screen.sets.map((name, i) => [String(i), name] as const)} onPick={(index) => act({ do: 'choose-set', index: Number(index) })} />
          </Field>
        )}
        {screen.needs.length > 0 ? (
          <>
            <h2 className="w-h2">{screen.needs.length === 1 ? '1 track needs to become audio' : `${screen.needs.length} tracks need to become audio`}</h2>
            <p className="mut">
              MIDI and Ableton{'\u2019'}s own instruments only play inside Live. In Live, use <b>Freeze</b> and then <b>Flatten</b> on each track, or export the tracks as audio files.
            </p>
            <Table
              head={['Track in the Set', 'Why', 'Audio found']}
              columns="minmax(0,1fr) minmax(0,1.2fr) minmax(0,1.2fr)"
              rows={screen.needs.map((need) => ({
                cells: [<b>{need.track}</b>, need.why, need.found && screen.withStems ? <Tag kind="ok">{need.found}</Tag> : <Tag kind="warn">{screen.stemsFolder && screen.withStems ? 'No file with this name' : 'No file yet'}</Tag>],
              }))}
            />
            <div className="w-stack" role="radiogroup">
              <Choice title="Set plus stems" on={screen.withStems} tag="Recommended" onPress={() => act({ do: 'stems', with: true })}>
                {'Pick a folder of tracks exported from Live. They are matched to the Set\u2019s tracks by name. Tempo, sections and structure still come from the Set.'}
              </Choice>
              <div className="w-indent">
                <Field label="Folder of exported tracks" help={screen.stemsNote || undefined}>
                  <div className="w-row">
                    <Input value={screen.stemsFolder ?? ''} placeholder="No folder picked" icon="folder-open" kind="num" label="Folder of exported tracks" />
                    <Button onPress={() => act({ do: 'pick-stems' })}>Browse</Button>
                  </div>
                </Field>
              </div>
              <Choice title="Continue without them" on={!screen.withStems} onPress={() => act({ do: 'stems', with: false })}>
                {`${screen.needs.map((need) => need.track).join(' and ')} ${screen.needs.length === 1 ? 'is' : 'are'} left out. The import report will say so.`}
              </Choice>
            </div>
          </>
        ) : (
          <>
            <h2 className="w-h2">Nothing to choose</h2>
            <p className="mut">Every track in the Set is audio.</p>
          </>
        )}
        {screen.notFoundCount > 0 && (
          <>
            <h2 className="w-h2">{screen.notFoundCount === 1 ? '1 sample was not found' : `${screen.notFoundCount} samples were not found`}</h2>
            {screen.notFound.map((sample, i) => (
              <div className="w-rowbox" key={i}>
                <Icon name="file-audio" size={16} />
                <div>
                  <b className="num">{sample.name}</b>
                  <p className="mut small">{sample.why}</p>
                </div>
              </div>
            ))}
            {screen.notFoundCount > screen.notFound.length && <p className="mut small">{`And ${screen.notFoundCount - screen.notFound.length} more.`}</p>}
            <div className="w-row">
              <Button onPress={() => act({ do: 'approve-folder' })}>Pick a folder</Button>
              <span className="mut small">Samples still missing are left out and listed in the import report.</span>
            </div>
          </>
        )}
        {left.length === 0 && screen.notFoundCount === 0 && screen.needs.length > 0 && <p className="mut small">Every track has its audio.</p>}
      </section>
    </Page>
  );
}

/** An import as it runs. If it stops on the way, why, and where what it made up to then is. */
export function Working({ screen }: { screen: At<'working'> }) {
  const act = theStore().act;
  return (
    <Page
      bar={
        <>
          {flowSteps(0)}
          <Space />
        </>
      }
      foot={
        screen.failed ? (
          <>
            <Button icon="arrow-left" onPress={() => act({ do: 'back' })}>
              Back
            </Button>
            <Space />
          </>
        ) : (
          <>
            {/* Nothing more is sent to the engine. What it is at it ends: until then the button says that it was pressed */}
            <Button disabled={screen.stopping} onPress={() => act({ do: 'import-cancel' })}>
              {screen.stopping ? 'Stopping' : 'Cancel'}
            </Button>
            <Space />
            <span className="mut small">A large project takes a while</span>
          </>
        )
      }
    >
      <section className="w-col is-narrow">
        <h1 className="w-h1">{`Importing ${screen.name}`}</h1>
        <p className="mut num small pg-path">{screen.from}</p>
        <Tasks tasks={screen.tasks} />
        <Space />
        <Note icon="lock">{READ_ONLY}</Note>
      </section>
      <section className="w-col">
        {screen.failed && (
          <>
            <h2 className="w-h2">The import stopped</h2>
            <p data-gk="failed">{screen.failed}</p>
          </>
        )}
      </section>
    </Page>
  );
}

/** What an import carried over, what it changed on the way and what it left out. */
export function Report({ screen }: { screen: At<'report'> }) {
  const act = theStore().act;
  const { kept, changed, out } = reportLines(screen.report);
  return (
    <Page
      kind="report"
      bar={
        <>
          {screen.fresh ? flowSteps(1) : <span className="w-title">{screen.name}</span>}
          <Space />
        </>
      }
      foot={
        <>
          <span className="mut small">{'Saved with the project. See it again under File > Import report.'}</span>
          <Space />
          <Button kind="primary" icon="arrow-right" onPress={() => act({ do: screen.fresh ? 'continue' : 'back' })}>
            {screen.fresh ? 'Open the project' : 'Back to the project'}
          </Button>
        </>
      }
    >
      <div className="w-headrow is-full">
        <h1 className="w-h1">Import report</h1>
        <span className="mut">{[screen.name, screen.about].filter(Boolean).join(' \u00b7 ')}</span>
      </div>
      <ReportList kind="kept" title="Carried over" items={kept} />
      <ReportList kind="changed" title="Changed" items={changed} />
      <ReportList kind="out" title="Left out" items={out} />
    </Page>
  );
}
