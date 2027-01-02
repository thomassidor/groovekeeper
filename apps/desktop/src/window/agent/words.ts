// The AI's work in words: the status line of the agent panel, the four stages of the top bar, and what an edit
// measured. Nothing here touches the page, so that what is said can be tested without a window.
import type { ActionView, AgentView, MomentView, StageView } from '../../agent-view.ts';
import { count } from '../words.ts';

/** A stage as the top bar draws it (the design's `Stage`, said here so that these words need no page to be read). */
export interface Stage {
  name: string;
  state: 'now' | 'waiting' | 'kept' | 'paused' | 'failed' | 'todo';
  note: string;
}

const dot = ' \u00b7 ';
const minus = '\u2212';

const many = (amount: number): string => amount.toLocaleString('en-US');
const tokens = (amount: number): string => `${many(amount)} tokens`;
/** Money, only where there is a bill: a run on an API key. Worked out from list prices, so "about". */
export const cost = (usd: number): string => `about $${usd.toFixed(2)}`;
/** What a stage used: its tokens, and what they cost when it ran on an API key. */
const used = (one: { tokens: number; costUsd: number | null }): string => (one.costUsd === null ? tokens(one.tokens) : [tokens(one.tokens), cost(one.costUsd)].join(dot));

/** What a stage makes, for "approve the mix" and "resume the master". */
export const stageNoun: Record<StageView['stage'], string> = { prepare: 'preparation', arrange: 'arrangement', mix: 'mix', master: 'master' };

/** The stage that is being worked on or comes next. null: every stage is done. */
export function currentStage(agent: AgentView): StageView | null {
  return agent.stages.find((one) => one.status !== 'done' && one.status !== 'skipped') ?? null;
}

/** The stage that was finished last. */
function lastDone(agent: AgentView): StageView | null {
  return agent.stages.findLast((one) => one.status === 'done') ?? null;
}

/** The stage that an approval of `stage` sets to work at once: the first later one that is not left out. null: it is the last. */
export function nextStage(agent: AgentView, stage: StageView): StageView | null {
  return agent.stages.slice(agent.stages.indexOf(stage) + 1).find((one) => one.status !== 'skipped' && one.status !== 'done') ?? null;
}

/**
 * Where the work stands and what the user can do now, in one line: what stands on top of the AI's panel, over the
 * one button for it.
 */
export function nowLine(agent: AgentView, now: { hasBrief: boolean; stopping?: boolean }): string {
  const stage = currentStage(agent);
  if (!stage) return 'Every stage is done. Listen, then export.';
  switch (stage.status) {
    case 'running':
      return now.stopping ? `${stage.name} stops after the edit under way.` : `${stage.name} is under way. Its edits are listed as they are made.`;
    case 'waiting': {
      const open = stage.stage === 'arrange' ? agent.moments.filter((one) => one.state === 'proposed').length : 0;
      return open ? `${stage.name} is done. Listen, keep or drop ${open === 1 ? 'the moment' : 'each moment'}, then approve.` : `${stage.name} is done. Listen, then approve.`;
    }
    case 'question':
      return `${stage.name} has a question for you. Answer it below.`;
    case 'paused':
      if (stage.pausedWhy === 'usage_limit') return `${stage.name} is paused: your Claude plan reached its limit.`;
      if (stage.pausedWhy === 'limit') return `${stage.name} is paused: it used the edits or turns it may.`;
      if (stage.pausedWhy === 'failed' || stage.pausedWhy === 'not_ready') return `${stage.name} stopped. Why is said below.`;
      return `${stage.name} is paused. Listen to what is done so far, then resume.`;
    default: {
      if (!agent.started) return now.hasBrief ? 'The brief is written. Start when you are ready.' : 'Listen to what came in. Mark tracks the AI should leave alone. Then write the brief.';
      const before = lastDone(agent);
      return before ? `${before.name} is approved. ${stage.name} is next.` : `${stage.name} is next.`;
    }
  }
}

/** What a finished stage came to, for its one line: "23 edits kept, 1 reverted", "4 edits kept, 2 moments". */
export function foldWords(kept: number, reverted: number, moments = 0): string {
  const edits = kept + reverted === 0 ? 'no edits' : `${kept} ${kept === 1 ? 'edit' : 'edits'} kept`;
  return [edits, reverted ? `${reverted} reverted` : '', moments ? `${moments} ${moments === 1 ? 'moment' : 'moments'}` : ''].filter((one) => one).join(', ');
}

/** What the button that approves a stage says: what it sets going, where it sets something going. */
export function approveWords(agent: AgentView, stage: StageView): string {
  const next = nextStage(agent, stage);
  return next ? `Approve, start ${next.name}` : `Approve ${stageNoun[stage.stage]}`;
}

