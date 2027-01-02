// One plugin of the user's, opened from its row in the settings: what listening found of each of its settings, the
// user's own words on them, and which of them the AI is shown and may set. The words are told to the AI beside what
// was heard.
import { useEffect, useRef, useState } from 'react';
import { Button, Field, Input, Lab, Note, Page, Progress, Space, Switch, Table, Tag, type TableRow } from '../../../../../packages/design/src/index.ts';
import type { PluginSetting, Screen } from '../../flow-view.ts';
import { theStore } from '../use-store.ts';
import { heardLine, listenedLine, listeningLine } from './words.ts';

/** How long after the last key typed words are kept. Leaving the field keeps them at once. */
const KEEP_AFTER_MS = 600;

/**
 * A field for the user's own words. What is typed is the page's own until it is kept: a moment after the last key,
 * and when the field is left. The main process is not asked to show every key back.
 */
function Words({ value, placeholder, label, area, most, onKeep }: { value: string; placeholder: string; label?: string; area?: boolean; most: number; onKeep: (words: string) => void }) {
  const [typed, setTyped] = useState(value);
  const kept = useRef(value);
  const later = useRef<number | null>(null);
  const keep = (words: string): void => {
    if (later.current !== null) window.clearTimeout(later.current);
    later.current = null;
    if (words === kept.current) return;
    kept.current = words;
    onKeep(words);
  };
  // Taken away while words wait to be kept (the menu opened another page): they are kept then, not dropped
  const latest = useRef({ typed: value, keep });
  latest.current.keep = keep;
  useEffect(
    () => () => {
      if (later.current !== null) latest.current.keep(latest.current.typed);
    },
    [],
  );
  const change = (words: string): void => {
    const now = words.slice(0, most);
    latest.current.typed = now;
    setTyped(now);
    if (later.current !== null) window.clearTimeout(later.current);
    later.current = window.setTimeout(() => keep(now), KEEP_AFTER_MS);
  };
  return (
    <span className="pg-words" onBlur={() => keep(typed)}>
      <Input kind={area ? 'area' : undefined} value={typed} placeholder={placeholder} label={label} onChange={change} />
    </span>
  );
}

export function Plugin({ screen }: { screen: Extract<Screen, { at: 'plugin' }> }) {
  const act = theStore().act;
  const plugin = screen.plugin;
  const back = (): void => void act({ do: 'plugin-close' });
  const now = plugin.listening;
  const going = now?.state === 'listening' || now?.state === 'waiting';

  const row = (setting: PluginSetting): TableRow => ({
    state: setting.matters ? undefined : 'off',
    cells: [
      <span className="w-two">
        <b>{setting.name}</b>
        <span className="mut small">{`${setting.from} to ${setting.to}`}</span>
      </span>,
      <span className={setting.heard ? 'small pg-whole' : 'mut small pg-whole'}>{setting.heard ?? (setting.listened ? 'No change heard on its own' : 'Not listened to')}</span>,
      // Its key is the setting: with more of them shown, a row is another setting's
      <Words key={setting.id} value={setting.words} placeholder="Your notes on it" label={`Your notes on ${setting.name}`} most={300} onKeep={(words) => act({ do: 'plugin-words', setting: setting.id, words, row: plugin.row })} />,
      <Switch on={setting.matters} title={`The AI is shown ${setting.name} and may set it`} onChange={(on) => act({ do: 'plugin-matters', setting: setting.id, on })} />,
    ],
  });

  return (
    <Page
      onClose={back}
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
          <span className="mut small">Changes here are saved as you make them.</span>
        </>
      }
    >
      <section className="w-col">
        <h1 className="w-h1">What its settings do</h1>
        <Table head={['Setting', 'What was heard', 'Your notes', 'The AI sets it']} columns="minmax(0,0.8fr) minmax(0,1.4fr) minmax(0,1.2fr) 112px" rows={plugin.settings.map(row)} />
        {plugin.more > 0 && (
          <div className="w-row">
            <Button icon="plus" onPress={() => act({ do: 'plugin-more' })}>
              {`Show ${plugin.more} more`}
            </Button>
            <span className="mut small" data-gk="more">{plugin.more === 1 ? '1 more setting is switched off. The AI does not see it.' : `${plugin.more} more settings are switched off. The AI does not see them.`}</span>
          </div>
        )}
      </section>
      <aside className="w-side">
        <div className="pg-stack" data-gk="listening" data-state={going ? now.state : now ? now.state : !plugin.learned ? 'none' : plugin.learned.stale ? 'stale' : 'learned'}>
          <Tag kind="ok">Ready</Tag>
          {going ? (
            <>
              {now.state === 'listening' && <Progress done={now.done} total={Math.max(now.of, 1)} />}
              <span className="mut small">{listeningLine(now)}</span>
            </>
          ) : (
            <>
              {plugin.learned ? (
                <>
                  <span>{heardLine(plugin.learned.heard)}</span>
                  <span className="mut small">{`Listened to: ${listenedLine(plugin.learned)}`}</span>
                  {plugin.learned.stale && <Tag kind="warn">Changed since then</Tag>}
                </>
              ) : (
                <span className="mut small">Not listened to yet</span>
              )}
              {now && (
                <>
                  {now.state === 'failed' && <Tag kind="danger">Not learned</Tag>}
                  <span className="mut small">{listeningLine(now)}</span>
                </>
              )}
              <Button small icon="ear" disabled={plugin.listens} title={`Listen to ${plugin.name}`} onPress={() => act({ do: 'listen', row: plugin.row })}>
                {plugin.learned || now ? 'Listen again' : 'Listen'}
              </Button>
            </>
          )}
        </div>
        <div className="pg-stack">
          <Switch on={plugin.aiMayUse} title={`The AI may use ${plugin.name}`} onChange={(on) => act({ do: 'ai-may-use', row: plugin.row, on })}>
            The AI may use it
          </Switch>
          {plugin.aiMayUse && (
            <Switch on={plugin.aiMayLook} title={`The AI may see the window of ${plugin.name}. Pictures of it are sent to the AI, so they leave this computer.`} onChange={(on) => act({ do: 'ai-may-look', row: plugin.row, on })}>
              May see it
            </Switch>
          )}
        </div>
        <Field label="Your notes on the plugin">
          <Words area value={plugin.words} placeholder="What it is, and what you use it for" label="Your notes on the plugin" most={600} onKeep={(words) => act({ do: 'plugin-words', setting: null, words, row: plugin.row })} />
        </Field>
        <Space />
        <Note icon="info">{'The AI gets your notes along with what was heard. Where they differ, yours count. Listening again keeps them.'}</Note>
      </aside>
    </Page>
  );
}
