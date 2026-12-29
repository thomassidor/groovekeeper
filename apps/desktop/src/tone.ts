// A made-up test tone for the M2 test window: 440 Hz, quiet, as a 16-bit WAV. Not a fixture of the product.
import { writeFileSync } from 'node:fs';

export function writeTone(file: string, seconds = 5, peak = 0.1, sampleRate = 48000): void {
  const frames = Math.round(seconds * sampleRate);
  const data = Buffer.alloc(frames * 4);
  for (let f = 0; f < frames; f++) {
    const fade = Math.min(1, f / 480, (frames - 1 - f) / 480); // 10 ms in and out, so it does not click
    const value = Math.round(Math.sin((2 * Math.PI * 440 * f) / sampleRate) * peak * fade * 32767);
    data.writeInt16LE(value, f * 4);
    data.writeInt16LE(value, f * 4 + 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  writeFileSync(file, Buffer.concat([header, data]));
}
