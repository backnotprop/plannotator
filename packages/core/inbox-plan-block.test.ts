import { describe, expect, test } from "bun:test";
import { INBOX_PLAN_NEEDS_YOU_RE, inboxPlanChecklistLine, inboxPlanStates, inboxPlanWaiting, parseInboxPlanBlock, type InboxPlanMessageLike } from "./inbox-actions";
import { inboxRowPreview } from "./inbox-row-preview";
import { inboxSectionOf } from "./inbox-list";

const PLAN = [
  "Here is the plan.",
  "",
  ":::plan",
  "Move harbor's nightly backup from 01:30 to 04:00, after the ledger import ends.",
  "1. Check the import window",
  "   The ledger import ended by 03:40 on 29 of the last 30 nights.",
  "   ```mermaid",
  "   flowchart LR",
  "     A[Ledger import] --> B[Backup 04:00]",
  "   ```",
  "2. **Move the cron entry in deploy/backup.cron to 04:00**",
  "   One line; the old 01:30 entry goes.",
  "3) Push the retention sweep to 05:30",
  "Full plan: `backup-move-plan.md`",
  ":::",
].join("\n");

describe("parseInboxPlanBlock", () => {
  test("reads the summary, each step with its fenced detail, and the Full plan line", () => {
    const plan = parseInboxPlanBlock(PLAN)!;
    expect(plan.summary).toBe("Move harbor's nightly backup from 01:30 to 04:00, after the ledger import ends.");
    expect(plan.steps.map((s) => s.title)).toEqual(["Check the import window", "Move the cron entry in deploy/backup.cron to 04:00", "Push the retention sweep to 05:30"]);
    expect(plan.steps[0]!.detail).toBe(["The ledger import ended by 03:40 on 29 of the last 30 nights.", "```mermaid", "flowchart LR", "  A[Ledger import] --> B[Backup 04:00]", "```"].join("\n"));
    expect(plan.steps[1]!.detail).toBe("One line; the old 01:30 entry goes.");
    expect(plan.steps[2]!.detail).toBeNull();
    expect(plan.full_plan).toBe("backup-move-plan.md");
    expect(plan.startLine).toBe(3);
  });

  test("a numbered line inside a step's fence, or indented under it, stays that step's detail", () => {
    const plan = parseInboxPlanBlock([":::plan", "Ship it.", "1. Run the script", "   ```sh", "1. not a step", "Full plan: nope.md", "   ```", "   1. a sub-point", "2. Check", ":::"].join("\n"))!;
    expect(plan.steps.map((s) => s.title)).toEqual(["Run the script", "Check"]);
    expect(plan.steps[0]!.detail).toContain("1. not a step");
    expect(plan.steps[0]!.detail).toContain("1. a sub-point");
    expect(plan.full_plan).toBeNull();
  });

  test("a block opening with its first step has no summary", () => {
    expect(parseInboxPlanBlock(":::plan\n1. Only step\n:::")).toMatchObject({ summary: null, steps: [{ title: "Only step", detail: null }] });
  });

  test("a block with no step, garbage, or no block at all is not a plan (it reads as text)", () => {
    expect(parseInboxPlanBlock(":::plan\nJust some words\n- a bullet\n:::")).toBeNull();
    expect(parseInboxPlanBlock(":::plan\n:::")).toBeNull();
    expect(parseInboxPlanBlock("1. a list\n2. outside any block")).toBeNull();
    expect(parseInboxPlanBlock(undefined as never)).toBeNull();
    expect(parseInboxPlanBlock(":::action\nApprove it\n:::")).toBeNull();
  });

  test("an unindented ### line between steps is the caption of the next step, never a step; an indented one or one in a fence stays detail", () => {
    const plan = parseInboxPlanBlock([":::plan", "Passkeys.", "### Groundwork", "1. Add the table", "   ### Columns", "   ```md", "### not a caption", "   ```", "### Build", "2. Build the routes", "3. Offer a passkey", "### Nothing after", ":::"].join("\n"))!;
    expect(plan.steps.map((s) => [s.title, s.caption ?? null])).toEqual([["Add the table", "Groundwork"], ["Build the routes", "Build"], ["Offer a passkey", null]]);
    expect(plan.steps[0]!.detail).toStartWith("### Columns");
    expect(plan.steps[0]!.detail).toContain("\n### not a caption\n");
    // A caption after the last step is not dropped: it closes the block as text, and never joins the last step.
    expect(plan.after).toBe("### Nothing after");
    const tail = parseInboxPlanBlock([":::plan", "P.", "1. Do it", "   Its detail.", "### Afterwards", "We watch it for a week.", ":::"].join("\n"))!;
    expect(tail.steps[0]!.detail).toBe("Its detail.");
    expect(tail.after).toBe("### Afterwards\nWe watch it for a week.");
  });

  test("a Needs you: line stays the step's detail as written (the card draws it); in a fence it is code", () => {
    const plan = parseInboxPlanBlock([":::plan", "Test.", "1. Test on real devices", "   Needs you: an iPhone and a Pixel.", "   ```", "   Needs you: code", "   ```", ":::"].join("\n"))!;
    expect(plan.steps[0]!.detail).toBe(["Needs you: an iPhone and a Pixel.", "```", "Needs you: code", "```"].join("\n"));
    expect(INBOX_PLAN_NEEDS_YOU_RE.exec("Needs you: an iPhone")?.[1]).toBe("an iPhone");
    expect(INBOX_PLAN_NEEDS_YOU_RE.test("It needs you: later")).toBe(false);
  });

  test("a :::plan inside a code fence is code", () => {
    expect(parseInboxPlanBlock(["```markdown", ":::plan", "Summary", "1. Step", ":::", "```"].join("\n"))).toBeNull();
  });

  test("more than twelve steps keep the first twelve as steps, and the rest as written after them", () => {
    const steps = Array.from({ length: 14 }, (_, i) => `${i + 1}. Step ${i + 1}\n   Detail ${i + 1}.`);
    const plan = parseInboxPlanBlock([":::plan", "Big", ...steps, ":::"].join("\n"))!;
    expect(plan.steps).toHaveLength(12);
    expect(plan.over).toBe(2);
    expect(plan.after).toBe("13. Step 13\n   Detail 13.\n\n14. Step 14\n   Detail 14.");
    expect(parseInboxPlanBlock(PLAN)!).toMatchObject({ over: 0, after: null });
  });

  test("the checklist line drops code and emphasis marks, and cuts a long title at a word's end", () => {
    expect(inboxPlanChecklistLine("Add the **`webauthn_credentials`** table, _then_ *index* it", 80)).toBe("Add the webauthn_credentials table, then index it");
    expect(inboxPlanChecklistLine("Keep snake_case_names and 2*3*4 as written", 80)).toBe("Keep snake_case_names and 2*3*4 as written");
    const long = 'Put "Sign in with a passkey" first on the sign-in page, with "Or get a code by email" underneath it';
    const line = inboxPlanChecklistLine(long, 80);
    expect(line.length).toBeLessThanOrEqual(80);
    expect(line).toBe('Put "Sign in with a passkey" first on the sign-in page, with "Or get a code by…');
    expect(inboxPlanChecklistLine("x".repeat(100), 80)).toBe(`${"x".repeat(79)}…`);
  });
});

