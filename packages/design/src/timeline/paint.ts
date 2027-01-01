// Paints a timeline on a canvas. Shape for shape this is the drawing of docs/identity.html (scripts/identity/
// timeline.mjs, which draws it as SVG): section boxes and bar numbers in the ruler, a faint line under each row,
// a clip as a body with its waveform as a shape about the middle of the row, automation as a line over it, the grid as dotted lines,
// and over it all the loop, what the AI is at, and the playhead. packages/design/test holds the two pictures
// against each other.
//
// Only what is in view is painted: a waveform is one path of the columns that can be seen.
import { gridBars, topOfRow, xOfBeat, type TimelineClip, type TimelineRow, type TimelineScene } from './scene.ts';

/** The colours and letters the painter uses: the values of the design's tokens, as a canvas takes them. */
export interface TimelinePaint {
  sunken: string;
  line: string;
  faint: string;
  text: string;
  muted: string;
  signal: string;
  /** What waits for the user's word. */
  warn: string;
  playhead: string;
  automation: string;
  /** A line as it was before a change, and as it is after one. */
  before: string;
  after: string;
  /** By track colour, "01" to "12" and "neutral": the colour itself, and the colour of a clip's body. */
  track: Record<string, string>;
  clip: Record<string, string>;
  /** How strong a bus's waveform is drawn, and the bars being measured: from 0 to 1. */
  busWave: number;
  measure: number;
  /** How strong the fill under the energy line is. */
  energyFill: number;
  dataFamily: string;
  textFamily: string;
  /** The size of the small letters, in pixels, and the space between them where they are set in capitals, in em. */
  labelSize: number;
  labelTracking: number;
}

/** What of a canvas's 2D context the painter uses. A test hands in one that writes down what it is asked. */
export type Brush = Pick<
  CanvasRenderingContext2D,
  | 'save'
  | 'restore'
  | 'beginPath'
  | 'closePath'
  | 'moveTo'
  | 'lineTo'
  | 'rect'
  | 'clip'
  | 'fill'
  | 'stroke'
  | 'fillRect'
  | 'strokeRect'
  | 'fillText'
  | 'setLineDash'
  | 'fillStyle'
  | 'strokeStyle'
  | 'lineWidth'
  | 'lineJoin'
  | 'globalAlpha'
  | 'font'
  | 'textAlign'
  | 'textBaseline'
> & { letterSpacing?: string };

const arm = 9;

// A corner of the brackets that mark what the AI is at
function bracket(brush: Brush, x: number, y: number, sideX: number, sideY: number): void {
  brush.moveTo(x, y + arm * sideY);
  brush.lineTo(x, y);
  brush.lineTo(x + arm * sideX, y);
}

function line(brush: Brush, x0: number, y0: number, x1: number, y1: number): void {
  brush.beginPath();
  brush.moveTo(x0, y0);
  brush.lineTo(x1, y1);
  brush.stroke();
}

