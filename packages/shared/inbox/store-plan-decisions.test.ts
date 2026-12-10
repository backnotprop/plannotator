/**
 * A plan's key decisions switched by the person, carried by Start or Send back (shared/inbox/plan-reply.ts, core
 * inbox-plan-decisions.ts). The failures these guard: a switch the agent never reads (the lead line silent about it),
 * a switch to a choice the plan never offered being written, a refused switch that still writes a reply or starts the
 * plan, a Send back that only switches a decision being refused as empty, and an older phone (no `decisions`) breaking.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxError } from "./schema";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };

const PLAN = [
  ":::plan",
  "Move harbor's uploads to resumable chunks.",
  "Goal: A 2 GB upload over a flaky link finishes without starting again.",
  "Decision: Chunk size",
  "  - [x] Fixed 8 MB chunks — every retry resends the same byte range",
  "  - [ ] Adaptive size per upload — fewer requests on fast links",
  "  Why: Resume only works if chunk edges stay put.",
  "Decision: Old upload endpoint",
  "  - [x] Keep /upload for two releases",
  "  - [ ] Remove /upload now",
  "1. Add the upload_sessions table",
  "2. Build the chunk endpoints",
  ":::",
].join("\n");

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-plan-decisions-"));
  roots.push(dir);
  const store = InboxStore.open(dir, { now: () => new Date("2026-12-10T20:52:00.000Z") });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const plan = store.sendMessage({ project_id: project.id, author: AGENT, body: PLAN, subject: "Resumable uploads" }).message;
  return { store, plan };
}

function refusal(run: () => unknown): { code: string; message: string } {
  try {
    run();
  } catch (error) {
    if (error instanceof InboxError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("expected a refusal");
}

test("Start with a switched decision: the agent's lead line names it, plan_result keeps it, the checklist is written", () => {
  const { store, plan } = world();
  const { reply } = store.sendReply(plan.id, { idempotency_key: "k1", words: "", questions: [], plan: { outcome: "start", message_id: plan.id, decisions: [{ key: 1, to: "Adaptive size per upload" }] } });
  expect(reply.body).toBe(
    `The person approved your plan (message ${plan.id}, version 1) with 1 change: Chunk size → Adaptive size per upload. Start now with that change, and re-plan the steps that depend on it. Its 2 steps are now this thread's checklist: rewrite the ones the change affects, and update them as you work.`,
  );
  expect(reply.plan_result).toMatchObject({ outcome: "start", checklist: true, decisions: [{ key: 1, title: "Chunk size", from: "Fixed 8 MB chunks", to: "Adaptive size per upload" }] });
  expect(store.listRow(plan.thread_id)?.plan_waiting).toBeFalsy();
});

test("Send back with only switches is not empty; two switches read in the plan's order", () => {
  const { store, plan } = world();
  const { reply } = store.sendReply(plan.id, {
    idempotency_key: "k1",
    words: "",
    questions: [],
    plan: { outcome: "send_back", decisions: [{ key: 2, to: "Remove /upload now" }, { key: 1, to: "Adaptive size per upload" }] },
  });
  expect(reply.body).toBe(
    `The person sent your plan (message ${plan.id}, version 1) back with 2 changes: Chunk size → Adaptive size per upload; Old upload endpoint → Remove /upload now. Don't start: change the plan and send a new version as a :::plan block.`,
  );
  expect(reply.plan_result?.decisions?.map((d) => d.key)).toEqual([1, 2]);
});

test("a switch the plan does not offer is refused and nothing is written", () => {
  const bad: unknown[] = [
    [{ key: 1, to: "Fixed 8 MB chunks" }], // the agent's own pick is no change
    [{ key: 1, to: "Variable chunks" }], // not a choice of this decision
    [{ key: 3, to: "Adaptive size per upload" }], // no third decision
    [{ key: 1, to: "Adaptive size per upload" }, { key: 1, to: "Adaptive size per upload" }], // the same decision twice
    [{ key: 1, to: "Adaptive size per upload", from: "Something else" }], // a stale view of the plan
    { key: 1, to: "Adaptive size per upload" }, // not a list
  ];
  for (const decisions of bad) {
    const { store, plan } = world();
    const before = store.thread(plan.thread_id)!.messages.length;
    const refused = refusal(() => store.sendReply(plan.id, { idempotency_key: "k1", words: "", questions: [], plan: { outcome: "start", decisions } }));
    expect([decisions, refused.code]).toEqual([decisions, "validation_error"]);
    expect(store.thread(plan.thread_id)!.messages.length).toBe(before);
    expect(store.listRow(plan.thread_id)?.plan_waiting).toBe(true);
  }
});

test("an older phone that sends no decisions starts the plan as before", () => {
  const { store, plan } = world();
  const { reply } = store.sendReply(plan.id, { idempotency_key: "k1", words: "", questions: [], plan: { outcome: "start", message_id: plan.id } });
  expect(reply.body).toBe(`The person approved your plan (message ${plan.id}, version 1): start now. Its 2 steps are now this thread's checklist: update them as you work.`);
  expect(reply.plan_result && "decisions" in reply.plan_result).toBe(false);
});
