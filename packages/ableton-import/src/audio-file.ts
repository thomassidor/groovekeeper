// Reads the samples of a WAV or AIFF file, for comparing two renders. Only what the engine and Live export without
// compression: PCM at 16, 24 or 32 bits and 32-bit float. The channels are added up into one.
import { readFileSync, statSync } from 'node:fs';

export interface AudioSamples {
  sampleRate: number;
  channels: number;
  frames: number;
  /** The channels added up and divided by their number. */
  mono: Float32Array;
}

export class AudioFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AudioFileError';
  }
}

/** The largest file that is read: it is held in memory whole. */
const MOST_BYTES = 1500 * 1024 * 1024;

type Encoding = { bits: 16 | 24 | 32; float: boolean; littleEndian: boolean };

function decode(data: Buffer, channels: number, encoding: Encoding): Float32Array {
  const bytes = encoding.bits / 8;
  const frames = Math.floor(data.length / (bytes * channels));
  const mono = new Float32Array(frames);
  const little = encoding.littleEndian;
  let at = 0;
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let c = 0; c < channels; c++, at += bytes) {
      if (encoding.float) sum += little ? data.readFloatLE(at) : data.readFloatBE(at);
      else if (bytes === 2) sum += (little ? data.readInt16LE(at) : data.readInt16BE(at)) / 32768;
      else if (bytes === 3) sum += (little ? data.readIntLE(at, 3) : data.readIntBE(at, 3)) / 8388608;
      else sum += (little ? data.readInt32LE(at) : data.readInt32BE(at)) / 2147483648;
    }
    mono[f] = sum / channels;
  }
  return mono;
}

function bitsOf(bits: number, what: string): 16 | 24 | 32 {
  if (bits !== 16 && bits !== 24 && bits !== 32) throw new AudioFileError(`${what} with ${bits} bits a sample is not read: 16, 24 and 32 are.`);
  return bits;
}

function wav(file: Buffer): AudioSamples {
  let format: { tag: number; channels: number; sampleRate: number; bits: number } | null = null;
  for (let at = 12; at + 8 <= file.length;) {
    const id = file.toString('latin1', at, at + 4);
    const size = file.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === 'fmt ' && size >= 16) {
      let tag = file.readUInt16LE(body);
      // "Extensible": the kind of samples is the first two bytes of the sub-format
      if (tag === 0xfffe && size >= 26) tag = file.readUInt16LE(body + 24);
      format = { tag, channels: file.readUInt16LE(body + 2), sampleRate: file.readUInt32LE(body + 4), bits: file.readUInt16LE(body + 14) };
    } else if (id === 'data') {
      if (!format) throw new AudioFileError('The WAV file has its samples before it says what they are.');
      if (format.tag !== 1 && format.tag !== 3) throw new AudioFileError('The WAV file is compressed. PCM and 32-bit float are read.');
      if (format.channels < 1) throw new AudioFileError('The WAV file says it has no channels.');
      const float = format.tag === 3;
      if (float && format.bits !== 32) throw new AudioFileError('Float samples are read at 32 bits only.');
      // A file still being written may say 0 or too much: what is there is read
      const data = file.subarray(body, Math.min(file.length, size === 0 || size === 0xffffffff ? file.length : body + size));
      const mono = decode(data, format.channels, { bits: bitsOf(format.bits, 'A WAV file'), float, littleEndian: true });
      return { sampleRate: format.sampleRate, channels: format.channels, frames: mono.length, mono };
    }
    at = body + size + (size % 2);
  }
  throw new AudioFileError('The WAV file holds no samples.');
}

/** The sample rate of an AIFF file: a floating-point number of 80 bits. */
function extended(file: Buffer, at: number): number {
  const exponent = file.readUInt16BE(at) & 0x7fff;
  const high = file.readUInt32BE(at + 2);
  const low = file.readUInt32BE(at + 6);
  return (high * 2 ** 32 + low) * 2 ** (exponent - 16383 - 63);
}

function aiff(file: Buffer): AudioSamples {
  const compressed = file.toString('latin1', 8, 12) === 'AIFC';
  let common: { channels: number; bits: number; sampleRate: number; kind: string } | null = null;
  let sound: Buffer | null = null;
  for (let at = 12; at + 8 <= file.length;) {
    const id = file.toString('latin1', at, at + 4);
    const size = file.readUInt32BE(at + 4);
    const body = at + 8;
    if (id === 'COMM' && size >= 18) {
      common = { channels: file.readInt16BE(body), bits: file.readInt16BE(body + 6), sampleRate: extended(file, body + 8), kind: compressed && size >= 22 ? file.toString('latin1', body + 18, body + 22) : 'NONE' };
    } else if (id === 'SSND' && size >= 8) {
      sound = file.subarray(body + 8 + file.readUInt32BE(body), Math.min(file.length, body + size));
    }
    at = body + size + (size % 2);
  }
  if (!common || !sound) throw new AudioFileError('The AIFF file holds no samples.');
  if (common.channels < 1) throw new AudioFileError('The AIFF file says it has no channels.');
  const kind = common.kind;
  if (!['NONE', 'twos', 'sowt', 'fl32', 'FL32'].includes(kind)) throw new AudioFileError(`The AIFF file is compressed ("${kind.replace(/[^ -~]/g, '?')}"). PCM and 32-bit float are read.`);
  const float = kind === 'fl32' || kind === 'FL32';
  const mono = decode(sound, common.channels, { bits: float ? 32 : bitsOf(common.bits, 'An AIFF file'), float, littleEndian: kind === 'sowt' });
  return { sampleRate: common.sampleRate, channels: common.channels, frames: mono.length, mono };
}

/** Reads a WAV or AIFF file. Throws an AudioFileError when it is something else, or too large to hold. */
export function readAudioFile(path: string): AudioSamples {
  const size = statSync(path).size;
  if (size > MOST_BYTES) throw new AudioFileError(`The file is ${Math.round(size / (1024 * 1024))} MB. Up to ${MOST_BYTES / (1024 * 1024)} MB is read.`);
  const file = readFileSync(path);
  const start = file.toString('latin1', 0, 4);
  const kind = file.toString('latin1', 8, 12);
  if (file.length >= 12 && start === 'RIFF' && kind === 'WAVE') return wav(file);
  if (file.length >= 12 && start === 'FORM' && (kind === 'AIFF' || kind === 'AIFC')) return aiff(file);
  throw new AudioFileError('This is neither a WAV nor an AIFF file.');
}
