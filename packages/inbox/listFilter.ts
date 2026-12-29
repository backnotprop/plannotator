/**
 * The list's filter (the owner, 2026-11-08: "the classic filter icon and nothing else in the header under any state.
 * A number badge can show and the filter icon can change color"; `components/ListFilter.tsx` draws it): which threads
 * the list shows, by project (several), by when the thread last changed (Today, the last 3, 7 or 30 days, a range of
 * days) and by agent (several). Each group narrows the list; picks inside one group widen it (billing-svc or web-app).
 *
 * A filter on the list the person reads, never a place: the sidebar's project stays a page of its own (its title, its
 * counts), so on a project's page the Project picks step aside and come back on Inbox. The sidebar's counts never
 * follow the filter; they count what waits on the person.
 *
 * Remembered per browser, as the list's view is (listView.ts): a cookie through `storage`, removed when nothing is
 * picked, never on the server. "Last 7 days" rolls forward with the days; a range keeps its days. Priority and Not
 * seen are views, so they are never in it (the owner, 2026-12-25: "There should never be a world where the priority
 * list is the default list on any page. [...] New. That should always be the first list shown to users."): they last as
 * Recent activity does (listRecentView.ts), and an older cookie that names one is read as New.
 *
 * Pull requests (PR linking's coupled PRs): Open, Draft, Merged, Closed, Has a PR, No PR, several, read through
 * `rowPullStates`. The menu offers the group once a thread in the list has a PR (or a pick of it is remembered).
 *
 * Not seen (one row, on or off): only the rows drawn bold, the row's `unread`. Not a Smart group: a row still waiting
 * on the person is seen once its news is.
 *
 * Tags (approval "inbox-thread-tags", step 2): several, kept by id (listFilterTags.ts reads them against the live
 * tags, across linked machines); on a tag's own list they step aside, as Project picks do on a project's page.
 *
 * Recent activity is not here: the menu's row turns on a view of the list (listRecentView.ts), never a pick. An older
 * cookie's `recent: true` (when it was a pick) is read as nothing, so no one opens the Inbox stuck in it.
 *
 * Routines (the owner: "I should be able to filter routines in the main inbox list"): Routine threads, Other threads,
 * either or both, as Has a PR and No PR are. A row is a routine's when it is the thread of one of this computer's
 * routines (listFilterRoutines.ts, the row look's own rule). They apply only while Routines are on and read: off, the
 * picks step aside (kept in the cookie, not counted) and come back when Routines do.
 *
 * Swarm threads (the owner: "let me filter by swarm"): one row, on or off, keeping the threads that have a swarm, on
 * or turned off (the row's `swarm`, a linked computer's too). Offered once a thread in the list has one.
 *
 * This file holds no routes or server calls, so another host can share the rule.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { InboxListRow, InboxListSection, InboxThreadPullState } from '@plannotator/core/inbox-types';
import { storage } from '@plannotator/ui/utils/storage';
import { countUsage } from './usageApi';
import { agentName } from './tags';

/** A row's tags as the window reads them (threadTags.ts `rowTagsHere`): the filter's Tag group tests these. */
export type RowTagsOf = (row: InboxListRow) => readonly string[];
const ownTags: RowTagsOf = (row) => row.tags ?? [];

/** The row is the thread of one of this computer's routines (listFilterRoutines.ts), of routine `id` when given. */
export type RowIsRoutine = (row: InboxListRow, id?: string) => boolean;
const noRoutine: RowIsRoutine = () => false;

/** A routine pressed in the Super threads group is kept in `supers` as `routine:<id>`: told apart before routines are read. */
const ROUTINE_SUPER = 'routine:';
export const routineSuperPick = (id: string): string => `${ROUTINE_SUPER}${id}`;
export const routineOfSuperPick = (pick: string): string | null => (pick.startsWith(ROUTINE_SUPER) ? pick.slice(ROUTINE_SUPER.length) : null);
const superPickMatches = (row: InboxListRow, pick: string, isRoutine: RowIsRoutine): boolean => {
  const routine = routineOfSuperPick(pick);
  return routine === null ? row.super?.id === pick : isRoutine(row, routine);
};

