/**
 * The list's three views as one choice (approval "inbox-list-view-switch", 2026-12-04): Recent activity
 * (listRecentView.ts), Not seen (the filter's `notSeen`, listFilter.ts) and Last sent (listSentView.ts). Turning one on
 * turns the others off; picking the one that is on in a menu goes back to the whole list (its name above the list refreshes instead). Every one, Priority too, ends at a reload
 * and on leaving the list it was turned on in, so a list always opens on New. Drafts (listDraftsView.ts) is one more while
 * "New threads as drafts" is on, offered as Priority is.
 *
 * Switched from three places, all through `switchListView`: the funnel's hover list (components/ViewPeekMenu.tsx), the
 * chips above the list (components/ViewSwitchBar.tsx; Last sent's only while it is on) and the filter menu's rows
 * (ListFilter.tsx). The menu's "Filter row" hides or shows the chips, remembered per browser as the list's view is.
 */
import { useSyncExternalStore } from 'react';
import { storage } from '@plannotator/ui/utils/storage';
import type { ListFilterSource } from './components/ListFilter';
import { appliedFilter, countWhere, rowNotSeen, withoutView } from './listFilter';
import { withLiveTagPicks } from './listFilterTags';
import { routineIdsOf, useRoutineThreads } from './listFilterRoutines';
import { leaveRecentView, showRecentView, useRecentView } from './listRecentView';
import { leaveSentView, showSentView, useSentView } from './listSentView';
import { leaveDraftsView, showDraftsView, useDraftsViewAt } from './listDraftsView';
import { useThreadTags } from './threadTags';
import { useSuperOn } from './super/superOn';

export type ListViewKey = 'priority' | 'recent' | 'notSeen' | 'drafts' | 'sent';
export type ViewsOn = Record<ListViewKey, boolean>;

/** The views' names and marks, in the order the hover list and the chips read them; `short`: beside a thread, a phone. */
export const LIST_VIEWS: { key: ListViewKey; label: string; short: string; icon: 'clickHere' | 'envelope' | 'send' }[] = [
  { key: 'recent', label: 'Recent activity', short: 'Recent', icon: 'clickHere' },
  { key: 'notSeen', label: 'Not seen', short: 'Not seen', icon: 'envelope' },
  { key: 'sent', label: 'Last sent', short: 'Sent', icon: 'send' },
];
/** Priority (priorityView/): what agents ranked. In the filter on this page, as Not seen is; never in its cookie. */
export const PRIORITY_LABEL = 'Priority';
/** Drafts (listDraftsView.ts): new threads and replies not sent yet, while "New threads as drafts" is on. */
export const DRAFTS_LABEL = 'Drafts';

/** Which views are on in this list. */
export function useViewsOn(source: ListFilterSource): ViewsOn {
  const place = source.place ?? '';
  return { recent: useRecentView(place), notSeen: source.filter.notSeen, sent: useSentView(place), drafts: useDraftsViewAt(place), priority: source.filter.priority === true };
}

/** Priority is offered while something is in it, and while it is on: its last thread leaving never takes the person out. */
export const priorityOffered = (source: ListFilterSource, on: ViewsOn): boolean => source.inPriority === true || on.priority;

/** Drafts is offered as Priority is: while this list holds one, and while it is on. */
export const draftsOffered = (source: ListFilterSource, on: ViewsOn): boolean => source.inDrafts === true || on.drafts;

export const anyViewOn = (on: ViewsOn): boolean => on.recent || on.notSeen || on.sent || on.drafts || on.priority;

/**
 * How many times Not seen has been switched on on this page: its live region speaks once per turn
 * (components/ListViewSaid.tsx).
 */
let notSeenTurns = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const readTurns = () => notSeenTurns;
const switched = new Set<() => void>();
/** Runs in the press that switches the view, any view, so the list it opens on is drawn once. */
export function onListViewSwitched(run: () => void): () => void {
  switched.add(run);
  return () => void switched.delete(run);
}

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
  if (next !== 'drafts') leaveDraftsView();
  if ((next === 'notSeen') !== source.filter.notSeen || (next === 'priority') !== (source.filter.priority === true)) {
    const rest = withoutView(source.filter);
    source.onChange(next === 'notSeen' ? { ...rest, notSeen: true, viewIn: place } : next === 'priority' ? { ...rest, priority: true, viewIn: place } : rest);
  }
  if (next === 'notSeen') {
    notSeenTurns += 1;
    for (const listener of [...listeners]) listener();
  }
  if (next === 'recent') showRecentView(place);
  if (next === 'sent') showSentView(place);
  if (next === 'drafts') showDraftsView(place);
  for (const run of [...switched]) run();
  return next;
}

/** Not seen's count within the other picks: the chips' and the menu's. */
export function useNotSeenCount(source: ListFilterSource): number {
  const host = useThreadTags();
  const routines = useRoutineThreads();
  const superOn = useSuperOn();
  const filter = withLiveTagPicks(appliedFilter(source.filter, source.scoped, !!host?.listed, routines.state !== 'off', superOn, routineIdsOf(routines)), host?.tags ?? null);
  return countWhere(source.rows, filter, Date.now(), 'notSeen', rowNotSeen, host?.filterTags ?? host?.rowTags, routines.state === 'ready' ? routines.test : undefined);
}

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
