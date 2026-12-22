/**
 * A plan's goal, not-doing line and key decisions (inbox-plan-decisions.ts, read by inbox-plan-block.ts), and the lead
 * line the agent reads when the person switched one (inbox-plan-words.ts). The failures these guard: a plan without
 * them reading differently than before; a decision the agent wrote vanishing (no pick, or past the 7th) instead of
 * staying as text; a decision line inside a step or a fence being taken as a decision; and the agent's lead line not
 * saying which decision changed to what.
 */
import { expect, test } from "bun:test";
import { inboxPlanDidWords, inboxPlanReplyLead, parseInboxPlanBlock } from "./inbox-actions";

const STEPS = ["1. Add the upload_sessions table", "   One row per upload.", "### Build", "2. Build the chunk endpoints"];
const block = (...inner: string[]) => [":::plan", ...inner, ":::"].join("\n");

const DECISION = [
  "Decision: Chunk size",
  "  - [x] Fixed 8 MB chunks — every retry resends the same byte range",
  "  - [ ] Adaptive size per upload — fewer requests on fast links, but resume gets harder",
  "  Why: Resume only works if chunk edges stay put between tries.",
  "  Cost: A fast office link sends more requests than it needs.",
];

test("a plan with no goal, not-doing line or decision parses exactly as before", () => {
  const plan = parseInboxPlanBlock(block("Move harbor's uploads to resumable chunks.", "", ...STEPS, "Full plan: plan.md"));
  expect(plan).toEqual({
    summary: "Move harbor's uploads to resumable chunks.",
    steps: [
      { title: "Add the upload_sessions table", detail: "One row per upload." },
      { title: "Build the chunk endpoints", detail: null, caption: "Build" },
    ],
    full_plan: "plan.md",
    over: 0,
    after: null,
    startLine: 1,
  });
});

test("goal, not doing and a decision before the first step are read; the steps are unchanged", () => {
  const plan = parseInboxPlanBlock(block("Move harbor's uploads to resumable chunks.", "Goal: A 2 GB upload finishes without starting again.", "Not doing: the 5 GB size limit.", ...DECISION, ...STEPS))!;
  expect(plan.goal).toBe("A 2 GB upload finishes without starting again.");
  expect(plan.not_doing).toBe("the 5 GB size limit.");
  expect(plan.decisions).toEqual([
    {
      key: 1,
      title: "Chunk size",
      options: [
        { label: "Fixed 8 MB chunks", note: "every retry resends the same byte range", chosen: true },
        { label: "Adaptive size per upload", note: "fewer requests on fast links, but resume gets harder", chosen: false },
      ],
      why: "Resume only works if chunk edges stay put between tries.",
      cost: "A fast office link sends more requests than it needs.",
    },
  ]);
  expect(plan.steps.map((s) => s.title)).toEqual(["Add the upload_sessions table", "Build the chunk endpoints"]);
  expect(plan.decisions_text).toBeUndefined();
});

test("a decision with no pick, or two, stays as its text; the rest are still decisions", () => {
  const plan = parseInboxPlanBlock(block("Summary.", "Decision: Queue", "  - [ ] Redis", "  - [ ] Postgres", ...DECISION, "Decision: Both", "  - [x] A", "  - [x] B", ...STEPS))!;
  expect(plan.decisions?.map((d) => [d.key, d.title])).toEqual([[1, "Chunk size"]]);
  expect(plan.decisions_text).toBe("Decision: Queue\n  - [ ] Redis\n  - [ ] Postgres\n\nDecision: Both\n  - [x] A\n  - [x] B");
  expect(plan.decisions_over).toBeUndefined();
});

test("choices, Why and Cost written without indentation still belong to the open decision", () => {
  const plan = parseInboxPlanBlock(block("Summary.", "Decision: Queue", "- [x] Redis — fast", "- [ ] Postgres — one less service", "Why: simpler", "Cost: one more service", "Goal: ship it", ...STEPS))!;
  expect(plan.decisions).toEqual([
    { key: 1, title: "Queue", options: [{ label: "Redis", note: "fast", chosen: true }, { label: "Postgres", note: "one less service", chosen: false }], why: "simpler", cost: "one more service" },
  ]);
  expect(plan.goal).toBe("ship it");
  expect(plan.decisions_text).toBeUndefined();
});

