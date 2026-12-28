/**
 * "Drafts", a view of the list, Recent activity's sibling (listRecentView.ts), there only while Settings →
 * Capabilities → "New threads as drafts" is on: what the person started and has not sent.
 *
 * - One of the list's views (listViewSwitch.ts), offered while this list holds a draft and while it is on
 *   (`draftsOffered`). One view on turns the others off.
 * - While on, the list leads with the unsent new threads under "New threads" (components/DraftThreadRows.tsx), then the
 *   threads holding an unsent reply under "Replies", newest saved first (app/useDraftsView.ts).
 * - Not a filter and kept nowhere, as Recent activity: it lasts until New, Escape, a reload, or leaving the list it was
 *   turned on in. Opening and closing drafts and threads keeps it.
 *
 * This file holds no routes or server calls.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { leaveRecentView } from './listRecentView';
import { leaveSentView } from './listSentView';

/** The list the view was turned on in (its place, as the other views'), or null: off. */
let shownIn: string | null = null;
/** How many times the view has been turned on on this page: its words are said once per turn. */
let turns = 0;
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const read = () => shownIn;
const none = () => null;

/** Turn the view on in the list at `place`; Recent activity's and Last sent's go. */
export function showDraftsView(place: string): void {
  leaveRecentView();
  leaveSentView();
  if (shownIn === place) return;
  shownIn = place;
  turns += 1;
  emit();
}

/** This turn of the view (components/ListViewSaid.tsx: announced once per turn). */
export const draftsViewTurn = (): number => turns;

/** New, Escape, the list left, another view or the switch turned off: the view goes. */
export function leaveDraftsView(): void {
  if (shownIn === null) return;
  shownIn = null;
  emit();
}

/** The view is on somewhere (Escape's rung reads it). */
export const draftsViewShown = (): boolean => shownIn !== null;

/** The view is on in the list at `place` (null: no list on screen). */
export function useDraftsViewAt(place: string | null): boolean {
  const at = useSyncExternalStore(subscribe, read, none);
  return place !== null && at === place;
}

/** The view is on in whichever list shows (its empty line reads it). */
export const useDraftsViewShown = (): boolean => useSyncExternalStore(subscribe, read, none) !== null;

/** The list left, or the switch turned off (`allowed`): the view goes, so coming back finds the list as it was. */
export function useDraftsViewLeaves(place: string | null, allowed: boolean): void {
  const at = useSyncExternalStore(subscribe, read, none);
  useEffect(() => {
    if (at !== null && (at !== place || !allowed)) leaveDraftsView();
  }, [at, place, allowed]);
}

/** A row's place and time while the view is on (`ListSort.by`): when its unsent words were last saved. */
export const replySavedAt = (row: InboxListRow): string => row.unsent?.reply_at ?? '';

/** Tests only: a fresh page. */
export function resetDraftsViewForTests(): void {
  shownIn = null;
  emit();
}
