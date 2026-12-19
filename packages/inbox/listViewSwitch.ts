/**
 * The list's three views as one choice (approval "inbox-list-view-switch", 2026-12-04): Recent activity
 * (listRecentView.ts), Not seen (the filter's `notSeen`, listFilter.ts, remembered across reloads in its cookie as
 * before) and Last sent (listSentView.ts; both still end at a reload). Turning one on turns the other two off; picking
 * the one that is on goes back to the whole list.
 *
 * Switched from three places, all through `switchListView`: the funnel's hover list (components/ViewPeekMenu.tsx), the
 * chips above the list (components/ViewSwitchBar.tsx; Last sent's only while it is on) and the filter menu's rows
 * (ListFilter.tsx). The menu's "Filter row" hides or shows the chips, remembered per browser as the list's view is.
 */
import { useSyncExternalStore } from 'react';
import { storage } from '@plannotator/ui/utils/storage';
import type { ListFilterSource } from './components/ListFilter';
import { appliedFilter, countWhere, rowNeedsYou, rowNotSeen } from './listFilter';
import { withLiveTagPicks } from './listFilterTags';
import { routineIdsOf, useRoutineThreads } from './listFilterRoutines';
import { leaveRecentView, showRecentView, useRecentView } from './listRecentView';
import { leaveSentView, showSentView, useSentView } from './listSentView';
import { useThreadTags } from './threadTags';
import { useSuperOn } from './super/superOn';

export type ListViewKey = 'recent' | 'notSeen' | 'sent' | 'needsYou';
export type ViewsOn = Record<ListViewKey, boolean>;

/** The views' names and marks, in the order the hover list and the chips read them; `short`: beside a thread, a phone. */
export const LIST_VIEWS: { key: ListViewKey; label: string; short: string; icon: 'clickHere' | 'envelope' | 'send' }[] = [
  { key: 'recent', label: 'Recent activity', short: 'Recent', icon: 'clickHere' },
  { key: 'notSeen', label: 'Not seen', short: 'Not seen', icon: 'envelope' },
  { key: 'sent', label: 'Last sent', short: 'Sent', icon: 'send' },
];
/** Needs you (approval "inbox-list-filters-always"): the rows that wait on the person, a filter as Not seen is. */
export const NEEDS_YOU_LABEL = 'Needs you';

/** Which views are on in this list. */
export function useViewsOn(source: ListFilterSource): ViewsOn {
  const place = source.place ?? '';
  return { recent: useRecentView(place), notSeen: source.filter.notSeen, sent: useSentView(place), needsYou: source.filter.needsYou === true };
}

export const anyViewOn = (on: ViewsOn): boolean => on.recent || on.notSeen || on.sent || on.needsYou;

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
 * Turn `key` on and the others off; `key` already on (or null): back to the whole list. Returns the view now on.
 */
export function switchListView(key: ListViewKey | null, source: ListFilterSource, on: ViewsOn): ListViewKey | null {
  const next = key !== null && on[key] ? null : key;
  const place = source.place ?? '';
  if (next !== 'recent') leaveRecentView();
  if (next !== 'sent') leaveSentView();
  if ((next === 'notSeen') !== source.filter.notSeen || (next === 'needsYou') !== (source.filter.needsYou === true)) {
    const { needsYou: _, ...rest } = source.filter;
    source.onChange({ ...rest, notSeen: next === 'notSeen', ...(next === 'needsYou' ? { needsYou: true } : {}) });
  }
  if (next === 'notSeen') {
    notSeenTurns += 1;
    for (const listener of [...listeners]) listener();
  }
  if (next === 'recent') showRecentView(place);
  if (next === 'sent') showSentView(place);
  return next;
}

/** Not seen's and Needs you's counts within the other picks (the views aside): the chips' and the menu's. */
export function useViewCounts(source: ListFilterSource): { notSeen: number; needsYou: number } {
  const host = useThreadTags();
  const routines = useRoutineThreads();
  const superOn = useSuperOn();
  const filter = withLiveTagPicks(appliedFilter(source.filter, source.scoped, !!host?.listed, routines.state !== 'off', superOn, routineIdsOf(routines)), host?.tags ?? null);
  const isRoutine = routines.state === 'ready' ? routines.test : undefined;
  const tagsOf = host?.filterTags ?? host?.rowTags;
  const now = Date.now();
  // One view at a time: each count is what picking it would show, so the other view's pick is left out.
  const { needsYou: _, ...withoutNeedsYou } = filter;
  return {
    notSeen: countWhere(source.rows, withoutNeedsYou, now, 'notSeen', rowNotSeen, tagsOf, isRoutine),
    needsYou: countWhere(source.rows, { ...filter, notSeen: false }, now, 'needsYou', rowNeedsYou, tagsOf, isRoutine),
  };
}

export const useNotSeenCount = (source: ListFilterSource): number => useViewCounts(source).notSeen;

export const VIEW_CHIPS_COOKIE = 'plannotator-inbox-view-chips';
export const VIEW_CHIPS_LABEL = 'Filter row';
const chipsListeners = new Set<() => void>();
let chipsShown: boolean | null = null;
const readChips = (): boolean => {
  if (chipsShown !== null) return chipsShown;
  try {
    chipsShown = storage.getItem(VIEW_CHIPS_COOKIE) !== 'hidden';
  } catch {
    chipsShown = true;
  }
  return chipsShown;
};
const subscribeChips = (listener: () => void) => {
  chipsListeners.add(listener);
  return () => void chipsListeners.delete(listener);
};
const shownOnServer = () => true;

/** The chips above the list are shown (the default) or hidden by the menu's "Filter row". */
export const useViewChipsShown = (): boolean => useSyncExternalStore(subscribeChips, readChips, shownOnServer);

export function setViewChipsShown(shown: boolean): void {
  try {
    storage.setItem(VIEW_CHIPS_COOKIE, shown ? 'shown' : 'hidden');
  } catch {
    // A page with no cookies: the choice holds until it reloads.
  }
  if (chipsShown === shown) return;
  chipsShown = shown;
  for (const listener of [...chipsListeners]) listener();
}

/** Tests only: a fresh page that has read nothing. */
export function resetViewChipsForTests(): void {
  chipsShown = null;
  for (const listener of [...chipsListeners]) listener();
}
