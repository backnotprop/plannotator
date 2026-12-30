/**
 * The one line an agent is told when the person moved its thread to another Inbox: on its next send there or its next
 * read_thread of it, once per move (placement.ts `movedTo`). On a linked computer its own computer says it.
 */
import type { InboxStore } from "@plannotator/shared/inbox/store";

/** `text` goes after an answer's words, `fields` in its data: a host may show an agent only one of them. */
export interface MovedThreadTold {
  text: string;
  fields: { person_moved_thread_to_inbox?: string };
}

export function movedThread(store: InboxStore, threadId: string, session: string | null | undefined): MovedThreadTold {
  const who = session?.trim();
  const name = who ? store.inboxes.movedTo(threadId, who) : null;
  if (!name) return { text: "", fields: {} };
  return { text: `\nThe person moved this thread to their "${name}" Inbox. Nothing changes for you: keep replying here.`, fields: { person_moved_thread_to_inbox: name } };
}

/** The same for a send's answer, whose data it is added to. */
export function movedThreadText(store: InboxStore, sent: Record<string, unknown>, session: string | null | undefined): string {
  if (sent.new_thread === true || sent.replayed === true) return "";
  const { text, fields } = movedThread(store, String(sent.thread_id), session);
  Object.assign(sent, fields);
  return text;
}
