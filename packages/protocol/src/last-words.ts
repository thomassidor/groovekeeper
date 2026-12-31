// For finding a fault: how an engine that this process started came to its end. Whoever starts an engine says
// where that can be asked (engine-process.ts); the client asks when its link closes on commands that were not
// answered, so that the error says more than that the engine went away. An engine that someone else started is
// not known here, and nothing is said of it.
const known = new Map<number, () => Promise<string>>();

/** Says how the engine that listens on `port` can be asked for its end. */
export function tellLastWords(port: number, ask: () => Promise<string>): void {
  known.set(port, ask);
}

/** The engine on `port` is gone and done with. */
export function forgetLastWords(port: number): void {
  known.delete(port);
}

/** How the engine on `port` ended, in a sentence or two. Empty when this process did not start it. */
export async function lastWordsOf(port: number): Promise<string> {
  const ask = known.get(port);
  if (!ask) return '';
  try {
    return await ask();
  } catch {
    return '';
  }
}
