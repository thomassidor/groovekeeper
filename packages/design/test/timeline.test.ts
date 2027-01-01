// The timeline: where things are in the picture, and what the painter puts there. What it looks like is held
// against the drawing in gallery-page.test.ts, in a real browser; here a brush that writes down what it is asked.
import { describe, expect, test } from 'vitest';
import { SONG, tracks } from '../../../scripts/identity/song.mjs';
import { beatAtX, gridBars, paintTimeline, rowAtY, scrollLimits, topOfRow, xOfBeat, zoomAbout, type Brush, type TimelinePaint, type TimelineScene } from '../src/index.ts';
import { clipScene, songScene } from '../src/timeline/song.ts';

// The sections are the ruler's top 44 pixels, the energy line its lower 24
const compact = { width: 712, rulerHeight: 68, energyHeight: 24, rowHeight: 33 };

const colours: TimelinePaint = {
  sunken: 'sunken',
  line: 'line',
  faint: 'faint',
  text: 'text',
  muted: 'muted',
  signal: 'signal',
  warn: 'warn',
  playhead: 'playhead',
  automation: 'automation',
  before: 'before',
  after: 'after',
  track: Object.fromEntries(['01', '02', '05', '06', '08', '10', '11', 'neutral'].map((name) => [name, `track-${name}`])),
  clip: Object.fromEntries(['01', '02', '05', '06', '08', '10', '11', 'neutral'].map((name) => [name, `clip-${name}`])),
  busWave: 0.8,
  measure: 0.07,
  energyFill: 0.14,
  dataFamily: 'Data',
  textFamily: 'Text',
  labelSize: 11,
  labelTracking: 0.03,
};

interface Asked {
  what: string;
  args: number[];
  fill: string;
  stroke: string;
  width: number;
  alpha: number;
  dash: number[];
  text?: string;
  font?: string;
}

// A brush that paints nothing and writes down every shape it is asked for, with the colours set at that moment
function recorder(): { brush: Brush; asked: Asked[]; points: number; saved: number } {
  const state = { fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1, font: '', dash: [] as number[] };
  const stack: Array<typeof state> = [];
  const out = { asked: [] as Asked[], points: 0, saved: 0 } as { brush: Brush; asked: Asked[]; points: number; saved: number };
  const note = (what: string, args: number[], more: Partial<Asked> = {}): void =>
    void out.asked.push({ what, args, fill: state.fillStyle, stroke: state.strokeStyle, width: state.lineWidth, alpha: state.globalAlpha, dash: [...state.dash], ...more });
  let path: number[] = [];
  const brush = {
    save: () => {
      stack.push({ ...state, dash: [...state.dash] });
      out.saved++;
    },
    restore: () => {
      Object.assign(state, stack.pop());
      out.saved--;
    },
    beginPath: () => void (path = []),
    closePath: () => undefined,
    moveTo: (x: number, y: number) => {
      path.push(x, y);
      out.points++;
    },
    lineTo: (x: number, y: number) => {
      path.push(x, y);
      out.points++;
    },
    rect: () => undefined,
    clip: () => undefined,
    fill: () => note('fill', path),
    stroke: () => note('stroke', path),
    fillRect: (...args: number[]) => note('fillRect', args),
    strokeRect: (...args: number[]) => note('strokeRect', args),
    fillText: (text: string, x: number, y: number) => note('text', [x, y], { text, font: state.font }),
    setLineDash: (dash: number[]) => void (state.dash = dash),
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    letterSpacing: '0px',
  } as unknown as Brush;
  for (const name of ['fillStyle', 'strokeStyle', 'lineWidth', 'globalAlpha', 'font'] as const)
    Object.defineProperty(brush, name, { get: () => state[name], set: (value: never) => void (state[name] = value) });
  out.brush = brush;
  return out;
}

const painted = (scene: TimelineScene): ReturnType<typeof recorder> => {
  const record = recorder();
  paintTimeline(record.brush, scene, colours);
  return record;
};

