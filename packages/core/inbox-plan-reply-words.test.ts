/**
 * A plan card's Start or Send back said in one line (core `inboxPlanDidWords`). What this catches: the list row, the
 * thread's folded line or the last-sent line reading the lead line the agent gets ("The person approved your plan
 * (message msg_…") as if the person had typed it, and a plan reply's comment count missing or misspelt.
 */
import { expect, test } from "bun:test";
import { foldSnippet } from "./inbox-folding";
import { inboxRowPreview } from "./inbox-row-preview";
import { inboxLastSentText } from "./inbox-last-sent";
import { inboxPlanReplyLead } from "./inbox-plan-words";
import { inboxPlanShownBody } from "./inbox-plan-block";
import { INBOX_MESSAGE_FEEDBACK_TITLE } from "./inbox-review";
import type { InboxMessage, InboxMessageWire } from "./inbox-types";

const PLAN_ID = "msg_01M4XXVG0ZCPSD10B1KPG7DPMB";

function reply(outcome: "start" | "send_back" | "start_anyway", comments: number, typed = ""): InboxMessage {
  const lead = inboxPlanReplyLead({ outcome, message_id: PLAN_ID, version: 1, comments, steps: 5, checklist: outcome !== "send_back" });
  const feedback = comments > 0 ? "# Comments on your message\n\n> never overlaps the backup\n\nCheck Sundays too." : "";
  return {
    id: "msg_01M4XXVG0ZCPSD10B1KPG7DPMC",
    project_id: "prj_1",
    thread_id: "msg_root",
    reply_to: PLAN_ID,
    author: { kind: "person" },
    subject: null,
    body: [lead, typed, feedback].filter(Boolean).join("\n\n"),
    created_at: "2026-12-10T20:52:00.000Z",
    resolved_at: null,
    idempotency_key: "k",
    plan_result: { message_id: PLAN_ID, outcome, version: 1, comments, ...(outcome !== "send_back" ? { checklist: true } : {}), at: "2026-12-10T20:52:00.000Z" },
  } as InboxMessage;
}

const CASES = [
  { outcome: "start", comments: 0, row: "You started the plan", line: "Started the plan" },
  { outcome: "send_back", comments: 3, row: "You sent the plan back with 3 comments", line: "Sent the plan back with 3 comments" },
  { outcome: "start_anyway", comments: 1, row: "You started the plan with 1 comment", line: "Started the plan with 1 comment" },
] as const;

for (const c of CASES) {
  test(`${c.outcome}: the row, the folded line and the last-sent line say what the person did`, () => {
    const message = reply(c.outcome, c.comments, c.outcome === "send_back" ? "Keep the 01:30 run as a fallback." : "");
    expect(inboxRowPreview({ message })).toBe(c.row);
    expect(foldSnippet(message as InboxMessageWire)).toEqual({ kind: "words", text: c.line });
    expect(inboxLastSentText(message)).toBe(c.line);
    for (const said of [inboxRowPreview({ message }), inboxLastSentText(message)]) expect(said).not.toContain("your plan (message");
  });
}

test("a plan reply's carried comments never replace what the person did; a comments-only reply still shows its comments", () => {
  const comments = () => ["Check Sundays too."];
  const back = reply("send_back", 3);
  expect(inboxRowPreview({ message: back, comments })).toBe("You sent the plan back with 3 comments");
  expect(foldSnippet(back as InboxMessageWire, [back as InboxMessageWire], undefined, comments)).toEqual({ kind: "words", text: "Sent the plan back with 3 comments" });
  expect(inboxLastSentText(back, comments)).toBe("Sent the plan back with 3 comments");
  const only = { ...back, body: `# ${INBOX_MESSAGE_FEEDBACK_TITLE}\n\n> never overlaps the backup\n\nCheck Sundays too.`, plan_result: undefined } as InboxMessage;
  expect(inboxRowPreview({ message: only, comments })).toBe("You: Check Sundays too.");
  expect(foldSnippet(only as InboxMessageWire, [only as InboxMessageWire], undefined, comments)).toEqual({ kind: "words", text: "Check Sundays too." });
  expect(inboxLastSentText(only, comments)).toBe("Check Sundays too.");
});

test("a reply that answered no plan keeps its own words", () => {
  const message = { ...reply("start", 0), body: "Go ahead.", plan_result: undefined } as InboxMessage;
  expect(inboxRowPreview({ message })).toBe("You: Go ahead.");
  expect(foldSnippet(message as InboxMessageWire)).toEqual({ kind: "words", text: "Go ahead." });
});

test("the person's own bubble draws what they did in place of the agent's lead line, and keeps the rest", () => {
  const started = reply("start", 0);
  expect(inboxPlanShownBody(started)).toBe("Started the plan");
  const back = reply("send_back", 3, "Keep the 01:30 run as a fallback.");
  const shown = inboxPlanShownBody(back);
  expect(shown.startsWith("Sent the plan back with 3 comments\n\nKeep the 01:30 run as a fallback.")).toBe(true);
  expect(shown).toContain("Check Sundays too.");
  expect(shown).not.toContain("your plan (message");
  const plain = { ...started, body: "Go ahead.", plan_result: undefined };
  expect(inboxPlanShownBody(plain)).toBe("Go ahead.");
});

test("a plan reply whose body does not open with the agent's lead keeps all of the person's words", () => {
  const typed = "Go ahead, but count the cellar first.\n\nThen the attic.";
  expect(inboxPlanShownBody({ ...reply("start", 0), body: typed })).toBe(`Started the plan\n\n${typed}`);
  const older = `The person started your plan (message ${PLAN_ID}, version 1): go ahead.\n\nThen the attic.`;
  expect(inboxPlanShownBody({ ...reply("start", 0), body: older })).toBe("Started the plan\n\nThen the attic.");
});

test("a one-step plan started by a picked session: the checklist sentence is singular", () => {
  const lead = inboxPlanReplyLead({ outcome: "start", message_id: PLAN_ID, version: 2, comments: 0, steps: 1, checklist: true, picked: true });
  expect(lead).toBe(`The person approved the plan in message ${PLAN_ID} (version 2) and picked you to carry it out: start now. Its step is now this thread's checklist: update it as you work.`);
});

test("a Send back with words and no comment says it came back with a note, never with 0 comments", () => {
  const lead = inboxPlanReplyLead({ outcome: "send_back", message_id: PLAN_ID, version: 1, comments: 0, steps: 5, checklist: false });
  expect(lead).toBe(`The person sent your plan (message ${PLAN_ID}, version 1) back with a note, below. Don't start: change the plan and send a new version as a :::plan block.`);
});
