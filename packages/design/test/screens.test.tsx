// The pages that are not the main window against their drawings (scripts/identity/screens.mjs): each is put
// together from the components as the app does it, and gives the drawing's markup.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { ReactNode } from 'react';
import { checkTable, lockup, report, welcome } from '../../../scripts/identity/screens.mjs';
import { SONG } from '../../../scripts/identity/song.mjs';
import { Action, Button, Drop, Field, Icon, Input, Lab, Link, Lockup, Note, Num, Page, ReportList, Sign, Space, Steps, Table, Tag } from '../src/index.ts';
import { lines } from './markup.ts';

const same = (made: ReactNode, drawn: string): void => expect(lines(renderToStaticMarkup(made))).toEqual(lines(drawn));
const signedIn = <Tag kind="ok">{'Claude Code \u00b7 signed in'}</Tag>;
const flow = (on: number): ReactNode => <Steps items={['Open', 'Check', 'Brief', 'Run']} on={on} />;

describe('a page is its drawing', () => {
  test('the lockup', () => {
    same(<Lockup />, lockup());
  });

  test('welcome', () => {
    same(
      <Page
        kind="welcome"
        bar={
          <>
            <Space />
            {signedIn}
            <Button icon="settings" title="Settings" />
          </>
        }
        foot={
          <>
            <Lab>{'Groovekeeper 0.1 \u00b7 AGPL-3.0'}</Lab>
            <Space />
            <Link>What the AI can and cannot do</Link>
          </>
        }
      >
        <section className="w-col">
          <h1 className="w-h1">Start a song</h1>
          <p className="w-lead">Bring an Ableton project or your recordings. You say what the song should become; the AI prepares, arranges, mixes and masters it, and shows every step.</p>
          <div className="w-stack">
            <Action icon="folder-open" title="Open an Ableton project">
              Pick the project folder. Nothing in it is changed: what is needed is copied.
            </Action>
            <Action icon="file-audio" title="Start from audio files">
              WAV, AIFF, FLAC, MP3 or Ogg. Folders and file names become parts and variants.
            </Action>
            <Drop>Or drop a folder or files anywhere in this window</Drop>
          </div>
        </section>
        <section className="w-col">
          <h2 className="w-h2">Recent</h2>
          <Table
            head={['Project', 'From', 'Where it stands', 'Opened']}
            columns="minmax(0,1.3fr) minmax(0,1fr) minmax(0,1.4fr) 96px"
            rows={[
              { cells: [<b>{SONG.name}</b>, 'Ableton project', <><Sign state="waiting" size={13} />Mix, waiting for you</>, <Num>today 14:52</Num>] },
              { cells: [<b>Paper Boats</b>, '23 audio files', <><Icon name="check" size={13} />Finished, exported</>, <Num>21 Dec</Num>] },
              { cells: [<b>Low Tide (demo 3)</b>, 'Ableton project', <><Sign state="todo" size={13} />Arrange, not started</>, <Num>17 Dec</Num>] },
            ]}
          />
          <Space />
          <Note icon="lock">
            <b>Audio never leaves this computer.</b> Only the brief, names, the project{'\u2019'}s structure and measurements go to the model, and pictures of a plugin{'\u2019'}s window, if you allow them in Settings.
          </Note>
        </section>
      </Page>,
      welcome(),
    );
  });

  test('the table to check what was found', () => {
    const part = (colour: string, name: string): ReactNode => (
      <>
        <i className={`sw tk-${colour}`} />
        <b>{name}</b>
      </>
    );
    const role = (value: string, error = false): ReactNode => <Input kind="select" value={value} placeholder="Choose a role" error={error || undefined} />;
    const several = (count: string, how: string): ReactNode => (
      <>
        <Num>{count}</Num>
        <span className="mut">{how}</span>
      </>
    );
    const kit = <Tag icon="list-checks">Set: Drum kit</Tag>;
    const sections: Array<[string, string]> = [['Intro', '1'], ['Verse 1', '9'], ['Chorus 1', '25'], ['Verse 2', '33'], ['Chorus 2', '49'], ['Bridge', '57'], ['Chorus 3', '65'], ['Outro', '81']];
    same(
      <Page
        kind="side"
        bar={
          <>
            {flow(1)}
            <Space />
            {signedIn}
          </>
        }
        foot={
          <>
            <Button icon="arrow-left">Back</Button>
            <Space />
            <Tag kind="warn">1 part needs a role</Tag>
            <Button disabled>Continue to the brief</Button>
          </>
        }
      >
        <section className="w-col">
          <div className="w-headrow">
            <h1 className="w-h1">Check what was found</h1>
            <span className="mut">Correct anything that is wrong. The AI works from this table.</span>
          </div>
          <Table
            head={['Part', 'Role', 'Variants', 'From', 'Note']}
            columns="minmax(0,1fr) 170px 170px minmax(0,1fr) 216px"
            rows={[
              { cells: [part('02', 'Kick'), role('Drums'), <Num>1</Num>, 'Track, 6 clips', kit] },
              { cells: [part('02', 'Snare'), role('Drums'), <Num>1</Num>, 'Track, 6 clips', kit] },
              { cells: [part('02', 'Overheads'), role('Drums'), <Num>1</Num>, 'Track, 7 clips', kit] },
              { cells: [part('05', 'Bass'), role('Bass'), several('2', 'takes, take 1 used'), 'Take lanes', ''] },
              { cells: [part('08', 'Guitar L'), role('Rhythm guitar'), <Num>1</Num>, 'Track, 7 clips', ''] },
              { cells: [part('08', 'Guitar R'), role('Rhythm guitar'), <Num>1</Num>, 'Track, 4 clips', ''] },
              { cells: [part('06', 'Lead guitar'), role('Lead guitar'), several('3', 'from Session View'), 'Track and Session', ''] },
              { cells: [part('10', 'Wurlitzer'), role('Keys'), <Num>1</Num>, 'Stem: Wurlitzer.wav', <Tag>From a stem</Tag>] },
              { cells: [part('11', 'Lead vocal'), role('Lead vocal'), several('4', 'takes, take 2 used'), 'Take lanes', <Tag kind="warn">Warped: slightly different</Tag>] },
              { cells: [part('01', 'Backing vocals'), role('Backing vocals'), <Num>1</Num>, 'Track, 3 clips', <Tag kind="warn">1 sample missing</Tag>] },
              { state: 'selected', cells: [part('neutral', 'Audio 14'), role('', true), <Num>1</Num>, 'Track, 1 clip', <Tag kind="warn">Unclear name</Tag>] },
              { state: 'off', cells: [part('neutral', 'Shaker'), 'Left out', <Num>0</Num>, 'MIDI \u00b7 Drum Rack', <Tag>No audio given</Tag>] },
            ]}
          />
        </section>
        <aside className="w-side">
          <Field label="Tempo" help="From the Set. No tempo changes.">
            <Input kind="num" value="104.00" unit="bpm" />
          </Field>
          <Field label="Time signature">
            <Input kind="num" value="4 / 4" />
          </Field>
          <Field label="Key" help="Measured from bass and guitars. Change it if it is wrong.">
            <Input kind="select" value="A major" />
          </Field>
          <Field label="Sections" help="From 8 locators in the Set.">
            <div className="w-seclist">
              {sections.map(([name, bar]) => (
                <span key={name}>
                  {name}
                  <Num>{bar}</Num>
                </span>
              ))}
            </div>
          </Field>
        </aside>
      </Page>,
      checkTable(),
    );
  });

  test('the import report', () => {
    same(
      <Page
        kind="report"
        bar={
          <>
            {flow(1)}
            <Space />
            {signedIn}
          </>
        }
        foot={
          <>
            <Button icon="download">Save a copy</Button>
            <span className="mut small">Kept in the project as import-report.md</span>
            <Space />
            <Button kind="primary" icon="arrow-right">
              Continue to the brief
            </Button>
          </>
        }
      >
        <div className="w-headrow is-full">
          <h1 className="w-h1">Import report</h1>
          <span className="mut">{`${SONG.name} \u00b7 Live 12.1 \u00b7 imported 28 Dec, 13:36 \u00b7 the original project was not changed`}</span>
        </div>
        <ReportList
          kind="kept"
          title="Carried over"
          items={[
            { text: '14 tracks, 2 groups as buses, 1 return', more: 'Names and colours kept. Colours are matched to the nearest of the 12 track colours.' },
            { text: 'Tempo 104 bpm, 4 / 4, no tempo changes' },
            { text: '8 locators as section boundaries' },
            { text: '46 audio clips', more: 'Position, trim, fades, gain and transpose.' },
            { text: 'Volume, pan, sends and mutes', more: 'They are where the mix starts. The AI may change them.' },
            { text: 'Volume automation on 3 tracks' },
            { text: '9 take lanes and 2 Session View clips, as variants' },
          ]}
        />
        <ReportList
          kind="changed"
          title="Changed"
          items={[
            { text: '12 warped clips are stretched here', more: 'Lead vocal and Guitar R. They will sound slightly different from Live.' },
            { text: 'Wurlitzer plays from the stem Wurlitzer.wav', more: 'It was a MIDI track with the instrument Electric.' },
            { text: '6 files resampled from 44.1 to 48 kHz' },
          ]}
        />
        <ReportList
          kind="out"
          title="Left out"
          items={[
            { text: 'Shaker', more: 'MIDI with a Drum Rack, and no stem was given.' },
            { text: 'BV_double_03.wav', more: 'Not found. Backing vocals has a gap in bars 49 to 56.' },
            { text: '3 third-party plugins: listed, not loaded', more: 'Tape Deck 2 on Guitars, Vintage Plate on Reverb, Tilt on Master.' },
            { text: '11 Ableton devices', more: 'EQ Eight \u00d7 5, Compressor \u00d7 3, Reverb, Glue Compressor, Utility. They only run inside Live.' },
            { text: '3 things the reader did not know', more: 'Skipped and counted. Details are in the saved report.' },
          ]}
        />
      </Page>,
      report(),
    );
  });
});
