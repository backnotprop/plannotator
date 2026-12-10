/**
 * A plan card's Start or Send back said in one line (core `inboxPlanDidWords`). What this catches: the list row, the
 * thread's folded line or the last-sent line reading the lead line the agent gets ("The person started your plan
 * (message msg_…") as if the person had typed it, and a plan reply's comment count missing or misspelt.
 */
import { expect, test } from "bun:test";
import { foldSnippet } from "./inbox-folding";
import { inboxRowPreview } from "./inbox-row-preview";
import { inboxLastSentText } from "./inbox-last-sent";
import { inboxPlanReplyLead } from "./inbox-plan-words";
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

test("a reply that answered no plan keeps its own words", () => {
  const message = { ...reply("start", 0), body: "Go ahead.", plan_result: undefined } as InboxMessage;
  expect(inboxRowPreview({ message })).toBe("You: Go ahead.");
  expect(foldSnippet(message as InboxMessageWire)).toEqual({ kind: "words", text: "Go ahead." });
});
