/**
 * "Last sent" ("Show last sent" until 2026-12-04), a view of the list, Recent activity's sibling (listRecentView.ts;
 * the owner, 2026-12-01: "order the list by last message I sent and then show those details"; approved with these words).
 *
 * - Turned on as one of the list's three views (listViewSwitch.ts: the funnel's hover list, the views' bar, the filter
 *   menu's row right under Recent activity, no count, ticked while on). One view on turns the others off.
 * - While on, the list keeps its own rows as one list (no groups, List's own drawing: `ListSort.by`), newest first by
 *   when the person last sent something in the thread (`InboxListRow.last_sent`, core inbox-last-sent.ts), within
 *   whatever the filter's picks keep. A thread they never sent anything in is left out, the folded Snoozed band's
 *   too. Each row's grey preview is their last message and its time is when they sent it (rowParts.tsx `ListRows`);
 *   unread marks, open questions and the agents' marks stay as the row has them. The Archived group, when shown, is
 *   not the view's: it stays under the list as it is, as with Recent activity.
 * - Not a filter and kept nowhere, as Recent activity: this page's memory only. It lasts until Done, Escape (the same
 *   rung of the window's Escape ladder: app/useListView.ts `leaveRecentViewOnEscape`), a reload, or leaving the list
 *   it was turned on in. Opening and closing threads keeps it.
 *
 * This file holds no routes or server calls.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import { leaveRecentView } from './listRecentView';
import { useCoveredBacks } from './listFilterRecent';
import { countListSort } from './listUsage';
import type { ListSort } from './listView';

/** The list the view was turned on in (its place: the sidebar's project, machine, agent and tag), or null: off. */
let shownIn: string | null = null;
/** How many times the view has been turned on on this page: its words are said once per turn, not per redraw. */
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

/** Turn the view on in the list at `place`; Recent activity's view goes. */
export function showSentView(place: string): void {
  leaveRecentView();
  if (shownIn === place) return;
  shownIn = place;
  turns += 1;
  // The anonymous usage totals (listUsage.ts): this order was used today.
  countListSort('sent');
  emit();
}

/** This turn of the view (components/ListViewSaid.tsx: announced once per turn). */
export function sentViewTurn(): number {
  return turns;
}

/** Done, Escape, the list left, or Recent activity turned on: the view goes. */
export function leaveSentView(): void {
  if (shownIn === null) return;
  shownIn = null;
  emit();
}

/** The view is on somewhere (Escape's rung reads it). */
export function sentViewShown(): boolean {
  return shownIn !== null;
}

/** The view is on in the list at `place` (null: no list on screen). */
export function useSentView(place: string | null): boolean {
  const at = useSyncExternalStore(subscribe, read, none);
  return place !== null && at === place;
}

/** The view is on in whichever list shows (its empty line reads it). */
export function useSentViewShown(): boolean {
  return useSyncExternalStore(subscribe, read, none) !== null;
}

/** The list left (another place in the sidebar, another page): the view goes, so coming back finds the list as it was. */
export function useSentViewLeaves(place: string | null): void {
  const at = useSyncExternalStore(subscribe, read, none);
  useEffect(() => {
    if (at !== null && at !== place) leaveSentView();
  }, [at, place]);
}

/** A row's place and time while the view is on (`ListSort.by`): when the person last sent something there. */
export const sentAt = (row: InboxListRow): string => row.last_sent?.at ?? '';

/**
 * A row's grey preview while the view is on: the person's last message, no "You:" (everything shown is theirs). A send
 * with no line (an older linked Inbox's comments-only reply) shows none: never the thread's latest message in its
 * place, which may be the agent's reply after it. Null only for a row with no send (an Archived group's): its own.
 */
export const sentPreview = (row: InboxListRow): string | null => (row.last_sent ? row.last_sent.text.trim() : null);

/** The view's sorts (`useLastSent`'s `by`), so the rows they place can show the last send as their preview too. */
const sentBys = new WeakSet<(row: InboxListRow) => string>();

/** The preview a list's rows show for its sort's `by` (rowParts.tsx `ListRows`): the last send's while the view is on. */
export function previewForSort(by: ((row: InboxListRow) => string) | null | undefined): ((row: InboxListRow) => string | null) | null {
  return by && sentBys.has(by) ? sentPreview : null;
}

/** What the view gives the list while on (useListView.ts), as Recent activity's `RecentActivity`. */
export interface LastSent {
  /** `listSort` with the last send as `by` while on, which also draws List's one list whatever the view. */
  sort: ListSort;
  /** Of `kept` (what the filter's picks keep of `listed`), the threads the person sent something in; null while off. */
  held: ((listed: readonly InboxListSection[], kept: InboxListSection[]) => InboxListSection[]) | null;
}

/**
 * The view's sort and rows, held as Recent activity's are (listFilterRecent.ts): which rows it keeps is read once per
 * whole sort (Show, a thread closing, a refresh, another folder, a Back to a list the thread covered), so a thread
 * the person first sends in meanwhile joins at the next one instead of pushing rows down under the pointer.
 */
export function useLastSent(on: boolean, listSort: ListSort, thread: string | null = null, covered: () => boolean = () => false): LastSent {
  const back = useCoveredBacks(thread, covered, listSort.epoch);
  const keep = back.epoch === listSort.epoch ? null : listSort.keep;
  const [last] = useState(() => ({ had: null as Map<string, boolean> | null }));
  const placed = useMemo(() => {
    if (!on) return (last.had = null);
    const had = new Map<string, boolean>();
    const before = keep ? last.had?.get(keep) : undefined;
    if (keep && before !== undefined) had.set(keep, before);
    last.had = had;
    const kept = (row: InboxListRow) => {
      let sent = had.get(row.thread_id);
      if (sent === undefined) had.set(row.thread_id, (sent = !!row.last_sent));
      return sent;
    };
    // A new `by` each whole sort: List places its rows again by it (listView.ts `ListPlaces.by`).
    const by = (row: InboxListRow) => sentAt(row);
    sentBys.add(by);
    return { kept, by };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `last` is this hook's own holder.
  }, [on, listSort.epoch, keep, back.backs]);
  return useMemo(
    () =>
      placed
        ? {
            sort: { ...listSort, keep, by: placed.by },
            held: (listed, kept) => {
              for (const section of listed) for (const row of section.threads) placed.kept(row);
              return kept.map((section) => ({ ...section, threads: section.threads.filter(placed.kept) }));
            },
          }
        : { sort: listSort, held: null },
    [placed, keep, listSort],
  );
}

/** Tests only: a fresh page. */
export function resetSentViewForTests(): void {
  shownIn = null;
  emit();
}
