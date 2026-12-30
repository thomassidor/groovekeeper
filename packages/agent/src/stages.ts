// The stages of a run, and what each may do. A stage is offered only its own tools, and inside each edit tool only
// its own commands: what is not listed here can't be done, whatever the model is told or tells itself.
import { readFileSync } from 'node:fs';
import type { Commands } from '../../protocol/src/generated.ts';

export type Stage = 'prepare' | 'arrange' | 'mix' | 'master';
export const stages: Stage[] = ['prepare', 'arrange', 'mix', 'master'];
export const stageNames: Record<Stage, string> = { prepare: 'Prepare', arrange: 'Arrange', mix: 'Mix', master: 'Master' };

export type EditTool = 'edit_mix' | 'edit_plugins' | 'edit_automation' | 'edit_clips' | 'edit_sections';
export const editTools: EditTool[] = ['edit_mix', 'edit_plugins', 'edit_automation', 'edit_clips', 'edit_sections'];

export const editToolDoes: Record<EditTool, string> = {
  edit_mix: 'Changes levels, panning, routing and sends, and makes buses and returns.',
  edit_plugins: 'Puts effects on tracks, sets them, switches them off or takes them away.',
  edit_automation: 'Draws how a level, a pan, a send or a number of an effect changes over time.',
  edit_clips: 'Changes the clips on tracks: where they sit, what they play, their gain and fades.',
  edit_sections: 'Names the sections of the song, and says which recording of a part plays in each.',
};

type Command = keyof Commands;

/** What a stage may do, tool by tool. A tool with no commands is not offered at all. */
export const allowed: Record<Stage, Partial<Record<EditTool, Command[]>>> = {
  prepare: {
    edit_mix: ['track.setVolume'],
    edit_clips: ['clip.move', 'clip.trim', 'clip.setGain', 'clip.setFades'],
    edit_plugins: ['plugin.insert', 'plugin.setParameters', 'plugin.bypass', 'plugin.remove'],
  },
  arrange: {
    edit_clips: ['clip.add', 'clip.move', 'clip.trim', 'clip.split', 'clip.delete', 'clip.setGain', 'clip.setFades', 'clip.setStretch'],
    // With the clip commands too: a choice and the clip that carries it out belong in one step
    edit_sections: ['section.create', 'section.delete', 'section.choose', 'part.linkVariantSet', 'clip.add', 'clip.delete', 'clip.move', 'clip.trim', 'clip.setFades', 'clip.setStretch'],
  },
  mix: {
    edit_mix: ['track.setVolume', 'track.setPan', 'track.setMute', 'track.create', 'track.update', 'track.routeTo', 'track.setSend', 'track.delete'],
    edit_plugins: ['plugin.insert', 'plugin.setParameters', 'plugin.bypass', 'plugin.reorder', 'plugin.remove'],
    edit_automation: ['automation.setPoints', 'automation.clear'],
    edit_clips: ['clip.setGain', 'clip.setFades'],
  },
  master: {
    edit_mix: ['track.setVolume'],
    edit_plugins: ['plugin.insert', 'plugin.setParameters', 'plugin.bypass', 'plugin.reorder', 'plugin.remove'],
    edit_automation: ['automation.setPoints', 'automation.clear'],
  },
};

/** The bundled effects a stage may put on a track. null: all of them, and the plugins the user allows. */
export const effectsOf: Record<Stage, string[] | null> = {
  // Cleaning up, not shaping: what takes rumble, hum and noise away
  prepare: ['eq', 'gate'],
  arrange: [],
  mix: null,
  master: null,
};

/** The shapes the commands of a tool name, said once in the tool's description. */
export const shapesOf: Record<EditTool, string[]> = {
  edit_mix: [],
  edit_plugins: [],
  edit_automation: ['AutomationTarget', 'AutomationPoint'],
  edit_clips: ['Position', 'Stretch'],
  edit_sections: [],
};

export interface MasterTarget {
  name: string;
  lufs: number;
  ceilingDb: number;
}

export const presets: Record<'streaming' | 'loud' | 'dynamic', MasterTarget> = {
  streaming: { name: 'Streaming', lufs: -14, ceilingDb: -1 },
  loud: { name: 'Loud', lufs: -9, ceilingDb: -1 },
  dynamic: { name: 'Dynamic', lufs: -16, ceilingDb: -1 },
};

export interface Limits {
  /** Edits in one stage, kept or taken back. */
  edits: number;
  /** Answers of the model in one run. */
  turns: number;
  /** Edits towards one goal. */
  roundsPerGoal: number;
}
export const usualLimits: Limits = { edits: 40, turns: 80, roundsPerGoal: 5 };

/** Small moves, unless a reason is given: EQ within this many dB, and this much compression. */
export const smallMoves = { eqDb: 6, compressionDb: 6 } as const;

/** The mix leaves this much room for mastering, in dBTP. */
export const mixHeadroomDb = -3;

//======================================================================================================================
/** The version of the prompts in use. A change to what the model is told is a new folder, so a run can say what it ran on. */
export const promptVersion = 'v1';

const promptFile = (name: string): string => readFileSync(new URL(`../prompts/${promptVersion}/${name}.md`, import.meta.url), 'utf8').replace(/\r\n/g, '\n').trim();

/** What the model is told of itself and its rules, in every stage. */
export function systemPrompt(): string {
  return promptFile('system').replace(/\{\{(\w+)\}\}/g, (whole, name: string) => ({ eqDb: String(smallMoves.eqDb), compressionDb: String(smallMoves.compressionDb) })[name] ?? whole);
}

/** What the user wants done about the arrangement that is there. keep: nothing, and there is no Arrange stage. */
export type Arrangement = 'keep' | 'improve' | 'new';

/** How far a recording may be stretched to fit, either way, as a share of its length. */
export const stretchLimit = 0.08;

const arrangementWords: Record<Arrangement, string> = {
  keep: 'The user wants the arrangement kept as it is.',
  improve: 'The user wants the arrangement that is there improved. Keep what works. You may change sections, swap a variant for a better one, and fill or thin out a section. Do not start again from nothing.',
  new: 'The user wants a new arrangement. Everything that was recorded is material to choose from. What is on the timeline now is only where the import put it: clear what you do not use, and build the song section by section.',
};

/** What a stage is for, with its numbers filled in. */
export function stageInstructions(stage: Stage, limits: Limits, target: MasterTarget, arrangement: Arrangement = 'new'): string {
  const values: Record<string, string> = {
    edits: String(limits.edits),
    rounds: String(limits.roundsPerGoal),
    eqDb: String(smallMoves.eqDb),
    compressionDb: String(smallMoves.compressionDb),
    headroomDb: String(mixHeadroomDb),
    targetName: target.name,
    targetLufs: String(target.lufs),
    ceilingDb: String(target.ceilingDb),
    arrangement: arrangementWords[arrangement],
    stretchPercent: String(Math.round(stretchLimit * 100)),
    stretchLow: (1 - stretchLimit).toFixed(2),
    stretchHigh: (1 + stretchLimit).toFixed(2),
  };
  return promptFile(stage).replace(/\{\{(\w+)\}\}/g, (whole, name: string) => values[name] ?? whole);
}