// A clip: its body, and its waveform as audio programs draw one: a shape about the middle of the row, a column to
// each pixel, as tall as the sound is loud there
function paintClip(brush: Brush, scene: TimelineScene, paint: TimelinePaint, row: TimelineRow, clip: TimelineClip, top: number): void {
  const x0 = xOfBeat(scene, clip.fromBeat) + 0.5;
  const x1 = xOfBeat(scene, clip.toBeat) - 0.5;
  if (x1 < 0 || x0 > scene.width || x1 <= x0) return;

  if (!row.bus) {
    brush.fillStyle = paint.clip[row.colour] ?? paint.clip.neutral!;
    brush.fillRect(x0, top + 3, x1 - x0, scene.rowHeight - 6);
    if (row.locked) {
      brush.strokeStyle = paint.muted;
      brush.lineWidth = 1;
      brush.setLineDash([3, 3]);
      brush.strokeRect(x0, top + 3, x1 - x0, scene.rowHeight - 6);
      brush.setLineDash([]);
    }
  }

  const mid = top + scene.rowHeight / 2;
  const half = scene.rowHeight / 2 - 4;
  // A quiet recording is drawn taller than it is loud, by as much as its row says, and never past the row
  const scale = half * (row.bus ? 0.62 : 1) * (typeof row.waveGain === 'function' ? row.waveGain() : (row.waveGain ?? 1));
  const most = half * (row.bus ? 0.62 : 1);
  // Columns count from the clip's own edge, so they stay the same columns when the picture is scrolled
  const first = Math.max(0, Math.floor(-1 - (x0 + 1)));
  const heights: number[] = [];
  let px = x0 + 1 + first;
  const from = px;
  for (; px <= x1 - 1 && px < scene.width + 1; px += 1) {
    const beat = (px + scene.scrollX) / scene.pxPerBeat;
    // Never less than a thin line: where the clip is, something is seen
    heights.push(Math.max(0.5, Math.min(most, clip.level(beat, beat + 1 / scene.pxPerBeat) * scale)));
  }
  if (heights.length === 0) return;

  brush.beginPath();
  brush.moveTo(from, mid - heights[0]!);
  for (let i = 1; i < heights.length; i++) brush.lineTo(from + i, mid - heights[i]!);
  for (let i = heights.length - 1; i >= 0; i--) brush.lineTo(from + i, mid + heights[i]!);
  brush.closePath();
  brush.fillStyle = paint.track[row.colour] ?? paint.track.neutral!;
  if (row.bus) brush.globalAlpha = paint.busWave;
  brush.fill();
  brush.globalAlpha = 1;
}

function curve(brush: Brush, scene: TimelineScene, points: ReadonlyArray<{ beat: number; value: number }>, top: number): void {
  brush.beginPath();
  points.forEach((point, i) => {
    const x = xOfBeat(scene, point.beat);
    const y = top + scene.rowHeight - 4 - point.value * (scene.rowHeight - 8);
    if (i === 0) brush.moveTo(x, y);
    else brush.lineTo(x, y);
  });
  brush.stroke();
}

const energyPad = 3;

// The energy line: each bar's loudness as a step across the band. A bar with nothing in it breaks the line.
// `fill`: what is under it, down to the band's foot, as one closed shape for each unbroken stretch.
function energySteps(brush: Brush, scene: TimelineScene, bars: ReadonlyArray<number | null>, fill: boolean): void {
  const ruler = scene.rulerHeight;
  const foot = ruler - energyPad;
  const high = (scene.energyHeight ?? 0) - 2 * energyPad;
  const perBar = scene.pxPerBeat * scene.beatsPerBar;
  const first = Math.max(0, Math.floor(scene.scrollX / perBar) - 1);
  const last = Math.min(bars.length - 1, Math.ceil((scene.scrollX + scene.width) / perBar) + 1);
  // Where the stretch that is being drawn began, and where it has come to
  let open: number | null = null;
  let end = 0;
  const close = (): void => {
    if (open === null) return;
    if (fill) {
      brush.lineTo(end, ruler - 1);
      brush.lineTo(open, ruler - 1);
      brush.closePath();
    }
    open = null;
  };
  brush.beginPath();
  for (let i = first; i <= last; i++) {
    const value = bars[i];
    if (value === null || value === undefined) {
      close();
      continue;
    }
    // On whole pixels, so that the steps are sharp
    const x0 = Math.round(xOfBeat(scene, i * scene.beatsPerBar)) + 0.5;
    const y = Math.round(foot - Math.max(0, Math.min(1, value)) * high) + 0.5;
    if (open === null) {
      brush.moveTo(x0, y);
      open = x0;
    } else brush.lineTo(x0, y);
    end = Math.round(xOfBeat(scene, (i + 1) * scene.beatsPerBar)) + 0.5;
    brush.lineTo(end, y);
  }
  close();
  if (fill) brush.fill();
  else brush.stroke();
}

