/**
 * What counts as the person's send, and its line (inbox-last-sent.ts), for the list's "Show last sent" view. Failures
 * to catch: an Inbox note (the 👍's carrier, Mark read's, a Tidy, a routine's skip line), an action item's report, a run
 * divider or a skill emoji's reply counted as a send, or a newer one of them hiding the real send before it; the
 * store's "Answered N questions." line dropped or the answers section read as words; a "You:" on the line.
 */
import { describe, expect, test } from "bun:test";
import { inboxLastSent, inboxLastSentText, isInboxPersonSend } from "./inbox-last-sent";
import type { InboxMessage } from "./inbox-types";

const msg = (created_at: string, extra: Partial<InboxMessage> = {}): InboxMessage =>
  ({ id: `msg_${created_at}`, project_id: "prj_x", thread_id: "msg_t", reply_to: null, author: { kind: "person" }, subject: null, body: "Words.", created_at, resolved_at: null, idempotency_key: null, ...extra }) as InboxMessage;
const agent = (created_at: string) => msg(created_at, { author: { kind: "agent", host: "codex", session: "s", name: null } });

describe("a send", () => {
  test("is the person's own reply or message; the Inbox's notes, reports, run dividers and reactions are not", () => {
    expect(isInboxPersonSend(msg("1"))).toBe(true);
    expect(isInboxPersonSend(msg("1", { reask: ["msg_a/q1"] }))).toBe(true);
    expect(isInboxPersonSend(agent("1"))).toBe(false);
    expect(isInboxPersonSend(msg("1", { ack_of: "msg_a" }))).toBe(false);
    expect(isInboxPersonSend(msg("1", { set_aside: ["msg_a"] }))).toBe(false);
    expect(isInboxPersonSend(msg("1", { tidy: { kind: "archive" } as never }))).toBe(false);
    expect(isInboxPersonSend(msg("1", { scheduled_run: {} as never }))).toBe(false);
    expect(isInboxPersonSend(msg("1", { scheduled_run: { run: 3 } as never }))).toBe(false);
    expect(isInboxPersonSend(msg("1", { action_report: ["msg_a/a-1"] }))).toBe(false);
    expect(isInboxPersonSend(msg("1", { skill_reaction: { emoji: "🦃", skill: "bro" } }))).toBe(false);
    expect(isInboxPersonSend(msg("1", { run_note: true }))).toBe(false);
  });

  test("the latest send wins, read past newer notes, agent messages and reactions", () => {
    const thread = [agent("2026-11-20T09:00:00Z"), msg("2026-11-20T09:05:00Z", { body: "First." }), msg("2026-11-20T09:10:00Z", { body: "Second." }), agent("2026-11-20T09:20:00Z"), msg("2026-11-20T09:30:00Z", { ack_of: "msg_x", body: "👍" }), msg("2026-11-20T09:31:00Z", { skill_reaction: { emoji: "🦃", skill: "bro" }, body: "/bro" })];
    expect(inboxLastSent(thread)).toEqual({ at: "2026-11-20T09:10:00Z", text: "Second." });
    expect(inboxLastSent([agent("1")])).toBeNull();
  });
});

describe("a send's line", () => {
  test("keeps the store's lead line, then the person's words, never the answers section or a You:", () => {
    expect(inboxLastSentText({ body: "Answered 2 questions.\n\n## Answers to your questions\n\n1. Yes" })).toBe("Answered 2 questions.");
    expect(inboxLastSentText({ body: "Answered 1 question.\n\nKeep it short.\n\n## Answers to your questions\n\n1. Yes" })).toBe("Answered 1 question. Keep it short.");
    expect(inboxLastSentText({ body: "Answered 1 question, did 1 action item.\n\n## Answers to your questions\n\n1. Yes" })).toBe("Answered 1 question, did 1 action item.");
    expect(inboxLastSentText({ body: "Round the **total**, not each line." })).toBe("Round the total, not each line.");
  });

  test("a Re-ask says what it asked; a send with only files names them", () => {
    expect(inboxLastSentText({ body: "Please ask again: …", reask: ["msg_a/q1"] })).toBe("Asked to re-ask the open question");
    expect(inboxLastSentText({ body: "", attachments: [{ name: "receipts.zip" }] as never })).toBe("1 file: receipts.zip");
  });

  test("a long instruction is cut near the row's length, at a word", () => {
    const text = inboxLastSentText({ body: "Go ahead with the Friday window, but hold the database migration until Bob Tully signs off. ".repeat(4) });
    expect(text.length).toBeLessThanOrEqual(161);
    expect(text.endsWith("…")).toBe(true);
  });
});
