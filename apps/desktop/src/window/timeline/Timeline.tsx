// The timeline's panel with what the engine has: the track names with their switches, and beside them the lanes,
// painted on a canvas (packages/design). It is read-only. A click moves playback there; the wheel scrolls, and
// zooms about the pointer over the song and scrolls the tracks over their names; solo and mute are for listening only, "as is" keeps the AI off a track.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import {
  Button,
  LevelLine,
  PanMark,
  Meter,
  TimelineCanvas,
  TrackArea,
  TrackHeader,
  beatAtX,
  rowAtY,
  scrollLimits,
  xOfBeat,
  zoomAbout,
  type TimelineScene,
} from '../../../../../packages/design/src/index.ts';
import type { Listening } from '../../../../../packages/protocol/src/generated.ts';
import { trackColours } from '../colours.ts';
import { shownOrder } from '../track-order.ts';
import { theStore, useStore } from '../use-store.ts';
import type { View } from '../store.ts';
import { inputAsks } from '../agent/words.ts';
import { meterValue } from '../transport.ts';
import { count } from '../words.ts';
import { barsBetween, placeWords, type NoteAt } from './note.ts';
import { setAt } from './level.ts';
import { stageAtWork } from '../measured.ts';
import { energyOf, sectionLoudness } from './energy.ts';
import { PeakStore } from './peaks.ts';
import { songOf } from './scene.ts';

// How far in the picture goes: a beat this many pixels wide. How far out: the whole song in the panel.
const mostPxPerBeat = 96;
// After the user has scrolled, the picture stays where they put it for this long before it follows playback again
const leaveAloneMs = 2500;
/** How near an end of the loop the pointer has to be, in pixels, to take hold of it. */
const loopGrip = 6;
// Between two frames of the engine's meter (20 a second) the playhead goes on by itself, but never far
const mostGuessedSeconds = 0.1;
// How tall a row can be made, in pixels. Between them it goes in steps of about a third.
const lowestRow = 24;
const tallestRow = 160;
const rowSteps = [24, 33, 44, 58, 76, 100, 130, 160];
/** How tall the rows are: the layout's own height, a height that was chosen, or what lets all tracks fill the panel. */
type Rows = null | number | 'fit';
const rowsKey = 'gk.rows';
function rowsKept(): Rows {
  try {
    const kept = JSON.parse(localStorage.getItem(rowsKey) ?? 'null') as unknown;
    return kept === 'fit' || (typeof kept === 'number' && kept >= lowestRow && kept <= tallestRow) ? kept : null;
  } catch {
    return null; // nothing kept, or nowhere to keep it
  }
}

interface Looking {
  /** Pixels a beat. null: the whole song fits the panel. */
  pxPerBeat: number | null;
  scrollX: number;
  scrollY: number;
}

const toggled = (list: readonly string[], id: string): string[] => (list.includes(id) ? list.filter((one) => one !== id) : [...list, id]);

