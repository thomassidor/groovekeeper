// Reads an Ableton Live Set (.als) and says what it holds. A probe for M2: it creates no
// project and writes nothing. The Set and its samples are never changed, and no sample is opened.
//
// A Live Set is gzip-compressed XML. The file may be damaged or made to do harm, so:
//   - it is unpacked as a stream, and reading stops when the unpacked size passes a limit;
//   - the XML goes through a strict parser that does nothing with entities a file defines,
//     and a file with a DOCTYPE is refused, since Live never writes one;
//   - the names in it are kept as plain text and never interpreted;
//   - sample files are only checked for existence, and only inside the project folder or a
//     folder the caller approved (see samples.ts).
import { open, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createGunzip } from 'node:zlib';
import { SaxesParser } from 'saxes';
import { Collector } from './collect.ts';
import type { Collected } from './collect.ts';
import { LiveSetError } from './errors.ts';
import { SUPPORTED_LIVE, timeSignature } from './known.ts';
import { SampleChecker, fileName } from './samples.ts';
import type { LiveSetSummary, LiveVersion, Sample, Totals } from './summary.ts';
import { printable } from './text.ts';

/** The largest unpacked size the reader accepts unless told otherwise: 200 MB. */
export const DEFAULT_MAX_UNPACKED_BYTES = 200 * 1024 * 1024;
/** The deepest nesting of elements the reader accepts unless told otherwise. The real Sets it was tried on reach 37. */
export const DEFAULT_MAX_DEPTH = 256;

export interface ReadOptions {
  /** Reading stops with an error when the unpacked XML passes this many bytes. */
  maxUnpackedBytes?: number;
  /** Reading stops with an error when elements are nested deeper than this. */
  maxDepth?: number;
  /** The Set's project folder. Sample references are resolved against it. Default: the folder the file is in. */
  projectFolder?: string;
  /** Other folders in which a sample file may be checked for existence. */
  approvedFolders?: string[];
}

/**
 * Reads the Live Set at `file`. Throws a LiveSetError when the file can't be read as one.
 * Elements the reader does not know are skipped and counted in the result.
 */
export async function readLiveSet(file: string, options: ReadOptions = {}): Promise<LiveSetSummary> {
  const path = resolve(file);
  const collector = new Collector(options.maxDepth ?? DEFAULT_MAX_DEPTH);
  const unpackedBytes = await parse(path, options.maxUnpackedBytes ?? DEFAULT_MAX_UNPACKED_BYTES, collector);
  const collected = collector.result();
  if (!collected.sawLiveSet) throw new LiveSetError('not-live-set', 'This is an Ableton file, but not a Live Set: it has no "LiveSet" element.');

  const projectFolder = resolve(options.projectFolder ?? dirname(path));
  const checker = new SampleChecker(projectFolder, (options.approvedFolders ?? []).map((folder) => resolve(folder)));
  const located = async (list: Collected['samples']): Promise<Sample[]> => {
    const samples: Sample[] = [];
    for (const sample of list) samples.push({ name: fileName(sample.relativePath ?? sample.absolutePath ?? ''), ...sample, ...(await checker.locate(sample)) });
    return samples;
  };
  const samples = await located(collected.samples);
  const frozenSamples = await located(collected.frozenSamples);

  const warnings: string[] = [];
  const version = liveVersion(collected.root);
  if (!version.live) warnings.push('The file does not say which Live version wrote it. The reader is made for Live 11 and 12, so parts of this report may be wrong or missing.');
  else if (!version.supported) warnings.push(`Written by Live ${version.live.major}. The reader is made for Live 11 and 12. It tried anyway, so parts of this report may be wrong or missing.`);

  const groups = new Map<number, string>();
  for (const track of collected.tracks) if (track.kind === 'group' && track.id !== null) groups.set(track.id, track.name);
  for (const track of collected.tracks) {
    if (track.groupId !== null && track.groupId < 0) track.groupId = null;
    if (track.groupId !== null) track.groupName = groups.get(track.groupId) ?? null;
  }
  if (!collected.tracks.some((track) => track.kind === 'main')) warnings.push('No main track was found, so the tempo and the time signature are unknown.');
  else if (collected.tempo.value === null) warnings.push('The tempo was not found on the main track.');

  return {
    file: path, projectFolder, unpackedBytes, version, warnings,
    tempo: tempo(collected),
    timeSignature: signature(collected, warnings),
    locators: collected.locators,
    tracks: collected.tracks,
    samples,
    frozenSamples,
    totals: totals(collected, samples),
    skipped: collected.skipped,
  };
}

