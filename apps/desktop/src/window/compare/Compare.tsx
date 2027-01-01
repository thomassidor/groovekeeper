// A/B: two versions of the project, heard in turn while it plays (SPEC section 9: "switch between any two
// checkpoints during playback without a gap, at matched loudness"). It takes the detail panel's place while a
// comparison is on, whoever started it.
//
// The engine renders both versions and plays them from the renders; the window says which is heard, how loud each
// was measured, and what the louder one is turned down by. Range, true peak and the spectrum come with the
// measurements.
import { useEffect, useState } from 'react';
import { Button, Card, Detail, DetailSpace, Input, KeyValue, Segments, Tag } from '../../../../../packages/design/src/index.ts';
import type { ComparedSide, Comparing, LogEntry, Project } from '../../../../../packages/protocol/src/generated.ts';
import { stepsBetween, timeOfDay } from '../activity/items.ts';
import { theStore, useStore } from '../use-store.ts';
import { barBeat, number } from '../words.ts';
import { matchWords, turnedDown } from './words.ts';

const dot = ' \u00b7 ';
const now = 'now';

/** A checkpoint as the list names it: its name and when it was made. */
function nameOf(checkpoint: { name: string; seq: number }, history: readonly LogEntry[] | null): string {
  const at = history?.find((entry) => entry.seq === checkpoint.seq)?.at;
  return at ? `${checkpoint.name}${dot}${timeOfDay(at)}` : checkpoint.name;
}

function Side({ letter, side, other, comparing, project, history }: { letter: 'A' | 'B'; side: ComparedSide; other: ComparedSide; comparing: Comparing; project: Project; history: readonly LogEntry[] | null }) {
  const store = theStore();
  const [focused, setFocused] = useState(false);
  const heard = comparing.ready && comparing.hearing === letter.toLowerCase();
  const value = side.checkpoint?.id ?? now;
  const label = side.checkpoint ? nameOf(side.checkpoint, history) : 'The project now';
  // The newest first, as the last thing made is the likeliest to be compared
  const checkpoints = [...project.checkpoints].sort((one, two) => two.seq - one.seq);

  const pick = (picked: string): void => {
    const mine = picked === now ? null : picked;
    const theirs = other.checkpoint?.id ?? null;
    void store.command('transport.compare', letter === 'A' ? { a: mine, b: theirs } : { a: theirs, b: mine });
  };

  return (
    <Card title={letter} note={[side.checkpoint ? 'checkpoint' : 'as it is', heard ? 'playing' : ''].filter(Boolean).join(dot)} fixed>
      <span className="cmp-pick">
        {/* The drawn field is for the eye: the list over it is the one a screen reader is told of */}
        <span className="cmp-drawn" aria-hidden="true">
          <Input kind="select" value={label} shown={focused ? 'focus' : undefined} />
        </span>
        <select aria-label={`Version ${letter}`} data-gk={`compare-${letter.toLowerCase()}`} value={value} onChange={(event) => pick(event.currentTarget.value)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
          <option value={now}>The project now</option>
          {checkpoints.map((checkpoint) => (
            <option key={checkpoint.id} value={checkpoint.id}>
              {nameOf(checkpoint, history)}
            </option>
          ))}
        </select>
      </span>
      <KeyValue name="Loudness" value={side.loudnessLufs !== null ? `${number(side.loudnessLufs)} LUFS` : comparing.ready ? 'silent' : 'not measured yet'} />
      {comparing.ready && comparing.matched && <KeyValue name="Played" value={turnedDown(side.gainDb) ? `${number(-side.gainDb)} dB quieter` : 'as it is'} />}
    </Card>
  );
}

export function Compare({ comparing, project }: { comparing: Comparing; project: Project }) {
  const store = theStore();
  const history = useStore((view) => view.history);
  const progress = useStore((view) => view.compareProgress);
  const hear = (side: 'a' | 'b' | 'project'): void => void store.command('transport.hear', { side });

  // The A and B keys switch sides while nothing is being typed into
  const ready = comparing.ready;
  useEffect(() => {
    if (!ready) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
      const typing = event.target instanceof HTMLElement && (event.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName));
      const key = event.key.toLowerCase();
      // (A page that lies over the main window has the keys while it is there)
      if (typing || theStore().get().briefing || (key !== 'a' && key !== 'b')) return;
      event.preventDefault();
      void theStore().command('transport.hear', { side: key });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ready]);
  // Escape closes the comparison, as its cross does, unless what has the focus took the key for itself
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (theStore().get().briefing || (event.target instanceof Element && event.target.closest('select, input, textarea'))) return;
      event.preventDefault();
      void theStore().command('transport.hear', { side: 'project' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const match = matchWords(comparing, progress);
  const seqOf = (side: ComparedSide): number => side.checkpoint?.seq ?? history?.[0]?.seq ?? 0;
  const between = history ? stepsBetween(history, seqOf(comparing.a), seqOf(comparing.b)) : null;
  const signature = project.timeSignature;
  const over = comparing.over ? `bars ${barBeat(comparing.over.fromBeats, signature).split('.')[0]} to ${barBeat(Math.max(comparing.over.fromBeats, comparing.over.toBeats - 1e-6), signature).split('.')[0]}` : 'the whole song';

  return (
    <Detail
      label="Compare"
      head={
        <>
          <span className="dt-title">Compare</span>
          <Segments items={['A', 'B']} on={comparing.hearing.toUpperCase()} disabled={!ready} onChange={(side) => hear(side === 'A' ? 'a' : 'b')} />
          <span data-gk="compare-match" data-ready={ready}>
            <Tag icon="gauge" kind={match.warn ? 'warn' : undefined}>
              {match.text}
            </Tag>
          </span>
          <DetailSpace />
          <Button small icon="x" onPress={() => hear('project')}>
            Close
          </Button>
        </>
      }
    >
      <Side letter="A" side={comparing.a} other={comparing.b} comparing={comparing} project={project} history={history} />
      <Side letter="B" side={comparing.b} other={comparing.a} comparing={comparing} project={project} history={history} />
      <Card title="What changed">
        {between && <KeyValue name="Steps between" value={String(between.steps)} />}
        {between && <KeyValue name="Tracks changed" value={`${between.tracks} of ${project.tracks.length}`} />}
        <KeyValue name="Measured over" value={over} />
        <p>Switch with the A and B buttons or keys while it plays. There is no gap.</p>
      </Card>
    </Detail>
  );
}