test("after a blank line, an unindented to-do list is the plan's own, never the decision's; an indented choice still is", () => {
  const todo = parseInboxPlanBlock(block("Summary.", ...DECISION, "", "- [ ] Ask Bob Tully about quotas", ...STEPS))!;
  expect(todo.decisions?.[0]?.options.map((o) => o.label)).toEqual(["Fixed 8 MB chunks", "Adaptive size per upload"]);
  expect(todo.decisions_text).toBeUndefined();
  // A done item after the blank line: no second pick, so the decision stands.
  const done = parseInboxPlanBlock(block("Summary.", ...DECISION, "", "- [x] Check the quota with Charlie Dunn", ...STEPS))!;
  expect(done.decisions?.map((d) => [d.title, d.options.filter((o) => o.chosen).map((o) => o.label)])).toEqual([["Chunk size", ["Fixed 8 MB chunks"]]]);
  expect(done.decisions_text).toBeUndefined();
  const indented = parseInboxPlanBlock(block("Summary.", "Decision: Queue", "  - [x] Redis", "", "  - [ ] Postgres", ...STEPS))!;
  expect(indented.decisions?.[0]?.options.map((o) => o.label)).toEqual(["Redis", "Postgres"]);
});

test("the plan's own lines before step 1 that are no goal or decision are kept as written, in order (a to-do list after a decision)", () => {
  const plan = parseInboxPlanBlock(block("Add a CSV export.", "Goal: CSV for any month.", ...DECISION, "", "- [ ] Ask Charlie Dunn which columns", "- [ ] Check the 10k-row months", ...STEPS))!;
  expect(plan.intro).toBe("- [ ] Ask Charlie Dunn which columns\n- [ ] Check the 10k-row months");
  expect(plan.goal).toBe("CSV for any month.");
  expect(plan.decisions?.map((d) => d.title)).toEqual(["Chunk size"]);
  expect(plan.steps.map((s) => s.title)).toEqual(["Add the upload_sessions table", "Build the chunk endpoints"]);
});

test("in a plan with no decision, a paragraph, a second Goal and a fence before step 1 are kept; a fence's step-like line is its code", () => {
  const plan = parseInboxPlanBlock(block("Add a CSV export.", "Goal: CSV for any month.", "Before I start:", "- [ ] Ask Bob Tully", "Goal: a second goal line", "```sh", "1. not a step", "Decision: not a decision", "```", ...STEPS))!;
  expect(plan.goal).toBe("CSV for any month.");
  expect(plan.decisions).toBeUndefined();
  expect(plan.intro).toBe("Before I start:\n- [ ] Ask Bob Tully\nGoal: a second goal line\n```sh\n1. not a step\nDecision: not a decision\n```");
  expect(plan.steps.map((s) => s.title)).toEqual(["Add the upload_sessions table", "Build the chunk endpoints"]);
});

test("text on both sides of a decision is kept in order, as two paragraphs", () => {
  const plan = parseInboxPlanBlock(block("Summary.", "I read the handler first.", ...DECISION, "Then the client.", ...STEPS))!;
  expect(plan.intro).toBe("I read the handler first.\n\nThen the client.");
  expect(plan.decisions?.length).toBe(1);
});

test("a choice's note starts at its dash (— or –); a hyphen in the label stays in it", () => {
  const plan = parseInboxPlanBlock(block("Summary.", "Decision: Store", "  - [x] Postgres - managed — cheap", "  - [ ] Self-hosted - on Studio", "  - [ ] SQLite – one file", ...STEPS))!;
  expect(plan.decisions![0]!.options.map((o) => [o.label, o.note])).toEqual([
    ["Postgres - managed", "cheap"],
    ["Self-hosted - on Studio", null],
    ["SQLite", "one file"],
  ]);
});

