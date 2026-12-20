/**
 * What each subagent of a thread made of its own there (experimental switch `subagents`,
 * docs/agent-guides/inbox-subagents.md): its checklist, and the messages it sent with their open questions and files.
 * Read from the records the store keeps anyway, only for a window that shows the thread's subagents.
 */
import { inboxReplyQuoteExcerpt } from "@plannotator/core/inbox-reply-quote";
import { inboxStepsAddress } from "@plannotator/core/inbox-types";
import type { InboxSubagentSent, InboxSubagentWork } from "@plannotator/core/inbox-subagents";
import type { InboxStore } from "@plannotator/shared/inbox/store";

/** How many of its messages a subagent's row lists, the newest; an open question is never left out. */
export const INBOX_SUBAGENT_SENT_SHOWN = 8;

/** By address (`<session>.<subagent id>`); only the ones that kept a checklist or wrote here. */
export function readSubagentWork(store: Pick<InboxStore, "subagentSteps" | "threadMessageIds" | "message" | "questionsOf">, threadId: string): Map<string, InboxSubagentWork> {
  const out = new Map<string, InboxSubagentWork>();
  const of = (key: string): InboxSubagentWork => {
    const work = out.get(key) ?? { checklist: [], sent: [] };
    out.set(key, work);
    return work;
  };
  for (const record of store.subagentSteps(threadId)) of(record.agent.session!).checklist = record.steps;
  for (const id of store.threadMessageIds(threadId)) {
    const message = store.message(id);
    if (message?.author.kind !== "agent" || !message.author.subagent || !message.author.session) continue;
    const open = store.questionsOf(id).filter((question) => question.state === "open" || question.state === "picked").length;
    const files = message.attachments?.length ?? 0;
    const sent: InboxSubagentSent = { message_id: id, at: message.created_at, words: inboxReplyQuoteExcerpt(message), ...(open ? { open } : {}), ...(files ? { files } : {}) };
    of(inboxStepsAddress(message.author)!).sent.push(sent);
  }
  for (const work of out.values()) {
    const late = work.sent.length - INBOX_SUBAGENT_SENT_SHOWN;
    if (late > 0) work.sent = work.sent.filter((one, i) => i >= late || one.open);
  }
  return out;
}
