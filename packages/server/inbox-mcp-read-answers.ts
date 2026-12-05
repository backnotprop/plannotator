/**
 * The replies whose sent answers a read showed. A question's "sent: <answer>" (or an action item's sent mark) tells the
 * reader what that reply carried, even when the reply itself is outside the window (`before`, `expand`, `message_id`),
 * so the read records it read (`InboxStore.recordAgentRead`, as for a reply it shows): Take back then says the agent has
 * it, and its "never got it" stays true. A reply the reader was shown that sent answers counts too. A linked
 * computer's read (inbox-far-read.ts) marks nothing: it writes nothing on either computer.
 */

import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { ThreadWindowResult } from "./inbox-mcp-read";

interface ShownQuestion {
  key: string;
}

interface ShownMessage {
  id: string;
  questions?: readonly ShownQuestion[] | null;
}

/** The replies that carried the answers on the questions shown (`messages` and `questions`, each with its message id). */
export function repliesOfShownAnswers(
  store: InboxStore,
  shown: { messages: readonly ShownMessage[]; questions?: readonly (ShownQuestion & { message_id: string })[] | null },
): string[] {
  const out = new Set<string>();
  const note = (messageId: string, key: string) => {
    const record = store.questionRecord(`${messageId}/${key}`);
    // The answer on the card is the one that reply sent (a pick since is not: the read says "picked, not sent").
    if (record?.sent_reply_id && record.revision > 0 && record.sent_revision === record.revision) out.add(record.sent_reply_id);
  };
  for (const message of shown.messages) {
    for (const q of message.questions ?? []) note(message.id, q.key);
    if (store.carriesAnswers(message.id)) out.add(message.id);
  }
  for (const q of shown.questions ?? []) note(q.message_id, q.key);
  return [...out];
}

/** The same for a windowed read: its messages in full and as lines, and the questions it lists apart from them. */
export function repliesOfWindowAnswers(store: InboxStore, result: ThreadWindowResult): string[] {
  const { thread } = result;
  return repliesOfShownAnswers(store, { messages: [...thread.messages, ...thread.earlier], questions: [...(thread.questions ?? []), ...thread.open_questions] });
}
