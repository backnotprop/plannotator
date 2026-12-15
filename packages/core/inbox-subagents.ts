import { readInboxRunSteps, type InboxRunSteps } from './inbox-run-steps';

/**
 * A Claude Code session's subagents as a window reads them (docs/agent-guides/inbox-subagents.md).
 * `paused`: not finished, and nothing runs it now (its session is away, or came back without it).
 */
export type InboxSubagentViewState = 'working' | 'waiting' | 'paused' | 'done' | 'failed' | 'stopped';

export interface InboxSubagentView {
  /** `<its session>.<its id>`: one address for this subagent, and its steps' `launch_id`. */
  key: string;
  session: string;
  id: string;
  name: string;
  type?: string;
  state: InboxSubagentViewState;
  /** The key of the subagent that started it; absent when its session did. */
  parent?: string;
  started_at: number;
  ended_at?: number;
  /** What it does now, or did last. */
  doing?: { label: string; detail?: string };
  steps: number;
}

export interface InboxThreadSubagents {
  subagents: InboxSubagentView[];
  /** How many more finished here: counted, no longer kept. */
  more_finished: number;
  /** The steps of the one asked for (`open`), or null. */
  open: InboxRunSteps | null;
  /** This Inbox's clock at the answer (ms): a phone's or another computer's may be off. */
  now: number;
}

export const INBOX_SUBAGENT_STATES: readonly InboxSubagentViewState[] = ['working', 'waiting', 'paused', 'done', 'failed', 'stopped'];
const STATES: readonly string[] = INBOX_SUBAGENT_STATES;

export const inboxSubagentUnfinished = (state: InboxSubagentViewState): boolean => state === 'working' || state === 'waiting' || state === 'paused';

export function readInboxThreadSubagents(data: unknown): InboxThreadSubagents {
  const value = (data && typeof data === 'object' ? data : {}) as { subagents?: unknown; more_finished?: unknown; open?: unknown; now?: unknown };
  const subagents = (Array.isArray(value.subagents) ? value.subagents : []).filter(
    (one): one is InboxSubagentView =>
      !!one && typeof one.key === 'string' && typeof one.name === 'string' && typeof one.started_at === 'number' && typeof one.steps === 'number' && STATES.includes(one.state),
  );
  return { subagents, more_finished: typeof value.more_finished === 'number' ? value.more_finished : 0, open: readInboxRunSteps(value.open), now: typeof value.now === 'number' ? value.now : Date.now() };
}
