// The check against Live's own export, on a made-up case: a made-up Set with made-up audio is imported and rendered
// by the real engine, and the render is held against a file that has the sounds where Live would put them. Where
// that is, is worked out by hand below, from the Set's numbers alone.
//
// This shows that the tool does what it says and that the importer and the engine agree with that reading of the
// numbers. Whether Live reads them the same way, only a Set made in Live and Live's export of it can show.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, test } from 'vitest';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { AudioFileError, compare, formatComparison, lagAt, loudness, readAudioFile } from '../src/index.ts';
import type { AudioSamples } from '../src/index.ts';
import { main } from '../src/check-cli.ts';
import { BURST_SECONDS, bursts, writeAiff, writeWav } from './audio.ts';
import { audioClip, liveSet, mainTrack, midiClip, track } from './made-up.ts';

let scratch: string;
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'gk-live-check-'));
});
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const audio = (mono: Float32Array, sampleRate = 48000): AudioSamples => ({ sampleRate, channels: 1, frames: mono.length, mono });

describe('reading a render', () => {
  it('reads WAV at 16, 24 and 32 bits and AIFF, and adds the channels up', () => {
    const signal = bursts(0.5, [0.1, 0.3]);
    for (const bits of [16, 24, 32] as const) {
      const file = join(scratch, `read-${bits}.wav`);
      writeWav(file, signal, 48000, bits);
      const read = readAudioFile(file);
      expect([read.sampleRate, read.channels, read.frames]).toEqual([48000, 2, signal.length]);
      const furthest = read.mono.reduce((most, value, i) => Math.max(most, Math.abs(value - signal[i]!)), 0);
      expect(furthest).toBeLessThan(bits === 16 ? 1e-4 : 1e-6);
    }
    for (const bits of [16, 24] as const) {
      const file = join(scratch, `read-${bits}.aif`);
      writeAiff(file, signal, 44100, bits);
      const read = readAudioFile(file);
      expect([read.sampleRate, read.channels, read.frames]).toEqual([44100, 1, signal.length]);
      expect(read.mono.reduce((most, value, i) => Math.max(most, Math.abs(value - signal[i]!)), 0)).toBeLessThan(bits === 16 ? 1e-4 : 1e-6);
    }
  });

  it('says so when a file is something else', () => {
    const file = join(scratch, 'not-audio.wav');
    writeFileSync(file, 'made up, and not audio');
    expect(() => readAudioFile(file)).toThrow(AudioFileError);
    expect(() => readAudioFile(file)).toThrow('This is neither a WAV nor an AIFF file.');
  });
});

describe('how far apart two renders are', () => {
  const places = [0.5, 1.5, 2.5];
  const first = loudness(audio(bursts(4, places.map((at) => at + 0.02))));

  it('finds a sound that comes later or earlier in the other file, to the millisecond', () => {
    for (const shift of [0, 0.004, 0.0125, -0.03, 0.08]) {
      const second = loudness(audio(bursts(4, places.map((at) => at + 0.02 + shift))));
      for (const at of places) {
        const lag = lagAt(first, second, at);
        expect(lag.found).toBe(true);
        if (lag.found) expect(lag.ms).toBeCloseTo(shift * 1000, 0);
      }
    }
  });

  it('finds it in a file at another sample rate too', () => {
    const second = loudness(audio(bursts(4, places.map((at) => at + 0.02 + 0.02), 44100), 44100));
    const lag = lagAt(first, second, 1.5);
    expect(lag.found && Math.abs(lag.ms - 20) < 1).toBe(true);
  });

  it('says so when there is nothing to hear, when the sound does not change, and when nothing nearby is alike', () => {
    expect(lagAt(first, first, 3.2)).toEqual({ found: false, why: 'silent' });
    const tone = loudness(audio(Float32Array.from({ length: 96000 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48000))));
    expect(lagAt(tone, tone, 1)).toEqual({ found: false, why: 'steady' });
    // Half a second off is further than is looked
    const far = loudness(audio(bursts(4, places.map((at) => at + 0.52))));
    expect(lagAt(first, far, 0.5)).toEqual({ found: false, why: 'unlike' });
  });

  it('holds every place against the limit, and says it in words', () => {
    const theirs = audio(bursts(4, places.map((at) => at + 0.02)));
    const close = compare(audio(bursts(4, [0.52, 1.526, 2.517])), theirs, places.map((seconds) => ({ seconds, what: 'a clip' })));
    expect(close.rows.map((row) => row.lag.found && Math.round(row.lag.ms))).toEqual([0, 6, -3]);
    expect([close.compared, close.withinLimit, Math.round(close.worstMs)]).toEqual([3, true, 6]);
    expect(formatComparison(close)).toContain('Clip starts: 3. Compared: 3.\nFurthest apart: 6.0 ms.\nEvery clip start that could be compared is within 10 ms.\n');

    const late = compare(audio(bursts(4, [0.52, 1.546, 2.52])), theirs, [...places, 3.3].map((seconds) => ({ seconds, what: '' })));
    expect([late.compared, late.withinLimit, Math.round(late.worstMs)]).toEqual([3, false, 26]);
    const text = formatComparison(late);
    expect(text).toContain('   0:01.500  26.0 ms late  <- more than 10 ms\n');
    expect(text).toContain('   0:03.300  nothing to hear there in the other file\n');
    expect(text).toContain('Clip starts: 4. Compared: 3. Could not be told (silence, or a steady sound): 1.\nFurthest apart: 26.0 ms.\nNOT within 10 ms at every clip start.\n');
    // Nothing compared is not a pass
    expect(compare(theirs, theirs, [{ seconds: 3.3, what: '' }]).withinLimit).toBe(false);
  });
});