/** A time that is counted up: "0:07", "12:40". */
const clock = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

/** What the status line is told of the moment, which the AI's own state does not say. */
export interface Moment {
  /** The time now. With it, a run under way says how long the AI has been thinking, or an edit been going. */
  nowMs?: number;
  /** Stop was pressed, and the run has not ended yet. */
  stopping?: boolean;
}

/**
 * One line: the stage, its turns, its tokens. On a plan there is no bill, so no money. On an API key there is one,
 * and the line says about what it comes to.
 * null: the AI has not been started on this project, and there is nothing to say of it.
 */
export function statusLine(agent: AgentView, moment: Moment = {}): string | null {
  // An AI from outside has begun a stage, and the app's own is not at work
  if (agent.outside.stage && !agent.running) return ['An AI from outside', agent.outside.stage].join(dot);
  if (!agent.open || !agent.started) return null;
  const stage = currentStage(agent);
  if (!stage) {
    const worked = agent.stages.filter((one) => one.status === 'done');
    return ['Done', count(worked.reduce((sum, one) => sum + one.turns, 0), 'turn'), used({ tokens: worked.reduce((sum, one) => sum + one.tokens, 0), costUsd: worked.some((one) => one.costUsd !== null) ? worked.reduce((sum, one) => sum + (one.costUsd ?? 0), 0) : null })].join(dot);
  }
  switch (stage.status) {
    case 'running': {
      // An edit that is being made is seen through before the run stops
      if (moment.stopping) return [stage.name, agent.working ? 'stops after this edit' : 'stopping', used(stage)].join(dot);
      // How long the AI has been at what it is at: a long thought is told from a run that hangs by a time that moves
      const since = moment.nowMs !== undefined && agent.since ? Date.parse(agent.since) : NaN;
      const going = Number.isFinite(since) ? [`${agent.working ? 'editing' : 'thinking'} ${clock(moment.nowMs! - since)}`] : [];
      return [stage.name, `turn ${Math.max(1, agent.turn)} of ${agent.limits.turns}`, used(stage), ...going].join(dot);
    }
    case 'waiting':
      return [stage.name, `finished in ${count(stage.turns, 'turn')}`, used(stage)].join(dot);
    case 'question':
      return [stage.name, 'asks you something', used(stage)].join(dot);
    case 'paused':
      return [stage.name, `paused at edit ${stage.edits} of ${agent.limits.edits}`, used(stage)].join(dot);
    default: {
      const before = lastDone(agent);
      return before ? ['Ready', `${before.name} took ${count(before.turns, 'turn')}`, used(before)].join(dot) : 'Ready';
    }
  }
}

/** The four stages as the top bar shows them. */
export function stagesFor(agent: AgentView | null): Stage[] {
  // Until the AI has been set to work, nothing is said of any stage but that it is to come
  if (!agent?.open) return ['Prepare', 'Arrange', 'Mix', 'Master'].map((name) => ({ name, state: 'todo', note: 'to come' }));
  if (!agent.started) return agent.stages.map((one) => ({ name: one.name, state: 'todo', note: 'to come' }));
  const next = currentStage(agent)?.stage;
  return agent.stages.map((one): Stage => {
    switch (one.status) {
      case 'running':
        return { name: one.name, state: 'now', note: `edit ${one.edits + (agent.working ? 1 : 0)} of ${agent.limits.edits}` };
      case 'waiting':
        return { name: one.name, state: 'waiting', note: 'your turn' };
      case 'question':
        return { name: one.name, state: 'waiting', note: 'asks you' };
      case 'paused':
        return { name: one.name, state: one.pausedWhy === 'failed' || one.pausedWhy === 'not_ready' ? 'failed' : 'paused', note: one.pausedWhy === 'usage_limit' ? 'plan limit' : one.pausedWhy === 'stopped' || one.pausedWhy === 'limit' ? `paused at edit ${one.edits}` : 'stopped' };
      case 'done':
        return { name: one.name, state: 'kept', note: 'kept' };
      case 'skipped':
        return { name: one.name, state: 'kept', note: 'kept as it was' };
      default:
        return { name: one.name, state: 'todo', note: one.stage === next ? 'next' : 'to come' };
    }
  });
}

// One decimal, as every level and loudness in the window has. What is counted from 0 to 1 (how much one track
// covers another, how alike left and right are) would say nothing in one: it keeps two. A count has none.
const number = (value: number | null, goal: string): string => {
  if (value === null) return 'not measured';
  const shown = value.toFixed(/covered by|correlation/.test(goal) ? 2 : /^how many/.test(goal) ? 0 : 1);
  // (What rounds to nothing has no sign)
  return Number(shown) === 0 ? shown.replace('-', '') : shown.replace('-', minus);
};

