// Reads a PNG as Playwright writes one (8 bits a channel, not interlaced, with or without alpha) into plain pixels,
// so two screenshots can be held against each other pixel by pixel.
import { inflateSync } from 'node:zlib';

export interface Picture {
  width: number;
  height: number;
  /** Four bytes a pixel: red, green, blue, alpha. */
  pixels: Uint8Array;
}

export function readPng(file: Uint8Array): Picture {
  const data = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  if (data.readUInt32BE(0) !== 0x89504e47 || data.readUInt32BE(4) !== 0x0d0a1a0a) throw new Error('Not a PNG.');

  let width = 0;
  let height = 0;
  let channels = 0;
  const packed: Buffer[] = [];
  for (let at = 8; at < data.length; ) {
    const length = data.readUInt32BE(at);
    const kind = data.toString('latin1', at + 4, at + 8);
    const body = data.subarray(at + 8, at + 8 + length);
    if (kind === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const colour = body[9];
      if (body[8] !== 8 || (colour !== 2 && colour !== 6) || body[12] !== 0) throw new Error('A kind of PNG this does not read.');
      channels = colour === 6 ? 4 : 3;
    } else if (kind === 'IDAT') {
      packed.push(body);
    }
    at += 12 + length;
  }

  const raw = inflateSync(Buffer.concat(packed));
  const stride = width * channels;
  const lines = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const from = y * (stride + 1) + 1;
    const to = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? lines[to + x - channels]! : 0;
      const up = y > 0 ? lines[to + x - stride]! : 0;
      const upLeft = y > 0 && x >= channels ? lines[to + x - stride - channels]! : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const a = Math.abs(p - left);
        const b = Math.abs(p - up);
        const c = Math.abs(p - upLeft);
        guess = a <= b && a <= c ? left : b <= c ? up : upLeft;
      } else if (filter !== 0) throw new Error('A PNG line filter that does not exist.');
      lines[to + x] = (raw[from + x]! + guess) & 255;
    }
  }

  if (channels === 4) return { width, height, pixels: lines };
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    pixels[i * 4] = lines[i * 3]!;
    pixels[i * 4 + 1] = lines[i * 3 + 1]!;
    pixels[i * 4 + 2] = lines[i * 3 + 2]!;
    pixels[i * 4 + 3] = 255;
  }
  return { width, height, pixels };
}

export interface Apart {
  /** How many pixels differ. */
  count: number;
  /** The smallest box that holds them all, for a person who goes looking. */
  where: string;
}

/** The pixels that differ by more than `allowed` in any channel. Pictures of different sizes differ everywhere. */
export function pixelsApart(a: Picture, b: Picture, allowed = 0): Apart {
  if (a.width !== b.width || a.height !== b.height) return { count: Math.max(a.width * a.height, b.width * b.height), where: `${a.width} x ${a.height} against ${b.width} x ${b.height}` };
  let count = 0;
  let left = a.width;
  let top = a.height;
  let right = -1;
  let bottom = -1;
  for (let i = 0; i < a.pixels.length; i += 4) {
    if (
      Math.abs(a.pixels[i]! - b.pixels[i]!) > allowed ||
      Math.abs(a.pixels[i + 1]! - b.pixels[i + 1]!) > allowed ||
      Math.abs(a.pixels[i + 2]! - b.pixels[i + 2]!) > allowed ||
      Math.abs(a.pixels[i + 3]! - b.pixels[i + 3]!) > allowed
    ) {
      count++;
      const x = (i / 4) % a.width;
      const y = Math.floor(i / 4 / a.width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  return { count, where: count === 0 ? 'nowhere' : `from ${left}, ${top} to ${right}, ${bottom}` };
}