/** The Routine group's picks: a routine's own thread, or every other thread. */
export type RoutinePick = 'routine' | 'other';
const ROUTINE_PICKS: readonly RoutinePick[] = ['routine', 'other'];
/** The menu's words, in order. */
export const ROUTINE_OPTIONS: ReadonlyArray<{ value: RoutinePick; label: string }> = [
  { value: 'routine', label: 'Routine threads' },
  { value: 'other', label: 'Other threads' },
];

/**
 * The row's PRs' states, or [] for none. A row carries `pulls?: { count, headline: { key, state } }`
 * (`InboxThreadPullsSummary`, from the stored state the server's reader last wrote): how many, and the one the row's
 * mark shows (the PR still in play, else one not read yet, else the last). Only that PR's state is on the row, so a
 * thread is "Open" when the PR its row shows is open. A PR not read yet (or with no gh or glab) is `unknown`: the
 * thread has a PR, in none of the four states.
 */
export function rowPullStates(row: Pick<InboxListRow, 'pulls'>): InboxThreadPullState[] {
  const pulls = row.pulls;
  if (!pulls || pulls.count <= 0) return [];
  return [pulls.headline.state];
}

/** The Pull request group's picks: a state, any PR, or none. */
export type PullPick = 'open' | 'draft' | 'merged' | 'closed' | 'any' | 'none';
const PULL_PICKS: readonly PullPick[] = ['open', 'draft', 'merged', 'closed', 'any', 'none'];
/** The menu's words, in order. */
export const PULL_OPTIONS: ReadonlyArray<{ value: PullPick; label: string }> = [
  { value: 'open', label: 'Open' },
  { value: 'draft', label: 'Draft' },
  { value: 'merged', label: 'Merged' },
  { value: 'closed', label: 'Closed' },
  { value: 'any', label: 'Has a PR' },
  { value: 'none', label: 'No PR' },
];

/**
 * The row keeps a Pull request pick: its PR's state, any PR, or none. A PR whose state is not known yet is kept by
 * "Has a PR" alone: never by a state it may not be in, and never by "No PR".
 */
export function rowPullMatches(row: Pick<InboxListRow, 'pulls'>, pick: PullPick): boolean {
  const states = rowPullStates(row);
  if (pick === 'none') return states.length === 0;
  if (pick === 'any') return states.length > 0;
  return states.includes(pick);
}

/** The row is kept by Not seen: the list draws it bold. */
export function rowNotSeen(row: Pick<InboxListRow, 'unread'>): boolean {
  return row.unread === true;
}

export const LIST_FILTER_COOKIE = 'plannotator-inbox-list-filter';

/** A day as `YYYY-MM-DD`, in the window's own time zone. */
export type LocalDay = string;
type UpdatedPreset = 'today' | '3d' | '7d' | '30d';
export type UpdatedPick = UpdatedPreset | { from: LocalDay; to: LocalDay };

export interface ListFilter {
  /** Project ids; empty: every project. */
  projects: readonly string[];
  updated: UpdatedPick | null;
  /** Agents by their names (`agentName`); empty: every agent. */
  agents: readonly string[];
  /** Pull request picks; empty: every thread. */
  pulls: readonly PullPick[];
  /** Only the rows drawn bold. */
  notSeen: boolean;
  /** The Priority view is on (priorityView/): a view, never a pick, so no rule here reads it. */
  priority?: boolean;
  /** The Done list is on (held.ts `doneSections`): a view, as Priority is. */
  done?: boolean;
  /** All was picked, so the list does not open on Priority. */
  all?: boolean;
  /** The list Not seen, Priority or Done was turned on in (`listPlaceOf`): in any other they are off. */
  viewIn?: string;
  /** Tag ids; empty: every thread. */
  tags: readonly string[];
  /** Routine picks; empty: every thread. Apply only while Routines are on (`appliedFilter`'s `routinesOn`). */
  routines: readonly RoutinePick[];
  /**
   * Super thread ids (the sidebar's Super threads group, super/SuperSection.tsx): only their rows (`row.super.id`), or a
   * routine there (`routineSuperPick`): its thread. Apply only while Super threads are on (`appliedFilter`); absent from a filter made before them.
   */
  supers?: readonly string[];
  /** Only the threads that have a swarm (`row.swarm`); absent from a filter made before it. */
  swarm?: boolean;
}

