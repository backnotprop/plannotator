/** The list's optional thread kinds. This is a view filter, not a change to a thread's state. */
import { inboxGroupWaitsOnPerson, type InboxListRow, type InboxListGroupId, type InboxListSection } from './inbox-types';
import { shipItOn } from './inbox-ship-it';

export const THREAD_KINDS = ['quiet', 'sent', 'snoozed', 'shipping', 'done'] as const;
export type ThreadKind = typeof THREAD_KINDS[number];
/** Missing entries show by default, including when an older Inbox sends no preference. */
export type ThreadVisibility = Partial<Record<ThreadKind, boolean>>;

export function threadVisibilityKind(group: InboxListGroupId, row: InboxListRow): ThreadKind | null {
  // A snooze deliberately sets a thread aside, including unread agent messages. Its return to the list is handled by held.ts.
  if (group === 'snoozed' && row.snoozed) return 'snoozed';
  // The list can keep its old band while a row changes in place. Never hide new work or a question under an old quiet/sent/done band.
  if (row.steps_waiting || row.section === 'new' || inboxGroupWaitsOnPerson(row.section) || group === 'new' || inboxGroupWaitsOnPerson(group)) return null;
  if (group === 'done') return 'done';
  if (group === 'shipping' || (group === 'quiet' && shipItOn(row.ship_it))) return 'shipping';
  if (group === 'quiet' || group === 'sent') return group;
  return null;
}

/** Apply before rows are flattened or grouped under agents, so every remaining band and agent counts only drawn rows. */
export function filterThreadKinds(sections: readonly InboxListSection[], visible: ThreadVisibility): readonly InboxListSection[] {
  if (THREAD_KINDS.every((kind) => visible[kind] !== false)) return sections;
  return sections.flatMap((section) => {
    const rows = section.threads.filter((row) => {
      const kind = threadVisibilityKind(section.id, row);
      return kind === null || visible[kind] !== false;
    });
    if (rows.length === 0 && THREAD_KINDS.some((kind) => kind === section.id && visible[kind] === false)) return [];
    return [rows.length === section.threads.length ? section : { ...section, threads: rows }];
  });
}

/** A revision per kind: changing Quiet on A and Sent on B before they meet preserves both choices. */
export interface ThreadKindChoice { on: boolean; rev: number; by: string | null }
export type ThreadVisibilityState = Partial<Record<ThreadKind, ThreadKindChoice>>;
export const THREAD_VISIBILITY_REV_MAX = 2 ** 31;

export function isThreadKind(value: unknown): value is ThreadKind {
  return typeof value === 'string' && THREAD_KINDS.some(k => k === value);
}

export function readThreadVisibility(value: unknown): ThreadVisibilityState {
  const result: ThreadVisibilityState = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const kind of THREAD_KINDS) {
    const raw = (value as Record<string, unknown>)[kind];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const v = raw as Record<string, unknown>;
    if (typeof v.on !== 'boolean' || typeof v.rev !== 'number' || !Number.isInteger(v.rev) || v.rev < 1 || v.rev > THREAD_VISIBILITY_REV_MAX) continue;
    result[kind] = { on: v.on, rev: v.rev, by: typeof v.by === 'string' && /^ibx_[0-9A-HJKMNP-TV-Z]{26}$/.test(v.by) ? v.by : null };
  }
  return result;
}

function choiceNewer(next: ThreadKindChoice, held: ThreadKindChoice | undefined): boolean {
  if (!held || next.rev !== held.rev) return !held || next.rev > held.rev;
  if (next.by !== held.by) return (next.by ?? '') > (held.by ?? '');
  // The same writer and revision should never disagree. A corrupt tie fails open, deterministically.
  return next.on && !held.on;
}

export function mergeThreadVisibility(held: ThreadVisibilityState, far: ThreadVisibilityState): ThreadVisibilityState {
  let result = held;
  for (const kind of THREAD_KINDS) {
    const next = far[kind];
    if (next && choiceNewer(next, held[kind])) result = { ...result, [kind]: next };
  }
  return result;
}

export function threadVisibilityChoices(state: ThreadVisibilityState): ThreadVisibility {
  return Object.fromEntries(THREAD_KINDS.map(kind => [kind, state[kind]?.on ?? true]));
}
