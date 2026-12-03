/**
 * What a Threads row's peek shows (docs/agent-guides/inbox-coordinator.md; the owner's pick "One quiet fill"): the steps
 * still to do and the last two things that happened. Pure: no DOM, no fetch. Only what the window already keeps:
 * - steps: the thread's own lists (`GET threads/:id/steps`), read when the peek opens;
 * - events: the coordinator's activity lines for the thread, its own entry for the thread (when it started or took
 *   it on), and what the thread's row carries (the agent's last message, the person's reply when it is the last
 *   message, a PR put on the thread and a PR seen merged, each with its time). Nothing else is made up.
 */
import type { InboxStep, InboxStepsWire } from '@plannotator/core/inbox-types';
import type { InboxCoordinatorActivity, InboxCoordinatorThread } from '../../shared/inbox/coordinator-types';
import type { GridThreadIn } from '../../shared/inbox/grid';
import { shownStepLists } from '../steps/model';

/** Who did it, drawn as a small mark: the thread's agent, the coordinator, the person, or (for a PR, whose author the Inbox does not keep) the PR's own mark. */
export type PeekWho = { kind: 'agent'; host: string | null } | { kind: 'coordinator' } | { kind: 'person' } | { kind: 'pr'; state: 'open' | 'draft' | 'merged' };

export interface PeekEvent {
  key: string;
  who: PeekWho;
  text: string;
  at: string;
}

/** How many things that happened a peek shows. */
export const PEEK_EVENTS = 2;

const STEP_ORDER = ['doing', 'waiting', 'todo'] as const;

/** The steps still to do, from the newest list (the one the row's count reads): doing, then waiting, then todo. Done and dropped ones are not drawn. */
export function peekSteps(lists: readonly InboxStepsWire[]): { steps: InboxStep[]; presence: InboxStepsWire['presence'] | null } {
  const list = shownStepLists(lists)[0];
  if (!list) return { steps: [], presence: null };
  return { steps: STEP_ORDER.flatMap((status) => list.steps.filter((step) => step.status === status)), presence: list.presence };
}

const valid = (at: string | null | undefined): at is string => !!at && Number.isFinite(Date.parse(at));

/**
 * Every event known for one held thread, newest last, then the last `PEEK_EVENTS`. `skip`: words already on the row (its
 * status line, its second line), so the peek never repeats them.
 */
export function peekEvents(
  thread: Pick<GridThreadIn, 'id' | 'agent' | 'last_agent_at' | 'sent' | 'pulls'>,
  entry: Pick<InboxCoordinatorThread, 'how' | 'added_at'>,
  activity: readonly InboxCoordinatorActivity[],
  skip: readonly (string | null | undefined)[] = [],
): PeekEvent[] {
  const out: PeekEvent[] = [];
  const shown = new Set(skip.filter(Boolean));
  const mine = activity.filter((a) => a.thread_id === thread.id);
  mine.forEach((a, i) => {
    if (!shown.has(a.text)) out.push({ key: `act-${i}`, who: { kind: 'coordinator' }, text: a.text, at: a.at });
  });
  // Its own entry, unless an activity line already says it.
  if (!mine.some((a) => a.kind === 'started' || a.kind === 'adopted')) out.push({ key: 'added', who: { kind: 'coordinator' }, text: entry.how === 'started' ? 'Started it' : 'Took it on', at: entry.added_at });
  if (thread.last_agent_at) out.push({ key: 'agent', who: { kind: 'agent', host: thread.agent?.host ?? null }, text: 'Last message', at: thread.last_agent_at });
  if (thread.sent) out.push({ key: 'sent', who: { kind: 'person' }, text: 'You replied', at: thread.sent.at });
  for (const pull of thread.pulls) {
    const name = pull.label ? `PR ${pull.label}` : 'PR';
    if (pull.added_at) out.push({ key: `pr-${pull.key}`, who: { kind: 'pr', state: pull.state === 'draft' ? 'draft' : 'open' }, text: `${name} added`, at: pull.added_at });
    if (pull.state === 'merged' && pull.read_at) out.push({ key: `merged-${pull.key}`, who: { kind: 'pr', state: 'merged' }, text: `${name} merged`, at: pull.read_at });
  }
  return out
    .filter((e) => valid(e.at))
    .map((e, i) => ({ e, i }))
    .sort((a, b) => Date.parse(a.e.at) - Date.parse(b.e.at) || a.i - b.i)
    .map(({ e }) => e)
    .slice(-PEEK_EVENTS);
}
