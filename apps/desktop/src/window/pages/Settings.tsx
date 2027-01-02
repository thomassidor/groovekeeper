// The settings: which sound output the engine plays on, which third-party plugins there are and which of them the AI
// may use, what the AI runs on, and the door for an AI from outside. Drawn as "settings" in docs/identity.html.
// Each of the four has a tab on the left, and the page shows the part of the tab that is chosen, and only that.
import { useEffect, useState } from 'react';
import { Button, Field, Input, KeyValue, Link, Note, Page, Progress, Segments, Space, Switch, Table, Tabs, Tag, type TableRow } from '../../../../../packages/design/src/index.ts';
import { EFFORTS, MODELS, SOUND_KINDS, type EffortName, type ModelName, type SoundKind, type SoundRow, type SoundsView } from '../../agent-view.ts';
import type { PluginRow, Screen } from '../../flow-view.ts';
import { theStore, useStore } from '../use-store.ts';
import { Pick } from './Pick.tsx';
import { bufferTime, heardLine, keyLine, listenedLine, listeningLine, outsideLine, rateWords, scanLine, settingsOf, soundLength, soundsLine } from './words.ts';

// What each model is, in a few words, for the list of them
const MODEL_WORDS: Record<ModelName, string> = {
  fable: 'Fable \u00b7 the most able, and what the app starts with',
  opus: 'Opus \u00b7 able, and cheaper',
  sonnet: 'Sonnet \u00b7 quicker and cheaper',
  haiku: 'Haiku \u00b7 the quickest and cheapest',
};
const EFFORT_WORDS: Record<EffortName, string> = {
  low: 'Low \u00b7 quick, for simple songs',
  medium: 'Medium',
  high: 'High \u00b7 what the app starts with',
  xhigh: 'Extra high \u00b7 slower, thinks further',
  max: 'Max \u00b7 the slowest, and uses the most',
};
const RUNS_ON = { 'claude-code': 'Claude Code', api: 'API key' } as const;
const KIND_WORDS: Record<SoundKind, string> = { riser: 'Riser', downer: 'Downer', impact: 'Impact', sweep: 'Sweep', other: 'Other' };
const KINDS_SHOWN = { All: null, Risers: 'riser', Downers: 'downer', Impacts: 'impact', Sweeps: 'sweep', Other: 'other' } as const;
const noSounds: SoundsView = { folder: null, scanning: null, scannedAt: null, counts: { riser: 0, downer: 0, impact: 0, sweep: 0, other: 0 }, unread: 0, more: false, version: 0 };
// A list in the page holds this many rows: more than that is looked through a kind at a time
const soundsShown = 200;

/**
 * The user's sample folder: which one it is, what a scan found in it, and the sounds with what each was sorted as.
 * The sorting is the app's, from how a sound moves: the user corrects it here, and a correction stays.
 */