/**
 * A sentence with levels in it, as the window shows it: each level with one decimal and a real minus sign, as every
 * other level in the window has. The checks of a stage come with two decimals and a hyphen, which is how the AI
 * reads them: what the AI is told is not touched, only what is shown here.
 */
export function levelsShown(words: string): string {
  return words.replace(/(?<![\w.\u2212-])-?\d+(?:\.\d+)?(?= (?:dBTP|dB|LUFS|LU)\b)/g, (level) => {
    const shown = Number(level).toFixed(1);
    return Number(shown) === 0 ? '0.0' : shown.replace('-', minus);
  });
}

/** What an edit of the AI's measured: its goal, and the number before and after. */
export function measuredLine(action: ActionView): string {
  const goal = action.goal.charAt(0).toUpperCase() + action.goal.slice(1);
  return `${goal}: ${number(action.before, action.goal)} before, ${number(action.after, action.goal)} after${action.outcome === 'reverted' ? '. Worse, so it was reverted.' : ''}`;
}

const lu = (step: number | null): string => {
  if (step === null) return 'not measured';
  // The sign of what is shown: a step that rounds to nothing is "0.0 LU", neither up nor down
  const shown = Number(step.toFixed(1));
  return `${shown > 0 ? '+' : shown < 0 ? '\u2212' : ''}${Math.abs(shown).toFixed(1)} LU`;
};

/** Where a moment is: the section it leads into, and that section's bar. */
export const momentWhere = (moment: Pick<MomentView, 'sectionName' | 'bar'>): string => `Into ${moment.sectionName} \u00b7 bar ${moment.bar}`;

/** What a moment does, and why the AI chose it. */
export const momentWords = (moment: Pick<MomentView, 'words' | 'why'>): string => `${moment.words} ${moment.why}`.trim();

/** What a moment measured: the step in loudness into its section, before it and with it. null: it could not be measured. */
export function momentMeasured(moment: Pick<MomentView, 'stepBefore' | 'stepAfter'>): string | null {
  if (moment.stepBefore === null && moment.stepAfter === null) return null;
  return `Step into the section: ${lu(moment.stepBefore)} before, ${lu(moment.stepAfter)} with it`;
}

/** What stands on the card while another move is tried in place of one: "Another move, in place of the drop-out." */
export const momentTrying = (dropped: Pick<MomentView, 'words'> | null): string => (dropped ? `Another move, in place of the ${dropped.words.split(':')[0]!.toLowerCase()}.` : 'Another move.');

/** What the input asks for, by where the work stands. null: there is nothing to write to. */
export function inputAsks(agent: AgentView): string | null {
  const stage = currentStage(agent);
  if (!agent.open || !agent.started) return null;
  // Short: the panel is narrow, and the buttons under it say what else can be done
  if (!stage) return 'Say what to change';
  switch (stage.status) {
    case 'running':
      return 'Say something to the AI';
    case 'waiting':
      return 'Say what to change';
    case 'question':
      return 'Answer the question';
    case 'paused':
      return 'Say what to do next';
    default:
      return lastDone(agent) ? `Say what to change in the ${stageNoun[lastDone(agent)!.stage]}` : null;
  }
}

// What the AI wrote at the end of a stage, as it is read fastest: its points as a list. It is asked to write
// them as lines that begin with "- ". Words that came as one long paragraph (from before it was asked to, or from
// a model that did not) are taken apart at their sentences, since a wall of words in a narrow panel is not read.
export function pointsOf(words: string): Array<{ list: boolean; lines: string[] }> {
  const blocks: Array<{ list: boolean; lines: string[] }> = [];
  for (const raw of words.split('\n')) {
    const line = raw.trim();
    if (!line) {
      blocks.push({ list: false, lines: [] });
      continue;
    }
    const point = /^(?:[-*\u2022\u2013]|\d+[.)])\s+(.*)$/.exec(line);
    const last = blocks[blocks.length - 1];
    if (point) {
      if (last?.list) last.lines.push(point[1]!);
      else blocks.push({ list: true, lines: [point[1]!] });
    } else if (last && !last.list && last.lines.length > 0) last.lines[0] += ` ${line}`;
    else if (last && !last.list) last.lines.push(line);
    else blocks.push({ list: false, lines: [line] });
  }
  return blocks
    .filter((block) => block.lines.length > 0)
    .map((block) => {
      const sentences = block.list ? [] : block.lines[0]!.split(/(?<=[.!?])\s+(?=[A-Z"\u201c(])/);
      return !block.list && block.lines[0]!.length > 220 && sentences.length > 2 ? { list: true, lines: sentences } : block;
    });
}
