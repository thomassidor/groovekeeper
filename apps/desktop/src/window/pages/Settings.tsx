// The settings: which sound output the engine plays on, which third-party plugins there are and which of them the AI
// may use, what the AI runs on, and the door for an AI from outside. Drawn as "settings" in docs/identity.html.
// Each of the four has a tab on the left, which brings its part into view: the two columns scroll by themselves.
import { useState } from 'react';
import { Button, Field, KeyValue, Link, Note, Page, Progress, Segments, Space, Switch, Table, Tabs, Tag, type TableRow } from '../../../../../packages/design/src/index.ts';
import type { PluginRow, Screen } from '../../flow-view.ts';
import { theStore, useStore } from '../use-store.ts';
import { Pick } from './Pick.tsx';
import { bufferTime, heardLine, keyLine, listenedLine, listeningLine, outsideLine, rateWords, scanLine, settingsOf } from './words.ts';

// The tabs, each with the part of the page it brings into view
const SECTIONS = { Audio: 'set-audio', Plugins: 'set-plugins', AI: 'set-runs-on', 'From outside': 'set-outside' } as const;
const RUNS_ON = { 'claude-code': 'Claude Code', api: 'API key' } as const;

// `whole`: what is under the name is a sentence, and is shown whole on as many lines as it takes
function two(name: string, under: string, whole = false) {
  return (
    <span className={whole ? 'w-two pg-whole' : 'w-two'}>
      <b>{name}</b>
      {under && <span className="mut small">{under}</span>}
    </span>
  );
}

