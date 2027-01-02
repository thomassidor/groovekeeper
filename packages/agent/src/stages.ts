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
export const promptVersion = 'v3';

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

/**
 * How much the AI may add to the song beyond putting it in order. none: hands off. The user picks it in the brief.
 */
export type Flair = 'none' | 'little' | 'plenty';
export const flairs: Flair[] = ['none', 'little', 'plenty'];
export const flairNames: Record<Flair, string> = { none: 'None', little: 'A little', plenty: 'Plenty' };

/** Where the pick starts: a little, and none where the user keeps the arrangement. */
export const flairFor = (arrangement: Arrangement): Flair => (arrangement === 'keep' ? 'none' : 'little');

/** In how many things a section that comes back may differ from the time before. */
export const repeatChanges: Record<Flair, number> = { none: 0, little: 1, plenty: 2 };

/** The moments: what the model is told of them, in Arrange whole and where only they are its work. */
const momentWords: Record<Flair, string> = {
  none: '',
  little:
    'Moments: once the sections stand, call `get_moments`. At up to three changes of section, the ones where the song changes most, make one move with `add_moment`: into a louder section a drop_out, a fill, a stutter, a glitch, a throw, a swell, a filter that opens or a lift; into a quieter one a tail or a filter that closes, so that the loud section does not just stop. Where a part has a second recording that is used nowhere in a section that should be the widest of the song, a double lays it beside the first. Where the song has nothing of its own to lead into a change, the move `made` has the app make a riser, a downer, a sub drop or an impact: the song\'s own material first. A change that works as it is needs none. A moment has to be heard: `add_moment` says what it measured of the move, and refuses one that would change nothing that is heard (a filter on a bass line). Make it of a track that is in front where the song changes. The user keeps or drops each moment afterwards.',
  plenty:
    'Moments: once the sections stand, call `get_moments`. At each change of section where a move helps, make one with `add_moment`: into a louder section a drop_out, a fill, a stutter, a glitch, a throw, a swell, a filter that opens or a lift; into a quieter one a tail or a filter that closes, so that the loud section does not just stop. Where a part has a second recording that is used nowhere in a section that should be the widest of the song, a double lays it beside the first. At the one or two biggest changes of the song, into its fullest section or out of a breakdown, the move `made` has the app make a riser, a downer, a sub drop or an impact: a sound of its own is heard where a copy of the song\'s own tracks is not. Elsewhere the song\'s own material first. Not the same move twice in a row, and a change that works as it is needs none. A moment has to be heard: `add_moment` says what it measured of the move, and refuses one that would change nothing that is heard (a filter on a bass line). Make it of a track that is in front where the song changes. The user keeps or drops each moment afterwards.',
};

const flairWords: Record<Flair, string> = {
  none: 'Flair: none. The user wants nothing added for its own sake. Keep to the goals above: a section that comes back may play just what it played before.',
  little: [
    'Flair: a little. The user wants the song to move, with a light hand. On top of the goals above:',
    '- A section that comes back differs from the time before in one thing, and only one: a part left out or held back so that it enters some bars in, or one variant swapped, or one part more. The check names each repeat that plays just what the time before played.',
    '- A way in and a way out: if the song begins or ends at its fullest, make its first or last 4 or 8 bars a section of their own with fewer parts, entering or leaving one after another. Use what is there. Do not make the song longer than its material carries.',
    `- ${momentWords.little}`,
  ].join('\n'),
  plenty: [
    'Flair: plenty. The user wants the song to move and surprise. On top of the goals above:',
    '- A section that comes back differs from the time before in one or two things: a part left out or held back so that it enters some bars in, a variant swapped, a part more. The check names each repeat that plays just what the time before played.',
    '- A way in and a way out: if the song begins or ends at its fullest, make its first or last 4 or 8 bars a section of their own with fewer parts, entering or leaving one after another.',
    '- A breakdown: if the song has no quiet section before its last full one, build one of 4 or 8 bars there with one or two parts only.',
    `- ${momentWords.plenty}`,
    'Use what is there. Do not make the song longer than its material carries.',
  ].join('\n'),
};

/** What a stage is for, with its numbers filled in. */
export function stageInstructions(stage: Stage, limits: Limits, target: MasterTarget, arrangement: Arrangement = 'new', flair: Flair = 'none', momentsOnly = false): string {
  // The arrangement is kept and there is flair: Arrange adds the moments and touches nothing else
  const only = stage === 'arrange' && momentsOnly && flair !== 'none';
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
    flair: only ? `Flair: ${flair === 'little' ? 'a little' : 'plenty'}. ${momentWords[flair]}` : flairWords[flair],
    stretchPercent: String(Math.round(stretchLimit * 100)),
    stretchLow: (1 - stretchLimit).toFixed(2),
    stretchHigh: (1 + stretchLimit).toFixed(2),
  };
  return promptFile(only ? 'moments' : stage).replace(/\{\{(\w+)\}\}/g, (whole, name: string) => values[name] ?? whole);
}