export function Timeline({ children }: { children?: ReactNode }) {
  const store = theStore();
  const project = useStore((view) => view.project);
  const transport = useStore((view) => view.transport);
  const meter = useStore((view) => view.meter);
  const selected = useStore((view) => view.selected);
  const enginePid = useStore((view) => (view.engine?.phase === 'ready' ? view.engine.pid : null));
  const can = enginePid !== null && !!project && !!transport;

  // ---- how large the lanes are, and the ruler and a row at this size of window
  const lanes = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0, ruler: 0, energy: 0, row: 0 });
  useLayoutEffect(() => {
    const element = lanes.current?.parentElement;
    if (!element) return;
    const measure = (): void => {
      // (the layout's own row height: read outside the panel, which may be given another one)
      const style = getComputedStyle(element.closest('.w-tl')?.parentElement ?? element);
      // The ruler is the sections and, under them, the energy line's band
      const energy = parseFloat(style.getPropertyValue('--energy')) || 0;
      const next = { width: Math.floor(element.clientWidth), height: Math.floor(element.clientHeight), ruler: parseFloat(style.getPropertyValue('--sections')) + energy, energy, row: parseFloat(style.getPropertyValue('--row')) };
      setSize((before) => (before.width === next.width && before.height === next.height && before.ruler === next.ruler && before.energy === next.energy && before.row === next.row ? before : next));
    };
    measure();
    const watching = new ResizeObserver(measure);
    watching.observe(element);
    return () => watching.disconnect();
  }, []);

  // ---- the project as the timeline shows it, and the outlines of its audio files as they come
  const [outlines, setOutlines] = useState(0);
  const projectId = project?.id ?? null;
  // A new project or a new engine gets a store of its own: what was asked of the old one is no longer waited for
  const outlinesOf = `${projectId} ${enginePid}`;
  const kept = useRef<{ of: string; store: PeakStore } | null>(null);
  if (kept.current?.of !== outlinesOf) {
    kept.current?.store.close();
    kept.current = { of: outlinesOf, store: new PeakStore((assetId) => store.ask('asset.getPeaks', { assetId }), () => setOutlines((n) => n + 1)) };
  }
  const peaks = kept.current.store;
  // The store asks again for an outline that is not ready: when the timeline is taken away, it stops asking.
  // (React, while developing and in the tests, takes every part away once and puts it back: the store is then
  // made anew by drawing once more.)
  const [, drawAgain] = useState(0);
  useEffect(() => {
    if (!kept.current) drawAgain((n) => n + 1);
    return () => {
      kept.current?.store.close();
      kept.current = null;
    };
  }, []);
  const song = useMemo(() => (project ? songOf(project, peaks) : null), [project, peaks]);

  // ---- how far it is zoomed and scrolled
  const [looking, setLooking] = useState<Looking>({ pxPerBeat: null, scrollX: 0, scrollY: 0 });
  const fit = song && size.width > 0 ? size.width / song.lengthBeats : 1;
  const pxPerBeat = Math.max(fit, looking.pxPerBeat ?? fit);
  // ---- how tall the rows are: the user's choice, kept from one time the app runs to the next
  const [rows, setRows] = useState<Rows>(rowsKept);
  const chooseRows = (next: Rows): void => {
    setRows(next);
    try {
      localStorage.setItem(rowsKey, JSON.stringify(next));
    } catch {
      // not kept, then: it holds while the window is open
    }
  };
  const rowCount = song?.rows.length ?? 0;
  // All tracks in the panel: what is left under the ruler, shared out, and never lower or taller than a row may be
  const fitRow = rowCount > 0 && size.height > size.ruler ? Math.max(lowestRow, Math.min(tallestRow, Math.floor((size.height - size.ruler) / rowCount))) : size.row;
  const rowHeight = rows === 'fit' ? fitRow : (rows ?? size.row);
  const stepRows = (step: 1 | -1 | 'fit'): void => {
    if (step === 'fit') return chooseRows(rows === 'fit' ? null : 'fit');
    const next = step > 0 ? rowSteps.find((one) => one > rowHeight) : [...rowSteps].reverse().find((one) => one < rowHeight);
    if (next) chooseRows(next);
  };
  const frame = { width: size.width, height: size.height, rulerHeight: size.ruler, rowHeight, pxPerBeat, lengthBeats: song?.lengthBeats ?? 0, rows: song?.rows ?? [] };
  const limits = scrollLimits(frame);
  const scrollX = Math.min(limits.x, looking.scrollX);
  const scrollY = Math.min(limits.y, looking.scrollY);

  // ---- where playback stands, going on between the engine's frames
  const playing = !!transport?.playing;
  const heard = useRef({ seconds: 0, at: 0, frame: meter });
  if (heard.current.frame !== meter && meter) heard.current = { seconds: meter.seconds, at: performance.now(), frame: meter };
  const [, setFrame] = useState(0);
  const leftAlone = useRef(0);
  let seconds = transport?.seconds ?? 0;
  if (playing && meter) {
    seconds = meter.seconds + Math.min(mostGuessedSeconds, Math.max(0, (performance.now() - heard.current.at) / 1000));
    seconds = Math.min(seconds, transport?.loop ? transport.loop.toSeconds : (transport?.lengthSeconds ?? seconds));
  }
  const playheadBeat = song ? song.tempo.beatsAt(seconds) : 0;

  // What the handlers below read, as it is now
  const now = useRef({ frame, limits, pxPerBeat, scrollX, scrollY, fit, playheadBeat, song });
  now.current = { frame, limits, pxPerBeat, scrollX, scrollY, fit, playheadBeat, song };

  // (Not under a page that lies over the window: nothing of the timeline is seen then)
  const covered = useStore((view) => view.briefing);
  useEffect(() => {
    if (!playing || covered) return;
    let next = requestAnimationFrame(function again() {
      setFrame((n) => n + 1);
      // Playback that leaves the picture takes the picture with it, unless the user has just put it elsewhere
      const { frame: f, limits: l, pxPerBeat: zoom, scrollX: x, playheadBeat: beat } = now.current;
      const at = beat * zoom - x;
      if (performance.now() - leftAlone.current > leaveAloneMs && f.width > 0 && (at < 0 || at > f.width - 8)) {
        setLooking((before) => ({ ...before, scrollX: Math.max(0, Math.min(l.x, beat * zoom - f.width * 0.1)) }));
      }
      next = requestAnimationFrame(again);
    });
    return () => cancelAnimationFrame(next);
  }, [playing, covered]);

  const scrollBy = (dx: number, dy: number): void => {
    const { limits: l, scrollX: x, scrollY: y } = now.current;
    setLooking((before) => ({ ...before, scrollX: Math.max(0, Math.min(l.x, x + dx)), scrollY: Math.max(0, Math.min(l.y, y + dy)) }));
  };
  const scrollTo = (x: number, y: number): void => {
    const { limits: l } = now.current;
    setLooking((before) => ({ ...before, scrollX: Math.max(0, Math.min(l.x, x)), scrollY: Math.max(0, Math.min(l.y, y)) }));
  };
  const zoomBy = (factor: number, x: number): void => {
    const { frame: f, pxPerBeat: zoom, scrollX: from, fit: least } = now.current;
    const next = zoomAbout({ pxPerBeat: zoom, scrollX: from }, x, factor, least, Math.max(least, mostPxPerBeat));
    const most = scrollLimits({ ...f, pxPerBeat: next.pxPerBeat }).x;
    // Zoomed all the way out is "the whole song", and stays that when the window is made wider
    setLooking((before) => ({ ...before, pxPerBeat: next.pxPerBeat <= least ? null : next.pxPerBeat, scrollX: Math.min(most, next.scrollX) }));
  };

  // The wheel: over the song it zooms in and out about the pointer, over the track names (or with Alt) it goes up
  // and down through the tracks; sideways, or with Shift, it goes through the song. With Ctrl it zooms wherever it
  // is, which is also what a pinch on a trackpad sends. Asked for by hand, since the page must be told not to
  // scroll or zoom itself.
  useEffect(() => {
    const element = lanes.current;
    const panel = element?.closest('.w-tl') ?? element;
    if (!element || !panel) return;
    const onWheel = (event: Event): void => {
      if (!(event instanceof WheelEvent)) return;
      event.preventDefault();
      leftAlone.current = performance.now();
      const step = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? now.current.frame.rowHeight : 1;
      const left = element.getBoundingClientRect().left;
      const zoom = (): void => zoomBy(Math.exp(-event.deltaY * step * 0.0025), Math.max(0, event.clientX - left));
      if (event.ctrlKey || event.metaKey) zoom();
      else if (event.shiftKey) scrollBy((event.deltaY + event.deltaX) * step, 0);
      else if (event.altKey || event.clientX < left) scrollBy(event.deltaX * step, event.deltaY * step);
      // Over the song: a turn that is more sideways than not goes through it, any other zooms
      else if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) scrollBy(event.deltaX * step, 0);
      else zoom();
    };
    panel.addEventListener('wheel', onWheel, { passive: false });
    return () => panel.removeEventListener('wheel', onWheel);
  }, []);

  // Where playback was last sent, until the engine says where it stands: a second key that comes before the answer
  // goes on from there, and not from the place the first one left
  const sentTo = useRef<number | null>(null);
  const answered = transport?.seconds;
  useEffect(() => {
    sentTo.current = null;
  }, [answered]);
  const seek = (beats: number): void => {
    const to = Math.max(0, beats);
    sentTo.current = to;
    // Sent to where playback stands already, the engine's answer changes nothing, and nothing above would forget
    // the place: it is forgotten when the answer is there, unless another key has sent it on meanwhile
    void store.command('transport.seek', { at: { beats: to } }).then(() => {
      if (sentTo.current === to) sentTo.current = null;
    });
  };

  // A click moves playback there and, in a track's lane, picks that track: the panel below then shows it
  const onClick = (event: MouseEvent<HTMLCanvasElement>): void => {
    // The click that ends a drag is not one: the drag moved the picture, or picked a stretch for a note
    if (dragged.current) return void (dragged.current = false);
    // In note mode a click points at the place the note is about
    if (noting) return noteHere(event);
    const box = event.currentTarget.getBoundingClientRect();
    const row = rowAtY({ rulerHeight: size.ruler, rowHeight, scrollY, rows: lined }, event.clientY - box.top);
    const track = row === null ? null : tracks?.[row];
    if (track) store.select(track.id);
    // Under the last track there is none to pick: a click there picks none
    else if (event.clientY - box.top >= size.ruler) store.select(null);
    if (!can) return;
    seek(beatAtX({ pxPerBeat, scrollX }, event.clientX - box.left));
  };

  // ---- the energy line: how loud the song is bar by bar, as measured of the mix; and while the AI is at a stage,
  // or its work waits for the user's word, the mix as it was where that stage began
  const mix = useStore((view) => view.measured.mix?.analysis ?? null);
  const stage = useStore((view) => stageAtWork(view.agent));
  const mixWas = useStore((view) => view.measured.mixAt);
  const was = stage?.fromCheckpointId && mixWas?.checkpointId === stage.fromCheckpointId ? mixWas.analysis : null;
  const energy = useMemo(() => energyOf(mix, was, stage?.status === 'running'), [mix, was, stage?.status]);
  // The moments, marked on it where each section begins: waiting for the user's word, being tried again, or kept
  const moments = useStore((view) => view.agent?.moments);
  const tryingAt = useStore((view) => view.agent?.tryingAt ?? null);
  const sectionBars = useStore((view) => view.project?.sections);
  const marks = useMemo(() => {
    const per = song?.beatsPerBar ?? 4;
    const beatOf = (sectionId: string, bar: number): number => ((sectionBars?.find((one) => one.id === sectionId)?.startBar ?? bar) - 1) * per;
    const standing = (moments ?? []).filter((one) => one.state !== 'dropped').map((one) => ({ beat: beatOf(one.sectionId, one.bar), kind: one.state === 'kept' ? ('kept' as const) : ('waiting' as const) }));
    // (while another is tried, the one it replaces is dropped and the new one is not there yet)
    const trying = tryingAt && sectionBars?.some((one) => one.id === tryingAt) && !(moments ?? []).some((one) => one.state !== 'dropped' && one.sectionId === tryingAt) ? [{ beat: beatOf(tryingAt, 1), kind: 'now' as const }] : [];
    return [...standing, ...trying];
  }, [moments, tryingAt, sectionBars, song?.beatsPerBar]);
  // The section the pointer is over, in the ruler: its loudness is read out in its box
  const [over, setOver] = useState<number | null>(null);
  const onMove = (event: MouseEvent<HTMLCanvasElement>): void => {
    const box = event.currentTarget.getBoundingClientRect();
    const beat = beatAtX({ pxPerBeat, scrollX }, event.clientX - box.left);
    const at = event.clientY - box.top < size.ruler && song ? song.sections.findIndex((section) => beat >= section.startBeat && beat < section.startBeat + section.lengthBeats) : -1;
    setOver(at < 0 ? null : at);
    setOverEnd(endAt(event.clientX - box.left, event.clientY - box.top) !== null);
  };
  const overSection = over !== null ? (project?.sections[over] ?? null) : null;
  const readWords = overSection ? sectionLoudness(mix, overSection.id) : null;
  const read = over !== null && readWords && song?.sections[over] ? { startBeat: song.sections[over].startBeat, words: readWords } : null;

  // ---- a note for the AI at a place in the song (a bar), or over a stretch of it (a section, a range of bars),
  // and on a track if it is about one. It is written in a small box at the place, and goes to the field where the
  // AI is written to, with the place said in front of it.
  const [noteAt, setNoteAt] = useState<NoteAt | null>(null);
  const [noteWords, setNoteWords] = useState('');
  const openNote = (beat: number, trackId: string | null, toBeat: number | null = null): void => {
    if (!song) return;
    setNoteAt({ beat: Math.max(0, Math.min(song.lengthBeats, beat)), toBeat, trackId });
    setNoteWords('');
    // The place is pointed at: note mode is over, and the pointer moves the picture again
    setNoting(false);
  };
  // Note mode: the Note button switches it on, and then a click, or a drag across a track's lane, says where the
  // note goes. Outside it a drag moves the picture, as the owner asked for (2027-01-02): a drag that opened a note
  // box was in the way of looking around. A right click is a note at that place at any time.
  const [noting, setNoting] = useState(false);
  const onContextMenu = (event: MouseEvent<HTMLCanvasElement>): void => {
    event.preventDefault();
    noteHere(event);
  };
  const noteHere = (event: MouseEvent<HTMLCanvasElement>): void => {
    if (!song || !project) return;
    const box = event.currentTarget.getBoundingClientRect();
    const y = event.clientY - box.top;
    const beat = beatAtX({ pxPerBeat, scrollX }, event.clientX - box.left);
    // On a section's name it is a note on that whole section: of the picked track, or of the song when none is
    const section = y < size.ruler - size.energy ? song.sections.find((one) => beat >= one.startBeat && beat < one.startBeat + one.lengthBeats) : undefined;
    if (section) return openNote(section.startBeat, selected, section.startBeat + section.lengthBeats);
    const row = Math.floor((y - size.ruler + scrollY) / rowHeight);
    // Elsewhere on the ruler it is a note on the song at that bar, on a row a note on that track there
    openNote(beat, y < size.ruler ? null : (project.tracks[row]?.id ?? null));
  };
  // A drag moves the picture: through the song sideways, through the tracks up and down. In note mode a drag
  // across a track's lane picks a stretch of that track, in whole bars, and opens the note for it. The window is
  // listened to while the button is down, so that the drag may leave the lanes.
  const [drag, setDrag] = useState<NoteAt | null>(null);
  const [panning, setPanning] = useState(false);
  const dragged = useRef(false);
  const seen = useRef({ pxPerBeat, scrollX });
  seen.current = { pxPerBeat, scrollX };
  const pan = (event: MouseEvent<HTMLCanvasElement>): void => {
    const from = { x: event.clientX, y: event.clientY, scrollX: now.current.scrollX, scrollY: now.current.scrollY };
    let moving = false;
    const moved = (at: globalThis.MouseEvent): void => {
      // A few pixels are a click with an unsteady hand
      if (!moving && Math.hypot(at.clientX - from.x, at.clientY - from.y) < 6) return;
      if (!moving) setPanning(true);
      moving = true;
      // (The picture is the user's for a while: playback does not take it along)
      leftAlone.current = performance.now();
      scrollTo(from.scrollX + from.x - at.clientX, from.scrollY + from.y - at.clientY);
    };
    const ended = (): void => {
      window.removeEventListener('mousemove', moved);
      window.removeEventListener('mouseup', ended);
      if (!moving) return;
      setPanning(false);
      dragged.current = true;
      // Released outside the lanes there is no click to take the mark away
      setTimeout(() => void (dragged.current = false), 0);
    };
    window.addEventListener('mousemove', moved);
    window.addEventListener('mouseup', ended);
  };
  // ---- the loop's two ends are moved by a drag in the ruler, each by itself and to whole bars (the owner,
  // 2027-01-02: "I want to be able to change loop start and stop points (by dragging the handles)"). While it is
  // dragged the loop is shown where it would be; the engine is told when the button is let go.
  const [loopDrag, setLoopDrag] = useState<{ fromBeat: number; toBeat: number } | null>(null);
  const [overEnd, setOverEnd] = useState(false);
  // (The engine keeps its places to the sample: a bar line can be a hair off)
  const whole = (beats: number): number => Math.round(beats * 1e6) / 1e6;
  const loopNow = loopDrag ?? (transport?.loop ? { fromBeat: whole(transport.loop.fromBeats), toBeat: whole(transport.loop.toBeats) } : null);
  const endAt = (x: number, y: number): 'from' | 'to' | null => {
    if (!loopNow || y < 0 || y >= size.ruler) return null;
    const [a, b] = [Math.abs(xOfBeat({ pxPerBeat, scrollX }, loopNow.fromBeat) - x), Math.abs(xOfBeat({ pxPerBeat, scrollX }, loopNow.toBeat) - x)];
    // (Where the two are close together, the nearer one)
    return a <= loopGrip && a <= b ? 'from' : b <= loopGrip ? 'to' : null;
  };
  const moveEnd = (end: 'from' | 'to', left: number): void => {
    if (!song || !loopNow) return;
    const per = song.beatsPerBar;
    const start = loopNow;
    const last = Math.max(start.toBeat, Math.ceil(song.lengthBeats / per) * per);
    let next = start;
    const moved = (at: globalThis.MouseEvent): void => {
      const bar = Math.round(beatAtX(seen.current, at.clientX - left) / per) * per;
      // A loop is a bar long at the least, and no end passes the other
      next = end === 'from' ? { fromBeat: Math.max(0, Math.min(start.toBeat - per, bar)), toBeat: start.toBeat } : { fromBeat: start.fromBeat, toBeat: Math.max(start.fromBeat + per, Math.min(last, bar)) };
      dragged.current = true;
      setLoopDrag(next);
    };
    const ended = (): void => {
      window.removeEventListener('mousemove', moved);
      window.removeEventListener('mouseup', ended);
      // Released outside the lanes there is no click to take the mark away
      setTimeout(() => void (dragged.current = false), 0);
      if (next.fromBeat === start.fromBeat && next.toBeat === start.toBeat) return setLoopDrag(null);
      void store.command('transport.setLoop', { loop: { from: { beats: next.fromBeat }, to: { beats: next.toBeat } } }).finally(() => setLoopDrag(null));
    };
    window.addEventListener('mousemove', moved);
    window.addEventListener('mouseup', ended);
  };
  const onMouseDown = (event: MouseEvent<HTMLCanvasElement>): void => {
    if (event.button !== 0 || !song || !project) return;
    dragged.current = false;
    const place = event.currentTarget.getBoundingClientRect();
    const end = can ? endAt(event.clientX - place.left, event.clientY - place.top) : null;
    if (end) return moveEnd(end, place.left);
    if (!noting) return pan(event);
    const box = event.currentTarget.getBoundingClientRect();
    const row = rowAtY({ rulerHeight: size.ruler, rowHeight, scrollY, rows: lined }, event.clientY - box.top);
    const track = row === null ? null : project.tracks[row];
    if (!track) return;
    const from = { x: event.clientX, beat: beatAtX(seen.current, event.clientX - box.left) };
    let over: NoteAt | null = null;
    const moved = (now: globalThis.MouseEvent): void => {
      // A few pixels are a click with an unsteady hand
      if (!over && Math.abs(now.clientX - from.x) < 6) return;
      over = { ...barsBetween(song, from.beat, beatAtX(seen.current, now.clientX - box.left)), trackId: track.id };
      setDrag(over);
    };
    const ended = (): void => {
      window.removeEventListener('mousemove', moved);
      window.removeEventListener('mouseup', ended);
      setDrag(null);
      if (!over) return;
      dragged.current = true;
      store.select(track.id);
      openNote(over.beat, over.trackId, over.toBeat);
      // Released outside the lanes there is no click to take the mark away
      setTimeout(() => void (dragged.current = false), 0);
    };
    window.addEventListener('mousemove', moved);
    window.addEventListener('mouseup', ended);
  };
  const notePlace = (): string => {
    if (!noteAt || !song || !project) return '';
    return placeWords(song, noteAt, project.tracks.find((one) => one.id === noteAt.trackId)?.name ?? null);
  };
  // In the box the place follows "Note for the AI": "bar 9 (0:18, Verse)", "on "Guitar", in Chorus (bars 17 to 24)"
  const noteLabel = (): string => {
    const place = notePlace();
    return place.startsWith('At ') ? place.slice(3) : `${place.slice(0, 1).toLowerCase()}${place.slice(1)}`;
  };
  const addNote = (): void => {
    const words = noteWords.trim();
    if (!words) return;
    store.note(`${notePlace()}: ${words}`);
    setNoteAt(null);
  };
  // The box is closed without a note: the keys go back to the timeline, where they were
  const noNote = (): void => {
    setNoteAt(null);
    lanes.current?.querySelector<HTMLElement>('canvas')?.focus();
  };
  // The stretch that is being dragged out, or that the open note is over, as a band on its lane (on all of them
  // when it is of the whole song)
  const band = drag ?? (noteAt?.toBeat != null ? noteAt : null);
  const bandRow = band?.trackId && project ? project.tracks.findIndex((one) => one.id === band.trackId) : -1;
  const bandTop = bandRow < 0 ? 0 : Math.max(size.ruler, size.ruler + bandRow * rowHeight - scrollY);
  const bandHigh = bandRow < 0 ? size.height : Math.max(0, size.ruler + (bandRow + 1) * rowHeight - scrollY - bandTop);

  // The track above or below the picked one, brought into the picture if it is outside it. With none picked: the
  // first going down, the last going up.
  const pickBy = (step: number): void => {
    const tracks = project?.tracks ?? [];
    if (tracks.length === 0) return;
    const at = tracks.findIndex((track) => track.id === selected);
    const next = at < 0 ? (step > 0 ? 0 : tracks.length - 1) : Math.max(0, Math.min(tracks.length - 1, at + step));
    store.select(tracks[next]!.id);
  };
  // The picked track is brought into the picture if it is outside it, however it was picked: by a key here, by
  // "Show" in the list, or by following the AI
  const pickedRow = selected ? (project?.tracks.findIndex((track) => track.id === selected) ?? -1) : -1;
  const intoView = (row: number): void => {
    if (row < 0) return;
    const { frame: f, limits: l, scrollY: y } = now.current;
    if (f.height <= 0 || f.rowHeight <= 0) return;
    const top = row * f.rowHeight;
    const shown = f.height - f.rulerHeight;
    if (top < y) setLooking((before) => ({ ...before, scrollY: top }));
    else if (top + f.rowHeight > y + shown) setLooking((before) => ({ ...before, scrollY: Math.min(l.y, top + f.rowHeight - shown) }));
  };
  useEffect(() => intoView(pickedRow), [pickedRow]);
  // A row whose button or switch takes the focus outside the picture, as with Tab, is brought into it. The browser
  // does not do that: the rows are moved, not scrolled, and the column they are in cannot be scrolled at all, so
  // that the names never stand beside the wrong lanes.
  const onRowsFocus = (event: FocusEvent<HTMLDivElement>): void => {
    const row = (event.target as Element).closest('.c-tr');
    if (row) intoView([...event.currentTarget.children].indexOf(row));
  };

  // With the timeline in focus: Left and Right move playback a bar, Home and End to the song's ends; Up and Down
  // pick the track above or below, Escape none; + and − zoom about the playhead, 0 shows the whole song
  const onKeyDown = (event: KeyboardEvent<HTMLCanvasElement>): void => {
    if (!song || event.ctrlKey || event.metaKey || event.altKey) return;
    const bars = (sentTo.current ?? playheadBeat) / song.beatsPerBar;
    // The engine keeps its place to the sample, which can be a hair before the bar line it was sent to
    const hair = 1e-3;
    const about = Math.max(0, Math.min(size.width, xOfBeat({ pxPerBeat, scrollX }, playheadBeat)));
    const does: Record<string, () => void> = {
      ArrowRight: () => can && seek((Math.floor(bars + hair) + 1) * song.beatsPerBar),
      ArrowLeft: () => can && seek((Math.ceil(bars - hair) - 1) * song.beatsPerBar),
      Home: () => can && seek(0),
      End: () => can && seek(song.endBeats),
      ArrowDown: () => pickBy(1),
      ArrowUp: () => pickBy(-1),
      Escape: () => (noting ? setNoting(false) : store.select(null)),
      '+': () => zoomBy(1.25, about),
      '=': () => zoomBy(1.25, about),
      '-': () => zoomBy(0.8, about),
      '0': () => setLooking((before) => ({ ...before, pxPerBeat: null, scrollX: 0 })),
      c: () => openNote(sentTo.current ?? playheadBeat, selected),
    };
    const what = does[event.key];
    if (!what) return;
    event.preventDefault();
    what();
  };

  // In the list of tracks Tab stops at one row only: the picked one, or the first while none is picked. From a
  // button or the switch of a row, Up and Down go to the same one in the row above or below, and pick that track.
  // (A row's S or switch may not be there to go to, as on the master: then the nearest that is.)
  const onRowsKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    if ((event.key !== 'ArrowDown' && event.key !== 'ArrowUp') || event.ctrlKey || event.metaKey || event.altKey) return;
    const controls = (row: Element | undefined): HTMLElement[] => [...(row?.querySelectorAll<HTMLElement>('[role="button"], [role="switch"]') ?? [])];
    const row = (event.target as Element).closest('.c-tr');
    const all = project?.tracks ?? [];
    if (!row || all.length === 0) return;
    event.preventDefault();
    const rows = [...event.currentTarget.children];
    const next = Math.max(0, Math.min(all.length - 1, rows.indexOf(row) + (event.key === 'ArrowDown' ? 1 : -1)));
    const at = controls(row).indexOf(event.target as HTMLElement);
    const there = controls(rows[next]);
    const reached = (one: HTMLElement | undefined): boolean => !!one?.hasAttribute('tabindex');
    const to = reached(there[at]) ? there[at] : (there.slice(0, Math.max(0, at)).reverse().find(reached) ?? there.find(reached));
    to?.focus({ preventScroll: true });
    store.select(all[next]!.id);
  };

  // ---- the track names and their switches
  // Solo and mute. The engine takes a moment to make what is heard anew, and a second press may come before it
  // has answered the first. So the presses add up here, the buttons show the sum at once, and the engine is sent
  // the sum as it stands each time it is free: no press is lost, and none undoes another.
  const [wanted, setWanted] = useState<Listening | null>(null);
  const listenState = useRef<{ wanted: Listening | null; sending: boolean }>({ wanted: null, sending: false });
  const listen = (list: 'solo' | 'mute', trackId: string): void => {
    const state = listenState.current;
    const had = state.wanted ?? store.get().transport?.listening;
    if (!had) return;
    const next = { ...had, [list]: toggled(had[list], trackId) };
    state.wanted = next;
    setWanted(next);
    if (state.sending) return;
    state.sending = true;
    void (async () => {
      let sent: Listening | null = null;
      let fine = true;
      while (fine && state.wanted !== sent) {
        sent = state.wanted!;
        fine = (await store.command('transport.setListening', { solo: sent.solo, mute: sent.mute })).ok;
      }
      state.sending = false;
      if (!fine) state.wanted = null;
      setSettled((n) => n + 1);
    })();
  };
  // Once the engine has it all, the buttons show what the engine says again: as soon as that is what was wanted,
  // or at once if it refused
  const [settled, setSettled] = useState(0);
  const listening = transport?.listening;
  useEffect(() => {
    const state = listenState.current;
    if (state.sending) return;
    const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id) => b.includes(id));
    if (state.wanted === null || (listening && same(listening.solo, state.wanted.solo) && same(listening.mute, state.wanted.mute))) {
      state.wanted = null;
      setWanted(null);
    }
  }, [listening, settled]);
  const shown = wanted ?? listening;
  const tracks = project?.tracks;
  const colours = useMemo(() => (project ? trackColours(project) : null), [project]);
  // The tracks the AI is changing this moment: named by the edit, or holding an effect or a clip it names
  const working = useStore((view) => view.agent?.working ?? null);
  const aiRuns = useStore((view) => !!view.agent?.running);
  // Whether there is a field to write to the AI in: before its first start there is none, and a note waits
  const aiHears = useStore((view) => !!view.agent && inputAsks(view.agent) !== null);
  const atWork = useMemo(() => {
    if (!working || !tracks) return [];
    return tracks
      .filter((track) => working.trackIds.includes(track.id) || track.plugins.some((plugin) => working.pluginIds.includes(plugin.id)) || track.clips.some((clip) => working.clipIds.includes(clip.id)))
      .map((track) => track.id);
  }, [working, tracks]);
  // Follow AI: the track it is at is the one that is picked, so that the detail panel shows what it changes
  const [follow, setFollow] = useState(true);
  const first = atWork[0];
  const nowRow = first && tracks ? tracks.findIndex((track) => track.id === first) : -1;
  useEffect(() => {
    if (follow && first) store.select(first);
  }, [follow, first, store]);
  // For the rows' level lines, which follow a volume curve to where playback stands: the song's tempo as it is now
  const beatsAt = useRef((seconds: number): number => seconds);
  beatsAt.current = (at) => (song ? song.tempo.beatsAt(at) : 0);
  // How deep each track stands under a bus it plays into (the store has them in the order they are shown in)
  const depths = useMemo(() => (tracks ? shownOrder(tracks).map((one) => one.depth) : []), [tracks]);
  const headers = useMemo(
    () =>
      tracks?.map((track, index) => (
        <TrackHeader
          key={track.id}
          depth={depths[index]}
          levelLine={<TrackSet index={index} beatsAt={beatsAt} />}
          meter={<TrackLevel index={index} />}
          name={track.name}
          kind={track.kind}
          colour={colours?.get(track.id) ?? 'neutral'}
          locked={track.locked}
          solo={!!shown?.solo.includes(track.id)}
          muted={!!shown?.mute.includes(track.id)}
          selected={track.id === selected}
          state={atWork.includes(track.id) ? 'now' : undefined}
          hints
          tabStop={track.id === (selected ?? tracks[0]?.id)}
          // The master is everything: there is nothing to hear it apart from
          onSolo={can && shown && track.kind !== 'master' ? () => listen('solo', track.id) : undefined}
          onMute={can && shown ? () => listen('mute', track.id) : undefined}
          onLock={can ? (locked) => void store.command('track.setLocked', { trackId: track.id, locked }) : undefined}
          onSelect={() => store.select(track.id === selected ? null : track.id)}
          // The master is the master: it keeps its name
          onRename={can && track.kind !== 'master' ? (name) => void store.command('track.update', { trackId: track.id, name }) : undefined}
        />
      )) ?? null,
    // (`listen` reads what is wanted and the store when it is pressed)
    [tracks, depths, colours, shown, selected, can, store, atWork],
  );

  // A track's level over the song is a line across its row. One on every row is a picture full of lines, so it
  // is drawn on the picked track and on those the AI is changing, and the waveforms are left clear on the rest.
  const lined = useMemo(
    () => (song && tracks ? song.rows.map((row, i) => (row.automation && tracks[i]?.id !== selected && !atWork.includes(tracks[i]?.id ?? '') ? { ...row, automation: null } : row)) : []),
    [song, tracks, selected, atWork],
  );
  const scene: TimelineScene | null =
    song && size.width > 0 && size.height > 0
      ? {
          ...frame,
          energyHeight: size.energy,
          energy: energy ? { ...energy, read, marks } : null,
          rows: lined,
          scrollX,
          scrollY,
          beatsPerBar: song.beatsPerBar,
          sections: song.sections,
          playheadBeat,
          loop: loopNow,
          // The row the AI is changing this moment has the brackets round it. (Which bars it measures is not told.)
          measuring: null,
          now: nowRow >= 0 ? nowRow : null,
          barNumbers: true,
        }
      : null;

  // The two buttons zoom about the playhead where it is in the picture, and else about the middle
  const playheadX = xOfBeat({ pxPerBeat, scrollX }, playheadBeat);
  const zoomAt = playheadX >= 0 && playheadX <= size.width ? playheadX : size.width / 2;

  return (
    <TrackArea
      followAi={aiRuns ? follow : null}
      onFollowAi={setFollow}
      headers={headers}
      onRowsKey={onRowsKey}
      onRowsFocus={onRowsFocus}
      scrollY={scrollY}
      onZoom={(step) => zoomBy(step > 0 ? 1.25 : 0.8, zoomAt)}
      zoomEnds={{ out: !song || pxPerBeat <= fit, in: !song || pxPerBeat >= Math.max(fit, mostPxPerBeat) }}
      onNote={song ? () => setNoting((on) => !on) : undefined}
      noting={noting}
      onRows={stepRows}
      rowsEnds={{ lower: rowHeight <= lowestRow, taller: rowHeight >= tallestRow, fit: rows === 'fit' }}
      rowHeight={rows === null ? undefined : rowHeight}
    >
      <div ref={lanes} className={`lanes${noting ? ' is-noting' : ''}${panning ? ' is-panning' : ''}${loopDrag || (overEnd && can) ? ' is-loop-end' : ''}`} data-noting={noting ? '' : undefined}>
        {scene && project ? (
          <TimelineCanvas
            scene={scene}
            label={`The timeline of ${project.name}: ${count(project.tracks.length, 'track')}, ${count(project.sections.length, 'section')}. Click to move playback, drag to move the picture. With the keys: left and right move it a bar, up and down pick a track, plus and minus zoom, 0 shows the whole song, C writes a note for the AI where playback stands.`}
            tabIndex={0}
            onClick={onClick}
            onMouseDown={onMouseDown}
            onMouseMove={onMove}
            onMouseLeave={() => (setOver(null), setOverEnd(false))}
            onContextMenu={onContextMenu}
            onKeyDown={onKeyDown}
            data-gk="timeline"
            data-px-per-beat={pxPerBeat.toFixed(4)}
            data-loop={loopNow ? `${loopNow.fromBeat} to ${loopNow.toBeat}` : ''}
            data-scroll-x={Math.round(scrollX)}
            data-scroll-y={Math.round(scrollY)}
            data-playhead-beat={playheadBeat.toFixed(3)}
            data-outlines={outlines}
            data-energy={energy ? energy.bars.filter((bar) => bar !== null).length : ''}
            data-energy-before={energy?.before ? 'yes' : ''}
            data-energy-read={read?.words ?? ''}
            data-moments={marks.map((mark) => `${mark.beat / (song?.beatsPerBar ?? 4) + 1} ${mark.kind}`).join(', ')}
          />
        ) : (
          !project && (
            <p className="quiet" data-gk="no-project">
              No project is open.
            </p>
          )
        )}
        {band && band.toBeat !== null && scene && (
          <i
            className="tl-stretch"
            data-gk="stretch"
            data-bars={`${band.beat / (song?.beatsPerBar ?? 4) + 1} to ${band.toBeat / (song?.beatsPerBar ?? 4)}`}
            style={{ left: xOfBeat({ pxPerBeat, scrollX }, band.beat), width: (band.toBeat - band.beat) * pxPerBeat, top: bandTop, height: bandHigh }}
          />
        )}
        {noteAt && scene && project && (
          <>
            {noteAt.toBeat === null && <i className="tl-note-line" style={{ left: xOfBeat({ pxPerBeat, scrollX }, noteAt.beat) }} />}
            <div
              className="tl-note"
              data-gk="note"
              style={{
                left: Math.max(8, Math.min(size.width - 344, xOfBeat({ pxPerBeat, scrollX }, noteAt.beat) + 8)),
                top: Math.max(size.ruler + 4, Math.min(size.height - (aiHears ? 96 : 136), noteAt.trackId ? size.ruler + (project.tracks.findIndex((one) => one.id === noteAt.trackId) + 1) * rowHeight - scrollY + 4 : size.ruler + 4)),
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') noNote();
                if (event.key === 'Enter') {
                  // (Not also a new line in the field the note goes to, which has the keys from here on)
                  event.preventDefault();
                  addNote();
                }
                event.stopPropagation();
              }}
            >
              <span className="lab" data-gk="note-place">
                Note for the AI {'\u00b7'} {noteLabel()}
              </span>
              <span className="tl-note-row">
                <input className="tl-note-in" type="text" autoFocus maxLength={400} value={noteWords} placeholder="What should be different here?" aria-label={`A note for the AI: ${noteLabel()}`} onChange={(event) => setNoteWords(event.currentTarget.value)} />
                <Button small disabled={!noteWords.trim()} title="Puts the note in the field where the AI is written to (Enter). It is sent from there." onPress={addNote}>
                  Add
                </Button>
                <Button small icon="x" title="No note (Escape)" onPress={noNote} />
              </span>
              {!aiHears && (
                <span className="mut small" data-gk="note-waits">
                  The AI has not been started. The note is kept, and stands in its field once it has.
                </span>
              )}
            </div>
          </>
        )}
      </div>
      {children}
    </TrackArea>
  );
}

