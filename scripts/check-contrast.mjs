// Checks every colour pair the design uses against the contrast rules in
// docs/design.md: text at least 4.5 : 1, signs and outlines at least 3 : 1.
// The pairs are built from packages/design/tokens.json, so a changed token is
// checked without touching this file.
//
//   node scripts/check-contrast.mjs [--all]
import { tokens } from '../packages/design/build.mjs';
import { contrast, mix } from './lib/color.mjs';

const c = tokens.color;
const grounds = Object.entries(c.ground);
const TEXT = 4.5;
const SIGN = 3;
const pairs = [];
const add = (what, fg, bg, min) => pairs.push({ what, fg, bg, min, ratio: contrast(fg, bg) });

for (const [g, bg] of grounds) {
  add(`text.primary on ground.${g}`, c.text.primary, bg, TEXT);
  add(`text.muted on ground.${g}`, c.text.muted, bg, TEXT);
  add(`signal as text on ground.${g}`, c.signal.default, bg, TEXT);
  add(`accent as text on ground.${g}`, c.accent.default, bg, TEXT);
  for (const [s, fg] of Object.entries(c.status)) add(`status.${s} as text on ground.${g}`, fg, bg, TEXT);
  add(`line.outline on ground.${g}`, c.line.outline, bg, SIGN);
  add(`line.focus on ground.${g}`, c.line.focus, bg, SIGN);
  for (const [t, fg] of Object.entries(c.track)) add(`track.${t} as a sign on ground.${g}`, fg, bg, SIGN);
}
add('text.onSignal on signal', c.text.onSignal, c.signal.default, TEXT);
add('ground.base on accent (the main button, a control that is on)', c.ground.base, c.accent.default, TEXT);
add('text.onLight on light.ground', c.text.onLight, c.light.ground, TEXT);

const sunken = c.ground.sunken;
const measured = mix(c.signal.default, sunken, tokens.opacity.measure);
for (const [t, fg] of Object.entries(c.track)) {
  const clip = c.clip[t];
  add(`waveform track.${t} on clip.${t}`, fg, clip, SIGN);
  add(`automation on clip.${t}`, c.audio.automation, clip, SIGN);
  add(`text.primary on clip.${t} (a clip's name)`, c.text.primary, clip, TEXT);
  const bus = mix(fg, sunken, tokens.opacity.busWave);
  add(`bus waveform track.${t} on a lane`, bus, sunken, SIGN);
  add(`bus waveform track.${t} on a measured lane`, mix(fg, measured, tokens.opacity.busWave), measured, SIGN);
  add(`band edge track.${t} on its band`, fg, mix(fg, sunken, tokens.opacity.band), SIGN);
}
for (const k of ['before', 'after', 'playhead', 'meterLevel', 'meterHot', 'meterClip', 'meterMark']) add(`audio.${k} on ground.sunken`, c.audio[k], sunken, SIGN);
add('signal on a measured lane', c.signal.default, measured, SIGN);
add('text.muted on a measured lane', c.text.muted, measured, TEXT);

const showAll = process.argv.includes('--all');
const failed = pairs.filter((p) => p.ratio < p.min);
for (const p of showAll ? pairs : failed) console.log(`${p.ratio < p.min ? 'FAIL' : 'ok  '} ${p.ratio.toFixed(2).padStart(5)} (needs ${p.min})  ${p.what}  ${p.fg} on ${p.bg}`);
const closest = [...pairs].sort((a, b) => a.ratio / a.min - b.ratio / b.min)[0];
console.log(`${failed.length ? 'FAIL' : 'ok'} contrast: ${pairs.length} pairs, ${failed.length} failed. Closest: ${closest.what} at ${closest.ratio.toFixed(2)} (needs ${closest.min}).`);
process.exit(failed.length ? 1 : 0);
