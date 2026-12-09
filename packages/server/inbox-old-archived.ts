/**
 * Settings → Storage's "Delete old archived threads" (#4776): every archived thread, in every project, whose last
 * message is older than an age, deleted in one go through the store's own thread delete (`InboxStore.deleteThreads`,
 * the path Delete from Inbox takes for one thread: messages, questions, annotations and unused blobs all go).
 *
 * Archived is the list's rule (`inboxRowArchived`): resolved and not come back. A thread that is not archived is never
 * touched, and a ghost thread (Swarm) is never one on its own: it goes with its parent, and its size and last message
 * count toward its parent's.
 */
import { inboxRowArchived } from "@plannotator/core/inbox-types";
import { isInboxGhostRoot } from "@plannotator/core/inbox-swarm-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";

/** The ages the window offers: 30 days, 90 days, a year. */
export const OLD_ARCHIVED_DAYS = [30, 90, 365] as const;
const DAY_MS = 24 * 3600_000;

export interface OldArchivedAge {
  days: number;
  threads: number;
  bytes: number;
}

interface Candidate {
  thread_id: string;
  last: number;
  bytes: number;
}

/** Every archived thread with its last message's time and its size on disk (its ghost threads' too). */
function archivedThreads(store: InboxStore): Candidate[] {
  const bytesOf = new Map<string, number>();
  const ghostsOf = new Map<string, string[]>();
  for (const project of store.diskUsage().projects) {
    for (const thread of project.threads) {
      bytesOf.set(thread.thread_id, thread.bytes);
      const root = store.message(thread.thread_id);
      if (!root || root.id !== root.thread_id || !isInboxGhostRoot(root)) continue;
      ghostsOf.set(root.ghost_of!, [...(ghostsOf.get(root.ghost_of!) ?? []), root.id]);
    }
  }
  const out: Candidate[] = [];
  for (const row of store.listRows()) {
    if (!inboxRowArchived(row)) continue;
    let last = Date.parse(row.last_at);
    let bytes = bytesOf.get(row.thread_id) ?? 0;
    for (const ghost of ghostsOf.get(row.thread_id) ?? []) {
      bytes += bytesOf.get(ghost) ?? 0;
      const at = Date.parse(store.threadSummary(ghost)?.last_at ?? "");
      if (at > last) last = at;
    }
    if (Number.isFinite(last)) out.push({ thread_id: row.thread_id, last, bytes });
  }
  return out;
}

function olderThan(candidates: readonly Candidate[], days: number, now: number): Candidate[] {
  const cutoff = now - days * DAY_MS;
  return candidates.filter((candidate) => candidate.last <= cutoff);
}

/** `GET`: how many archived threads each age would delete, and how much space they take. */
export function oldArchivedPreview(store: InboxStore, now: number): { ages: OldArchivedAge[] } {
  const candidates = archivedThreads(store);
  return {
    ages: OLD_ARCHIVED_DAYS.map((days) => {
      const hit = olderThan(candidates, days, now);
      return { days, threads: hit.length, bytes: hit.reduce((sum, candidate) => sum + candidate.bytes, 0) };
    }),
  };
}

/** `POST { days }`: delete them, worked out again here (never from a list the window sent). */
export function deleteOldArchived(store: InboxStore, daysInput: unknown, now: number): { deleted: number; bytes: number; thread_ids: string[] } {
  const days = typeof daysInput === "number" && Number.isInteger(daysInput) && daysInput >= 1 && daysInput <= 36_500 ? daysInput : null;
  if (days === null) throw new InboxError("validation_error", "days: a whole number of days, 1 or more.", { field: "days" });
  const hit = olderThan(archivedThreads(store), days, now);
  const threadIds = hit.map((candidate) => candidate.thread_id);
  store.deleteThreads(threadIds);
  return { deleted: threadIds.length, bytes: hit.reduce((sum, candidate) => sum + candidate.bytes, 0), thread_ids: threadIds };
}
