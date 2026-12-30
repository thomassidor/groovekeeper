// The evaluation of SPEC section 16: the agent's mix of a song against a simple baseline (every track equally loud,
// and a limiter), by what can be measured, and two files to listen to blind. The measurements are a gate and no
// verdict: whether a mix is good is decided by people listening.
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { FakeScript } from 'keeperkit/llm';
import { listFiles, propose, runFileImport } from '../../file-import/src/index.ts';
import type { EngineClient, Meta, Project } from '../../protocol/src/index.ts';
import { Director } from './director.ts';
import { jobDone, measureMasking, measureMix, measureTrack } from './measure.ts';
import type { Backend } from './run.ts';
import { byTheBook } from './scripted.ts';
import type { MasterTarget, Stage } from './stages.ts';

const user: Meta = { source: 'user', reason: 'The baseline of the evaluation' };

export interface Measures {
  lufs: number | null;
  truePeakDb: number | null;
  rangeLu: number | null;
  /** How much of the lead is covered by the track that covers it most, from 0 to 1. null: no lead, or nothing covers it. */
  leadMasking: number | null;
  /** The most that any band loses when the mix is summed to mono, in dB (0: nothing, lower: more). */
  worstMonoLossDb: number | null;
  /** Clipping, silence and the like, in words. */
  problems: string[];
}

export interface SongReport {
  song: string;
  lead: string | null;
  baseline: Measures;
  agent: Measures;
  /** How the agent's stages ended, its turns and tokens, and how many edits were kept and taken back. */
  run: { stages: string[]; turns: number; tokens: number; kept: number; reverted: number };
  /** Each of SPEC's measured criteria. */
  passes: { targets: boolean; lessMasking: boolean; monoHolds: boolean; clean: boolean };
  /** The two files to listen to, named so that they do not say which is which, and which is the agent's. */
  listen: { x: string; y: string; agentIs: 'x' | 'y' } | null;
}

const projectNow = async (engine: Pick<EngineClient, 'command'>): Promise<Project> => (await engine.command('project.getState', { meta: user, detail: 'full' })).project!;

/** The track that is to be heard in front: named, or the first whose name says voice or lead. */
export function leadOf(project: Project, named?: string): string | null {
  const audio = project.tracks.filter((track) => track.kind === 'audio');
  const wanted = named?.toLowerCase();
  const found = wanted ? audio.find((track) => track.name.toLowerCase().includes(wanted)) : (audio.find((track) => /vocal|vox|voice|sing/i.test(track.name)) ?? audio.find((track) => /lead|melody/i.test(track.name)));
  return found?.id ?? null;
}

export async function measures(engine: Pick<EngineClient, 'command'>, lead: string | null): Promise<Measures> {
  const mix = await measureMix(engine as never, user);
  const masking = lead ? await measureMasking(engine as never, user, null) : null;
  const covered = masking?.pairs.filter((pair) => pair.coveredTrackId === lead).map((pair) => pair.score) ?? [];
  const lost = mix.stereo.monoLossByBand.filter((db): db is number => typeof db === 'number');
  return {
    lufs: mix.loudness.integratedLufs,
    truePeakDb: mix.peaks.trueDb,
    rangeLu: mix.loudness.rangeLu,
    leadMasking: covered.length ? Math.max(...covered) : lead ? 0 : null,
    worstMonoLossDb: mix.channels > 1 && lost.length ? Math.min(...lost) : null,
    problems: mix.problems.map((problem) => problem.words),
  };
}

