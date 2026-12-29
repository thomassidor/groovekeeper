// Made-up audio for the tests: files with short bursts at known places.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** A burst is this long: a 1 kHz tone that fades in and out. */
export const BURST_SECONDS = 0.01;

/** A mono signal that is silent but for a burst at each of the given seconds. */
export function bursts(seconds: number, at: number[], sampleRate = 48000): Float32Array {
  const samples = new Float32Array(Math.round(seconds * sampleRate));
  const length = Math.round(BURST_SECONDS * sampleRate);
  for (const start of at) {
    const first = Math.round(start * sampleRate);
    for (let i = 0; i < length && first + i < samples.length; i++) samples[first + i]! += 0.8 * Math.sin((2 * Math.PI * 1000 * i) / sampleRate) * Math.sin((Math.PI * i) / length) ** 2;
  }
  return samples;
}

function header(dataBytes: number, format: 1 | 3, channels: number, sampleRate: number, bits: number): Buffer {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + dataBytes, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(format, 20);
  head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(sampleRate, 24);
  head.writeUInt32LE((sampleRate * channels * bits) / 8, 28);
  head.writeUInt16LE((channels * bits) / 8, 32);
  head.writeUInt16LE(bits, 34);
  head.write('data', 36);
  head.writeUInt32LE(dataBytes, 40);
  return head;
}

/** Writes the signal as a WAV file with the same on both sides: 32-bit float, or PCM at 16 or 24 bits. */
export function writeWav(file: string, mono: Float32Array, sampleRate = 48000, bits: 16 | 24 | 32 = 32): void {
  mkdirSync(dirname(file), { recursive: true });
  const bytes = bits / 8;
  const data = Buffer.alloc(mono.length * 2 * bytes);
  mono.forEach((sample, f) => {
    for (let c = 0; c < 2; c++) {
      const at = (f * 2 + c) * bytes;
      if (bits === 32) data.writeFloatLE(sample, at);
      else if (bits === 16) data.writeInt16LE(Math.round(sample * 32767), at);
      else data.writeIntLE(Math.round(sample * 8388607), at, 3);
    }
  });
  writeFileSync(file, Buffer.concat([header(data.length, bits === 32 ? 3 : 1, 2, sampleRate, bits), data]));
}

/** Writes the signal as an AIFF file with one channel, at 16 or 24 bits. */
export function writeAiff(file: string, mono: Float32Array, sampleRate = 48000, bits: 16 | 24 = 24): void {
  mkdirSync(dirname(file), { recursive: true });
  const bytes = bits / 8;
  const data = Buffer.alloc(mono.length * bytes);
  mono.forEach((sample, f) => {
    if (bits === 16) data.writeInt16BE(Math.round(sample * 32767), f * bytes);
    else data.writeIntBE(Math.round(sample * 8388607), f * bytes, 3);
  });
  const common = Buffer.alloc(26);
  common.write('COMM', 0);
  common.writeUInt32BE(18, 4);
  common.writeInt16BE(1, 8);
  common.writeUInt32BE(mono.length, 10);
  common.writeInt16BE(bits, 14);
  // The rate as a floating-point number of 80 bits: whole numbers up to 2^32 fit like this
  const exponent = 16383 + 31;
  let mantissa = sampleRate;
  let shift = 0;
  while (mantissa < 2 ** 31) {
    mantissa *= 2;
    shift++;
  }
  common.writeUInt16BE(exponent - shift, 16);
  common.writeUInt32BE(mantissa, 18);
  common.writeUInt32BE(0, 22);
  const sound = Buffer.alloc(16);
  sound.write('SSND', 0);
  sound.writeUInt32BE(8 + data.length, 4);
  const form = Buffer.alloc(12);
  form.write('FORM', 0);
  form.writeUInt32BE(4 + common.length + sound.length + data.length, 4);
  form.write('AIFF', 8);
  writeFileSync(file, Buffer.concat([form, common, sound, data]));
}
