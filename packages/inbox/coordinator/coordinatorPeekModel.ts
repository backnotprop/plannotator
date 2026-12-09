/**
 * What a Threads row's peek shows (docs/agent-guides/inbox-coordinator.md; the owner's pick "One quiet fill"): the steps
 * still to do and the last two things that happened. Pure: no DOM, no fetch. Only what the window already keeps:
 * - steps: the thread's own lists (`GET threads/:id/steps`), read when the peek opens;
 * - events: the coordinator's activity lines for the thread (not its summary lines, nor a line saying what a summary
 *   line the person cleared said), its own entry for the thread (when it started or took it on), and what the thread's
 *   row carries (the person's reply when it is the last message, a PR put on the thread with its time, a PR the Inbox
 *   saw merged, with no time: the Inbox knows when it saw the merge, not when it happened). Nothing else is made up.
 */
import type { InboxStep, InboxStepsWire } from '@plannotator/core/inbox-types';
import type { InboxCoordinatorActivity, InboxCoordinatorCleared, InboxCoordinatorThread } from '../../shared/inbox/coordinator-types';
import { clearedKey } from '../../shared/inbox/coordinator-cleared';
import type { GridPullIn, GridThreadIn } from '../../shared/inbox/grid';
import { shownStepLists } from '../steps/model';

/** Who did it, drawn as a small mark: the thread's agent, the coordinator, the person, or (for a PR, whose author the Inbox does not keep) the PR's own mark in its state now. */
export type PeekWho = { kind: 'agent'; host: string | null } | { kind: 'coordinator' } | { kind: 'person' } | { kind: 'pr'; state: GridPullIn['state'] };

export interface PeekEvent {
  key: string;
  who: PeekWho;
  text: string;
  /** What it is ordered by. */
  at: string;
  /** Whether `at` is drawn: not for a merge (`at` is when the Inbox saw it, not when it merged). */
  timed: boolean;
  /** The coordinator's own start line ("Started it" / "Took it on", or its activity line saying so). */
  start?: true;
}

/** Whether a row has something worth opening: a step still to do, or an event other than its start line. */
export const peekWorthOpening = (stepsLeft: boolean, events: readonly PeekEvent[]): boolean => stepsLeft || events.some((e) => !e.start);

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
 * status line, its second line), so the peek never repeats them. `cleared`: the summary lines the person cleared (the
 * coordinator's `cleared`); an activity line with the same words (`clearedKey`) is not brought back here.
 */
export function peekEvents(
  thread: Pick<GridThreadIn, 'id' | 'sent' | 'pulls'>,
  entry: Pick<InboxCoordinatorThread, 'how' | 'added_at'>,
  activity: readonly InboxCoordinatorActivity[],
  skip: readonly (string | null | undefined)[] = [],
  cleared: readonly InboxCoordinatorCleared[] = [],
): PeekEvent[] {
  const out: PeekEvent[] = [];
  const shown = new Set(skip.filter(Boolean));
  const gone = new Set(cleared.map((c) => clearedKey(c.text)).filter(Boolean));
  const mine = activity.filter((a) => a.thread_id === thread.id);
  mine.forEach((a, i) => {
    // A summary line is the coordinator's word to the person, not something that happened in the thread.
    if (a.kind === 'summary' || shown.has(a.text) || gone.has(clearedKey(a.text))) return;
    const start = a.kind === 'started' || a.kind === 'adopted';
    out.push({ key: `act-${i}`, who: { kind: 'coordinator' }, text: a.text, at: a.at, timed: true, ...(start ? { start: true as const } : {}) });
  });
  // Its own entry, unless an activity line already says it.
  if (!mine.some((a) => a.kind === 'started' || a.kind === 'adopted')) out.push({ key: 'added', who: { kind: 'coordinator' }, text: entry.how === 'adopted' ? 'Took it on' : 'Started it', at: entry.added_at, timed: true, start: true });
  if (thread.sent) out.push({ key: 'sent', who: { kind: 'person' }, text: 'You replied', at: thread.sent.at, timed: true });
  for (const pull of thread.pulls) {
    const name = pull.label ? `PR ${pull.label}` : 'PR';
    if (pull.added_at) out.push({ key: `pr-${pull.key}`, who: { kind: 'pr', state: pull.state }, text: `${name} added`, at: pull.added_at, timed: true });
    if (pull.state === 'merged' && pull.read_at) out.push({ key: `merged-${pull.key}`, who: { kind: 'pr', state: 'merged' }, text: `${name} merged`, at: pull.read_at, timed: false });
  }
  return out
    .filter((e) => valid(e.at))
    .map((e, i) => ({ e, i }))
    .sort((a, b) => Date.parse(a.e.at) - Date.parse(b.e.at) || a.i - b.i)
    .map(({ e }) => e)
    .slice(-PEEK_EVENTS);
}