/** The baseline: every audio track at the same loudness, and a limiter on the master that brings the mix to the target. */
export async function makeBaseline(engine: Pick<EngineClient, 'command'>, target: MasterTarget): Promise<void> {
  const project = await projectNow(engine);
  const audio = project.tracks.filter((track) => track.kind === 'audio');
  // So that the sum has room: the more tracks, the lower each
  const each = -20 - 10 * Math.log10(Math.max(1, audio.length));
  for (const track of audio) {
    const lufs = (await measureTrack(engine as never, user, track.id)).loudness.integratedLufs;
    if (lufs === null) continue;
    await engine.command('track.setVolume', { meta: user, trackId: track.id, volumeDb: Math.round(Math.max(-60, Math.min(12, track.volumeDb + each - lufs)) * 10) / 10 });
  }
  const master = project.tracks.find((track) => track.kind === 'master')!;
  let gainDb = 0;
  let pluginId: string | null = null;
  for (let round = 0; round < 4; round++) {
    const lufs = (await measureMix(engine as never, user)).loudness.integratedLufs;
    if (lufs === null || (pluginId && Math.abs(lufs - target.lufs) <= 0.2)) break;
    gainDb = Math.round(Math.max(-24, Math.min(24, gainDb + target.lufs - lufs)) * 10) / 10;
    if (!pluginId) pluginId = (await engine.command('plugin.insert', { meta: user, trackId: master.id, type: 'limiter', parameters: { gainDb, ceilingDb: target.ceilingDb } })).plugin.id;
    else await engine.command('plugin.setParameters', { meta: user, pluginId, parameters: { gainDb } });
  }
}

export interface EvaluateOptions {
  engine: Pick<EngineClient, 'command'>;
  /** A folder with the song's recordings, one file a track. */
  songFolder: string;
  /** Where the two projects and the files to listen to are made. */
  workFolder: string;
  target: MasterTarget;
  backend: Backend;
  /** fake: the model's answers. Without it the scripted model that works by the book answers. */
  script?(stage: Stage, run: number, ids: { lead: string | null; master: string }): FakeScript | undefined;
  model?: string;
  command?: string;
  /** Part of the name of the track that is the lead. Without it: the first track named as a voice or a lead. */
  lead?: string;
  /** Leaves out the files to listen to. */
  noFiles?: boolean;
  said?(words: string): void;
}

/** One song: the baseline, the agent's mix, what each measures, and the two files. One project is open at a time. */
export async function evaluateSong(options: EvaluateOptions): Promise<SongReport> {
  const { engine, target } = options;
  const song = basename(options.songFolder);
  const said = options.said ?? (() => {});
  const files = listFiles(options.songFolder);
  const make = async (which: string): Promise<{ folder: string; project: Project; lead: string | null }> => {
    const folder = join(options.workFolder, `${song} ${which}`);
    await runFileImport(engine as never, propose(files), { root: options.songFolder, projectFolder: folder, name: `${song} ${which}` });
    const project = await projectNow(engine);
    return { folder, project, lead: leadOf(project, options.lead) };
  };
  const exportTo = async (path: string): Promise<void> => void (await jobDone(engine as never, user, () => engine.command('render.export', { meta: user, path, bitDepth: 24 }) as never, 1800000));
  mkdirSync(options.workFolder, { recursive: true });
  // Which of the two files is the agent's is left to chance, and written down beside them
  const agentIs: 'x' | 'y' = Math.random() < 0.5 ? 'x' : 'y';
  const file = (letter: 'x' | 'y'): string => join(options.workFolder, `${song} ${letter.toUpperCase()}.wav`);

  said(`${song}: the baseline`);
  const base = await make('baseline');
  await makeBaseline(engine, target);
  const baseline = await measures(engine, base.lead);
  if (!options.noFiles) await exportTo(file(agentIs === 'x' ? 'y' : 'x'));

  said(`${song}: the agent`);
  const mine = await make('agent');
  const ids = {
    lead: mine.lead,
    master: mine.project.tracks.find((track) => track.kind === 'master')!.id,
    faders: mine.project.tracks.filter((track) => track.kind === 'audio').map((track) => ({ trackId: track.id, volumeDb: track.volumeDb })),
  };
  const director = new Director({
    engine: engine as never,
    backend: options.backend,
    ...(options.model ? { model: options.model } : {}),
    ...(options.command ? { command: options.command } : {}),
    ...(options.backend === 'fake' ? { script: (stage: Stage, run: number) => options.script?.(stage, run, ids) ?? byTheBook(stage, target, ids) } : {}),
    runsFolder: join(mine.folder, 'runs'),
    onChange: (progress) => progress.working && said(`${song}: ${progress.running} · ${progress.working.reason}`),
  });
  director.configure({ mode: 'finish', target });
  director.start();
  await director.settled();
  const progress = director.progress;
  const agent = await measures(engine, mine.lead);
  if (!options.noFiles) await exportTo(file(agentIs));

  const actions = progress.stages.flatMap((stage) => stage.actions);
  const onTarget = (one: Measures): boolean => one.lufs !== null && Math.abs(one.lufs - target.lufs) <= 0.5 && one.truePeakDb !== null && one.truePeakDb <= target.ceilingDb + 0.05;
  const report: SongReport = {
    song,
    lead: mine.project.tracks.find((track) => track.id === mine.lead)?.name ?? null,
    baseline,
    agent,
    run: {
      stages: progress.stages.map((stage) => `${stage.stage} ${stage.status}${stage.paused ? ` (${stage.paused.why})` : ''}`),
      turns: progress.stages.reduce((sum, stage) => sum + stage.turns, 0),
      tokens: progress.stages.reduce((sum, stage) => sum + stage.tokens, 0),
      kept: actions.filter((action) => action.outcome === 'kept').length,
      reverted: actions.filter((action) => action.outcome === 'reverted').length,
    },
    passes: {
      targets: onTarget(agent),
      lessMasking: agent.leadMasking !== null && baseline.leadMasking !== null && agent.leadMasking < baseline.leadMasking,
      monoHolds: agent.worstMonoLossDb === null || agent.worstMonoLossDb >= -3,
      clean: agent.problems.length === 0,
    },
    listen: options.noFiles ? null : { x: file('x'), y: file('y'), agentIs },
  };
  return report;
}