/** Unpacks the file and feeds the XML to the collector piece by piece. Returns the unpacked size. */
async function parse(path: string, maxBytes: number, collector: Collector): Promise<number> {
  const entry = await stat(path).catch(() => null);
  if (!entry) throw new LiveSetError('not-found', 'There is no such file.');
  if (!entry.isFile()) throw new LiveSetError('not-a-file', 'This is not a file. Give the path of a Live Set (.als).');

  const handle = await open(path, 'r').catch((error: NodeJS.ErrnoException) => {
    throw new LiveSetError('unreadable', `The file can't be opened (${error.code ?? 'no reason given'}).`);
  });
  try {
    const start = Buffer.alloc(2);
    const { bytesRead } = await handle.read(start, 0, 2, 0);
    if (bytesRead < 2 || start[0] !== 0x1f || start[1] !== 0x8b) throw new LiveSetError('not-gzip', 'This is not a Live Set: the file is not gzip-compressed.');

    // saxes knows the five entities XML defines and no others. It reads a DOCTYPE without acting
    // on it. With no error handler set, it throws at the first thing that is not well-formed.
    const parser = new SaxesParser();
    parser.on('doctype', () => {
      throw new LiveSetError('doctype', 'The XML has a DOCTYPE. Live never writes one, so the file is refused.');
    });
    parser.on('opentag', (tag) => collector.opened(tag.name, tag.attributes));
    parser.on('closetag', () => collector.closed());

    const source = handle.createReadStream({ start: 0, autoClose: false });
    const gunzip = createGunzip();
    source.on('error', (error) => gunzip.destroy(error));
    source.pipe(gunzip);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    try {
      for await (const chunk of gunzip as AsyncIterable<Buffer>) {
        bytes += chunk.length;
        if (bytes > maxBytes) throw new LiveSetError('too-large', `The file unpacks to more than ${megabytes(maxBytes)}. Reading stopped there.`);
        parser.write(decoder.decode(chunk, { stream: true }));
      }
      parser.write(decoder.decode());
      parser.close();
    } finally {
      source.destroy();
      gunzip.destroy();
    }
    return bytes;
  } catch (error) {
    throw explained(error);
  } finally {
    await handle.close();
  }
}

/** Turns what the disk, zlib, the text decoder and the XML parser throw into a LiveSetError. Anything else is passed on as it is. */
function explained(error: unknown): unknown {
  if (error instanceof LiveSetError || !(error instanceof Error)) return error;
  const code = (error as NodeJS.ErrnoException).code ?? '';
  if (code === 'Z_BUF_ERROR') return new LiveSetError('truncated', 'The file is cut short: the gzip data ends too early.');
  if (code.startsWith('Z_')) return new LiveSetError('damaged', 'The file is damaged: the gzip data can\'t be unpacked.');
  if (code === 'ERR_ENCODING_INVALID_ENCODED_DATA') return new LiveSetError('not-xml', 'The file unpacks, but what is inside is not UTF-8 text.');
  if (/^E[A-Z]+$/.test(code)) return new LiveSetError('unreadable', `The file can't be read (${code}).`);
  // saxes reports "line:column: what is wrong".
  const where = /^(\d+):(\d+): (.*)$/s.exec(error.message);
  if (error.constructor === Error && where) return new LiveSetError('not-xml', `The file unpacks, but what is inside is not well-formed XML (line ${where[1]}, column ${where[2]}: ${printable(where[3], 120)}).`);
  return error;
}

const megabytes = (bytes: number): string => `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;

function liveVersion(root: Record<string, string>): LiveVersion {
  const creator = root.Creator ?? null;
  const minorVersion = root.MinorVersion ?? null;
  // Creator is "Ableton Live 11.3.4". MinorVersion starts with the same version, as "11.0_11300".
  const found = /Live (\d+)\.(\d+)(?:\.(\d+))?/.exec(creator ?? '') ?? /^(\d+)\.(\d+)/.exec(minorVersion ?? '');
  const live = found ? { major: Number(found[1]), minor: Number(found[2]), patch: found[3] === undefined ? null : Number(found[3]) } : null;
  return { creator, majorVersion: root.MajorVersion ?? null, minorVersion, live, supported: live !== null && SUPPORTED_LIVE.includes(live.major) };
}

function tempo(collected: Collected): LiveSetSummary['tempo'] {
  const { value, target } = collected.tempo;
  const envelope = target === null ? undefined : collected.envelopes.get(target);
  const changes = envelope && envelope.lowest !== envelope.highest ? { points: envelope.points, lowest: envelope.lowest, highest: envelope.highest } : null;
  // The first point of an envelope stands far before the start: it is the value the Set begins with
  const points = changes && envelope ? envelope.events.map((event) => ({ beat: Math.max(0, event.time), bpm: event.value })) : [];
  return { bpm: value, changes, points };
}

function signature(collected: Collected, warnings: string[]): LiveSetSummary['timeSignature'] {
  const { value, target } = collected.timeSignature;
  if (value === null) return null;
  const read = timeSignature(value);
  if (!read) {
    warnings.push(`The time signature is stored as ${value}, which the reader can't turn into two figures.`);
    return null;
  }
  const envelope = target === null ? undefined : collected.envelopes.get(target);
  return { ...read, changes: envelope !== undefined && envelope.lowest !== envelope.highest };
}

function totals(collected: Collected, samples: Sample[]): Totals {
  const result: Totals = {
    tracks: { audio: 0, midi: 0, group: 0, return: 0, main: 0 },
    audioClips: { arrangement: 0, session: 0, takeLanes: 0, warped: 0 },
    midiClips: 0,
    samples: { found: 0, missing: 0, outside: 0, 'no-path': 0 },
  };
  for (const track of collected.tracks) {
    result.tracks[track.kind]++;
    const lanes = track.takeLanes.flatMap((lane) => lane.clips);
    for (const clip of [...track.arrangementClips, ...track.sessionClips, ...lanes]) {
      if (clip.kind === 'midi') result.midiClips++;
      else {
        result.audioClips[clip.view === 'take-lane' ? 'takeLanes' : clip.view]++;
        if (clip.warped) result.audioClips.warped++;
      }
    }
  }
  for (const sample of samples) result.samples[sample.status]++;
  return result;
}
