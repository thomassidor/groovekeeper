// Under the gallery: a few components with something to do, to try by hand and by the tests. The gallery above
// shows how each state looks; this shows that the states are reached: by the pointer, by Tab, by Enter and Space.
import { useState } from 'react';
import { Button, Check, Choice, Field, Input, Segments, Switch, Tabs, TrackHeader } from '../src/index.ts';

export function Live() {
  const [presses, setPresses] = useState(0);
  const [follow, setFollow] = useState(false);
  const [stems, setStems] = useState(false);
  const [side, setSide] = useState('A');
  const [tab, setTab] = useState('Claude');
  const [mode, setMode] = useState('Staged');
  const [brief, setBrief] = useState('');
  const [track, setTrack] = useState({ solo: false, muted: false, locked: false, selected: false });

  return (
    <div className="doc-comp is-top doc-live" id="live">
      <div className="doc-comp-head">
        <b>Try them</b>
        <span className="mut">The same components with something to do. Tab moves between them; Enter or Space presses.</span>
      </div>
      <div className="doc-comp-body gk">
        <div className="doc-cell" data-gk="live-button">
          <Button onPress={() => setPresses(presses + 1)}>Press</Button>
          <Button disabled onPress={() => setPresses(presses + 100)}>Not now</Button>
          <span className="doc-live-said num" data-gk="presses">{String(presses)}</span>
          <span className="lab">Button</span>
        </div>
        <div className="doc-cell" data-gk="live-switch">
          <Switch on={follow} onChange={setFollow}>Follow AI</Switch>
          <Check on={stems} onChange={setStems}>Stems</Check>
          <span className="lab">Switch and checkbox</span>
        </div>
        <div className="doc-cell" data-gk="live-segments">
          <Segments items={['A', 'B']} on={side} onChange={setSide} />
          <span className="lab">Segments</span>
        </div>
        <div className="doc-cell" data-gk="live-choice" style={{ width: '240px', display: 'flex', flexDirection: 'column' }}>
          <Choice title="Staged" on={mode === 'Staged'} onPress={() => setMode('Staged')}>The AI stops after each stage.</Choice>
          <Choice title="Just finish it" on={mode === 'Just finish it'} onPress={() => setMode('Just finish it')}>All four stages run without stopping.</Choice>
          <span className="lab">Choice</span>
        </div>
        <div className="doc-cell" data-gk="live-input" style={{ width: '240px' }}>
          <Field label="Brief" help={brief ? `${brief.length} characters` : 'Type here.'}>
            <Input value={brief} placeholder="Say what to change" label="Brief" onChange={setBrief} />
          </Field>
          <span className="lab">Input</span>
        </div>
        <div className="doc-cell" data-gk="live-tabs" style={{ width: '220px' }}>
          <Tabs items={[{ name: 'Claude', icon: 'terminal' }, { name: 'Audio', icon: 'volume-2' }, { name: 'Plugins', icon: 'plug' }]} on={tab} onChange={setTab} />
          <span className="lab">Tabs</span>
        </div>
        <div className="doc-cell" data-gk="live-track" style={{ width: '296px', ['--row' as string]: '33px' }}>
          <TrackHeader
            name="Lead vocal"
            kind="audio"
            colour="11"
            {...track}
            onSolo={() => setTrack((now) => ({ ...now, solo: !now.solo }))}
            onMute={() => setTrack((now) => ({ ...now, muted: !now.muted }))}
            onLock={(locked) => setTrack((now) => ({ ...now, locked }))}
            onSelect={() => setTrack((now) => ({ ...now, selected: !now.selected }))}
          />
          <span className="lab">Track header</span>
        </div>
      </div>
    </div>
  );
}
