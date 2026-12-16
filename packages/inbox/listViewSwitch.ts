/**
 * The list's three views as one choice (approval "inbox-list-view-switch", 2026-12-04): Recent activity
 * (listRecentView.ts), Not seen (the filter's `notSeen`, listFilter.ts, remembered across reloads in its cookie as
 * before) and Last sent (listSentView.ts; both still end at a reload). Turning one on turns the other two off; picking
 * the one that is on goes back to the whole list.
 *
 * Switched from three places, all through `switchListView`: the funnel's hover list (components/ViewPeekMenu.tsx), the
 * bar above the list while one is on (components/ViewSwitchBar.tsx) and the filter menu's rows (ListFilter.tsx).
 */
import { useSyncExternalStore } from 'react';
import type { ListFilterSource } from './components/ListFilter';
import { appliedFilter, countWhere, rowNotSeen } from './listFilter';
import { withLiveTagPicks } from './listFilterTags';
import { routineIdsOf, useRoutineThreads } from './listFilterRoutines';
import { leaveRecentView, showRecentView, useRecentView } from './listRecentView';
import { leaveSentView, showSentView, useSentView } from './listSentView';
import { useThreadTags } from './threadTags';
import { useSuperOn } from './super/superOn';

export type ListViewKey = 'recent' | 'notSeen' | 'sent';
export type ViewsOn = Record<ListViewKey, boolean>;

/** The views' names and marks, in the order the hover list and the bar read them; `short`: beside a thread, a phone. */
export const LIST_VIEWS: { key: ListViewKey; label: string; short: string; icon: 'clickHere' | 'envelope' | 'send' }[] = [
  { key: 'recent', label: 'Recent activity', short: 'Recent', icon: 'clickHere' },
  { key: 'notSeen', label: 'Not seen', short: 'Not seen', icon: 'envelope' },
  { key: 'sent', label: 'Last sent', short: 'Sent', icon: 'send' },
];

/** Which views are on in this list. */
export function useViewsOn(source: ListFilterSource): ViewsOn {
  const place = source.place ?? '';
  return { recent: useRecentView(place), notSeen: source.filter.notSeen, sent: useSentView(place) };
}

export const anyViewOn = (on: ViewsOn): boolean => on.recent || on.notSeen || on.sent;

/**
 * How many times Not seen has been switched on on this page: its live region speaks once per turn
 * (components/ListViewSaid.tsx), never for a Not seen read back from the cookie as the page loads.
 */
let notSeenTurns = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const readTurns = () => notSeenTurns;

export function useNotSeenTurn(): number {
  return useSyncExternalStore(subscribe, readTurns, readTurns);
}

/**
 * Turn `key` on and the other two off; `key` already on (or null): back to the whole list. Returns the view now on.
 */
export function switchListView(key: ListViewKey | null, source: ListFilterSource, on: ViewsOn): ListViewKey | null {
  const next = key !== null && on[key] ? null : key;
  const place = source.place ?? '';
  if (next !== 'recent') leaveRecentView();
  if (next !== 'sent') leaveSentView();
  if ((next === 'notSeen') !== source.filter.notSeen) source.onChange({ ...source.filter, notSeen: next === 'notSeen' });
  if (next === 'notSeen') {
    notSeenTurns += 1;
    for (const listener of [...listeners]) listener();
  }
  if (next === 'recent') showRecentView(place);
  if (next === 'sent') showSentView(place);
  return next;
}

/** Not seen's count, as the filter menu's row counts it (within the other picks): the bar's, which has no menu. */
export function useNotSeenCount(source: ListFilterSource): number {
  const host = useThreadTags();
  const routines = useRoutineThreads();
  const superOn = useSuperOn();
  const filter = withLiveTagPicks(appliedFilter(source.filter, source.scoped, !!host?.listed, routines.state !== 'off', superOn, routineIdsOf(routines)), host?.tags ?? null);
  const isRoutine = routines.state === 'ready' ? routines.test : undefined;
  return countWhere(source.rows, filter, Date.now(), 'notSeen', rowNotSeen, host?.filterTags ?? host?.rowTags, isRoutine);
}
