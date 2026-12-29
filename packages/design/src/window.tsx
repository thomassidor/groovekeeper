// The parts of the main window, as React components. Like the components they are made of, each gives the markup
// of its drawing in docs/identity.html (scripts/identity/main.mjs) and takes its looks from the same styles; the
// tests hold them against each other. They show what they are given and say what was pressed: where it comes from
// and what a press does is the app's business (apps/desktop/src/window).
import { Button, Lab, Meter, Num, Stages, type Stage } from './components.tsx';
import { mark } from './icons.ts';

/** The mark, as the top bar has it: one colour. Its late square lights up only while the AI works. */
export function Mark({ working = false }: { working?: boolean }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" className="mark" width={mark.tile} height={mark.tile} viewBox={`0 0 ${mark.tile} ${mark.tile}`} aria-hidden="true" shapeRendering="crispEdges">
      {mark.squares.map(([x, y, late]) => (
        <rect key={`${x} ${y}`} x={x} y={y} width={mark.square} height={mark.square} fill={late && working ? 'var(--gk-color-signal-default)' : 'var(--gk-color-text-primary)'} />
      ))}
    </svg>
  );
}

export interface TopBarProps {
  /** The project's name. */
  name: string;
  /** The AI is working: the mark's late square is lit. */
  working?: boolean;
  playing?: boolean;
  /** A stretch is played round and round. */
  looping?: boolean;
  /** Where playback stands, as bar.beat and as time, and how long the song is: "27.2", "1:00.7", "3:32". */
  bar: string;
  time: string;
  length: string;
  /** "104 bpm" and "A major". */
  tempo: string;
  musicalKey: string;
  /** The level of what plays, from 0 to 1, with the target's place where there is one. */
  level: number;
  target?: number;
  clipped?: boolean;
  /** With their units: "−17.4 LUFS", "−5.2 dBTP". null: not measured. */
  loudness: string | null;
  peak: string | null;
  /** What `peak` is, in words, where its unit does not say it. */
  peakMeans?: string;
  stages: readonly Stage[];
  /** Without these, a button is "not now". */
  onPlay?: () => void;
  onStop?: () => void;
  onLoop?: () => void;
}

const notMeasured = '\u2013';

/** The top of the window: the project, transport, where playback stands, how loud it is, and the four stages. */
export function TopBar({ name, working, playing = false, looping = false, bar, time, length, tempo, musicalKey, level, target, clipped, loudness, peak, peakMeans, stages, onPlay, onStop, onLoop }: TopBarProps) {
  return (
    <header className="w-top">
      <div className="w-brand">
        <Mark working={working} />
        <span className="w-proj" data-gk="project-name">{name}</span>
      </div>
      <div className="w-transport" role="group" aria-label="Transport">
        <Button icon="play" on={playing} title="Play" disabled={!onPlay} onPress={onPlay} />
        <Button icon="square" title="Stop" disabled={!onStop} onPress={onStop} />
        <Button icon="repeat" on={looping} title="Loop" disabled={!onLoop} onPress={onLoop} />
      </div>
      <div className="w-pos">
        <Num className="big" data-gk="bar">{bar}</Num>
        <Lab>bar</Lab>
      </div>
      <div className="w-pos">
        <Num className="big" data-gk="time">{time}</Num>
        <Lab data-gk="length">{`of ${length}`}</Lab>
      </div>
      <div className="w-pos">
        <Num className="mid" data-gk="tempo">{tempo}</Num>
        <Lab data-gk="key">{musicalKey}</Lab>
      </div>
      <div className="w-loud">
        <Lab>Loudness</Lab>
        <Meter value={level} width={110} target={target} clipped={clipped} />
        <Num data-gk="loudness" title={loudness === null ? 'Not measured yet' : undefined}>{loudness ?? `${notMeasured} LUFS`}</Num>
        <Num className="mut" data-gk="peak" title={peak === null ? 'Not measured yet' : peakMeans}>{peak ?? `${notMeasured} dBTP`}</Num>
      </div>
      <Stages items={stages} />
    </header>
  );
}
