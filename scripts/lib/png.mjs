// A small picture toolkit with no dependencies: an RGBA canvas that fills
// rounded rectangles with smooth edges, and writers for PNG, ICO and ICNS.
import { crc32, deflateSync, inflateSync } from 'node:zlib';

export function canvas(width, height) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

// Share of the pixel (px, py) that the rounded rectangle covers, from 4 x 4 samples.
function coverage(px, py, x, y, w, h, r) {
  if (px + 1 <= x || py + 1 <= y || px >= x + w || py >= y + h) return 0;
  const inner = px >= x + r && px + 1 <= x + w - r;
  const mid = py >= y + r && py + 1 <= y + h - r;
  if ((inner && py >= y && py + 1 <= y + h) || (mid && px >= x && px + 1 <= x + w)) return 1;
  let hit = 0;
  for (let sy = 0; sy < 4; sy++)
    for (let sx = 0; sx < 4; sx++) {
      const cx = px + (sx + 0.5) / 4;
      const cy = py + (sy + 0.5) / 4;
      if (cx < x || cy < y || cx > x + w || cy > y + h) continue;
      const dx = Math.max(x + r - cx, cx - (x + w - r), 0);
      const dy = Math.max(y + r - cy, cy - (y + h - r), 0);
      if (dx * dx + dy * dy <= r * r) hit++;
    }
  return hit / 16;
}

// Fills a rectangle with corner radius r in colour [r, g, b] (0 to 255), over what is there.
export function fillRect(c, x, y, w, h, r, [cr, cg, cb]) {
  for (let py = Math.max(0, Math.floor(y)); py < Math.min(c.height, Math.ceil(y + h)); py++)
    for (let px = Math.max(0, Math.floor(x)); px < Math.min(c.width, Math.ceil(x + w)); px++) {
      const a = coverage(px, py, x, y, w, h, r);
      if (!a) continue;
      const i = (py * c.width + px) * 4;
      const below = c.data[i + 3] / 255;
      const out = a + below * (1 - a);
      c.data[i] = (cr * a + c.data[i] * below * (1 - a)) / out;
      c.data[i + 1] = (cg * a + c.data[i + 1] * below * (1 - a)) / out;
      c.data[i + 2] = (cb * a + c.data[i + 2] * below * (1 - a)) / out;
      c.data[i + 3] = out * 255;
    }
}

function chunk(type, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
  return Buffer.concat([head, body, tail]);
}

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function encodePng({ width, height, data }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bits per channel
  ihdr[9] = 6; // RGBA
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(data.buffer, y * width * 4, width * 4).copy(rows, y * (width * 4 + 1) + 1);
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// Reads back a PNG written by encodePng (8-bit RGBA, no row filters). Enough for the checks.
export function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG');
  let at = 8;
  let width = 0;
  let height = 0;
  const idat = [];
  while (at < buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const body = buf.subarray(at + 8, at + 8 + len);
    if (buf.readUInt32BE(at + 8 + len) !== crc32(buf.subarray(at + 4, at + 8 + len)) >>> 0) throw new Error(`bad checksum in ${type}`);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8 || body[9] !== 6) throw new Error('not 8-bit RGBA');
    } else if (type === 'IDAT') idat.push(body);
    at += 12 + len;
  }
  const rows = inflateSync(Buffer.concat(idat));
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    if (rows[y * (width * 4 + 1)] !== 0) throw new Error('filtered rows are not supported');
    data.set(rows.subarray(y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1)), y * width * 4);
  }
  return { width, height, data };
}