describe.skipIf(!engineProgram)('a made-up Set, imported and rendered, against where Live would put the sounds', () => {
  let live: string;
  let set: string;
  let render: string;
  let out = '';
  let err = '';
  const run = async (args: string[]): Promise<number> => {
    out = '';
    err = '';
    return main(args, (text) => (out += text), (text) => (err += text));
  };

  // The Set: 100 bpm for the first eight beats, 120 bpm after them. A beat is 0.6 seconds, then 0.5.
  //
  // "Plain" is not warped. It begins at beat 2, which is 1.2 s, a quarter of a second into its file. The file's
  // bursts at 0.3 s and 1.3 s are heard at 1.25 s and 2.25 s.
  //
  // "Warped" begins at beat 12, which is 4.8 + 4 * 0.5 = 6.8 s, at beat 2 of its file's own count. Its markers say:
  // second 1 of the file is beat 2, second 2.5 is beat 4, second 4 is beat 7. The burst at 1.05 s of the file is
  // 0.05 s into a stretch where 1.5 s are 2 beats: beat 2.0667 of the file, 0.0667 beats into the clip, 6.8333 s.
  // The burst at 2.6 s is 0.1 s into a stretch where 1.5 s are 3 beats: beat 4.2, 2.2 beats into the clip, 7.9 s.
  //
  // "Looped" begins at beat 20, which is 10.8 s, and plays beats 1 to 3 of its file three times: at 10.8, 11.8 and
  // 12.8 s. Its file runs at the song's tempo. The burst at 0.52 s of the file is beat 1.04: 0.02 s into each round.
  //
  // "Slowed" is not warped and is an octave down: half the speed. It begins at beat 28, which is 14.8 s, at the
  // start of its file. The burst at 0.05 s of the file is heard 0.1 s in: 14.9 s.
  const heard = [1.25, 2.25, 6.8 + 0.1 / 3, 7.9, 10.82, 11.82, 12.82, 14.9];
  const starts = [1.2, 6.8, 10.8, 11.8, 12.8, 14.8];

  beforeAll(async () => {
    live = join(scratch, 'Made-up Project');
    writeWav(join(live, 'Samples', 'plain.wav'), bursts(3, [0.3, 1.3]));
    writeWav(join(live, 'Samples', 'warped.wav'), bursts(4, [1.05, 2.6]));
    writeWav(join(live, 'Samples', 'looped.wav'), bursts(2, [0.52]));
    writeWav(join(live, 'Samples', 'slowed.wav'), bursts(2, [0.05]));
    const sample = (name: string): { type: number; relative: string } => ({ type: 3, relative: `Samples/${name}.wav` });
    set = join(live, 'made-up.als');
    writeFileSync(set, gzipSync(liveSet({
      tracks: [
        track({ id: 1, name: 'Plain', arrangement: [audioClip({ name: 'a', start: 2, end: 6, loop: { start: 0.25, end: 2.45 }, frames: 144000, sample: sample('plain') })] }),
        track({ id: 2, name: 'Warped', arrangement: [audioClip({ name: 'b', start: 12, end: 17, warped: true, markerList: [{ seconds: 0, beats: 0 }, { seconds: 1, beats: 2 }, { seconds: 2.5, beats: 4 }, { seconds: 4, beats: 7 }], loop: { start: 2, end: 7 }, frames: 192000, sample: sample('warped') })] }),
        track({ id: 3, name: 'Looped', arrangement: [audioClip({ name: 'c', start: 20, end: 26, warped: true, markerList: [{ seconds: 0, beats: 0 }, { seconds: 2, beats: 4 }], loop: { start: 1, end: 3, on: true }, frames: 96000, sample: sample('looped') })] }),
        track({ id: 4, name: 'Slowed', arrangement: [audioClip({ name: 'd', start: 28, end: 32, loop: { start: 0, end: 1 }, pitch: -12, frames: 96000, sample: sample('slowed') })] }),
        track({ element: 'MidiTrack', id: 5, name: 'Keys', arrangement: [midiClip(0)] }),
      ],
      main: mainTrack({ tempo: 100, tempoEvents: [{ time: -63072000, value: 100 }, { time: 8, value: 100 }, { time: 8, value: 120 }] }),
    })));
    render = join(scratch, 'ours.wav');
    expect(await run(['import', set, '--into', join(scratch, 'Imported'), '--render', render, '--engine', engineProgram!])).toBe(0);
  }, 120000);

  test('the import command makes the project, prints the report and renders', () => {
    expect(err).toBe('');
    expect(out).toContain(`Project made in ${join(scratch, 'Imported')}\n\nCarried over (5)\n  tempo: 100 to 120 bpm, in 4/4\n  track Plain: An audio track, with 1 clip\n`);
    expect(out).toContain('  track Looped: An audio track, with 1 clip of Live\'s as 3 clips\n');
    expect(out).toContain('  track Keys: A MIDI track: it has to be audio first.');
    expect(out).toMatch(/Rendered 16\.80 seconds to .*ours\.wav\n$/);
    expect(existsSync(join(scratch, 'Imported', 'commands.jsonl'))).toBe(true);
    // The Set's own folder holds what it held: nothing was written there
    expect(existsSync(join(live, 'commands.jsonl'))).toBe(false);
  });

  test('every clip start lines up within 10 ms with where the Set\'s numbers put it', async () => {
    const theirs = join(scratch, 'as-live-would.wav');
    // Live's export need not be at the project's sample rate, nor in the same format
    writeWav(theirs, bursts(16.8, heard, 44100), 44100, 24);
    const code = await run(['compare', set, '--ours', render, '--live', theirs]);
    expect(err).toBe('');
    expect(out).toContain('Clip starts: 6. Compared: 6.\n');
    expect(out).toContain('Every clip start that could be compared is within 10 ms.\n');
    expect(code).toBe(0);
    for (const start of starts) expect(out).toContain(`0:${start.toFixed(3).padStart(6, '0')}  `);

    // The same by the samples: each burst in the render is where it should be
    const ours = loudness(readAudioFile(render));
    const expected = loudness({ sampleRate: 48000, channels: 1, frames: Math.round(16.8 * 48000), mono: bursts(16.8, heard) });
    for (const at of heard) {
      const lag = lagAt(expected, ours, at, { beforeMs: 30, afterMs: 30 + BURST_SECONDS * 1000 + 30, searchMs: 50 });
      expect(lag.found && Math.abs(lag.ms) <= 10, `the burst at ${at.toFixed(3)} s: ${JSON.stringify(lag)}`).toBe(true);
    }
  });

  test('a render that is 30 ms off is not lined up, and the command ends with 1', async () => {
    const theirs = join(scratch, 'thirty-off.wav');
    writeWav(theirs, bursts(16.8, heard.map((at) => at - 0.03)));
    expect(await run(['compare', set, '--ours', render, '--live', theirs])).toBe(1);
    expect(out).toMatch(/0:01\.200 {2}(29|30|31)\.\d ms late {2}<- more than 10 ms {3}Plain › a\n/);
    expect(out).toContain('NOT within 10 ms at every clip start.\n');
    // A wider limit can be asked for
    expect(await run(['compare', set, '--ours', render, '--live', theirs, '--within', '40'])).toBe(0);
  });

  it('explains itself when the command line is wrong, and says which file is not there', async () => {
    expect(await run([])).toBe(2);
    expect(err).toContain('Give a command: import or compare.');
    expect(await run(['compare', set, '--ours', render])).toBe(2);
    expect(await run(['import', set])).toBe(2);
    expect(err).toContain('--into <new folder>');
    expect(await run(['compare', set, '--ours', render, '--live', join(scratch, 'no such file.wav')])).toBe(1);
    expect(err).toContain('There is no such file');
    // A folder that holds something already is not taken: the engine says so
    expect(await run(['import', set, '--into', join(scratch, 'Imported'), '--engine', engineProgram!])).toBe(1);
    expect(err).not.toBe('');
  });
});
