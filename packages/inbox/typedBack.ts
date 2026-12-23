/**
 * What the person typed on a question or an action item that closed before it was saved (replaced, or sent from another
 * window): the refused save is its only copy, so it goes in the thread's reply draft. A save held for a linked computer
 * is refused there later, and comes back the same way.
 */
import type { OutboxView } from '@plannotator/core/inbox-wire-models';
import { inboxApi, InboxApiError } from './api';
import { InboxHeldError } from './outboxReceipt';
import { threadOfMessage } from './forwardThread';
import { replyDraftHost } from './machineDrafts';
import { landWordsInReplyDraft } from './replyDraft';

type Typed = readonly (string | null | undefined)[];

const SENT = new Set(['question_already_sent', 'action_already_sent']);
const CLOSED = new Set([...SENT, 'question_superseded', 'action_closed']);

const held = new Map<string, { messageId: string; typed: Typed }>();
let outbox: readonly OutboxView[] = [];

/** `cause`: the save's refusal; one held for a linked computer is kept until `typedSettled`. */
export async function typedBack(cause: unknown, messageId: string, typed: Typed): Promise<void> {
  if (!typed.some((words) => words?.trim())) return;
  if (cause instanceof InboxHeldError) {
    held.set(cause.outbox.key, { messageId, typed });
    // It may be settled already: its frame can come before this answer.
    return typedSettled(outbox);
  }
  if (cause instanceof InboxApiError) await land(cause.code, messageId, typed);
}

/** The outbox's entries as they are now. */
export function typedSettled(entries: Iterable<OutboxView>): void {
  outbox = [...entries];
  if (held.size === 0) return;
  for (const entry of outbox) {
    const one = held.get(entry.key);
    if (!one || entry.state === 'queued' || entry.state === 'sending') continue;
    held.delete(entry.key);
    const code = (entry.answer as { code?: unknown } | null)?.code;
    if (entry.state === 'refused' && typeof code === 'string') void land(code, one.messageId, one.typed);
  }
}

async function land(code: string | null, messageId: string, typed: Typed): Promise<void> {
  if (!code || !CLOSED.has(code)) return;
  const threadId = threadOfMessage.get(messageId) ?? messageId;
  // Sent meanwhile, perhaps by this window's own Send with these very words: only what it did not carry comes back.
  const read = SENT.has(code) ? await inboxApi.thread(threadId).catch(() => null) : null;
  const sent = JSON.stringify(read?.thread.messages.find((message) => message.id === messageId)?.questions ?? []);
  const words = typed.flatMap((one) => (one?.trim() && !sent.includes(JSON.stringify(one.trim())) ? [one.trim()] : []));
  if (words.length > 0) await landWordsInReplyDraft(threadId, words.join('\n\n'), undefined, replyDraftHost.canPersist, undefined, true);
}
