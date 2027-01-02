// The page the app starts on: bring an Ableton project or a folder of recordings, or open a project that was open
// before. Drawn as "welcome" in docs/identity.html. Where a thing is on the disk is asked by the main process with
// the system's own dialog: a press here only says which dialog.
import { Action, Button, Drop, Icon, Lab, Note, Num, Page, Space, Table } from '../../../../../packages/design/src/index.ts';
import type { FlowView } from '../bridge.ts';
import { theStore } from '../use-store.ts';
import { opened } from './words.ts';

const FROM = { ableton: 'Ableton project', files: 'Audio files' } as const;

/**
 * In place of the page below when a project was asked for from outside the window (the app was started on it, or
 * its file was double-clicked): the moment until the project is there. No way to start a song is offered that the
 * project would then take away.
 */
export function Opening({ name }: { name: string }) {
  return (
    <Page bar={<Space />}>
      <section className="pg-opening" data-gk="opening" role="status">
        {/* The mark's three squares in a row, the late one on its way: the design's sign for "on its way" */}
        <svg className="pg-opening-art" width="76" height="20" viewBox="0 0 38 10" aria-hidden="true" shapeRendering="crispEdges">
          <rect x="0" y="1" width="8" height="8" />
          <rect x="13" y="1" width="8" height="8" />
          <rect className="gk-late is-late" x="26" y="1" width="8" height="8" />
        </svg>
        <h1 className="w-h1" title={name}>
          {name}
        </h1>
        <p className="mut">Opening the project</p>
      </section>
    </Page>
  );
}

export function Welcome({ flow, over }: { flow: FlowView; over: boolean }) {
  const act = theStore().act;
  return (
    <Page
      kind="welcome"
      bar={
        <>
          <Space />
          {flow.open && (
            <Button icon="arrow-left" onPress={() => act({ do: 'back' })}>
              {`Back to ${flow.open}`}
            </Button>
          )}
          <Button icon="settings" title="Settings" onPress={() => act({ do: 'settings' })} />
        </>
      }
      foot={<Lab>{'Groovekeeper 0.1 \u00b7 AGPL-3.0'}</Lab>}
    >
      <section className="w-col">
        <h1 className="w-h1">Start a song</h1>
        <p className="w-lead">Bring an Ableton project or your recordings. You say what the song should become; the AI prepares, arranges, mixes and masters it, and shows every step.</p>
        <div className="w-stack">
          <Action icon="folder-open" title="Open an Ableton project" onPress={() => act({ do: 'pick-set' })}>
            Pick the project folder. Nothing in it is changed: what is needed is copied.
          </Action>
          <Action icon="file-audio" title="Start from audio files" onPress={() => act({ do: 'pick-files' })}>
            WAV, AIFF, FLAC, MP3 or Ogg. Folders and file names become parts and variants.
          </Action>
          <Drop over={over}>Or drop a folder or files anywhere in this window</Drop>
        </div>
      </section>
      <section className="w-col" data-gk="recent">
        <h2 className="w-h2">Recent</h2>
        {flow.recent.length ? (
          <Table
            head={['Project', 'From', 'Opened', '']}
            columns="minmax(0,1.3fr) minmax(0,1fr) 96px 14px"
            rows={flow.recent.map((one, index) => ({
              // (the last cell: a row opens its project when it is pressed, and looks it)
              cells: [<b>{one.name}</b>, one.from ? FROM[one.from] : '', <Num>{opened(one.opened)}</Num>, <Icon name="chevron-right" size={14} />],
              onPress: () => act({ do: 'open-recent', index }),
              // A long name is cut where its column ends: whole here. (Where the project is on the disk is not the
              // page's to know.)
              title: one.name,
            }))}
          />
        ) : (
          <p className="mut">Projects you open will be listed here.</p>
        )}
        <div className="w-row">
          <Button icon="folder-open" onPress={() => act({ do: 'open-project' })}>
            Open a Groovekeeper project
          </Button>
        </div>
        <Space />
        <Note icon="lock">
          <b>Audio never leaves this computer.</b> Only the brief, names, the project{'\u2019'}s structure and measurements go to the model, and pictures of a plugin{'\u2019'}s window, if you allow them in Settings.
        </Note>
      </section>
    </Page>
  );
}
