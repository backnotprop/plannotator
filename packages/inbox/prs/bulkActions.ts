/**
 * The bulk actions Reviews' picks and the Pull requests board share (the proposal's decision 1: one action module, so
 * both places do the same): each PR in turn through the single action's own route, never a new forge call.
 *
 *  - Merge: `POST /pulls/merge` at the head the window showed (the server asks the forge again first).
 *  - Approve: `POST /pulls/review`, `action: "approve"`, no words, at the head the window showed, as the PR page's
 *    Approve posts it; the server marks the PR reviewed at that head, and the window shows it at once.
 *  - Close: `POST /pulls/close`; its Undo reopens through `/pulls/reopen` (closedUndo.ts keeps it).
 *
 * One run at a time in the whole window: a run that starts while another runs (the board's and the list's, or a
 * toast's Undo) waits for it. One PR at a time within a run: the forges limit how fast one account writes, and a
 * stack's layers merge bottom-up only (bulkMerge.ts leaves the others out, with why). A run outlives the page that
 * started it: what is done stays done, the list is read again, and its toast still says how it went.
 */
import { useRef, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { InboxPull } from '@plannotator/core/inbox-types';
import { plural } from '@plannotator/core/inbox-format';
import { inboxApi, InboxApiError } from '../api';
import type { InboxToastModel } from '../components/Toast';
import { markReviewed, reviewedMarksNow, takeApproved } from '../pulls/reviewedMarks';
import { changeDocket, docketNow } from '../pulls/docket';
import { closedList, closedNames, CLOSE_UNDO_MS, reopenRefusedForGood, toastLead, type BulkVerb, type RunOutcome } from './bulkClose';
import { putBackClosed, takeClosed, type ClosedMarks } from './closedUndo';
import { refusedLine } from './bulkMerge';

export type Toast = (toast: Omit<InboxToastModel, 'id'>, ms: number) => void;

/** The run under way in the window: what it does and how far it is. */
export interface BulkRun {
  verb: BulkVerb;
  done: number;
  total: number;
}

let run: BulkRun | null = null;
let chain: Promise<unknown> = Promise.resolve();
/** Runs under way or queued; and which era they belong to (`forgetBulkRuns`). */
let waiting = 0;
let generation = 0;
const listeners = new Set<() => void>();
const publish = (next: BulkRun | null) => {
  run = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const read = () => run;

/** The run under way, or null, for a component: a bar offers no action while one runs. */
export function useBulkRun(): BulkRun | null {
  return useSyncExternalStore(subscribe, read, read);
}

/** The Inbox's words for a request that never got an answer (CloudflareSetup.tsx's), never the browser's own. */
export const UNREACHED_WORDS = 'Could not reach this Inbox.';

/** Why one PR of a run did not go: the server's or the forge's words; a request with no answer, the Inbox's. */
function whyNot(verb: BulkVerb, cause: unknown): string {
  if (cause instanceof InboxApiError) return cause.message || (verb === 'merge' ? 'The merge didn’t go.' : 'It didn’t go.');
  // fetch's own failure ("Failed to fetch", "Load failed", "NetworkError…"): no answer came.
  if (cause instanceof TypeError) return UNREACHED_WORDS;
  return cause instanceof Error && cause.message ? cause.message : verb === 'merge' ? 'The merge didn’t go.' : 'It didn’t go.';
}

/**
 * Each PR in turn, after any run before it; a refusal keeps its words (and code) and is never sent again by itself.
 * `went`: a PR the action took; `step`: the run reached the n-th of its PRs.
 */
export function runEach(verb: BulkVerb, list: readonly InboxPull[], send: (pull: InboxPull) => Promise<unknown>, went?: (pull: InboxPull) => void, step?: (done: number, total: number) => void): Promise<RunOutcome[]> {
  const era = generation;
  const go = async () => {
    const outcomes: RunOutcome[] = [];
    try {
      for (let i = 0; i < list.length; i++) {
        const pull = list[i]!;
        if (era === generation) publish({ verb, done: i + 1, total: list.length });
        step?.(i + 1, list.length);
        try {
          await send(pull);
          outcomes.push({ pull, ok: true });
          went?.(pull);
        } catch (cause) {
          outcomes.push({ pull, ok: false, why: whyNot(verb, cause), code: cause instanceof InboxApiError ? cause.code : undefined });
        }
      }
    } finally {
      if (era === generation && waiting === 1) publish(null);
    }
    return outcomes;
  };
  // None under way: it starts now (its first request goes in this very call); else after the last one queued.
  const turn = waiting === 0 ? go() : chain.then(go);
  waiting += 1;
  chain = turn.then(
    () => void (era === generation && (waiting -= 1)),
    () => void (era === generation && (waiting -= 1)),
  );
  return turn;
}

/**
 * How long after a confirm arms no press confirms it: Approve's and Merge's on Reviews' bar and on the board. Shorter
 * than a deliberate second press, longer than a double-click's second click or a held key's first repeat.
 */
export const CONFIRM_PAUSE_MS = 500;

/**
 * A confirm's second press must be its own: the press that arms it starts `CONFIRM_PAUSE_MS` in which no press
 * confirms; a double-click's second click (`detail > 1`) never does, nor a held Enter's or Space's repeat (its keydown
 * is stopped, so no click comes of it). A press it ignores leaves the confirm as it was.
 */
export function useDeliberateConfirm(): { arm: () => void; confirms: (event: { detail: number }) => boolean; onKeyDown: (event: ReactKeyboardEvent) => void } {
  const armedAt = useRef(0);
  return {
    arm: () => void (armedAt.current = Date.now()),
    confirms: (event) => event.detail <= 1 && Date.now() - armedAt.current >= CONFIRM_PAUSE_MS,
    onKeyDown: (event) => {
      if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
    },
  };
}

/** Tests only: no run under way or queued (a test may leave a request unanswered). */
export function forgetBulkRuns(): void {
  generation += 1;
  waiting = 0;
  chain = Promise.resolve();
  publish(null);
}

const ranListeners = new Set<() => void>();

/** Hear that a run from Reviews' list changed PRs on the forge (the board beside it reads them again). */
export function onPullsRan(listener: () => void): () => void {
  ranListeners.add(listener);
  return () => void ranListeners.delete(listener);
}

/** A run from Reviews' list changed PRs on the forge. */
export function pullsRan(): void {
  for (const listener of ranListeners) listener();
}

/** Merge one, as the tile's popover does: at the head the window showed, on the machine whose list has it. */
export function mergeOne(pull: InboxPull): Promise<unknown> {
  return inboxApi.pullMerge(pull.key, pull.head_sha ?? '', pull.machine ?? null);
}

/** Close one, as the board's Close does. */
export function closeOne(pull: InboxPull): Promise<unknown> {
  return inboxApi.pullClose(pull.key, pull.machine ?? null);
}

/**
 * Approve one, as the PR page's Approve posts it (PlatformPost.tsx through `submitPlatformReviewTargets`): no words,
 * at the head the window showed. The same approval already there (a reply that never came) went. A refusal throws
 * the forge's (or the Inbox's) words. What went is shown reviewed at once (the server marked it).
 */
export async function approveOne(pull: InboxPull): Promise<void> {
  const response = await inboxApi.pullReviewPost({ key: pull.key, head_sha: pull.head_sha, action: 'approve', body: '', fileComments: [], targetPrUrl: pull.url });
  const answer = (await response.json().catch(() => null)) as { error?: unknown; code?: unknown; submission?: { status?: unknown } } | null;
  const went = (response.ok && answer?.submission?.status === 'complete') || (response.status === 409 && answer?.code === 'already_posted');
  if (!went) throw new InboxApiError(response.status, typeof answer?.code === 'string' ? answer.code : 'pull_review_failed', typeof answer?.error === 'string' && answer.error ? answer.error : 'Failed to submit review');
  takeApproved(pull);
}

/** What a PR left out of a run says on its row: Merge's "Not merged: its checks are failing."; Approve's reason as it is. */
export function skippedWords(verb: 'merge' | 'approve', why: string): string {
  return verb === 'merge' ? `Not merged: ${why}.` : why;
}

/**
 * A run's summary toast: "Merged 2 pull requests · #412, #228 · 2 not merged, still selected" (the numbers as Close's
 * toast lists them, the first three and how many more); with none that went, only what stays.
 */
export function runToast(verb: 'merge' | 'approve', went: readonly InboxPull[], stayed: number): Omit<InboxToastModel, 'id'> {
  const not = stayed > 0 ? `${stayed} not ${verb === 'merge' ? 'merged' : 'approved'}, still selected` : null;
  if (went.length === 0) return { icon: 'warn', lead: not ?? '' };
  const list = closedList(closedNames(went, () => ''));
  return { icon: 'check', lead: `${verb === 'merge' ? 'Merged' : 'Approved'} ${plural(went.length, 'pull request')}`, detail: not ? `${list} · ${not}` : list };
}

/** What a Close of these takes with it (closedUndo.ts `ClosedMarks`), read before it closes. */
export function marksBeforeClose(pulls: readonly Pick<InboxPull, 'key'>[]): ClosedMarks {
  const docket = docketNow();
  const marks = reviewedMarksNow();
  return {
    docket: pulls.flatMap((pull) => (docket[pull.key] ? [pull.key] : [])),
    reviewed: pulls.flatMap((pull) => (marks[pull.key] ? [{ key: pull.key, sha: marks[pull.key]!.sha ?? null }] : [])),
  };
}

/**
 * Undo reopened these: put back what their Close took, through the docket's and the Reviewed mark's own routes, each
 * mark at the commit it was made at. Quiet: the marks show at once, and a write the server refuses changes nothing.
 */
export async function restoreClosedMarks(marks: ClosedMarks | undefined, reopened: ReadonlySet<string>): Promise<void> {
  if (!marks) return;
  const docket = marks.docket.filter((key) => reopened.has(key));
  const reviewed = marks.reviewed.filter(({ key }) => reopened.has(key));
  await Promise.all([
    docket.length > 0 ? changeDocket(docket.map((key) => ({ key })), true).catch(() => {}) : null,
    reviewed.length > 0 ? markReviewed(reviewed.map(({ key, sha }) => ({ key, head_sha: sha })), true).catch(() => {}) : null,
  ]);
}

/**
 * Close's Undo from a toast that is not the board's (the board's own reopens and reports in its select mode): reopens
 * exactly what that Close closed, once; one the server may still take later goes back to the board's Undo line. A
 * toast says what reopened, or the first refusal in its words.
 */
export async function reopenClosed(batchId: number, toast: Toast | undefined, refresh: () => void): Promise<void> {
  const batch = takeClosed(batchId);
  if (!batch) return;
  const outcomes = await runEach('reopen', batch.pulls, (pull) => inboxApi.pullReopen(pull.key, pull.machine ?? null));
  putBackClosed(batch, outcomes.flatMap((o) => (!o.ok && !reopenRefusedForGood(o.code) ? [o.pull] : [])));
  const reopened = outcomes.filter((o) => o.ok).length;
  const refused = outcomes.find((o) => !o.ok);
  if (reopened > 0) toast?.({ icon: 'check', about: `close ${batch.id}`, lead: toastLead('reopen', reopened) }, CLOSE_UNDO_MS);
  else if (refused && !refused.ok) toast?.({ icon: 'warn', lead: refusedLine(refused.pull, refused.why), wrap: true }, CLOSE_UNDO_MS);
  if (reopened === 0) return;
  await restoreClosedMarks(batch.marks, new Set(outcomes.flatMap((o) => (o.ok ? [o.pull.key] : []))));
  refresh();
}
