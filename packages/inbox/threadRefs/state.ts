/**
 * A thread's state as a chip or card names it (threadRefs/ThreadRef.tsx), in the words the window already uses for a
 * thread drawn small: the starred pills' and pinned rows' (`pinnedState`: Stopped, Holds up N, the open questions, New,
 * Sent, Archived), the status mark's "Done" for a quiet thread (RowStatus.tsx), and "Working" while the thread's own
 * agent is at it: a run the Inbox started (the row's count words: Starting, Working, Cloning), a checklist step in
 * progress (`steps_progress.doing`, only while Grid is on, with how long since its last step changed), the Rex mark the
 * row's agent icon shows, or the agent working with this the thread it moved in last (`agentWorksHere`). What waits on
 * the person always wins over Working. Pure.
 */
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { waitCount } from '../format';
import { pinnedState } from '../pins';
import { rowActionCount } from '../components/RowBadge';
import { relativeTime } from '../relativeTime';
import { inboxWaitingWords } from '@plannotator/core/inbox-waiting';

export type ThreadRefStateKind = 'stop' | 'hold' | 'wait' | 'working' | 'background' | 'new' | 'calm' | 'done' | 'archived';

export interface ThreadRefState {
  kind: ThreadRefStateKind;
  /** The few words a chip shows beside its mark ("2" with the question mark, "Working"), or null for the mark alone. */
  short: string | null;
  /** The state in full: a card's state line, a chip's tooltip and spoken name ("1 question waiting on you"). */
  words: string;
}

const RUN_WORDS = { starting: 'Starting', working: 'Working', cloning: 'Cloning' } as const;

type AgentState = { session: string; continues?: readonly string[]; state: string };

/**
 * Whether the thread's own agent is working on it now, by Grid's rule (grid/gridInput.ts `agentHere`): the agents list
 * says the agent works, and of the threads the window holds this is the one it moved in last (an agent works on one
 * thread at a time). `session`: the row's agent's session (rowParts.ts `slotSession`), for each row.
 */
export function agentWorksHere(row: InboxListRow, rows: Iterable<InboxListRow>, agents: readonly AgentState[], session: (row: InboxListRow) => string | null): boolean {
  const own = session(row);
  if (!own) return false;
  const agent = agents.find((a) => a.session === own || a.continues?.includes(own));
  if (agent?.state !== 'working') return false;
  const sessions = new Set([agent.session, ...(agent.continues ?? [])]);
  const at = (r: InboxListRow) => Date.parse(r.last_agent_at ?? r.last_at) || 0;
  let latest = row;
  for (const other of rows) if (other.thread_id !== row.thread_id && sessions.has(session(other) ?? '') && at(other) > at(latest)) latest = other;
  return latest.thread_id === row.thread_id;
}

export function threadRefState(row: InboxListRow, now: number, agentWorking = false): ThreadRefState {
  const pinned = pinnedState(row);
  if (pinned.kind === 'archived') return { kind: 'archived', short: 'Archived', words: 'Archived' };
  const open = row.questions.open;
  // The list's count says nothing for exactly one question (`waitCount`); here it is said, as a starred pill says it.
  const asked = open > 0 ? waitCount(open, row.questions.actions ?? 0) || (rowActionCount(row) > 0 ? '1 action item' : '1 question') : '';
  if (pinned.kind === 'stop') return { kind: 'stop', short: 'Stopped', words: asked ? `Stopped · ${asked} waiting on you` : 'Stopped' };
  if (pinned.kind === 'hold') return { kind: 'hold', short: pinned.words, words: asked ? `${pinned.words} · ${asked} waiting on you` : pinned.words };
  if (pinned.kind === 'wait') return { kind: 'wait', short: String(open), words: `${asked} waiting on you` };
  if (row.run) return { kind: 'working', short: RUN_WORDS[row.run], words: RUN_WORDS[row.run] };
  // At rest, still waiting on background work it started: the word alone, no Working mark.
  if (row.waiting_on) return { kind: 'background', short: 'Waiting', words: inboxWaitingWords(row.waiting_on, now).long };
  const steps = row.steps_progress;
  if (steps?.doing && pinned.kind !== 'quiet') return { kind: 'working', short: 'Working', words: `Working · ${relativeTime(steps.at, now)}` };
  if (agentWorking && pinned.kind !== 'quiet') return { kind: 'working', short: 'Working', words: 'Working' };
  if (pinned.kind === 'new') return { kind: 'new', short: null, words: 'New' };
  if (row.section === 'quiet') return { kind: 'done', short: 'Done', words: 'Done' };
  // Sent (the agent's turn), or a row in New only for the person's own draft: no mark, the pill's word in full.
  return { kind: 'calm', short: null, words: pinned.words };
}