export const NO_LIST_FILTER: ListFilter = { projects: [], updated: null, agents: [], pulls: [], notSeen: false, tags: [], routines: [] };

/** The menu's words for the preset spans, in order; "Custom range…" follows them. */
export const UPDATED_OPTIONS: ReadonlyArray<{ value: UpdatedPreset; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: '3d', label: 'Last 3 days' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
];

/**
 * The picks that apply where the list is: on a project's page (`scoped`) its Project picks step aside, on a tag's
 * list (`tagScoped`) its Tag picks, while Routines are off or not read yet (`routinesOn` false) its Routine picks, and
 * while Super threads are off or the settings not read yet (`superOn` false, super/superOn.ts `useSuperOn`) its Super
 * thread picks (kept, so they apply once the switch reads on). A routine among those picks steps aside too while
 * Routines are off, or once they are read (`routineIds`) without it. How many of them there are is the header's
 * badge: one per ticked row of the menu.
 */
export function appliedFilter(filter: ListFilter, scoped: boolean, tagScoped = false, routinesOn = false, superOn = false, routineIds: ReadonlySet<string> | null = null): ListFilter {
  const projects = scoped && filter.projects.length > 0;
  const tags = tagScoped && filter.tags.length > 0;
  const routines = !routinesOn && filter.routines.length > 0;
  const keep = (pick: string) => {
    const routine = routineOfSuperPick(pick);
    return routine === null || (routinesOn && (routineIds === null || routineIds.has(routine)));
  };
  const supers = (filter.supers?.length ?? 0) > 0 && (!superOn || !filter.supers!.every(keep));
  if (!projects && !tags && !routines && !supers) return filter;
  return { ...filter, ...(projects ? { projects: [] } : {}), ...(tags ? { tags: [] } : {}), ...(routines ? { routines: [] } : {}), ...(supers ? { supers: superOn ? filter.supers!.filter(keep) : [] } : {}) };
}

export function pickCount(filter: ListFilter): number {
  return filter.projects.length + filter.agents.length + (filter.updated ? 1 : 0) + filter.pulls.length + (filter.notSeen ? 1 : 0) + filter.tags.length + filter.routines.length + (filter.supers?.length ?? 0) + (filter.swarm ? 1 : 0);
}

/** Midnight of `day` (local), as ms. */
function dayStart(day: LocalDay): number {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y!, m! - 1, d!).getTime();
}

/** The local day of a time, `YYYY-MM-DD`. */
export function localDay(ms: number): LocalDay {
  const at = new Date(ms);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}

/**
 * The span a pick keeps, as [from, to) in ms: Today from this midnight; the last 7 days from the midnight six days
 * before (today and the six before it), 3 and 30 the same; a range from its first day's midnight to the end of its last.
 * Calendar days, so a clock change is still one day.
 */
export function updatedSpan(pick: UpdatedPick, now: number): [number, number] {
  if (typeof pick !== 'string') {
    const [a, b] = pick.from <= pick.to ? [pick.from, pick.to] : [pick.to, pick.from];
    const end = new Date(dayStart(b));
    end.setDate(end.getDate() + 1);
    return [dayStart(a), end.getTime()];
  }
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (pick !== 'today') start.setDate(start.getDate() - ({ '3d': 2, '7d': 6, '30d': 29 }[pick]));
  return [start.getTime(), Infinity];
}

/** The row's agents by name, as its tiles group them: every session when several, else its one agent. */
export function rowAgentNames(row: Pick<InboxListRow, 'participants' | 'author' | 'addressee'>): string[] {
  const sessions =
    row.participants && row.participants.length > 0
      ? row.participants.map((p) => p.host)
      : // The row's one agent (InboxList's `rowAgent`): the addressee of a thread the person started, else the author.
        [row.addressee ? row.addressee.host : row.author.kind === 'agent' ? (row.author.host ?? null) : null];
  return [...new Set(sessions.filter((host): host is string => !!host).map((host) => agentName(host)))];
}

