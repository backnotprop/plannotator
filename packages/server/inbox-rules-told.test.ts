/**
 * Running sessions hear a change of the person's rules (inbox-rules-told.ts). What regresses: a change never reaching
 * a running session, reaching it twice, reaching the session that saved it, a lost hand-out taking the paragraph with
 * it, a cloud agent never hearing the rules, cleared rules left standing, and a host's own rules mixed up with the
 * shared ones. No Inbox runs; the config is in memory.
 */
import { describe, expect, test } from "bun:test";
import { INBOX_RULES_LEAD } from "@plannotator/shared/inbox/connection";
import { INBOX_RULES_CHANGED_LINE, INBOX_RULES_CLEARED_LINE } from "@plannotator/shared/inbox/dont-ask";
import { inboxCloudWakeText } from "@plannotator/core/inbox-cloud";
import { createRulesTold } from "./inbox-rules-told";

function world(start: { shared?: string; pi?: string } = {}) {
  const config: { prompts: { inbox: { rules?: string; runtimes: Record<string, { rules?: string }> } } } = { prompts: { inbox: { rules: start.shared, runtimes: start.pi ? { pi: { rules: start.pi } } : {} } } };
  const told = createRulesTold(() => config);
  return { config, told, set: (rules: string | undefined) => (config.prompts.inbox.rules = rules) };
}

describe("the rules changed paragraph", () => {
  test("rides once on each running session's next wake or result, not twice, and never on the one that saved", () => {
    const w = world({ shared: "Be brief." });
    w.told.seen("ses-a", "claude-code");
    w.told.seen("ses-b", "codex");
    w.told.seen("ses-c", "claude-code");
    expect(w.told.paragraph("ses-a", null, "msg_1")).toBe("");
    w.set("Be brief.\nMerge when green.");
    w.told.know("ses-c", null);
    const paragraph = `${INBOX_RULES_CHANGED_LINE}\n${INBOX_RULES_LEAD}\nBe brief.\nMerge when green.`;
    expect(w.told.paragraph("ses-a", null, "msg_2")).toBe(paragraph);
    expect(w.told.paragraph("ses-a", null, "msg_3")).toBe("");
    expect(w.told.paragraph("ses-b", "codex", null)).toBe(paragraph);
    expect(w.told.paragraph("ses-b", "codex", null)).toBe("");
    expect(w.told.paragraph("ses-c", null, "msg_4")).toBe("");
  });

  test("a wake handed out again carries it again; a later item does not", () => {
    const w = world({ shared: "Be brief." });
    w.told.seen("ses-a", "pi");
    w.set("Merge when green.");
    const first = w.told.paragraph("ses-a", null, "msg_2");
    expect(first).toContain("Merge when green.");
    expect(w.told.paragraph("ses-a", null, "msg_2")).toBe(first);
    expect(w.told.paragraph("ses-a", null, "msg_3")).toBe("");
  });

  test("cleared rules say so; a session's own slot is the one it compares", () => {
    const w = world({ shared: "Be brief.", pi: "Pi only." });
    w.told.seen("ses-pi", "pi");
    w.told.seen("ses-claude", "claude-code");
    w.set(undefined);
    expect(w.told.paragraph("ses-pi", null, "msg_1")).toBe("");
    expect(w.told.paragraph("ses-claude", null, "msg_2")).toBe(INBOX_RULES_CLEARED_LINE);
  });

  test("a cloud agent's first wake carries the rules, in its wake body, and not again", () => {
    const w = world({ shared: "Bring pictures before any UI decision." });
    const rules = w.told.paragraph("ses-cloud", "cloud-claude", "msg_1", { cloud: true });
    const text = inboxCloudWakeText({ name: "Routine", thread: { id: "msg_1", subject: "Ship it", url: "http://x" }, items: [{ id: "msg_1", at: "2026-12-14T00:00:00Z", body: "Go on.", files: 0 }], open: { questions: 0, actions: 0 }, rules });
    expect(text.endsWith(`\n\n${INBOX_RULES_CHANGED_LINE}\n${INBOX_RULES_LEAD}\nBring pictures before any UI decision.`)).toBe(true);
    expect(w.told.paragraph("ses-cloud", "cloud-claude", "msg_2", { cloud: true })).toBe("");
  });
});
