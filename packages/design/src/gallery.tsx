// Every component in every state, on a page of its own: the same gallery as section 6 of docs/identity.html, cell
// for cell and in the same order, made from the React components. packages/design/test holds the two against each
// other. The timeline and its clips are drawn on a canvas, by the painter the app uses.
import type { CSSProperties, ReactNode } from 'react';
import {
  Action,
  Activity,
  Fold,
  Moment,
  Banner,
  Button,
  Card,
  Check,
  Chip,
  Choice,
  Code,
  Dialog,
  Drop,
  Field,
  Input,
  KeyValue,
  Link,
  Message,
  Meter,
  Note,
  Progress,
  Say,
  Segments,
  Stages,
  StateBlock,
  Steps,
  Switch,
  Table,
  Tabs,
  Tag,
  Task,
  Toast,
  Tooltip,
  TrackHeader,
  type ActivityProps,
  type TrackHeaderProps,
} from './components.tsx';
import { eqDemo, spectrumDemo } from '../../../scripts/identity/curves.mjs';
import tokens from '../tokens.json' with { type: 'json' };
import { EqGraph, SpectrumGraph } from './graphs.tsx';
import { stateWords } from './icons.ts';
import { clipScene, songScene } from './timeline/song.ts';
import { TimelineCanvas } from './timeline/Timeline.tsx';
import type { TimelineScene } from './timeline/scene.ts';

export interface GalleryCell {
  label: string;
  /** As the drawing has it: "width:220px". */
  style?: string;
  body: ReactNode;
  /** Painted on a canvas, where the drawing is SVG: alike to the eye, not pixel for pixel. */
  canvas?: boolean;
}

export interface GalleryGroup {
  name: string;
  why: string;
  /** Its cells stand on a line at the top, not at the bottom. */
  top?: boolean;
  cells: GalleryCell[];
}

const M = '\u2212'; // a real minus sign

// A clip by itself, and the curve the drawing lays over it (in the picture's own pixels)
const ClipDemo = ({ scene, label }: { scene: TimelineScene; label: string }) => <TimelineCanvas className="doc-clipdemo" scene={scene} label={label} />;
const demoCurve: Array<[number, number]> = [
  [2, 26],
  [40, 22],
  [80, 24],
  [120, 12],
  [160, 14],
  [218, 9],
];
// The lanes of the small window: what is left of its width beside the track names and the agent panel
const small = tokens.layout.compact;
const compactLanes = { width: small.window.value[0]! - small.agentPanel.value - small.trackHeader.value, rulerHeight: small.ruler.value + small.energy.value, energyHeight: small.energy.value, rowHeight: small.row.value };
const column = 'display:flex;flex-direction:column';
const row33 = 'width:296px;--row:33px';

const vocal = (extra: Partial<TrackHeaderProps> = {}) => <TrackHeader name="Lead vocal" kind="audio" colour="11" volumeDb={-5} {...extra} />;
const guitars = (extra: Partial<TrackHeaderProps> = {}) => <TrackHeader name="Guitars" kind="bus" colour="08" volumeDb={-4.5} {...extra} />;

const activityStates: Array<ActivityProps['state']> = ['now', 'changed', 'waiting', 'kept', 'reverted', 'paused', 'failed'];
const reasons: Partial<Record<ActivityProps['state'], string>> = {
  reverted: 'A 2 dB shelf for air. It covered more of the vocal, so it was put back.',
  failed: 'The plugin stopped before the cut was finished. It has been put back.',
};

const missingRole = <Input kind="select" error placeholder="Choose a role" />;

