// The export: the whole mix as one WAV file. Drawn as "export" in docs/identity.html, of which this is the part the
// engine can do today: stems, FLAC and the measured master come later, and are not shown as if they were there.
import { Button, Check, Field, Input, Lab, Link, Note, Num, Page, Progress, Segments, Space, Table, Task } from '../../../../../packages/design/src/index.ts';
import type { Screen } from '../../flow-view.ts';
import { theStore } from '../use-store.ts';
import { clock, wavSize } from './words.ts';

const DEPTHS = [['16 bit', 16], ['24 bit', 24], ['32 bit float', 32]] as const;

export function Export({ screen }: { screen: Extract<Screen, { at: 'export' }> }) {
  const act = theStore().act;
  const running = screen.state === 'running';
  const size = wavSize(screen.seconds, screen.sampleRate, screen.bitDepth);
  const rate = `${screen.sampleRate / 1000} kHz`;
  return (
    <Page
      kind="side"
      // (Escape closes the page as its cross does: not while the file is being written)
      onClose={running ? undefined : () => act({ do: 'export-cancel' })}
      bar={
        <>
          <span className="w-title">{screen.name}</span>
          <Lab>Export</Lab>
          <Space />
          <Button icon="x" title="Close" disabled={running} onPress={() => act({ do: 'export-cancel' })} />
        </>
      }
      foot={
        <>
          <Button onPress={() => act({ do: 'export-cancel' })}>{running ? 'Cancel' : 'Close'}</Button>
          <Space />
          <span className="mut small">{size}</span>
          <Button kind="primary" icon="download" disabled={running} onPress={() => act({ do: 'export-run' })}>
            Export 1 file
          </Button>
        </>
      }
    >
      <section className="w-col">
        <h1 className="w-h1">Export</h1>
        <div className="w-form">
          <Field label="What">
            <div className="w-row">
              {/* Always part of it, and shown as what cannot be switched: there is nothing else to export yet */}
              <Check on disabled>
                Stereo master
              </Check>
              <span className="mut small">Stems come later.</span>
            </div>
          </Field>
          <Field label="Format">
            <div className="w-row">
              <Segments items={DEPTHS.map(([words]) => words)} on={DEPTHS.find(([, bits]) => bits === screen.bitDepth)![0]} disabled={running} onChange={(words) => act({ do: 'bit-depth', bits: DEPTHS.find(([name]) => name === words)![1] })} />
              <span className="mut small">{`WAV \u00b7 ${rate}, the project\u2019s rate`}</span>
            </div>
          </Field>
          <Field label="Folder">
            <div className="w-row">
              <Input value={screen.folder ?? ''} placeholder={'The project\u2019s own folder of exports'} icon="folder-open" kind="num" label="Folder" />
              <Button disabled={running} onPress={() => act({ do: 'export-folder' })}>
                Browse
              </Button>
            </div>
          </Field>
        </div>
        <h2 className="w-h2">1 file</h2>
        <Table
          head={['File', 'Holds', 'Length', 'Size']}
          columns="minmax(0,1.5fr) minmax(0,1.2fr) 70px 70px"
          rows={[{ cells: [<b className="num">{`${screen.name} - master.wav`}</b>, 'The whole mix', <Num>{clock(screen.seconds)}</Num>, <Num>{size}</Num>] }]}
        />
        <div className="w-tasks" data-gk="export-state" data-state={screen.state}>
          {running && (
            <Task state="doing" title="Writing the file">
              <Progress done={Math.round(screen.progress * 20)} total={20} />
            </Task>
          )}
          {screen.state === 'done' && (
            <Task state="done" title="Written" note={screen.file ?? undefined}>
              {screen.file && (
                <span data-gk="export-show">
                  <Link onPress={() => act({ do: 'export-show' })}>Show folder</Link>
                </span>
              )}
            </Task>
          )}
          {screen.state === 'failed' && <Task state="failed" title="The export did not go through" note={screen.message ?? undefined} />}
          {screen.state !== 'failed' && screen.message && <Task state="problem" title="The engine says" note={screen.message} />}
        </div>
      </section>
      <aside className="w-side">
        <h2 className="w-h2">What is in the file</h2>
        <Note icon="info">The file starts at bar 1 and is as long as the song. A file of the same name that is there already is kept: the new one gets a number.</Note>
        <Note icon="headphones">Solo and mute are for listening. They are not part of the export.</Note>
      </aside>
    </Page>
  );
}
