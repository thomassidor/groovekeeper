// The window has no title bar of the system's: its own top bar is what it is moved by, and the system's buttons for
// the window (minimise, maximise, close) stand in that bar's corner. How much room they take there is the system's
// to say, and differs from one system to the next: on the right on Windows and Linux, on the left on a Mac. It is
// worked out here, and kept on the page by follow-system-buttons.ts.

/**
 * What the system's buttons take of the bar, left and right, in pixels. `area` is what the system leaves of the
 * bar for the page, and `windowWidth` how wide the window is. None where the system has no buttons in the bar.
 */
export function taken(area: { x: number; width: number } | null, windowWidth: number): { left: number; right: number } {
  if (!area || area.width <= 0 || windowWidth <= 0) return { left: 0, right: 0 };
  return { left: Math.max(0, Math.round(area.x)), right: Math.max(0, Math.round(windowWidth - area.x - area.width)) };
}
