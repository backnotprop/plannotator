/**
 * Multiple Inboxes: the one line an agent is told when the person moved its thread to another Inbox since the
 * agent's last contact with it (plan §4.2 step 5, §4.5; the owner's approved words). On the send answer and on a
 * read_thread answer for that thread, once: the send or read is the session's new latest contact. Only a settled move
 * counts (the journal's `done`; an undone move has none). Moves that end where the agent last saw the thread say
 * nothing. With one Inbox nothing is read and nothing is told.
 */
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";
import { readMoveLines } from "@plannotator/shared/inbox/move";
import { sessionLastSawThread } from "./inbox-session-reads";

/** The approved sentence, with the destination Inbox's name. */
export function inboxMovedThreadSentence(name: string): string {
  return `The person moved this thread to their "${name}" Inbox. Nothing changes for you: keep replying here.`;
}

/**
 * The sentence for `session` on thread `threadId` (held in `holder`), or null. `exclude`: the message this answer
 * is for (a send's own message is not an earlier contact). A session that never saw the thread is not told.
 */
export function movedThreadSentence(stores: InboxRouter | undefined, holder: InboxStore, session: string | null | undefined, threadId: string, exclude?: string): string | null {
  if (!stores || stores.everywhere("agent").length === 1) return null;
  const who = session?.trim();
  if (!who) return null;
  const saw = sessionLastSawThread(holder, who, threadId, exclude);
  if (saw === null) return null;
  const since = Date.parse(saw);
  const moves = readMoveLines(stores.first.dir).filter((entry) => entry.thread === threadId && entry.phase === "done" && !entry.placed && Date.parse(entry.at) > since);
  if (moves.length === 0) return null;
  const to = moves.at(-1)!.to;
  if (moves[0]!.from === to) return null;
  const name = stores.first.inboxes.list().find((def) => def.id === to)?.name;
  return name ? inboxMovedThreadSentence(name) : null;
}