// What a track is set to, in the list of tracks: its level on a line with a mark, and its pan where the window has
// room for it (app.css). With a curve drawn for either, the mark is where the curve is at the place playback
// stands. Each reads its own, so that playback redraws the rows that have a curve and not the list.
function TrackSet({ index, beatsAt }: { index: number; beatsAt: { current: (seconds: number) => number } }) {
  const at = (view: View, what: 'volume' | 'pan'): number => {
    const track = view.project?.tracks[index];
    if (!track) return 0;
    const seconds = view.transport?.playing && view.meter ? view.meter.seconds : (view.transport?.seconds ?? 0);
    return setAt(track, what, beatsAt.current(seconds));
  };
  const db = useStore((view) => Math.round(at(view, 'volume') * 10) / 10);
  const pan = useStore((view) => Math.round(at(view, 'pan') * 100) / 100);
  return (
    <>
      <LevelLine db={db} />
      <PanMark pan={pan} />
    </>
  );
}

// A track's meter in the list of tracks: what the track gives this moment, and nothing while the song stands.
// Each reads its own level, so that twenty levels a second redraw twenty small meters and not the list.
function TrackLevel({ index }: { index: number }) {
  const db = useStore((view) => view.levels?.peakDb[index] ?? -100);
  // Upright, between the name and the buttons: it takes a few pixels of the name's room, not forty
  return (
    <span className="tr-level">
      <Meter value={meterValue(db)} width={24} height={4} clipped={db >= 0} className="c-tr-meter" />
    </span>
  );
}
