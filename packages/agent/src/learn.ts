// Learning a third-party plugin by listening to it. A plugin tells a host little about itself: names, and a text for
// each value. What a parameter does to sound it does not say. So the plugin is put on a track of a small project
// made for this, known sounds are played through it, and each parameter is moved through its range while the
// others stand at their defaults. What changes in the measurements is what the parameter does: how loud, where in
// the spectrum, whether loud sound is treated differently from quiet, whether a pure tone gets overtones, whether
// the sound goes on after its end, how wide it is.
//
// No model is asked, and nothing leaves the computer. The engine it runs in should be one of its own: the project
// made here is not the user's.
//
// What this cannot know: a parameter that only does something when another one is switched on shows nothing here,
// and is said to show nothing, not to do nothing.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Analysis, Meta, PluginLearned, PluginProfile, ProfileParameter } from '../../protocol/src/generated.ts';
import { EngineError } from '../../protocol/src/client.ts';
import { measureTrack, type AgentEngine } from './measure.ts';

const meta: Meta = { source: 'user' };
const sampleRate = 48000;
/** At this tempo a bar is one second, so the parts of the test sound can be sections of whole bars. */
const bpm = 240;

/**
 * The parts of the test sound, in seconds from its start: where each sounds, and the stretch inside it that is
 * measured. What is measured keeps a second away from where a sound starts and ends, so that nothing of its
 * neighbours is counted with it.
 */
const parts = {
  loud: { name: 'Loud noise', sounds: [0, 5], measured: [1, 4] },
  quiet: { name: 'Quiet noise', sounds: [5, 10], measured: [6, 9] },
  tone: { name: 'Tone', sounds: [10, 14], measured: [11, 13] },
  hit: { name: 'Hit', sounds: [15.25, 15.3], measured: [15, 16] },
  after: { name: 'After the hit', sounds: [16, 16], measured: [16, 18] },
} as const;
type Part = keyof typeof parts;
const totalSeconds = 19;
const toneHz = 1000;
/** How far the track's fader is turned down, to leave room for what a plugin adds. */
const headroomDb = 24;
/** How much quieter the quiet noise is than the loud. */
export const quietBelowLoudDb = 24;

