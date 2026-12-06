/**
 * The PRs a Merge from Reviews' picks just merged (ReviewsPickBar.tsx). Each row whose open PRs all went shows
 * merged at once, as a shipped row does: the merged PR icon and "Merged 4:17 PM", the time its merge was answered.
 * Only until the list is read again: a mark holds the very PR the list showed, so a new answer (new PRs) ends it and
 * the list's own rules take over (a merged PR leaves the open list).
 *
 * The rows turn in the order their merges were answered (mergedTurn.ts), at least `MERGED_TIMING.staggerMs` apart, and
 * the list is read again only `MERGED_TIMING.holdMs` after the last of them merged (`useReadAfterHold`), so they are
 * seen merged before they leave. A row merged here can no longer be picked (reviewPicks.tsx).
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { InboxPull, InboxReviewRow } from '@plannotator/core/inbox-types';
import { rowOpenPulls } from './docket';

/** How long rows merged here stay in the list after the last one merged; how far apart rows answered together turn. */
export const MERGED_TIMING = { holdMs: 1_200, staggerMs: 60 };

/** A row merged here: when (the last of its PRs), and how long after its answer its turn into merged starts. */
export interface MergedHere {
  at: string;
  delay: number;
}

type Marks = ReadonlyMap<string, { pull: InboxPull; at: string; delay: number }>;

let merged: Marks = new Map();
/** When the last merge here was answered, and when the last row's turn starts (Date.now()). */
let lastAnswered = -Infinity;
let lastTurn = -Infinity;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const read = () => merged;

/** This PR merged now (its merge was answered). */
export function noteMergedHere(pull: InboxPull, at: string = new Date().toISOString()): void {
  const now = Date.now();
  const turn = Math.max(now, lastTurn + MERGED_TIMING.staggerMs);
  lastAnswered = now;
  lastTurn = turn;
  merged = new Map(merged).set(pull.key, { pull, at, delay: turn - now });
  for (const listener of listeners) listener();
}

/** Every mark: what reads several rows (the picks) reads them once. */
export function useMergedHereMarks(): Marks {
  return useSyncExternalStore(subscribe, read, read);
}

/** When the row's open PRs all merged here (the last one's), while the list still shows those PRs; else null. */
export function rowMergedHere(row: InboxReviewRow, marks: Marks): MergedHere | null {
  if (marks.size === 0) return null;
  let found: MergedHere | null = null;
  for (const pull of rowOpenPulls(row)) {
    const mark = marks.get(pull.key);
    if (!mark || mark.pull !== pull) return null;
    if (!found || mark.at > found.at) found = { at: mark.at, delay: mark.delay };
  }
  return found;
}

export function useRowMergedHere(row: InboxReviewRow): MergedHere | null {
  return rowMergedHere(row, useMergedHereMarks());
}

/** How much of the hold is left: rows merged here stay until `holdMs` after the last merge was answered. */
export const mergedHoldLeft = (now: number = Date.now()): number => Math.max(0, lastAnswered + MERGED_TIMING.holdMs - now);

/**
 * The list's reads after a run: `later` reads once the hold is over (at once with nothing merged lately; a later ask
 * replaces one still waiting), `now` reads at once and drops one waiting (the person's refresh). Nothing waits past
 * the page: leaving it drops the read (the page reads when it opens again).
 */
export function useReadAfterHold(readList: () => void): { later: () => void; now: () => void } {
  const readRef = useRef(readList);
  readRef.current = readList;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );
  return useMemo(() => {
    const drop = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
    return {
      later: () => {
        drop();
        const left = mergedHoldLeft();
        if (left === 0) return readRef.current();
        timer.current = setTimeout(() => {
          timer.current = null;
          readRef.current();
        }, left);
      },
      now: () => {
        drop();
        readRef.current();
      },
    };
  }, []);
}

/** Tests only: nothing merged here. */
export function forgetMergedHere(): void {
  merged = new Map();
  lastAnswered = -Infinity;
  lastTurn = -Infinity;
  for (const listener of listeners) listener();
}
