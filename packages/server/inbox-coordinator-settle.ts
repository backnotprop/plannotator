/**
 * What a stopped coordinator leaves behind (docs/agent-guides/inbox-coordinator.md, "The person stops it"). While it
 * lives, the threads it holds stay out of the person's main list, the finished ones too. Ended, it hides nothing: every
 * thread it had finished would come back to the Inbox at once, to be archived one by one. So its finished threads are
 * archived as it ends, and only those with work left, or something for the person, come back.
 *
 * Finished is what its `close` calls finished (`coordinatorThreadFinished`). Archiving is the ordinary one: Unarchive
 * brings a thread back, and so does anything its agent writes later. No agent is stopped.
 */
import { inboxHasUnsent, inboxSectionWaitsOnPerson } from "@plannotator/core/inbox-types";
import type { InboxCoordinator, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { questionsOf, waiting, workStateOf, type CoordinatorThreadIn } from "@plannotator/shared/inbox/coordinator-view";
import { coordinatorThreadFinished } from "./inbox-coordinator-close";

/** How long Stop waits for linked computers to take their archives; a slower one takes them after it. */
export const COORDINATOR_SETTLE_WAIT_MS = 2_000;

export interface CoordinatorSettleDeps {
  /** Its threads as its commands read them, a linked computer's too. */
  threads: (entries: readonly InboxCoordinatorThread[]) => CoordinatorThreadIn[];
  /** The person has an unsent reply in the thread. */
  drafted: (threadId: string) => boolean;
  /** Another coordinator than this one, not ended, holds the thread now. */
  heldByAnother: (threadId: string, coordinator: string) => boolean;
  archiveHere: (threadId: string) => void;
  /** On the linked computer it lives on; one that is away takes it when it is back. */
  archiveThere: (threadId: string) => Promise<unknown>;
  log: (line: string) => void;
  waitMs?: number;
}

/** Nothing in the thread is left to do or waits on the person, and they did not put it somewhere themselves (Snoozed, Priority). */
export function settledThread(t: CoordinatorThreadIn, now: number): boolean {
  const { row } = t;
  // Archived already, or archived and written to since: words they have not seen come back as they do from any archive.
  if (!row || row.resolved_at !== null || row.snoozed || row.priority != null) return false;
  // Anything else that is theirs to do or to send, on whichever computer the thread lives.
  if (inboxSectionWaitsOnPerson(row.section) || row.guide_unanswered === true || inboxHasUnsent(row.unsent)) return false;
  // One it only took over is the person's or another agent's own thread: what they have not read in it comes back.
  if (t.entry.how === "adopted" && row.unseen > 0) return false;
  // Marked done, then written to again: its agent is at work on it.
  if (row.run === "working" || row.run === "starting") return false;
  const state = workStateOf(t, now);
  const asks = questionsOf(t).some(waiting);
  if (state === "needs_person" || asks) return false;
  const steps = row.steps_progress;
  return coordinatorThreadFinished(t.entry, { state, stepsLeft: steps ? Math.max(0, steps.total - steps.done) : 0, asks });
}

/** Archives its finished threads, just before it ends. Never in Stop's way: one that cannot be archived comes back to the Inbox. */
export function createCoordinatorSettle(deps: CoordinatorSettleDeps) {
  return async (c: InboxCoordinator): Promise<void> => {
    const failed = (threadId: string, error: unknown) => deps.log(`[coordinator] ${c.id}: ${threadId} was not archived as it ended: ${error instanceof Error ? error.message : String(error)}`);
    let finished: CoordinatorThreadIn[];
    try {
      const entries = c.managed.filter((m) => !m.released_at && !deps.heldByAnother(m.thread_id, c.id));
      const now = Date.now();
      finished = entries.length ? deps.threads(entries).filter((t) => settledThread(t, now) && !deps.drafted(t.entry.thread_id)) : [];
    } catch (error) {
      return deps.log(`[coordinator] ${c.id}: its threads could not be read as it ended: ${error instanceof Error ? error.message : String(error)}`);
    }
    const ids = (there: boolean) => [...new Set(finished.filter((t) => !!t.entry.machine === there).map((t) => t.entry.thread_id))];
    const far = ids(true);
    if (far.length) {
      const sent = Promise.all(far.map((id) => deps.archiveThere(id).catch((error) => failed(id, error))));
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([sent, new Promise<void>((done) => (timer = setTimeout(done, deps.waitMs ?? COORDINATOR_SETTLE_WAIT_MS)))]);
      clearTimeout(timer);
    }
    // Last, with nothing awaited after them: they and the end reach the windows together.
    for (const id of ids(false)) {
      try {
        deps.archiveHere(id);
      } catch (error) {
        failed(id, error);
      }
    }
  };
}
