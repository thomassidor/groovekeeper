// How much of the window's own top bar the system's buttons for the window take.
import { describe, expect, test } from 'vitest';
import { taken } from '../src/window/system-buttons.ts';

describe('what the system\'s buttons take of the bar', () => {
  test('on the right where the system leaves the bar\'s left part free, on the left where it leaves the right', () => {
    // Windows and Linux: three buttons in the right corner
    expect(taken({ x: 0, width: 1143 }, 1280)).toEqual({ left: 0, right: 137 });
    // A Mac: its three on the left
    expect(taken({ x: 78, width: 1202 }, 1280)).toEqual({ left: 78, right: 0 });
    expect(taken({ x: 77.6, width: 1202.4 }, 1280)).toEqual({ left: 78, right: 0 });
  });

  test('none where the system has no buttons in the bar, or has not said', () => {
    expect(taken(null, 1280)).toEqual({ left: 0, right: 0 });
    expect(taken({ x: 0, width: 0 }, 1280)).toEqual({ left: 0, right: 0 });
    expect(taken({ x: 0, width: 1143 }, 0)).toEqual({ left: 0, right: 0 });
  });

  test('the window\'s own width counts, not what the page takes its width to be', () => {
    // A test gives the page 1280 on a screen that has room for a window of 1024: the buttons are as wide as they are
    expect(taken({ x: 0, width: 887 }, 1024)).toEqual({ left: 0, right: 137 });
    // And never less than none
    expect(taken({ x: 0, width: 1287 }, 1280)).toEqual({ left: 0, right: 0 });
  });
});
