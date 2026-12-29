/**
 * The list's view: Simple list, every thread in one list newest first, or Agents (agentsView/). A choice in the list's
 * ⋮ menu, remembered per browser as a cookie through `storage`, never on the server. Smart groups, the list in section
 * bands, was removed on 2026-12-21: a browser that kept it ("grouped") reads as Simple list.
 *
 * The list never hides a thread: every section's rows are in it. Snoozed rows stay in their folded Snoozed band under
 * the list, and archived threads stay out.
 *
 * Held order (held.ts): the list on screen moves only when it settles. A row keeps its place while it keeps its group,
 * however its time changes in place (the person's Send in the open thread, Mark read's note); only a settle
 * (`ListSort`: Show, a close, a refresh, another folder) sorts the whole list again, newest first. A row that joins a
 * group (it settled there alone, or is new) takes its place by its time.
 *
 * This file holds no routes or server calls, so another host can share the rule.
 */
import { useMemo, useSyncExternalStore } from 'react';
import type { InboxListGroupId, InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import { INBOX_SHIPPING_BAND, shipItOn } from '@plannotator/core/inbox-ship-it';
import { INBOX_DONE_BAND, inboxRowArchived } from '@plannotator/core/inbox-types';
import { storage } from '@plannotator/ui/utils/storage';
import { foldedBand } from './held';
import { countListViewSwitched } from './listUsage';
import type { PriorityInfo } from './priorityView/model';

export type ListView = 'list' | 'agents';

export const LIST_VIEW_COOKIE = 'plannotator-inbox-list-view';

/**
 * The ⋮ menu's words: the group's label and its choices, in their order. Agents (the owner, 2026-11-19, design A
 * "Agents that open"; agentsView/): the list as the person's agents, each with its threads under it.
 */
export const LIST_VIEW_LABEL = 'View';
export const LIST_VIEW_OPTIONS: ReadonlyArray<{ value: ListView; label: string }> = [
  { value: 'list', label: 'Simple list' },
  { value: 'agents', label: 'Agents' },
];

/** The view this browser picked, else Simple list. */
export function readListView(): ListView {
  try {
    return storage.getItem(LIST_VIEW_COOKIE) === 'agents' ? 'agents' : 'list';
  } catch {
    return 'list';
  }
}

const listeners = new Set<() => void>();
/** The choice on this page: read from the cookie once, then each pick (a page with no cookies keeps its own). */
let current: ListView | null = null;
const read = (): ListView => (current ??= readListView());

/** Remember the choice for every list on the page. */
export function writeListView(view: ListView): void {
  // The anonymous usage totals (listUsage.ts): that the view was switched, never to or from what.
  if ((current ?? readListView()) !== view) countListViewSwitched();
  try {
    storage.setItem(LIST_VIEW_COOKIE, view);
  } catch {
    // A page with no cookies: the choice holds until it reloads.
  }
  if (current === view) return;
  current = view;
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const simple = (): ListView => 'list';
const ignore = () => () => {};
const noChange = () => {};

/**
 * The view and its setter, read before the first paint. `remember` false
 * (the onboarding tour, as its look and its sidebar ignore this browser's choices): Simple list, nothing read or written.
 */
export function useListView(remember = true): [ListView, (view: ListView) => void] {
  const view = useSyncExternalStore(remember ? subscribe : ignore, remember ? read : simple, simple);
  return [view, remember ? writeListView : noChange];
}

/** Tests only: a fresh page that has read nothing. */
export function resetListViewForTests(): void {
  current = null;
  for (const listener of [...listeners]) listener();
}

/**
 * When the list on screen was last sorted whole (App.tsx): `epoch` moves on every settle and adopt (Show, a close,
 * a refresh, another folder), never for a row shown in place or one row moved alone. `keep`: a thread whose row keeps
 * its place through that sort (the open thread beside a title refresh, held.ts `adoptKeepingOpen`).
 */
export interface ListSort {
  epoch: number;
  keep: string | null;
  /**
   * The time a row is placed by; absent: its `last_at`. Recent activity's (listFilterRecent.ts): when the person last
   * acted there. Set, InboxList draws List's one list whatever the view.
   */
  by?: (row: InboxListRow) => string;
  /** The Priority view's (priorityView/): `by` is then a place, never a time, and each row draws as a Priority row. */
  priority?: ReadonlyMap<string, PriorityInfo>;
  /** Priority's rows below the ranked ones: those waiting under two weeks, then the older. */
  waiting?: (row: InboxListRow) => 'waiting' | 'old' | null;
  /** Priority: when each row below the ranked ones began to wait, the time it shows; empty for a ranked one. */
  since?: (row: InboxListRow) => string;
  /** All: no folded band, Shipping's rows by their time too. */
  whole?: boolean;
}

/** Each row's place in List: the time it is sorted by, and the group it had when it took it. */
export interface ListPlaces {
  epoch: number;
  keys: ReadonlyMap<string, { key: string; group: InboxListGroupId }>;
  /** The `ListSort.by` they were placed by: another one sorts the list whole. */
  by?: ListSort['by'];
  /** Placed by Priority's keys, never to be read beside a time. */
  ranked?: boolean;
}

export interface FlatRow {
  row: InboxListRow;
  /** The group the row is drawn in by the held list (held.ts `drawnSection`): what its actions read. */
  drawn: InboxListGroupId;
}

/**
 * List's rows: every group's rows but the Snoozed and Done bands', newest first (ties on the thread id, as the server sorts a
 * section), each placed by the time it had when it took its place (`places`) unless the list was sorted whole since
 * (`sort`) or it changed group. Returns the rows and the places to keep for the next call. Pure.
 */
export function flatRows(sections: readonly InboxListSection[], places: ListPlaces | null, sort: ListSort): { rows: FlatRow[]; places: ListPlaces } {
  const sorted = places === null || places.epoch !== sort.epoch || places.by !== sort.by;
  const keys = new Map<string, { key: string; group: InboxListGroupId }>();
  const rows: Array<FlatRow & { key: string }> = [];
  for (const section of sections) {
    if (foldedBand(section.id)) continue;
    for (const row of section.threads) {
      const old = places?.keys.get(row.thread_id);
      const holds = old !== undefined && old.group === section.id && (!sorted || (row.thread_id === sort.keep && !sort.priority && !places!.ranked));
      const key = holds ? old.key : sort.by ? sort.by(row) : row.last_at;
      keys.set(row.thread_id, { key, group: section.id });
      rows.push({ row, drawn: section.id, key });
    }
  }
  rows.sort((left, right) => right.key.localeCompare(left.key) || left.row.thread_id.localeCompare(right.row.thread_id));
  return { rows: rows.map(({ row, drawn }) => ({ row, drawn })), places: { epoch: sort.epoch, keys, by: sort.by, ranked: !!sort.priority } };
}

const shippingQuiet = (section: InboxListSection, row: InboxListRow) => section.id === 'quiet' && shipItOn(row.ship_it) && !inboxRowArchived(row);

/**
 * List has no Quiet to put a thread set to Ship it in (core inbox-ship-it.ts): while it ships and waits on nobody, it
 * is drawn in the folded Shipping band between Snoozed and Done, newest first, there only while it holds a row.
 * Asking, stuck or shipped, it is placed as any row. Pure.
 */
export function shippingPile(sections: readonly InboxListSection[]): readonly InboxListSection[] {
  const shipping = sections.flatMap((section) => section.threads.filter((row) => shippingQuiet(section, row)));
  if (shipping.length === 0) return sections;
  const out = sections.map((section) => (section.id === 'quiet' ? { ...section, threads: section.threads.filter((row) => !shippingQuiet(section, row)) } : section));
  const at = out.findIndex((section) => section.id === INBOX_DONE_BAND.id);
  const pile = { ...INBOX_SHIPPING_BAND, threads: shipping.sort((l, r) => r.last_at.localeCompare(l.last_at) || l.thread_id.localeCompare(r.thread_id)) };
  return at < 0 ? [...out, pile] : [...out.slice(0, at), pile, ...out.slice(at)];
}

/** The sections List draws: `shippingPile` while it shows, the sections as they are otherwise. */
export function useListSections(sections: readonly InboxListSection[], asList: boolean): readonly InboxListSection[] {
  return useMemo(() => (asList ? shippingPile(sections) : sections), [sections, asList]);
}