describe('places in the picture', () => {
  const scene = { ...songScene(compact), pxPerBeat: 10, scrollX: 250, scrollY: 40 };

  test('a beat and its place go both ways, whatever the scroll', () => {
    expect(xOfBeat(scene, 25)).toBe(0);
    expect(xOfBeat(scene, 30)).toBe(50);
    expect(beatAtX(scene, 50)).toBe(30);
    for (const beat of [0, 12.5, 99.25]) expect(beatAtX(scene, xOfBeat(scene, beat))).toBeCloseTo(beat, 9);
    // Left of the start there is nothing: a click there is the start
    expect(beatAtX({ pxPerBeat: 10, scrollX: 0 }, -30)).toBe(0);
  });

  test('a row and its place: the ruler stays, the rows scroll under it', () => {
    expect(topOfRow(scene, 0)).toBe(28);
    expect(topOfRow(scene, 2)).toBe(94);
    expect(rowAtY(scene, 10)).toBeNull(); // in the ruler
    expect(rowAtY(scene, 60)).toBeNull(); // in the energy line's band, which is the ruler's foot
    expect(rowAtY(scene, 68)).toBe(1); // 40 pixels are scrolled away: the first row and 7 pixels of the second
    expect(rowAtY(scene, 68 + 33 * 13 - 40 + 5)).toBe(13);
    expect(rowAtY(scene, 68 + 33 * 14 - 40 + 1)).toBeNull(); // under the last row
  });

  test('grid lines keep apart: every bar when zoomed in, every 4 at the design\'s sizes, fewer when zoomed out', () => {
    expect(gridBars(712 / 92)).toBe(4);
    expect(gridBars(1236 / 92)).toBe(4);
    expect(gridBars(28)).toBe(1);
    expect(gridBars(14)).toBe(2);
    expect(gridBars(2)).toBe(16);
  });

  test('scrolling ends where the song does', () => {
    expect(scrollLimits(songScene(compact))).toEqual({ x: 0, y: 0 });
    const limits = scrollLimits({ ...scene, height: 68 + 33 * 4 });
    expect(limits.x).toBe(92 * 4 * 10 - 712);
    expect(limits.y).toBe(33 * 10);
  });

  test('zooming keeps the beat under the pointer where it is, and stays inside its limits', () => {
    const before = beatAtX(scene, 300);
    const zoomed = zoomAbout(scene, 300, 1.5, 1, 200);
    expect(zoomed.pxPerBeat).toBe(15);
    expect(beatAtX(zoomed, 300)).toBeCloseTo(before, 9);
    expect(zoomAbout(scene, 300, 1000, 1, 200).pxPerBeat).toBe(200);
    expect(zoomAbout(scene, 300, 0.001, 2, 200).pxPerBeat).toBe(2);
    // Zooming out at the very start can't scroll before it
    expect(zoomAbout({ pxPerBeat: 10, scrollX: 0 }, 300, 0.5, 1, 200).scrollX).toBe(0);
  });
});

