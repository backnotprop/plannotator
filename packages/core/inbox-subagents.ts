import { readInboxRunSteps, type InboxRunSteps } from './inbox-run-steps';
import type { InboxStep } from './inbox-steps';

/**
 * A Claude Code session's subagents as a window reads them (docs/agent-guides/inbox-subagents.md).
 * `paused`: not finished, and nothing runs it now (its session is away, or came back without it).
 */
export type InboxSubagentViewState = 'working' | 'waiting' | 'paused' | 'done' | 'failed' | 'stopped';

export interface InboxSubagentView {
  /** `<its session>.<its id>`: one address for this subagent, and its steps' `launch_id`. */
  key: string;
  /** The owner’s separate reply draft. Older Inboxes only offer an in-place view. */
  draft_id?: string;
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
  doing?: { label: string; detail?: string; /** When that step began, on this Inbox's clock. */ at?: number };
  steps: number;
  /** Its own checklist's progress. */
  checklist?: { done: number; total: number; doing: string | null };
  /** The oldest message of its with a question still open: it waits on the person. */
  asked?: string;
  /**
   * What can be done with it now: `tell` it something (a reply in its thread with its key as `subagent`), `stop` it
   * (`POST …/subagents/stop`). Absent: nothing (its session's Claude Code or plugin is older).
   */
  can?: ('tell' | 'stop')[];
}

/** A message a subagent wrote in the thread: its first words, its questions still open, its files. */
export interface InboxSubagentSent {
  message_id: string;
  at: string;
  words: string;
  open?: number;
  files?: number;
}

/** What a subagent made of its own in the thread. */
export interface InboxSubagentWork {
  checklist: InboxStep[];
  /** Oldest first. */
  sent: InboxSubagentSent[];
  /** What it handed back to the one that started it, once it ended. */
  report?: string;
}

export interface InboxThreadSubagents {
  subagents: InboxSubagentView[];
  /** How many more finished here: read with `every`. */
  more_finished: number;
  /** The steps of the one asked for (`open`), or null. */
  open: InboxRunSteps | null;
  /** What that one made of its own here, or null. */
  work: InboxSubagentWork | null;
  /** This Inbox's clock at the answer (ms): a phone's or another computer's may be off. */
  now: number;
}

// Scoped to the worker, never a second message id. Ordinary draft ids are unchanged.
export function replyDraftThread(id: string): string {
  return /^(msg_[0-9A-HJKMNP-TV-Z]{26})_sub_[0-9a-f]{32}$/.exec(id)?.[1] ?? id;
}

export const INBOX_SUBAGENT_STATES: readonly InboxSubagentViewState[] = ['working', 'waiting', 'paused', 'done', 'failed', 'stopped'];
const STATES: readonly string[] = INBOX_SUBAGENT_STATES;

export const inboxSubagentUnfinished = (state: InboxSubagentViewState): boolean => state === 'working' || state === 'waiting' || state === 'paused';

export function readInboxThreadSubagents(data: unknown): InboxThreadSubagents {
  const value = (data && typeof data === 'object' ? data : {}) as { subagents?: unknown; more_finished?: unknown; open?: unknown; work?: unknown; now?: unknown };
  const subagents = (Array.isArray(value.subagents) ? value.subagents : []).filter(
    (one): one is InboxSubagentView =>
      !!one && typeof one.key === 'string' && typeof one.name === 'string' && typeof one.started_at === 'number' && typeof one.steps === 'number' && STATES.includes(one.state),
  );
  const work = value.work as InboxSubagentWork | null | undefined;
  return { subagents, more_finished: typeof value.more_finished === 'number' ? value.more_finished : 0, open: readInboxRunSteps(value.open), work: work && Array.isArray(work.checklist) && Array.isArray(work.sent) ? work : null, now: typeof value.now === 'number' ? value.now : Date.now() };
}
