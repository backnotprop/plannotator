/**
 * A plan card's Start and Send back in the store (shared/inbox/plan-reply.ts). The failures these guard: a Start that
 * writes no go-ahead the agent can read, or names the wrong plan or version; a Send back that drops the comments it
 * carries; a second Start (or a Start on a replaced version) that writes a second reply; Start overwriting a checklist
 * the agent already keeps with other steps; a plan that never puts the thread in Waiting on you, or keeps it there
 * after Start.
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
  "Here is the plan.",
  "",
  ":::plan",
  "Move harbor's nightly backup from 01:30 to 04:00, after the ledger import ends.",
  "1. Check the import window",
  "   The ledger import ended by 03:40 on 29 of the last 30 nights.",
  "2. Move the cron entry in deploy/backup.cron to 04:00",
  "3. Push the retention sweep to 05:30",
  ":::",
].join("\n");

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-plan-"));
  roots.push(dir);
  const store = InboxStore.open(dir, { now: () => new Date("2026-12-10T20:52:00.000Z") });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const plan = store.sendMessage({ project_id: project.id, author: AGENT, body: PLAN, subject: "Move harbor's nightly backup to 04:00" }).message;
  return { store, project, plan };
}

const comment = (id: string, originalText: string, text: string) => ({ id, type: "COMMENT", blockId: "block-2", startOffset: 0, endOffset: originalText.length, originalText, text, createdA: 1 });

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof InboxError) return error.code;
    throw error;
  }
  throw new Error("expected a refusal");
}

test("a plan waits on the person; Start writes the go-ahead, the result and the checklist, and the wait ends", () => {
  const { store, plan } = world();
  expect(store.listRow(plan.thread_id)).toMatchObject({ section: "waiting", plan_waiting: true, latest_preview: null });
  const { reply } = store.sendReply(plan.id, { idempotency_key: "k1", words: "", questions: [], plan: { outcome: "start" } });
  expect(reply.body).toBe(`The person approved your plan (message ${plan.id}, version 1): start now. Its 3 steps are now this thread's checklist: update them as you work.`);
  expect(reply.plan_result).toMatchObject({ message_id: plan.id, outcome: "start", version: 1, comments: 0, checklist: true });
  expect(store.stepsOf(plan.thread_id, "ses_a")!.steps.map((s) => [s.step, s.status])).toEqual([
    ["Check the import window", "todo"],
    ["Move the cron entry in deploy/backup.cron to 04:00", "todo"],
    ["Push the retention sweep to 05:30", "todo"],
  ]);
  expect(store.listRow(plan.thread_id)!.plan_waiting).toBeUndefined();
  expect(store.listRow(plan.thread_id)!.section).not.toBe("waiting");
  // The row says what the person did, never the lead line the agent reads.
  expect(store.listRow(plan.thread_id)!.latest_preview).toBe("You started the plan");
  // A second Start (another window, a retry with a new key) is refused and writes nothing.
  expect(refusal(() => store.sendReply(plan.id, { idempotency_key: "k2", words: "", questions: [], plan: { outcome: "start" } }))).toBe("plan_settled");
  expect(store.thread(plan.thread_id)!.messages).toHaveLength(2);
});

test("Send back carries the comments with one lead line; version 2 then waits, and version 1 can no longer start", () => {
  const { store, project, plan } = world();
  store.saveMessageAnnotation(plan.id, comment("ann-1", "Push the retention sweep", "Why 05:30?"));
  const { reply } = store.sendReply(plan.id, { idempotency_key: "k1", words: "", questions: [], feedback: "## Comments\n\nWhy 05:30?", annotation_ids: ["ann-1"], plan: { outcome: "send_back" } });
  expect(reply.body.split("\n\n")[0]).toBe(`The person sent your plan (message ${plan.id}, version 1) back with 1 comment, below. Don't start: change the plan and send a new version as a :::plan block.`);
  expect(reply.body).toContain("Why 05:30?");
  expect(reply.plan_result).toMatchObject({ outcome: "send_back", comments: 1 });
  expect(store.stepsOf(plan.thread_id, "ses_a")).toBeNull();
  expect(store.listRow(plan.thread_id)!.latest_preview).toBe("You sent the plan back with 1 comment");
  const v2 = store.sendMessage({ project_id: project.id, author: AGENT, body: PLAN, reply_to: plan.id }).message;
  expect(store.listRow(plan.thread_id)).toMatchObject({ plan_waiting: true, section: "waiting", latest_preview: "Plan: Move harbor's nightly backup from 01:30 to 04:00, after the ledger import ends." });
  expect(refusal(() => store.sendReply(plan.id, { idempotency_key: "k2", words: "", questions: [], plan: { outcome: "start" } }))).toBe("plan_settled");
  const started = store.sendReply(v2.id, { idempotency_key: "k3", words: "", questions: [], plan: { outcome: "start" } }).reply;
  expect(started.plan_result).toMatchObject({ message_id: v2.id, version: 2 });
  expect(started.body).toContain("version 2");
});

test("Start anyway sends the go-ahead and the comments in one reply; a Send back with nothing is refused", () => {
  const { store, plan } = world();
  expect(refusal(() => store.sendReply(plan.id, { idempotency_key: "k0", words: "", questions: [], plan: { outcome: "send_back" } }))).toBe("validation_error");
  store.saveMessageAnnotation(plan.id, comment("ann-1", "Check the import window", "Include month-end."));
  const { reply } = store.sendReply(plan.id, { idempotency_key: "k1", words: "", questions: [], feedback: "Include month-end.", annotation_ids: ["ann-1"], plan: { outcome: "start_anyway" } });
  expect(reply.body.split("\n\n")[0]).toBe(`The person approved your plan (message ${plan.id}, version 1): start now, and take their 1 comment below into account. Its 3 steps are now this thread's checklist: update them as you work.`);
  expect(reply.body).toContain("Include month-end.");
  expect(reply.plan_result).toMatchObject({ outcome: "start_anyway", comments: 1, checklist: true });
});

test("Start leaves the agent's own checklist alone when it holds other steps, and says nothing of a checklist", () => {
  const { store, plan } = world();
  store.setThreadSteps({ thread_id: plan.thread_id, agent: AGENT, steps: [{ step: "Something else", status: "doing" }] });
  const { reply } = store.sendReply(plan.id, { idempotency_key: "k1", words: "", questions: [], plan: { outcome: "start" } });
  expect(reply.body).toBe(`The person approved your plan (message ${plan.id}, version 1): start now.`);
  expect(reply.plan_result!.checklist).toBe(false);
  expect(store.stepsOf(plan.thread_id, "ses_a")!.steps.map((s) => s.step)).toEqual(["Something else"]);
});

test("a message with no plan, or a bad outcome, is refused", () => {
  const { store, project } = world();
  const plain = store.sendMessage({ project_id: project.id, author: AGENT, body: "No plan here." }).message;
  expect(refusal(() => store.sendReply(plain.id, { idempotency_key: "k1", words: "", questions: [], plan: { outcome: "start" } }))).toBe("validation_error");
  expect(refusal(() => store.sendReply(plain.id, { idempotency_key: "k2", words: "", questions: [], plan: { outcome: "go" } }))).toBe("validation_error");
});
