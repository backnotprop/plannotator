/**
 * What counts as the person's send, and its line (inbox-last-sent.ts), for the list's Last sent view. Failures
 * to catch: an Inbox note (the 👍's carrier, Mark read's, a Tidy, a routine's skip line), an action item's report, a run
 * divider or a skill emoji's reply counted as a send, or a newer one of them hiding the real send before it; the
 * store's "Answered N questions." line dropped or the answers section read as words; a "You:" on the line.
 */
import { describe, expect, test } from "bun:test";
import { foldSnippet, replyWords, sentCommentWords } from "./inbox-folding";
import { inboxLastSent, inboxLastSentText, isInboxPersonSend } from "./inbox-last-sent";
import { inboxRowPreview } from "./inbox-row-preview";
import type { InboxAnnotationRecord, InboxMessage, InboxMessageWire } from "./inbox-types";

const msg = (created_at: string, extra: Partial<InboxMessage> = {}): InboxMessage =>
  ({ id: `msg_${created_at}`, project_id: "prj_x", thread_id: "msg_t", reply_to: null, author: { kind: "person" }, subject: null, body: "Words.", created_at, resolved_at: null, idempotency_key: null, ...extra }) as InboxMessage;
const agent = (created_at: string) => msg(created_at, { author: { kind: "agent", host: "codex", session: "s", name: null } });
/** The feedback a Send appends for one comment on the agent's message (packages/inbox/attachments.ts `messageFeedback`). */
const COMMENTS = [
  "# Feedback on your messages",
  "",
  "The following feedback is on the text of your messages in this thread, one section per message.",
  "",
  "## Feedback on your message from 9:01 AM (msg_01ABCDEFGHJKMNPQRSTVWXYZ01)",
  "",
  "I've reviewed this message and have 1 piece of feedback:",
  "",
  '### 1. Feedback on: "history table"',
  "> Newest first, please.",
  "",
  "---",
].join("\n");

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

  test("a reply that only comments reads as the comments the person wrote, never as nothing or the Inbox's feedback words", () => {
    const stillOpen = "No question answered yet; it is still open. Don't re-ask it; the person will answer in the Inbox.";
    // An open question left: the store's still-open line comes first, then the feedback the comments carry.
    expect(inboxLastSentText({ body: `${stillOpen}\n\n${COMMENTS}` }, () => ["Newest first, please.", "And drop the **old** column."])).toBe("Newest first, please. And drop the old column.");
    // None left: the feedback section alone.
    expect(inboxLastSentText({ body: COMMENTS }, () => ["Newest first, please."])).toBe("Newest first, please.");
    // Answers with comments and no words: the store's line, then the comments.
    expect(inboxLastSentText({ body: `Answered 1 question.\n\n## Answers to your questions\n\n1. Yes\n\n${COMMENTS}` }, () => ["Newest first, please."])).toBe("Answered 1 question. Newest first, please.");
  });

  test("typed words come before the comments, and the Send's own sections after them are never read as words", () => {
    const comments = () => ["Newest first, please."];
    expect(inboxLastSentText({ body: `Ship it Friday.\n\n${COMMENTS}` }, comments)).toBe("Ship it Friday.");
    expect(inboxLastSentText({ body: `Ship it Friday.\n\n# Feedback on the attached files\n\nThe following feedback is on the files you attached.\n\n## plan.png\n\n> crop it` }, comments)).toBe("Ship it Friday.");
  });

  test("the latest send's comments are read by its own id", () => {
    const thread = [agent("2026-11-20T09:00:00Z"), msg("2026-11-20T09:05:00Z", { body: COMMENTS }), agent("2026-11-20T09:20:00Z")];
    expect(inboxLastSent(thread, (id) => (id === "msg_2026-11-20T09:05:00Z" ? ["Newest first, please."] : []))).toEqual({ at: "2026-11-20T09:05:00Z", text: "Newest first, please." });
  });

  test("a long instruction is cut near the row's length, at a word", () => {
    const text = inboxLastSentText({ body: "Go ahead with the Friday window, but hold the database migration until Bob Tully signs off. ".repeat(4) });
    expect(text.length).toBeLessThanOrEqual(161);
    expect(text.endsWith("…")).toBe(true);
  });
});

/**
 * A reply that only comments on attached files, as the window's Send writes it (packages/inbox/attachments.ts
 * `attachmentFeedback`, output copied as is): the row and the folded line must never read its feedback text as the
 * person's words ("You: Feedback on the attached files The following feedback is on…", the phone app's report).
 */
const FILE_FEEDBACK = (files: readonly [string, string][]) =>
  [
    "# Feedback on the attached files",
    "",
    "The following feedback is on the files you attached, one section per file and version.",
    "",
    ...files.flatMap(([name, comment]) => [`## ${name}`, "", "I've reviewed this document and have 1 piece of feedback:", "", `### 1. Feedback on: "${name}"`, `> ${comment}`, ""]),
    "---",
  ].join("\n");