export function Settings({ screen }: { screen: Extract<Screen, { at: 'settings' }> }) {
  const act = theStore().act;
  const engine = useStore((view) => view.engine);
  const outside = useStore((view) => view.agent)?.outside ?? { on: false, address: null, file: null, stage: null };
  const runsOn = useStore((view) => view.agent)?.runsOn ?? { use: 'claude-code' as const, hasKey: false, canKeep: false, held: null };
  const claude = useStore((view) => view.agent?.claude.state);
  const [typedKey, setTypedKey] = useState('');
  const [on, setOn] = useState<string>('Audio');
  const [instrumentsShown, setInstrumentsShown] = useState(false);
  const audio = screen.audio;
  const running = screen.scan.state === 'running';
  const blocked = screen.plugins.filter((one) => one.state === 'blocked').length;

  // What listening to a plugin found, or where listening to it stands, with the button that starts it
  const listened = (plugin: PluginRow, index: number) => {
    const listen = (words: string) => (
      <Button small icon="ear" disabled={screen.listens} title={`Listen to ${plugin.name}`} onPress={() => act({ do: 'listen', row: index })}>
        {words}
      </Button>
    );
    const now = plugin.listening;
    if (now?.state === 'listening' || now?.state === 'waiting') {
      return (
        <span className="w-two" data-gk="listening" data-state={now.state}>
          {now.state === 'listening' && <Progress done={now.done} total={Math.max(now.of, 1)} />}
          <span className="mut small">{listeningLine(now)}</span>
        </span>
      );
    }
    if (now) {
      return (
        <span className="pg-stack" data-gk="listening" data-state={now.state}>
          {now.state === 'failed' && <Tag kind="danger">Not learned</Tag>}
          <span className="mut small">{listeningLine(now)}</span>
          {listen('Listen again')}
        </span>
      );
    }
    if (!plugin.learned) return <span data-gk="listening" data-state="none">{listen('Listen')}</span>;
    return (
      <span className="pg-stack" data-gk="listening" data-state={plugin.learned.stale ? 'stale' : 'learned'}>
        <span>{heardLine(plugin.learned.heard)}</span>
        <span className="mut small">{listenedLine(plugin.learned)}</span>
        {plugin.learned.stale && (
          <>
            <Tag kind="warn">Changed since</Tag>
            {listen('Listen again')}
          </>
        )}
      </span>
    );
  };
  const toListen = screen.plugins.filter((one) => one.state === 'ready' && one.aiMayUse && (!one.learned || one.learned.stale)).length;

  // An instrument makes sound from notes. The AI works on recorded sound and is offered effects only, so
  // instruments are listed apart and have no switch. What is pressed names a plugin by its place in the whole list.
  const listed = screen.plugins.map((plugin, index) => ({ plugin, index }));
  const effects = listed.filter(({ plugin }) => plugin.kind !== 'instrument');
  const instruments = listed.filter(({ plugin }) => plugin.kind === 'instrument');
  // Who made it and, where the plugin says so, what kind of effect or instrument it is
  const under = (plugin: PluginRow): string => [plugin.maker, plugin.category].filter((one) => one).join(' \u00b7 ');

  const row = (plugin: PluginRow, index: number): TableRow => {
    if (plugin.state === 'blocked') {
      return {
        cells: [
          two(plugin.name, plugin.reason ?? '', true),
          <Tag kind="danger">Blocked</Tag>,
          <Button small icon="refresh-cw" disabled={running} onPress={() => act({ do: 'scan-again', row: index })}>
            Try it again
          </Button>,
          '',
        ],
      };
    }
    if (plugin.state === 'missing') {
      return { state: 'off', cells: [two(plugin.name, plugin.maker), <Tag kind="warn">Not installed</Tag>, <span className="mut small">Its settings are kept</span>, ''] };
    }
    return {
      cells: [
        // With its kind beside the maker the line can be longer than the column: it is then shown whole, on two lines
        two(plugin.name, under(plugin), plugin.category !== null),
        <Tag kind="ok">Ready</Tag>,
        listened(plugin, index),
        <span className="pg-stack">
          <span className="w-row">
            <Switch on={plugin.aiMayUse} title={`The AI may use ${plugin.name}`} onChange={(to) => act({ do: 'ai-may-use', row: index, on: to })} />
            <Button small icon="chevron-right" title={`What the settings of ${plugin.name} do`} onPress={() => act({ do: 'plugin-open', row: index })} />
          </span>
          {/* The way to the plugin's own page in words too: an arrow alone does not say where it goes */}
          <span className="small">
            <Link onPress={() => act({ do: 'plugin-open', row: index })}>{settingsOf(plugin)}</Link>
          </span>
          {plugin.aiMayUse && (
            <Switch on={plugin.aiMayLook} title={`The AI may see the window of ${plugin.name}. Pictures of it leave this computer with the AI.`} onChange={(to) => act({ do: 'ai-may-look', row: index, on: to })}>
              May see it
            </Switch>
          )}
        </span>,
      ],
    };
  };

  const go = (name: string): void => {
    setOn(name);
    document.querySelector(`[data-gk="${SECTIONS[name as keyof typeof SECTIONS]}"]`)?.scrollIntoView({ block: 'start' });
  };
  // What the AI runs on is not there to run on: said on its tab, where it is seen without scrolling
  const aiNote = runsOn.use === 'api' ? (runsOn.hasKey ? undefined : <Tag kind="warn">No key</Tag>) : claude === 'signed-out' ? <Tag kind="warn">Signed out</Tag> : claude === 'missing' ? <Tag kind="warn">Not found</Tag> : undefined;

  return (
    <Page
      kind="settings"
      onClose={() => act({ do: 'settings-close' })}
      bar={
        <>
          <span className="w-title">Settings</span>
          <Space />
          <Button icon="x" title="Close" onPress={() => act({ do: 'settings-close' })} />
        </>
      }
    >
      <nav className="w-nav">
        <Tabs
          items={[
            { name: 'Audio', icon: 'volume-2', note: !audio.fixed && !audio.output ? <Tag kind="warn">No output</Tag> : undefined },
            { name: 'Plugins', icon: 'plug', note: blocked ? <Tag kind="warn">{`${blocked} blocked`}</Tag> : undefined },
            { name: 'AI', icon: 'terminal', note: aiNote },
            { name: 'From outside', icon: 'cpu', note: outside.on ? <Tag>On</Tag> : undefined },
          ]}
          on={on}
          onChange={go}
        />
      </nav>
      <section className="w-col pg-scroll">
        <div className="w-set" data-gk="set-audio">
          <h2 className="w-h2">Audio</h2>
          {audio.fixed ? (
            <KeyValue name="Output" value={engine?.device ?? 'None'} />
          ) : (
            <>
              {/* A row each: the names of two outputs often differ only at their ends */}
              <div className="w-stack">
                <Field label="Driver">
                  <Pick label="Driver" name="audio-type" value={audio.type ?? ''} choices={audio.types.map((one) => [one, one])} placeholder="None" onPick={(type) => act({ do: 'audio-type', type })} />
                </Field>
                <Field label="Output">
                  <Pick label="Output" name="audio-output" value={audio.output ?? ''} choices={audio.outputs.map((one) => [one, one])} placeholder="None" error={!audio.output} onPick={(output) => act({ do: 'audio-output', output })} />
                </Field>
              </div>
              <div className="w-pair">
                <Field label="Sample rate">
                  <Pick label="Sample rate" name="audio-rate" value={String(audio.sampleRate ?? '')} choices={audio.sampleRates.map((hz) => [String(hz), rateWords(hz)])} placeholder={'\u2013'} onPick={(hz) => act({ do: 'audio-rate', hz: Number(hz) })} />
                </Field>
                <Field label="Buffer" help={audio.bufferSize && audio.sampleRate ? bufferTime(audio.bufferSize, audio.sampleRate) : undefined}>
                  <Pick label="Buffer" name="audio-buffer" value={String(audio.bufferSize ?? '')} choices={audio.bufferSizes.map((size) => [String(size), `${size} samples`])} placeholder={'\u2013'} onPick={(size) => act({ do: 'audio-buffer', samples: Number(size) })} />
                </Field>
              </div>
              <div className="w-row">
                <Button icon="volume-2" disabled={!audio.output} onPress={() => act({ do: 'test-tone' })}>
                  Play a test tone
                </Button>
              </div>
            </>
          )}
          {audio.problem && (
            <Note icon="triangle-alert" kind="warn">
              {audio.problem}
            </Note>
          )}
          {!audio.fixed && <p className="mut small">{'The choice is kept for the next start. Export does not depend on it: a file is written at the project\u2019s own rate.'}</p>}
        </div>
      </section>
      <section className="w-col pg-scroll">
        <div className="w-set" data-gk="set-plugins">
          <h2 className="w-h2">Plugins</h2>
          {effects.length ? (
            <Table head={['VST3 effect', 'State', 'What it does', 'The AI may use it']} columns="minmax(0,1fr) 128px minmax(0,1.5fr) 132px" rows={effects.map(({ plugin, index }) => row(plugin, index))} />
          ) : (
            <p className="mut">{'No VST3 effects are known yet. A scan finds the ones on this computer.'}</p>
          )}
          {instruments.length > 0 && (
            <div className="w-row" data-gk="instruments">
              <Button small icon={instrumentsShown ? 'chevron-down' : 'chevron-right'} onPress={() => setInstrumentsShown(!instrumentsShown)}>
                {instrumentsShown ? 'Hide them' : 'Show them'}
              </Button>
              <span className="mut small">
                {`${instruments.length === 1 ? '1 instrument was found too.' : `${instruments.length} instruments were found too.`} The AI works on recorded sound, so it is offered effects only.`}
              </span>
            </div>
          )}
          {instruments.length > 0 && instrumentsShown && (
            <Table
              head={['VST3 instrument', '']}
              columns="minmax(0,1fr) 200px"
              rows={instruments.map(({ plugin }) => ({ state: 'off' as const, cells: [two(plugin.name, under(plugin), plugin.category !== null), <span className="mut small">Not offered to the AI</span>] }))}
            />
          )}
          <div className="w-row">
            {running ? (
              <Button icon="square" onPress={() => act({ do: 'scan-stop' })}>
                Stop the scan
              </Button>
            ) : (
              <Button icon="search" onPress={() => act({ do: 'scan' })}>
                {screen.plugins.length || screen.scan.state !== 'idle' ? 'Scan again' : 'Scan for plugins'}
              </Button>
            )}
            <span className="mut small" data-gk="scan" data-state={screen.scan.state}>
              {scanLine(screen.scan, screen.places)}
            </span>
          </div>
          {screen.plugins.some((one) => one.state === 'ready') && (
            <div className="w-row">
              {screen.listens ? (
                <Button icon="square" onPress={() => act({ do: 'listen-stop' })}>
                  Stop listening
                </Button>
              ) : (
                <Button icon="ear" disabled={!toListen} onPress={() => act({ do: 'listen-all' })}>
                  Listen to the ones the AI may use
                </Button>
              )}
              <span className="mut small" data-gk="to-listen">
                {screen.listens ? 'Listening. Nothing is heard, and your song is not touched.' : toListen ? `${toListen} of them ${toListen === 1 ? 'has' : 'have'} not been listened to as ${toListen === 1 ? 'it is' : 'they are'} now.` : 'Nothing is waiting to be listened to.'}
              </span>
            </div>
          )}
          <Note icon="info">{'The AI only uses a plugin that is switched on here. The effects that come with Groovekeeper are always there.'}</Note>
          <Note icon="ear">
            {'A plugin says little about what its settings do. Listening finds out: test sounds go through it while one setting at a time is moved, and what changes is measured. The AI is told what was found. It happens beside the app, without a sound card, and nothing leaves this computer.'}
          </Note>
          {screen.plugins.some((one) => one.aiMayUse) && (
            <Note icon="info">
              {'"May see it" lets the AI open a plugin\u2019s window and get pictures of it, to find out which control is which setting. A picture goes to the AI and so leaves this computer, and a plugin\u2019s window can show your name or email address. It is off until you switch it on for a plugin.'}
            </Note>
          )}
        </div>
        <div className="w-set" data-gk="set-runs-on">
          <h2 className="w-h2">What the AI runs on</h2>
          <div className="w-row" data-gk="runs-on-choice">
            <Segments items={Object.values(RUNS_ON)} on={RUNS_ON[runsOn.use]} onChange={(to) => theStore().agentAct({ do: 'runs-on', use: to === RUNS_ON.api ? 'api' : 'claude-code' })} />
            <span className="mut small" data-gk="runs-on">
              {runsOn.use === 'api' ? 'An API key of yours.' : 'Your Claude Code, on its own sign-in.'}
            </span>
          </div>
          <div className="w-row">
            <span className={`c-in${typedKey ? '' : ' is-empty'}${runsOn.canKeep ? '' : ' is-disabled'}`}>
              <input className="c-in-v" type="password" autoComplete="off" spellCheck={false} disabled={!runsOn.canKeep} value={typedKey} placeholder="An Anthropic API key" aria-label="API key" onChange={(event) => setTypedKey(event.currentTarget.value)} />
            </span>
            <Button
              disabled={!runsOn.canKeep || typedKey.trim().length < 8}
              onPress={() => {
                theStore().agentAct({ do: 'api-key', key: typedKey });
                setTypedKey('');
              }}
            >
              Keep the key
            </Button>
            {runsOn.hasKey && <Button onPress={() => theStore().agentAct({ do: 'api-key-clear' })}>Remove the key</Button>}
          </div>
          <p className="mut small" data-gk="key">
            {keyLine(runsOn)}
          </p>
          <Note icon="info">
            {'This choice is the one place that decides it. On Claude Code a run goes on your Claude sign-in, and an API key set elsewhere on this computer is not used. On an API key, Anthropic bills what is used, apart from any Claude plan, and the AI\u2019s panel says about what each stage has cost. The key stays on this computer, is never shown again, and goes only to Anthropic with the calls.'}
          </Note>
        </div>
        <div className="w-set" data-gk="set-outside">
          <h2 className="w-h2">An AI from outside</h2>
          <div className="w-row">
            <Switch on={outside.on} title="Let an AI from outside work on the open project" onChange={(to) => theStore().agentAct({ do: 'outside', on: to })} />
            <span className="mut small" data-gk="outside" data-on={outside.on ? 'yes' : 'no'}>
              {outsideLine(outside)}
            </span>
          </div>
          <Note icon="info">
            {'Claude Code, or another MCP client on this computer, gets the same tools as the AI in the app, with the same rules, while this window follows. It is off every time the app starts. The token is made anew each time and is only in the file: point your client at it.'}
          </Note>
        </div>
      </section>
    </Page>
  );
}
