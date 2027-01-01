// The outlines of the project's audio files, as the engine hands them out (asset.getPeaks): the highest level of
// every fiftieth of a second. A waveform asks for the highest level of a stretch, which may be a few of those or
// thousands, so each outline is kept at every halving: the answer takes a handful of steps however long the stretch.
import type { Commands } from '../../../../../packages/protocol/src/generated.ts';
import type { Answer } from '../bridge.ts';

export class Peaks {
  readonly perSecond: number;
  // halved[k][i] is the highest of the 2^k levels from i * 2^k on
  private readonly halved: Uint8Array[];

  constructor(levels: Uint8Array, perSecond: number) {
    this.perSecond = perSecond;
    this.halved = [levels];
    for (let from = levels; from.length > 1; ) {
      const half = new Uint8Array(Math.ceil(from.length / 2));
      for (let i = 0; i < half.length; i++) half[i] = Math.max(from[2 * i]!, from[2 * i + 1] ?? 0);
      this.halved.push(half);
      from = half;
    }
  }

  get seconds(): number {
    return this.halved[0]!.length / this.perSecond;
  }

  /** The highest level between two seconds of the file, from 0 (silence) to 1 (full scale). */
  between(fromSeconds: number, toSeconds: number): number {
    const count = this.halved[0]!.length;
    let from = Math.max(0, Math.floor(fromSeconds * this.perSecond + 1e-9));
    const to = Math.min(count, Math.max(from + 1, Math.ceil(toSeconds * this.perSecond - 1e-9)));
    let most = 0;
    while (from < to) {
      // The largest piece that begins here and ends inside the stretch
      let k = 0;
      while (k + 1 < this.halved.length && from % (2 << k) === 0 && from + (2 << k) <= to) k++;
      most = Math.max(most, this.halved[k]![from >> k]!);
      from += 1 << k;
    }
    return levelOf(most);
  }
}

/** How many decibels the engine's scale of levels spans, from its quietest step to full scale. */
export const rangeDb = 72;

/** The level a byte of an outline stands for, from 0 (silence) to 1 (full scale): the bytes are on a scale of decibels. */
export function levelOf(byte: number): number {
  return byte <= 0 ? 0 : 10 ** (((Math.min(255, byte) - 255) * rangeDb) / 255 / 20);
}

/** Bytes from the text JSON carries them in. */
export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

type Asked = Answer<Commands['asset.getPeaks']['result']>;

/**
 * The outlines the window has, by audio file. One that is not there yet is asked for, and asked for again while
 * the engine is still making it; `onNew` is called when one has come.
 */
export class PeakStore {
  private readonly have = new Map<string, Peaks | 'asked' | 'none'>();
  private readonly ask: (assetId: string) => Promise<Asked>;
  private readonly onNew: () => void;
  private readonly waitMs: number;
  private gone = false;
  private came = 0;

  constructor(ask: (assetId: string) => Promise<Asked>, onNew: () => void, waitMs = 250) {
    this.ask = ask;
    this.onNew = onNew;
    this.waitMs = waitMs;
  }

  /** How many outlines have come so far: what was drawn from fewer is out of date. */
  get arrived(): number {
    return this.came;
  }

  /** The outline, or null while there is none. */
  of(assetId: string): Peaks | null {
    const had = this.have.get(assetId);
    if (had instanceof Peaks) return had;
    if (had === undefined) {
      this.have.set(assetId, 'asked');
      void this.fetch(assetId);
    }
    return null;
  }

  /** Stops asking: the project is another one, or the window is going. */
  close(): void {
    this.gone = true;
  }

  private async fetch(assetId: string): Promise<void> {
    while (!this.gone) {
      let answer: Asked;
      try {
        answer = await this.ask(assetId);
      } catch {
        // The engine is away. Its return brings a new store.
        this.have.delete(assetId);
        return;
      }
      if (this.gone) return;
      if (!answer.ok) {
        // A file that can't be read stays without a waveform; the engine says why in its own list of warnings
        this.have.set(assetId, 'none');
        return;
      }
      if (answer.value.ready) {
        this.have.set(assetId, new Peaks(fromBase64(answer.value.peaks), answer.value.perSecond));
        this.came++;
        this.onNew();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, this.waitMs));
    }
  }
}