function Sounds() {
  const sounds = useStore((view) => view.agent)?.sounds ?? noSounds;
  const [rows, setRows] = useState<SoundRow[]>([]);
  const [shown, setShown] = useState<keyof typeof KINDS_SHOWN>('All');
  // The list is asked for when it has changed, and not sent with everything else the AI's side tells the page
  useEffect(() => {
    let stale = false;
    void theStore()
      .sounds()
      .then((list) => !stale && setRows(list));
    return () => {
      stale = true;
    };
  }, [sounds.version, sounds.folder]);
  const act = theStore().agentAct;
  const kind = KINDS_SHOWN[shown];
  const ofKind = kind ? rows.filter((row) => row.kind === kind) : rows;
  const scanning = sounds.scanning;
  return (
    <div className="w-set" data-gk="set-sounds">
      <h2 className="w-h2">Your sounds</h2>
      {sounds.folder && (
        <KeyValue name="Folder" value={sounds.folder} />
      )}
      <div className="w-row">
        {scanning ? (
          <Button icon="square" onPress={() => act({ do: 'sounds-stop' })}>
            Stop the scan
          </Button>
        ) : (
          <>
            <Button icon="folder-open" onPress={() => act({ do: 'sounds-folder' })}>
              {sounds.folder ? 'Choose another' : 'Choose a folder'}
            </Button>
            {sounds.folder && (
              <Button icon="search" onPress={() => act({ do: 'sounds-scan' })}>
                Scan again
              </Button>
            )}
            {sounds.folder && (
              <Button icon="x" onPress={() => act({ do: 'sounds-forget' })}>
                Forget it
              </Button>
            )}
          </>
        )}
        <span className="mut small" data-gk="sounds" data-state={scanning ? 'scanning' : sounds.folder ? 'scanned' : 'none'}>
          {soundsLine(sounds)}
        </span>
      </div>
      {scanning && scanning.of > 0 && <Progress done={Math.floor((12 * scanning.done) / scanning.of)} total={12} />}
      {/* No folder, no list: the rows of a folder that was just forgotten are asked for anew, which takes a moment */}
      {rows.length > 0 && !scanning && sounds.folder && (
        <>
          <div className="w-row" data-gk="sound-kinds">
            <Segments items={Object.keys(KINDS_SHOWN)} on={shown} onChange={(to) => setShown(to as keyof typeof KINDS_SHOWN)} />
          </div>
          {ofKind.length ? (
            <Table
              head={['Sound', 'Length', 'Key', 'What it is']}
              columns="minmax(0,1fr) 72px 96px 148px"
              rows={ofKind.slice(0, soundsShown).map((row) => ({
                cells: [
                  two(row.name, row.inside),
                  <span className="num">{soundLength(row.seconds)}</span>,
                  <span className={row.key ? undefined : 'mut'}>{row.key ?? '\u2013'}</span>,
                  <Pick label={`What "${row.name}" is`} name={`kind-${row.id}`} value={row.kind} choices={SOUND_KINDS.map((one) => [one, KIND_WORDS[one]])} onPick={(to) => act({ do: 'sound-kind', id: row.id, kind: to as SoundKind })} />,
                ],
              }))}
            />
          ) : (
            <p className="mut">{'None of that kind.'}</p>
          )}
          {ofKind.length > soundsShown && <p className="mut small" data-gk="sounds-more">{`The first ${soundsShown} of ${ofKind.length} are shown. Pick a kind to see fewer.`}</p>}
        </>
      )}
      <Note icon="info">
        {'Your own risers, downers, impacts and sweeps. With flair on, the AI may put one at a change of section. A sound that is used is copied into the project; the folder is never changed.'}
      </Note>
      <Note icon="ear">
        {'Sounds are sorted by measuring them, without playing them. Correct what is wrong, and it stays.'}
      </Note>
    </div>
  );
}

// `whole`: what is under the name is a sentence, and is shown whole on as many lines as it takes
function two(name: string, under: string, whole = false) {
  return (
    <span className={whole ? 'w-two pg-whole' : 'w-two'}>
      <b>{name}</b>
      {under && <span className="mut small">{under}</span>}
    </span>
  );
}

// The tab that was last chosen: the page comes back to it from a plugin's own page, and when it is opened again
let lastTab = 'Audio';