/** The row's host for an agent name (the menu's mark). */
export function agentHost(row: Pick<InboxListRow, 'participants' | 'author' | 'addressee'>, name: string): string | null {
  const hosts = row.participants && row.participants.length > 0 ? row.participants.map((p) => p.host) : [row.addressee ? row.addressee.host : row.author.kind === 'agent' ? (row.author.host ?? null) : null];
  return hosts.find((host) => !!host && agentName(host) === name) ?? null;
}

type Group = 'projects' | 'updated' | 'agents' | 'pulls' | 'notSeen' | 'tags' | 'routines' | 'supers' | 'swarm';

/** The row is shown under `filter`; `skip` leaves one group out (a menu row's count: the other groups' picks). */
export function rowMatches(row: InboxListRow, filter: ListFilter, now: number, skip?: Group, tagsOf: RowTagsOf = ownTags, isRoutine: RowIsRoutine = noRoutine): boolean {
  if (skip !== 'projects' && filter.projects.length > 0 && !filter.projects.includes(row.project.id)) return false;
  if (skip !== 'updated' && filter.updated) {
    const [from, to] = updatedSpan(filter.updated, now);
    const at = Date.parse(row.last_at);
    if (!(at >= from && at < to)) return false;
  }
  if (skip !== 'agents' && filter.agents.length > 0 && !rowAgentNames(row).some((name) => filter.agents.includes(name))) return false;
  if (skip !== 'pulls' && filter.pulls.length > 0 && !filter.pulls.some((pick) => rowPullMatches(row, pick))) return false;
  if (skip !== 'notSeen' && filter.notSeen && !rowNotSeen(row)) return false;
  if (skip !== 'tags' && filter.tags.length > 0 && !tagsOf(row).some((id) => filter.tags.includes(id))) return false;
  if (skip !== 'routines' && filter.routines.length > 0 && !filter.routines.includes(isRoutine(row) ? 'routine' : 'other')) return false;
  if (skip !== 'swarm' && filter.swarm && row.swarm !== true) return false;
  if (skip !== 'supers' && filter.supers && filter.supers.length > 0 && !filter.supers.some((pick) => superPickMatches(row, pick, isRoutine))) return false;
  return true;
}

/**
 * The sections the list draws under the filter: each group keeps its place and only its matching rows, so Smart
 * groups count the matches and a group left with none is not drawn (InboxList draws only groups with rows).
 * Nothing picked: the same sections, untouched. `heldRead`: threads whose rows Not seen leaves where they are
 * (App.tsx: opened while bold, until the list settles), so opening a row never takes it out of a Not seen list.
 */
export function filterListSections(sections: readonly InboxListSection[], filter: ListFilter, now: number, heldRead?: ReadonlySet<string>, tagsOf?: RowTagsOf, isRoutine?: RowIsRoutine): InboxListSection[] {
  if (pickCount(filter) === 0) return sections as InboxListSection[];
  return sections.map((section) => ({ ...section, threads: section.threads.filter((row) => rowMatches(row, filter, now, heldRead?.has(row.thread_id) ? 'notSeen' : undefined, tagsOf, isRoutine)) }));
}

/** `heldRead` once the list settles: only the thread open then stays held, and only when it was. */
export function settledHeldRead(held: ReadonlySet<string>, open: string | null): ReadonlySet<string> {
  const keep = open && held.has(open) ? [open] : [];
  return keep.length === held.size ? held : new Set(keep);
}

/** How many rows a menu row would leave: that row's rule with the other groups' picks. */
export function countWhere(rows: readonly InboxListRow[], filter: ListFilter, now: number, group: Group, test: (row: InboxListRow) => boolean, tagsOf?: RowTagsOf, isRoutine?: RowIsRoutine): number {
  let n = 0;
  for (const row of rows) if (rowMatches(row, filter, now, group, tagsOf, isRoutine) && test(row)) n += 1;
  return n;
}

export const toggled = (list: readonly string[], value: string): string[] => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

// ---- remembered per browser ----

const isDay = (v: unknown): v is LocalDay => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= 200).slice(0, 100) : []);

