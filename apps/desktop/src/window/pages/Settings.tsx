// The settings, as far as there is something to set today: which sound output the engine plays on, and which
// third-party plugins there are and which of them the AI may use. Drawn as "settings" in docs/identity.html, which also
// has Claude and the MCP server: those come with what they set, and are not shown as if they were there.
import { useState } from 'react';
import { Button, Field, KeyValue, Note, Page, Space, Switch, Table, Tabs, Tag, type TableRow } from '../../../../../packages/design/src/index.ts';
import type { PluginRow, Screen } from '../../flow-view.ts';
import { theStore, useStore } from '../use-store.ts';
import { Pick } from './Pick.tsx';
import { bufferTime, keyLine, outsideLine, rateWords, scanLine, settingsOf } from './words.ts';

const SECTIONS = ['Audio', 'Plugins'] as const;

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
  const [typedKey, setTypedKey] = useState('');
  const [on, setOn] = useState<string>(SECTIONS[0]);
  const audio = screen.audio;
  const running = screen.scan.state === 'running';
  const blocked = screen.plugins.filter((one) => one.state === 'blocked').length;

  const row = (plugin: PluginRow, index: number): TableRow => {
    if (plugin.state === 'blocked') {
      return {
        cells: [
          two(plugin.name, plugin.reason ?? '', true),
          <Tag kind="danger">Blocked</Tag>,
          <Button small icon="refresh-cw" disabled={running} onPress={() => act({ do: 'scan-again', row: index })}>
            Try it again
          </Button>,
        ],
      };
    }
    if (plugin.state === 'missing') {
      return { state: 'off', cells: [two(plugin.name, plugin.maker), <Tag kind="warn">Not installed</Tag>, <span className="mut small">Its settings are kept</span>] };
    }
    return {
      cells: [
        two(plugin.name, plugin.maker),
        <Tag kind="ok">Ready</Tag>,
        <>
          <Switch on={plugin.aiMayUse} title={`The AI may use ${plugin.name}`} onChange={(to) => act({ do: 'ai-may-use', row: index, on: to })} />
          <span className="mut small">{settingsOf(plugin)}</span>
        </>,
      ],
    };
  };

  const go = (name: string): void => {
    setOn(name);
    document.querySelector(`[data-gk="set-${name.toLowerCase()}"]`)?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <Page
      kind="settings"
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
          ]}
          on={on}
          onChange={go}
        />
      </nav>
      <section className="w-col">
        <div className="w-set" data-gk="set-audio">
          <h2 className="w-h2">Audio</h2>
          {audio.fixed ? (
            <KeyValue name="Output" value={engine?.device ?? 'None'} />
          ) : (
            <>
              <div className="w-pair">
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
      <section className="w-col">
        <div className="w-set" data-gk="set-plugins">
          <h2 className="w-h2">Plugins</h2>
          {screen.plugins.length ? (
            <Table head={['VST3 effect', 'State', 'The AI may use it']} columns="minmax(0,1fr) 170px minmax(0,1.15fr)" rows={screen.plugins.map(row)} />
          ) : (
            <p className="mut">{'No VST3 effects are known yet. A scan finds the ones on this computer.'}</p>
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
          <Note icon="info">{'The AI only uses a plugin that is switched on here. The effects that come with Groovekeeper are always there.'}</Note>
        </div>
        <div className="w-set" data-gk="set-runs-on">
          <h2 className="w-h2">What the AI runs on</h2>
          <div className="w-row">
            <Switch on={runsOn.use === 'api'} title="Run the AI on an API key instead of Claude Code" onChange={(to) => theStore().agentAct({ do: 'runs-on', use: to ? 'api' : 'claude-code' })} />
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
            {'This switch is the one place that decides it. On Claude Code a run goes on your Claude sign-in, and an API key set elsewhere on this computer is not used. On an API key, Anthropic bills what is used, apart from any Claude plan, and the AI\u2019s panel says about what each stage has cost. The key stays on this computer, is never shown again, and goes only to Anthropic with the calls.'}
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
