/**
 * The Reviewed mark (the owner's ask, 2026-12-02: "add a reviewed switched for all PRs, reviewed on/off"; server's
 * inbox-pull-reviewed.ts, `POST /api/inbox/pulls/reviewed`). The person marks a PR reviewed, or not, from a Reviews
 * row's menu or the PR's page; approving it from the Inbox marks it too. A row whose PRs are all marked says
 * "Reviewed", or "New commits" once one of them moved on from the head it was marked at (the mark is kept until it is
 * made again). Marking never moves a row between groups. Nothing goes to the forge.
 *
 * The marks the window shows: the latest answer's (`marked_reviewed` on `GET /api/inbox/pulls` and `/reviews`, fed in
 * by usePulls), with the changes made here over them until an answer says so too, as Hide's are (hiddenPulls.ts).
 * A write that fails puts the marks back and throws the server's words.
 */
import { useSyncExternalStore } from 'react';
import type { InboxPull, InboxPullReviewedMark } from '@plannotator/core/inbox-types';
import { post } from '../api';
import { inboxUrl } from '../inboxUrl';
import { HIDDEN_GIVE_UP_MS, HIDDEN_SETTLE_MS, HIDE_UNDO_MS, type Toast } from './hiddenPulls';

export type ReviewedMarks = Readonly<Record<string, InboxPullReviewedMark>>;
/** What a row or a PR shows: marked at its head now, or marked at a head it has moved on from. */
export type ReviewedLook = 'reviewed' | 'new_commits';
type MarkPull = Pick<InboxPull, 'key'> & { head_sha?: string | null };
/** A change made here the answers may not show yet: the mark (null: taken off), and when (ms). */
type Change = { mark: InboxPullReviewedMark | null; since: number };

const NONE: ReviewedMarks = {};
let server: ReviewedMarks = NONE;
let pending = new Map<string, Change>();
let shown: ReviewedMarks = NONE;
const listeners = new Set<() => void>();

