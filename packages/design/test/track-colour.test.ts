// A project's track colour as one of the design's twelve: the window's rule against the rule the design was made
// with (scripts/tracks/nearest.mjs).
import { expect, test } from 'vitest';
import { nearest } from '../../../scripts/tracks/nearest.mjs';
import { trackColour } from '../src/index.ts';
import tokens from '../tokens.json' with { type: 'json' };

test('each of the twelve is itself, in capitals or not', () => {
  for (const [name, colour] of Object.entries(tokens.color.track)) {
    expect(trackColour(colour.value), name).toBe(name);
    expect(trackColour(colour.value.toLowerCase()), name).toBe(name);
  }
});

test('no colour and any grey are the neutral', () => {
  expect(trackColour(null)).toBe('neutral');
  for (const grey of ['#000000', '#808080', '#ffffff', '#7c8087']) expect(trackColour(grey), grey).toBe('neutral');
});

test('any other colour becomes what the design\'s own rule makes of it', () => {
  // A sweep through the colours there are, 17 steps a channel
  let different = 0;
  const names = new Set<string>();
  for (let r = 0; r < 256; r += 15) {
    for (let g = 0; g < 256; g += 15) {
      for (let b = 0; b < 256; b += 15) {
        const hex = `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
        const name = trackColour(hex);
        names.add(name);
        if (name !== nearest(hex)) different++;
      }
    }
  }
  expect(different).toBe(0);
  // And the sweep meets every one of them
  expect(names.size).toBe(13);
});

test('a dark blue is a blue, not a brown of the same darkness', () => {
  const blue = trackColour('#1a2a80');
  expect(['09', '10']).toContain(blue);
});
