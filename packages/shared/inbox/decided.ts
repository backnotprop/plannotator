/**
 * What agents settled without asking: the `Decided:` lines of their messages (the words that ask for them:
 * `INBOX_PROACTIVE_RULE` in connection.ts and `INBOX_DO_IT_TEXT` in do-it.ts). Read from the messages the Inbox keeps
 * already; nothing is written. A question an agent took back is no sign of one: most were answered in the chat, out of
 * date or on hold (the owner's own Inbox, 2026-12-15).
 */
import { isAgentAuthor } from "@plannotator/core/inbox-types";
import type { InboxMessage } from "@plannotator/core/inbox-types";

const LINE = /^\s{0,3}(?:[-*+]\s+|\d{1,3}[.)]\s+)?(?:\*\*|__)?Decided:(?:\*\*|__)?\s*(.+)$/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const DIRECTIVE = /^\s*:{3,}/;

/** A message's `Decided:` lines, in order, without the label: never from a code block, a quote or a question's block. */
export function inboxDecidedLines(body: string): string[] {
  if (!body.includes("Decided:")) return [];
  const out: string[] = [];
  let fence: string | null = null;
  let block = false;
  for (const line of body.split("\n")) {
    const mark = FENCE.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      continue;
    }
    if (mark) {
      fence = mark;
      continue;
    }
    if (DIRECTIVE.test(line)) {
      block = !/^\s*:{3,}\s*$/.test(line);
      continue;
    }
    const said = block ? undefined : LINE.exec(line)?.[1]?.trim();
    // `**Decided: all of it.**`: the bold that opened before the label closes at the end.
    if (said) out.push(/^\s{0,3}(?:[-*+]\s+|\d{1,3}[.)]\s+)?(\*\*|__)Decided:(?!\1)/.test(line) ? said.replace(/(\*\*|__)$/, "") : said);
  }
  return out;
}

/** One line of the lookup. `machine`: the linked computer it lives on; absent for this one's own. */
export interface InboxDecided {
  /** `<message id>/d<place in the message, from 1>`. */
  id: string;
  text: string;
  at: string;
  agent: { host: string | null; name: string | null; session: string | null };
  message_id: string;
  thread: { id: string; subject: string | null };
  project: { id: string; name: string };
  machine?: string;
  /** A coordinator's answer links to the worker's thread. Change goes to the coordinator's own chat. */
  coordinator?: string;
  /** A shared rule's source, joined to the current saved rule by text, session and time. */
  rule?: true;
}

const kept = new WeakMap<InboxMessage, string[]>();

/**
 * The decided lines of these messages, newest first, at most `limit`, older than `before` (an ISO time) when given.
 * `order`: a message's place in the log (its first line's seq), which orders messages of the same time.
 */
export function inboxDecided(
  messages: Iterable<InboxMessage>,
  place: (message: InboxMessage) => Pick<InboxDecided, "thread" | "project"> | null,
  { limit, before }: { limit: number; before?: string | null },
  order: (message: InboxMessage) => number,
): InboxDecided[] {
  const found: { message: InboxMessage; lines: string[] }[] = [];
  for (const message of messages) {
    if (!isAgentAuthor(message.author) || message.taken_back_at || (before && message.created_at >= before)) continue;
    let lines = kept.get(message);
    if (!lines) kept.set(message, (lines = inboxDecidedLines(message.body)));
    if (lines.length > 0) found.push({ message, lines });
  }
  found.sort((a, b) => order(a.message) - order(b.message));
  found.sort((a, b) => (a.message.created_at < b.message.created_at ? 1 : -1));
  const out: InboxDecided[] = [];
  for (const { message, lines } of found) {
    // A message's lines are never split between two pages: the next one starts before its time.
    if (out.length >= limit && out.at(-1)?.at !== message.created_at) break;
    const where = place(message);
    if (!where || !isAgentAuthor(message.author)) continue;
    const { host, name, session } = message.author;
    lines.forEach((text, i) => out.push({ id: `${message.id}/d${i + 1}`, text, at: message.created_at, agent: { host, name, session }, message_id: message.id, ...where }));
  }
  return out;
}
