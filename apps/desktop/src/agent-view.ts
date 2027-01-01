// What the window is told of the AI's work on the open project, and what the user can ask of it. The main process
// keeps it (agent-host.ts). Only types are in here, so that the page takes nothing that reads the disk.

export type StageName = 'prepare' | 'arrange' | 'mix' | 'master';

export interface StageView {
  stage: StageName;
  /** "Prepare", "Mix". */
  name: string;
  /**
   * todo: not begun. running: the AI is at work. waiting: finished, yours to approve. question: the AI asked you
   * something. paused: stopped part-way. done: finished and approved. skipped: left out.
   */
  status: 'todo' | 'running' | 'waiting' | 'question' | 'paused' | 'done' | 'skipped';
  /** Edits that reached the project, and how many of them were kept. */
  edits: number;
  kept: number;
  turns: number;
  tokens: number;
  /** Dollars at list prices for its runs on an API key; null when it ran on a plan. */
  costUsd: number | null;
  /** Why it is paused: "stopped", "usage_limit", "limit", "not_ready" or "failed". */
  pausedWhy: string | null;
  pausedMessage: string | null;
  /** The checkpoint the stage began from: what "before" is when its work is compared. null: there is none yet. */
  fromCheckpointId: string | null;
  /** The checks the app made when the stage finished, each in a line. */
  checks: Array<{ ok: boolean; must: boolean; words: string }>;
}

/** An edit of the AI's, by the project revision it made: the log's line for it has the same. */
export interface ActionView {
  step: number;
  stage: StageName;
  goal: string;
  before: number | null;
  after: number | null;
  outcome: 'kept' | 'reverted';
}

export interface ChatView {
  from: 'user' | 'agent' | 'app';
  kind: 'words' | 'summary' | 'question' | 'paused' | 'note';
  words: string;
  stage: StageName | null;
  /** When, as an ISO date. */
  at: string;
  needsEar: string[];
  problems: Array<{ what: string; fixed: boolean; todo: string | null }>;
  options: string[];
}

/** One move at a change of section, which the user keeps or drops. */
export interface MomentView {
  id: string;
  sectionId: string;
  /** "Chorus 1", and the bar it begins at. */
  sectionName: string;
  bar: number;
  /** What it does, in a sentence. */
  words: string;
  /** Why the AI chose it. */
  why: string;
  state: 'proposed' | 'kept' | 'dropped';
  /** The step in loudness into the section, in LU, before the move and with it. */
  stepBefore: number | null;
  stepAfter: number | null;
  /** The project's revision after the step that put it in. */
  revision: number;
  at: string;
}

export interface ClaudeView {
  /** unknown: not looked yet. ready: installed and signed in. signed-out, missing: what `hint` says to do next. */
  state: 'unknown' | 'checking' | 'ready' | 'signed-out' | 'missing';
  /** Who is signed in, as Claude Code says it. */
  who: string | null;
  hint: string | null;
}

export interface TargetView {
  name: string;
  lufs: number;
  ceilingDb: number;
}

export interface AgentView {
  /** false: no project is open, and there is nothing to work on. */
  open: boolean;
  started: boolean;
  mode: 'staged' | 'finish';
  /** What is done about the arrangement that is there. keep: there is no Arrange stage. */
  arrangement: 'keep' | 'improve' | 'new';
  /** Arrange: how much the AI may add beyond putting the song in order. none with the arrangement kept. */
  flair: 'none' | 'little' | 'plenty';
  /** false: the Arrange stage or a later one has begun, and the choice stands. */
  arrangementOpen: boolean;
  /** The moves at the changes of section, in the order they were made. */
  moments: MomentView[];
  /** true: another move can be asked for. Arrange waits for the user's word, and nothing runs. */
  momentsOpen: boolean;
  /** The section at whose change another move is being tried. */
  tryingAt: string | null;
  target: TargetView;
  /** What a master can be made for. */
  targets: TargetView[];
  limits: { edits: number; turns: number };
  stages: StageView[];
  running: StageName | null;
  /** The edit that is changing the project this moment, and what it touches. */
  working: { reason: string; goal: string; trackIds: string[]; pluginIds: string[]; clipIds: string[] } | null;
  /** Since when the AI has been thinking, or a tool working: an ISO date. */
  since: string | null;
  /** The AI's answers in the run under way. */
  turn: number;
  chat: ChatView[];
  actions: ActionView[];
  claude: ClaudeView;
  /** true: the AI is a script, as in the app's own tests. */
  scripted: boolean;
  /** What the AI runs on. The key itself is never part of this. held: why a start did not begin. */
  runsOn: { use: 'claude-code' | 'api'; model: ModelName; effort: EffortName; hasKey: boolean; canKeep: boolean; held: string | null };
  /** The door for an AI from outside (MCP). The token is never part of this: it is in the file only. */
  outside: { on: boolean; address: string | null; file: string | null; stage: string | null };
  /** The user's sample folder. The sounds themselves are asked for apart (`samples` on the bridge): there can be thousands. */
  sounds: SoundsView;
}

export const SOUND_KINDS = ['riser', 'downer', 'impact', 'sweep', 'other'] as const;
export type SoundKind = (typeof SOUND_KINDS)[number];

export interface SoundsView {
  /** Where the folder is, for the user to read. null: none is chosen. */
  folder: string | null;
  /** A scan is under way: how many of its sounds are measured. */
  scanning: { done: number; of: number } | null;
  /** When the last scan ended, as an ISO date. */
  scannedAt: string | null;
  /** How many sounds there are of each kind. */
  counts: Record<SoundKind, number>;
  /** Files that could not be read as sound, and whether the folder holds more than a scan takes. */
  unread: number;
  more: boolean;
  /** Goes up whenever the list of sounds changes: the page asks for the list again. */
  version: number;
}

/** One sound of the folder, as the settings page lists it. */
export interface SoundRow {
  id: string;
  name: string;
  /** The folder inside the sample folder it is in, or "" at the top. */
  inside: string;
  kind: SoundKind;
  seconds: number;
  key: string | null;
  /** true: the user said what it is. */
  byUser: boolean;
}

/** The Claude models a run can be given, by the short names Claude Code and KeeperKit take. */
export const MODELS = ['fable', 'opus', 'sonnet', 'haiku'] as const;
export type ModelName = (typeof MODELS)[number];
/** How hard the model thinks about each step. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type EffortName = (typeof EFFORTS)[number];

export type AgentAction =
  | { do: 'start' }
  | { do: 'approve' }
  | { do: 'stop' }
  | { do: 'resume' }
  | { do: 'say'; words: string }
  | { do: 'back'; stage: StageName }
  | { do: 'moment'; id: string; what: 'keep' | 'drop' | 'back' | 'another'; word?: string }
  | { do: 'outside'; on: boolean }
  | { do: 'runs-on'; use: 'claude-code' | 'api' }
  | { do: 'model'; model: ModelName }
  | { do: 'effort'; effort: EffortName }
  | { do: 'limits'; edits?: number; turns?: number }
  | { do: 'api-key'; key: string }
  | { do: 'api-key-clear' }
  | { do: 'configure'; mode?: 'staged' | 'finish'; arrangement?: 'keep' | 'improve' | 'new'; flair?: 'none' | 'little' | 'plenty'; target?: string; lufs?: number; ceilingDb?: number }
  | { do: 'check-claude' }
  | { do: 'sounds-folder' }
  | { do: 'sounds-scan' }
  | { do: 'sounds-stop' }
  | { do: 'sounds-forget' }
  | { do: 'sound-kind'; id: string; kind: SoundKind };
