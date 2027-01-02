// The user's sample folder: the risers, impacts and sweeps they have collected, for the AI to dress a change of
// section with. One folder, picked in Settings. Each sound is measured by the engine once (`sample.measure`) and
// sorted here without a model: by how its level and its brightness move from start to end. The user can correct the
// sorting, and a correction stays through a later scan. Nothing of the folder is changed; a sound that is used is
// copied into the project.
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import type { Commands, Key, Project } from '../../protocol/src/generated.ts';
import type { AgentEngine } from './measure.ts';

export const sampleKinds = ['riser', 'downer', 'impact', 'sweep', 'other'] as const;
export type SampleKind = (typeof sampleKinds)[number];
/** In a sentence: "a riser", "an impact". */
export const kindWords: Record<SampleKind, string> = { riser: 'a riser', downer: 'a downer', impact: 'an impact', sweep: 'a sweep', other: 'a sound' };

export interface Sample {
  /** Made from where the file is in the folder: the same after every scan. */
  id: string;
  /** Where it is in the folder, with forward slashes. */
  file: string;
  /** The file's name without its ending. */
  name: string;
  seconds: number;
  kind: SampleKind;
  /** user: the user said what it is, and a scan leaves it so. */
  sortedBy: 'app' | 'user';
  /** Where its highest point is, and how high in dB of full scale. */
  peakAtSeconds: number;
  peakDb: number;
  /** "A minor", where the sound has a pitch the engine is sure enough of. null: noise, or unsure. */
  key: string | null;
  /** What the file was when it was measured: one that has not changed is not measured again. */
  bytes: number;
  modifiedMs: number;
}

/** The folder with what was found in it. */
export interface SampleSource {
  folder: string;
  samples: Sample[];
}

export type SoundReading = Pick<Commands['sample.measure']['result'], 'seconds' | 'measuredSeconds' | 'perSecond' | 'levelsDb' | 'brightHz' | 'peakAtSeconds' | 'peakDb' | 'key' | 'keyConfidence'>;

const mean = (values: number[]): number => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);

/** The slope of a line through the values, over their whole length: how much they rise from the first to the last. */
const riseOf = (values: number[]): number => {
  const n = values.length;
  if (n < 2) return 0;
  const mid = (n - 1) / 2;
  const average = mean(values);
  let above = 0;
  let below = 0;
  for (let i = 0; i < n; i++) {
    above += (i - mid) * (values[i]! - average);
    below += (i - mid) * (i - mid);
  }
  return (above / below) * (n - 1);
};

/** A sound is sure enough of its key to be held to it. Noise gets a key too, with less than this. */
export const sureOfKey = 0.6;
/** Longer than this is a loop or a song, not a sound to dress a change with. */
export const longestSample = 60;

/**
 * What a sound is, from how it moves.
 * - sweep: it swells and falls away, with its top in the middle.
 * - impact: its top is at the start, and it dies away: well down a quarter of the way to silence, or within half a
 *   second. One that takes its time and gets duller on the way is a downer.
 * - riser: it gets louder to the end, or brighter without getting quieter.
 * - downer: it gets quieter from the start, or duller without getting louder.
 */
export function sortSound(reading: SoundReading): SampleKind {
  if (reading.seconds > longestSample || reading.measuredSeconds < reading.seconds - 0.05) return 'other';
  const top = Math.max(...reading.levelsDb);
  // Where it sounds: from the first to the last stretch that is within 45 dB of its top
  const first = reading.levelsDb.findIndex((level) => level > top - 45);
  const last = reading.levelsDb.findLastIndex((level) => level > top - 45);
  const levels = reading.levelsDb.slice(first, last + 1);
  const n = levels.length;
  if (first < 0 || n < 3) return 'other';
  const part = (from: number, to: number): number[] => levels.slice(Math.min(n - 1, Math.floor(from * n)), Math.max(Math.floor(from * n) + 1, Math.ceil(to * n)));
  const at = levels.indexOf(top) / (n - 1);
  const start = mean(part(0, 0.1));
  const end = mean(part(0.9, 1));
  // In octaves, over the stretches that are loud enough for their brightness to be the sound's
  const bright = reading.brightHz.slice(first, last + 1).filter((hz, i) => hz > 0 && levels[i]! > top - 30);
  const brighter = bright.length >= 3 ? riseOf(bright.map((hz) => Math.log2(hz))) : 0;

  if (at >= 0.25 && at <= 0.75 && top - start >= 10 && top - end >= 10) return 'sweep';
  // A sound that dies away evenly is 11 dB down a quarter of the way to where it is 45 dB down: one that is cut off,
  // or held, is less
  const atTop = levels.indexOf(top);
  const soon = mean(levels.slice(atTop + Math.round(0.4 * reading.perSecond), atTop + Math.round(0.6 * reading.perSecond) + 1));
  const diesAway = mean(part(Math.min(0.7, at + 0.2), Math.min(0.8, at + 0.3))) <= top - 10 || (atTop + 0.6 * reading.perSecond < n && soon <= top - 12);
  const slowFall = n > 1.5 * reading.perSecond && brighter <= -1;
  if (at <= 0.15 && diesAway && !slowFall) return 'impact';
  if ((at >= 0.6 && top - start >= 10) || (brighter >= 0.7 && end >= start - 3)) return 'riser';
  if ((at <= 0.4 && top - end >= 10) || (brighter <= -0.7 && end <= start + 3)) return 'downer';
  return 'other';
}

const endings = new Set(['.wav', '.aif', '.aiff', '.flac', '.mp3', '.ogg']);
/** A folder holds more than this: the first ones by name are taken, and the scan says so. */
export const mostSamples = 5000;

