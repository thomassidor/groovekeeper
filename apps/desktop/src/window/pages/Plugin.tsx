// One plugin of the user's, opened from the settings: what listening found of each of its settings, the user's own
// words on them, and which of them the AI is shown and may set.
//
// DRAWN, NOT BUILT. This page is a proposal for the owner to look at (SPEC: a new screen is drawn and approved before
// it is built). The app never shows it: only a test does, with made-up content, to take its picture. What is pressed
// or typed here goes nowhere yet.
import { Button, Field, Input, Lab, Note, Page, Space, Switch, Table, Tag, type TableRow } from '../../../../../packages/design/src/index.ts';
import type { PluginSetting, Screen } from '../../flow-view.ts';
import { theStore } from '../use-store.ts';
import { heardLine, listenedLine } from './words.ts';

export function Plugin({ screen }: { screen: Extract<Screen, { at: 'plugin' }> }) {
  const act = theStore().act;
  const plugin = screen.plugin;
  const back = (): void => void act({ do: 'plugin-close' });

  const row = (setting: PluginSetting, index: number): TableRow => ({
    state: setting.matters ? undefined : 'off',
    cells: [
      <span className="w-two">
        <b>{setting.name}</b>
        <span className="mut small">{`${setting.from} to ${setting.to}`}</span>
      </span>,
      <span className={setting.heard ? 'small pg-whole' : 'mut small pg-whole'}>{setting.heard ?? (plugin.learned ? 'Nothing heard from it alone' : 'Not listened to')}</span>,
      <Input value={setting.words} placeholder="Your words on it" label={`Your words on ${setting.name}`} onChange={(words) => act({ do: 'plugin-words', setting: index, words })} />,
      <Switch on={setting.matters} title={`The AI is shown ${setting.name} and may set it`} onChange={(on) => act({ do: 'plugin-matters', setting: index, on })} />,
    ],
  });

  return (
    <Page
      kind="side"
      bar={
        <>
          <span className="w-title">{plugin.name}</span>
          <Lab>{plugin.maker}</Lab>
          <Space />
          <Button icon="x" title="Close" onPress={back} />
        </>
      }
      foot={
        <>
          <Button icon="arrow-left" onPress={back}>
            Settings
          </Button>
          <Space />
          <span className="mut small">What you change here is kept as you change it.</span>
        </>
      }
    >
      <section className="w-col">
        <h1 className="w-h1">What its settings do</h1>
        <Table head={['Setting', 'What was heard', 'Your words', 'The AI sets it']} columns="minmax(0,0.8fr) minmax(0,1.4fr) minmax(0,1.2fr) 112px" rows={plugin.settings.map(row)} />
        {plugin.more > 0 && (
          <div className="w-row">
            <Button icon="plus" onPress={() => act({ do: 'plugin-more' })}>
              {`Show ${plugin.more} more`}
            </Button>
            <span className="mut small">{`${plugin.more} more ${plugin.more === 1 ? 'setting is' : 'settings are'} switched off: the AI is not shown them.`}</span>
          </div>
        )}
      </section>
      <aside className="w-side">
        <div className="pg-stack">
          <Tag kind="ok">Ready</Tag>
          {plugin.learned ? (
            <>
              <span>{heardLine(plugin.learned.heard)}</span>
              <span className="mut small">{`Listened to: ${listenedLine(plugin.learned)}`}</span>
            </>
          ) : (
            <span className="mut small">Not listened to yet</span>
          )}
          <Button small icon="ear" onPress={() => act({ do: 'listen', row: plugin.row })}>
            {plugin.learned ? 'Listen again' : 'Listen'}
          </Button>
        </div>
        <div className="pg-stack">
          <Switch on={plugin.aiMayUse} title={`The AI may use ${plugin.name}`} onChange={(on) => act({ do: 'ai-may-use', row: plugin.row, on })}>
            The AI may use it
          </Switch>
          {plugin.aiMayUse && (
            <Switch on={plugin.aiMayLook} title={`The AI may see the window of ${plugin.name}. Pictures of it leave this computer with the AI.`} onChange={(on) => act({ do: 'ai-may-look', row: plugin.row, on })}>
              May see it
            </Switch>
          )}
        </div>
        <Field label="Your words on the plugin">
          <Input kind="area" value={plugin.words} placeholder="What it is, and what you use it for" onChange={(words) => act({ do: 'plugin-words', setting: null, words })} />
        </Field>
        <Space />
        <Note icon="info">{'The AI is told your words beside what was heard, and where they differ, yours count. Listening again keeps them.'}</Note>
      </aside>
    </Page>
  );
}