/** Paints the whole picture. The brush is left as it was found. */
export function paintTimeline(brush: Brush, scene: TimelineScene, paint: TimelinePaint): void {
  const { width, height, rulerHeight: ruler, rowHeight } = scene;
  // Where the sections end and the energy line's band begins
  const band = scene.energyHeight ?? 0;
  const sec = ruler - band;
  const label = `${paint.labelSize}px ${paint.dataFamily}`;
  const inView = (x: number): boolean => x >= -1 && x <= width + 1;

  brush.save();
  brush.setLineDash([]);
  brush.globalAlpha = 1;
  brush.lineWidth = 1;
  brush.lineJoin = 'miter';
  brush.textBaseline = 'alphabetic';
  brush.textAlign = 'left';
  brush.fillStyle = paint.sunken;
  brush.fillRect(0, 0, width, height);

  // ---- the ruler: a box and a name for each section
  brush.strokeStyle = paint.line;
  for (const section of scene.sections) {
    const x = xOfBeat(scene, section.startBeat);
    const wide = section.lengthBeats * scene.pxPerBeat;
    if (x + wide < 0 || x > width) continue;
    brush.strokeRect(x + 0.5, 0.5, wide, sec - 1);
    brush.save();
    brush.beginPath();
    brush.rect(x + 1, 0, Math.max(0, wide - 2), sec);
    brush.clip();
    brush.font = `${700} ${label}`;
    brush.letterSpacing = `${paint.labelTracking * paint.labelSize}px`;
    brush.fillStyle = paint.text;
    // Scrolled and zoomed, the name stays in sight for as long as any of its box is
    brush.fillText(section.name.toUpperCase(), (scene.barNumbers ? Math.max(x, 0) : x) + 7, 17);
    brush.restore();
  }
  brush.letterSpacing = '0px';
  if (!scene.bare) line(brush, 0, ruler - 0.5, width, ruler - 0.5);

  // ---- the energy line, under the sections: as it was (dashed), what is under it now, and the line itself
  if (band > 0 && scene.energy) {
    const energy = scene.energy;
    brush.save();
    brush.beginPath();
    brush.rect(0, sec, width, band);
    brush.clip();
    if (energy.before) {
      brush.strokeStyle = paint.before;
      brush.setLineDash([3, 3]);
      energySteps(brush, scene, energy.before, false);
      brush.setLineDash([]);
    }
    const colour = energy.changing ? paint.signal : paint.after;
    brush.fillStyle = colour;
    brush.globalAlpha = paint.energyFill;
    energySteps(brush, scene, energy.bars, true);
    brush.globalAlpha = 1;
    brush.strokeStyle = colour;
    energySteps(brush, scene, energy.bars, false);
    // The moments, at the top of the band: a diamond at the bar each leads into
    for (const mark of energy.marks ?? []) {
      const x = Math.round(xOfBeat(scene, mark.beat)) + 0.5;
      if (x < -5 || x > width + 5) continue;
      brush.beginPath();
      brush.moveTo(x, sec + 1.5);
      brush.lineTo(x + 4, sec + 5.5);
      brush.lineTo(x, sec + 9.5);
      brush.lineTo(x - 4, sec + 5.5);
      brush.closePath();
      brush.fillStyle = mark.kind === 'waiting' ? paint.sunken : mark.kind === 'now' ? paint.signal : paint.text;
      brush.strokeStyle = mark.kind === 'waiting' ? paint.warn : mark.kind === 'now' ? paint.signal : paint.text;
      brush.fill();
      brush.stroke();
    }
    brush.restore();
    brush.strokeStyle = paint.line;
  }

  // ---- the rows, under the ruler
  brush.save();
  brush.beginPath();
  brush.rect(0, ruler, width, height - ruler);
  brush.clip();

  const firstRow = Math.max(0, Math.floor(scene.scrollY / rowHeight));
  const lastRow = Math.min(scene.rows.length - 1, Math.floor((scene.scrollY + height - ruler) / rowHeight));
  brush.strokeStyle = paint.faint;
  for (let i = firstRow; i <= lastRow && !scene.bare; i++) {
    const y = topOfRow(scene, i) + rowHeight - 0.5;
    line(brush, 0, y, width, y);
  }

  if (scene.measuring) {
    const x0 = xOfBeat(scene, scene.measuring.fromBeat);
    const x1 = xOfBeat(scene, scene.measuring.toBeat);
    brush.globalAlpha = paint.measure;
    brush.fillStyle = paint.signal;
    brush.fillRect(x0, ruler, x1 - x0, height - ruler);
    brush.globalAlpha = 1;
  }

  for (let i = firstRow; i <= lastRow; i++) {
    const row = scene.rows[i]!;
    const top = topOfRow(scene, i);
    for (const clip of row.clips) paintClip(brush, scene, paint, row, clip, top);
    if (row.automation && row.automation.length > 0) {
      brush.strokeStyle = paint.sunken;
      brush.lineWidth = 3.4;
      curve(brush, scene, row.automation, top);
      brush.strokeStyle = paint.automation;
      brush.lineWidth = 1.3;
      curve(brush, scene, row.automation, top);
      brush.lineWidth = 1;
    }
  }

  // The start of each section but the first, and between them a dotted line every few bars
  brush.strokeStyle = paint.line;
  const starts = new Set<number>();
  scene.sections.forEach((section, i) => {
    starts.add(Math.round(section.startBeat * 1000));
    const x = xOfBeat(scene, section.startBeat);
    if (i > 0 && inView(x)) line(brush, x, ruler, x, height);
  });
  const step = gridBars(scene.pxPerBeat * scene.beatsPerBar) * scene.beatsPerBar;
  brush.setLineDash([1, 5]);
  for (let beat = Math.max(step, Math.floor(scene.scrollX / scene.pxPerBeat / step) * step); beat < scene.lengthBeats; beat += step) {
    const x = xOfBeat(scene, beat);
    if (x > width + 1) break;
    if (inView(x) && !starts.has(Math.round(beat * 1000))) line(brush, x, ruler, x, height);
  }
  brush.setLineDash([]);
  brush.restore();

  // ---- over it all: bar numbers, what the AI is at, the loop, the playhead
  brush.font = label;
  brush.fillStyle = paint.muted;
  const measured = scene.measuring;
  const read = band > 0 ? (scene.energy?.read ?? null) : null;
  for (const section of scene.sections) {
    const x = xOfBeat(scene, section.startBeat);
    if (x + 7 > width || x + 60 < 0) continue;
    if (measured && Math.abs(section.startBeat - measured.fromBeat) < 1e-6) continue;
    // The section the pointer is over says how loud it is, in place of the number of its bar
    if (read && Math.abs(section.startBeat - read.startBeat) < 1e-6) {
      brush.save();
      brush.beginPath();
      brush.rect(x + 1, 0, Math.max(0, section.lengthBeats * scene.pxPerBeat - 2), sec);
      brush.clip();
      brush.fillStyle = paint.text;
      brush.fillText(read.words, (scene.barNumbers ? Math.max(x, 0) : x) + 7, sec - 7);
      brush.restore();
      continue;
    }
    brush.fillText(String(section.bar), x + 7, ruler - band - 7);
  }
  // Between the starts of the sections, and where there are none: the number of the bar at a grid line, as far
  // apart as the numbers need, and not where a section's own number stands
  if (scene.barNumbers && scene.beatsPerBar > 0) {
    const grid = gridBars(scene.pxPerBeat * scene.beatsPerBar) * scene.beatsPerBar;
    let apart = grid;
    while (apart * scene.pxPerBeat < 44) apart *= 2;
    const taken = scene.sections.map((section) => xOfBeat(scene, section.startBeat));
    // A section's loudness, where it is read out, is longer than a number: the next number keeps clear of it
    const words = read ? xOfBeat(scene, read.startBeat) : null;
    for (let beat = Math.max(0, Math.floor(scene.scrollX / scene.pxPerBeat / apart) * apart); beat < scene.lengthBeats; beat += apart) {
      const x = xOfBeat(scene, beat);
      if (x + 7 > width) break;
      if (x < -1 || taken.some((at) => Math.abs(at - x) < 40)) continue;
      if (words !== null && x > words && x < Math.max(words, 0) + 96) continue;
      brush.fillText(String(Math.round(beat / scene.beatsPerBar) + 1), x + 7, sec - 7);
    }
  }

  brush.strokeStyle = paint.signal;
  brush.lineWidth = 2;
  if (measured) {
    const x0 = xOfBeat(scene, measured.fromBeat);
    const x1 = xOfBeat(scene, measured.toBeat);
    brush.beginPath();
    bracket(brush, x0 + 1, sec - 13, 1, 1);
    bracket(brush, x1 - 1, sec - 13, -1, 1);
    brush.stroke();
    brush.font = `${700} ${paint.labelSize}px ${paint.textFamily}`;
    brush.textAlign = 'center';
    brush.fillStyle = paint.signal;
    brush.fillText('measuring', (x0 + x1) / 2, sec - 7);
    brush.textAlign = 'left';
  }

  if (scene.loop) {
    const x0 = xOfBeat(scene, scene.loop.fromBeat);
    const x1 = xOfBeat(scene, scene.loop.toBeat);
    brush.fillStyle = paint.text;
    brush.fillRect(x0, sec - 5, x1 - x0, 4);
    brush.strokeStyle = paint.text;
    brush.lineWidth = 1;
    brush.setLineDash([2, 3]);
    if (inView(x0)) line(brush, x0, sec - 5, x0, height);
    if (inView(x1)) line(brush, x1, sec - 5, x1, height);
    brush.setLineDash([]);
  }

  brush.save();
  brush.beginPath();
  brush.rect(0, ruler, width, height - ruler);
  brush.clip();
  brush.strokeStyle = paint.signal;
  brush.lineWidth = 2;
  if (scene.now !== null && scene.now >= firstRow && scene.now <= lastRow) {
    const top = topOfRow(scene, scene.now);
    brush.beginPath();
    bracket(brush, 1, top + 1, 1, 1);
    bracket(brush, width - 1, top + 1, -1, 1);
    bracket(brush, 1, top + rowHeight - 2, 1, -1);
    bracket(brush, width - 1, top + rowHeight - 2, -1, -1);
    brush.stroke();
  }
  for (let i = firstRow; i <= lastRow; i++) {
    const row = scene.rows[i]!;
    if (row.automationNow && row.automation) curve(brush, scene, row.automation, topOfRow(scene, i));
  }
  brush.restore();

  if (scene.playheadBeat !== null) {
    const x = xOfBeat(scene, scene.playheadBeat);
    if (x >= -6 && x <= width + 6) {
      brush.strokeStyle = paint.playhead;
      brush.lineWidth = 1;
      // (over the energy line too)
      line(brush, x, sec, x, height);
      brush.fillStyle = paint.playhead;
      brush.beginPath();
      brush.moveTo(x - 5, sec);
      brush.lineTo(x + 5, sec);
      brush.lineTo(x, sec + 6.5);
      brush.closePath();
      brush.fill();
    }
  }

  brush.restore();
}

