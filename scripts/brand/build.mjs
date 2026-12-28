// Writes everything in assets/brand/ from scripts/brand/art.mjs and the tokens.
//
//   node scripts/brand/build.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeIcns, encodeIco, encodePng } from '../lib/png.mjs';
import { appIcon, appIconSvg, lockupSvg, markSvg, smallMarkSvg, wordmarkSvg } from './art.mjs';

export const OUT = join(dirname(fileURLToPath(import.meta.url)), '../../assets/brand');
export const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 256];
export const LINUX_SIZES = [16, 22, 24, 32, 48, 64, 128, 256, 512];
// macOS element types and the pixel size each holds (Apple Icon Image format).
export const ICNS_TYPES = [['ic04', 16], ['ic05', 32], ['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024], ['ic11', 32], ['ic12', 64], ['ic13', 256], ['ic14', 512]];

const svgFile = (svg) => `${svg.replace(' class="mark"', '').replace(' class="wordmark"', '').replace(' class="lockup"', '').replace(' class="app-icon"', '')}\n`;

// Every file, as [path inside assets/brand, contents].
export function files() {
  const out = [
    ['mark.svg', svgFile(markSvg({ variant: 'dark', title: 'Groovekeeper' }))],
    ['mark-on-light.svg', svgFile(markSvg({ variant: 'light', title: 'Groovekeeper' }))],
    ['mark-mono.svg', svgFile(markSvg({ variant: 'mono', title: 'Groovekeeper' }))],
    ['mark-quiet.svg', svgFile(markSvg({ variant: 'quiet', title: 'Groovekeeper' }))],
    ['mark-tile.svg', svgFile(markSvg({ variant: 'tile', title: 'Groovekeeper' }))],
    ['mark-16.svg', svgFile(smallMarkSvg(16))],
    ['wordmark.svg', svgFile(wordmarkSvg({ variant: 'dark' }))],
    ['wordmark-on-light.svg', svgFile(wordmarkSvg({ variant: 'light' }))],
    ['lockup.svg', svgFile(lockupSvg({ variant: 'dark' }))],
    ['lockup-on-light.svg', svgFile(lockupSvg({ variant: 'light' }))],
    ['app-icon/groovekeeper.svg', svgFile(appIconSvg('flat'))],
    ['app-icon/groovekeeper-macos.svg', svgFile(appIconSvg('mac'))],
    ['app-icon/groovekeeper.ico', encodeIco(ICO_SIZES.map((s) => appIcon('flat', s)))],
    ['app-icon/groovekeeper.icns', encodeIcns(ICNS_TYPES.map(([type, s]) => ({ type, image: appIcon('mac', s) })))],
    ['app-icon/groovekeeper-macos-1024.png', encodePng(appIcon('mac', 1024))],
  ];
  for (const s of LINUX_SIZES) out.push([`app-icon/png/groovekeeper-${s}.png`, encodePng(appIcon('flat', s))]);
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const all = files();
  for (const [name, body] of all) {
    mkdirSync(dirname(join(OUT, name)), { recursive: true });
    writeFileSync(join(OUT, name), body);
  }
  console.log(`Wrote ${all.length} files to assets/brand.`);
}
