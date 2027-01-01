/**
 * Settings → Storage's "Delete old archived threads" (#4776): every archived thread, in every project, whose last
 * message is older than an age, deleted in one go through the store's own thread delete (`InboxStore.deleteThreads`,
 * the path Delete from Inbox takes for one thread: messages, questions, annotations and unused blobs all go).
 *
 * Archived is the list's rule (`inboxRowArchived`): resolved and not come back. A thread that is not archived is never
 * touched, nor one holding the person's unsent words (a reply draft, picks, comments), and a ghost thread (Swarm) is
 * never one on its own: it goes with its parent, and its size and last message count toward its parent's.
 *
 * The delete never goes past what the person was shown: the window sends the ids its count was made of, and only
 * those still archived and old enough now go.
 */
import { inboxHasUnsent, inboxRowArchived } from "@plannotator/core/inbox-types";
import { isInboxGhostRoot } from "@plannotator/core/inbox-swarm-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxDiskUsage, InboxStore } from "@plannotator/shared/inbox/store";

/** The ages the window offers: 30 days, 90 days, a year. */
export const OLD_ARCHIVED_DAYS = [30, 90, 365] as const;
const DAY_MS = 24 * 3600_000;

export interface OldArchivedAge {
  days: number;
  threads: number;
  bytes: number;
  /** The threads counted: what the delete for this age may remove, and nothing else. */
  thread_ids: string[];
}

interface Candidate {
  thread_id: string;
  last: number;
  bytes: number;
}

/** Every archived thread with no unsent words, with its last message's time and its size on disk (its ghost threads' too). */
function archivedThreads(store: InboxStore, sizes: InboxDiskUsage): Candidate[] {
  const bytesOf = new Map<string, number>();
  const ghostsOf = new Map<string, string[]>();
  for (const project of sizes.projects) {
    for (const thread of project.threads) {
      bytesOf.set(thread.thread_id, thread.bytes);
      const root = store.message(thread.thread_id);
      if (!root || root.id !== root.thread_id || !isInboxGhostRoot(root)) continue;
      ghostsOf.set(root.ghost_of!, [...(ghostsOf.get(root.ghost_of!) ?? []), root.id]);
    }
  }
  const out: Candidate[] = [];
  for (const row of store.listRows({ inbox: "all" })) {
    if (!inboxRowArchived(row) || inboxHasUnsent(row.unsent)) continue;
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

/** Strictly older: a thread whose last message is exactly `days` old stays. */
function olderThan(candidates: readonly Candidate[], days: number, now: number): Candidate[] {
  const cutoff = now - days * DAY_MS;
  return candidates.filter((candidate) => candidate.last < cutoff);
}

/** `GET`: how many archived threads each age would delete, how much space they take, and which they are. */
export function oldArchivedPreview(store: InboxStore, sizes: InboxDiskUsage, now: number): { ages: OldArchivedAge[] } {
  const candidates = archivedThreads(store, sizes);
  return {
    ages: OLD_ARCHIVED_DAYS.map((days) => {
      const hit = olderThan(candidates, days, now);
      return { days, threads: hit.length, bytes: hit.reduce((sum, candidate) => sum + candidate.bytes, 0), thread_ids: hit.map((candidate) => candidate.thread_id) };
    }),
  };
}

export interface OldArchivedDeleted {
  deleted: number;
  bytes: number;
  thread_ids: string[];
  /** Set when a write failed partway: what is above went, the rest stays. */
  error?: string;
}

/**
 * `POST { days, thread_ids }`: delete the threads the window showed (`thread_ids`) that are, now, still archived and
 * older than `days`: never one more than it counted, never one that has since left the archive. The answer counts
 * what actually went, a write that failed partway included.
 */
export function deleteOldArchived(store: InboxStore, sizes: InboxDiskUsage, daysInput: unknown, idsInput: unknown, now: number): OldArchivedDeleted {
  const days = typeof daysInput === "number" && Number.isInteger(daysInput) && daysInput >= 1 && daysInput <= 36_500 ? daysInput : null;
  if (days === null) throw new InboxError("validation_error", "days: a whole number of days, 1 or more.", { field: "days" });
  if (!Array.isArray(idsInput) || !idsInput.every((id) => typeof id === "string")) {
    throw new InboxError("validation_error", "thread_ids: the threads the count was made of.", { field: "thread_ids" });
  }
  const shown = new Set(idsInput as string[]);
  const hit = olderThan(archivedThreads(store, sizes), days, now).filter((candidate) => shown.has(candidate.thread_id));
  let error: string | undefined;
  try {
    store.deleteThreads(hit.map((candidate) => candidate.thread_id));
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
  }
  const gone = hit.filter((candidate) => store.message(candidate.thread_id) === null);
  return {
    deleted: gone.length,
    bytes: gone.reduce((sum, candidate) => sum + candidate.bytes, 0),
    thread_ids: gone.map((candidate) => candidate.thread_id),
    ...(error !== undefined ? { error } : {}),
  };
}