export function Settings({ screen }: { screen: Extract<Screen, { at: 'settings' }> }) {
  const act = theStore().act;
  const engine = useStore((view) => view.engine);
  const outside = useStore((view) => view.agent)?.outside ?? { on: false, address: null, file: null, stage: null };
  const runsOn = useStore((view) => view.agent)?.runsOn ?? { use: 'claude-code' as const, model: 'fable' as const, effort: 'high' as const, hasKey: false, canKeep: false, held: null };
  const aiBusy = useStore((view) => !!view.agent?.running);
  const soundsScanning = useStore((view) => !!view.agent?.sounds?.scanning);
  // How many edits and turns a stage may use: typed here, and kept for every run to come as soon as it is a number
  const limits = useStore((view) => view.agent)?.limits ?? { edits: 40, turns: 80 };
  const [edits, setEdits] = useState(String(limits.edits));
  const [turns, setTurns] = useState(String(limits.turns));
  const whole = (text: string, least: number, most: number): number | undefined => (/^\d{1,3}$/.test(text.trim()) && Number(text) >= least && Number(text) <= most ? Number(text) : undefined);
  const typeLimit = (which: 'edits' | 'turns', text: string): void => {
    (which === 'edits' ? setEdits : setTurns)(text);
    const value = which === 'edits' ? whole(text, 1, 200) : whole(text, 5, 400);
    if (value !== undefined) theStore().agentAct({ do: 'limits', [which]: value });
  };
  const claude = useStore((view) => view.agent?.claude.state);
  const [typedKey, setTypedKey] = useState('');
  const [on, setTab] = useState<string>(lastTab);
  const setOn = (name: string): void => {
    lastTab = name;
    setTab(name);
  };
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
            <Tag kind="warn">Changed since then</Tag>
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
            Try again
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
            <Switch on={plugin.aiMayLook} title={`The AI may see the window of ${plugin.name}. Pictures of it are sent to the AI, so they leave this computer.`} onChange={(to) => act({ do: 'ai-may-look', row: index, on: to })}>
              May see it
            </Switch>
          )}
        </span>,
      ],
    };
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
            { name: 'Sounds', icon: 'music', note: soundsScanning ? <Tag>Scanning</Tag> : undefined },
            { name: 'From outside', icon: 'cpu', note: outside.on ? <Tag>On</Tag> : undefined },
          ]}
          on={on}
          onChange={setOn}
        />
      </nav>
      <section className="w-col pg-scroll">
        {on === 'Audio' && (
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
                  Play test tone
                </Button>
              </div>
            </>
          )}
          {audio.problem && (
            <Note icon="triangle-alert" kind="warn">
              {audio.problem}
            </Note>
          )}
          {!audio.fixed && <p className="mut small">{'This choice is remembered. It does not affect export: files are written at the project\u2019s own rate.'}</p>}
        </div>
        )}
        {on === 'Plugins' && (
        <div className="w-set" data-gk="set-plugins">
          <h2 className="w-h2">Plugins</h2>
          {effects.length ? (
            <Table head={['VST3 effect', 'State', 'What it does', 'The AI may use it']} columns="minmax(0,1fr) 128px minmax(0,1.5fr) 132px" rows={effects.map(({ plugin, index }) => row(plugin, index))} />
          ) : (
            <p className="mut">{'No VST3 effects found yet. Scan to find the ones on this computer.'}</p>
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
                  Listen to all
                </Button>
              )}
              <span className="mut small" data-gk="to-listen">
                {screen.listens ? 'Listening. No sound is played, and your song is not touched.' : toListen ? `${toListen} ${toListen === 1 ? 'plugin' : 'plugins'} the AI may use ${toListen === 1 ? 'needs' : 'need'} listening to.` : 'Nothing needs listening to.'}
              </span>
            </div>
          )}
          <Note icon="info">{'The AI only uses plugins switched on here. Groovekeeper\u2019s own devices are always available.'}</Note>
          <Note icon="ear">
            {'A plugin says little about what its settings do. Listening finds out: test sounds go through it while one setting at a time is moved, and what changes is measured. The AI is told what was found. It runs in the background and plays no sound, and nothing leaves this computer.'}
          </Note>
          {screen.plugins.some((one) => one.aiMayUse) && (
            <Note icon="info">
              {'"May see it" lets the AI open a plugin\u2019s window and get pictures of it, to find out which control is which setting. A picture goes to the AI and so leaves this computer, and a plugin\u2019s window can show your name or email address. It is off until you switch it on for a plugin.'}
            </Note>
          )}
        </div>
        )}
        {on === 'AI' && (
        <div className="w-set" data-gk="set-runs-on">
          <h2 className="w-h2">What the AI runs on</h2>
          <div className="w-row" data-gk="runs-on-choice">
            <Segments items={Object.values(RUNS_ON)} on={RUNS_ON[runsOn.use]} onChange={(to) => theStore().agentAct({ do: 'runs-on', use: to === RUNS_ON.api ? 'api' : 'claude-code' })} />
            <span className="mut small" data-gk="runs-on">
              {runsOn.use === 'api' ? 'Your API key.' : 'Claude Code, with your Claude sign-in.'}
            </span>
          </div>
          <div className="w-pair">
            <Field label="Model">
              <Pick label="Model" name="model" value={runsOn.model} choices={MODELS.map((one) => [one, MODEL_WORDS[one]])} disabled={aiBusy} onPick={(model) => theStore().agentAct({ do: 'model', model: model as ModelName })} />
            </Field>
            <Field label="Effort">
              <Pick label="Effort" name="effort" value={runsOn.effort} choices={EFFORTS.map((one) => [one, EFFORT_WORDS[one]])} disabled={aiBusy} onPick={(effort) => theStore().agentAct({ do: 'effort', effort: effort as EffortName })} />
            </Field>
          </div>
          <p className="mut small" data-gk="model-says">
            {aiBusy ? 'The run under way keeps its model, effort and limits. Choose when it has stopped.' : 'For the runs to come, on Claude Code and on an API key alike. More effort is slower and uses more.'}
          </p>
          <div className="w-pair" data-gk="limits">
            <Field label="Edits per stage" help="The stage pauses after this many edits." error={whole(edits, 1, 200) === undefined ? 'A whole number, 1 to 200.' : undefined}>
              <Input kind="num" value={edits} label="Edits per stage" error={whole(edits, 1, 200) === undefined} disabled={aiBusy} onChange={(text) => typeLimit('edits', text)} />
            </Field>
            <Field label="Turns per stage" help="A turn is one answer from the AI." error={whole(turns, 5, 400) === undefined ? 'A whole number, 5 to 400.' : undefined}>
              <Input kind="num" value={turns} label="Turns per stage" error={whole(turns, 5, 400) === undefined} disabled={aiBusy} onChange={(text) => typeLimit('turns', text)} />
            </Field>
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
              Save key
            </Button>
            {runsOn.hasKey && <Button onPress={() => theStore().agentAct({ do: 'api-key-clear' })}>Remove key</Button>}
          </div>
          <p className="mut small" data-gk="key">
            {keyLine(runsOn)}
          </p>
          <Note icon="info">
            {'Only this choice decides. With Claude Code, a run uses your Claude sign-in, and an API key set elsewhere on this computer is not used. With an API key, Anthropic bills what is used, separately from any Claude plan, and the AI\u2019s panel shows about what each stage has cost. The key stays on this computer, is never shown again, and goes only to Anthropic with the calls.'}
          </Note>
        </div>
        )}
        {on === 'Sounds' && <Sounds />}
        {on === 'From outside' && (
        <div className="w-set" data-gk="set-outside">
          <h2 className="w-h2">An AI from outside</h2>
          <div className="w-row">
            <Switch on={outside.on} title="Let an AI from outside work on the open project" onChange={(to) => theStore().agentAct({ do: 'outside', on: to })} />
            <span className="mut small" data-gk="outside" data-on={outside.on ? 'yes' : 'no'}>
              {outsideLine(outside)}
            </span>
          </div>
          <Note icon="info">
            {'Claude Code, or another MCP client on this computer, gets the same tools and rules as the AI in the app, and this window shows what it does. It is off each time the app starts. A new token is made each time and is only in the file: point your client at it.'}
          </Note>
        </div>
        )}
      </section>
    </Page>
  );
}
