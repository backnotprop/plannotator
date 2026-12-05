/**
 * The PRs a Merge from Reviews' picks just merged (ReviewsPickBar.tsx). Each row whose open PRs all went shows
 * merged at once, as a shipped row does: the merged PR icon and "Merged 4:17 PM", the time its merge was answered.
 * Only until the list is read again: a mark holds the very PR the list showed, so a new answer (new PRs) ends it and
 * the list's own rules take over (a merged PR leaves the open list).
 */
import { useSyncExternalStore } from 'react';
import type { InboxPull, InboxReviewRow } from '@plannotator/core/inbox-types';
import { rowOpenPulls } from './docket';

let merged: ReadonlyMap<string, { pull: InboxPull; at: string }> = new Map();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const read = () => merged;

/** This PR merged now (its merge was answered). */
export function noteMergedHere(pull: InboxPull, at: string = new Date().toISOString()): void {
  merged = new Map(merged).set(pull.key, { pull, at });
  for (const listener of listeners) listener();
}

/** When the row's open PRs all merged here (the last one's time), while the list still shows those PRs; else null. */
export function useRowMergedHere(row: InboxReviewRow): string | null {
  const marks = useSyncExternalStore(subscribe, read, read);
  if (marks.size === 0) return null;
  const pulls = rowOpenPulls(row);
  let at: string | null = null;
  for (const pull of pulls) {
    const mark = marks.get(pull.key);
    if (!mark || mark.pull !== pull) return null;
    if (!at || mark.at > at) at = mark.at;
  }
  return at;
}

/** Tests only: nothing merged here. */
export function forgetMergedHere(): void {
  merged = new Map();
  for (const listener of listeners) listener();
}
