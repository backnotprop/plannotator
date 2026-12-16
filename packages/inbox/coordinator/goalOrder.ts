import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';

/** How a goal reads in the Goals list: its icon (the person, 2026-12-16). Paused wins over open and in progress. */
export type GoalKind = 'doing' | 'todo' | 'paused' | 'done';

export function goalKind(goal: InboxCoordinatorAsk): GoalKind {
  if (goal.state === 'complete') return 'done';
  if (goal.paused) return 'paused';
  return goal.state === 'open' ? 'todo' : 'doing';
}

const RANK: Record<GoalKind, number> = { todo: 0, paused: 1, doing: 2, done: 3 };
const time = (iso: string | undefined) => (iso ? Date.parse(iso) || 0 : 0);

/**
 * The Goals list's order, the person's (2026-12-16, on the real build: "If it's paused or not started, it'd be at the
 * top"): grouped by kind without labels, not started, paused, in progress, shipped at the bottom; each newest first. In progress: by its workers' last activity (`active`), else by when it was asked; not started: by when it
 * was asked; paused: by when it was paused; shipped: by when it was completed, those from before that was kept last. A
 * message id is `msg_<ulid>`: its order is the order the messages were written.
 */
export function goalOrder(goals: readonly InboxCoordinatorAsk[], active: (goal: InboxCoordinatorAsk) => number | null): InboxCoordinatorAsk[] {
  const asked = [...new Set(goals.map((g) => g.message_id))].sort();
  const askedRank = new Map(asked.map((id, i) => [id, i]));
  const keyed = goals.map((goal, i) => {
    const kind = goalKind(goal);
    const recent = kind === 'doing' ? active(goal) : kind === 'paused' ? time(goal.paused?.at) : kind === 'done' ? time(goal.completed_at) : null;
    return { goal, kind, recent: recent ?? null, asked: askedRank.get(goal.message_id)!, i };
  });
  return keyed
    .sort((a, b) => RANK[a.kind] - RANK[b.kind]
      || (a.recent !== null || b.recent !== null ? (b.recent ?? -Infinity) - (a.recent ?? -Infinity) : 0)
      || b.asked - a.asked
      || a.i - b.i)
    .map((k) => k.goal);
}