const tokenNames = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', 'neutral'];

/** Reads the design's tokens off an element of the page, as the painter needs them. */
export function paintFrom(element: Element): TimelinePaint {
  const style = getComputedStyle(element);
  const token = (name: string): string => style.getPropertyValue(`--gk-${name}`).trim();
  const size = parseFloat(token('font-size-label'));
  return {
    sunken: token('color-ground-sunken'),
    line: token('color-line-divider'),
    faint: token('color-line-faint'),
    text: token('color-text-primary'),
    muted: token('color-text-muted'),
    signal: token('color-signal-default'),
    warn: token('color-status-warn'),
    playhead: token('color-audio-playhead'),
    automation: token('color-audio-automation'),
    before: token('color-audio-before'),
    after: token('color-audio-after'),
    track: Object.fromEntries(tokenNames.map((name) => [name, token(`color-track-${name}`)])),
    clip: Object.fromEntries(tokenNames.map((name) => [name, token(`color-clip-${name}`)])),
    busWave: Number(token('opacity-bus-wave')),
    measure: Number(token('opacity-measure')),
    energyFill: Number(token('opacity-energy')),
    dataFamily: token('font-family-data'),
    textFamily: token('font-family-text'),
    labelSize: size,
    labelTracking: parseFloat(token('font-tracking-label')),
  };
}
