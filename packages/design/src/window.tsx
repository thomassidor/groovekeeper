// The parts of the main window, as React components. Like the components they are made of, each gives the markup
// of its drawing in docs/identity.html (scripts/identity/main.mjs) and takes its looks from the same styles; the
// tests hold them against each other. They show what they are given and say what was pressed: where it comes from
// and what a press does is the app's business (apps/desktop/src/window).
import type { CSSProperties, FocusEvent, KeyboardEvent, ReactNode, Ref } from 'react';
import { Button, Icon, Lab, Meter, Num, Sign, Stages, Switch, type Stage } from './components.tsx';
import { mark, stateWords } from './icons.ts';

/** The mark, as the top bar has it: its late square in the signal colour, as the logo has it. While the AI works that square pulses. */
export function Mark({ working = false }: { working?: boolean }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" className="mark" width={mark.tile} height={mark.tile} viewBox={`0 0 ${mark.tile} ${mark.tile}`} aria-hidden="true" shapeRendering="crispEdges">
      {mark.squares.map(([x, y, late]) => (
        <rect key={`${x} ${y}`} x={x} y={y} width={mark.square} height={mark.square} className={late && working ? 'gk-pulse' : undefined} fill={late ? 'var(--gk-color-signal-default)' : 'var(--gk-color-text-primary)'} />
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
  /** What the meter shows, where it is not loudness that moves it. */
  meterLabel?: string;
  /** In the app: the name, which is cut where it is long, says itself in full when pointed at. */
  hints?: boolean;
  /** With it, the bar ends in a button that opens the settings. */
  onSettings?: () => void;
  /**
   * With it, the mark and the project's name are a button that opens the app's menu (open, export, settings): it is
   * told where the button's lower left corner is, which is where a menu opens.
   */
  onMenu?: (at: { x: number; y: number }) => void;
  /** The bar's own element, for whoever keeps it inside its width (keepsInside). */
  frame?: Ref<HTMLElement>;
}

// What the bar gives up where it is too narrow for all of it, in this order: the tempo and key, which do not
// change while one works, and some of the air between its parts; then the words under the stages, whose signs stay.
const givesWay = ['is-tight', 'is-tighter'] as const;

/**
 * Keeps the bar inside its width, from now until what it gives back is called. It is measured, not worked out from
 * the window's size: how much room the bar needs changes with what the stages say, and how much it has with what
 * stands in its corners (in the app, the system's buttons for the window).
 */
export function keepsInside(bar: HTMLElement): () => void {
  if (typeof ResizeObserver === 'undefined') return () => undefined;
  const fits = (): boolean => {
    const last = bar.lastElementChild;
    if (!last) return true;
    const style = getComputedStyle(bar);
    const end = bar.getBoundingClientRect().right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
    return last.getBoundingClientRect().right + parseFloat(getComputedStyle(last).marginRight) <= end + 0.5;
  };
  // From all of it each time, so that what was left out comes back when there is room again. (The classes are put
  // on the element itself: what it is given as its class does not change, so nothing takes them off.)
  const fit = (): void => {
    bar.classList.remove(...givesWay);
    for (const less of givesWay) {
      if (fits()) break;
      bar.classList.add(less);
    }
  };
  const watch = new ResizeObserver(fit);
  watch.observe(bar);
  for (const part of bar.children) watch.observe(part);
  fit();
  return () => watch.disconnect();
}

const notMeasured = '\u2013';

/** The top of the window: the project, transport, where playback stands, how loud it is, and the four stages. */
export function TopBar({ name, working, playing = false, looping = false, bar, time, length, tempo, musicalKey, level, target, clipped, loudness, peak, peakMeans, stages, onPlay, onStop, onLoop, meterLabel = 'Loudness', hints, onSettings, onMenu, frame }: TopBarProps) {
  const brand = (
    <>
      <Mark working={working} />
      <span className="w-proj" data-gk="project-name" title={hints && !onMenu ? name : undefined}>{name}</span>
      {/* The sign that the name opens a menu */}
      <Icon name="chevron-down" size={12} />
    </>
  );
  return (
    <header className="w-top" ref={frame}>
      {onMenu ? (
        // The button is as wide as the mark, the name and the sign: the rest of the place kept for them, up to the
        // transport, opens nothing (and is where the window is moved by)
        <div className="w-brand">
        <button
          type="button"
          className="w-brand w-brand-menu"
          aria-haspopup="menu"
          title={`${name}. Menu: open or import, export, settings`}
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            onMenu({ x: box.left, y: box.bottom });
          }}
        >
          {brand}
        </button>
        </div>
      ) : (
        <div className="w-brand">{brand}</div>
      )}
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
        <Lab>{meterLabel}</Lab>
        <Meter value={level} width={110} target={target} clipped={clipped} />
        <Num data-gk="loudness" title={loudness === null ? 'Not measured yet' : undefined}>{loudness ?? `${notMeasured} LUFS`}</Num>
        <Num className="mut" data-gk="peak" title={peak === null ? 'Not measured yet' : peakMeans}>{peak ?? `${notMeasured} dBTP`}</Num>
      </div>
      <Stages items={stages} />
      {onSettings && <Button icon="settings" title="Settings" onPress={onSettings} />}
    </header>
  );
}

export interface TrackAreaProps {
  /** Whether the view follows what the AI is at. null: there is no AI at work to follow. */
  followAi: boolean | null;
  onFollowAi?: (on: boolean) => void;
  /** The track headers, one for each row, in order. */
  headers: ReactNode;
  /** How far the rows are scrolled down, in pixels: the headers go with their rows. */
  scrollY?: number;
  /** The lanes: the timeline, and what is said over it. */
  children?: ReactNode;
  /** With it, two small buttons at the foot of the lanes show more or less of the song: +1 is in, −1 is out. */
  onZoom?: (step: 1 | -1) => void;
  /** In the app: switches note mode on or off. In it, a click or a drag in the timeline says where a note for the AI goes. */
  onNote?: () => void;
  /** Note mode is on. */
  noting?: boolean;
  /** Which of the two cannot go further: "in", "out" or both. */
  zoomEnds?: { in: boolean; out: boolean };
  /** With it, buttons beside those make the rows lower or taller, or as tall as lets all of them fill the panel. */
  onRows?: (step: 1 | -1 | 'fit') => void;
  /** Which of lower and taller cannot go further, and whether the rows fill the panel now. */
  rowsEnds?: { lower: boolean; taller: boolean; fit: boolean };
  /** How tall a row is, in pixels, where it is not the layout's own height. */
  rowHeight?: number;
  /** A key pressed with the focus somewhere in the track headers: for the app's own keys that go from row to row. */
  onRowsKey?: (event: KeyboardEvent<HTMLDivElement>) => void;
  /** Something in the track headers took the focus: for the app to bring its row into the picture. */
  onRowsFocus?: (event: FocusEvent<HTMLDivElement>) => void;
}

/** The timeline's panel: the track names with their switches on the left, the lanes on the right. */
export function TrackArea({ followAi, onFollowAi, headers, scrollY = 0, children, onZoom, onNote, noting, zoomEnds, onRows, rowsEnds, rowHeight, onRowsKey, onRowsFocus }: TrackAreaProps) {
  const follow = (
    <Switch on={followAi ?? false} disabled={followAi === null} onChange={onFollowAi}>
      Follow AI
    </Switch>
  );
  return (
    <section className="w-tl" aria-label="Timeline" style={rowHeight ? ({ '--row': `${rowHeight}px` } as CSSProperties) : undefined}>
      <div className="w-tl-head">
        <div className="w-tl-corner">
          {follow}
          <span className="w-cols">
            {/* What the line in the band beside it is: the energy line, under the sections */}
            <span className="w-cols-what">loudness</span>
            <span>listen</span>
            <span>as is</span>
          </span>
        </div>
        <div className="w-tl-rows" role="group" aria-label="Tracks" style={scrollY ? { transform: `translateY(${-scrollY}px)` } : undefined} onKeyDown={onRowsKey} onFocus={onRowsFocus}>
          {headers}
        </div>
      </div>
      <div className="w-tl-lanes">
        {children}
        {(onZoom || onRows || onNote) && (
          // How much is seen: at the foot of the lanes, where it is over no name and no number
          <div className="w-tl-view">
            {onNote && (
              <span className="w-tl-zoom" role="group" aria-label="Note for the AI">
                <Button small icon="message-square" on={!!noting} title="Note for the AI: press, then click a place in the timeline or drag across a track. At the playhead: C. A right-click is a note at any time." onPress={onNote}>
                  Note
                </Button>
              </span>
            )}
            {onRows && (
              <span className="w-tl-zoom" role="group" aria-label="Track height">
                <Lab>Rows</Lab>
                <Button small icon="minus" title="Lower rows" disabled={rowsEnds?.lower} onPress={() => onRows(-1)} />
                <Button small icon="plus" title="Taller rows" disabled={rowsEnds?.taller} onPress={() => onRows(1)} />
                <Button small on={!!rowsEnds?.fit} title="All tracks fill the panel" onPress={() => onRows('fit')}>
                  Fit
                </Button>
              </span>
            )}
            {onZoom && (
              <span className="w-tl-zoom" role="group" aria-label="Zoom">
                <Lab>Time</Lab>
                <Button small icon="minus" title={'Zoom out \u2212'} disabled={zoomEnds?.out} onPress={() => onZoom(-1)} />
                <Button small icon="plus" title="Zoom in +" disabled={zoomEnds?.in} onPress={() => onZoom(1)} />
              </span>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- the detail panel

/** The panel under the timeline: what is picked, in a line of words and a row of cards. */
export function Detail({ label = 'Selected track', head, bodyRef, children }: { label?: string; head: ReactNode; bodyRef?: Ref<HTMLDivElement>; children?: ReactNode }) {
  return (
    <section className="w-detail" aria-label={label}>
      <div className="dt-head">{head}</div>
      <div className="dt-body" ref={bodyRef}>
        {children}
      </div>
    </section>
  );
}

/** The first words of the detail panel: the name of what is picked, and what kind of thing it is. */
export function DetailTitle({ name, kind, colour }: { name: string; kind: string; /** The track's colour, "01" to "12" or "neutral": with it, its square stands before the name as in the track list. */ colour?: string }) {
  return (
    <>
      {colour && <i className={`sw tk-${colour}`} />}
      <span className="dt-title">{name}</span>
      <Lab>{kind}</Lab>
    </>
  );
}

/** At the right of the detail's first line: what the AI is doing to what is picked, or did. */
export function DetailState({ state, children }: { state: 'now' | 'changed' | 'failed'; children?: string }) {
  if (state === 'now') {
    return (
      <span className="dt-now">
        <Sign state="now" />
        {stateWords.now}
      </span>
    );
  }
  return (
    <span className={state === 'failed' ? 'dt-state is-failed' : 'dt-state'}>
      <Sign state={state} />
      {children}
    </span>
  );
}

/** What keeps the two ends of the detail's first line apart: what comes after it stands at the right. */
export function DetailSpace() {
  return <span className="dt-sp" />;
}

// ---------------------------------------------------------------- the agent panel

export interface AgentProps {
  /** The brief in the user's words, and under it what was chosen for the run. */
  brief: ReactNode;
  /** Something that stopped the work: a Banner. */
  banner?: ReactNode;
  /** Where the work stands and what the user can do now, in one line. */
  now?: ReactNode;
  /** The one button for that. */
  main?: ReactNode;
  /** What the AI did and says, oldest first: Fold, Activity, Message and Say. */
  children?: ReactNode;
  /** One line: the stage, the turns, the tokens. */
  status: ReactNode;
  /** Where the user writes to the AI. */
  input?: ReactNode;
  /** What else can be done, under the field. Left out, there is no row for it. */
  buttons?: ReactNode;
  streamRef?: Ref<HTMLDivElement>;
}

/** The panel on the right: what to do now on top, the brief, the stream of what was done, and the field to write in. */
export function Agent({ brief, banner, now, main, children, status, input, buttons, streamRef }: AgentProps) {
  return (
    <aside className="w-agent" aria-label="Agent">
      {(now || main) && (
        <section className="ag-now">
          <p className="ag-now-line">{now}</p>
          {main}
        </section>
      )}
      <section className="ag-brief">
        <Lab>Brief</Lab>
        {brief}
      </section>
      {banner}
      <div className="ag-stream" ref={streamRef}>
        {children}
      </div>
      <div className="ag-foot">
        <p className="ag-status num">{status}</p>
        {input}
        {buttons && <div className="ag-btns">{buttons}</div>}
      </div>
    </aside>
  );
}