const number = (value: number | null, digits = 1): string => (value === null ? 'n/a' : value.toFixed(digits));
const mark = (ok: boolean): string => (ok ? 'yes' : '**no**');

/** The reports as a page to read, and the key to the listening files apart from it. */
export function reportText(reports: SongReport[], target: MasterTarget): { report: string; key: string } {
  const lines = [
    '# Agent evaluation',
    '',
    `Target: ${target.name}, ${target.lufs} LUFS, true peak at or under ${target.ceilingDb} dBTP. The baseline is every track at the same loudness, and a limiter.`,
    '',
    '| Song | Lead | Loudness and true peak on target | Lead less covered than in the baseline | Mono loses at most 3 dB in any band | Nothing clips, clicks or is silent |',
    '|---|---|---|---|---|---|',
    ...reports.map((one) => `| ${one.song} | ${one.lead ?? 'none named'} | ${mark(one.passes.targets)} | ${mark(one.passes.lessMasking)} | ${mark(one.passes.monoHolds)} | ${mark(one.passes.clean)} |`),
    '',
    '| Song | Version | LUFS | True peak | Range | Lead covered | Worst mono loss | Problems |',
    '|---|---|---|---|---|---|---|---|',
    ...reports.flatMap((one) =>
      (['baseline', 'agent'] as const).map((which) => {
        const m = one[which];
        return `| ${one.song} | ${which} | ${number(m.lufs)} | ${number(m.truePeakDb)} | ${number(m.rangeLu)} | ${number(m.leadMasking, 2)} | ${number(m.worstMonoLossDb)} | ${m.problems.join(' ') || 'none'} |`;
      }),
    ),
    '',
    '| Song | Stages | Turns | Tokens | Edits kept | Taken back |',
    '|---|---|---|---|---|---|',
    ...reports.map((one) => `| ${one.song} | ${one.run.stages.join(', ')} | ${one.run.turns} | ${one.run.tokens} | ${one.run.kept} | ${one.run.reverted} |`),
    '',
    'The measurements are a gate. Whether the mixes are good is decided by listening: for each song, play the files X and Y to people who do not know which is which, and count how often the agent\u2019s is preferred. SPEC asks for at least 70%. `key.json` says which is which; do not open it before the listening is done.',
    '',
  ];
  const key = JSON.stringify(Object.fromEntries(reports.filter((one) => one.listen).map((one) => [one.song, { agent: one.listen!.agentIs.toUpperCase(), baseline: one.listen!.agentIs === 'x' ? 'Y' : 'X' }])), null, 2);
  return { report: lines.join('\n'), key };
}

/** Writes the report and the key beside the listening files. */
export function writeReport(folder: string, reports: SongReport[], target: MasterTarget): string {
  const { report, key } = reportText(reports, target);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'evaluation.md'), report);
  writeFileSync(join(folder, 'key.json'), key);
  return join(folder, 'evaluation.md');
}