/** The cookie's value as a filter; anything it cannot read is no filter. */
export function parseListFilter(raw: string | null): ListFilter {
  if (!raw) return NO_LIST_FILTER;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const u = value.updated as unknown;
    const updated: UpdatedPick | null =
      u === 'today' || u === '3d' || u === '7d' || u === '30d' ? u : u && typeof u === 'object' && isDay((u as { from?: unknown }).from) && isDay((u as { to?: unknown }).to) ? { from: (u as { from: string }).from, to: (u as { to: string }).to } : null;
    const pulls = strings(value.pulls).filter((p): p is PullPick => (PULL_PICKS as readonly string[]).includes(p));
    const routines = strings(value.routines).filter((p): p is RoutinePick => (ROUTINE_PICKS as readonly string[]).includes(p));
    const supers = strings(value.supers);
    return { projects: strings(value.projects), updated, agents: strings(value.agents), pulls, notSeen: false, tags: strings(value.tags), routines, ...(supers.length > 0 ? { supers } : {}), ...(value.swarm === true ? { swarm: true } : {}) };
  } catch {
    return NO_LIST_FILTER;
  }
}

const listeners = new Set<() => void>();
/** The filter on this page: read from the cookie once, then each pick (a page with no cookies keeps its own). */
let current: ListFilter | null = null;
const read = (): ListFilter => (current ??= parseListFilter(safeGet()));

function safeGet(): string | null {
  try {
    return storage.getItem(LIST_FILTER_COOKIE);
  } catch {
    return null;
  }
}

/** The filter with none of Not seen, Priority and Done on. */
export function withoutView(filter: ListFilter): ListFilter {
  if (!filter.notSeen && !filter.priority && !filter.done && !filter.all) return filter;
  const { priority: _, done: __, viewIn: ___, all: ____, ...rest } = filter;
  return { ...rest, notSeen: false };
}

/** Not seen, Priority or Done goes, the picks and the cookie as they are. */
export function leaveFilterView(): void {
  const next = withoutView(read());
  if (next === current) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

/** Remember the filter's picks for every list on the page; nothing picked removes the cookie. */
export function writeListFilter(next: ListFilter): void {
  // The anonymous usage totals: which filters were used today (usageApi.ts; only that a kind of filter was set).
  if (next.projects.length) countUsage('inbox.filters.project');
  if (next.agents.length) countUsage('inbox.filters.agent');
  if (next.tags.length) countUsage('inbox.filters.tag');
  if (next.updated) countUsage('inbox.filters.updated');
  if (next.notSeen) countUsage('inbox.filters.not_seen');
  if (next.routines?.length) countUsage('inbox.filters.routines');
  if (next.pulls.length) countUsage('inbox.filters.pulls');
  try {
    if (pickCount(withoutView(next)) === 0) storage.removeItem(LIST_FILTER_COOKIE);
    else storage.setItem(LIST_FILTER_COOKIE, JSON.stringify({ projects: next.projects, updated: next.updated, agents: next.agents, pulls: next.pulls, tags: next.tags, routines: next.routines, ...(next.supers?.length ? { supers: next.supers } : {}), ...(next.swarm ? { swarm: true } : {}) }));
  } catch {
    // A page with no cookies: the filter holds until it reloads.
  }
  current = next;
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const none = (): ListFilter => NO_LIST_FILTER;
const ignore = () => () => {};
const noChange = () => {};

/** The filter and its setter. `remember` false (the onboarding tour): no filter, nothing read or written. */
export function useListFilter(remember = true): [ListFilter, (next: ListFilter) => void] {
  const filter = useSyncExternalStore(remember ? subscribe : ignore, remember ? read : none, none);
  return [filter, remember ? writeListFilter : noChange];
}

/** The filter of the list at `place` (null: no list on screen); a view turned on in another list is off, and ends. */
export function useListFilterAt(place: string | null): [ListFilter, (next: ListFilter) => void] {
  const [filter, write] = useListFilter();
  const away = (filter.notSeen || filter.priority === true || filter.done === true || filter.all === true) && filter.viewIn !== place;
  useEffect(() => {
    if (away) leaveFilterView();
  }, [away]);
  return [useMemo(() => (away ? withoutView(filter) : filter), [away, filter]), write];
}

/** Tests only: a fresh page that has read nothing. */
export function resetListFilterForTests(): void {
  current = null;
  for (const listener of [...listeners]) listener();
}
