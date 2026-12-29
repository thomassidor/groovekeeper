import type { Layout } from './main.mjs';

/** The sizes of the main window's panels at one of the two sizes the design is drawn for. */
export function layout(size: 'compact' | 'wide'): Layout;
/** The parts of the drawn timeline that never change, as symbols the timelines of a page point to. */
export function timelineDefs(size: 'compact' | 'wide', options?: { locked?: string[] }): string;
