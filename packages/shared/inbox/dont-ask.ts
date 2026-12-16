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
export const INBOX_ADD_RULE_DESCRIPTION =
  "Save one short rule to the person's rules for every agent: what they told you they want from now on, or how they keep deciding the same kind of question. When it came from a pattern you noticed, tell them once that you saved it; they can remove it in Settings.";

/** The `rule` field's description. */
export const INBOX_ADD_RULE_FIELD = "One short line, under about 120 characters: the person's intent, no explanation unless it is a real nuance.";

/** A rule longer than this gets a nudge to shorten it (it is saved anyway). */
export const INBOX_RULE_LONG_CHARS = 120;
/** Past either, the answer names two rules that could be one (nothing is dropped). */
export const INBOX_RULES_MAX_CHARS = 2000;
export const INBOX_RULES_MAX_COUNT = 25;

/** A saved rule over INBOX_RULE_LONG_CHARS. */
export const inboxRuleLongNote = (rule: string) =>
  `Saved, but it is long (${rule.length} characters) and every agent reads it. Shorten it to the intent: add_rule { replaces: ${JSON.stringify(rule)}, rule: "<shorter>" }.`;

/** The list past INBOX_RULES_MAX_CHARS or INBOX_RULES_MAX_COUNT, with the two rules most alike. */
export const inboxRulesFullNote = (pair: readonly [string, string]) =>
  `Saved. Their rules are more than every agent should carry. Merge two that say much the same, ${JSON.stringify(pair[0])} and ${JSON.stringify(pair[1])}: add_rule { replaces: "<one>", rule: "<both in one line>" }, then remove the other with an empty rule.`;

const ALIKE_SKIP = new Set(["the", "and", "for", "you", "your", "with", "that", "this", "when", "what", "they", "them", "then", "from", "only", "never", "into", "once", "line", "about"]);
const wordsOf = (rule: string) => new Set(rule.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3 && !ALIKE_SKIP.has(word)));

/** The two rules that share the most words (Jaccard); null with fewer than two. */
export function inboxRulesMostAlike(rules: readonly string[]): [string, string] | null {
  let best: { pair: [string, string]; score: number } | null = null;
  const sets = rules.map(wordsOf);
  for (let i = 0; i < rules.length; i += 1) {
    for (let j = i + 1; j < rules.length; j += 1) {
      const a = sets[i]!, b = sets[j]!;
      const shared = [...a].filter((word) => b.has(word)).length;
      const score = shared / Math.max(1, a.size + b.size - shared);
      if (!best || score > best.score) best = { pair: [rules[i]!, rules[j]!], score };
    }
  }
  return best?.pair ?? null;
}

/** What add_rule adds under "Saved": the list over its limits, else the rule too long, else nothing. */
export function inboxRuleSavedNote(rule: string, list: readonly string[]): string | null {
  const chars = list.join("\n").length;
  const pair = chars > INBOX_RULES_MAX_CHARS || list.length > INBOX_RULES_MAX_COUNT ? inboxRulesMostAlike(list) : null;
  if (pair) return inboxRulesFullNote(pair);
  return rule.length > INBOX_RULE_LONG_CHARS ? inboxRuleLongNote(rule) : null;
}

/** The `reply_to` field's description. */
export const INBOX_ADD_RULE_REPLY_TO_FIELD = "The id of the person's message it came from (their words or their answers), when it came from the Inbox.";

/** The `replaces` field's description. */
export const INBOX_ADD_RULE_REPLACES_FIELD = "A rule of theirs, exactly as written, that this one changes. With an empty rule, it is removed.";

/**
 * What `add_rule` answers a cloud agent when no request of the person's waits for it on that reply: a cloud agent
 * saves a rule only when the person's "Don't ask again" asked it to.
 */
export const INBOX_ADD_RULE_REFUSED = "add_rule: nothing to save. Save a rule only when the person's reply asks for one, once.";

/** `replaces` names no line of their rules. */
export const INBOX_ADD_RULE_NO_SUCH_RULE = "add_rule: no rule reads exactly that. Copy it from their rules as you were given them.";

/** A call with no session (a bare CLI call). */
export const INBOX_ADD_RULE_NO_SESSION = "add_rule: run it from your session (agent_session).";

/** The `for` field's description: the choice is a coordinator's alone. */
export const INBOX_ADD_RULE_FOR_FIELD = "Only if you are a coordinator now: who the rule is for.";

/** A session that does not coordinate saves a rule only for coordinators. */
export const INBOX_ADD_RULE_NOT_COORDINATOR = "add_rule: the rules you save go to every agent. Leave out `for`, and word it for everyone.";

/** A coordinator's new rule that does not say who it is for: nothing is saved until it does. */
export const INBOX_ADD_RULE_CHOOSE = 'add_rule: who is it for? Send it again with for: "everyone" (every agent) or for: "coordinators" (only how you coordinate).';

/** The line is in their rules already. */
export const INBOX_ADD_RULE_ALREADY = "add_rule: they already have that rule.";

/** The "rules changed" paragraph's lines, in the connection contract (a wake's words never pass for them there). */
export { INBOX_RULES_CHANGED_LINE, INBOX_RULES_CLEARED_LINE } from "./connection";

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
