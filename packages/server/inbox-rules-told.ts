/**
 * Running sessions hear when the person's rules change ("Rules for your agents", config.json `prompts.inbox`): a save
 * by an agent (`add_rule`), a Settings edit, an Undo, or a linked machine's list (inbox-rules-shared.ts). A session
 * reads the rules when it starts (the reminder, the note, the MCP instructions); from then on the Inbox keeps, in
 * memory, the rules it last told that session. When they differ, the session's next wake or Inbox tool result carries
 * one paragraph: the rules as they are now (or that they were cleared). Then that session knows them.
 *
 * A wake can be handed out again (a poll answered twice, a cloud wake retried): the same item carries the same
 * paragraph again, so nothing is lost when the first hand-out never arrived. No polling, no timers.
 *
 * Cloud agents never get the rules at their start, so a cloud session starts knowing none: its first wake carries
 * them when there are any.
 */
import { INBOX_PROMPT_HOSTS } from "@plannotator/core/inbox-types";
import { inboxAgentWords, inboxReminderRulesText, INBOX_RULES_LEAD } from "@plannotator/shared/inbox/connection";
import { INBOX_RULES_CHANGED_LINE, INBOX_RULES_CLEARED_LINE } from "@plannotator/shared/inbox/dont-ask";

/** The paragraph a session gets after its rules changed: the rules now, after their lead, or that they were cleared. */
export function inboxRulesChangedParagraph(rules: string | null): string {
  return rules ? `${INBOX_RULES_CHANGED_LINE}\n${INBOX_RULES_LEAD}\n${rules}` : INBOX_RULES_CLEARED_LINE;
}

/** The rules a session of `host` reads: its own slot's when it has one, else the shared ones; none while code review only. */
export function inboxRulesFor(config: unknown, host: string | null): string | null {
  const words = inboxAgentWords(config && typeof config === "object" ? (config as { inboxReviewOnly?: unknown }) : null);
  if (!words.personText) return null;
  const own = host && (INBOX_PROMPT_HOSTS as readonly string[]).includes(host) ? host : "shared";
  // `shared` is no host: inboxReminderRulesText then reads `prompts.inbox.rules` alone.
  return inboxReminderRulesText(config, own);
}

interface Known {
  host: string | null;
  rules: string | null;
  /** The item that carried the last paragraph, and that paragraph: handed out again, it carries it again. */
  carrier: string | null;
  text: string;
}

export function createRulesTold(loadConfig: () => unknown) {
  const known = new Map<string, Known>();
  const rulesFor = (host: string | null) => inboxRulesFor(loadConfig(), host);
  const fresh = (host: string | null, rules: string | null): Known => ({ host, rules, carrier: null, text: "" });

  return {
    /** A session's first contact (a poll, a tool call): it read the rules as they are now when it started. */
    seen(session: string, host: string | null): void {
      if (!known.has(session)) known.set(session, fresh(host, rulesFor(host)));
    },
    /** The session saved the rules itself: it knows them as they are now. */
    know(session: string, host: string | null): void {
      known.set(session, fresh(host ?? known.get(session)?.host ?? null, rulesFor(host ?? known.get(session)?.host ?? null)));
    },
    /**
     * The paragraph for `session` on `carrier` (a wake's item id; null for a tool result), or "" when its rules are
     * the ones it knows. `cloud`: a cloud agent, which knows no rules at its first contact.
     */
    paragraph(session: string, host: string | null, carrier: string | null, options: { cloud?: boolean } = {}): string {
      const held = known.get(session);
      if (!held) {
        const now = rulesFor(host);
        known.set(session, fresh(host, options.cloud ? null : now));
        if (!options.cloud || now === null) return "";
      } else if (carrier !== null && held.carrier === carrier) return held.text;
      const at = known.get(session)!;
      const now = rulesFor(host ?? at.host);
      if (at.rules === now) return "";
      const text = inboxRulesChangedParagraph(now);
      known.set(session, { host: host ?? at.host, rules: now, carrier, text });
      return text;
    },
  };
}

export type RulesTold = ReturnType<typeof createRulesTold>;
