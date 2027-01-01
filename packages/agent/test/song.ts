// A made-up song for the agent's tests: three tracks of plain tones whose measurements are known beforehand.
// Nothing in it is recorded.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FakeScript, Tool } from 'keeperkit/llm';
import type { EngineClient, Meta } from '../../protocol/src/index.ts';
import type { AgentEngine, MasterTarget, Session } from '../src/index.ts';

export const user: Meta = { source: 'user' };

/** A stereo sound, the same on both sides, as a 32-bit float WAV. */
export function writeSound(file: string, seconds: number, at: (t: number) => number, sampleRate = 48000): void {
  const frames = Math.round(seconds * sampleRate);
  const samples = new Float32Array(frames * 2);
  for (let f = 0; f < frames; f++) samples[f * 2] = samples[f * 2 + 1] = at(f / sampleRate);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples.byteLength, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(3, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 8, 28);
  header.writeUInt16LE(8, 32);
  header.writeUInt16LE(32, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples.byteLength, 40);
  writeFileSync(file, Buffer.concat([header, Buffer.from(samples.buffer)]));
}

export interface Song {
  voice: string;
  guitar: string;
  bass: string;
  master: string;
  verse: string;
  chorus: string;
}

/**
 * Four seconds at 120 beats a minute: a verse and a chorus of one bar each.
 * The voice is a quiet tone at 1 kHz. The guitar has the same tone three times as strong, and one at 250 Hz: it
 * covers the voice. The bass is a tone at 63 Hz. `levelDb` is every track's fader.
 */
export async function makeSong(client: EngineClient, scratch: string, name: string, levelDb = -12): Promise<Song> {
  await client.command('project.create', { meta: user, folder: join(scratch, name), name, bpm: 120 });
  const bring = async (file: string, at: (t: number) => number): Promise<string> => {
    const path = join(scratch, `${name} ${file}.wav`);
    writeSound(path, 4, at);
    return (await client.command('asset.import', { meta: user, path })).asset.id;
  };
  const track = async (title: string, assetId: string): Promise<string> => {
    const id = (await client.command('track.create', { meta: user, kind: 'audio', name: title })).track.id;
    await client.command('clip.add', { meta: user, trackId: id, assetId, at: { seconds: 0 } });
    await client.command('track.setVolume', { meta: user, trackId: id, volumeDb: levelDb });
    return id;
  };
  const tone = (hz: number, level: number) => (t: number) => level * Math.sin(2 * Math.PI * hz * t);
  const voice = await track('Voice', await bring('voice', tone(1000, 0.1)));
  const guitar = await track('Guitar', await bring('guitar', (t) => tone(1000, 0.3)(t) + tone(250, 0.3)(t)));
  const bass = await track('Bass', await bring('bass', tone(63, 0.4)));
  const verse = (await client.command('section.create', { meta: user, name: 'Verse', startBar: 1, lengthBars: 1 })).section.id;
  const chorus = (await client.command('section.create', { meta: user, name: 'Chorus', startBar: 2, lengthBars: 1 })).section.id;
  const project = (await client.command('project.getState', { meta: user, detail: 'full' })).project!;
  return { voice, guitar, bass, master: project.tracks.find((one) => one.kind === 'master')!.id, verse, chorus };
}

/**
 * An engine with a hook that is asked before every command goes to it: to let something else happen at a certain
 * moment (the user moves a fader while the AI measures), or to fail there as an engine that fell would. What the
 * hook gives back, if it gives something, is the answer, and the engine is not asked.
 */
export function hooked(engine: AgentEngine, hook: (name: string, params: Record<string, unknown>) => unknown): AgentEngine {
  return {
    command: async (name, params) => {
      const instead = await hook(name, params as unknown as Record<string, unknown>);
      return instead === undefined ? engine.command(name, params) : (instead as never);
    },
  };
}

/** Calls one of a session's tools as a model would, and gives what it answered. */
export async function call(session: Session, name: string, input: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean; image?: { mediaType: string; data: string } }> {
  const tool = session.tools().find((one: Tool) => one.name === name);
  if (!tool) throw new Error(`The stage has no tool ${name}.`);
  const result = await tool.run(input, { call: { name, input }, turn: 0, messages: [] });
  return typeof result === 'string' ? { text: result, isError: false } : { text: result.text, isError: !!result.isError, ...(result.image ? { image: result.image } : {}) };
}

/**
 * A scripted model that masters by the book: it reads the loudness of the mix, puts a limiter on the master whose
 * gain closes the gap to the target, corrects it until it lands, and finishes.
 */
export function masterByTheBook(masterTrackId: string, target: MasterTarget): FakeScript {
  let limiter = '';
  return ({ turn, results }) => {
    // What the tools answered to the model's last answer
    const last = results.at(-1);
    const limit = (gainDb: number, insert: boolean) => ({
      calls: [
        {
          name: 'edit_plugins',
          input: {
            reason: insert ? 'A limiter last on the master brings the mix up to the target.' : 'A little more gain into the limiter to land on the target.',
            goal: { measure: 'integrated_lufs', of: 'mix', direction: 'to', target: target.lufs },
            commands: [
              insert
                ? { command: 'plugin.insert', params: { trackId: masterTrackId, type: 'limiter', parameters: { gainDb, ceilingDb: target.ceilingDb } } }
                : { command: 'plugin.setParameters', params: { pluginId: limiter, parameters: { gainDb } } },
            ],
          },
        },
      ],
    });
    if (!last) return { text: 'Measuring the mix first.', calls: [{ name: 'measure', input: { what: 'mix' } }] };
    if (last.name === 'measure') return limit(Math.round((target.lufs - Number(/integrated (-?[\d.]+) LUFS/.exec(last.text)![1])) * 10) / 10, true);
    if (last.name === 'edit_plugins') {
      limiter = /New: plugin (plg_[0-9a-z]{12})/.exec(last.text)?.[1] ?? limiter;
      const after = Number(/(-?[\d.]+) after/.exec(last.text)![1]);
      if (Math.abs(after - target.lufs) > 0.3 && turn < 6) {
        const gain = Number(((last.input.commands[0].params.parameters as { gainDb: number }).gainDb + target.lufs - after).toFixed(1));
        return limit(gain, false);
      }
      return { calls: [{ name: 'finish_stage', input: { summary: 'A limiter on the master brings the mix to the target loudness with its ceiling at -1 dBTP.', needs_ear: ['Whether the limiter can be heard working on the loudest notes.'] } }] };
    }
    return null;
  };
}