test("past the 7th decision the rest stay as text, counted", () => {
  const many = Array.from({ length: 9 }, (_, i) => [`Decision: Topic ${i + 1}`, `  - [x] Pick ${i + 1}`, `  - [ ] Other ${i + 1}`]).flat();
  const plan = parseInboxPlanBlock(block("Summary.", ...many, ...STEPS))!;
  expect(plan.decisions?.map((d) => d.title)).toEqual(["Topic 1", "Topic 2", "Topic 3", "Topic 4", "Topic 5", "Topic 6", "Topic 7"]);
  expect(plan.decisions_over).toBe(2);
  expect(plan.decisions_text).toBe("Decision: Topic 8\n  - [x] Pick 8\n  - [ ] Other 8\n\nDecision: Topic 9\n  - [x] Pick 9\n  - [ ] Other 9");
});

test("a Decision line under a step, or a Goal line in a fence, is the step's detail", () => {
  const plan = parseInboxPlanBlock(block("Summary.", "1. First step", "   Decision: Chunk size", "   - [x] Fixed", "   ```", "Goal: not a goal", "   ```", "2. Second"))!;
  expect(plan.decisions).toBeUndefined();
  expect(plan.goal).toBeUndefined();
  expect(plan.steps[0]!.detail).toContain("Decision: Chunk size");
});

test("the person's own side says the changes too: row, rail and folded line", () => {
  const change = { key: 1, title: "Chunk size", from: "Fixed 8 MB chunks", to: "Adaptive size per upload" };
  expect(inboxPlanDidWords({ plan_result: { outcome: "start", comments: 0, decisions: [change] } })).toBe("Started the plan with 1 change");
  expect(inboxPlanDidWords({ plan_result: { outcome: "send_back", comments: 2, decisions: [change, { ...change, key: 2 }] } })).toBe("Sent the plan back with 2 changes and 2 comments");
  expect(inboxPlanDidWords({ plan_result: { outcome: "start_anyway", comments: 1 } })).toBe("Started the plan with 1 comment");
});

test("the lead line says each change, for Start, Start anyway with comments, Send back and a picked session", () => {
  const base = { message_id: "msg_1", version: 2, steps: 6, checklist: true };
  const one = [{ title: "Chunk size", to: "Adaptive size per upload" }];
  expect(inboxPlanReplyLead({ ...base, outcome: "start", comments: 0, changes: one })).toBe(
    "The person approved your plan (message msg_1, version 2) with 1 change: Chunk size → Adaptive size per upload. Start now with that change, and re-plan the steps that depend on it. Its 6 steps are now this thread's checklist: rewrite the ones the change affects, and update them as you work.",
  );
  expect(inboxPlanReplyLead({ ...base, outcome: "start_anyway", comments: 2, changes: one })).toBe(
    "The person approved your plan (message msg_1, version 2) with 1 change: Chunk size → Adaptive size per upload. Start now with that change, re-plan the steps that depend on it, and take their 2 comments below into account. Its 6 steps are now this thread's checklist: rewrite the ones the change affects, and update them as you work.",
  );
  expect(inboxPlanReplyLead({ ...base, steps: 1, outcome: "start", comments: 0, changes: one })).toBe(
    "The person approved your plan (message msg_1, version 2) with 1 change: Chunk size → Adaptive size per upload. Start now with that change, and re-plan the steps that depend on it. Its step is now this thread's checklist: rewrite it if the change affects it, and update it as you work.",
  );
  expect(inboxPlanReplyLead({ ...base, outcome: "send_back", comments: 1, checklist: false, changes: one })).toBe(
    "The person sent your plan (message msg_1, version 2) back with 1 change: Chunk size → Adaptive size per upload, and 1 comment, below. Don't start: change the plan and send a new version as a :::plan block.",
  );
  expect(inboxPlanReplyLead({ ...base, outcome: "start", comments: 0, picked: true, changes: [...one, { title: "Old upload endpoint", to: "Remove /upload now" }] })).toBe(
    "The person approved the plan in message msg_1 (version 2) with 2 changes: Chunk size → Adaptive size per upload; Old upload endpoint → Remove /upload now, and picked you to carry it out. Start now with those changes, and re-plan the steps that depend on them. Its 6 steps are now this thread's checklist: rewrite the ones the changes affect, and update them as you work.",
  );
  // No change: no word about changes, and the checklist sentence has nothing to rewrite.
  expect(inboxPlanReplyLead({ ...base, outcome: "start", comments: 0, changes: [] })).toBe(
    "The person approved your plan (message msg_1, version 2): start now. Its 6 steps are now this thread's checklist: update them as you work.",
  );
});