/** The same numbers every time, so that two runs measure the same sound. */
function numbers(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

/** Noise with about the same energy in every octave (Paul Kellet's filter on white noise), at an RMS of 1. */
function pinkNoise(frames: number, seed: number): Float64Array {
  const white = numbers(seed);
  const out = new Float64Array(frames);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  let sum = 0;
  for (let i = 0; i < frames; i++) {
    const w = white();
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
    sum += out[i]! * out[i]!;
  }
  const rms = Math.sqrt(sum / frames);
  for (let i = 0; i < frames; i++) out[i] = out[i]! / rms;
  return out;
}

const gainOf = (db: number): number => 10 ** (db / 20);

/**
 * The test sound, as a 32-bit float WAV with two channels: loud noise, the same noise 24 dB quieter, a pure tone, a
 * short hit, and three seconds of silence. The noise is partly the same on both sides and partly not, so that a change of width shows.
 */
export function writeTestSound(file: string): void {
  const frames = totalSeconds * sampleRate;
  const samples = new Float32Array(frames * 2);
  const fade = Math.round(0.01 * sampleRate);
  const put = (from: number, seconds: number, at: (i: number) => [number, number]): void => {
    const first = Math.round(from * sampleRate);
    const count = Math.round(seconds * sampleRate);
    for (let i = 0; i < count; i++) {
      const edge = Math.min(1, i / fade, (count - 1 - i) / fade);
      const [left, right] = at(i);
      samples[(first + i) * 2] = left * edge;
      samples[(first + i) * 2 + 1] = right * edge;
    }
  };

  const noiseFrames = (parts.loud.sounds[1] - parts.loud.sounds[0]) * sampleRate;
  const both = pinkNoise(noiseFrames, 11);
  const leftOnly = pinkNoise(noiseFrames, 23);
  const rightOnly = pinkNoise(noiseFrames, 37);
  // 0.8 and 0.6: together an RMS of 1 on each side, with a correlation of 0.64
  const noise = (i: number, db: number): [number, number] => [gainOf(db) * (0.8 * both[i]! + 0.6 * leftOnly[i]!), gainOf(db) * (0.8 * both[i]! + 0.6 * rightOnly[i]!)];
  put(parts.loud.sounds[0], parts.loud.sounds[1] - parts.loud.sounds[0], (i) => noise(i, -18));
  put(parts.quiet.sounds[0], parts.quiet.sounds[1] - parts.quiet.sounds[0], (i) => noise(i, -18 - quietBelowLoudDb));
  put(parts.tone.sounds[0], parts.tone.sounds[1] - parts.tone.sounds[0], (i) => {
    const value = gainOf(-12) * Math.sin((2 * Math.PI * toneHz * i) / sampleRate);
    return [value, value];
  });
  put(parts.hit.sounds[0], parts.hit.sounds[1] - parts.hit.sounds[0], (i) => noise(i, -12));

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

/** The small project a plugin is listened to in: one track with the test sound, and a section for each part of it. */
export interface Bench {
  trackId: string;
  sections: Record<Part, string>;
}

/** Makes the project in `folder`, which has to be empty or not there. The engine then has this project open. */
export async function makeBench(engine: AgentEngine, folder: string): Promise<Bench> {
  await engine.command('project.create', { meta, folder: join(folder, 'bench'), name: 'Plugin bench', bpm, sampleRate });
  const file = join(folder, 'test-sound.wav');
  writeTestSound(file);
  const { asset } = await engine.command('asset.import', { meta, path: file });
  const { track } = await engine.command('track.create', { meta, kind: 'audio', name: 'Bench' });
  await engine.command('clip.add', { meta, trackId: track.id, assetId: asset.id, at: { seconds: 0 } });
  // The fader comes after the effects: turned down, a plugin can add that much before what is measured clips
  await engine.command('track.setVolume', { meta, trackId: track.id, volumeDb: -headroomDb });
  const sections = {} as Record<Part, string>;
  for (const part of Object.keys(parts) as Part[]) {
    const { section } = await engine.command('section.create', { meta, name: parts[part].name, startBar: parts[part].measured[0] + 1, lengthBars: parts[part].measured[1] - parts[part].measured[0] });
    sections[part] = section.id;
  }
  return { trackId: track.id, sections };
}

/** What came out of the track for the test sound, as far as it is used here. Levels in dB, of both channels together. */
export interface Heard {
  loudDb: number;
  quietDb: number;
  hitDb: number;
  afterDb: number;
  /** The loud noise in each third-octave band. */
  loudBands: number[];
  /** How far everything but the tone itself is below the tone, where a pure tone went in. */
  besideToneDb: number;
  correlation: number | null;
  /** The highest point of what came out, after the fader, in dBTP. */
  peakDb: number | null;
  bandsHz: number[];
}

/** The level of some bands together. A band that reads its lowest, -120, has nothing in it and adds nothing; with nothing in any, -200. */
const powerOf = (bands: number[]): number => 10 * Math.log10(bands.reduce((sum, db) => sum + (db > -119.5 ? 10 ** (db / 10) : 0), 1e-20));

export async function hear(engine: AgentEngine, bench: Bench): Promise<Heard> {
  const analysis: Analysis = await measureTrack(engine, meta, bench.trackId, 'output');
  const of = (part: Part): number[] => {
    const section = analysis.sections.find((one) => one.sectionId === bench.sections[part]);
    if (!section) throw new Error(`The measurement has no section "${parts[part].name}".`);
    return section.spectrum;
  };
  // How alike the sides are is taken of the loud noise alone. The whole test sound has a tone in it that is the same
  // on both sides, so a cut at the tone's place would read as a change of width.
  const loud: Analysis = await measureTrack(engine, meta, bench.trackId, 'output', { from: { seconds: parts.loud.measured[0] }, to: { seconds: parts.loud.measured[1] } });
  const tone = of('tone');
  // The band the tone is in and the one on each side of it are the tone; the rest is what was added to it
  const toneBand = analysis.bandsHz.reduce((best, hz, index) => (Math.abs(Math.log(hz / toneHz)) < Math.abs(Math.log(analysis.bandsHz[best]! / toneHz)) ? index : best), 0);
  const near = (index: number): boolean => Math.abs(index - toneBand) <= 1;
  return {
    loudDb: powerOf(of('loud')),
    quietDb: powerOf(of('quiet')),
    hitDb: powerOf(of('hit')),
    afterDb: powerOf(of('after')),
    loudBands: of('loud'),
    besideToneDb: powerOf(tone.filter((_db, index) => !near(index))) - powerOf(tone.filter((_db, index) => near(index))),
    correlation: loud.stereo.correlation,
    peakDb: analysis.peaks.trueDb,
    bandsHz: analysis.bandsHz,
  };
}

/** A way a parameter was heard to change the sound. */
export type Heardness = 'level' | 'tone' | 'dynamics' | 'overtones' | 'tail' | 'width';

/** One place of a parameter, and how the sound there differs from the sound at the defaults. */
export interface Place {
  /** What the plugin shows there. */
  text: string;
  /** Nothing came out here. The other numbers then say nothing. */
  silent: boolean;
  /** How much louder the loud noise is. */
  levelDb: number;
  /** Where in the spectrum the change is greatest once the change of level is taken out, and by how much; null where the spectrum keeps its shape. */
  tone: { hz: number; db: number; fromHz: number; toHz: number } | null;
  /** How much more the loud noise was turned up than the quiet one. Below 0: loud sound is held back, as by a compressor. */
  loudOverQuietDb: number;
  /** How far what is beside a pure tone is below it. */
  besideToneDb: number;
  /** How far the two seconds that follow the second with the hit are below it; null for silence. */
  tailBelowHitDb: number | null;
  correlation: number | null;
  /** What came out was at the top of what can be measured: the numbers of this place are not to be trusted. */
  tooLoud: boolean;
}

const one = (value: number): number => Math.round(value * 10) / 10;
const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** Below this a level counts as silence here. */
const silenceDb = -110;

/** How the sound at one place differs from the sound at the defaults. */
export function placeOf(text: string, reference: Heard, heard: Heard): Place {
  // Only bands the test sound has something in
  const top = Math.max(...reference.loudBands);
  const used = reference.loudBands.map((db, index) => ({ index, db })).filter((band) => band.db > top - 40);
  const change = used.map((band) => ({ index: band.index, db: heard.loudBands[band.index]! - band.db }));
  const middle = median(change.map((band) => band.db));
  const shape = change.map((band) => ({ index: band.index, db: band.db - middle }));
  const most = shape.reduce((best, band) => (Math.abs(band.db) > Math.abs(best.db) ? band : best), shape[0]!);
  const spread = Math.max(...shape.map((band) => band.db)) - Math.min(...shape.map((band) => band.db));
  let tone: Place['tone'] = null;
  if (spread >= 2) {
    const strong = shape.filter((band) => Math.sign(band.db) === Math.sign(most.db) && Math.abs(band.db) >= Math.abs(most.db) / 2);
    tone = { hz: reference.bandsHz[most.index]!, db: one(most.db), fromHz: reference.bandsHz[strong[0]!.index]!, toHz: reference.bandsHz[strong.at(-1)!.index]! };
  }
  if (heard.loudDb < silenceDb) return { text, silent: true, levelDb: one(heard.loudDb - reference.loudDb), tone: null, loudOverQuietDb: 0, besideToneDb: one(reference.besideToneDb), tailBelowHitDb: null, correlation: null, tooLoud: false };
  return {
    text,
    silent: false,
    levelDb: one(heard.loudDb - reference.loudDb),
    tone,
    loudOverQuietDb: heard.quietDb < silenceDb || reference.quietDb < silenceDb ? 0 : one(heard.loudDb - reference.loudDb - (heard.quietDb - reference.quietDb)),
    besideToneDb: one(heard.besideToneDb),
    tailBelowHitDb: heard.afterDb < silenceDb ? null : one(heard.afterDb - heard.hitDb),
    correlation: heard.correlation === null ? null : Math.round(heard.correlation * 100) / 100,
    tooLoud: heard.peakDb !== null && heard.peakDb > -0.5,
  };
}

const signed = (db: number): string => `${db > 0 ? '+' : db < 0 ? '\u2212' : ''}${Math.abs(db).toFixed(1)} dB`;
const hzText = (hz: number): string => (hz >= 1000 ? `${one(hz / 1000)} kHz` : `${Math.round(hz)} Hz`);

/** Where in the spectrum, in words: a place, or everything from a place up or down when it reaches the edge. */
function whereText(tone: NonNullable<Place['tone']>, bandsHz: number[]): string {
  if (tone.toHz >= bandsHz.at(-1)! && tone.fromHz > bandsHz[0]!) return `from ${hzText(tone.fromHz)} up`;
  if (tone.fromHz <= bandsHz[0]! && tone.toHz < bandsHz.at(-1)!) return `below ${hzText(tone.toHz)}`;
  return `around ${hzText(tone.hz)}`;
}

/**
 * What a parameter was heard to do, from its places: which kinds of change, and a sentence for each kind with the
 * numbers. Nothing: the places sound like the defaults.
 */
export function describe(reference: Heard, places: Place[]): { heard: Heardness[]; does: string } {
  const heard: Heardness[] = [];
  const lines: string[] = [];
  if (!places.length) return { heard: [], does: 'The plugin did not take a change of it from outside its own window, so it was not listened to.' };
  const each = (say: (place: Place) => string): string => places.map((place) => `${place.silent ? 'silence' : say(place)} at "${place.text}"`).join(', ');
  const referenceTail = reference.afterDb < silenceDb ? null : reference.afterDb - reference.hitDb;
  // A place where nothing comes out says something of the level only
  const sounding = places.filter((place) => !place.silent);

  const tonal = sounding.some((place) => place.tone !== null);
  // A change of level that comes with a change of tone is part of that change, and is said there
  if (places.some((place) => Math.abs(place.levelDb) >= 1)) {
    heard.push('level');
    lines.push(`Level: ${each((place) => signed(place.levelDb))}.`);
  }
  if (tonal) {
    heard.push('tone');
    lines.push(`Tone: ${each((place) => (place.tone ? `${signed(place.tone.db)} ${whereText(place.tone, reference.bandsHz)}` : 'no change'))}.`);
  }
  if (sounding.some((place) => Math.abs(place.loudOverQuietDb) >= 1)) {
    heard.push('dynamics');
    const down = sounding.some((place) => place.loudOverQuietDb <= -1);
    lines.push(`${down ? 'Holds loud sound back more than quiet sound' : 'Turns quiet sound down more than loud sound'}: by ${each((place) => `${Math.abs(place.loudOverQuietDb).toFixed(1)} dB`)}.`);
  }
  if (sounding.some((place) => Math.max(place.besideToneDb, reference.besideToneDb) > -60 && Math.abs(place.besideToneDb - reference.besideToneDb) >= 6)) {
    heard.push('overtones');
    lines.push(`Adds overtones to a pure tone: ${each((place) => `${signed(place.besideToneDb)} beside the tone`)}.`);
  }
  if (sounding.some((place) => (place.tailBelowHitDb === null) !== (referenceTail === null) || (place.tailBelowHitDb !== null && referenceTail !== null && Math.abs(place.tailBelowHitDb - referenceTail) >= 6))) {
    heard.push('tail');
    lines.push(`The sound goes on after it has ended: ${each((place) => (place.tailBelowHitDb === null ? 'nothing' : `${signed(place.tailBelowHitDb)} against the hit, in the two seconds after it`))}.`);
  }
  if (reference.correlation !== null && sounding.some((place) => place.correlation !== null && Math.abs(place.correlation - reference.correlation!) >= 0.1)) {
    heard.push('width');
    lines.push(`Width: ${each((place) => (place.correlation === null ? 'not two sides' : `the sides are ${place.correlation.toFixed(2)} alike`))} (1 is the same on both sides, 0 nothing in common).`);
  }
  const tooLoud = places.filter((place) => place.tooLoud).map((place) => `"${place.text}"`);
  if (tooLoud.length) lines.push(`At ${tooLoud.join(', ')} it was too loud to measure well: those numbers are not to be trusted.`);
  return { heard, does: lines.join(' ') || 'Nothing was heard to change with the other parameters at their defaults. It may need another one switched on.' };
}

/** A value to try: what to set, and what to call it. */
export interface Setting {
  text: string;
  parameters: Record<string, number | string | boolean>;
}

/**
 * Sets each of the settings in turn on the device, and hears the test sound through it. The device stays at the
 * last. A setting the engine refuses is left out: some plugins take no change of a parameter from outside, and that
 * is no reason to learn nothing of the others.
 */
export async function sweep(engine: AgentEngine, bench: Bench, pluginId: string, reference: Heard, settings: Setting[]): Promise<Place[]> {
  const places: Place[] = [];
  for (const setting of settings) {
    try {
      await engine.command('plugin.setParameters', { meta, pluginId, parameters: setting.parameters });
    } catch (error) {
      if (error instanceof EngineError) continue;
      throw error;
    }
    places.push(placeOf(setting.text, reference, await hear(engine, bench)));
  }
  return places;
}

/**
 * The places of a third-party plugin's parameter that are tried: both ends and three between for a number, every
 * step of a choice up to eight, off and on. Each is set by the value the scan read its text at, and called by the
 * text. None for a parameter that shows the same at every place: there is nothing to tell its places apart by.
 */
export function settingsOf(parameter: ProfileParameter): Setting[] {
  const texts = parameter.texts;
  if (!texts.length) return [];
  let picked = texts;
  if (parameter.kind === 'number' && texts.length > 5) picked = [0, 0.25, 0.5, 0.75, 1].map((at) => texts[Math.round(at * (texts.length - 1))]!);
  else if (texts.length > 8) picked = Array.from({ length: 8 }, (_unused, index) => texts[Math.round((index * (texts.length - 1)) / 7)]!);
  const seen = new Set<string>();
  const settings = picked.filter((one) => !seen.has(one.text) && seen.add(one.text)).map((one) => ({ text: one.text, parameters: { [parameter.id]: one.value } }));
  return settings.length > 1 ? settings : [];
}

export interface LearnedParameter {
  id: string;
  name: string;
  heard: Heardness[];
  does: string;
  places: Place[];
}

/** What listening found of a plugin. */
export interface Learned {
  plugin: string;
  name: string;
  /** How it was learned, so that what was learned in an older way can be told apart and done again. */
  method: 'listening-1';
  at: string;
  /** What the plugin does to the test sound with everything at its defaults, against the sound without it. */
  atDefaults: string;
  /** Every kind of change any of its parameters was heard to make. */
  heard: Heardness[];
  parameters: LearnedParameter[];
  /** Parameters that were not tried: more than the limit, or not among those that matter. */
  left: number;
}

export interface LearnOptions {
  /** The plugin, by the id plugin.list gives it. */
  plugin: string;
  /** An empty folder, or one that is not there yet, for the project that is made. */
  folder: string;
  /** Also the parameters that are not marked as mattering. */
  all?: boolean;
  /** At most this many parameters. 40 if left out. */
  limit?: number;
  onProgress?(done: number, of: number, name: string): void;
  signal?: AbortSignal;
}

/**
 * Listens to a third-party plugin: one parameter after the other through its range, with the others at their
 * defaults. The engine is left with the project made for this open.
 */
export async function learnPlugin(engine: AgentEngine, options: LearnOptions): Promise<Learned> {
  const { profile } = await engine.command('plugin.getProfile', { meta, plugin: options.plugin });
  const bench = await makeBench(engine, options.folder);
  const dry = await hear(engine, bench);
  const { plugin: device } = await engine.command('plugin.insert', { meta, trackId: bench.trackId, type: 'vst3', plugin: options.plugin });
  const reference = await hear(engine, bench);
  const { checkpoint } = await engine.command('history.checkpoint', { meta, name: 'At its defaults' });

  const asked = profile.parameters.filter((parameter) => (options.all || parameter.matters) && settingsOf(parameter).length > 1);
  const tried = asked.slice(0, options.limit ?? 40);
  const parameters: LearnedParameter[] = [];
  for (const [index, parameter] of tried.entries()) {
    if (options.signal?.aborted) throw new Error('Stopped.');
    options.onProgress?.(index, tried.length, parameter.name);
    const places = await sweep(engine, bench, device.id, reference, settingsOf(parameter));
    parameters.push({ id: parameter.id, name: parameter.name, ...describe(reference, places), places });
    // Back to the defaults for the next one
    await engine.command('history.restore', { meta, checkpointId: checkpoint.id });
  }
  options.onProgress?.(tried.length, tried.length, '');

  const defaults = describe(dry, [placeOf('its defaults', dry, reference)]);
  return {
    plugin: options.plugin,
    name: profile.name,
    method: 'listening-1',
    at: new Date().toISOString(),
    atDefaults: defaults.heard.length ? defaults.does : 'With everything at its defaults it changes nothing that was measured.',
    heard: [...new Set(parameters.flatMap((parameter) => parameter.heard))],
    parameters,
    left: profile.parameters.length - tried.length,
  };
}

/** What was learned, as the engine keeps it with the plugin: the words, the kinds, and of each place the numbers a rule can go by. */
export function toKeep(learned: Learned): PluginLearned {
  return {
    method: learned.method,
    at: learned.at,
    atDefaults: learned.atDefaults,
    heard: learned.heard,
    parameters: learned.parameters.map((parameter) => ({
      id: parameter.id,
      heard: parameter.heard,
      does: parameter.does,
      // Where nothing came out, or more than can be measured, there are no numbers to go by
      places: parameter.places
        .filter((place) => !place.silent && !place.tooLoud)
        .map((place) => ({ text: place.text, levelDb: place.levelDb, toneDb: place.tone?.db ?? 0, dynamicsDb: place.loudOverQuietDb })),
    })),
    left: learned.left,
  };
}

/** One place of a parameter as it is kept. */
export type KeptPlace = PluginLearned['parameters'][number]['places'][number];

/**
 * The number a text begins with, and what follows it: "7.2 dB" is 7.2 and "db". Thousands and thousandths are
 * brought to the unit itself, as the engine does: "2.00 kHz" is 2000 and "hz", "15 ms" is 0.015 and "s".
 */
const numberOf = (text: string): { number: number; unit: string } | null => {
  const found = /^\s*([+\u2212-]?\d+(?:\.\d+)?)\s*(.*?)\s*$/.exec(text);
  if (!found) return null;
  const number = Number(found[1]!.replace('\u2212', '-'));
  const unit = found[2]!.toLowerCase();
  if (unit === 'khz') return { number: number * 1000, unit: 'hz' };
  if (unit === 'ms' || unit === 'msec') return { number: number / 1000, unit: 's' };
  return { number, unit: unit === 'sec' ? 's' : unit };
};

/**
 * Where on its way from 0 to 1 a parameter stands at a setting: a text the plugin shows, a value from 0 to 1, or off
 * and on. A text the scan did not read is placed between the two it lies between, when they carry the same unit.
 * null: it cannot be told.
 */
export function whereOf(parameter: ProfileParameter, setting: string | number | boolean): number | null {
  if (typeof setting === 'boolean') return setting ? 1 : 0;
  if (typeof setting === 'number') return setting >= 0 && setting <= 1 ? setting : null;
  const wanted = setting.trim().toLowerCase();
  const same = parameter.texts.find((one) => one.text.trim().toLowerCase() === wanted);
  if (same) return same.value;
  const asked = numberOf(setting);
  if (!asked) return null;
  for (let index = 0; index + 1 < parameter.texts.length; index++) {
    const low = parameter.texts[index]!;
    const high = parameter.texts[index + 1]!;
    const from = numberOf(low.text);
    const to = numberOf(high.text);
    if (!from || !to || from.unit !== to.unit || from.number === to.number || (asked.unit !== '' && asked.unit !== from.unit)) continue;
    const part = (asked.number - from.number) / (to.number - from.number);
    if (part >= 0 && part <= 1) return low.value + part * (high.value - low.value);
  }
  return null;
}

/**
 * What a setting of a parameter was heard to do, from the places that were tried: at one of them what was measured
 * there, between two of them a straight line from the one to the other. null: it is not known, because the setting
 * cannot be placed or lies beyond the places that could be measured.
 */
export function heardAt(parameter: ProfileParameter, places: KeptPlace[], setting: string | number | boolean): { levelDb: number; toneDb: number; dynamicsDb: number } | null {
  const at = whereOf(parameter, setting);
  if (at === null) return null;
  const known = places
    .map((place) => ({ place, at: whereOf(parameter, place.text) }))
    .filter((one): one is { place: KeptPlace; at: number } => one.at !== null)
    .sort((a, b) => a.at - b.at);
  const on = known.find((one) => Math.abs(one.at - at) < 1e-6);
  if (on) return { levelDb: on.place.levelDb, toneDb: on.place.toneDb, dynamicsDb: on.place.dynamicsDb };
  for (let index = 0; index + 1 < known.length; index++) {
    const low = known[index]!;
    const high = known[index + 1]!;
    if (at < low.at || at > high.at) continue;
    const part = (at - low.at) / (high.at - low.at);
    const between = (from: number, to: number): number => one(from + part * (to - from));
    return { levelDb: between(low.place.levelDb, high.place.levelDb), toneDb: between(low.place.toneDb, high.place.toneDb), dynamicsDb: between(low.place.dynamicsDb, high.place.dynamicsDb) };
  }
  return null;
}

/** Listens to a plugin in `engine`, which is left with the project made for it, and has `keeper` keep what was found. */
export async function learnAndKeep(engine: AgentEngine, keeper: AgentEngine, options: LearnOptions): Promise<PluginProfile> {
  const learned = await learnPlugin(engine, options);
  return (await keeper.command('plugin.setProfile', { meta, plugin: options.plugin, learned: toKeep(learned) })).profile;
}

/**
 * What a model is told of a plugin of the user's that it may use: its parameters, what each shows from one end to
 * the other, what listening found each to do, and the user's own words on the plugin and on its parameters. `shown`:
 * what each stands at now, for a plugin that is on a track.
 */
export function pluginText(profile: PluginProfile, shown?: Record<string, string>): string {
  const learned = profile.learned;
  const lines: string[] = [];
  if (learned) {
    lines.push(`Listening to it (test sounds through it, one parameter moved at a time, the others at their defaults) found: ${learned.atDefaults}`);
    if (learned.stale) lines.push('The plugin\u2019s file has changed since it was listened to: this may be of an older version of it.');
  } else {
    lines.push('It has not been listened to, so what its parameters do is known from their names only.');
  }
  const said = profile.parameters.some((one) => one.matters && one.words);
  if (profile.words) lines.push(`The user says of it: ${JSON.stringify(profile.words)}`);
  if (profile.words || said) lines.push('What the user says is their own knowledge of the plugin and how they want it used. Where it differs from what was heard, go by the user.');
  const heard = new Map((learned?.parameters ?? []).map((parameter) => [parameter.id, parameter.does]));
  for (const parameter of profile.parameters.filter((one) => one.matters).slice(0, 80)) {
    const range = parameter.kind === 'number' ? `from "${parameter.texts[0]?.text ?? ''}" to "${parameter.texts.at(-1)?.text ?? ''}"` : `one of ${parameter.texts.map((one) => `"${one.text}"`).join(', ')}`;
    const now = shown && parameter.id in shown ? `, now "${shown[parameter.id]}"` : '';
    const does = heard.get(parameter.id);
    lines.push(`  ${parameter.id} "${parameter.name}": ${range}${now}.${does ? ` Heard: ${does}` : ''}${parameter.words ? ` The user says: ${JSON.stringify(parameter.words)}` : ''}`);
  }
  if (learned && learned.left > 0) lines.push(`  ${learned.left} of its parameters were not listened to.`);
  return lines.join('\n');
}