describe('what the painter puts in the picture', () => {
  test('the whole song: every section, every clip, the grid, and the brush left as it was found', () => {
    const { asked, saved } = painted(songScene(compact, { playhead: 27.3, now: 'gtrs', measure: 'C1', loop: [49, 56] }));
    expect(saved).toBe(0);
    expect(asked[0]).toMatchObject({ what: 'fillRect', args: [0, 0, 712, 68 + 33 * 14], fill: 'sunken' });

    // Eight sections: a box and a name each, in capitals; seven bar numbers, the measured section has words instead
    expect(asked.filter((one) => one.what === 'strokeRect' && one.stroke === 'line')).toHaveLength(8);
    const texts = asked.filter((one) => one.what === 'text');
    expect(texts.filter((one) => one.fill === 'text').map((one) => one.text)).toEqual(['INTRO', 'VERSE 1', 'CHORUS 1', 'VERSE 2', 'CHORUS 2', 'BRIDGE', 'CHORUS 3', 'OUTRO']);
    expect(texts.filter((one) => one.fill === 'muted').map((one) => one.text)).toEqual(['1', '9', '33', '49', '57', '65', '81']);
    expect(texts.filter((one) => one.fill === 'signal').map((one) => one.text)).toEqual(['measuring']);
    expect(texts[0]!.font).toBe('700 11px Data');

    // A body for each clip of a recording, none for a sum; a waveform for every clip
    const clips = tracks.reduce((sum, track) => sum + (track.children ? 0 : (track.on ?? '').split(' ').length), 0);
    const sums = tracks.filter((track) => track.children).length;
    expect(asked.filter((one) => one.what === 'fillRect' && one.fill.startsWith('clip-'))).toHaveLength(clips);
    const waves = asked.filter((one) => one.what === 'fill' && one.fill.startsWith('track-'));
    expect(waves).toHaveLength(clips + sums);
    expect(waves.filter((one) => one.alpha === 0.8)).toHaveLength(sums);

    // The one track that is left as is has a dashed edge on each of its clips
    expect(asked.filter((one) => one.what === 'strokeRect' && one.stroke === 'muted' && one.dash.join() === '3,3')).toHaveLength(4);

    // The vocal's ride: an edge in the ground colour under a line in the automation colour
    expect(asked.filter((one) => one.what === 'stroke' && one.width === 3.4 && one.stroke === 'sunken')).toHaveLength(1);
    expect(asked.filter((one) => one.what === 'stroke' && one.width === 1.3 && one.stroke === 'automation')).toHaveLength(1);

    // Dotted lines every 4 bars, but where a section begins: that has a line of its own
    const dotted = asked.filter((one) => one.what === 'stroke' && one.dash.join() === '1,5');
    expect(dotted).toHaveLength(22 - 7);
    expect(dotted[0]!.args[0]).toBeCloseTo((4 * 712) / 92, 6);

    // The bars being measured, faintly; the loop as a bar in the text colour with two dashed edges; the playhead
    expect(asked.filter((one) => one.what === 'fillRect' && one.fill === 'signal' && one.alpha === 0.07)).toHaveLength(1);
    const loop = asked.find((one) => one.what === 'fillRect' && one.fill === 'text')!;
    expect(loop.args[0]).toBeCloseTo((48 * 712) / 92, 6);
    expect(loop.args[2]).toBeCloseTo((8 * 712) / 92, 6);
    expect(asked.filter((one) => one.what === 'stroke' && one.stroke === 'text' && one.dash.join() === '2,3')).toHaveLength(2);
    const playhead = asked.filter((one) => one.stroke === 'playhead' && one.what === 'stroke');
    expect(playhead).toHaveLength(1);
    expect(playhead[0]!.args[0]).toBeCloseTo((26.3 * 712) / 92, 6);
    // Brackets in the signal colour: two in the ruler, four round the row
    expect(asked.filter((one) => one.what === 'stroke' && one.stroke === 'signal' && one.width === 2).map((one) => one.args.length / 6)).toEqual([2, 4]);
  });

  test('a waveform is a shape about the middle of its row: a point to each pixel above and the same one below, never none', () => {
    const { asked } = painted(clipScene('gl'));
    const wave = asked.find((one) => one.what === 'fill')!.args;
    // 220 pixels of clip: a point for each pixel between its edges, along the top and back along the foot
    const points = wave.length / 4;
    expect([218, 219]).toContain(points);
    const upper = wave.slice(0, 2 * points);
    const lower = wave.slice(2 * points);
    for (let i = 0; i < points; i++) {
      const height = 20 - upper[2 * i + 1]!;
      expect(height).toBeGreaterThanOrEqual(0.5); // where the clip is, something is seen
      expect(height).toBeLessThanOrEqual(16);
      if (i > 0) expect(upper[2 * i]! - upper[2 * i - 2]!).toBe(1);
      // The same place under the middle, going back
      expect(lower[2 * (points - 1 - i)]).toBe(upper[2 * i]);
      expect(lower[2 * (points - 1 - i) + 1]! - 20).toBeCloseTo(height, 9);
    }
  });

  test('only what is in view is painted: zoomed far in on a song of 32 tracks, a picture costs no more than zoomed out', () => {
    const one = songScene(compact);
    const rows = Array.from({ length: 32 }, (_, i) => one.rows[i % one.rows.length]!);
    const whole = { ...one, rows, height: 68 + 33 * 14 };
    const far = painted(whole);
    const near = painted({ ...whole, pxPerBeat: 120, scrollX: 20000, scrollY: 200 });
    // 14 rows and a bit are in view, each at most 356 columns wide, 4 points a column
    expect(far.points).toBeLessThan(16 * 356 * 4 + 2000);
    expect(near.points).toBeLessThan(16 * 358 * 4 + 2000);
    // And nothing of a row that is scrolled away
    const tops = near.asked.filter((one) => one.what === 'fillRect' && one.fill.startsWith('clip-')).map((one) => one.args[1]!);
    expect(Math.min(...tops)).toBeGreaterThan(68 - 33);
    expect(Math.max(...tops)).toBeLessThan(68 + 33 * 14 + 33);
  });

  test('scrolled, the same columns are the same columns: a waveform does not shimmer as it moves', () => {
    const at = (scrollX: number): Map<number, number> => {
      const scene = { ...clipScene('gl'), pxPerBeat: 9, scrollX };
      const wave = painted(scene).asked.find((one) => one.what === 'fill')!.args;
      const heights = new Map<number, number>();
      // The upper edge: a column's left end in the song's own pixels, and its height
      for (let i = 2; i + 3 < wave.length / 2 + 1; i += 4) heights.set(Math.round((wave[i]! + scrollX) * 2), wave[i + 1]!);
      return heights;
    };
    const a = at(100);
    const b = at(138);
    let both = 0;
    for (const [column, height] of a) {
      if (!b.has(column)) continue;
      both++;
      expect(b.get(column)).toBe(height);
    }
    expect(both).toBeGreaterThan(80);
  });

  test('a song with nothing in it is a ruler and an empty ground', () => {
    const empty: TimelineScene = { ...songScene(compact), energy: null, sections: [], rows: [], lengthBeats: 0, playheadBeat: null };
    const { asked } = painted(empty);
    expect(asked.map((one) => one.what)).toEqual(['fillRect', 'stroke']);
  });

  test('the energy line: a step for each bar under the sections, what is under it filled in faintly, and the playhead over it', () => {
    const { asked } = painted(songScene(compact, { rulerOnly: true, playhead: 41 }));
    // Only the ruler: the sections' 44 pixels and the band's 24
    expect(asked[0]).toMatchObject({ what: 'fillRect', args: [0, 0, 712, 68], fill: 'sunken' });

    const lines = asked.filter((one) => one.what === 'stroke' && one.stroke === 'after');
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line).toMatchObject({ width: 1, alpha: 1, dash: [] });
    // 92 bars: where the line begins, then for each bar its end, and for each but the first a step up or down to it
    expect(line.args).toHaveLength(2 * (1 + 92 + 91));
    for (let i = 0; i < line.args.length; i += 2) {
      // Inside the band, and on the middle of a pixel either way: the steps are sharp
      expect(line.args[i + 1]).toBeGreaterThan(44);
      expect(line.args[i + 1]).toBeLessThan(68);
      expect(line.args[i]! % 1).toBe(0.5);
      expect(line.args[i + 1]! % 1).toBe(0.5);
    }
    // A step is level: the two ends of a bar are as high as each other
    for (let i = 0; i + 3 < line.args.length; i += 4) expect(line.args[i + 1]).toBe(line.args[i + 3]);
    // The last chorus is the loudest of the song, the intro the quietest of what is not the fade at the end
    const heightAt = (bar: number): number => line.args[4 * (bar - 1) + 1]!;
    expect(heightAt(70)).toBeLessThan(heightAt(28));
    expect(heightAt(28)).toBeLessThan(heightAt(12));
    expect(heightAt(12)).toBeLessThan(heightAt(3));

    // Under it, the same shape closed along the band's foot, faint, in the line's colour
    const fills = asked.filter((one) => one.what === 'fill' && one.fill === 'after');
    expect(fills).toHaveLength(1);
    expect(fills[0]!.alpha).toBe(0.14);
    expect(fills[0]!.args.slice(0, line.args.length)).toEqual(line.args);
    expect(fills[0]!.args.slice(line.args.length)).toEqual([line.args.at(-2), 67, line.args[0], 67]);
    // Nothing dashed: there is no "as it was"
    expect(asked.filter((one) => one.stroke === 'before')).toEqual([]);

    // The playhead begins where the band does
    const playhead = asked.find((one) => one.what === 'stroke' && one.stroke === 'playhead')!;
    expect(playhead.args[1]).toBe(44);
    expect(playhead.args[3]).toBe(68);
    // And the numbers of the bars stand in the sections' part, over the band
    for (const text of asked.filter((one) => one.what === 'text' && one.fill === 'muted')) expect(text.args[1]).toBe(37);
  });

  test('the energy line while the AI changes the song, and after: as it was is dashed, and a section says how loud it is', () => {
    const changing = painted(songScene(compact, { rulerOnly: true, energy: 'changing' })).asked;
    const was = changing.filter((one) => one.what === 'stroke' && one.stroke === 'before');
    expect(was).toHaveLength(1);
    expect(was[0]!.dash).toEqual([3, 3]);
    // The line and what is under it are in the AI's colour, and not in the colour of what is finished
    expect(changing.filter((one) => one.what === 'stroke' && one.stroke === 'signal' && one.width === 1 && one.dash.length === 0)).toHaveLength(1);
    expect(changing.filter((one) => one.what === 'fill' && one.fill === 'signal' && one.alpha === 0.14)).toHaveLength(1);
    expect(changing.filter((one) => one.stroke === 'after' || one.fill === 'after')).toEqual([]);
    // What was dashed is painted first: the line as it is now lies over it
    expect(changing.indexOf(was[0]!)).toBeLessThan(changing.findIndex((one) => one.what === 'stroke' && one.stroke === 'signal'));

    const done = painted(songScene(compact, { rulerOnly: true, energy: 'changed', read: 'V2' })).asked;
    expect(done.filter((one) => one.what === 'stroke' && one.stroke === 'before')).toHaveLength(1);
    expect(done.filter((one) => one.what === 'stroke' && one.stroke === 'after')).toHaveLength(1);
    // Verse 2 says how loud it is where the number of its bar was, in the text colour
    const texts = done.filter((one) => one.what === 'text');
    expect(texts.filter((one) => one.fill === 'muted').map((one) => one.text)).toEqual(['1', '9', '25', '49', '57', '65', '81']);
    const read = texts.find((one) => one.text === '\u221211.8 LUFS')!;
    expect(read).toMatchObject({ fill: 'text', font: '11px Data' });
    expect(read.args[1]).toBe(37);
  });

  test('the moments are marked on the energy line: hollow while one waits, in the AI\u2019s colour while it is tried again, filled once kept', () => {
    const asked = painted(songScene(compact, { rulerOnly: true, energy: 'changed', marks: [[25, 'waiting'], [33, 'now'], [49, 'kept']] })).asked;
    const marks = asked.filter((one) => one.what === 'fill' && ['sunken', 'signal', 'text'].includes(one.fill as string) && one.alpha === 1);
    expect(marks.map((one) => one.fill)).toEqual(['sunken', 'signal', 'text']);
    expect(asked.filter((one) => one.what === 'stroke' && one.stroke === 'warn')).toHaveLength(1);
    // None without moments, and none that is scrolled out of sight
    expect(painted(songScene(compact, { rulerOnly: true })).asked.filter((one) => one.stroke === 'warn')).toEqual([]);
    const away = { ...songScene(compact, { rulerOnly: true, marks: [[25, 'waiting']] }), pxPerBeat: 10, scrollX: 2000 };
    expect(painted(away).asked.filter((one) => one.stroke === 'warn')).toEqual([]);
  });

  test('the energy line where it is scrolled and zoomed, with a bar that is silent, and a picture without the band', () => {
    const base = songScene(compact, { rulerOnly: true });
    // A bar 40 pixels wide, scrolled to the tenth: only the bars in sight are painted, and a silent one breaks the line in two
    const bars = base.energy!.bars.map((bar, i) => (i === 15 ? null : bar));
    const near = painted({ ...base, pxPerBeat: 10, scrollX: 400, energy: { bars } }).asked;
    const line = near.find((one) => one.what === 'stroke' && one.stroke === 'after')!;
    expect(line.args.length).toBeLessThan(2 * 2 * 24);
    expect(Math.min(...line.args.filter((_, i) => i % 2 === 0))).toBeGreaterThan(-90);
    // Bar 16 lies from 200 to 240 in the picture: nothing of the line is in it
    const inGap = line.args.filter((x, i) => i % 2 === 0 && x > 201 && x < 240);
    expect(inGap).toEqual([]);

    // In the app's ruler, with a number at every few bars: the numbers keep clear of a loudness that is read out
    const numbers = (scene: TimelineScene): string[] => painted(scene).asked.filter((one) => one.what === 'text' && one.fill === 'muted').map((one) => one.text!);
    const zoomed = { ...base, pxPerBeat: 10, scrollX: 0, barNumbers: true };
    // (the sections' own numbers first, then those at the grid between them)
    expect(numbers(zoomed).slice(0, 5)).toEqual(['1', '9', '3', '5', '7']);
    expect(numbers({ ...zoomed, energy: { bars, read: { startBeat: 0, words: '\u221211.8 LUFS' } } }).slice(0, 3)).toEqual(['9', '5', '7']);

    const none = painted({ ...base, rulerHeight: 44, energyHeight: 0, height: 44 }).asked;
    expect(none.filter((one) => one.stroke === 'after' || one.fill === 'after')).toEqual([]);
    expect(none.find((one) => one.what === 'stroke' && one.stroke === 'playhead')!.args[1]).toBe(44);
  });

  test('for the app, the ruler says where one is: a bar number at grid lines, and a section\'s name while any of it is in sight', () => {
    const texts = (scene: TimelineScene): Array<{ text: string; x: number }> => painted(scene).asked.filter((one) => one.what === 'text').map((one) => ({ text: one.text!, x: one.args[0]! }));
    // No sections: without it the ruler is empty, with it every few bars have their number, from bar 1 on
    const bare: TimelineScene = { ...songScene(compact), sections: [], rows: [], playheadBeat: null, pxPerBeat: 8, lengthBeats: 128 };
    expect(texts(bare)).toEqual([]);
    const numbered = texts({ ...bare, barNumbers: true });
    expect(numbered.slice(0, 3)).toEqual([{ text: '1', x: 7 }, { text: '3', x: 71 }, { text: '5', x: 135 }]);
    // As far apart as the numbers need
    for (let i = 1; i < numbered.length; i++) expect(numbered[i]!.x - numbered[i - 1]!.x).toBeGreaterThanOrEqual(44);

    // Zoomed into the middle of a section: its name stays at the left edge, and no number stands on a section's own
    const section = { name: 'Verse', bar: 5, startBeat: 16, lengthBeats: 64 };
    const near: TimelineScene = { ...bare, sections: [section], pxPerBeat: 24, scrollX: 30 * 24, barNumbers: true };
    const shown = texts(near);
    expect(shown.find((one) => one.text === 'VERSE')).toEqual({ text: 'VERSE', x: 7 });
    expect(shown.some((one) => one.text === '9' && one.x === 2 * 24 + 7)).toBe(true);
    // As the drawings have it, the name is where the section starts: out of sight here
    expect(texts({ ...near, barNumbers: false }).find((one) => one.text === 'VERSE')!.x).toBeLessThan(0);
    // At the section's start, its own number and no second one
    const atStart = texts({ ...near, scrollX: 16 * 24 - 10 });
    expect(atStart.filter((one) => one.text === '5')).toHaveLength(1);
  });

  test('the made-up song is the one the drawings have', () => {
    const scene = songScene(compact);
    expect(scene.rows).toHaveLength(tracks.length);
    expect(scene.lengthBeats).toBe(SONG.bars * 4);
    expect(scene.pxPerBeat * 4 * SONG.bars).toBeCloseTo(712, 9);
  });
});
