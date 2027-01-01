// Keeps what the system's buttons take of the top bar (system-buttons.ts) as two sizes on the page, which the bars
// leave free (app.css).
import { taken } from './system-buttons.ts';

interface Overlay extends EventTarget {
  readonly visible: boolean;
  getTitlebarAreaRect(): { x: number; width: number };
}

/**
 * Keeps the two sizes as the window and its buttons change. The window's width is asked of the main process: the
 * page's own idea of it is another where a test has given the page a size its screen has no room for, and the
 * buttons are as wide as they are either way.
 */
export function followSystemButtons(windowWidth: () => Promise<number>): void {
  const overlay = (navigator as Navigator & { windowControlsOverlay?: Overlay }).windowControlsOverlay;
  if (!overlay) return;
  const root = document.documentElement;
  const put = (width: number): void => {
    const { left, right } = taken(overlay.visible ? overlay.getTitlebarAreaRect() : null, width);
    root.style.setProperty('--gk-system-left', `${left}px`);
    root.style.setProperty('--gk-system-right', `${right}px`);
  };
  let asked = 0;
  const set = (): void => {
    const mine = ++asked;
    void windowWidth()
      .then((width) => {
        // (An answer that comes after a later one was asked for is of a size the window no longer has)
        if (mine === asked) put(width);
      })
      .catch(() => undefined);
  };
  overlay.addEventListener('geometrychange', set);
  window.addEventListener('resize', set);
  // At once with what the page takes its width to be, so that the first picture is not drawn under the buttons
  put(window.innerWidth);
  set();
}
