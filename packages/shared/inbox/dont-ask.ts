/**
 * "Don't ask again" on an answered question card (core `InboxDontAsk`): the words the asking agent receives, and
 * the record changes a Send makes. The person ticks it; the reply (or, after a Send, a note) tells the agent; the
 * agent words one rule and saves it with the `add_rule` tool (packages/server/inbox-dont-ask.ts), once per request.
 * Or the person writes the rule themselves, and the reply tells the agent the rule that was added.
 */
import type { InboxDontAsk, InboxQuestionRecord } from "@plannotator/core/inbox-types";
import { inboxDontAskAnswered, inboxRuleLine } from "@plannotator/core/inbox-questions";

// The window's pure part lives in core (the window bundles it): what a rule is made from, and its one line.
export { inboxDontAskAnswered, inboxDontAskDraft, inboxRuleLine } from "@plannotator/core/inbox-questions";

/** The tool an agent saves the rule with. */
export const INBOX_ADD_RULE_TOOL = "add_rule";

/** The `add_rule` MCP tool's description (no line in the agent tool's own description: INBOX_AGENT_ACTIONS_NO_LINE). */
export const INBOX_ADD_RULE_DESCRIPTION = "Only when the person's reply asks for it: save one short rule to their rules for every agent.";

/** The `rule` field's description. */
export const INBOX_ADD_RULE_FIELD = "One line, in your words.";

/** What `add_rule` answers when no request of the person's waits for this session on that reply. */
export const INBOX_ADD_RULE_REFUSED = "add_rule: nothing to save. Save a rule only when the person's reply asks for one, once.";

/** The longest rule line, in characters. */
export const INBOX_DONT_ASK_RULE_MAX = 500;

/** What the agent reads for one ticked question: ask for a rule, or the rule the person wrote. */
export function inboxDontAskLine(prompt: string, dontAsk: InboxDontAsk, replyId: string): string {
  if (dontAsk.rule) return `The person added this to their rules for every agent; follow it from now on: ${dontAsk.rule.text}`;
  return `The person doesn't want to be asked "${inboxRuleLine(prompt)}" again. Write one short rule that covers questions like it, and save it: add_rule { rule, reply_to: "${replyId}" }.`;
}

/** The paragraph a reply carries for the questions it marked (`withDontAskSent`), or '' with none. */
export function inboxDontAskParagraph(records: readonly InboxQuestionRecord[], replyId: string): string {
  return records
    .filter((record) => record.dont_ask?.reply_id === replyId)
    .map((record) => inboxDontAskLine(record.prompt, record.dont_ask!, replyId))
    .join("\n");
}

/**
 * A Send's records: each answered question ticked and not yet told is told by this reply. A tick on an answer no rule
 * can come from (a skip) goes, unless the person's own rule is in: nothing would ever ask for it.
 */
export function withDontAskSent<T extends InboxQuestionRecord>(records: readonly T[], replyId: string): T[] {
  return records.map((record) => {
    if (!record.dont_ask || record.dont_ask.reply_id !== null) return record;
    if (inboxDontAskAnswered(record.answer)) return { ...record, dont_ask: { ...record.dont_ask, reply_id: replyId } };
    return record.dont_ask.rule ? record : { ...record, dont_ask: null };
  });
}

/** A record with a new answer of the person's: a tick waiting on it goes when the answer is no longer one a rule comes from. */
export function withDontAskAnswer<T extends InboxQuestionRecord>(record: T): T {
  return record.dont_ask && !record.dont_ask.rule && !inboxDontAskAnswered(record.answer) ? { ...record, dont_ask: null } : record;
}
