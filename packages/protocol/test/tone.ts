// A made-up test tone for the tests that play something.
import { writeFileSync } from 'node:fs';

/** A made-up test tone: 440 Hz, the left channel at half of full scale (-6.02 dBFS), the right at a quarter. */
export function writeTone(file: string, seconds: number, sampleRate = 48000): void {
  const frames = Math.round(seconds * sampleRate);
  const samples = new Float32Array(frames * 2);
  for (let f = 0; f < frames; f++) {
    const s = Math.sin((2 * Math.PI * 440 * f) / sampleRate);
    samples[f * 2] = s * 0.5;
    samples[f * 2 + 1] = s * 0.25;
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples.byteLength, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(3, 20); // 32-bit float
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 8, 28);
  header.writeUInt16LE(8, 32);
  header.writeUInt16LE(32, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples.byteLength, 40);
  writeFileSync(file, Buffer.concat([header, Buffer.from(samples.buffer)]));
}
