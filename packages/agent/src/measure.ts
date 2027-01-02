// Measuring through the engine: each measurement is a job, and this waits for it. Also what a goal is: one number
// of what was measured, and which way it should go.
import { EngineError } from '../../protocol/src/client.ts';
import type { Analysis, Commands, Comparison, Job, Masking, Meta, Position, Project } from '../../protocol/src/generated.ts';

/** What the tools need of an engine: its commands. An EngineClient is one. */
export interface AgentEngine {
  command<K extends keyof Commands>(name: K, params: Commands[K]['params']): Promise<Commands[K]['result']>;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface Range {
  from?: Position;
  to?: Position;
}

/** Why something could not be measured, in words for the model. */
export class MeasureError extends Error {}

/** The engine found nothing that plays where it was to measure: no clips in the project, or none on that track. */
export class NothingPlays extends MeasureError {}

/** How a measurement is waited for. */
export interface Waiting {
  /** Fires when the one who asked no longer wants the answer: the job under way is cancelled, and none is begun. */
  signal?: AbortSignal;
  /**
   * How long a job may run without its progress moving, in milliseconds, before it is given up and cancelled. A
   * render of a long song takes minutes and moves all the while; one that stands still this long hangs, in a plugin
   * as likely as not. Asked anew at every look, so that it can grow shorter once the run has been stopped.
   */
  quietMs?: number | (() => number);
}

/** Ten minutes: far longer than any render stands still that is still going to end. */
export const usualQuietMs = 600000;

/**
 * Starts a job and waits for its end. An engine that is busy with a render or with stretched audio is waited for
 * and asked again, for up to `patienceMs`. A job that no longer moves is cancelled: see `Waiting`.
 */
export async function jobDone(engine: AgentEngine, meta: Meta, start: () => Promise<{ job: Job }>, patienceMs = 180000, waiting: Waiting = {}): Promise<Job> {
  const end = Date.now() + patienceMs;
  const gone = (): boolean => waiting.signal?.aborted === true;
  const quietMs = (): number => (typeof waiting.quietMs === 'function' ? waiting.quietMs() : (waiting.quietMs ?? usualQuietMs));
  // The engine is told to let the job go. If it can't be told, the job is left: there is no one to wait for it.
  const cancel = async (job: Job): Promise<void> => {
    try {
      await engine.command('job.cancel', { meta, jobId: job.id });
    } catch (error) {
      if (!(error instanceof EngineError)) throw error;
    }
  };
  for (;;) {
    if (gone()) throw new MeasureError('The run was stopped before this was measured.');
    let job: Job;
    try {
      job = (await start()).job;
    } catch (error) {
      if (error instanceof EngineError && error.reason === 'BUSY' && Date.now() < end) {
        await sleep(150);
        continue;
      }
      if (error instanceof EngineError) throw error.reason === 'INVALID' && /^There is nothing to measure/.test(error.message) ? new NothingPlays(error.message) : new MeasureError(error.message);
      throw error;
    }
    let moved = Date.now();
    let progress = job.progress;
    while (job.stage === 'running') {
      if (gone()) {
        await cancel(job);
        throw new MeasureError('The run was stopped while this was being measured.');
      }
      if (Date.now() - moved > quietMs()) {
        await cancel(job);
        throw new MeasureError(`The measurement did not end: it stood still for ${Math.round((Date.now() - moved) / 1000)} seconds and was stopped. A plugin may be hanging.`);
      }
      await sleep(40);
      job = (await engine.command('job.status', { meta, jobId: job.id })).job;
      if (job.progress !== progress) {
        progress = job.progress;
        moved = Date.now();
      }
    }
    if (job.stage === 'done') return job;
    // Cancelled: someone else needed the engine, or the user stopped it. Once more, while there is patience.
    if (job.stage === 'cancelled' && Date.now() < end) continue;
    throw new MeasureError(job.error ?? 'The measurement was stopped before it was done.');
  }
}

export async function measureMix(engine: AgentEngine, meta: Meta, range: Range = {}, checkpointId: string | null = null, waiting?: Waiting): Promise<Analysis> {
  return (await jobDone(engine, meta, () => engine.command('analyze.mix', { meta, ...range, ...(checkpointId ? { checkpointId } : {}) }), undefined, waiting)).analysis!;
}

export async function measureTrack(engine: AgentEngine, meta: Meta, trackId: string, where: 'output' | 'source' = 'output', range: Range = {}, waiting?: Waiting): Promise<Analysis> {
  return (await jobDone(engine, meta, () => engine.command('analyze.track', { meta, trackId, where, ...range }), undefined, waiting)).analysis!;
}

/**
 * The loudest 0.4 seconds (LUFS) of the mix as it goes into the master: what the sound of one track can be held
 * against. analyze.mix measures after the master's effects and its fader, and a limiter there adds as much as it
 * is set to: in a real project 18.6 dB, which made every sound of a track look that much further under the mix
 * than it was. With nothing on the master it is the mix, less the master's fader. Otherwise each track that plays
 * straight into the master is measured, and their powers are summed: as if unrelated, which is near enough to
 * tell what is heard from what is not. null: silence there.
 */
export async function loudestBeforeMaster(engine: AgentEngine, meta: Meta, project: Project, range: Range = {}, waiting?: Waiting): Promise<number | null> {
  const master = project.tracks.find((track) => track.kind === 'master');
  if (!master || (!master.plugins.some((plugin) => !plugin.bypass) && !master.automation.length)) {
    const db = (await measureMix(engine, meta, range, null, waiting)).loudness.momentaryMaxLufs;
    return db === null ? null : db - (master?.volumeDb ?? 0);
  }
  let power = 0;
  for (const track of project.tracks) {
    if (track.kind === 'master' || track.outputTrackId || track.mute) continue;
    try {
      const db = (await measureTrack(engine, meta, track.id, 'output', range, waiting)).loudness.momentaryMaxLufs;
      if (db !== null) power += 10 ** (db / 10);
    } catch (error) {
      if (!(error instanceof NothingPlays)) throw error;
    }
  }
  return power > 0 ? 10 * Math.log10(power) : null;
}

export async function measureMasking(engine: AgentEngine, meta: Meta, trackIds: string[] | null, range: Range = {}, waiting?: Waiting): Promise<Masking> {
  return (await jobDone(engine, meta, () => engine.command('analyze.masking', { meta, ...(trackIds ? { trackIds } : {}), ...range }), undefined, waiting)).masking!;
}

export async function measureAsset(engine: AgentEngine, meta: Meta, assetId: string, waiting?: Waiting): Promise<Analysis> {
  return (await jobDone(engine, meta, () => engine.command('asset.analyze', { meta, assetId }), undefined, waiting)).analysis!;
}

export async function measureCompared(engine: AgentEngine, meta: Meta, a: string | null, b: string | null, range: Range = {}, waiting?: Waiting): Promise<Comparison> {
  return (await jobDone(engine, meta, () => engine.command('analyze.compare', { meta, a, b, ...range }), undefined, waiting)).comparison!;
}

//======================================================================================================================
export const goalMeasures = ['integrated_lufs', 'short_term_max_lufs', 'range_lu', 'true_peak_db', 'crest_db', 'band_db', 'mono_loss_db', 'correlation', 'masking', 'problems'] as const;
export type GoalMeasure = (typeof goalMeasures)[number];

/** What an edit is for: one number of what is measured, and which way it should move. */
export interface Goal {
  measure: GoalMeasure;
  /** "mix", or the id of a track that is measured alone. With "masking": the track that is covered. */
  of: string;
  /** With "masking": the track that covers. */
  by?: string;
  /** With "band_db": the frequency whose third-octave band is meant. */
  hz?: number;
  direction: 'up' | 'down' | 'to';
  /** With "to": the value to come nearer to. */
  target?: number;
  range?: Range;
}

/** What the goal's number means, for the model: said once in the tools' descriptions. */
export const goalWords: Record<GoalMeasure, string> = {
  integrated_lufs: 'integrated loudness in LUFS',
  short_term_max_lufs: 'the loudest 3 seconds in LUFS',
  range_lu: 'loudness range in LU',
  true_peak_db: 'true peak in dBTP',
  crest_db: 'crest factor in dB (peak over RMS): lower is more squashed',
  band_db: 'the level of one third-octave band in dB; needs hz',
  mono_loss_db: 'what is lost when summed to mono, in dB: 0 is nothing lost, lower is more lost',
  correlation: 'correlation of left and right, from -1 to 1',
  masking: 'how much the track "of" is covered by the track "by", from 0 to 1',
  problems: 'how many problems are found (clipping, hum, DC offset, silence, polarity)',
};

/**
 * What is the same goal twice: its rounds are counted by this. The stretch of the song is part of it: the loudness
 * of the verse and the loudness of the chorus are two goals.
 */
export function goalKey(goal: Goal): string {
  return [goal.measure, goal.of, goal.by ?? '', goal.hz ?? '', goal.range ? JSON.stringify([goal.range.from ?? null, goal.range.to ?? null]) : ''].join(':');
}

/** A goal in words: "true peak of the mix, down". */
export function goalText(goal: Goal): string {
  const of = goal.of === 'mix' ? 'the mix' : goal.of;
  const what =
    goal.measure === 'masking' ? `how much ${of} is covered by ${goal.by}` : goal.measure === 'band_db' ? `the band around ${goal.hz} Hz of ${of}` : `${goalWords[goal.measure].split(':')[0]!.split(';')[0]} of ${of}`;
  return `${what}, ${goal.direction === 'to' ? `towards ${goal.target}` : goal.direction}`;
}

/** What is wrong with a goal as it was given, or null. */
export function goalProblem(goal: Goal): string | null {
  if (goal.measure === 'masking' && (!goal.by || goal.of === 'mix')) return 'A masking goal needs two tracks: "of" is the track that is covered, "by" the one that covers it.';
  if (goal.measure === 'band_db' && typeof goal.hz !== 'number') return 'A band_db goal needs hz: the frequency whose band is meant.';
  if (goal.direction === 'to' && typeof goal.target !== 'number') return 'With the direction "to", a goal needs its target.';
  return null;
}

/** The goal's number as things stand. null: there is no such number (silence has no loudness). */
export async function goalValue(engine: AgentEngine, meta: Meta, goal: Goal, waiting?: Waiting): Promise<number | null> {
  if (goal.measure === 'masking') {
    const masking = await measureMasking(engine, meta, [goal.of, goal.by!], goal.range, waiting);
    return masking.pairs.find((pair) => pair.coveredTrackId === goal.of && pair.byTrackId === goal.by)?.score ?? 0;
  }
  const analysis = goal.of === 'mix' ? await measureMix(engine, meta, goal.range, null, waiting) : await measureTrack(engine, meta, goal.of, 'output', goal.range, waiting);
  switch (goal.measure) {
    case 'integrated_lufs':
      return analysis.loudness.integratedLufs;
    case 'short_term_max_lufs':
      return analysis.loudness.shortTermMaxLufs;
    case 'range_lu':
      return analysis.loudness.rangeLu;
    case 'true_peak_db':
      return analysis.peaks.trueDb;
    case 'crest_db':
      return analysis.dynamics.crestDb;
    case 'mono_loss_db':
      return analysis.stereo.monoLossDb;
    case 'correlation':
      return analysis.stereo.correlation;
    case 'problems':
      return analysis.problems.length;
    case 'band_db': {
      // The band whose centre is nearest, on a scale of octaves
      let nearest = 0;
      analysis.bandsHz.forEach((centre, band) => {
        if (Math.abs(Math.log2(centre / goal.hz!)) < Math.abs(Math.log2(analysis.bandsHz[nearest]! / goal.hz!))) nearest = band;
      });
      return analysis.spectrum[nearest]!;
    }
  }
}

/** Whether the number went the wrong way by more than what a measurement wobbles by. */
export function gotWorse(goal: Goal, before: number, after: number): boolean {
  const slack = goal.measure === 'masking' || goal.measure === 'correlation' ? 0.01 : goal.measure === 'problems' ? 0 : 0.05;
  if (goal.direction === 'up') return after < before - slack;
  if (goal.direction === 'down') return after > before + slack;
  return Math.abs(after - goal.target!) > Math.abs(before - goal.target!) + slack;
}