export const gallery: GalleryGroup[] = [
  {
    name: 'Button',
    why: 'One filled button per screen: the thing to do next. In the accent colour, never in the signal colour.',
    cells: [
      { label: 'Primary', body: <Button kind="primary" icon="check">Approve mix</Button> },
      { label: 'Primary, hover', body: <Button kind="primary" shown="hover">Approve mix</Button> },
      { label: 'Default', body: <Button>Change brief</Button> },
      { label: 'Hover', body: <Button shown="hover">Change brief</Button> },
      { label: 'Focus', body: <Button shown="focus">Change brief</Button> },
      { label: 'Not now', body: <Button disabled>Approve mix</Button> },
      { label: 'Switched on', body: <Button icon="headphones" on>Compare A/B</Button> },
      { label: 'Destroys something', body: <Button kind="danger">Make a new token</Button> },
      { label: 'Quiet', body: <Button kind="quiet">Leave it out</Button> },
      { label: 'Icon, off and on', body: <><Button icon="play" title="Play" /><Button icon="play" on title="Play" /></> },
      { label: 'Small', body: <><Button small>S</Button><Button small on>S</Button><Button small icon="copy">Copy</Button><Button small disabled>Open its window</Button></> },
      { label: 'Link', body: <><Link>Show</Link><Link>Undo</Link></> },
    ],
  },
  {
    name: 'Switch',
    why: 'For something that is on or off at once, with no "apply".',
    cells: [
      { label: 'Off', body: <Switch>Follow AI</Switch> },
      { label: 'On', body: <Switch on>Follow AI</Switch> },
      { label: 'Focus', body: <Switch on shown="focus">Follow AI</Switch> },
      { label: 'Not now', body: <Switch disabled>The AI may use it</Switch> },
    ],
  },
  {
    name: 'Input',
    why: 'Sunken, because it takes something in. Data values are set in the data face.',
    cells: [
      { label: 'Empty', style: 'width:220px', body: <Input placeholder="Say what to change" /> },
      { label: 'Filled', style: 'width:220px', body: <Input value="Warm indie rock, about 3:30" /> },
      { label: 'Focus', style: 'width:160px', body: <Input value="Warm indie rock" shown="focus" /> },
      { label: 'Select, missing', style: 'width:160px', body: missingRole },
      { label: 'Select', style: 'width:140px', body: <Input value="A major" kind="select" /> },
      { label: 'Number with unit', style: 'width:140px', body: <Input value="104.00" kind="num" unit="bpm" /> },
      { label: 'Not now', style: 'width:120px', body: <Input value="48 kHz" disabled /> },
      { label: 'Several lines', style: 'width:240px', body: <Input value="Warm indie rock, about 3:30, vocals up front." kind="area" /> },
      { label: 'With an icon', style: 'width:200px', body: <Input value={'D:\\Music\\Stems'} icon="folder-open" kind="num" /> },
      { label: 'Field with help', style: 'width:220px', body: <Field label="Key" help="Measured from bass and guitars."><Input value="A major" kind="select" /></Field> },
      { label: 'Field with an error', style: 'width:220px', body: <Field label="Role" error="Every part needs a role.">{missingRole}</Field> },
    ],
  },
  {
    name: 'Choice, checkbox, segments',
    why: 'One of a few, with a sentence each; several of a few; one of a few short words.',
    cells: [
      { label: 'Chosen', style: 'width:240px', body: <Choice title="Staged" on tag="Usual">The AI stops after each stage.</Choice> },
      { label: 'Not chosen', style: 'width:240px', body: <Choice title="Just finish it">All four stages run without stopping.</Choice> },
      { label: 'Not now', style: 'width:200px', body: <Choice title="Improve it" disabled>Needs an arrangement.</Choice> },
      { label: 'Checkbox', body: <><Check on>Stems</Check><Check>Stereo master</Check><Check disabled>Stems</Check></> },
      { label: 'Segments', body: <><Segments items={['A', 'B']} on="B" /><Segments items={['16 bit', '24 bit', '32 bit float']} on="24 bit" /></> },
      { label: 'Not now', body: <Segments items={['Per track', 'Per bus']} on="Per bus" disabled /> },
    ],
  },
  {
    name: 'Tag, chip, key and value, code, progress',
    why: 'Small facts. A tag with a status colour always has its sign.',
    cells: [
      { label: 'Tag', body: <><Tag>Recommended</Tag><Tag kind="ok">Ready</Tag><Tag kind="warn">1 sample missing</Tag><Tag kind="danger">Stopped working</Tag><Tag icon="list-checks">Set: Drum kit</Tag></> },
      { label: 'Chip: what the user pointed at', body: <><Chip>{'Chorus 1 \u00b7 bars 25\u201332'}</Chip><Chip removable>Lead vocal</Chip></> },
      { label: 'Key and value, with the old value', style: 'width:220px', body: <><KeyValue name="Threshold" value={`${M}16.0 dB`} /><KeyValue name="Cut at 3.1 kHz" value={`${M}3.0 dB`} was="0.0" /></> },
      { label: 'Something to copy', style: 'width:220px', body: <Code>claude</Code> },
      { label: 'Progress, in steps', style: 'width:200px', body: <Progress done={13} total={20} /> },
      { label: 'Progress of the AI', style: 'width:200px', body: <Progress done={6} total={20} ai /> },
    ],
  },
  {
    name: 'Chat message and what the AI says',
    why: 'The user\u2019s words sit on the right in an outline, with what they pointed at. The AI\u2019s own words have no box: its actions are the boxes.',
    cells: [
      { label: 'From the user, pointing at bars', style: `width:300px;${column}`, body: <Message context={['Chorus 1 \u00b7 bars 25\u201332']}>The guitars bury the vocal here.</Message> },
      { label: 'From the user', style: `width:240px;${column}`, body: <Message>A bit less reverb on the snare.</Message> },
      { label: 'From the AI', style: 'width:240px', body: <Say><p>Prepare is approved. <b>Mix is next.</b></p></Say> },
      {
        label: 'What a person has to judge',
        style: 'width:300px',
        body: (
          <Say label="Needs your ear">
            <p>Two things a measurement cannot settle:</p>
            <ul>
              <li>
                <span>The snare reverb in the bridge</span>
                <Link>Play</Link>
              </li>
            </ul>
          </Say>
        ),
      },
    ],
  },
  {
    name: 'Activity item',
    why: 'One action of the AI: what, why, and what was measured. Always those three.',
    top: true,
    cells: activityStates.map((state) => ({
      label: stateWords[state],
      style: 'width:300px',
      body: (
        <Activity
          state={state}
          what={'Guitars \u00b7 EQ'}
          reason={reasons[state] ?? 'Cut 3 dB at 3.1 kHz, so the vocal is clear in the chorus.'}
          measured={'Overlap 2\u20134 kHz 0.62 to 0.41'}
          time="14:31"
          links={state === 'kept' || state === 'changed' ? [{ label: 'Show' }, { label: 'Undo' }] : []}
        />
      ),
    })),
  },
  {
    name: 'Moment',
    why: 'One small move where the song changes, made from the song\u2019s own material. It says what it does and what was measured, and it is the user\u2019s to keep, drop or have tried again.',
    top: true,
    cells: [
      { label: 'Proposed', style: 'width:312px', body: <Moment state="proposed" where={'Into Chorus 1 \u00b7 bar 25'} words={'Drop-out: everything stops for the last beat before \u201cChorus 1\u201d.'} measured="Step into the section: +2.1 LU before, +3.6 LU with it" /> },
      { label: 'After \u201cTry another\u201d', style: 'width:312px', body: <Moment state="asking" where={'Into Chorus 1 \u00b7 bar 25'} words={'Drop-out: everything stops for the last beat before \u201cChorus 1\u201d.'} /> },
      { label: 'While it tries', style: 'width:312px', body: <Moment state="trying" where={'Into Chorus 1 \u00b7 bar 25'} words="Another move, in place of the drop-out. Your word: softer." /> },
      { label: 'Kept', style: 'width:312px', body: <Moment state="kept" where={'Into Chorus 2 \u00b7 bar 49'} words={'Echo throw: the last beat of \u201cLead vocal\u201d before \u201cChorus 2\u201d rings on into it.'} /> },
      { label: 'Dropped', style: 'width:312px', body: <Moment state="dropped" where={'Into Bridge \u00b7 bar 57'} words={'Tail: the last bar of \u201cGuitars\u201d rings out in reverb over the start of \u201cBridge\u201d.'} /> },
    ],
  },
  {
    name: 'Stage progress',
    why: 'Four stages, always all four, always in this order.',
    cells: [
      { label: 'Working', body: <Stages items={[{ name: 'Prepare', state: 'kept', note: 'kept' }, { name: 'Arrange', state: 'kept', note: 'kept as it was' }, { name: 'Mix', state: 'now', note: 'edit 6 of 40' }, { name: 'Master', state: 'todo', note: 'to come' }]} /> },
      { label: 'Waiting for approval', body: <Stages items={[{ name: 'Prepare', state: 'kept', note: 'kept' }, { name: 'Arrange', state: 'kept', note: 'kept' }, { name: 'Mix', state: 'waiting', note: 'your turn' }, { name: 'Master', state: 'todo', note: 'to come' }]} /> },
      { label: 'Paused, failed', body: <Stages items={[{ name: 'Mix', state: 'paused', note: 'plan limit' }, { name: 'Master', state: 'failed', note: 'could not start' }]} /> },
    ],
  },
  {
    name: 'Finished stage',
    why: 'A stage that is finished and approved is one line, so the panel stays short. Pressed, it folds out to every step of the stage, each with its reason, what was measured and its links, as they stood.',
    top: true,
    cells: [
      { label: 'Folded', style: 'width:312px', body: <Fold name="Prepare" words="3 edits kept" /> },
      { label: 'With one taken back', style: 'width:312px', body: <Fold name="Mix" words="23 edits kept, 1 reverted" /> },
      {
        label: 'Folded out',
        style: 'width:312px',
        body: (
          <Fold name="Prepare" words="2 edits kept" open>
            <Activity state="kept" what={'All tracks \u00b7 gain'} reason={'Set every track to peak near \u221212 dB, so the mix starts with room.'} measured={'Loudest peak \u22123.1 to \u221212.0 dB'} time="14:02" links={[{ label: 'Show' }, { label: 'Undo' }]} />
            <Activity state="kept" what={'Bass DI \u00b7 timing'} reason="Moved 4 ms earlier to line up with the amp track." measured={'Phase match 0.71 to 0.96'} time="14:03" links={[{ label: 'Show' }, { label: 'Undo' }]} />
          </Fold>
        ),
      },
    ],
  },
  {
    name: 'Steps, action, drop area, task, note',
    why: 'The way in: from files to a running project.',
    top: true,
    cells: [
      { label: 'Steps', body: <Steps items={['Open', 'Check', 'Brief', 'Run']} on={1} /> },
      { label: 'Action', style: 'width:320px', body: <Action icon="folder-open" title="Open an Ableton project">Nothing in it is changed.</Action> },
      { label: 'Hover', style: 'width:300px', body: <Action icon="file-audio" title="Start from audio files" shown="hover">WAV, AIFF, FLAC, MP3 or Ogg.</Action> },
      { label: 'Drop area', style: 'width:260px', body: <Drop>Or drop a folder or files here</Drop> },
      { label: 'With files over it', style: 'width:260px', body: <Drop over>Let go to import 23 files</Drop> },
      {
        label: 'Task: done, doing, problem, failed, to come',
        style: `width:260px;${column};gap:10px`,
        body: (
          <>
            <Task state="done" title="Read the Set" note="15 tracks, 8 locators" />
            <Task state="doing" title="Copying the audio" note="31 of 46 files">
              <Progress done={13} total={20} />
            </Task>
            <Task state="problem" title="2 tracks are MIDI" note="Choose on the right." />
            <Task state="failed" title="Could not read the Set" note="It is not a Live Set." />
            <Task state="todo" title="Find parts and variants" />
          </>
        ),
      },
      {
        label: 'Note',
        style: `width:300px;${column};gap:8px`,
        body: (
          <>
            <Note icon="lock"><b>Audio never leaves this computer.</b> Only names and measurements go to the model.</Note>
            <Note icon="info">Stems all start at bar 1.</Note>
          </>
        ),
      },
    ],
  },
  {
    name: 'Track header',
    why: 'Solo and mute are for listening only. "As is" locks the track against the AI. The line shows the level the track is set to: a tick, not a handle, since it is not moved here.',
    cells: [
      { label: 'Audio', style: row33, body: vocal() },
      { label: 'Selected', style: row33, body: vocal({ selected: true }) },
      { label: 'Bus', style: row33, body: guitars() },
      { label: 'The AI is changing it', style: row33, body: guitars({ state: 'now' }) },
      { label: 'Changed', style: row33, body: vocal({ state: 'changed' }) },
      { label: 'Something failed', style: row33, body: guitars({ state: 'failed' }) },
      { label: 'Left as is', style: row33, body: vocal({ name: 'Lead guitar', colour: '06', locked: true }) },
      { label: 'Solo', style: row33, body: vocal({ solo: true }) },
      { label: 'Muted', style: row33, body: vocal({ muted: true }) },
      { label: 'Master: cannot be locked', style: row33, body: guitars({ name: 'Master', kind: 'master', colour: 'neutral', volumeDb: 0 }) },
      { label: 'Turned all the way down', style: row33, body: vocal({ volumeDb: -60 }) },
      { label: 'On a large screen, with its pan and a meter', style: 'width:384px;--row:48px', body: vocal({ level: 0.7, withMeter: true, pan: -0.3 }) },
    ],
  },
  {
    name: 'Clip and automation',
    why: 'Read-only: no handles, no points. A locked clip has a dashed edge. What the AI is changing has brackets.',
    cells: [
      { label: 'Clip', body: <ClipDemo label="A clip of Guitar L" scene={clipScene('gl')} /> },
      { label: 'On a track left as is', body: <ClipDemo label="A clip with a dashed edge" scene={clipScene('gl', { locked: true })} /> },
      { label: 'Bus: the sum, fainter, no body', body: <ClipDemo label="The sum of the guitars" scene={clipScene('gtrs')} /> },
      { label: 'The AI is changing it', body: <ClipDemo label="A clip with brackets round it" scene={clipScene('gl', { now: true })} /> },
      { label: 'With automation', body: <ClipDemo label="A clip with a curve over it" scene={clipScene('gl', { curve: demoCurve })} /> },
      { label: 'The AI is writing automation', body: <ClipDemo label="A clip with a curve in the signal colour" scene={clipScene('gl', { curve: demoCurve, curveNow: true })} /> },
    ].map((cell) => ({ ...cell, canvas: true })),
  },
  {
    name: 'Timeline',
    why: 'Sections and bar numbers on top, the energy line under them, one lane per track, a beat grid of dots. Clicking moves the playhead; nothing in it can be dragged.',
    cells: [
      {
        label: 'With the AI at work on one lane, the bars it is measuring, a loop, and the playhead',
        canvas: true,
        body: (
          <TimelineCanvas
            label="A timeline with the Guitars lane being changed, Chorus 1 being measured, and a loop over Chorus 2."
            scene={songScene(compactLanes, { playhead: 27.3, now: 'gtrs', measure: 'C1', loop: [49, 56] })}
          />
        ),
      },
    ],
  },
  {
    name: 'Energy line',
    why: 'How loud the whole song is, bar by bar: a thin band under the sections, always there. It shows at a glance where the song sags and where it never lifts. While the AI changes the song, the line as it was stays, dashed. A small mark stands where a moment was added.',
    cells: [
      {
        label: 'The song as it is, with the playhead over it',
        body: <TimelineCanvas label="The sections of a song with its loudness under them, bar by bar: low in the intro and the bridge, highest in the last chorus." scene={songScene(compactLanes, { rulerOnly: true, playhead: 41 })} />,
      },
      {
        label: 'The AI is arranging: as it was, dashed, and as it is now',
        body: <TimelineCanvas label="The same while the AI arranges: the line as it was is dashed and flatter, the new one is in the AI\u2019s colour." scene={songScene(compactLanes, { rulerOnly: true, playhead: 41, energy: 'changing' })} />,
      },
      {
        label: 'Done, and the pointer over Verse 2: its loudness in place of its bar',
        body: <TimelineCanvas label="The same once the AI is done, with the loudness of Verse 2 read out in its box." scene={songScene(compactLanes, { rulerOnly: true, playhead: 41, energy: 'changed', read: 'V2' })} />,
      },
      {
        label: 'With its moments: bar 25 waits for Keep or Drop, bar 33 is being tried again, bars 49 and 65 are kept',
        body: (
          <TimelineCanvas
            label="The same with the moments marked where the song changes: one waits for the user, one is being tried again, two are kept."
            scene={songScene(compactLanes, { rulerOnly: true, playhead: 23, energy: 'changed', marks: [[25, 'waiting'], [33, 'now'], [49, 'kept'], [65, 'kept']] })}
          />
        ),
      },
    ].map((cell) => ({ ...cell, canvas: true })),
  },
  {
    name: 'Device card',
    why: 'A device on the selected track. Values are text: the AI sets them, the user reads them. A third-party plugin can open its own window.',
    top: true,
    cells: [
      {
        label: 'The AI is changing it',
        body: (
          <Card n={1} title="EQ" note="band 4 of 8" state="now" fixed>
            <EqGraph
              width={266}
              height={104}
              curve={eqDemo().after}
              before={eqDemo().before}
              now
              tag={{ hz: 3100, db: -3, text: '3.1 kHz' }}
              label="EQ curve: a 3 dB cut at 3.1 kHz is being made; the dashed line is the curve before."
            />
            <KeyValue name="Cut at 3.1 kHz" value={`${M}3.0 dB`} was="0.0" />
          </Card>
        ),
      },
      { label: 'Normal', style: `width:200px;${column}`, body: <Card n={2} title="Bus compressor"><KeyValue name="Ratio" value="2 : 1" /><KeyValue name="Threshold" value={`${M}16.0 dB`} /></Card> },
      { label: 'Bypassed', style: `width:220px;${column}`, body: <Card n={3} title="EQ" state="bypassed"><p>Bypassed by you. The AI leaves it alone.</p></Card> },
      { label: 'Missing', style: `width:240px;${column}`, body: <Card n={4} title="Wide Boy" maker="VST3" state="missing"><p>Its settings are kept until it is installed.</p></Card> },
      {
        label: 'Stopped working',
        style: `width:280px;${column}`,
        body: (
          <Card n={5} title="Tape Deck 2" maker="VST3" state="crashed">
            <p>Stopped working at 14:31 and is bypassed.</p>
            <div className="c-card-btns">
              <Button small icon="refresh-cw">Try again</Button>
            </div>
          </Card>
        ),
      },
      {
        label: 'Graph card',
        body: (
          <Card title="Before and after" note="spectrum" wide>
            <SpectrumGraph
              width={234}
              height={104}
              levels={spectrumDemo().after}
              before={spectrumDemo().before}
              band={{ colour: '11', fromHz: 2000, toHz: 4000 }}
              label={'Spectrum before (dashed) and after, with the lead vocal\u2019s band from 2 to 4 kHz marked.'}
            />
          </Card>
        ),
      },
    ],
  },
  {
    name: 'Meter',
    why: 'Steps, not a smooth bar. The mark is the target.',
    cells: [
      { label: 'In range', body: <Meter value={0.5} width={160} target={0.86} /> },
      { label: 'Hot', body: <Meter value={0.9} width={160} target={0.86} /> },
      { label: 'Clipped, held', body: <Meter value={1} width={160} target={0.86} clipped /> },
      { label: 'No signal', body: <Meter value={0} width={160} /> },
      { label: 'On a track', body: <Meter value={0.6} width={40} height={4} /> },
    ],
  },
  {
    name: 'Tooltip, toast, banner, dialog',
    why: 'A tooltip names a thing. A toast says something happened and goes away. A banner stays until the thing is dealt with. A dialog asks before something that cannot be undone.',
    top: true,
    cells: [
      { label: 'Tooltip', body: <><Tooltip>Leave Lead guitar as is</Tooltip><Tooltip keys="Space">Play</Tooltip></> },
      {
        label: 'Toast: done, plain, warning, failed',
        style: `${column};gap:8px;align-items:flex-start`,
        body: (
          <>
            <Toast kind="ok" action="Show folder">Exported 6 files</Toast>
            <Toast action="Redo">{'Undid Guitars \u00b7 EQ'}</Toast>
            <Toast kind="warn">Shaker has no audio and was left out</Toast>
            <Toast kind="danger" action="Choose another">Could not write to the export folder</Toast>
          </>
        ),
      },
      {
        label: 'Banner: warning, failure',
        style: `width:520px;${column};gap:8px`,
        body: (
          <>
            <Banner title="Your Claude plan has reached its limit" buttons={<Button icon="refresh-cw">Resume now</Button>}>The mix is paused after edit 17 of 40. It resets at 16:00.</Banner>
            <Banner title="A plugin stopped working" kind="danger" buttons={<Button>Try again</Button>}>Tape Deck 2 on Guitars is bypassed.</Banner>
          </>
        ),
      },
      {
        label: 'Dialog',
        body: (
          <Dialog title="Go back to Arrange?" buttons={<><Button>Cancel</Button><Button kind="primary">Go back to Arrange</Button></>}>
            <p>The mix so far is kept as a checkpoint named <b>Mix, 14:52</b>. You can return to it.</p>
          </Dialog>
        ),
      },
      {
        label: 'Dialog that destroys something',
        body: (
          <Dialog title="Delete the project Paper Boats?" danger buttons={<><Button>Cancel</Button><Button kind="danger" icon="trash-2">Delete project</Button></>}>
            <p>The project folder and its checkpoints are deleted. <b>Your original recordings are not touched.</b></p>
          </Dialog>
        ),
      },
    ],
  },
  {
    name: 'Empty, loading, error',
    why: 'One block for all three. It says what is the case and what can be done.',
    top: true,
    cells: [
      { label: 'Empty', body: <StateBlock kind="empty" title="No devices yet">The Mix stage adds EQ, compression and space where needed.</StateBlock> },
      { label: 'Loading', body: <StateBlock kind="loading" title="Reading the waveforms">9 of 14 tracks</StateBlock> },
      { label: 'Error', body: <StateBlock kind="error" title="The audio device is gone" action={<Button>Choose another device</Button>}>Scarlett 2i2 is not connected. Playback is stopped; nothing is lost.</StateBlock> },
    ],
  },
  {
    name: 'Table and tabs',
    why: 'Rows with the same things in the same places.',
    top: true,
    cells: [
      {
        label: 'Table: normal, selected, left out',
        style: 'width:520px',
        body: (
          <Table
            head={['Part', 'Role', 'Note']}
            columns="1fr 170px 1fr"
            rows={[
              { cells: [<b>Bass</b>, <Input value="Bass" kind="select" />, ''] },
              { state: 'selected', cells: [<b>Audio 14</b>, missingRole, <Tag kind="warn">Unclear name</Tag>] },
              { state: 'off', cells: [<b>Shaker</b>, 'Left out', <Tag>No audio given</Tag>] },
            ]}
          />
        ),
      },
      { label: 'Tabs', style: 'width:220px', body: <Tabs items={[{ name: 'Claude', icon: 'terminal', note: <Tag kind="ok">Signed in</Tag> }, { name: 'Audio', icon: 'volume-2' }, { name: 'Plugins', icon: 'plug' }]} on="Claude" /> },
    ],
  },
];

/** A style as the drawings write it, "width:296px;--row:33px", as React takes it. */
export function styleOf(text: string | undefined): CSSProperties | undefined {
  if (!text) return undefined;
  const style: Record<string, string> = {};
  for (const part of text.split(';')) {
    const at = part.indexOf(':');
    if (at < 0) continue;
    const name = part.slice(0, at).trim();
    style[name.startsWith('--') ? name : name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())] = part.slice(at + 1).trim();
  }
  return style as CSSProperties;
}

const idOf = (name: string): string => `c-${name.toLowerCase().replace(/[^a-z]+/g, '-')}`;

/** The gallery as a page. */
export function Gallery() {
  return (
    <>
      {gallery.map((group) => (
        <div key={group.name} className={`doc-comp ${group.top ? 'is-top' : ''}`} id={idOf(group.name)}>
          <div className="doc-comp-head">
            <b>{group.name}</b>
            <span className="mut">{group.why}</span>
          </div>
          <div className="doc-comp-body gk">
            {group.cells.map((cell, i) => (
              <div key={i} className="doc-cell" style={styleOf(cell.style)} data-canvas={cell.canvas ? '' : undefined}>
                {cell.body}
                <span className="lab">{cell.label}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
