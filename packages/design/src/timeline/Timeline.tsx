// The timeline as a part of a page: a canvas that the painter fills (paint.ts). It is read-only: what the window
// does with a click or the wheel is the window's own business, and comes in as ordinary handlers.
import { useEffect, useLayoutEffect, useRef, type CanvasHTMLAttributes } from 'react';
import { paintFrom, paintTimeline, type TimelinePaint } from './paint.ts';
import type { TimelineScene } from './scene.ts';

/** How long the last painting took, and how many there have been: for whoever measures. */
export const painting = { count: 0, lastMs: 0 };

export interface TimelineCanvasProps extends Omit<CanvasHTMLAttributes<HTMLCanvasElement>, 'width' | 'height'> {
  scene: TimelineScene;
  /** What the picture shows, in words, for whoever can't see it. */
  label: string;
}

export function TimelineCanvas({ scene, label, className, style, ...rest }: TimelineCanvasProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const paint = useRef<TimelinePaint | null>(null);
  const latest = useRef(scene);
  latest.current = scene;

  const draw = (): void => {
    const element = canvas.current;
    const brush = element?.getContext('2d');
    if (!element || !brush) return;
    const began = performance.now();
    paint.current ??= paintFrom(element);
    const now = latest.current;
    // One picture pixel for each pixel of the screen, however many of those a page pixel has
    const ratio = window.devicePixelRatio || 1;
    const wide = Math.max(1, Math.round(now.width * ratio));
    const high = Math.max(1, Math.round(now.height * ratio));
    if (element.width !== wide || element.height !== high) {
      element.width = wide;
      element.height = high;
    }
    brush.setTransform(ratio, 0, 0, ratio, 0, 0);
    paintTimeline(brush, now, paint.current);
    painting.count++;
    painting.lastMs = performance.now() - began;
  };

  useLayoutEffect(draw);

  // Letters painted before their font has come are in another face: once the fonts are there, paint again
  useEffect(() => {
    let gone = false;
    void document.fonts.ready.then(() => {
      if (gone) return;
      paint.current = null;
      draw();
    });
    return () => {
      gone = true;
    };
  }, []);

  return <canvas ref={canvas} className={className ? `c-timeline ${className}` : 'c-timeline'} role="img" aria-label={label} style={{ ...style, width: scene.width, height: scene.height }} {...rest} />;
}
