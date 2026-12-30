/**
 * The one line an agent is told when the person moved its thread to another Inbox: on its next send there or its next
 * read_thread of it, once per move (placement.ts `movedTo`). On a linked computer its own computer says it.
 */
import type { InboxStore } from "@plannotator/shared/inbox/store";

export function movedThreadLine(store: InboxStore, threadId: string, session: string | null | undefined): string | null {
  const who = session?.trim();
  const name = who ? store.inboxes.movedTo(threadId, who) : null;
  return name && `The person moved this thread to their "${name}" Inbox. Nothing changes for you: keep replying here.`;
}

/** That line after a send's answer; "" when there is none. */
export function movedThreadText(store: InboxStore, sent: Record<string, unknown>, session: string | null | undefined): string {
  const line = sent.new_thread === true || sent.replayed === true ? null : movedThreadLine(store, String(sent.thread_id), session);
  return line ? `\n${line}` : "";
}