const agent = (id: string, body: string, session = "ses_a"): InboxPlanMessageLike => ({ id, author: { kind: "agent", host: "claude-code", session }, body });
const person = (id: string, plan_result?: InboxPlanMessageLike["plan_result"]): InboxPlanMessageLike => ({ id, author: { kind: "person" }, body: "x", ...(plan_result ? { plan_result } : {}) });

describe("inboxPlanStates", () => {
  test("versions count one session's plans; a sent-back plan, then a newer one open and waiting", () => {
    const messages = [
      person("m0"),
      agent("m1", PLAN),
      person("m2", { message_id: "m1", outcome: "send_back", version: 1, comments: 3, at: "t" }),
      agent("m3", PLAN),
    ];
    const states = inboxPlanStates(messages);
    expect(states.get("m1")).toMatchObject({ version: 1, state: "sent_back", result: { comments: 3 } });
    expect(states.get("m3")).toMatchObject({ version: 2, state: "open", replied: false });
    expect(inboxPlanWaiting(messages)?.message_id).toBe("m3");
  });

  test("a plan replaced with no answer is superseded; another session's plan counts its own versions", () => {
    const states = inboxPlanStates([agent("m1", PLAN), agent("m2", PLAN, "ses_b"), agent("m3", PLAN)]);
    expect(states.get("m1")!.state).toBe("superseded");
    expect(states.get("m2")).toMatchObject({ version: 1, state: "open" });
    expect(states.get("m3")).toMatchObject({ version: 2, state: "open" });
  });

  test("a started plan, or one the person replied to in words, waits on no one; a note is not a reply", () => {
    expect(inboxPlanWaiting([agent("m1", PLAN), person("m2", { message_id: "m1", outcome: "start", version: 1, comments: 0, at: "t" })])).toBeNull();
    expect(inboxPlanWaiting([agent("m1", PLAN), person("m2")])).toBeNull();
    expect(inboxPlanWaiting([agent("m1", PLAN), person("m2")], (m) => m.id === "m2")?.message_id).toBe("m1");
  });
});

describe("where a plan shows outside the card", () => {
  test("the list row reads Plan: <summary>", () => {
    expect(inboxRowPreview({ message: { author: { kind: "agent", host: "claude-code", session: "s" }, body: PLAN } as never, questions: [] })).toBe(
      "Plan: Move harbor's nightly backup from 01:30 to 04:00, after the ledger import ends.",
    );
  });

  test("a waiting plan puts the thread in Waiting on you; a Mark read still wins", () => {
    const row = { resolved_at: null, questions: { open: 0, picked: 0 } as never, answered_not_sent: false, sent: null, unseen: 0, plan_waiting: true };
    expect(inboxSectionOf(row)).toBe("waiting");
    expect(inboxSectionOf({ ...row, read_at: "t" })).toBe("quiet");
    expect(inboxSectionOf({ ...row, plan_waiting: false })).toBe("quiet");
  });
});
