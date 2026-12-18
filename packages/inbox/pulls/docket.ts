/**
 * The docket (the owner's ask, 2026-12-02: "A filter in the code review list: Docket. Select a group of PRs to add to
 * current docket. Focus on reviewing those."; server's inbox-pull-docket.ts, `POST /api/inbox/pulls/docket`). One
 * docket: the person puts PRs in and takes them out from a Reviews row's menu or the PR's page; Reviews' Filter has a
 * Docket view that shows only those, with how many of them are marked reviewed, and the PR board beside it follows. A
 * PR seen merged or closed leaves it by itself (the server's read). Nothing goes to the forge.
 *
 * The docket the window shows: the latest answer's (`docket` on `GET /api/inbox/pulls` and `/reviews`, fed in by
 * usePulls), with the changes made here over it until an answer says so too, as Hide's are (hiddenPulls.ts). A write
 * that fails puts the PRs back and throws the server's words.
 */
import { useSyncExternalStore } from 'react';
import { inboxPullIsOpen, type InboxPull, type InboxPullDocketEntry, type InboxReviewRow } from '@plannotator/core/inbox-types';
import { post } from '../api';
import { inboxUrl } from '../inboxUrl';
import { HIDDEN_GIVE_UP_MS, HIDDEN_SETTLE_MS, HIDE_UNDO_MS, type Toast } from './hiddenPulls';
import { reviewedLook, type ReviewedMarks } from './reviewedMarks';

export type Docket = Readonly<Record<string, InboxPullDocketEntry>>;
/** A change made here the answers may not show yet: in or out, and when (ms). */
type Change = { on: boolean; at: string; since: number };

const NONE: Docket = {};
let server: Docket = NONE;
let pending = new Map<string, Change>();
let shown: Docket = NONE;
const listeners = new Set<() => void>();

const draw = () => {
  if (pending.size === 0) shown = server;
  else {
    const next: Record<string, InboxPullDocketEntry> = { ...server };
    for (const [key, change] of pending) {
      if (change.on) next[key] = server[key] ?? { at: change.at };
      else delete next[key];
    }
    shown = next;
  }
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const read = () => shown;

export const DOCKET_WORD = 'Docket';
export const ADD_TO_DOCKET = 'Add to docket';
export const REMOVE_FROM_DOCKET = 'Remove from docket';

/** Tests only: forget the docket and every change (each test starts with none). */
export function forgetDocket(): void {
  server = NONE;
  pending = new Map();
  draw();
}

/** The docket the window shows now (outside React). */
export function docketNow(): Docket {
  return shown;
}

/** The docket the window shows now, for a component. */
export function useDocket(): Docket {
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * An answer came with the docket (absent: an older Inbox, nothing learnt). A change made here holds for
 * `HIDDEN_SETTLE_MS` whatever it says (an answer read before the write landed), then until an answer agrees, and never
 * past `HIDDEN_GIVE_UP_MS`.
 */
export function takeDocket(docket: Docket | undefined, now = Date.now()): void {
  if (!docket) return;
  server = docket;
  for (const [key, change] of [...pending]) {
    const age = now - change.since;
    const agrees = Object.hasOwn(docket, key) === change.on;
    if (age >= HIDDEN_GIVE_UP_MS || (age >= HIDDEN_SETTLE_MS && agrees)) pending.delete(key);
  }
  draw();
}

/** A row's open PRs (never a merged or closed layer of its stack): what the docket is read for. */
export function rowOpenPulls(row: InboxReviewRow): InboxPull[] {
  return row.stacks.flatMap((stack) => stack.layers.filter((layer) => row.pull_keys.includes(layer.key) && inboxPullIsOpen(layer)));
}

/** A row is in the docket when any of its open PRs is (a stack's row, any open layer). */
export function rowInDocket(row: InboxReviewRow, docket: Docket): boolean {
  return rowOpenPulls(row).some((pull) => Object.hasOwn(docket, pull.key));
}

/** What a row's menu offers: "Add to docket" unless every open PR is in it, "Remove from docket" while any is. */
export function docketChoices(pulls: readonly Pick<InboxPull, 'key'>[], docket: Docket): { add: boolean; remove: boolean } {
  const inIt = pulls.filter((pull) => Object.hasOwn(docket, pull.key)).length;
  return { add: pulls.length > 0 && inIt < pulls.length, remove: inIt > 0 };
}

/**
 * The Docket view's progress over the rows it shows: their open PRs in the docket (`of`), and how many of those are
 * marked reviewed at their head now (`reviewed`; a mark with new commits since does not count).
 */
export function docketProgress(rows: readonly InboxReviewRow[], docket: Docket, marks: ReviewedMarks): { reviewed: number; of: number } {
  const seen = new Map<string, InboxPull>();
  for (const row of rows) for (const pull of rowOpenPulls(row)) if (Object.hasOwn(docket, pull.key)) seen.set(pull.key, pull);
  let reviewed = 0;
  for (const pull of seen.values()) if (reviewedLook(marks[pull.key], pull.head_sha) === 'reviewed') reviewed++;
  return { reviewed, of: seen.size };
}

/** "3 of 7 reviewed". */
export function docketProgressWords(progress: { reviewed: number; of: number }): string {
  return `${progress.reviewed} of ${progress.of} reviewed`;
}

/** Put these PRs in the docket (`on`) or take them out: shown at once; a refused write puts them back and throws. */
export async function changeDocket(pulls: readonly Pick<InboxPull, 'key'>[], on: boolean, now = new Date()): Promise<void> {
  if (pulls.length === 0) return;
  const was = new Map(pulls.map((pull) => [pull.key, pending.get(pull.key)] as const));
  const ours = new Map<string, Change>();
  for (const pull of pulls) {
    const change = { on, at: now.toISOString(), since: now.getTime() };
    ours.set(pull.key, change);
    pending.set(pull.key, change);
  }
  draw();
  // Only what is still this write's own is touched once it answers: a later press on the same PR wins.
  const stillOurs = (key: string) => pending.get(key) === ours.get(key);
  try {
    const answer = await post<{ docket: Record<string, InboxPullDocketEntry> }>(inboxUrl('/pulls/docket'), { keys: pulls.map((pull) => pull.key), on });
    if (answer.docket && [...ours.keys()].every(stillOurs)) server = answer.docket;
    draw();
  } catch (cause) {
    for (const pull of pulls) {
      if (!stillOurs(pull.key)) continue;
      const before = was.get(pull.key);
      if (before) pending.set(pull.key, before);
      else pending.delete(pull.key);
    }
    draw();
    throw cause;
  }
}

/** `changeDocket` for a press: no toast when it lands (the mark shows); a refusal is a warning toast in the server's words. */
export async function changeDocketWithToast(pulls: readonly Pick<InboxPull, 'key'>[], on: boolean, toast: Toast | undefined): Promise<boolean> {
  try {
    await changeDocket(pulls, on);
    return true;
  } catch (cause) {
    if (cause instanceof Error && cause.message) toast?.({ icon: 'warn', lead: cause.message, wrap: true }, HIDE_UNDO_MS);
    return false;
  }
}