// Windows .ico: a 32-bit bitmap for each size under 256, a PNG for 256.
export function encodeIco(images) {
  const blobs = images.map((img) => {
    if (img.width >= 256) return encodePng(img);
    const { width: w, height: h, data } = img;
    const maskRow = Math.ceil(w / 32) * 4;
    const out = Buffer.alloc(40 + w * h * 4 + maskRow * h);
    out.writeUInt32LE(40, 0);
    out.writeInt32LE(w, 4);
    out.writeInt32LE(h * 2, 8); // colour rows plus mask rows
    out.writeUInt16LE(1, 12);
    out.writeUInt16LE(32, 14);
    out.writeUInt32LE(w * h * 4 + maskRow * h, 20);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const s = ((h - 1 - y) * w + x) * 4; // bottom row first
        const d = 40 + (y * w + x) * 4;
        out[d] = data[s + 2];
        out[d + 1] = data[s + 1];
        out[d + 2] = data[s];
        out[d + 3] = data[s + 3];
        if (data[s + 3] === 0) out[40 + w * h * 4 + y * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
      }
    return out;
  });
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2); // an icon
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach((img, i) => {
    const e = 6 + i * 16;
    head[e] = img.width >= 256 ? 0 : img.width;
    head[e + 1] = img.height >= 256 ? 0 : img.height;
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(blobs[i].length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += blobs[i].length;
  });
  return Buffer.concat([head, ...blobs]);
}

// The run-length coding macOS uses inside ARGB icon elements: a byte under 128
// means "copy the next n + 1 bytes"; a byte of 128 or more means "repeat the
// next byte n - 125 times".
export function packRuns(bytes) {
  const out = [];
  let i = 0;
  while (i < bytes.length) {
    let run = 1;
    while (i + run < bytes.length && bytes[i + run] === bytes[i] && run < 130) run++;
    if (run >= 3) {
      out.push(run + 125, bytes[i]);
      i += run;
      continue;
    }
    const start = i;
    while (i < bytes.length && i - start < 128) {
      if (i + 2 < bytes.length && bytes[i] === bytes[i + 1] && bytes[i] === bytes[i + 2]) break;
      i++;
    }
    out.push(i - start - 1, ...bytes.subarray(start, i));
  }
  return Buffer.from(out);
}

export function unpackRuns(packed, length) {
  const out = [];
  let i = 0;
  while (i < packed.length && out.length < length) {
    const n = packed[i++];
    if (n >= 128) {
      for (let k = 0; k < n - 125; k++) out.push(packed[i]);
      i++;
    } else {
      for (let k = 0; k <= n; k++) out.push(packed[i++]);
    }
  }
  return Uint8Array.from(out);
}

function argbElement({ width, height, data }) {
  const n = width * height;
  const channels = [3, 0, 1, 2].map((offset) => {
    const plane = new Uint8Array(n);
    for (let i = 0; i < n; i++) plane[i] = data[i * 4 + offset];
    return packRuns(plane);
  });
  return Buffer.concat([Buffer.from('ARGB', 'latin1'), ...channels]);
}

// macOS .icns. `entries` is a list of { type, image }: the two small ARGB types
// (ic04, ic05) are packed as channels, every other type holds a PNG.
export function encodeIcns(entries) {
  const parts = entries.map(({ type, image }) => {
    const body = type === 'ic04' || type === 'ic05' ? argbElement(image) : encodePng(image);
    const head = Buffer.alloc(8);
    head.write(type, 0, 'latin1');
    head.writeUInt32BE(body.length + 8, 4);
    return Buffer.concat([head, body]);
  });
  const head = Buffer.alloc(8);
  head.write('icns', 0, 'latin1');
  head.writeUInt32BE(8 + parts.reduce((sum, p) => sum + p.length, 0), 4);
  return Buffer.concat([head, ...parts]);
}

export function readIcns(buf) {
  if (buf.toString('latin1', 0, 4) !== 'icns' || buf.readUInt32BE(4) !== buf.length) throw new Error('not an icns file, or its length is wrong');
  const out = [];
  for (let at = 8; at < buf.length; ) {
    const len = buf.readUInt32BE(at + 4);
    out.push({ type: buf.toString('latin1', at, at + 4), body: buf.subarray(at + 8, at + len) });
    at += len;
  }
  return out;
}

export function readIco(buf) {
  const count = buf.readUInt16LE(4);
  return Array.from({ length: count }, (_, i) => {
    const e = 6 + i * 16;
    const body = buf.subarray(buf.readUInt32LE(e + 12), buf.readUInt32LE(e + 12) + buf.readUInt32LE(e + 8));
    return { size: buf[e] || 256, png: body.subarray(0, 8).equals(SIGNATURE), body };
  });
}