const ONE = FILE_FEEDBACK([["plan.png", "Crop the header."]]);
const TWO = FILE_FEEDBACK([["plan.png", "Crop the header."], ["totals.png", "Round the totals."]]);
const BOILERPLATE = "Feedback on the attached files The following";
const record = (id: string, text: string, created_at: string): InboxAnnotationRecord =>
  ({ id, thread_id: "msg_t", message_id: "msg_a", attachment_id: "att_a", path: "/w/plan.png", version: "current", annotation: { id, text }, created_at, updated_at: created_at, removed_at: null, sent_reply_id: "msg_r" }) as unknown as InboxAnnotationRecord;
const RECORDS = [record("c2", "Round the totals.", "2026-11-20T09:02:00Z"), record("c1", "Crop the header.", "2026-11-20T09:01:00Z")];
const reply = (body: string): InboxMessageWire => ({ ...msg("2026-11-20T09:05:00Z", { body }), id: "msg_r" }) as InboxMessageWire;
const row = (body: string, comments?: () => readonly string[]) => inboxRowPreview({ message: reply(body), comments });
const fold = (body: string, comments?: (id: string) => readonly string[]) => foldSnippet(reply(body), [reply(body)], undefined, comments);

describe("a reply that only comments on files", () => {
  test("reads as the comments it carried in the row and the folded line, never the Inbox's feedback text", () => {
    const comments = (id: string) => sentCommentWords(RECORDS, id);
    expect(replyWords(ONE).trim()).toBe("");
    expect(row(ONE, () => sentCommentWords(RECORDS.slice(1), "msg_r"))).toBe("You: Crop the header.");
    expect(row(TWO, () => comments("msg_r"))).toBe("You: Crop the header. Round the totals.");
    expect(fold(TWO, comments)).toEqual({ kind: "words", text: "Crop the header. Round the totals." });
  });

  test("with comments the caller cannot read (the phone's list, an older record): says it sent comments, never empty or the feedback text", () => {
    for (const body of [ONE, TWO]) {
      expect(row(body)).toBe("You sent comments");
      expect(fold(body)).toEqual({ kind: "words", text: "Sent comments" });
    }
    expect(row(`No question answered yet; it is still open. Don't re-ask it; the person will answer in the Inbox.\n\n${ONE}`)).toBe("You sent comments");
  });

  test("typed words with comments show the words only; answers unchanged", () => {
    expect(row(`Ship it Friday.\n\n${TWO}`, () => ["Crop the header."])).toBe("You: Ship it Friday.");
    expect(fold(`Ship it Friday.\n\n${TWO}`)).toEqual({ kind: "words", text: "Ship it Friday." });
    expect(replyWords(`Answered 1 question.\n\nGo.\n\n## Answers to your questions\n\n1. Yes\n\n${ONE}`).trim()).toBe("Go.");
    const answered = [{ kind: "single", prompt: "Ship?", state: "sent", answer: { selected: ["Yes"], skipped: false } }] as never;
    expect(inboxRowPreview({ message: reply(`Answered 1 question.\n\n## Answers to your questions\n\n1. Yes\n\n${ONE}`), answered, comments: () => ["Crop the header."] })).toBe("You answered: Yes");
  });

  test("an answer that is only a note reads as its note: no empty part between the others", () => {
    const answered = [
      { kind: "single", prompt: "Cache?", state: "sent", answer: { selected: [], note: "Ask ops first", skipped: false } },
      { kind: "single", prompt: "Which?", state: "sent", answer: { selected: ["Shared cache"], skipped: false } },
      { kind: "single", prompt: "Who?", state: "sent", answer: { selected: ["Bob Tully"], skipped: false } },
    ] as never;
    expect(inboxRowPreview({ message: reply("Answered 3 questions."), answered })).toBe("You answered: Note: Ask ops first; Shared cache; Bob Tully");
  });

  test("the person's own heading, and the feedback heading inside their code fence, stay their words", () => {
    const own = "# Release plan\n\nShip Friday.";
    expect(replyWords(`${own}\n\n${ONE}`).trim()).toBe(own);
    const fenced = "Paste this:\n\n```md\n# Feedback on the attached files\n\nlooks off\n```";
    expect(replyWords(fenced)).toBe(fenced);
    // The row drops code as ever: the person's words before it, not the Send's text after.
    expect(row(`${fenced}\n\n${ONE}`)).toBe("You: Paste this:");
    // Not at a blank-line boundary: not the Send's section.
    expect(replyWords("Notes:\n# Feedback on the attached files\nmine")).toContain("mine");
    for (const body of [ONE, TWO, `${own}\n\n${ONE}`]) expect(row(body) ?? "").not.toContain(BOILERPLATE);
  });
});
