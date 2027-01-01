/**
 * "An agent curates" in the list: the super thread the list shows when it is one the agent reads (the sidebar's press,
 * `ListFilter.supers`), its threads as one band ("Brought to you"), and the quiet entry open in the pane (QuietPane.tsx).
 * An "Event per thread" super thread's list stays exactly as it is.
 */
import { useSyncExternalStore } from 'react';
import type { InboxListSection } from '@plannotator/core/inbox-types';
import type { QuietEntry } from './curateApi';
import type { SuperRecord } from './superStore';
import { SUPER_WORDS as W } from './words';

/** The list shows exactly one super thread and an agent reads its events: its record, else null. */
export function curatedShown(supers: readonly string[] | undefined, records: readonly SuperRecord[] | null): SuperRecord | null {
  if (!supers || supers.length !== 1 || !records) return null;
  const record = records.find((r) => r.id === supers[0]);
  return record?.reach === 'needs_me' ? record : null;
}

/**
 * Its threads in the order the groups drew them: "Brought to you" (the agent or the person brought them), then
 * "Landed as they are" (they came while no agent could read them); the Snoozed band and Priority's Waiting on you stay.
 */
export function broughtSections(sections: readonly InboxListSection[]): InboxListSection[] {
  const bands = sections.filter((s) => s.id === 'snoozed' || s.id === 'waits');
  const threads = sections.filter((s) => !bands.includes(s)).flatMap((s) => s.threads);
  const brought: InboxListSection = { id: 'new', label: W.broughtBand, threads: threads.filter((t) => !t.super?.landed) };
  const landed: InboxListSection = { id: 'landed', label: W.landedBand, threads: threads.filter((t) => t.super?.landed) };
  return [...(landed.threads.length > 0 ? [brought, landed].filter((s) => s.threads.length > 0) : [brought]), ...bands];
}

/** The quiet entry open in the pane (not a thread: no route), with the super thread it is in and its agent's name. */
export type QuietOpen = { superId: string; entry: QuietEntry; by: string } | null;
let open: QuietOpen = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export function openQuietEntry(next: QuietOpen): void {
  if (next === open) return;
  open = next;
  for (const listener of [...listeners]) listener();
}
export const useQuietOpen = (): QuietOpen => useSyncExternalStore(subscribe, () => open, () => null);
/** The id of the entry open now (a bring's answer checks the person has not moved on), or null. */
export const quietOpenId = (): string | null => open?.entry.id ?? null;
