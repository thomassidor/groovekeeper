// The AI's work in words: the status line of the agent panel, the four stages of the top bar, and what an edit
// measured. Nothing here touches the page, so that what is said can be tested without a window.
import type { ActionView, AgentView, StageView } from '../../agent-view.ts';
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

/**
 * One line: the stage, its turns, its tokens. On a plan there is no bill, so no money. On an API key there is one,
 * and the line says about what it comes to.
 * null: the AI has not been started on this project, and there is nothing to say of it.
 */
export function statusLine(agent: AgentView): string | null {
  // An AI from outside has begun a stage, and the app's own is not at work
  if (agent.outside.stage && !agent.running) return ['An AI from outside', agent.outside.stage].join(dot);
  if (!agent.open || !agent.started) return null;
  const stage = currentStage(agent);
  if (!stage) {
    const worked = agent.stages.filter((one) => one.status === 'done');
    return ['Done', count(worked.reduce((sum, one) => sum + one.turns, 0), 'turn'), used({ tokens: worked.reduce((sum, one) => sum + one.tokens, 0), costUsd: worked.some((one) => one.costUsd !== null) ? worked.reduce((sum, one) => sum + (one.costUsd ?? 0), 0) : null })].join(dot);
  }
  switch (stage.status) {
    case 'running':
      return [stage.name, `turn ${Math.max(1, agent.turn)} of ${agent.limits.turns}`, used(stage)].join(dot);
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

const number = (value: number | null): string => (value === null ? 'not measured' : value.toFixed(2).replace('-', minus));

/** What an edit of the AI's measured: its goal, and the number before and after. */
export function measuredLine(action: ActionView): string {
  const goal = action.goal.charAt(0).toUpperCase() + action.goal.slice(1);
  return `${goal}: ${number(action.before)} before, ${number(action.after)} after${action.outcome === 'reverted' ? '. Worse, so it was taken back.' : ''}`;
}

/** What the input asks for, by where the work stands. null: there is nothing to write to. */
export function inputAsks(agent: AgentView): string | null {
  const stage = currentStage(agent);
  if (!agent.open || !agent.started) return null;
  if (!stage) return 'Say what to change';
  switch (stage.status) {
    case 'running':
      return 'Say something to the AI while it works';
    case 'waiting':
      return `Say what to change, or approve the ${stageNoun[stage.stage]}`;
    case 'question':
      return 'Answer the question';
    case 'paused':
      return 'Say what to do next, or resume';
    default:
      return lastDone(agent) ? `Say what to change in the ${stageNoun[lastDone(agent)!.stage]}` : null;
  }
}
