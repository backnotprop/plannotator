import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";

/**
 * On the computer that owns the thread: an Archive or Mark read from a linked computer (`newest_at`, `newestAtOf`) lands
 * after an agent wrote what that computer had not heard. The person never saw it, so the thread stays as it is.
 */
export function markMovedOn(store: InboxStore, messageId: string, newestAt: unknown): boolean {
  if (typeof newestAt !== "string") return false;
  const root = store.message(messageId)?.thread_id;
  if (!root || (store.threadSummary(root)?.last_at ?? "") <= newestAt) return false;
  // Claude Code's side notes too: news that is nobody's message.
  if (store.message(root)?.side_notes?.some((note) => note.at > newestAt)) return true;
  return (store.thread(root)?.messages ?? []).some((message: InboxMessage) => message.author.kind !== "person" && message.created_at > newestAt);
}

/** The same for a whole project's press: which of its threads moved on, by each one's own time. A thread it did not name is newer than the press. */
export function batchMovedOn(store: InboxStore, newestAt: unknown): ((threadId: string) => boolean) | undefined {
  if (!newestAt || typeof newestAt !== "object" || Array.isArray(newestAt)) return undefined;
  const known = new Map(Object.entries(newestAt));
  return (threadId) => markMovedOn(store, threadId, known.get(threadId) ?? "");
}
