// The colours of Live's palette, by the number a Set keeps for a track (<Color Value="17"/>).
//
// Live 10, 11 and 12 have one palette of 70 colours, 14 to a row in five rows, numbered row by row from the top
// left. Live does not say what the colours are: these were measured from a picture of the palette
// (github.com/danhemerlein/ableton-colors, its colors.json, read on 2027-01-01), so each may be a few steps off
// what Live draws. That is near enough: the window shows a track in the nearest of its own twelve colours, and a
// grey as its neutral (docs/design.md, "Track colours").
const ROWS = [
  'fd95a7 fda43a cb9834 f7f384 c0f932 32fd42 39fdaa 65fee8 8dc6fd 5682e1 93a9fc d670e2 e3569f ffffff',
  'fc393d f46c20 98714e feee4a 8bfd70 44c121 1ebeaf 31e9fd 22a5eb 127ebe 8870e1 b579c4 fd42d2 d0d0d0',
  'e0685d fda378 d2ac75 edfeb2 d2e39c bacf79 9cc38f d5fde2 cef1f8 b9c2e2 cdbce3 ae9ae3 e5dce1 a9a9a9',
  'c5928c b68259 98836b bfb96e a6bc25 7eaf52 8ac2ba 9cb3c3 86a5c1 8494ca a596b4 bea0bd bb7296 7b7b7b',
  'ad3436 a75135 714f42 dac229 85952b 559e38 1b9b8e 266383 1b3393 3154a0 624eab a24eab ca326e 3c3c3c',
];
const PALETTE: readonly string[] = ROWS.flatMap((row) => row.split(' ').map((hex) => `#${hex}`));

/** How many colours Live's palette has. */
export const LIVE_COLOURS = PALETTE.length;

/** The colour Live's number stands for, as "#rrggbb", or null for no number or one that is not in the palette. */
export function liveColour(index: number | null): string | null {
  if (index === null || !Number.isInteger(index)) return null;
  return PALETTE[index] ?? null;
}