const draw = () => {
  if (pending.size === 0) shown = server;
  else {
    const next: Record<string, InboxPullReviewedMark> = { ...server };
    for (const [key, change] of pending) {
      if (change.mark) next[key] = change.mark;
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

/** Tests only: forget every mark and change (each test starts with none). */
export function forgetReviewedMarks(): void {
  server = NONE;
  pending = new Map();
  draw();
}

/** The marks the window shows now (outside React). */
export function reviewedMarksNow(): ReviewedMarks {
  return shown;
}

/** The marks the window shows now, for a component. */
export function useReviewedMarks(): ReviewedMarks {
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * An answer came with the marks (absent: an older Inbox, nothing learnt). A change made here holds for
 * `HIDDEN_SETTLE_MS` whatever it says (an answer read before the write landed), then until an answer agrees, and never
 * past `HIDDEN_GIVE_UP_MS`.
 */
export function takeReviewedMarks(marks: ReviewedMarks | undefined, now = Date.now()): void {
  if (!marks) return;
  server = marks;
  for (const [key, change] of [...pending]) {
    const age = now - change.since;
    const agrees = Object.hasOwn(marks, key) === (change.mark !== null);
    if (age >= HIDDEN_GIVE_UP_MS || (age >= HIDDEN_SETTLE_MS && agrees)) pending.delete(key);
  }
  draw();
}

/** One PR's look at its head now: none when it is not marked; "New commits" when marked at another known head. */
export function reviewedLook(mark: InboxPullReviewedMark | null | undefined, headSha: string | null | undefined): ReviewedLook | null {
  if (!mark) return null;
  return mark.sha && headSha && mark.sha !== headSha.toLowerCase() ? 'new_commits' : 'reviewed';
}

/** A row's look over its open PRs: only when every one is marked; "New commits" when any of them moved on. */
export function pullsLook(pulls: readonly MarkPull[], marks: ReviewedMarks): ReviewedLook | null {
  if (pulls.length === 0) return null;
  let look: ReviewedLook = 'reviewed';
  for (const pull of pulls) {
    const one = reviewedLook(marks[pull.key], pull.head_sha);
    if (!one) return null;
    if (one === 'new_commits') look = one;
  }
  return look;
}

/**
 * What a row's menu offers for its open PRs: "Mark reviewed" unless every one is marked at its head now, and "Mark
 * not reviewed" while any is marked (so a mark with new commits offers both).
 */
export function markChoices(pulls: readonly MarkPull[], marks: ReviewedMarks): { mark: boolean; unmark: boolean } {
  return { mark: pullsLook(pulls, marks) !== 'reviewed', unmark: pulls.some((pull) => !!marks[pull.key]) };
}

export const MARK_REVIEWED = 'Mark reviewed';
export const MARK_NOT_REVIEWED = 'Mark not reviewed';
export const REVIEWED_WORD = 'Reviewed';
export const NEW_COMMITS_WORD = 'New commits';

/**
 * Mark these PRs reviewed at their heads (`on`), or take their marks off: shown at once; a refused write puts them
 * back and throws. The window sends the head it shows for each, which the server stamps (its own only when none went).
 * A later press on the same PR wins: when this write lands or fails, only a change this call made and nothing replaced
 * since is touched, so a quick on-then-off never shows "Reviewed" again from the first write's answer.
 */
export async function markReviewed(pulls: readonly MarkPull[], on: boolean, now = new Date()): Promise<void> {
  if (pulls.length === 0) return;
  const was = new Map(pending);
  const at = now.toISOString();
  const mine = new Map<string, Change>();
  for (const pull of pulls) {
    const change: Change = { mark: on ? { at, sha: pull.head_sha?.toLowerCase() ?? null } : null, since: now.getTime() };
    mine.set(pull.key, change);
    pending.set(pull.key, change);
  }
  draw();
  const stillMine = (key: string) => pending.get(key) === mine.get(key);
  try {
    const heads = Object.fromEntries(pulls.flatMap((pull) => (pull.head_sha ? [[pull.key, pull.head_sha]] : [])));
    const answer = await post<{ marked_reviewed: Record<string, InboxPullReviewedMark> }>(inboxUrl('/pulls/reviewed'), { keys: pulls.map((pull) => pull.key), on, ...(on ? { heads } : {}) });
    // The server's stamp replaces the window's guess; the change still holds over older answers.
    const marked = answer.marked_reviewed ?? {};
    for (const pull of pulls) {
      if (!on || !marked[pull.key] || !stillMine(pull.key)) continue;
      const change: Change = { mark: marked[pull.key]!, since: now.getTime() };
      mine.set(pull.key, change);
      pending.set(pull.key, change);
    }
    server = marked;
    draw();
  } catch (cause) {
    for (const pull of pulls) {
      if (!stillMine(pull.key)) continue;
      const before = was.get(pull.key);
      if (before) pending.set(pull.key, before);
      else pending.delete(pull.key);
    }
    draw();
    throw cause;
  }
}

/**
 * The server marked this PR reviewed itself: an approval from the Inbox marks it at the head approved (the review
 * route). Shown at once, as a mark made here, until an answer says so too.
 */
export function takeApproved(pull: Pick<InboxPull, 'key'> & { head_sha?: string | null }, now = new Date()): void {
  pending.set(pull.key, { mark: { at: now.toISOString(), sha: pull.head_sha?.toLowerCase() ?? null }, since: now.getTime() });
  draw();
}

/** `markReviewed` for a press: no toast when it lands (the mark shows); a refusal is a warning toast in the server's words. */
export async function markReviewedWithToast(pulls: readonly MarkPull[], on: boolean, toast: Toast | undefined): Promise<boolean> {
  try {
    await markReviewed(pulls, on);
    return true;
  } catch (cause) {
    if (cause instanceof Error && cause.message) toast?.({ icon: 'warn', lead: cause.message, wrap: true }, HIDE_UNDO_MS);
    return false;
  }
}