/** No more folders than this are looked into: a whole drive picked by mistake ends there, and the scan says so. */
export const mostFolders = 20000;

/**
 * The sound files under a folder, by where they are in it, with forward slashes. It gives way between folders, so
 * the app goes on answering while a large folder is walked, and it ends where `stopped` says so.
 */
export async function soundFiles(folder: string, stopped?: () => boolean): Promise<{ files: string[]; more: boolean }> {
  const files: string[] = [];
  let folders = 0;
  let cut = false;
  const walk = async (inside: string, depth: number): Promise<void> => {
    if (depth > 8 || files.length > mostSamples || stopped?.()) return;
    if (folders >= mostFolders) {
      cut = true;
      return;
    }
    folders += 1;
    let entries;
    try {
      entries = await readdir(join(folder, inside), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.')) continue;
      const here = inside ? `${inside}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(here, depth + 1);
      else if (entry.isFile() && endings.has(extname(entry.name).toLowerCase())) files.push(here);
    }
  };
  await walk('', 0);
  return { files: files.slice(0, mostSamples), more: cut || files.length > mostSamples };
}

export const sampleId = (file: string): string => `smp_${BigInt(`0x${createHash('sha1').update(file).digest('hex').slice(0, 16)}`).toString(36).padStart(12, '0').slice(0, 12)}`;

export interface ScanOptions {
  engine: AgentEngine;
  folder: string;
  /** What an earlier scan found: a file that has not changed is not measured again, and the user's sorting stays. */
  known?: readonly Sample[];
  onProgress?(done: number, of: number): void;
  /** true: the scan ends where it is, with what it has. */
  stopped?(): boolean;
}

/**
 * Measures the sounds of a folder and sorts them. A file the engine can't read as audio is left out. The engine is
 * asked as the user: which files of the computer are read is the user's to say, and this runs on their word only.
 */
export async function scanSamples(options: ScanOptions): Promise<{ samples: Sample[]; more: boolean; unread: number }> {
  const { files, more } = await soundFiles(options.folder, options.stopped);
  const known = new Map((options.known ?? []).map((sample) => [sample.file, sample]));
  const samples: Sample[] = [];
  let unread = 0;
  for (const [done, file] of files.entries()) {
    if (options.stopped?.()) break;
    options.onProgress?.(done, files.length);
    const path = join(options.folder, file);
    let stat;
    try {
      stat = statSync(path);
    } catch {
      continue;
    }
    const before = known.get(file);
    if (before && before.bytes === stat.size && before.modifiedMs === Math.round(stat.mtimeMs)) {
      samples.push(before);
      continue;
    }
    try {
      const reading = await options.engine.command('sample.measure', { meta: { source: 'user' }, path });
      samples.push({
        id: sampleId(file),
        file,
        name: basename(file, extname(file)),
        seconds: Math.round(reading.seconds * 1000) / 1000,
        kind: before?.sortedBy === 'user' ? before.kind : sortSound(reading),
        sortedBy: before?.sortedBy === 'user' ? 'user' : 'app',
        peakAtSeconds: Math.round(reading.peakAtSeconds * 1000) / 1000,
        peakDb: reading.peakDb,
        key: reading.key !== null && reading.keyConfidence >= sureOfKey ? reading.key : null,
        bytes: stat.size,
        modifiedMs: Math.round(stat.mtimeMs),
      });
    } catch {
      unread += 1;
    }
  }
  options.onProgress?.(files.length, files.length);
  return { samples, more, unread };
}

const tonics = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Whether a sound in one key sits in a song in another: the same key, or the major and the minor that share their notes. */
export function keyFits(sound: string | null, song: Key | null): boolean {
  if (sound === null || song === null) return true;
  const [tonic, mode] = sound.split(' ');
  const at = tonics.indexOf(tonic ?? '');
  const songAt = tonics.indexOf(song.tonic);
  if (at < 0 || (mode !== 'major' && mode !== 'minor')) return true;
  if (mode === song.mode) return at === songAt;
  // A minor and C major: the minor is three semitones under its major
  return mode === 'minor' ? (at + 3) % 12 === songAt : (songAt + 3) % 12 === at;
}

/** What the model is shown of the folder: the sounds of each kind, with what it needs to pick one. */
export function samplesText(samples: readonly Sample[], project: Pick<Project, 'key'>, most = 120): string {
  const useful = samples.filter((sample) => sample.kind !== 'other');
  if (!useful.length) return 'The user\'s sample folder holds no riser, downer, impact or sweep.';
  const song = project.key ? `${project.key.tonic} ${project.key.mode}` : null;
  const lines: string[] = [];
  for (const kind of sampleKinds) {
    if (kind === 'other') continue;
    const ofKind = useful.filter((sample) => sample.kind === kind);
    if (!ofKind.length) continue;
    // Those that fit the song's key first, and of those the ones without a pitch: they go anywhere
    const shown = [...ofKind].sort((a, b) => Number(keyFits(b.key, project.key)) - Number(keyFits(a.key, project.key))).slice(0, Math.ceil(most / 4));
    lines.push(`${kind}s (${ofKind.length}${ofKind.length > shown.length ? `, ${shown.length} shown` : ''}):`);
    for (const sample of shown)
      lines.push(`- ${sample.id} · "${sample.name}" · ${sample.seconds.toFixed(1)} s, its top at ${sample.peakAtSeconds.toFixed(1)} s${sample.key ? ` · in ${sample.key}${song ? (keyFits(sample.key, project.key) ? ', which fits the song' : `: does not fit the song (${song})`) : ''}` : ''}`);
  }
  return `The user's own sounds, from their sample folder. One is put at a change of section with add_moment, move "sample":\n${lines.join('\n')}`;
}
